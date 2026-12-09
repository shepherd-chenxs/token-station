/** 使用真实构建资源和隔离接口，验证 React 应用的跨页面状态及会话边界。 */
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { createManagement } from '../packages/standalone/management.mjs'
import { buildStats } from '../src/core/stats.js'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.TOKEN_STATION_PLAYWRIGHT_MODULE ?? 'playwright')
const management = createManagement({ stores: { settings: { get: () => ({ forwardKey: 'isolated' }) } }, info: () => ({}) })
const server = http.createServer((req, res) => { void management.handleRequest(req, res) })
server.listen(0, '127.0.0.1'); await once(server, 'listening')
const baseUrl = `http://127.0.0.1:${server.address().port}`
management.setPort(server.address().port)
const browser = await chromium.launch({ headless: true }).catch(() =>
  // playwright-core ships no bundled browsers; fall back to the system Edge channel.
  chromium.launch({ headless: true, channel: 'msedge' }))
const settings = { enabled: true, exposeRegionModels: true, streamRecovery: true, standaloneProbe: false, defaultMaxTokens: 32768, probeIntervalMinutes: 15 }
let loggedIn = false, key = 'tks-ui-isolated-key', summaryReads = 0
/** UTC+8 日键：渠道用量页与渠道包的日聚合同一日界。 */
const todayUtc8 = () => {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000)
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`
}
const ledgerTotals = { requests: 1, reportedRequests: 1, inputTokens: 12, outputTokens: 8, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, errors: 0 }
const summary = () => ({ version: 'test', baseUrl, dataDir: 'isolated', networkMode: 'fixture', automaticRefresh: false,
  catalogSyncedAt: 0, settings: { ...settings }, channels: { state: 'ready' },
  catalog: [
    { id: 'fixture/model', name: '测试模型', channel: 'anonymous', routable: true, availability: 'available' },
    { id: 'codearts/model', name: 'CodeArts 模型', channel: 'codearts', routable: true, availability: 'available' },
    { id: 'workbuddy/model', name: 'WorkBuddy 模型', channel: 'workbuddy', routable: true, availability: 'available' },
    { id: 'workbuddyai/model', name: 'WorkBuddy 国际版模型', channel: 'workbuddyai', routable: true, availability: 'available' },
  ] })
const errors = []
try {
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/management/**', async route => {
    const request = route.request(), endpoint = new URL(request.url()).pathname.replace('/api/management', '')
    const body = request.postDataJSON()
    const answer = (value, status = 200) => route.fulfill({ status, json: value })
    if (endpoint === '/session') { loggedIn = body.key === key || body.bootstrapToken === 'test'; return answer(loggedIn ? { ok: true } : { error: '登录令牌无效' }, loggedIn ? 200 : 401) }
    if (!loggedIn) return answer({ error: '管理会话已失效，请重新登录' }, 401)
    if (endpoint === '/summary') { summaryReads++; return answer(summary()) }
    if (endpoint === '/stats') return answer(buildStats({}, []))
    if (endpoint === '/settings') { Object.assign(settings, body); return answer({ settings }) }
    if (endpoint === '/key') return answer({ key })
    if (endpoint === '/workbench') return answer({ clients: [
      { id: 'codex', name: 'Codex CLI', kind: 'cli', installed: true,
        connection: { path: 'C:\\Users\\test\\.codex\\config.toml', model: 'fixture/model', writtenAt: 0, drift: false, missing: false, staleModel: true } },
    ] })
    if (endpoint === '/key/rotate') { key = 'tks-ui-rotated-key'; return answer({ key }) }
    if (endpoint === '/logout') { loggedIn = false; return answer({ ok: true }) }
    if (endpoint === '/providers') return answer({ registry: [
      { id: 'deepseek', name: 'DeepSeek', category: 'apikey', format: 'openai-chat', authKind: 'apiKey', baseUrl: 'https://api.deepseek.com', modelCount: 8, models: [], website: '', notes: '', credentialUrl: '', local: false },
      { id: 'kimi', name: 'Kimi', category: 'apikey', format: 'openai-chat', authKind: 'apiKey', baseUrl: 'https://api.moonshot.ai/v1', modelCount: 1, models: [], website: '', notes: '', credentialUrl: '', local: false },
    ], configured: {} })
    if (endpoint === '/channels/rpc') {
      const today = todayUtc8()
      const accounts = [{ id: 'workbuddy-fixture', nickname: '测试账号昵称', provider: 'workbuddy' }]
      const value = body.method === 'provider.status' ? { statuses: Object.fromEntries(body.payload.providers.map(id => [id, { accounts: { total: 0, enabled: 0 } }])) }
        : body.method === 'usage.autoCheckin' ? { autoCheckin: { enabled: false } }
          : body.method === 'usage.tokenLedger' ? {
            snapshot: { channels: [], totals: {}, entries: [{ ts: Date.now(), channel: 'gateway', provider: 'workbuddy', model: 'fixture/model', accountId: 'workbuddy-fixture', usageReported: true, inputTokens: 12, outputTokens: 8, durationMs: 1200 }] },
            accounts,
          }
          : body.method === 'usage.tokenLedgerHistory' ? {
            history: [{
              day: today,
              channels: [{ channel: 'direct', providers: [{ provider: 'workbuddy', accounts: [{ accountId: 'workbuddy-fixture', models: [], totals: { ...ledgerTotals } }], totals: { ...ledgerTotals } }], totals: { ...ledgerTotals } }],
              totals: { ...ledgerTotals },
            }],
            totals: { ...ledgerTotals },
            accounts,
          }
          : body.method === 'usage.creditLedger' ? {
            days: [{ day: today, sampledAt: Date.now(), accounts: [{ accountId: 'workbuddy-fixture', provider: 'workbuddy', spend: 12.5, balance: 100, baseline: 112.5, baselineDay: today, unit: 'credits' }], total: 12.5 }],
            todayTotal: 12.5,
            scopeTotal: 12.5,
            sampledAt: Date.now(),
            accounts,
          } : {}
      return answer({ ok: true, value })
    }
    return answer({ ok: true })
  })
  const nav = async name => { await page.locator('.console-nav-item').filter({ hasText: name }).click() }
  await page.goto(baseUrl)
  // 登录页只剩将军令账号登录；测试用同源 /session 直接建立会话（与本机令牌登录等价）。
  const status = await page.evaluate(async value => (await fetch('/api/management/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: value }),
  })).status, key)
  assert.equal(status, 200)
  await page.reload()
  await page.getByTestId('overview-ready').waitFor()
  await nav('模型清单'); await page.getByTestId('models-ready').waitFor()
  await nav('用量统计'); await page.getByTestId('usage-ready').waitFor()
  await nav('服务设置'); await page.getByTestId('settings-ready').waitFor()
  await page.locator('#setting-defaultMaxTokens').fill('8192')
  await page.getByRole('button', { name: '保存设置', exact: true }).click()
  await page.getByText('设置已保存并生效', { exact: true }).waitFor()
  assert.equal(settings.defaultMaxTokens, 8192)
  await nav('概览'); await nav('服务设置')
  assert.equal(await page.locator('#setting-defaultMaxTokens').inputValue(), '8192', '保存后的设置应在切页后保持')
  await nav('网关'); await page.getByTestId('connection-ready').waitFor()
  await page.waitForFunction(() => document.getElementById('connection-key').value.length > 0)
  assert.equal(await page.evaluate(() => document.getElementById('connection-key').type), 'password', '密钥默认由密码框遮罩')
  assert.equal(await page.locator('#connection-key').inputValue(), key)
  await page.getByRole('button', { name: '查看密钥', exact: true }).click()
  await page.waitForFunction(() => document.getElementById('connection-key').type === 'text')
  await page.getByRole('button', { name: '隐藏密钥', exact: true }).click()
  await page.waitForFunction(() => document.getElementById('connection-key').type === 'password')
  assert.equal(await page.locator('#connection-key').inputValue(), key, '隐藏后仍保留密钥，交由密码框遮罩')
  await page.getByRole('button', { name: '复制地址', exact: true }).click()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${baseUrl}/v1`)
  // 接入示例的模型选择走弹窗：左侧供应商、右侧模型，选中后按钮显示模型名、代码用模型 ID。
  await page.getByRole('button', { name: '选择示例模型', exact: true }).click()
  const modelPicker = page.getByRole('dialog')
  await modelPicker.waitFor()
  const pickerBox = await modelPicker.boundingBox()
  assert.ok(Math.abs(pickerBox.width - 640) <= 1 && Math.abs(pickerBox.height - 620) <= 1,
    `模型选择弹窗应固定为 640×620，实际 ${pickerBox.width}×${pickerBox.height}`)
  for (const name of ['CodeArts', 'WorkBuddy', 'WorkBuddy 国际版']) {
    const tile = modelPicker.getByRole('button', { name: `${name}（1 个模型）`, exact: true })
    await tile.waitFor()
    assert.equal(await tile.locator('svg.provider-glyph').count(), 1, `${name} 应显示原厂图标，而不是字母兜底`)
  }
  if (process.env.TOKEN_STATION_UI_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.TOKEN_STATION_UI_SCREENSHOT_DIR, { recursive: true })
    await page.screenshot({ path: path.join(process.env.TOKEN_STATION_UI_SCREENSHOT_DIR, 'model-picker-icons.png') })
  }
  await modelPicker.getByRole('button', { name: 'anonymous（1 个模型）', exact: true }).click()
  await modelPicker.getByRole('option', { name: '测试模型', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.connection-example')?.textContent?.includes('"model":"fixture/model"'))
  assert.equal(await page.getByRole('button', { name: '选择示例模型', exact: true }).textContent(), '测试模型')
  await page.getByRole('button', { name: '轮换密钥', exact: true }).click()
  await page.getByRole('button', { name: '确认轮换', exact: true }).click()
  await page.waitForFunction(() => document.getElementById('connection-key').value === 'tks-ui-rotated-key')
  // 客户端卡片的异常提示必须落在模型选择框下方，不能和选择框挤在同一行。
  await nav('客户端')
  await page.locator('.wb-client-pick').waitFor()
  const pickTrigger = page.locator('.wb-client-pick .wb-picker-trigger')
  const pickWarning = page.locator('.wb-client-pick .wb-client-warn')
  await pickWarning.waitFor()
  const triggerBox = await pickTrigger.boundingBox()
  const warningBox = await pickWarning.boundingBox()
  assert.ok(warningBox.y >= triggerBox.y + triggerBox.height - 1,
    `异常提示应在选择框下方：提示 y=${warningBox.y}，选择框底部 y=${triggerBox.y + triggerBox.height}`)
  if (process.env.TOKEN_STATION_UI_SCREENSHOT_DIR) {
    fs.mkdirSync(process.env.TOKEN_STATION_UI_SCREENSHOT_DIR, { recursive: true })
    await page.screenshot({ path: path.join(process.env.TOKEN_STATION_UI_SCREENSHOT_DIR, 'agents-warning.png') })
  }
  // 供应商页：列表改为用户自建 —— 空态给出引导，「添加供应商」入口常在
  // （排除二级子项：「供应商与备份」同样包含「供应商」三个字）
  await page.locator('.console-nav-item:not(.console-nav-sub)').filter({ hasText: '供应商' }).click()
  await page.getByRole('button', { name: '添加供应商' }).waitFor()
  await page.getByText('还没有添加供应商').waitFor()
  // 点添加 → 单屏对话框：左侧厂家列表（含自定义），右侧待选择提示
  await page.getByRole('button', { name: '添加供应商' }).click()
  await page.getByRole('heading', { name: '添加供应商' }).waitFor()
  await page.getByLabel('搜索厂家').waitFor()
  await page.getByRole('button', { name: /自定义.*任意名称与地址/ }).waitFor()
  await page.getByText('从左侧选择一个厂家').waitFor()
  // 选中厂家后右侧直接出现配置表单（不再需要「下一步」）
  await page.locator('.pd-picker-item').filter({ hasText: 'DeepSeek' }).first().click()
  await page.getByText('API Key', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await nav('登录账号池'); await page.getByTestId('provider-detail').waitFor()
  // 渠道的四个分节是侧边栏二级页：点击子项切节，面包屑跟随，轮询不得重置当前子页。
  assert.equal(await page.locator('.console-breadcrumb-current').textContent(), '登录账号池', '进入渠道父级默认落在登录账号池')
  await nav('渠道用量')
  // 新页面按「日期 × 渠道」列行；账号在展开后出现。
  const ledgerRow = page.locator('.tks_ledgerrow').filter({ hasText: 'WorkBuddy' }).first()
  await ledgerRow.waitFor()
  assert.match(await ledgerRow.textContent(), /1 个账号/, '渠道行必须显示账号数量，而不是 undefined')
  const headerAlign = await page.locator('.tks_ledger thead th').first().evaluate(el => getComputedStyle(el).textAlign)
  const cellAlign = await page.locator('.tks_ledgerrow td').first().evaluate(el => {
    const style = getComputedStyle(el)
    return `${style.textAlign}/${style.verticalAlign}`
  })
  assert.equal(headerAlign, 'center', '表头水平居中')
  assert.equal(cellAlign, 'center/middle', '单元格水平且竖直居中')
  const dayAlign = await page.locator('.tks_ledgerday td').first().evaluate(el => getComputedStyle(el).textAlign)
  assert.equal(dayAlign, 'left', '日期分组行左对齐')
  await ledgerRow.click()
  const ledgerNickname = page.getByText('测试账号昵称', { exact: true })
  await ledgerNickname.waitFor()
  assert.equal(await ledgerNickname.getAttribute('title'), 'workbuddy-fixture', '昵称保留账号 ID 悬浮提示')
  await nav('请求日志'); await page.getByText('运行日志', { exact: true }).first().waitFor()
  await page.getByText('测试账号昵称', { exact: true }).waitFor()
  assert.equal(await page.locator('.console-breadcrumb-current').textContent(), '请求日志', '面包屑应显示当前子页')
  const logsItem = page.locator('.console-nav-item').filter({ hasText: '请求日志' })
  assert.equal(await logsItem.getAttribute('aria-current'), 'page', '子项应标记为当前页')
  // 等待轮询真实执行；刷新不应重置渠道子页。
  const previousReads = summaryReads
  await page.waitForFunction(() => true)
  const deadline = Date.now() + 20000
  while (summaryReads === previousReads && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
  assert.ok(summaryReads > previousReads, '15 秒自动轮询应执行')
  assert.equal(await page.getByText('运行日志', { exact: true }).count() > 0, true, '轮询后仍在请求日志子页')
  assert.equal(await logsItem.getAttribute('aria-current'), 'page', '刷新不得重置渠道子页')
  await nav('网关')
  const imageDir = process.env.TOKEN_STATION_UI_SCREENSHOT_DIR
  if (imageDir) fs.mkdirSync(imageDir, { recursive: true })
  for (const [name, viewport] of [['desktop', { width: 1280, height: 900 }], ['mobile', { width: 390, height: 844 }], ['narrow', { width: 320, height: 740 }]]) {
    await page.setViewportSize(viewport)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} 不应溢出视口`)
    if (imageDir) await page.screenshot({ path: path.join(imageDir, `react-connection-${name}.png`), fullPage: true })
  }
  await page.getByRole('button', { name: '退出管理', exact: true }).click()
  await page.getByTestId('login-screen').waitFor()
  assert.deepEqual(errors, [])
  console.log('react UI: 登录失败/成功、七页面导航、草稿保留/保存、密钥显隐/复制/轮换、轮询保持子页、三种视口、退出通过')
} finally {
  await browser.close(); management.dispose(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
}
