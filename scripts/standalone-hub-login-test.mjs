/**
 * 词元驿站接将军令：产品域必须是 token-station。
 *
 * 这里不连真中枢，起一个只认 product-login / me 的假将军令，钉三件事：
 *   ① 登录请求带 product=token-station；
 *   ② 拿到会话后问 /v1/me，确认它确实是词元驿站账号；
 *   ③ 中枢说密码不对时原样 401，别把失败伪装成"中枢挂了"。
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'

import { hubBaseUrl, loginWithHub } from '../packages/standalone/hub-login.mjs'

function startHub(handler) {
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    let body = null
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') } catch { /* 空体 */ }
    const out = await handler({ method: req.method, url: req.url, headers: req.headers, body })
    res.writeHead(out.status ?? 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(out.body ?? {}))
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise(done => { server.closeAllConnections(); server.close(done) }),
    }))
  })
}

const phone = '15264160947'
const seen = []
let meProduct = 'token-station'
let loginStatus = 200

const hub = await startHub(({ url, headers, body }) => {
  seen.push({ url, headers, body })
  if (url === '/v1/auth/product-login') {
    if (loginStatus !== 200) {
      return { status: loginStatus, body: { error: { code: 'H1004', message: '手机号或密码不对' } } }
    }
    return { body: { session: 'sess_token_station', account: { id: 'acc_tks', product: 'token-station' } } }
  }
  if (url === '/v1/me') {
    return { body: { id: 'acc_tks', product: meProduct, login: phone, name: null } }
  }
  return { status: 404, body: { error: { code: 'H3004', message: '没有这个接口' } } }
})

process.env.TOKEN_STATION_HUB = hub.url
try {
  assert.equal(hubBaseUrl(), hub.url)

  const out = await loginWithHub({ username: phone, password: 'tks-pass-456' })
  assert.equal(out.account.product, 'token-station')
  assert.equal(out.account.login, phone)
  assert.equal(seen[0].url, '/v1/auth/product-login')
  assert.equal(seen[0].body.product, 'token-station', '登录必须带产品域')
  assert.equal(seen[0].headers['content-type'], 'application/json')
  assert.equal(seen[1].url, '/v1/me')
  assert.equal(seen[1].headers.authorization, 'Bearer sess_token_station')

  // 旧中枢忽略 product：/me 回的是班底账号，不能放行
  meProduct = 'bandi'
  await assert.rejects(
    () => loginWithHub({ username: phone, password: 'tks-pass-456' }),
    (error) => error.statusCode === 403 && /不是词元驿站的账号/.test(error.message),
  )

  // 密码不对：中枢回 401，页面要能原样显示"手机号或密码不对"
  meProduct = 'token-station'
  loginStatus = 401
  await assert.rejects(
    () => loginWithHub({ username: phone, password: 'wrong-pass' }),
    (error) => error.statusCode === 401 && /H1004/.test(error.message),
  )

  /*
   * 管理路由：登录前入口必须同源；成功就发本机管理会话（cookie 能换出 /logout），
   * 将军令回 401 时原样 401 —— 页面直接显示"手机号或密码不对"。
   */
  loginStatus = 200
  const { createManagement } = await import('../packages/standalone/management.mjs')
  let baseUrl
  const management = createManagement({
    stores: { settings: { get: () => ({ forwardKey: 'unused-local-key' }) } },
    info: () => ({ baseUrl, dataDir: 'F:\\tks-hub-login-test' }),
  })
  const server = http.createServer((req, res) => { void management.handleRequest(req, res) })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  baseUrl = `http://127.0.0.1:${port}`
  management.setPort(port)
  const source = { origin: baseUrl, 'sec-fetch-site': 'same-origin' }
  const post = (body = {}, headers = source) => fetch(`${baseUrl}/api/management/login/hub`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  try {
    assert.equal((await post({ username: phone, password: 'tks-pass-456' }, {})).status, 403)
    assert.equal((await post({ username: phone, password: 'tks-pass-456' }, {
      ...source, origin: 'https://evil.example',
    })).status, 403)

    const ok = await post({ username: phone, password: 'tks-pass-456' })
    assert.equal(ok.status, 200)
    assert.equal((await ok.json()).account.product, 'token-station')
    const cookie = String(ok.headers.get('set-cookie') ?? '').split(';')[0]
    assert.match(cookie, /^tks_management_\d+=/)

    const loggedOut = await fetch(`${baseUrl}/api/management/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: '{}',
    })
    assert.equal(loggedOut.status, 200, '登录后拿到的 cookie 必须是可用会话')
    const anonymous = await fetch(`${baseUrl}/api/management/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(anonymous.status, 401)

    loginStatus = 401
    const bad = await post({ username: phone, password: 'wrong-pass' })
    assert.equal(bad.status, 401)
    assert.match((await bad.json()).error, /H1004/)
  } finally {
    management.dispose()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
} finally {
  delete process.env.TOKEN_STATION_HUB
  await hub.close()
}

console.log('ok standalone-hub-login')
