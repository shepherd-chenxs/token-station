import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Network, Search, ShieldCheck } from 'lucide-react'
import { providers } from 'ofm-provider-list'
import { shared } from 'ofm-shared-client'
import { showError } from './feedback'
import type { Summary } from '../types'

interface Status { closed?: boolean; accounts?: { total: number; enabled: number }; models?: { total: number; disabled: number } }
type Rpc = (method: string, payload?: object) => Promise<any>
const t = Object.assign((key: string) => shared.DICT.zh[key] ?? key, { locale: 'zh' })
const pad2 = (value: number) => String(value).padStart(2, '0')

/**
 * 免费账号渠道页 · Signal Desk 视觉版。
 *
 * 职责边界：本组件只负责页面骨架（仪表条 / 渠道索引 / 详情头部）。
 * 账号登录、凭据、积分与模型管理的全部逻辑仍由 shared.ChannelCard 承载，
 * 通过 CSS 作用域换肤，不重写任何 rpc，避免功能回退。
 */
export function ChannelBrowser({ rpc, summary }: { rpc: Rpc; summary: Summary & { reload?(): void } }) {
  const [statuses, setStatuses] = useState<Record<string, Status>>()

  const [selected, select] = useState(() => providers[0]?.id ?? 'lobsterai')
  const [auto, setAuto] = useState<{ enabled: boolean; running?: boolean; ranToday?: boolean }>()
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const mounted = useRef(false)
  const sequence = useRef(0)
  const detailHeading = useRef<HTMLHeadingElement>(null)

  const reload = useCallback(async () => {
    const started = ++sequence.current
    try {
      const value = await rpc('provider.status', { providers: providers.map(row => row.id) })
      if (!mounted.current || started !== sequence.current) return
      setStatuses(value.statuses ?? {})
    } catch (failure) {
      if (mounted.current && started === sequence.current) {
        showError('无法读取渠道状态', (failure as Error).message, { label: '重试', onClick: () => void reload() })
      }
    }
  }, [rpc])

  useEffect(() => {
    mounted.current = true
    void reload()
    void rpc('usage.autoCheckin', {}).then(value => {
      if (mounted.current) setAuto(value.autoCheckin)
    }).catch(() => {})
    const timer = setInterval(() => { if (!document.hidden) void reload() }, 45000)
    return () => { mounted.current = false; sequence.current++; clearInterval(timer) }
  }, [rpc, reload])

  useEffect(() => {
    if (selected) {
      window.scrollTo({ top: 0, behavior: 'instant' })
      detailHeading.current?.focus({ preventScroll: true })
    }
  }, [selected])

  const onChanged = useCallback(() => {
    void reload()
    window.dispatchEvent(new CustomEvent('ofm:channels'))
    summary.reload?.()
  }, [reload, summary.reload])

  const onError = useCallback((_provider: unknown, failure: Error) => { if (mounted.current) showError('渠道操作失败', failure.message) }, [])

  const connected = providers.filter(provider => statuses?.[provider.id]?.accounts?.enabled && !statuses[provider.id].closed).length
  const accounts = Object.values(statuses ?? {}).reduce((sum, row) => sum + (row.accounts?.total ?? 0), 0)
  const selectedProvider = providers.find(row => row.id === selected) ?? providers[0]
  const selectedIndex = Math.max(0, providers.findIndex(row => row.id === selectedProvider?.id))

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return providers
    return providers.filter(row => row.name.toLowerCase().includes(needle)
      || row.id.toLowerCase().includes(needle)
      || (row.org ?? '').toLowerCase().includes(needle))
  }, [query])

  const checkinText = auto?.running ? '签到进行中' : auto?.ranToday ? '今日签到已执行' : '每日自动签到'
  const selectedStatus = selectedProvider ? statuses?.[selectedProvider.id] : undefined
  const badge = selectedStatus?.closed === true
    ? { label: '已停用', tone: 'off' }
    : selectedStatus?.accounts?.enabled ? { label: '已连接', tone: 'on' } : { label: '未连接', tone: '' }

  return <>
    {/* ── 仪表条 ─────────────────────────────────────────────────────────── */}
    <section className="sd-instrument" aria-label="渠道概览">
      <div className="sd-metric">
        <span className="sd-metric-icon"><Network size={17} strokeWidth={1.7} /></span>
        <div className="sd-metric-body">
          <span className="sd-metric-label">已接入渠道</span>
          <strong className="sd-metric-value">{statuses ? connected : <span className="sd-skeleton" />}<small> / {providers.length}</small></strong>
        </div>
      </div>
      <div className="sd-metric">
        <span className="sd-metric-icon"><ShieldCheck size={17} strokeWidth={1.7} /></span>
        <div className="sd-metric-body">
          <span className="sd-metric-label">本机账号</span>
          <strong className="sd-metric-value">{statuses ? accounts : <span className="sd-skeleton" />}</strong>
        </div>
      </div>
      <div className="sd-checkin">
        <div className="sd-checkin-text">
          <small>AUTO CHECK-IN</small>
          <strong>{checkinText}</strong>
        </div>
        <div className="sd-checkin-control">
          <button type="button" role="switch" aria-label="每日自动签到" aria-checked={auto?.enabled === true}
            className="sd-switch" disabled={!auto || busy} onClick={() => {
              setBusy(true)
              void rpc('usage.autoCheckin', { enabled: !auto?.enabled }).then(value => { if (mounted.current) setAuto(value.autoCheckin) })
                .catch(failure => { if (mounted.current) showError('自动签到设置失败', failure.message) }).finally(() => { if (mounted.current) setBusy(false) })
            }}><span /></button>
        </div>
      </div>
    </section>


    {/* ── 工作区：渠道索引 + 详情 ────────────────────────────────────────── */}
    {selectedProvider ? <section className="sd-workspace" data-testid="provider-detail">
      <aside className="sd-index" aria-label="渠道列表">
        <div className="sd-index-head">
          <h2>渠道索引</h2>
          <span>{pad2(visible.length)} / {pad2(providers.length)}</span>
        </div>
        <div className="sd-index-search">
          <Search size={14} strokeWidth={1.8} />
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索渠道…" aria-label="搜索渠道" />
        </div>
        <ol className="sd-index-list">
          {visible.map(provider => {
            const row = statuses?.[provider.id]
            const tone = row?.closed === true ? 'off' : row?.accounts?.enabled ? 'on' : ''
            return <li key={provider.id}>
              <button type="button" className="sd-index-item" aria-current={provider.id === selected ? 'true' : undefined} onClick={() => select(provider.id)}>
                <span className="sd-index-num">{pad2(providers.findIndex(item => item.id === provider.id) + 1)}</span>
                <span className="sd-index-name">{provider.name}</span>
                <span className="sd-index-state"><span className={`sd-index-dot ${tone}`} />{row?.accounts?.enabled ?? '—'}</span>
              </button>
            </li>
          })}
        </ol>
        {visible.length === 0 && <p className="sd-index-empty">没有匹配的渠道</p>}
      </aside>

      <div className="sd-detail">
        <header className="sd-detail-head">
          <div>
            <div className="sd-detail-kicker">CHANNEL / {pad2(selectedIndex + 1)}</div>
            <h2 tabIndex={-1} ref={detailHeading}>{selectedProvider.name}</h2>
            <p>{selectedProvider.org}</p>
          </div>
          <span className="sd-detail-badge"><span className={`sd-index-dot ${badge.tone}`} />{badge.label}</span>
        </header>
        <shared.ChannelCard key={selectedProvider.id} channel={selectedProvider} status={selectedStatus} rpc={rpc} t={t} onChanged={onChanged} onError={onError} />
        <div className="sd-security-note"><ShieldCheck size={15} /><span>沿用原渠道的登录、续期与额度规则。账号凭据保存在本机独立目录，备份与供应商设置位于「供应商与备份」。</span></div>
      </div>
    </section> : null}
  </>
}
