import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Monitor, RefreshCw, Terminal } from 'lucide-react'
import { Badge, Button, Switch } from './components/ui'
import { ProviderIcon } from './components/provider-icon'
import { ModelPickerDialog } from './components/model-picker-dialog'
import type { RouteGroup } from './components/model-picker-dialog'
import { showError, showSuccess } from './components/feedback'
import { failureMessage, management, useManagementResource } from './management'
import { useReveal } from './motion/hooks'
import type { Host, Model, Summary } from './types'

interface Connection {
  path: string; model: string; writtenAt: number; drift: boolean; missing: boolean; staleModel: boolean
}
interface Client {
  id: string; name: string; kind: 'cli' | 'desktop'; installed: boolean
  supported?: boolean; connection?: Connection | null
}

interface Workbench { clients: Client[] }


function ClientRow({ client, index, catalog, routes, busy, onConnect, onDisconnect }: {
  client: Client; index: number
  catalog: Model[]; routes: RouteGroup[]; busy: boolean
  onConnect(id: string, model: string): void
  onDisconnect(id: string): void
}) {
  const connection = client.connection ?? null
  const connected = connection !== null
  const [choice, setChoice] = useState(connection?.model ?? routes[0]?.id ?? '')
  const [picking, setPicking] = useState(false)
  useEffect(() => {
    if (connected) return
    setChoice(current => current && routes.some(route => route.id === current) ? current : routes[0]?.id ?? '')
  }, [connected, routes])
  const selected = connected ? connection.model : choice
  const broken = connection !== null && (connection.drift || connection.missing || connection.staleModel)
  const nameOf = (id: string) => routes.find(route => route.id === id)?.name
    ?? catalog.find(model => model.id === id)?.name ?? id
  const validSelection = !!selected && (routes.some(route => route.id === selected) || catalog.some(model => model.id === selected))
  const ready = client.installed && client.supported !== false
  const pick = (model: string) => {
    setPicking(false)
    if (connected) { onConnect(client.id, model); return }
    setChoice(model)
  }
  return <div className="wb-client" style={{ '--i': String(index) } as React.CSSProperties}>
  <div className="wb-client-row">
    <span className={`wb-app-icon ${client.kind === 'desktop' ? 'is-green' : ''}`}><ProviderIcon id={client.id} name={client.name} /></span>
    <div className="wb-client-name"><strong>{client.name}</strong><small>{client.kind === 'desktop' ? '桌面应用' : '命令行客户端'}<span> · </span>{client.installed ? '已检测到' : '未检测到'}</small>
      {connected && <small className="wb-client-path" title={connection.path}>{connection.path}</small>}</div>
    {!ready
      ? <Badge tone={client.installed ? 'success' : 'neutral'}>{client.installed ? '已安装' : '未安装'}</Badge>
      : <div className="wb-client-actions">
        <div className="wb-client-pick">
          <Button variant="outline" className="wb-picker-trigger" disabled={busy} aria-label={`${client.name} 接入的模型或路由组`}
            aria-haspopup="dialog" onClick={() => setPicking(true)}>
            <span className={validSelection ? '' : 'wb-picker-trigger-raw'}>{selected ? nameOf(selected) : '选择模型或路由组'}</span>
            <ChevronDown size={14} />
          </Button>
          {connected && broken && <span className="wb-client-warn">{connection.missing ? '配置已丢失' : connection.drift ? '配置已被修改' : '路由组已不存在'}</span>}
        </div>
        {connected && broken && <Button variant="outline" disabled={busy || !ready} onClick={() => onConnect(client.id, connection.model)}>重新接入</Button>}
        <Switch checked={connected} disabled={busy || !validSelection} aria-label={`${connected ? '断开' : '接入'} ${client.name} 网关`}
          onCheckedChange={next => next ? onConnect(client.id, selected) : onDisconnect(client.id)} />
      </div>}
  </div>
  {picking && <ModelPickerDialog title={`选择 ${client.name} 接入的模型或路由组`} catalog={catalog} routes={routes} current={selected} busy={busy}
    onClose={() => setPicking(false)} onPick={pick} />}
  </div>
}

export function Agents({ summary, active, host }: { summary: Summary; active: boolean; host: Host }) {
  const workbench = useManagementResource<Workbench>('/workbench', active)
  const routing = useManagementResource<{ combos?: RouteGroup[] }>('/routing', active)
  const routes = useMemo(() => (routing.data?.combos ?? []).filter(route => route.enabled !== false), [routing.data])
  const [connecting, setConnecting] = useState('')
  const live = useRef(true)
  const lock = useRef(false)
  useEffect(() => () => { live.current = false }, [])
  useEffect(() => {
    if (!live.current || !workbench.error) return
    showError('无法读取客户端状态', workbench.error, { label: '重试', onClick: () => void workbench.reload() })
  }, [workbench.error])
  const refresh = async () => { await Promise.all([workbench.reload(), routing.reload(), host.refresh()]) }
  const wire = async (path: string, body: Record<string, unknown>, id: string, message: string) => {
    if (lock.current) return
    lock.current = true; setConnecting(id)
    try {
      await management(path, body)
      if (!live.current) return
      showSuccess(message)
      await workbench.reload()
    } catch (reason) { if (live.current) showError('客户端操作失败', failureMessage(reason)) }
    finally { lock.current = false; if (live.current) setConnecting('') }
  }
  // 客户端列表入场：容器进视口后逐项错峰升起
  const clientReveal = useReveal<HTMLElement>(workbench.data?.clients.length ?? 0)
  return <div className="wb-page">
    <div className="wb-section-heading"><h2><Monitor size={17} />客户端</h2>
      <Button variant="outline" title="刷新工作台" aria-label="刷新工作台" disabled={workbench.loading} busy={workbench.loading} onClick={() => void refresh()}><RefreshCw size={15} /><span>刷新</span></Button></div>

    <section className="wb-client-list m-reveal" ref={clientReveal} aria-label="客户端列表" aria-busy={workbench.loading}>
      {workbench.data?.clients.map((client, index) => <ClientRow key={client.id} client={client} index={index} catalog={summary.catalog} routes={routes} busy={!!connecting}
        onConnect={(id, model) => void wire('/workbench/connect', { id, model }, id, '客户端已接入本机网关。')}
        onDisconnect={id => void wire('/workbench/disconnect', { id }, id, '已断开客户端与网关的接入。')} />)}
      {!workbench.data && workbench.loading && <div className="wb-empty" role="status"><RefreshCw size={22} /><strong>正在检测客户端</strong></div>}
      {workbench.data?.clients.length === 0 && <div className="wb-empty"><Terminal size={24} /><strong>服务未返回可配置的客户端</strong><Button variant="outline" onClick={() => void workbench.reload()}>重新检测</Button></div>}
    </section>

  </div>
}
