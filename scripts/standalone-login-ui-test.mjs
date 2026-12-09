import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { createManagement } from '../packages/standalone/management.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.TOKEN_STATION_PLAYWRIGHT_MODULE ?? 'playwright')
let baseUrl
const management = createManagement({
  stores: { settings: { get: () => ({ forwardKey: 'tks-isolated-login-ui-key' }) } },
  info: () => ({ baseUrl }),
})
const server = http.createServer((req, res) => { void management.handleRequest(req, res) })
server.listen(0, '127.0.0.1')
await once(server, 'listening')
baseUrl = `http://127.0.0.1:${server.address().port}`
management.setPort(server.address().port)
const browser = await chromium.launch({
  headless: true,
  ...process.env.TOKEN_STATION_BROWSER_EXECUTABLE ? { executablePath: process.env.TOKEN_STATION_BROWSER_EXECUTABLE } : {},
})
const imageDir = process.env.TOKEN_STATION_UI_SCREENSHOT_DIR
if (imageDir) fs.mkdirSync(imageDir, { recursive: true })
try {
  const errors = []
  const context = await browser.newContext()
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(baseUrl)
  await page.locator('#login-screen').waitFor({ state: 'visible' })
  // 登录页只保留将军令账号登录：手机号 + 密码。
  assert.equal(await page.locator('#login-hub-phone').count(), 1)
  assert.equal(await page.locator('#login-hub-password').count(), 1)
  for (const selector of ['#login-key', '#login-form', '#login-terminal', '#login-command', '#copy-login-command', '.login-help', '.login-divider']) {
    assert.equal(await page.locator(selector).count(), 0, `${selector} 应已从登录页移除`)
  }
  for (const [name, viewport] of [
    ['desktop', { width: 1280, height: 900 }],
    ['mobile', { width: 390, height: 844 }],
    ['narrow', { width: 320, height: 740 }],
  ]) {
    await page.setViewportSize(viewport)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const controls = await page.locator('#login-screen input, #login-screen button').evaluateAll(nodes =>
      nodes.map(node => ({ left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right })))
    assert.ok(controls.every(box => box.left >= 0 && box.right <= viewport.width))
    if (imageDir) await page.screenshot({ path: path.join(imageDir, `login-${name}.png`), fullPage: true })
  }
  // 提交只带手机号与密码，不再夹带本机令牌。
  let payload
  await page.route('**/api/management/login/hub', async route => {
    payload = route.request().postDataJSON()
    await route.fulfill({ status: 401, json: { error: '将军令账号或密码不正确' } })
  })
  await page.locator('#login-hub-phone').fill('15264160947')
  await page.locator('#login-hub-password').fill('secret')
  await page.locator('#login-hub-form button[type=submit]').click()
  await page.locator('#login-error').waitFor()
  assert.deepEqual(payload, { username: '15264160947', password: 'secret' })
  assert.deepEqual(errors, [])
  console.log('login UI: 仅将军令账号登录、三种视口无溢出、认证请求载荷通过')
} finally {
  await browser.close()
  management.dispose()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
