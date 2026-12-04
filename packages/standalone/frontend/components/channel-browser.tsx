import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Search } from 'lucide-react'
import { providers } from 'tks-provider-list'
import { shared } from 'tks-shared-client'
import { showError, showSuccess } from './feedback'
import { ConfirmDialog } from './confirm-dialog'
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
  const [credit, setCredit] = useState('')
  const [headActions, setHeadActions] = useState<ReactNode>(null)
  const [backupBusy, setBackupBusy] = useState(false)
  const [pendingImport, setPendingImport] = useState<File | null>(null)
  const backupFile = useRef<HTMLInputElement>(null)
  const onCredit = useCallback((value: string) => setCredit(value), [])
  const onHeadActions = useCallback((node: ReactNode) => setHeadActions(node), [])
  /* 切换渠道时清空上一渠道的余额胶囊与页头操作。必须用「渲染期调整状态」
     而不是 useEffect：子 ChannelCard 挂载 effect 会先推上本渠道的按钮，
     父组件的 effect 随后执行会把刚推上来的按钮清掉（子组件依赖不变不会
     重新推送），页头按钮就消失了。渲染期调整先于子 effect 执行，顺序正确。 */
  const [prevSelected, setPrevSelected] = useState(selected)
  if (prevSelected !== selected) {
    setPrevSelected(selected)
    setCredit('')
    setHeadActions(null)
  }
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
    window.dispatchEvent(new CustomEvent('tks:channels'))
    summary.reload?.()
  }, [reload, summary.reload])

  const onError = useCallback((_provider: unknown, failure: Error) => { if (mounted.current) showError('渠道操作失败', failure.message) }, [])

  /* 全局备份：原「供应商与备份」页搬来，导出/导入覆盖所有渠道而非当前渠道。 */
  const exportBackup = useCallback(async () => {
    setBackupBusy(true)
    try {
      const value = await rpc('backup.export', {})
      const blob = new Blob([JSON.stringify(value.payload, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `tks-channels-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
      showSuccess('备份已导出。')
    } catch (failure) {
      showError('导出失败', (failure as Error).message)
    } finally { setBackupBusy(false) }
  }, [rpc])

  const importBackupFile = useCallback((event: { target: HTMLInputElement }) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (file.size > 8 * 1024 * 1024) { showError('导入失败', '备份文件不能超过 8MB。'); return }
    setPendingImport(file)
  }, [])

  const confirmImport = useCallback(async () => {
    const file = pendingImport
    setPendingImport(null)
    if (!file) return
    setBackupBusy(true)
    try {
      const payload = JSON.parse(await file.text())
      await rpc('backup.import', { payload })
      showSuccess('备份已导入。')
      onChanged()
    } catch (failure) {
      showError('导入失败', (failure as Error).message)
    } finally { setBackupBusy(false) }
  }, [pendingImport, rpc, onChanged])

  const selectedProvider = providers.find(row => row.id === selected) ?? providers[0]

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return providers
    return providers.filter(row => row.name.toLowerCase().includes(needle)
      || row.id.toLowerCase().includes(needle)
      || (row.org ?? '').toLowerCase().includes(needle))
  }, [query])

  const checkinStatus = !auto ? '读取中…' : auto.running ? '签到进行中' : !auto.enabled ? '已关闭' : auto.ranToday ? '今日已执行' : '待执行'
  const selectedStatus = selectedProvider ? statuses?.[selectedProvider.id] : undefined
  const badge = selectedStatus?.closed === true
    ? { label: '已停用', tone: 'off' }
    : selectedStatus?.accounts?.enabled ? { label: '已连接', tone: 'on' } : { label: '未连接', tone: '' }

  return <>
    {/* ── 工作区：渠道索引 + 详情 ────────────────────────────────────────── */}
    {selectedProvider ? <section className="sd-workspace" data-testid="provider-detail">
      <aside className="sd-index" aria-label="渠道列表">
        {/* 自动签到是仪表条精简后唯一保留的控件：贴近账号池本身，不占页面级空间 */}
        <div className="sd-pool-checkin">
          <span className="sd-pool-checkin-label">自动签到</span>
          <span className={`sd-pool-checkin-status ${auto?.running ? 'busy' : auto?.ranToday && auto.enabled ? 'done' : ''}`}>{checkinStatus}</span>
          <button type="button" role="switch" aria-label="每日自动签到" aria-checked={auto?.enabled === true}
            className="sd-switch" disabled={!auto || busy} onClick={() => {
              setBusy(true)
              void rpc('usage.autoCheckin', { enabled: !auto?.enabled }).then(value => { if (mounted.current) setAuto(value.autoCheckin) })
                .catch(failure => { if (mounted.current) showError('自动签到设置失败', failure.message) }).finally(() => { if (mounted.current) setBusy(false) })
            }}><span /></button>
        </div>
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
        {/* 账号备份作用于**整个账号池**（导出文件覆盖全部渠道），因此固定在索引列
            底栏，与顶部「自动签到」同属账号池级操作；切渠道时不重建、不消失。 */}
        <div className="sd-index-foot">
          <span className="sd-index-foot-title">账号池备份</span>
          <span className="sd-index-foot-actions">
            <button type="button" disabled={backupBusy} onClick={() => backupFile.current?.click()}>导入</button>
            <button type="button" disabled={backupBusy} onClick={() => void exportBackup()}>导出</button>
          </span>
        </div>
      </aside>

      <div className="sd-detail">
        <header className="sd-detail-head">
          <div>
            <div className="sd-detail-title">
              <h2 tabIndex={-1} ref={detailHeading}>{selectedProvider.name}</h2>
            </div>
            <p className="sd-detail-meta">
              <span>{selectedProvider.org}</span>
              <span className="sd-detail-tags">
                {credit && <span className="sd-detail-credit">{credit}</span>}
                <span className="sd-detail-badge">
                  <span className={`sd-index-dot ${badge.tone}`} />{badge.label}
                </span>
              </span>
            </p>
          </div>
          <div className="sd-detail-head-side">
            {/* 观测三页已独立成「用量与追踪」组，这里保留一个跳转入口，覆盖
                “在账号池里顺手看该渠道用量”的场景（无需去侧边栏找）。 */}
            <button type="button" className="text-button" onClick={() => window.dispatchEvent(new CustomEvent('tks:navigate', { detail: 'channels-ledger' }))}>查看用量</button>
            {headActions}
          </div>
        </header>
        <shared.ChannelCard key={selectedProvider.id} channel={selectedProvider} status={selectedStatus} rpc={rpc} t={t} onChanged={onChanged} onError={onError} onCredit={onCredit} onHeadActions={onHeadActions} />
        <input ref={backupFile} type="file" hidden accept=".json,application/json" onChange={importBackupFile} />
        {pendingImport && <ConfirmDialog
          title="导入账号备份"
          message="导入会合并备份中的账号凭据、模型开关和积分锁定设置，确认继续吗？"
          detail="同名账号会被备份里的设置覆盖，备份中没有的账号保持不变。"
          confirmLabel="确认导入"
          busy={backupBusy}
          onCancel={() => setPendingImport(null)}
          onConfirm={() => { void confirmImport() }}
        />}
      </div>
    </section> : null}
  </>
}
