/**
 * 积分余额日基线与差分的离线单测。
 *
 * 口径：**当日消耗 = 0 点余额 − 当前余额**。今天用最近一次采样当「当前」，
 * 过去某天用次日基线（该日 24 点）。缺基线时必须是 null，不能按 0 或拿当天
 * 最后余额凑数。落盘部分验证「多次采样只更新当前、保留第一次基线」。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

// 渠道包源码用 TS 的 NodeNext 写法，且带 Node 的 strip-only 加载器不支持的
// 参数属性（channel-pack-store.ts）。用项目自己的 esbuild 打成一次性模块再加载。
const require = createRequire(import.meta.url)
const esbuild = await import(pathToFileURL(require.resolve('esbuild')).href)

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tks-credit-ledger-'))
process.env.DSH_CHANNEL_PACK_STATE_DIR = scratch
process.env.DSH_HOME = scratch

const bundle = path.join(scratch, 'credit-ledger.mjs')
await esbuild.build({
  entryPoints: [path.join(import.meta.dirname, '..', 'vendor', 'channel-pack', 'src', 'credit-ledger.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  external: ['@deepseek-ai/*', 'node:*'],
  outfile: bundle,
  logLevel: 'silent',
})
const {
  CREDIT_SNAPSHOT_DAYS,
  creditSpendView,
  readCreditSnapshots,
  recordCreditSnapshot,
} = await import(pathToFileURL(bundle).href)

const ctx = {}
/** UTC+8 日键（与被测模块同一口径；测试侧独立实现，避免用被测实现验证自己）。 */
const utc8DayKey = ts => {
  const shifted = new Date(ts + 8 * 60 * 60 * 1000)
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`
}
const day = offset => utc8DayKey(Date.now() - offset * 24 * 60 * 60 * 1000)
const account = (provider, total, unit = 'credits') => ({ provider, total, unit })
/** 构造一天的快照：默认当前余额与基线相同（即当天还没消耗）。 */
const snap = (accounts, { at = 1, baseline = accounts, baselineAt = at } = {}) => ({ at, accounts, baselineAt, baseline })
const byDay = (view, key) => view.days.find(row => row.day === key)
const accountOf = (row, id) => row.accounts.find(entry => entry.accountId === id)

try {
  // ── 0 点基线：今天 = 基线 − 当前；昨天 = 昨天基线 − 今天基线 ──
  const base = new Map([
    [day(3), snap({ a: account('codearts', 100) }, { at: 1 })],
    [day(1), snap({ a: account('codearts', 70) }, {
      at: 2, baseline: { a: account('codearts', 100) }, baselineAt: 2,
    })],
    [day(0), snap({ a: account('codearts', 50) }, {
      at: 3, baseline: { a: account('codearts', 70) }, baselineAt: 3,
    })],
  ])
  const view = creditSpendView(base, { sinceDays: 7 })
  assert.equal(byDay(view, day(0)).accounts[0].spend, 20, '今天：0 点 70 → 当前 50，消耗 20')
  assert.equal(byDay(view, day(0)).accounts[0].baselineAt, 3, '账号行必须带基线时刻')
  assert.equal(byDay(view, day(1)).accounts[0].spend, 30, '昨天：昨天 0 点 100 → 今天 0 点 70，消耗 30')
  assert.equal(byDay(view, day(1)).accounts[0].balance, 70, '过去一天的目标余额是次日基线')
  assert.equal(byDay(view, day(3)).accounts[0].spend, null, '次日基线缺失（中间整天没跑）必须是 null')
  assert.equal(byDay(view, day(3)).total, null)
  assert.equal(view.todayTotal, 20)
  assert.equal(view.baselineAt, 3, '视图暴露今天的基线时刻')
  assert.equal(view.scopeTotal, 50, '窗口合计 = 20 + 30（null 不参与）')
  assert.equal(view.sampledAt, 3)

  const gained = creditSpendView(new Map([
    [day(1), snap({ a: account('qoder', 120) }, {
      at: 1, baseline: { a: account('qoder', 70) },
    })],
    [day(0), snap({ a: account('qoder', 120) }, { at: 2 })],
  ]), { sinceDays: 7 })
  assert.equal(byDay(gained, day(1)).accounts[0].spend, -50, '昨天 70 → 今天 0 点 120：净增保留负号')

  // ── 缺天不能把多天差值塞进一天 ──
  const sparse = creditSpendView(new Map([
    [day(5), snap({ a: account('trae', 100) }, { at: 1 })],
    [day(0), snap({ a: account('trae', 40) }, { at: 2 })],
  ]), { sinceDays: 7 })
  assert.equal(byDay(sparse, day(5)).total, null, 'day(4) 没有基线，day(5) 无法按 0 点口径计算')
  assert.equal(byDay(sparse, day(0)).total, 0, '今天 0 点 40 → 当前 40，确实是 0')
  assert.equal(sparse.days.length, 2, '没有快照的日期不出行')

  // ── 账号只在单边出现：各按自己的基线，不拿别的账号余额顶替 ──
  const mixed = creditSpendView(new Map([
    [day(1), snap(
      { a: account('codearts', 50), b: account('codearts', 200) },
      { at: 1, baseline: { a: account('codearts', 50), b: account('codearts', 200) } },
    )],
    [day(0), {
      at: 2,
      accounts: { a: account('codearts', 20), c: account('codearts', 999) },
      baselineAt: 2,
      // c 今天才加入：0 点基线里没有它，算不出完整一天。
      baseline: { a: account('codearts', 20) },
    }],
  ]), { sinceDays: 7 })
  const yesterday = byDay(mixed, day(1))
  assert.equal(accountOf(yesterday, 'a').spend, 30, 'a：昨天 50 → 今天 0 点 20')
  assert.equal(accountOf(yesterday, 'b').spend, null, 'b 在今天基线里消失，不能假设计算成 0')
  assert.deepEqual(yesterday.accounts.map(row => row.accountId).sort(), ['a', 'b'], '昨天不存在的账号不凭空出现')
  assert.equal(yesterday.total, 30, '合计只算两边都有基线的账号')
  const today = byDay(mixed, day(0))
  assert.equal(accountOf(today, 'a').spend, 0, '今天基线 20 → 当前 20')
  assert.equal(accountOf(today, 'c').spend, null, 'c 今天才出现，没有 0 点基线')

  // ── 窗口过滤：只影响输出，不影响当天基线 ──
  const windowed = creditSpendView(base, { sinceDays: 1 })
  assert.deepEqual(windowed.days.map(row => row.day), [day(0)])
  assert.equal(windowed.days[0].accounts[0].spend, 20)

  // ── 落盘：多次采样只更新当前，0 点基线必须保留 ──
  recordCreditSnapshot(ctx, day(1), { a: account('qoder', 70) }, 1000)
  recordCreditSnapshot(ctx, day(0), { a: account('qoder', 50) }, 2000)
  recordCreditSnapshot(ctx, day(0), { a: account('qoder', 45) }, 3000)
  const stored = readCreditSnapshots(ctx)
  assert.equal(stored.get(day(0)).accounts.a.total, 45, '同一天多次采样更新当前余额')
  assert.equal(stored.get(day(0)).baseline.a.total, 50, '同一天多次采样不得覆盖基线')
  assert.equal(stored.get(day(0)).baselineAt, 2000, '基线时刻是第一次采样')
  assert.equal(stored.get(day(1)).baseline.a.total, 70, '其他日期保留')
  assert.equal(CREDIT_SNAPSHOT_DAYS, 90)
  const persisted = creditSpendView(stored, { sinceDays: 7 })
  assert.equal(byDay(persisted, day(0)).accounts[0].spend, 5, '今天 0 点 50 → 当前 45，消耗 5')
  assert.equal(byDay(persisted, day(1)).accounts[0].spend, 20, '昨天 70 → 今天 0 点 50，消耗 20')

  // ── 旧版（v1，无 baseline）兼容：把当天余额当作基线 ──
  const file = path.join(scratch, 'channel-pack', 'credit-snapshots.json')
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    days: { [day(0)]: { at: 777, accounts: { a: account('trae', 9) } } },
  }))
  const legacy = readCreditSnapshots(ctx)
  assert.equal(legacy.get(day(0)).baseline.a.total, 9)
  assert.equal(legacy.get(day(0)).baselineAt, 777)
  assert.equal(byDay(creditSpendView(legacy, { sinceDays: 7 }), day(0)).accounts[0].spend, 0)

  fs.writeFileSync(file, '{broken')
  assert.equal(readCreditSnapshots(ctx).size, 0, '损坏文档按「没有快照」处理，不能让页面打不开')

  console.log('ok  积分 0 点基线：今日/昨日差分、缺天归 null、账号单边、基线保留、v1 兼容与损坏容错')
} finally {
  fs.rmSync(scratch, { recursive: true, force: true })
}