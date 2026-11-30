import { useMemo, useRef, useState, useEffect } from 'react'
import { ArrowRight, CircleAlert, FlaskConical, ListRestart, Network, Plus, RefreshCw, Save, Search, Settings2, Trash2 } from 'lucide-react'
import { Badge, Button, Input, Switch } from './components/ui'
import { ProviderIcon } from './components/provider-icon'
import { WorkbenchDialog } from './components/workbench-dialog'
import { showError, showSuccess } from './components/feedback'
import { ConfirmDialog } from './components/confirm-dialog'
import { failureMessage, management, useManagementResource } from './management'
import { useReveal } from './motion/hooks'
import type { Host } from './types'

interface Provider {
  id: string; name: string; category: string; format: string; authKind: string
  baseUrl: string; modelCount: number; models?: string[]; notes: string
  /** 自定义供应商：条目完全由用户创建，保存时需携带 name/format。 */
  custom?: boolean
}
interface Configuration {
  enabled: boolean; hasKey: boolean; keyHint?: string; baseUrl: string; models: string[]
  lastTest?: { ok?: boolean; at?: number } | number
}
interface Directory { registry: Provider[]; configured: Record<string, Configuration> }
const connected = (provider: Provider, config?: Configuration) => !!config?.enabled && (config.hasKey || provider.authKind === 'none')
const modelList = (text: string) => [...new Set(text.split(/[\n,]+/).map(row => row.trim()).filter(Boolean))]
const endpoint = (url: string) => {
  try { const value = new URL(url); return value.host + value.pathname.replace(/\/$/, '') } catch { return url || '未设置 API 地址' }
}

/** 表单本体（不含对话框外壳），供「添加」左右分栏与「编辑已有」两处复用。 */
function ProviderFormBody({ provider, configuration, onClose, onSaved }: {
  provider: Provider; configuration?: Configuration; onClose(): void; onSaved(): Promise<void>
}) {
  const [key, setKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(configuration?.baseUrl || provider.baseUrl)
  const [models, setModels] = useState((configuration?.models ?? provider.models ?? []).join('\n'))
  // 自定义条目的身份字段；保存后服务端返回的最终 ID 会写回 ref（新建时
  // ID 由服务端按名称生成，后续的测试/发现/移除都以它为准）。
  const [name, setName] = useState(provider.custom ? provider.name : '')
  const [format, setFormat] = useState(provider.format)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(!!configuration)
  const [hasKey, setHasKey] = useState(!!configuration?.hasKey)
  const [dirty, setDirty] = useState(false)
  const [removing, setRemoving] = useState(false)
  const live = useRef(true)
  const lock = useRef(false)
  const id = useRef(provider.id)
  const displayName = () => provider.custom ? (name.trim() || '自定义供应商') : provider.name
  useEffect(() => () => { live.current = false }, [])
  const change = (action: () => void) => { action(); setDirty(true); setRemoving(false) }
  const run = async (action: string) => {
    if (lock.current) return
    lock.current = true
    setError(''); setBusy(action)
    try {
      if (action === 'save') {
        const url = new URL(baseUrl.trim())
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入不含用户名和密码的 HTTP(S) API 地址。')
        if (!key.trim() && !hasKey && provider.authKind !== 'none') throw new Error('请输入 API Key。')
        const result = await management<{ providerId?: string }>('/providers/save', {
          ...(provider.custom
            ? { custom: true, name: name.trim(), format, providerId: id.current || undefined }
            : { providerId: provider.id }),
          ...(key.trim() ? { apiKey: key.trim() } : {}),
          baseUrl: url.toString(), models: modelList(models),
        })
        if (!live.current) return
        if (provider.custom && result.providerId) id.current = result.providerId
        setHasKey(hasKey || !!key.trim()); setKey(''); setSaved(true); setDirty(false)
        showSuccess('供应商配置已保存。', displayName())
      } else if (action === 'test') {
        const result = await management<{ ok?: boolean; success?: boolean; lastTest?: { ok?: boolean } }>('/providers/test', { providerId: id.current })
        if (result.success === false || result.lastTest?.ok === false) throw new Error('连接测试未通过，请检查 API 地址、密钥与模型。')
        if (!live.current) return
        showSuccess(result.ok === true || result.success === true || result.lastTest?.ok === true ? '连接测试通过。' : '测试请求已完成，服务未返回明确的通过状态。', displayName())
      } else if (action === 'discover') {
        const result = await management<{ models?: (string | { id: string })[]; configured?: Configuration; provider?: Configuration }>('/providers/discover', { providerId: id.current })
        if (!live.current) return
        const discovered = result.models ?? result.configured?.models ?? result.provider?.models
        if (discovered) {
          setModels(discovered.map(row => typeof row === 'string' ? row : row.id).join('\n'))
          setDirty(true)
          showSuccess(`已发现 ${discovered.length} 个模型，请保存模型配置。`, displayName())
        } else showSuccess('模型发现请求已完成，服务未返回模型列表。', displayName())
      } else {
        await management('/providers/remove', { providerId: id.current })
        if (!live.current) return
        setKey(''); await onSaved(); onClose(); return
      }
      await onSaved()
    } catch (reason) {
      if (!live.current) return
      if (action === 'remove') { showError('移除供应商失败', failureMessage(reason)); setRemoving(false) }
      else setError(failureMessage(reason))
    }
    finally { lock.current = false; if (live.current) setBusy('') }
  }
  return <>
    <form className="wb-form pd-vendor-form" onSubmit={event => { event.preventDefault(); void run('save') }}>
      {provider.custom && <>
        <label>名称<Input required value={name} placeholder="例如：我的中转站" disabled={!!busy} onChange={event => change(() => setName(event.target.value))} /></label>
        <label>协议<select value={format} disabled={!!busy} onChange={event => change(() => setFormat(event.target.value))}>
          <option value="openai-chat">OpenAI Chat 兼容</option>
          <option value="openai-responses">OpenAI Responses 兼容</option>
          <option value="anthropic-messages">Anthropic Messages 兼容</option>
        </select></label>
      </>}
      <label>API 地址<Input required type="url" value={baseUrl} disabled={!!busy} onChange={event => change(() => setBaseUrl(event.target.value))} /></label>
      <label>API Key<Input type="password" autoComplete="new-password" spellCheck={false} value={key}
        placeholder={hasKey ? '已保存密钥；留空保留' : '输入 API Key'} disabled={!!busy}
        onChange={event => change(() => setKey(event.target.value))} /></label>
      <label>模型<textarea rows={5} spellCheck={false} value={models} placeholder="每行一个模型 ID" disabled={!!busy} onChange={event => change(() => setModels(event.target.value))} /></label>
      {error && <p className="wb-error" role="alert"><CircleAlert size={15} />{error}</p>}

      <div className="wb-form-actions">
        <Button variant="outline" disabled={!!busy || !saved || dirty} onClick={() => void run('test')} busy={busy === 'test'}><FlaskConical size={15} />测试连接</Button>
        <Button variant="outline" disabled={!!busy || !saved || dirty} onClick={() => void run('discover')} busy={busy === 'discover'}><ListRestart size={15} />发现模型</Button>
        <Button type="submit" disabled={!!busy} busy={busy === 'save'}><Save size={15} />{saved ? '保存配置' : '保存并连接'}</Button>
      </div>
      {saved && <div className="wb-remove">
        <Button variant="ghost" className="wb-danger" disabled={!!busy} onClick={() => setRemoving(true)}><Trash2 size={14} />移除连接</Button>
      </div>}
    </form>
    {removing && <ConfirmDialog title="移除供应商连接" message={`移除本机保存的 ${displayName()} 配置？`}
      detail="已保存的 API Key 与模型覆盖会一并删除，该供应商贡献的模型会立即从模型清单消失。"
      confirmLabel="确认移除" busy={busy === 'remove'} onCancel={() => setRemoving(false)} onConfirm={() => void run('remove')} />}
  </>
}

function ProviderEditor({ provider, configuration, onClose, onSaved }: {
  provider: Provider; configuration?: Configuration; onClose(): void; onSaved(): Promise<void>
}) {
  return <WorkbenchDialog title={`${provider.name} · 供应商配置`} onClose={onClose}>
    <ProviderFormBody provider={provider} configuration={configuration} onClose={onClose} onSaved={onSaved} />
  </WorkbenchDialog>
}

const CUSTOM_VENDOR: Provider = {
  id: 'custom', name: '自定义', category: '自定义', format: 'openai-chat', authKind: 'apiKey',
  baseUrl: '', modelCount: 0, notes: '自定义供应商：填写名称、协议与 API 地址，保存后即可在网关中使用。', custom: true,
}

/** 添加供应商：左侧厂家列表（带搜索）+ 右侧配置表单，单屏完成。 */
function AddProviderDialog({ registry, configured, onClose, onDone }: {
  registry: Provider[]; configured: Record<string, Configuration>; onClose(): void; onDone(): Promise<void>
}) {
  // 订阅类（oauth/adc）的接入在「客户端」页走账号导入，不进这个选择器。
  const candidates = useMemo(() => registry.filter(row => !['oauth', 'adc'].includes(row.authKind)), [registry])
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Provider>()
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return candidates.filter(row => !configured[row.id] && `${row.name} ${row.baseUrl} ${row.category} ${row.format}`.toLowerCase().includes(needle))
  }, [candidates, configured, search])
  const choose = (provider: Provider) => setSelected(provider.custom ? { ...CUSTOM_VENDOR } : provider)
  return <WorkbenchDialog title="添加供应商" onClose={onClose}>
    <div className="pd-picker">
      <aside className="pd-picker-list" aria-label="厂家列表">
        <label className="pd-picker-search"><Search size={14} /><Input aria-label="搜索厂家" value={search} placeholder="搜索厂家…" onChange={event => setSearch(event.target.value)} /></label>
        <div className="pd-picker-scroll">
          {visible.map(provider => <button type="button" key={provider.id}
            className={`pd-picker-item ${selected?.id === provider.id ? 'selected' : ''}`}
            aria-current={selected?.id === provider.id ? 'true' : undefined} onClick={() => choose(provider)}>
            <ProviderIcon id={provider.id} name={provider.name} size={18} />
            <span><strong>{provider.name}</strong><small>{provider.category}</small></span>
          </button>)}
          {/* 自定义条目固定置底，始终可选 */}
          {!search.trim() && <button type="button" className={`pd-picker-item ${selected?.custom ? 'selected' : ''}`}
            aria-current={selected?.custom ? 'true' : undefined} onClick={() => choose(CUSTOM_VENDOR)}>
            <Plus size={17} /><span><strong>自定义</strong><small>任意名称与地址</small></span>
          </button>}
          {visible.length === 0 && <p className="pd-picker-empty">没有匹配的厂家</p>}
        </div>
      </aside>
      <section className="pd-picker-detail">
        {selected ? <ProviderFormBody key={selected.id} provider={selected} onClose={onClose} onSaved={onDone} />
          : <div className="pd-picker-hint"><Network size={26} /><strong>从左侧选择一个厂家</strong><p>接口协议与 API 地址会自动预填，填写 API Key 即可连接；也可以选「自定义」接入自己的中转站。</p></div>}
      </section>
    </div>
  </WorkbenchDialog>
}

export function Providers({ active, host }: { active: boolean; host: Host }) {
  const { data, error, loading, reload } = useManagementResource<Directory>('/providers', active)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [filter, setFilter] = useState('all')
  const [selected, setSelected] = useState<Provider>()
  const [picking, setPicking] = useState(false)
  const [toggling, setToggling] = useState('')
  const registry = data?.registry ?? []
  const configured = data?.configured ?? {}
  useEffect(() => {
    if (active && error) showError('无法读取供应商目录', error, { label: '重试', onClick: () => void reload() })
  }, [active, error])
  // 列表只显示用户添加过（有配置）的供应商：预置厂家是添加对话框里的
  // 模板清单，没有配置的不再占据列表。
  const added = useMemo(() => registry.filter(row => !!configured[row.id]), [data])
  const categories = useMemo(() => [...new Set(added.map(row => row.category))], [data])
  const totalConnected = added.filter(row => connected(row, configured[row.id])).length
  const rows = added.filter(row => {
    const isConnected = connected(row, configured[row.id])
    return `${row.name} ${row.id} ${row.baseUrl} ${row.category} ${row.format}`.toLowerCase().includes(search.toLowerCase().trim())
      && (category === 'all' || row.category === category)
      && (filter === 'all' || (filter === 'connected' ? isConnected : !isConnected))
  })
  // 列表入场：容器进视口后逐项错峰升起（只播一次）
  const reveal = useReveal<HTMLDivElement>(rows.length)
  const toggle = async (provider: Provider, value: boolean) => {
    if (toggling) return
    setToggling(provider.id)
    try {
      await management('/providers/save', { providerId: provider.id, enabled: value })
      await Promise.all([reload(), host.refresh()])
      showSuccess(value ? `已启用 ${provider.name}。` : `已停用 ${provider.name}。`)
    } catch (reason) { showError('供应商状态切换失败', failureMessage(reason)) }
    finally { setToggling('') }
  }
  // 订阅类渠道的启停由「客户端与订阅」页管理，此处仅 apiKey/none 且已配置的供应商可开关
  const switchable = (provider: Provider) => !['oauth', 'adc'].includes(provider.authKind) && !!configured[provider.id]
  const onSaved = async () => { await Promise.all([reload(), host.refresh()]) }
  return <div className="pd-page">
    <div className="wb-toolbar"><label className="wb-search"><Search size={16} /><Input aria-label="搜索供应商" value={search} placeholder="搜索供应商、地址或协议" onChange={event => setSearch(event.target.value)} /></label>
      <select aria-label="供应商分类" value={category} onChange={event => setCategory(event.target.value)}><option value="all">全部分类</option>{categories.map(value => <option key={value} value={value}>{value}</option>)}</select>
      <div className="wb-segments" aria-label="连接状态">{[['all', '全部'], ['connected', '已连接'], ['pending', '未连接']].map(([id, name]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}>{name}</button>)}</div>
      <Button variant="outline" title="添加供应商" aria-label="添加供应商" disabled={loading || !!selected || picking} onClick={() => setPicking(true)}><Plus size={15} /><span>添加</span></Button>
      <Button className="wb-toolbar-refresh" variant="outline" title="刷新供应商目录" aria-label="刷新供应商目录" disabled={loading || !!selected || picking} busy={loading} onClick={() => void reload()}><RefreshCw size={15} /><span>刷新</span></Button></div>

    <div className="wb-list-caption"><span>{data ? `${rows.length} 个供应商 · ${totalConnected} 已连接` : '正在读取…'}</span><span>协议 / 模型 / 连接状态</span></div>
    <div className="pd-list m-reveal" ref={reveal} aria-busy={loading}>
      {rows.map((provider, index) => {
        const config = configured[provider.id], isConnected = connected(provider, config)
        return <div className="pd-row" key={provider.id} style={{ '--i': String(index) } as React.CSSProperties}>
          <span className={`wb-app-icon ${isConnected ? 'is-green' : ''}`}><ProviderIcon id={provider.id} name={provider.name} /></span>
          <div className="pd-name"><strong>{provider.name}</strong><small title={config?.baseUrl || provider.baseUrl}>{endpoint(config?.baseUrl || provider.baseUrl)}</small></div>
          <div className="pd-protocol"><Badge>{provider.format}</Badge><small>{provider.category}</small></div>
          <span className="pd-model-count">{config?.models?.length ?? provider.modelCount ?? '未知'} <small>模型</small></span>
          <Badge tone={isConnected ? 'success' : 'neutral'} dot={isConnected}>{isConnected ? '已连接' : '未连接'}</Badge>
          <Button variant="outline" onClick={() => ['oauth', 'adc'].includes(provider.authKind) ? host.navigate('agents') : setSelected(provider)}>{isConnected ? <Settings2 size={14} /> : <ArrowRight size={14} />}{['oauth', 'adc'].includes(provider.authKind) ? '导入订阅' : isConnected ? '配置' : '完成连接'}</Button>
          <Switch className="pd-switch" checked={!!config?.enabled} disabled={!switchable(provider) || !!toggling} aria-label={`启用供应商 ${provider.name}`} onCheckedChange={value => void toggle(provider, value)} />
        </div>
      })}
      {!data && loading && <div className="wb-empty" role="status"><RefreshCw size={22} /><strong>正在读取供应商目录</strong></div>}
      {data && rows.length === 0 && <div className="wb-empty"><Plus size={24} /><strong>{added.length ? '没有匹配的供应商' : '还没有添加供应商'}</strong>
        <p>{added.length ? '试试调整搜索或筛选条件。' : '点击右上角「添加」，选择厂家并填写 API Key。'}</p>
        {added.length > 0 && <Button variant="outline" onClick={() => { setSearch(''); setCategory('all'); setFilter('all') }}>清除筛选</Button>}</div>}
    </div>
    {picking && active && <AddProviderDialog registry={registry} configured={configured} onClose={() => setPicking(false)} onDone={onSaved} />}
    {selected && active && <ProviderEditor key={selected.id} provider={selected} configuration={configured[selected.id]} onClose={() => setSelected(undefined)} onSaved={onSaved} />}
  </div>
}
