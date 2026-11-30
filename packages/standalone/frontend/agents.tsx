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


function ClientRow({ client, index, catalog, routes, busy, onConnect, onDisconnect, onFixTargets }: {
  client: Client; index: number
  catalog: Model[]; routes: RouteGroup[]; busy: boolean
  onConnect(id: string, model: string): void
  onDisconnect(id: string): void
  onFixTargets(): void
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
  /* 与模型选择弹窗同一套可选性判断：未隐藏、可路由、且不是 combo 伪渠道。
     没有任何可选目标时不能把开关点亮（后端会拒绝写入），改为引导去配模型清单。 */
  const hasTarget = routes.length > 0
    || catalog.some(model => model.routable !== false && !model.hiddenByUser && model.channel !== 'combo')
  const pick = (model: string) => {
    setPicking(false)
    setChoice(model)
    /* 选择即接入（对齐 magpie 的 Agents 交互）：选中就写配置，不再让用户
       回头补点一次开关。「必须先选才能接入」那条死路就是被这一步取消的。 */
    onConnect(client.id, model)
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
          <Button variant="outline" className="wb-picker-trigger" disabled={busy}
            title={hasTarget ? '接入时自动使用路由组或第一个可用模型；点这里可以指定具体模型' : '网关还没有可用模型，先去模型清单启用一个'}
            aria-label={hasTarget ? `${client.name} 接入的模型或路由组` : '前往模型清单启用模型'}
            aria-haspopup={hasTarget ? 'dialog' : undefined}
            onClick={() => { if (hasTarget) setPicking(true); else onFixTargets() }}>
            <span className={validSelection ? '' : 'wb-picker-trigger-raw'}>{validSelection ? nameOf(selected) : hasTarget ? '自动选择' : '先启用模型'}</span>
            <ChevronDown size={14} />
          </Button>
          {connected && broken && <span className="wb-client-warn">{connection.missing ? '配置已丢失' : connection.drift ? '配置已被修改' : '路由组已不存在'}</span>}
        </div>
        {connected && broken && <Button variant="outline" disabled={busy || !ready} onClick={() => onConnect(client.id, connection.model)}>重新接入</Button>}
        <Switch checked={connected} disabled={busy || !hasTarget} aria-label={`${connected ? '断开' : '接入'} ${client.name} 网关`}
          onCheckedChange={next => {
            if (!next) { onDisconnect(client.id); return }
            /* 开关就是「接入」本身：没指定模型也一样能接，由后端挑默认目标
               （路由组 > 第一个可用模型）。要指定具体模型再点左边的按钮，
               接入前后都行 —— 选模型不再是接入的前置条件。 */
            onConnect(client.id, validSelection ? selected : 'auto')
          }} />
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
        onDisconnect={id => void wire('/workbench/disconnect', { id }, id, '已断开客户端与网关的接入。')}
        onFixTargets={() => host.navigate('models')} />)}
      {!workbench.data && workbench.loading && <div className="wb-empty" role="status"><RefreshCw size={22} /><strong>正在检测客户端</strong></div>}
      {workbench.data?.clients.length === 0 && <div className="wb-empty"><Terminal size={24} /><strong>服务未返回可配置的客户端</strong><Button variant="outline" onClick={() => void workbench.reload()}>重新检测</Button></div>}
    </section>

  </div>
}
