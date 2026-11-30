import { useMemo, useState } from 'react'
import { Check, Info, Route, Search } from 'lucide-react'
import { providers } from 'ofm-provider-list'
import { Input } from './ui'
import { ProviderIcon } from './provider-icon'
import { WorkbenchDialog } from './workbench-dialog'
import type { Model } from '../types'

export interface RouteGroup { id: string; name: string; enabled?: boolean; models?: string[] }

const providerName = (id: string) => providers.find(provider => provider.id === id)?.name ?? id

/** 模型/路由组选择弹窗：左侧路由组与供应商图标栏，右侧候选列表。 */
export function ModelPickerDialog({ title, hint, catalog, routes, current, busy, onClose, onPick }: {
  title: string; hint?: string; catalog: Model[]; routes: RouteGroup[]; current: string
  busy: boolean; onClose(): void; onPick(model: string): void
}) {
  const [query, setQuery] = useState('')
  const selectable = useMemo(() => catalog.filter(model => model.routable !== false && !model.hiddenByUser && model.channel !== 'combo'), [catalog])
  const providerRows = useMemo(() => {
    const counts = new Map<string, number>()
    for (const model of selectable) counts.set(model.channel, (counts.get(model.channel) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => providerName(a[0]).localeCompare(providerName(b[0]), 'zh-CN'))
  }, [selectable])
  /* 没有路由组时默认落到第一个有模型的供应商 —— 否则弹窗一打开就是
     「尚无路由组」的空列表，用户还得自己点左侧图标才知道该去哪找模型。 */
  const [category, setCategory] = useState(routes.length > 0 ? 'combo' : providerRows[0]?.[0] ?? 'combo')
  const keyword = query.trim().toLowerCase()
  const models = selectable.filter(model => model.channel === category
    && `${model.id} ${model.name}`.toLowerCase().includes(keyword))
  const groups = routes.filter(route => `${route.id} ${route.name}`.toLowerCase().includes(keyword))
  const picked = (id: string) => { if (!busy) onPick(id) }
  return <WorkbenchDialog title={title} onClose={onClose} busy={busy}>
    <div className="wb-picker">
      <label className="wb-search wb-picker-search"><Search size={15} />
        <Input autoFocus aria-label="搜索模型或路由组" placeholder="筛选，或输入任意模型 ID" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="wb-picker-body">
        <nav className="wb-picker-side" aria-label="类别">
          <button type="button" className={`wb-picker-cat${category === 'combo' ? ' is-active' : ''}`}
            title={`路由组 · ${routes.length} 个`} aria-label={`路由组（${routes.length} 个）`} onClick={() => setCategory('combo')}>
            <span className="wb-app-icon is-green"><Route size={16} /></span>
          </button>
          {providerRows.map(([id, count]) => <button type="button" key={id} className={`wb-picker-cat${category === id ? ' is-active' : ''}`}
            title={`${providerName(id)} · ${count} 个模型`} aria-label={`${providerName(id)}（${count} 个模型）`} onClick={() => setCategory(id)}>
            <span className="wb-app-icon"><ProviderIcon id={id} name={providerName(id)} /></span>
          </button>)}
          {!providerRows.length && <p className="wb-picker-side-empty">暂无供应商</p>}
        </nav>
        <div className="wb-picker-list" role="listbox" aria-label="可接入的目标">
          {category === 'combo'
            ? <>
              {groups.map(route => <button type="button" role="option" aria-selected={current === route.id} key={route.id}
                className={`wb-picker-row${current === route.id ? ' is-active' : ''}`} disabled={busy} onClick={() => picked(route.id)}>
                <span className="wb-app-icon is-green"><Route size={16} /></span>
                <span className="wb-picker-row-name"><strong>{route.name}</strong><small>{route.id}</small><span>{route.models?.length ?? 0} 个成员</span></span>
                {current === route.id && <Check size={16} className="wb-picker-check" />}
              </button>)}
              {!groups.length && <p className="wb-picker-empty">{routes.length ? '没有匹配的路由组' : '尚无路由组，可先到「路由组」页创建'}</p>}
            </>
            : <>
              {models.map(model => <button type="button" role="option" aria-selected={current === model.id} key={model.id}
                className={`wb-picker-row${current === model.id ? ' is-active' : ''}`} disabled={busy} onClick={() => picked(model.id)}>
                <span className="wb-app-icon"><ProviderIcon id={model.channel} name={providerName(model.channel)} /></span>
                <span className="wb-picker-row-name"><strong>{model.name || model.id}</strong></span>
                {current === model.id && <Check size={16} className="wb-picker-check" />}
              </button>)}
              {!models.length && <p className="wb-picker-empty">没有匹配的模型</p>}
            </>}
        </div>
      </div>
      <p className="wb-picker-hint"><Info size={13} /><span>{hint ?? '选中即接入本机网关；路由组的成员增减会自动跟随。'}</span></p>
    </div>
  </WorkbenchDialog>
}