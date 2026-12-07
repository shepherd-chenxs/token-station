import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, CircleAlert, GripVertical, Image as ImageIcon, Layers3, LayoutTemplate, Plus, RefreshCw, Save, Search, Settings2, Trash2, X } from 'lucide-react'
import { providers as providerList } from 'tks-provider-list'
import { Button, Card, Input, Switch } from './components/ui'
import { WorkbenchDialog } from './components/workbench-dialog'
import { showError, showSuccess } from './components/feedback'
import { ConfirmDialog } from './components/confirm-dialog'
import { failureMessage, management, useManagementResource } from './management'
import type { Host } from './types'
import './routing.css'

type Strategy = 'fallback' | 'round-robin' | 'smart' | 'usage' | 'pace'
type MemberSource = 'manual' | 'model'
interface TemplatePicks { models: string[]; strategy: Strategy; stickyLimit: number }
interface Combo { id: string; name: string; models: string[]; strategy: Strategy; stickyLimit: number; enabled: boolean; groupBy?: 'model'; groupKey?: string; members?: string[]; template?: string; templatePicks?: TemplatePicks }
interface RoutingModel { id: string; name: string; channel: string; provider?: string; vision?: boolean; reasoning?: boolean; contextWindow?: number | null; maxOutput?: number | null }
interface RoutingGroup { key: string; label: string; channels: string[]; models: string[] }
interface Template { kind: string; name: string; detail: string; models: string[]; strategy: Strategy; stickyLimit: number; ready: boolean; why: string }
interface RoutingData { combos: Combo[]; models: RoutingModel[]; groups?: RoutingGroup[]; strategies: string[]; templates?: Template[] }
const strategies: Record<Strategy, { name: string; detail: string }> = {
  fallback: { name: '顺序回退', detail: '按成员顺序依次尝试' },
  'round-robin': { name: '轮询', detail: '轮换起点，按粘性回合数保持当前成员' },
  smart: { name: '智能重置', detail: '优先选择符合条件且下次额度重置最早的成员' },
  usage: { name: '最低用量', detail: '优先选择本机已记录调用次数最少的成员' },
  pace: { name: '每周配速', detail: '优先选择每周剩余额度 / 剩余小时最高的成员' },
}
const strategyName = (value: string) => strategies[value as Strategy]?.name ?? value
const modelKeyOf = (value: string) => {
  const trimmed = value.trim()
  const name = trimmed.includes('/') ? trimmed.slice(trimmed.indexOf('/') + 1) : trimmed
  return (name.endsWith('-free') || name.endsWith(':free') ? name.slice(0, -5) : name).trim().toLowerCase()
}
/** 上下文窗口缩写：192000 → 192K，1000000 → 1M */
const contextLabel = (value?: number | null) => typeof value === 'number' && Number.isFinite(value) && value > 0
  ? value >= 1e6 ? `${+(value / 1e6).toFixed(1).replace(/\.0$/, '')}M` : `${Math.round(value / 1000)}K`
  : ''

const channelName = (id: string) => providerList.find(provider => provider.id === id)?.name ?? id

/** 从模板建组：一个无边框下拉，列出当前模型目录能组成的预设。 */
function TemplateMenu({ templates, disabled, busy, onPick }: {
  templates: Template[]; disabled: boolean; busy: boolean
  onPick(template: Template): void
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) { if (event.key === 'Escape') setOpen(false); return }
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return <div className="rt-tpl" ref={box}>
    <Button variant="outline" disabled={disabled} busy={busy} aria-haspopup="menu" aria-expanded={open}
      onClick={() => setOpen(value => !value)}>
      <LayoutTemplate size={15} />从模板创建<ChevronDown size={13} aria-hidden="true" />
    </Button>
    {open && <div className="rt-tpl-menu" role="menu">
      {templates.map(template => <button type="button" key={template.kind} role="menuitem"
        className="rt-tpl-item" disabled={!template.ready} title={template.ready ? template.detail : template.why}
        onClick={() => { setOpen(false); onPick(template) }}>
        <span className="rt-tpl-item-name">{template.name}{!template.ready && <small>不可用</small>}</span>
        <small className="rt-tpl-item-detail">{template.ready ? template.detail : template.why}</small>
      </button>)}
    </div>}
  </div>
}

/** 添加模型弹窗：左侧渠道（供应商），右侧模型列表，可多选。 */
function ModelPicker({ source, data, current, groupKey, onClose, onConfirm }: {
  source: MemberSource; data: RoutingData; current: string[]; groupKey: string
  onClose(): void
  onConfirm(models: string[], key?: string): void
}) {
  const groups = data.groups ?? []
  const channels = useMemo(() => {
    const rows = new Map<string, RoutingModel[]>()
    for (const model of data.models) {
      const id = model.channel || 'unknown'
      if (id === 'combo') continue
      const list = rows.get(id)
      if (list) list.push(model); else rows.set(id, [model])
    }
    return [...rows.entries()]
      .map(([id, models]) => ({ id, label: channelName(id), models }))
      .sort((left, right) => right.models.length - left.models.length || left.label.localeCompare(right.label))
  }, [data])
  const known = useMemo(() => {
    const rows = new Map<string, { id: string; name: string; detail: string }>()
    for (const model of data.models) {
      if (model.channel === 'combo') continue
      rows.set(model.id, { id: model.id, name: model.name || model.id, detail: channelName(model.channel || 'unknown') })
    }
    return rows
  }, [data])
  const [active, setActive] = useState(() => {
    if (source === 'model') return groups.find(group => group.key === modelKeyOf(groupKey))?.key ?? groups[0]?.key ?? ''
    const seed = data.models.find(model => model.id === current[0])
    return seed ? seed.channel || 'unknown' : channels[0]?.id ?? ''
  })
  const [query, setQuery] = useState('')
  /** 手工模式下以“当前成员清单”为起点，勾选 / 取消勾选都直接改这份清单 */
  const [picked, setPicked] = useState<string[]>(() => source === 'manual' ? [...current] : [])
  const needle = query.trim().toLowerCase()
  const leftItems = source === 'model'
    ? groups.map(group => ({ id: group.key, label: group.label, count: group.models.length }))
    : [{ id: 'all', label: '全部渠道', count: channels.reduce((total, channel) => total + channel.models.length, 0) },
      ...channels.map(channel => ({ id: channel.id, label: channel.label, count: channel.models.length }))]
  const rightItems = useMemo(() => {
    if (source === 'model') {
      return (groups.find(group => group.key === active)?.models ?? [])
        .map(id => known.get(id) ?? { id, name: id, detail: '' })
        .filter(row => `${row.id} ${row.name}`.toLowerCase().includes(needle))
    }
    const rows = active === 'all' ? channels.flatMap(channel => channel.models) : channels.find(channel => channel.id === active)?.models ?? []
    return rows
      .filter(model => `${model.id} ${model.name} ${model.channel}`.toLowerCase().includes(needle))
      .map(model => ({ id: model.id, name: model.name || model.id, detail: channelName(model.channel || 'unknown') }))
  }, [active, channels, groups, known, needle, source])
  const toggle = (id: string) => setPicked(value => value.includes(id)
    ? value.filter(item => item !== id)
    : value.length >= 100 ? value : [...value, id])
  /** 当前渠道 + 当前搜索结果的可见范围：全选按钮始终对这份范围取反 */
  const scope = source === 'manual' ? rightItems.map(row => row.id) : []
  const scopePicked = scope.filter(id => picked.includes(id))
  const allSelected = scope.length > 0 && scopePicked.length === scope.length
  /** 选满上限后仍可取消，但不再添加，避免出现“点全选没反应”的死按钮 */
  const capped = picked.length >= 100 && !allSelected
  const toggleAll = () => setPicked(value => {
    if (allSelected) return value.filter(id => !scope.includes(id))
    const next = [...value]
    for (const id of scope) if (!next.includes(id) && next.length < 100) next.push(id)
    return next
  })
  const diff = {
    added: picked.filter(id => !current.includes(id)).length,
    removed: current.filter(id => !picked.includes(id)).length,
  }
  const confirm = () => {
    if (source === 'model') {
      const group = groups.find(item => item.key === active)
      if (group) onConfirm(group.models, group.key)
      return
    }
    onConfirm(picked.filter((id, index) => picked.indexOf(id) === index).slice(0, 100))
  }
  return <WorkbenchDialog title={source === 'model' ? '选择聚合模型' : '选择模型'} onClose={onClose}>
    <div className="rt-pick">
      <div className="rt-pick-aside" role="listbox" aria-label={source === 'model' ? '聚合模型' : '渠道'}>
        {leftItems.map(item => <button type="button" key={item.id} role="option" aria-selected={active === item.id}
          className={`rt-pick-channel${active === item.id ? ' is-active' : ''}`} onClick={() => setActive(item.id)}>
          <span>{item.label}</span><small>{item.count}</small>
        </button>)}
        {!leftItems.length && <div className="rt-pick-empty">暂无可选内容</div>}
      </div>
      <div className="rt-pick-main">
        <label className="wb-search"><Search size={15} /><Input aria-label="搜索模型" placeholder="搜索模型" value={query} onChange={event => setQuery(event.target.value)} /></label>
        {source === 'manual' && scope.length > 0 && <button type="button" role="checkbox" aria-checked={allSelected}
          className={`rt-pick-selectall${allSelected ? ' is-checked' : ''}`} onClick={toggleAll} disabled={capped}
          title={capped ? '最多选择 100 个模型' : allSelected ? '取消全选当前列表' : '全选当前列表'}>
          <span className="rt-pick-box" aria-hidden="true">{allSelected && <Check size={12} />}</span>
          <span>{allSelected ? '取消全选' : '全选'}</span>
          <small>{allSelected ? `已选全部 ${scope.length} 个`
            : capped ? '已达上限 100 个'
              : `已选 ${scopePicked.length} / ${scope.length}`}</small>
        </button>}
        <div className="rt-pick-list" role={source === 'model' ? undefined : 'group'} aria-label={source === 'model' ? '成员渠道' : '模型列表'}>
          {rightItems.map(row => {
            const checked = picked.includes(row.id)
            return source === 'model'
              ? <div className="rt-pick-row is-static" key={row.id}>
                <span className="rt-pick-name"><strong>{row.name}</strong><small>{row.detail || row.id}</small></span>
              </div>
              : <button type="button" key={row.id} role="checkbox" aria-checked={checked}
                className={`rt-pick-row${checked ? ' is-checked' : ''}`}
                title={checked ? '取消选择' : '选择模型'}
                onClick={() => toggle(row.id)}>
                <span className="rt-pick-box" aria-hidden="true">{checked && <Check size={12} />}</span>
                <span className="rt-pick-name"><strong>{row.name}</strong><small>{row.id}</small></span>
              </button>
          })}
        </div>
        {!rightItems.length && <div className="rt-section-empty">{source === 'model' ? '没有匹配的聚合模型' : '没有匹配的模型'}</div>}
      </div>
    </div>
    <div className="rt-pick-actions">
      <span className="rt-pick-count">
        {source === 'model'
          ? (groups.find(group => group.key === active)?.channels.join(' · ') ?? '')
          : <>已选 {picked.length} 个
            {diff.added > 0 && <span className="rt-pick-diff is-add">+{diff.added}</span>}
            {diff.removed > 0 && <span className="rt-pick-diff is-remove">−{diff.removed}</span>}</>}
      </span>
      <Button variant="outline" onClick={onClose}>取消</Button>
      <Button disabled={source === 'model' ? !groups.some(group => group.key === active) : !picked.length} onClick={confirm}>
        {source === 'model' ? '使用该模型' : '确定'}
      </Button>
    </div>
  </WorkbenchDialog>
}

/** 路由组编辑页：新建与配置共用同一页，成员模型在新建时就能一次配好。 */
function RoutingEditorPage({ combo, data, onBack, onSaved }: {
  combo?: Combo; data: RoutingData; onBack(): void; onSaved(message: string): Promise<void>
}) {
  /** 打开时的快照：与当前值比对得出是否有未保存的更改；新建时给一份空白草稿 */
  const [initial] = useState(() => ({
    name: combo?.name ?? '',
    models: combo?.models ?? [],
    strategy: (combo?.strategy ?? (data.strategies.includes('fallback') ? 'fallback' : data.strategies[0] ?? 'fallback')) as Strategy,
    stickyLimit: String(combo?.stickyLimit ?? 1),
    source: (combo?.groupBy === 'model' ? 'model' : 'manual') as MemberSource,
    groupKey: combo?.groupKey ?? '',
  }))
  const [name, setName] = useState(initial.name)
  const [models, setModels] = useState<string[]>(initial.models)
  const [strategy, setStrategy] = useState<Strategy>(initial.strategy)
  const [stickyLimit, setStickyLimit] = useState(initial.stickyLimit)
  const [source, setSource] = useState<MemberSource>(initial.source)
  const [groupKey, setGroupKey] = useState(initial.groupKey)
  const [picking, setPicking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [switching, setSwitching] = useState<MemberSource | null>(null)
  const [error, setError] = useState('')
  const live = useRef(true)
  const saveLock = useRef(false)
  /** 未保存的更改：任何字段与打开时的快照不一致即视为已修改 */
  const dirty = name !== initial.name || models.join('\n') !== initial.models.join('\n')
    || strategy !== initial.strategy || stickyLimit !== initial.stickyLimit
    || source !== initial.source || groupKey !== initial.groupKey
  /** 离开编辑页统一走这里：有未保存的更改先确认 */
  const requestLeave = () => { if (saving) return; if (dirty) setDiscarding(true); else onBack() }
  const choices = useMemo(() => [...data.models], [data])
  const byId = useMemo(() => new Map(choices.map(model => [model.id, model])), [choices])
  const allowedStrategies = [...new Set(data.strategies)]
  const invalidModels = models.filter(id => !byId.has(id))
  const groups = data.groups ?? []
  const templateName = combo?.template ? data.templates?.find(row => row.kind === combo.template)?.name ?? combo.template : ''
  const selectedGroup = source === 'model' && groupKey.trim() !== ''
    ? groups.find(group => group.key === modelKeyOf(groupKey))
    : undefined
  const shownModels = source === 'model'
    ? (selectedGroup?.models ?? (combo?.groupBy === 'model' ? (combo.members ?? models) : []))
    : models
  useEffect(() => {
    live.current = true
    return () => { live.current = false }
  }, [])
  const validate = () => {
    if (!allowedStrategies.includes(strategy)) throw new Error('当前策略不可用，请重新选择。')
    if (source === 'model') {
      if (groupKey.trim() === '') throw new Error('请选择要聚合的模型。')
      return
    }
    // 新建必须带成员；历史遗留的空成员组允许改名后再补
    if ((!models.length && !combo) || models.length > 100) throw new Error('请添加 1 至 100 个成员模型。')
    if (new Set(models).size !== models.length) throw new Error('成员不能重复。')
    if (invalidModels.length) throw new Error('存在未知成员，请移除标记的成员。')
  }
  const editModels = (next: string[]) => { setModels(next); setError('') }
  const applyPick = (next: string[], key?: string) => {
    setPicking(false)
    if (key === undefined) { editModels(next); return }
    setGroupKey(key)
    editModels(next)
    if (!name.trim()) setName(groups.find(group => group.key === key)?.label ?? name)
  }
  /** 切换成员来源：手工清单里已有成员时先确认，避免静默清空 */
  const requestSource = (next: string) => {
    const target = next as MemberSource
    if (target === source) return
    if (source === 'manual' && models.length) { setSwitching(target); return }
    switchSource(target)
  }
  const switchSource = (next: MemberSource) => {
    setError(''); setSwitching(null)
    setSource(next)
    setGroupKey('')
    if (next === 'model') setModels([])
  }
  const move = (index: number, direction: number) => {
    const target = index + direction
    if (target < 0 || target >= models.length) return
    const next = [...models]
    const previous = next[index]
    next[index] = next[target]
    next[target] = previous
    editModels(next)
  }
  /** 拖拽排序：把 from 位置的成员移动到 to 位置（仅手工模式） */
  const dragFrom = useRef<number | null>(null)
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const reorder = (from: number, to: number) => {
    if (from === to) return
    const next = [...models]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    editModels(next)
  }
  const save = async () => {
    if (saveLock.current) return
    setError('')
    try {
      if (!name.trim() || name.length > 120 || /[\0\r\n]/.test(name)) throw new Error('请输入有效的路由组名称（最多 120 字）。')
      validate()
      const limit = Number(stickyLimit)
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('粘性回合数必须是 1 至 100 的整数。')
      saveLock.current = true; setSaving(true)
      await management('/routing/save', { combo: {
        ...(combo ? { id: combo.id } : {}), name: name.trim(),
        models: source === 'model' ? shownModels.slice(0, 100) : models,
        strategy, stickyLimit: limit, enabled: combo?.enabled ?? true,
        ...(source === 'model' ? { groupBy: 'model' as const, groupKey: groupKey.trim() } : {}),
      } })
      if (!live.current) return
      await onSaved(combo ? '路由组已保存。' : '路由组已创建。')
      if (live.current) onBack()
    } catch (reason) { if (live.current) setError(failureMessage(reason)) }
    finally { saveLock.current = false; if (live.current) setSaving(false) }
  }
  const canSave = source === 'model' ? groupKey.trim() !== '' : !!models.length || !!combo
  /** 保存状态只做轻提示，挂在名称右侧；新建且未落笔时不占位 */
  const statusText = saving ? '保存中…' : dirty ? '未保存' : combo ? '已保存' : ''
  return <div className="rt-page rt-page-editor">
    <form className="rt-edit-form" onSubmit={event => { event.preventDefault(); void save() }}>
      <header className="rt-edit-head">
        <div className="rt-edit-title">
          <h1 className="rt-edit-name">
            <input className="rt-name-input" aria-label="路由组名称" required maxLength={120} autoFocus={!combo}
              placeholder="未命名路由组" value={name} disabled={saving}
              onChange={event => setName(event.target.value)} />
          </h1>
          <span className={`rt-edit-status${dirty ? ' is-dirty' : ''}`} role="status" aria-live="polite">
            {statusText && <><span className="rt-edit-status-dot" aria-hidden="true" />{statusText}</>}
          </span>
        </div>
        <div className="rt-edit-actions">
          <Button variant="outline" disabled={saving} onClick={requestLeave}><ArrowLeft size={15} aria-hidden="true" />返回</Button>
          <Button type="submit" busy={saving} disabled={saving || !canSave}><Save size={15} />保存</Button>
        </div>
      </header>

      <div className="rt-edit-body">
        {error && <p className="wb-error rt-edit-alert" role="alert"><CircleAlert size={15} />{error}</p>}
        <div className="rt-edit-grid">

          <Card className="rt-edit-card rt-edit-members">
            <div className="rt-edit-card-head">
              <h2>成员模型<small>{shownModels.length}</small></h2>
              <Button variant="outline" size="sm" disabled={saving}
                onClick={() => { setError(''); setPicking(true) }}><Plus size={14} />{source === 'model' ? '选择模型' : '添加模型'}</Button>
            </div>
            {shownModels.length > 0 && <ol className="rt-selected">
              {shownModels.map((id, index) => {
                const model = byId.get(id), invalid = source === 'manual' && invalidModels.includes(id)
                return <li key={id} className={`rt-member${invalid ? ' rt-member-invalid' : ''}${dragIndex === index ? ' is-dragging' : ''}`}
                  draggable={source === 'manual' && !saving}
                  onDragStart={source === 'manual' ? event => {
                    dragFrom.current = index; setDragIndex(index)
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('text/plain', String(index))
                  } : undefined}
                  onDragOver={source === 'manual' ? event => {
                    if (dragFrom.current == null) return
                    event.preventDefault(); event.dataTransfer.dropEffect = 'move'
                  } : undefined}
                  onDrop={source === 'manual' ? event => {
                    event.preventDefault()
                    const from = dragFrom.current
                    dragFrom.current = null; setDragIndex(null)
                    if (from != null) reorder(from, index)
                  } : undefined}
                  onDragEnd={() => { dragFrom.current = null; setDragIndex(null) }}>
                  <span className="rt-grip" aria-hidden="true"><GripVertical size={13} /></span>
                  <span className="rt-position">{index + 1}</span>
                  <div className="rt-model-name"><strong>{model?.name || id}{model && (model.vision === true || contextLabel(model.contextWindow)) && <span className="rt-model-caps" title={[model.vision === true ? '支持视觉输入' : '', contextLabel(model.contextWindow) ? `上下文 ${contextLabel(model.contextWindow)}` : ''].filter(Boolean).join(' · ')}>{model.vision === true && <ImageIcon size={10} aria-label="支持视觉输入" />}{contextLabel(model.contextWindow)}</span>}</strong><small>{id}</small></div>
                  {invalid
                    ? <span className="rt-member-error">未知成员</span>
                    : <span className="rt-model-channel">{model && model.channel !== 'combo' ? channelName(model.channel) : ''}</span>}
                  {source === 'manual' && <div className="rt-member-actions">
                    <Button variant="ghost" size="icon" disabled={saving || index === 0} aria-label={`上移成员 ${model?.name || id}`} title="上移" onClick={() => move(index, -1)}><ArrowUp size={14} /></Button>
                    <Button variant="ghost" size="icon" disabled={saving || index === shownModels.length - 1} aria-label={`下移成员 ${model?.name || id}`} title="下移" onClick={() => move(index, 1)}><ArrowDown size={14} /></Button>
                    <Button variant="ghost" size="icon" disabled={saving} aria-label={`移除成员 ${model?.name || id}`} title="移除成员" onClick={() => editModels(models.filter(member => member !== id))}><X size={14} /></Button>
                  </div>}
                </li>
              })}
            </ol>}
            {shownModels.length > 0
              ? <p className="rt-edit-hint">{source === 'model' ? '成员随模型目录自动同步，无需手工排序' : '拖拽行或点箭头调整顺序，自上而下依次尝试'}</p>
              : <div className="rt-section-empty">
                <Layers3 size={20} aria-hidden="true" />
                <p>{source === 'model'
                  ? (groupKey.trim() ? '该模型当前没有可用渠道' : '还没有选择要聚合的模型')
                  : '还没有添加成员模型'}</p>
                <Button variant="outline" size="sm" disabled={saving}
                  onClick={() => { setError(''); setPicking(true) }}><Plus size={14} />{source === 'model' ? '选择模型' : '添加第一个模型'}</Button>
              </div>}
          </Card>

          <Card className="rt-edit-card rt-edit-rail">
            <p className="rt-rail-head">属性</p>
            {templateName && <p className="rt-rail-note">
              由模板「{templateName}」生成，成员随模型目录自动更新；改动成员或策略后转为普通路由组。
            </p>}
            <div className="rt-rail-fields">
              <label>成员来源
                <select aria-label="成员来源" value={source} disabled={saving} onChange={event => requestSource(event.target.value)}>
                  <option value="manual">手工选择模型</option>
                  <option value="model">按模型聚合各渠道</option>
                </select>
                {source === 'model' && <small className="rt-rail-hint">同名模型的各渠道成员自动同步，随目录刷新。</small>}
              </label>
              <label>选择策略
                <select aria-label="选择策略" value={strategy} disabled={saving} onChange={event => setStrategy(event.target.value as Strategy)}>
                  {!allowedStrategies.includes(strategy) && <option value={strategy} disabled>{strategyName(strategy)}（不可用）</option>}
                  {allowedStrategies.map(value => <option key={value} value={value}>{strategyName(value)}</option>)}
                </select>
                <small className="rt-rail-hint">{strategies[strategy as Strategy]?.detail ?? '以服务返回的策略为准'}</small>
              </label>
              <label>粘性回合数
                <Input type="number" inputMode="numeric" min={1} max={100} step={1} required value={stickyLimit} disabled={saving} onChange={event => setStickyLimit(event.target.value)} />
                <small className="rt-rail-hint">连续命中时保持同一成员的回合数</small>
              </label>
            </div>
          </Card>

        </div>
      </div>
    </form>
    {discarding && <ConfirmDialog tone="default" title="放弃更改" message="有未保存的更改，确定放弃并离开？"
      confirmLabel="放弃更改" onCancel={() => setDiscarding(false)} onConfirm={() => { setDiscarding(false); onBack() }} />}
    {switching && <ConfirmDialog tone="default" title="切换成员来源" message={`切换后已选择的 ${models.length} 个成员将被清空。`}
      confirmLabel="切换并清空" onCancel={() => setSwitching(null)} onConfirm={() => switchSource(switching)} />}
    {picking && <ModelPicker source={source} data={data} current={models} groupKey={groupKey}
      onClose={() => setPicking(false)} onConfirm={applyPick} />}
  </div>
}

export function Routing({ active, host }: { active: boolean; host: Host }) {
  const { data, error: loadError, loading, reload } = useManagementResource<RoutingData>('/routing', active)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  /** 页面内视图：列表 / 新建 / 配置某个路由组。编辑是整页，不用弹窗 */
  const [view, setView] = useState<{ mode: 'new' } | { mode: 'edit'; id: string } | null>(null)
  const [removing, setRemoving] = useState<Combo | null>(null)
  const [busy, setBusy] = useState('')
  const [templateBusy, setTemplateBusy] = useState('')
  const live = useRef(true)
  const lock = useRef(false)
  useEffect(() => {
    live.current = active
    return () => { live.current = false }
  }, [active])
  useEffect(() => {
    if (!live.current || !loadError) return
    showError('无法读取路由配置', loadError, { label: '重试', onClick: () => void reload() })
  }, [loadError])
  const combos = data?.combos ?? []
  const templates = data?.templates ?? []
  const byId = useMemo(() => new Map((data?.models ?? []).map(model => [model.id, model])), [data])
  const modelNameOf = (id: string) => byId.get(id)?.name || id
  const membersOf = (combo: Combo) => combo.members ?? combo.models
  const rows = combos.filter(combo => `${combo.name} ${combo.id} ${membersOf(combo).join(' ')}`.toLowerCase().includes(search.trim().toLowerCase())
    && (filter === 'all' || (filter === 'enabled' ? combo.enabled : !combo.enabled)))
  const blocked = !!busy || !!templateBusy || loading
  const editingCombo = view?.mode === 'edit' ? combos.find(combo => combo.id === view.id) : undefined
  const afterWrite = async (message: string) => {
    if (!live.current) return
    const results = await Promise.allSettled([reload(), host.refresh()])
    if (!live.current) return
    showSuccess(message)
    if (results[1].status === 'rejected') showError('路由配置已保存，但工作台刷新失败', failureMessage(results[1].reason))
  }
  /** 从模板一键建组：成员由服务端按当前模型目录生成，建好直接进配置页。 */
  const createFromTemplate = async (template: Template) => {
    if (lock.current || !template.ready) return
    lock.current = true; setTemplateBusy(template.kind)
    try {
      const result = await management<{ combo?: Combo }>('/routing/template', { kind: template.kind })
      if (!live.current) return
      await afterWrite(`已从模板创建「${result.combo?.name ?? template.name}」。`)
      if (live.current && result.combo) setView({ mode: 'edit', id: result.combo.id })
    } catch (reason) { if (live.current) showError('创建模板路由组失败', failureMessage(reason)) }
    finally { lock.current = false; if (live.current) setTemplateBusy('') }
  }
  /** 启用 / 停用：行内开关，直接落库 */
  const toggle = async (combo: Combo) => {
    if (lock.current) return
    lock.current = true; setBusy(combo.id)
    try {
      const { id, name, models, strategy, stickyLimit, enabled: current, groupBy, groupKey } = combo
      await management('/routing/save', {
        combo: { id, name, models, strategy, stickyLimit, enabled: !current, ...(groupBy === 'model' ? { groupBy, groupKey } : {}) },
      })
      if (!live.current) return
      await afterWrite(combo.enabled ? '路由组已停用。' : '路由组已启用。')
    } catch (reason) { if (live.current) showError('路由组操作失败', failureMessage(reason)) }
    finally { lock.current = false; if (live.current) setBusy('') }
  }
  /** 删除：行内按钮先确认，再落库 */
  const remove = async (combo: Combo) => {
    if (lock.current) return
    lock.current = true; setBusy(combo.id)
    try {
      await management('/routing/remove', { id: combo.id })
      if (!live.current) return
      await afterWrite('路由组已删除。')
    } catch (reason) { if (live.current) showError('路由组操作失败', failureMessage(reason)) }
    finally { lock.current = false; if (live.current) setBusy('') }
  }
  /** 编辑页接管整块内容：新建与配置走同一个整页表单，模型在创建时一次配好 */
  if (view && data) {
    const target = view.mode === 'edit' ? editingCombo : undefined
    if (view.mode === 'new' || target) return <RoutingEditorPage key={target?.id ?? 'new'} combo={target} data={data}
      onBack={() => setView(null)} onSaved={afterWrite} />
  }
  return <div className="wb-page rt-page">
    <div className="rt-toolbar">
      <label className="wb-search"><Search size={15} /><Input aria-label="搜索路由组" placeholder="搜索路由组或成员" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <div className="rt-seg" role="group" aria-label="路由组状态">
        {([['all', '全部'], ['enabled', '已启用'], ['disabled', '已停用']] as const).map(([value, label]) =>
          <button type="button" key={value} aria-pressed={filter === value}
            className={`rt-seg-item${filter === value ? ' is-active' : ''}`} onClick={() => setFilter(value)}>{label}</button>)}
      </div>
      <div className="rt-toolbar-actions">
        {combos.length > 0 && <TemplateMenu templates={templates} disabled={blocked || !data} busy={!!templateBusy}
          onPick={template => void createFromTemplate(template)} />}
        <Button variant="outline" disabled={loading || !data} onClick={() => setView({ mode: 'new' })}><Plus size={15} />新建路由组</Button>
      </div>
    </div>
    <div className="rt-list" role="list" aria-label="路由组列表" aria-busy={loading}>
      {rows.map(combo => {
        const members = membersOf(combo)
        return <div className="rt-item" role="listitem" key={combo.id}>
          <span className={`rt-side-dot${combo.enabled ? ' is-on' : ''}`} aria-hidden="true" />
          <span className="rt-group-name"><strong>{combo.name}</strong><small>{combo.id}</small></span>
          <span className="rt-item-meta">
            <span>{strategyName(combo.strategy)}</span>
            {combo.template && <span className="rt-item-tag" title="成员随模型目录自动更新">模板</span>}
            {combo.groupBy === 'model' && <span className="rt-item-tag">聚合</span>}
            {members.length
              ? <span className="rt-item-count">{members.length} 成员</span>
              : <span className="rt-item-unset">未配置成员</span>}
          </span>
          <Switch checked={combo.enabled} aria-label={`启用路由组 ${combo.name}`} disabled={blocked} onCheckedChange={() => void toggle(combo)} />
          <Button variant="outline" size="sm" disabled={blocked || !data} onClick={() => setView({ mode: 'edit', id: combo.id })}><Settings2 size={14} />配置</Button>
          <Button variant="ghost" className="wb-danger" disabled={blocked || !data} aria-label={`删除路由组 ${combo.name}`} title="删除路由组" onClick={() => setRemoving(combo)}><Trash2 size={15} /></Button>
        </div>
      })}
      {data && combos.length > 0 && !rows.length && <div className="rt-side-empty">没有匹配的路由组<Button variant="ghost" onClick={() => { setSearch(''); setFilter('all') }}>清除筛选</Button></div>}
      {data && !combos.length && <div className="rt-tpl-start">
        <div className="rt-tpl-head">
          <strong>从模板开始</strong>
          <span>用已有模型一键建组，成员随模型目录自动更新</span>
        </div>
        <div className="rt-tpl-grid">
          {templates.map(template => <button type="button" key={template.kind} className="rt-tpl-card"
            disabled={!template.ready || blocked} title={template.ready ? template.detail : template.why}
            onClick={() => void createFromTemplate(template)}>
            <span className="rt-tpl-card-name">{template.name}</span>
            <span className="rt-tpl-card-detail">{template.ready ? template.detail : template.why}</span>
            {template.ready && <span className="rt-tpl-card-members">
              {template.models.slice(0, 2).map(modelNameOf).join(' → ')}{template.models.length > 2 ? ' → …' : ''}
            </span>}
          </button>)}
        </div>
        <p className="rt-tpl-foot">也可以
          <Button variant="ghost" disabled={blocked} onClick={() => setView({ mode: 'new' })}>手工新建</Button>
          ，自行挑选成员与顺序。
        </p>
      </div>}
      {!data && loading && <div className="rt-side-empty"><RefreshCw size={18} />正在读取路由配置…</div>}
    </div>
    {removing && <ConfirmDialog title="删除路由组" message={`删除路由组“${removing.name}”？`}
      detail="删除后成员顺序与策略配置一并移除，已接入该路由组的客户端需要重新选择模型。"
      confirmLabel="确认删除" busy={busy === removing.id} onCancel={() => setRemoving(null)} onConfirm={() => { const target = removing; setRemoving(null); void remove(target) }} />}
  </div>
}
