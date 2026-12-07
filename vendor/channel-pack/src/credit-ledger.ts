/**
 * 账号**积分余额**的每日基线与差分（「渠道用量」页的积分列）。
 *
 * ## 口径：当日消耗 = 0 点余额 − 当前余额
 *
 * 渠道包的 Token 账本只搬运 usage 帧里的 token，仓库里没有任何「这一笔扣了
 * 多少积分」的上游字段。能拿到的真实积分读数是**账号余额**（`credits.balances`，
 * 各渠道口径见该端点）。故这里按 **UTC+8 日**保存余额，读取时做差：
 *
 * - 今天：`今日基线余额 − 当前余额`（当前 = 最近一次采样）。
 * - 过去某天：`该日基线余额 − 次日基线余额`（次日 0 点即该日 24 点）。
 *
 * 基线取当天**第一次**采样。服务在 0 点时运行，这次采样就是 0 点余额；若 0 点
 * 没运行，则基线是当天第一次打开/刷新时的余额（UI 会显示基线时刻，绝不假装
 * 是 0 点）。`recordCreditSnapshot` 在同一天多次调用时**只更新当前余额，保留
 * 第一次的基线** —— 否则页面一刷新就把基线覆盖掉了。
 *
 * 正值 = 消耗，负值 = 当日净增（签到/赠送）。差值只表示余额变化，不区分
 * 「消耗」与「过期/回收」——余额本身分不出来，如实呈现净值。
 *
 * ## 单位
 *
 * 不同渠道的余额单位并不统一（积分 / token 额度 / 美元额度）。快照原样保留
 * `unit`，**不做跨渠道换算**；UI 只能把同一单位的数字相加。
 *
 * ⚠️ 缺基线或缺次日基线时 `spend` 为 `null`（页面显示「—」），绝不按 0 处理 ——
 * 0 是「余额没变」，与「没有基线」是两回事。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { resolveChannelPackHome } from './channel-pack-store.js'
import { utc8DayKey } from './token-ledger.js'

/** 独立文档的文件名（与 state.json 同目录）。 */
export const CREDIT_SNAPSHOT_FILE = 'credit-snapshots.json'

/** 快照保留天数（与 Token 历史同窗口）。 */
export const CREDIT_SNAPSHOT_DAYS = 90

/**
 * 同一天内两次采样的最小间隔。
 *
 * 余额查询会逐账号打上游（`credits.balances`），不应在每次打开页面时都跑
 * 一遍。30 分钟既能让「当前余额」跟着消耗走，又不会把面板变成余额轮询器。
 */
export const CREDIT_SAMPLE_INTERVAL_MS = 30 * 60 * 1000

const SCHEMA = 'channel-pack/credit-snapshots/v2'
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** 一个账号在某次快照里的余额。 */
export interface CreditSnapshotAccount {
  /** 账号所属渠道（provider id）。 */
  provider: string
  /** 上游返回的余额数值（已由各渠道归一，单位见 `unit`）。 */
  total: number
  /** 余额单位（`credits` / `token` / `USD` …）；仅用于展示与同单位求和。 */
  unit: string
}

/** 一天的余额：当天基线 + 当天最近一次采样。 */
export interface CreditSnapshotDay {
  /** 当天**最近一次**采样的时刻（毫秒）。 */
  at: number
  /** 当天最近一次的余额。 */
  accounts: Record<string, CreditSnapshotAccount>
  /** 当天**基线**的采样时刻（通常是 UTC+8 0 点第一次采样）。 */
  baselineAt: number
  /** 当天基线的余额；当日消耗以它为起点。 */
  baseline: Record<string, CreditSnapshotAccount>
}

/** 日键 → 当天快照。 */
export type CreditSnapshotMap = Map<string, CreditSnapshotDay>

/** 一个账号在一天里的余额变化。 */
export interface CreditSpendAccountRow {
  accountId: string
  provider: string
  /** 当日净消耗：正 = 消耗，负 = 净增；null = 缺基线或次日基线。 */
  spend: number | null
  /** 目标余额（今天 = 最近采样，过去 = 次日基线）。 */
  balance: number | null
  /** 当天基线余额。 */
  baseline: number | null
  /** 当天基线的采样时刻；null = 当天没有基线。 */
  baselineAt: number | null
  unit: string
}

/** 一天的各账号消耗。 */
export interface CreditSpendDay {
  /** UTC+8 日键。 */
  day: string
  /** 当天最近一次采样的时刻。 */
  sampledAt: number
  /** 当天基线的采样时刻。 */
  baselineAt: number
  accounts: CreditSpendAccountRow[]
  /** 有完整基线的账号净消耗之和；一个都没有时为 null。 */
  total: number | null
}

/** 读取视图。 */
export interface CreditSpendView {
  /** 新在前。 */
  days: CreditSpendDay[]
  /** 今日净消耗（缺基线时为 null）。 */
  todayTotal: number | null
  /** 窗口内有完整基线的净消耗合计。 */
  scopeTotal: number | null
  /** 最近一次采样的时刻；没有任何快照时为 null。 */
  sampledAt: number | null
  /** 今日基线的采样时刻；今天还没采样时为 null。 */
  baselineAt: number | null
}

/** 快照文档的绝对路径；无法定位 home 时返回 undefined（显式降级为不落盘）。 */
function snapshotPath(ctx: Context): string | undefined {
  const home = resolveChannelPackHome(ctx)
  if (home === undefined || home.length === 0) return undefined
  return join(home, 'channel-pack', CREDIT_SNAPSHOT_FILE)
}

/** 把一个未知值归一成账号余额表；坏条目直接丢掉。 */
function readAccounts(raw: unknown): Record<string, CreditSnapshotAccount> {
  const accounts: Record<string, CreditSnapshotAccount> = {}
  if (typeof raw !== 'object' || raw === null) return accounts
  for (const [accountId, item] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof item !== 'object' || item === null) continue
    const row = item as { provider?: unknown; total?: unknown; unit?: unknown }
    if (typeof row.total !== 'number' || !Number.isFinite(row.total)) continue
    accounts[accountId] = {
      provider: typeof row.provider === 'string' ? row.provider : '',
      total: row.total,
      unit: typeof row.unit === 'string' && row.unit.length > 0 ? row.unit : 'credits',
    }
  }
  return accounts
}

/**
 * 读取快照文档。
 *
 * 任何损坏都按「没有快照」处理，绝不抛错 —— 这是统计型数据，读坏了不能让
 * 整个用量页打不开；下次采样会把它写成合法形状。旧版（v1，没有 baseline）
 * 的快照把当天那份余额当作基线，至少能继续显示。
 */
export function readCreditSnapshots(ctx: Context): CreditSnapshotMap {
  const path = snapshotPath(ctx)
  if (path === undefined || !existsSync(path)) return new Map()
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return new Map()
  }
  const days = (parsed as { days?: unknown } | null)?.days
  if (typeof days !== 'object' || days === null) return new Map()
  const out: CreditSnapshotMap = new Map()
  for (const [day, value] of Object.entries(days as Record<string, unknown>)) {
    if (!DAY_RE.test(day)) continue
    if (typeof value !== 'object' || value === null) continue
    const record = value as { at?: unknown; accounts?: unknown; baselineAt?: unknown; baseline?: unknown }
    const at = typeof record.at === 'number' && Number.isFinite(record.at) ? record.at : 0
    const accounts = readAccounts(record.accounts)
    const baseline = record.baseline === undefined ? accounts : readAccounts(record.baseline)
    const baselineAt = typeof record.baselineAt === 'number' && Number.isFinite(record.baselineAt)
      ? record.baselineAt
      : at
    out.set(day, { at, accounts, baselineAt, baseline })
  }
  return out
}

/**
 * 写入某天的余额（更新当前，保留当天基线）。
 *
 * 与 Token 账本的增量写不同：余额是状态量，同一天多次采样只该**覆盖当前值**，
 * 但**第一次的基线必须留下**，否则「0 点余额」会被当天后来的刷新覆盖，当日
 * 消耗就永远算成 0。写盘用临时文件 + rename，崩溃不会留下半个 JSON。
 */
export function recordCreditSnapshot(
  ctx: Context,
  day: string,
  accounts: Record<string, CreditSnapshotAccount>,
  at = Date.now(),
): void {
  const path = snapshotPath(ctx)
  if (path === undefined || !DAY_RE.test(day)) return
  try {
    const snapshots = readCreditSnapshots(ctx)
    const existing = snapshots.get(day)
    snapshots.set(day, {
      at,
      accounts,
      baselineAt: existing?.baselineAt ?? at,
      baseline: existing?.baseline ?? accounts,
    })
    const cutoff = utc8DayKey(Date.now() - (CREDIT_SNAPSHOT_DAYS - 1) * 24 * 60 * 60 * 1000)
    const days: Record<string, CreditSnapshotDay> = {}
    for (const [key, value] of snapshots) {
      if (key < cutoff) continue
      days[key] = value
    }
    mkdirSync(dirname(path), { recursive: true })
    const temporary = `${path}.tmp-${process.pid}`
    writeFileSync(temporary, JSON.stringify({ version: 2, schema: SCHEMA, days }), 'utf8')
    renameSync(temporary, path)
  } catch {
    // 快照落盘失败不影响页面：下次采样会再试。
  }
}

/** 日键的下一天（纯日历运算，不受时区影响）。 */
function nextCalendarDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/**
 * 日快照 → 「每天每个账号消耗多少」。
 *
 * 今天的目标余额是最近一次采样，过去某天的目标余额是**次日基线**（即该日
 * 24 点）。次日没有基线（服务停了整天）时返回 null，而不是拿当天最后余额
 * 凑一个偏小的数。
 *
 * @param snapshots - {@link readCreditSnapshots} 的结果。
 * @param options.sinceDays - 只看最近 N 天（含今天，UTC+8）；省略 = 全部保留期。
 */
export function creditSpendView(
  snapshots: CreditSnapshotMap,
  options: { sinceDays?: number } = {},
): CreditSpendView {
  const raw = options.sinceDays
  const sinceDays = typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? Math.min(Math.max(Math.floor(raw), 1), CREDIT_SNAPSHOT_DAYS)
    : CREDIT_SNAPSHOT_DAYS
  const today = utc8DayKey(Date.now())
  // ⚠️ `utc8DayKey` 内部已做 +8h 平移，这里传原始时刻。
  const cutoff = utc8DayKey(Date.now() - (sinceDays - 1) * 24 * 60 * 60 * 1000)
  const keys = [...snapshots.keys()].filter(day => DAY_RE.test(day)).sort()

  const days: CreditSpendDay[] = []
  let todayTotal: number | null = null
  let todayBaselineAt: number | null = null
  let scopeTotal = 0
  let scopeHas = false
  let sampledAt: number | null = null

  for (let index = 0; index < keys.length; index += 1) {
    const day = keys[index]
    const snapshot = snapshots.get(day)
    if (snapshot === undefined) continue
    if (sampledAt === null || snapshot.at > sampledAt) sampledAt = snapshot.at
    if (day > today || day < cutoff) continue

    const isToday = day === today
    const nextDay = keys[index + 1]
    // 只有「次日」的基线才能当作该日 24 点；中间缺天时无法拆分，保持 null。
    const nextIsCalendarDay = nextDay !== undefined && nextCalendarDay(day) === nextDay
    const target = isToday
      ? snapshot.accounts
      : (nextIsCalendarDay ? snapshots.get(nextDay)?.baseline : undefined)
    const baseline = snapshot.baseline ?? {}
    const accountIds = new Set([
      ...Object.keys(baseline),
      ...Object.keys(target ?? {}),
    ])
    const accounts: CreditSpendAccountRow[] = []
    let total = 0
    let has = false
    for (const accountId of accountIds) {
      const from = baseline[accountId]
      const to = target?.[accountId]
      // 基线里没有的账号（当天新加入）算不出完整一天，保持 null。
      const spend = from === undefined || to === undefined ? null : from.total - to.total
      accounts.push({
        accountId,
        provider: from?.provider ?? to?.provider ?? '',
        spend,
        balance: to?.total ?? null,
        baseline: from?.total ?? null,
        baselineAt: from === undefined ? null : snapshot.baselineAt,
        unit: from?.unit ?? to?.unit ?? 'credits',
      })
      if (spend !== null) {
        total += spend
        has = true
      }
    }
    // 消耗大的在前；缺基线的垫底（null 不参与排序）。
    accounts.sort((a, b) => (b.spend ?? -Number.MAX_VALUE) - (a.spend ?? -Number.MAX_VALUE))
    days.push({ day, sampledAt: snapshot.at, baselineAt: snapshot.baselineAt, accounts, total: has ? total : null })
    if (isToday) {
      todayTotal = has ? total : null
      todayBaselineAt = snapshot.baselineAt
    }
    if (has) {
      scopeTotal += total
      scopeHas = true
    }
  }

  days.sort((a, b) => b.day.localeCompare(a.day))
  return {
    days,
    todayTotal,
    scopeTotal: scopeHas ? scopeTotal : null,
    sampledAt,
    baselineAt: todayBaselineAt,
  }
}