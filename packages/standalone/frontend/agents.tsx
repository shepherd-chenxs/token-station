import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Monitor, RefreshCw, Terminal } from 'lucide-react'
import { Badge, Button, Switch } from './components/ui'
import { ProviderIcon } from './components/provider-icon'
import { ModelPickerDialog } from './components/model-picker-dialog'
import type { RouteGroup } from './components/model-picker-dialog'
import { WorkbenchDialog } from './components/workbench-dialog'
import { showError, showSuccess } from './components/feedback'
import { failureMessage, management, useManagementResource } from './management'
import { useReveal } from './motion/hooks'
import type { Host, Model, Summary } from './types'
import { WORKBENCH_CLIENTS } from '../../../src/workbench-clients.js'

interface Connection {
  path: string; model: string; writtenAt: number; drift: boolean; missing: boolean; staleModel: boolean
}
interface Client {
  id: string; name: string; kind: 'cli' | 'desktop'; installed: boolean
  supported?: boolean; connection?: Connection | null
}

interface Workbench { clients: Client[] }

/* 断开预览：后端只读对比当前配置与接入前快照，供确认框逐项展示。 */
interface PreviewEntry { key: string; current: string | null; restore: string | null }
interface PreviewFile { path: string; entries: PreviewEntry[] }
interface DisconnectPreview { files: PreviewFile[]; note: string | null }

const PREVIEW_VISIBLE_ROWS = 7

/* magpie 风格的断开确认框：列出将被还原的配置项（快照对比），确认后才真正断开。 */
function DisconnectDialog({ name, preview, loading, error, busy, onCancel, onConfirm }: {
  name: string; preview: DisconnectPreview | null; loading: boolean; error: boolean; busy: boolean
  onCancel(): void; onConfirm(): void
}) {
  const [expanded, setExpanded] = useState(false)
  const files = (preview?.files ?? []).filter(file => file.entries.length > 0)
  const total = files.reduce((sum, file) => sum + file.entries.length, 0)
  /* 未展开时全局截到前 7 行（跨文件），余量折叠进「还有 N 行」。 */
  const groups: { path: string; rows: PreviewEntry[] }[] = []
  let budget = expanded ? Number.POSITIVE_INFINITY : PREVIEW_VISIBLE_ROWS
  for (const file of files) {
    if (budget <= 0) break
    const rows = file.entries.slice(0, budget)
    budget -= rows.length
    groups.push({ path: file.path, rows })
  }
  const hidden = Math.max(0, total - (expanded ? total : PREVIEW_VISIBLE_ROWS))
  return <WorkbenchDialog title={`断开 ${name} 和 词元驿站？`} onClose={onCancel} busy={busy}>
    <div className="wb-disconnect">
      <p className="fb-confirm-message">{name} 将恢复接入前的设置，以下为更改过的项。</p>
      {loading && <div className="wb-disconnect-loading" role="status"><RefreshCw size={15} className="wb-spin" />正在读取配置快照…</div>}
      {!loading && error && <p className="fb-confirm-detail">无法读取配置快照，将直接断开；客户端配置也可以稍后重新接入来还原。</p>}
      {!loading && !error && files.length === 0
        ? <p className="fb-confirm-detail">没有记录到需要还原的配置项，断开后客户端配置保持不变。</p>
        : groups.map(group => <div key={group.path} className="wb-disconnect-file">
          <code className="wb-disconnect-path">{group.path}</code>
          <div className="wb-disconnect-lines">
            {group.rows.map(entry => <div key={entry.key} className="wb-disconnect-row">
              <code>{entry.key}: <span className="wb-disconnect-val">{entry.current ?? '（无）'}</span></code>
              {entry.restore === null
                ? <span className="wb-disconnect-badge is-remove">删除</span>
                : <span className="wb-disconnect-badge">接入前的值</span>}
            </div>)}
          </div>
        </div>)}
      {hidden > 0 && <Button variant="ghost" className="wb-disconnect-more" disabled={busy} onClick={() => setExpanded(true)}>
        还有 {hidden} 行</Button>}
      <div className="wb-disconnect-foot">
        <div className="wb-disconnect-notes">
          <p className="wb-disconnect-note">正在运行的 {name} 重启后生效。</p>
          {preview?.note && <p className="wb-disconnect-note">{preview.note}</p>}
        </div>
        <div className="fb-confirm-actions">
          <Button variant="outline" disabled={busy} onClick={onCancel}>取消</Button>
          <Button className="wb-danger" busy={busy} disabled={busy || loading} onClick={onConfirm}>断开并还原</Button>
        </div>
      </div>
    </div>
  </WorkbenchDialog>
}


/* 探测未完成时先用静态清单占位：名单是已知的，不该跟慢探测一起等。
   与后端共用 src/workbench-clients.js，避免两处硬编码漂移。 */
function PendingClientRow({ row, index }: { row: typeof WORKBENCH_CLIENTS[number]; index: number }) {
  return <div className="wb-client wb-client-pending" style={{ '--i': String(index) } as React.CSSProperties} aria-hidden="true">
    <div className="wb-client-row">
      <span className={`wb-app-icon ${row.kind === 'desktop' ? 'is-green' : ''}`}><ProviderIcon id={row.id} name={row.name} /></span>
      <div className="wb-client-name"><strong>{row.name}</strong><small>{row.kind === 'desktop' ? '桌面应用' : '命令行客户端'}<span> · </span>检测中…</small></div>
      <span className="wb-client-probe-placeholder" />
    </div>
  </div>
}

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
  /* 断开前先弹 magpie 风格确认框：预览只读，拿不到快照也允许直接断开。 */
  const [pending, setPending] = useState<{ id: string; name: string } | null>(null)
  const [preview, setPreview] = useState<DisconnectPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState(false)
  const requestDisconnect = (id: string) => {
    const client = workbench.data?.clients.find(row => row.id === id)
    if (!client) return
    setPending({ id, name: client.name })
    setPreview(null); setPreviewError(false); setPreviewLoading(true)
    management<{ preview: DisconnectPreview | null }>('/workbench/disconnect/preview', { id })
      .then(data => { if (live.current) setPreview(data?.preview ?? null) })
      .catch(() => { if (live.current) setPreviewError(true) })
      .finally(() => { if (live.current) setPreviewLoading(false) })
  }
  const confirmDisconnect = async () => {
    if (!pending) return
    await wire('/workbench/disconnect', { id: pending.id }, pending.id, '已断开客户端与网关的接入。')
    setPending(null)
  }
  // 客户端列表入场：容器进视口后逐项错峰升起。探测期间也按最终行数占位，
  // 数据回填时行数不跳、动画不重跑。
  const clientReveal = useReveal<HTMLElement>(workbench.data?.clients.length ?? WORKBENCH_CLIENTS.length)
  const probing = !workbench.data && !workbench.error
  return <div className="wb-page">
    <div className="wb-section-heading"><h2><Monitor size={17} />客户端</h2>
      <Button variant="outline" title="刷新工作台" aria-label="刷新工作台" disabled={workbench.loading} busy={workbench.loading} onClick={() => void refresh()}><RefreshCw size={15} /><span>刷新</span></Button></div>

    <section className="wb-client-list m-reveal" ref={clientReveal} aria-label="客户端列表" aria-busy={probing || workbench.loading}>
      {workbench.data?.clients.map((client, index) => <ClientRow key={client.id} client={client} index={index} catalog={summary.catalog} routes={routes} busy={!!connecting}
        onConnect={(id, model) => void wire('/workbench/connect', { id, model }, id, '客户端已接入本机网关。')}
        onDisconnect={requestDisconnect}
        onFixTargets={() => host.navigate('models')} />)}
      {probing && WORKBENCH_CLIENTS.map((row, index) => <PendingClientRow key={row.id} row={row} index={index} />)}
      {workbench.error && !workbench.data && <div className="wb-empty" role="status"><Terminal size={24} /><strong>无法读取客户端状态</strong><Button variant="outline" onClick={() => void workbench.reload()}>重新检测</Button></div>}
      {workbench.data?.clients.length === 0 && <div className="wb-empty"><Terminal size={24} /><strong>服务未返回可配置的客户端</strong><Button variant="outline" onClick={() => void workbench.reload()}>重新检测</Button></div>}
    </section>

    {pending && <DisconnectDialog name={pending.name} preview={preview} loading={previewLoading} error={previewError} busy={!!connecting}
      onCancel={() => setPending(null)} onConfirm={() => void confirmDisconnect()} />}

  </div>
}
