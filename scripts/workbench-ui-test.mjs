import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.TOKEN_STATION_PLAYWRIGHT_MODULE ?? 'playwright')
const linkFile = process.env.TOKEN_STATION_WORKBENCH_URL_FILE ?? '.verify/ui-phase1-url.txt'
const address = fs.readFileSync(linkFile, 'utf8').trim()
const outputDir = path.resolve('.verify/workbench-ui')
fs.mkdirSync(outputDir, { recursive: true })
const browser = await chromium.launch({
  headless: true,
  ...(process.env.TOKEN_STATION_PLAYWRIGHT_EXECUTABLE ? { executablePath: process.env.TOKEN_STATION_PLAYWRIGHT_EXECUTABLE } : {}),
})
const errors = []
let checks = 0
const check = async (name, action) => { await action(); checks++; console.log(`ok ${name}`) }
try {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(address)
  await page.waitForFunction(() => document.querySelector('#login-screen') || document.querySelector('nav.console-nav'))
  if (await page.getByTestId('login-screen').isVisible()) {
    const data = JSON.parse(fs.readFileSync('.verify/ui-phase1-data/settings.json', 'utf8'))
    // 登录页只剩将军令账号登录；脚本用同源 /session 直接建立本机会话。
    await page.evaluate(async key => {
      const response = await fetch('/api/management/session', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }),
      })
      if (!response.ok) throw new Error(`session login failed: ${response.status}`)
    }, data.managementKey ?? data.forwardKey)
    await page.reload()
  }
  const nav = async name => {
    await page.getByRole('navigation', { name: '管理导航' }).getByRole('button', { name, exact: true }).click()
  }
  const api = async (endpoint, body) => page.evaluate(async ({ endpoint, body }) => {
    const response = await fetch('/api/management' + endpoint, {
      method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }, { endpoint, body })
  await page.getByRole('navigation', { name: '管理导航' }).waitFor()
  const runningSummary = await api('/summary')
  assert.equal(runningSummary.body.networkMode, 'fixture', 'UI fixture verification requires the isolated preview service')
  for (const account of (await api('/subscriptions')).body.accounts) {
    if (account.label === 'UI fixture subscription') await api('/subscriptions/remove', { id: account.id })
  }
  await check('all provider presets render before credentials are configured', async () => {
    await nav('供应商')
    await page.locator('.pd-row').first().waitFor()
    const result = await api('/providers')
    assert.equal(result.status, 200)
    assert.equal(result.body.registry.length, 19)
    assert.ok(await page.getByText('未连接', { exact: true }).count() > 0)
    await page.screenshot({ path: path.join(outputDir, 'providers-desktop.png'), fullPage: true })
  })
  await check('provider search and editor operate on real management API', async () => {
    const search = page.getByRole('textbox', { name: /搜索/ })
    await search.fill('DeepSeek')
    await page.waitForFunction(() => document.querySelectorAll('.pd-row').length === 1)
    assert.equal(await page.locator('.pd-row').count(), 1)
    await page.getByRole('button', { name: '连接', exact: true }).click()
    await page.getByRole('dialog').waitFor()
    await page.getByRole('dialog').getByLabel('API Key', { exact: true }).fill('fixture-workbench-key')
    await page.getByRole('dialog').getByRole('button', { name: /保存|连接/ }).last().click()
    await page.waitForFunction(async () => {
      const value = await (await fetch('/api/management/providers')).json()
      return value.configured.deepseek?.hasKey === true
    })
    const saved = await api('/providers')
    assert.equal(JSON.stringify(saved.body).includes('fixture-workbench-key'), false)
    await api('/providers/remove', { providerId: 'deepseek' })
    await page.keyboard.press('Escape')
  })
  await check('subscription import, quota unknown and immediate model publication are real', async () => {
    const account = await api('/subscriptions/import', {
      provider: 'api', label: 'UI fixture subscription', credentials: { apiKey: 'fixture-subscription-key' },
      baseUrl: 'http://127.0.0.1:1/v1', models: ['ui-model'], format: 'openai-chat',
    })
    assert.equal(account.status, 200)
    const row = account.body.accounts.find(item => item.label === 'UI fixture subscription')
    assert.ok(row)
    assert.equal(JSON.stringify(account.body).includes('fixture-subscription-key'), false)
    const summary = await api('/summary')
    assert.ok(summary.body.catalog.some(model => model.id === `subscription:${row.id}/ui-model`))
    await nav('客户端')
    await page.getByText('UI fixture subscription', { exact: true }).waitFor()
    assert.ok(await page.getByText(/未知|未查询/).count() > 0)
    await page.screenshot({ path: path.join(outputDir, 'agents-desktop.png'), fullPage: true })
    await api('/subscriptions/remove', { id: row.id })
    assert.ok(!(await api('/summary')).body.catalog.some(model => model.id === `subscription:${row.id}/ui-model`))
  })
  await check('免费账号渠道 shows retained channels and no removed providers', async () => {
    await nav('免费账号渠道')
    await page.getByLabel('搜索渠道').waitFor()
    assert.equal(await page.getByRole('heading', { name: '免费账号渠道', exact: true }).count(), 1)
    const names = await page.locator('.channel-directory-row h2, .provider-card h2').allTextContents()
    assert.ok(names.length >= 10)
    assert.equal(names.some(name => /CodeBuddy|WorkBuddy/i.test(name)), false)
    await page.screenshot({ path: path.join(outputDir, 'channels-desktop.png'), fullPage: true })
  })
  await check('routing editor saves ordered members and previews actual group capacity', async () => {
    const list = (await api('/routing')).body
    for (const group of list.combos) if (group.name === 'UI routing group') await api('/routing/remove', { id: group.id })
    await nav('路由组')
    await page.getByRole('button', { name: '新建路由组', exact: true }).first().click()
    const editor = page.locator('.rt-detail .rt-editor')
    await editor.getByRole('textbox', { name: /名称|路由组名称/ }).first().fill('UI routing group')
    await editor.getByRole('combobox', { name: '选择策略', exact: true }).selectOption('smart')
    await editor.getByRole('button', { name: '添加模型', exact: true }).click()
    const picker = page.getByRole('dialog')
    await picker.waitFor()
    await picker.locator('.rt-pick-channel').nth(1).click()
    await picker.locator('.rt-pick-row').first().click()
    await picker.getByRole('button', { name: /^添加/ }).click()
    await editor.getByRole('button', { name: /预览/ }).first().click()
    await editor.getByText(/上下文/).first().waitFor()
    await editor.getByRole('button', { name: '保存路由组', exact: true }).click()
    await page.getByText('UI routing group', { exact: true }).waitFor()
    const group = (await api('/routing')).body.combos.find(row => row.name === 'UI routing group')
    assert.equal(group.strategy, 'smart')
    assert.ok(group.models.length)
    await page.screenshot({ path: path.join(outputDir, 'routing-desktop.png'), fullPage: true })
    assert.equal((await api('/routing/remove', { id: group.id })).status, 200)
  })
  for (const [name, viewport] of [
    ['desktop', { width: 1440, height: 1000 }], ['mobile', { width: 390, height: 844 }], ['narrow', { width: 320, height: 740 }],
  ]) {
    await page.setViewportSize(viewport)
    for (const title of ['客户端', '供应商', '免费账号渠道', '路由组']) {
      await check(`${title} ${name} fits viewport`, async () => {
        await nav(title)
        await page.waitForTimeout(250)
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${title} overflow`)
        await page.screenshot({ path: path.join(outputDir, `${title === '供应商' ? 'providers' : title === '免费账号渠道' ? 'router' : title === '路由组' ? 'routing' : 'agents'}-${name}.png`), fullPage: true })
      })
    }
  }
  await check('dark workbench headings and controls remain quiet and readable', async () => {
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
    await nav('客户端')
    await page.locator('.wb-client').first().waitFor()
    const style = await page.locator('.wb-heading').evaluate(element => ({
      before: getComputedStyle(element, '::before').content,
      spacing: getComputedStyle(element).letterSpacing,
      shadow: getComputedStyle(element).textShadow,
    }))
    assert.ok(['none', 'normal', '""'].includes(style.before))
    assert.equal(style.spacing, 'normal' === style.spacing ? 'normal' : '0px')
    assert.equal(style.shadow, 'none')
    await page.screenshot({ path: path.join(outputDir, 'agents-dark-desktop.png') })
  })
  assert.deepEqual(errors, [])
  console.log(`workbench UI: ${checks} checks passed; real service and built assets; screenshots ${outputDir}`)
} finally { await browser.close() }
