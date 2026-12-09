import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { once } from 'node:events'
import { startStandalone } from '../packages/standalone/service.mjs'
import { createWorkbench } from '../packages/standalone/workbench.mjs'

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tks-workbench-http-'))
const upstream = http.createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const input = JSON.parse(Buffer.concat(chunks).toString())
  assert.equal(req.headers.authorization, 'Bearer isolated-subscription-secret')
  assert.equal(input.model, 'http-test')
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end('data: {"choices":[{"delta":{"content":"HTTP_SUBSCRIPTION_OK"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\ndata: [DONE]\n\n')
})
let service
let checks = 0
const check = async (name, action) => { await action(); checks++; console.log(`ok ${name}`) }
try {
  await check('插件态：宿主私有 npm prefix 中的 Codex 也能被识别', async () => {
    const pluginData = path.join(scratch, 'plugin-host', 'externals', 'tokenstation-data')
    const prefix = path.join(scratch, 'plugin-host', 'npm-global')
    fs.mkdirSync(pluginData, { recursive: true })
    fs.mkdirSync(prefix, { recursive: true })
    fs.writeFileSync(path.join(prefix, 'codex.cmd'), '')
    const row = createWorkbench({ dataDir: pluginData, home: scratch, env: { PATH: '' }, platform: 'win32' })
      .clients().find(client => client.id === 'codex')
    assert.equal(row.installed, true)
    assert.equal(row.executable, path.join(prefix, 'codex.cmd'))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  service = await startStandalone({ dataDir: path.join(scratch, 'data'), port: 0, refresh: false,
    subscriptionOptions: { home: path.join(scratch, 'empty-home') }, workbenchOptions: { env: { PATH: '' }, home: scratch },
    logger: { info() {}, warn() {} },
  })
  await service.ready
  const key = JSON.parse(fs.readFileSync(service.keyFile)).forwardKey
  const managementKey = JSON.parse(fs.readFileSync(service.keyFile)).managementKey
  assert.notEqual(managementKey, key)
  const sessionResponse = await fetch(service.url + '/api/management/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: managementKey }),
  })
  assert.equal(sessionResponse.status, 200)
  const managementCookie = sessionResponse.headers.get('set-cookie').split(';')[0]
  const call = async (route, body, authorized = true) => {
    const response = await fetch(service.url + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(authorized ? { authorization: `Bearer ${key}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  const api = async (route, body, authorized = true) => {
    const response = await fetch(service.url + '/api/management' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(authorized ? { cookie: managementCookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  await check('all new management routes require authentication and reject cross-origin requests', async () => {
    const inferenceLogin = await fetch(service.url + '/api/management/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }),
    })
    assert.equal(inferenceLogin.status, 200)
    const inferenceCookie = inferenceLogin.headers.get('set-cookie').split(';')[0]
    for (const route of ['/workbench', '/providers', '/subscriptions', '/subscriptions/discover', '/routing']) {
      assert.equal((await api(route, undefined, false)).status, 401)
      assert.equal((await call('/api/management' + route)).status, 403, 'inference bearer cannot administer the workbench')
      assert.equal((await fetch(service.url + '/api/management' + route, {
        headers: { cookie: inferenceCookie },
      })).status, 403, 'inference key cannot upgrade its privileges through a session')
      assert.equal((await fetch(service.url + '/api/management' + route, {
        headers: { authorization: `Bearer ${key}`, origin: 'http://hostile.invalid' },
      })).status, 403)
    }
    assert.equal((await call('/v1/models', undefined, true)).status, 200)
    assert.equal((await fetch(service.url + '/v1/models', { headers: { authorization: `Bearer ${managementKey}` } })).status, 401)
    assert.equal(JSON.stringify((await api('/summary')).body).includes(managementKey), false)
  })
  await check('provider directory exposes every preset with no stored secret', async () => {
    const before = await api('/providers')
    assert.equal(before.body.registry.length, 19)
    assert.deepEqual(before.body.configured, {})
    const saved = await api('/providers/save', { providerId: 'deepseek', apiKey: 'isolated-provider-secret', enabled: true, models: ['http-test'] })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.configured.deepseek.hasKey, true)
    assert.equal(JSON.stringify(saved).includes('isolated-provider-secret'), false)
    assert.equal((await api('/providers/remove', { providerId: 'deepseek' })).status, 200)
  })
  let account
  await check('import publishes subscription models and real gateway inference uses that account', async () => {
    const imported = await api('/subscriptions/import', {
      provider: 'api', label: 'HTTP fixture', credentials: { apiKey: 'isolated-subscription-secret' },
      baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, models: ['http-test'],
    })
    assert.equal(imported.status, 200)
    account = imported.body.accounts[0]
    const id = `subscription:${account.id}/http-test`
    assert.ok((await api('/summary')).body.catalog.some(row => row.id === id && row.routable))
    const response = await call('/v1/chat/completions', { model: id, messages: [{ role: 'user', content: 'test' }] })
    assert.equal(response.status, 200)
    assert.equal(response.body.choices[0].message.content, 'HTTP_SUBSCRIPTION_OK')
    assert.equal(JSON.stringify(imported).includes('isolated-subscription-secret'), false)
    const usage = (await api('/stats')).body
    assert.equal(usage.requests, 1, 'subscription usage should be counted exactly once')
  })
  await check('unknown quota stays unknown and disabled subscription disappears immediately', async () => {
    const quota = await api('/subscriptions/quota', { id: account.id })
    assert.equal(quota.status, 200)
    assert.equal(quota.body.accounts[0].quota.status, 'unknown')
    assert.equal((await api('/subscriptions/enabled', { id: account.id, enabled: false })).status, 200)
    assert.ok(!(await call('/v1/models')).body.data.some(row => row.id.startsWith(`subscription:${account.id}/`)))
    assert.equal((await api('/subscriptions/remove', { id: account.id })).status, 200)
  })
  await check('an aggregate provider row anchors the routing groups', async () => {
    const saved = await api('/providers/save', {
      providerId: 'deepseek', apiKey: 'isolated-provider-secret', enabled: true, models: ['http-test'],
    })
    assert.equal(saved.status, 200)
    assert.ok((await api('/summary')).body.catalog.some(row => row.id === 'deepseek/http-test'))
  })
  await check('routing CRUD publishes groups, previews capacities and rejects recursive membership', async () => {
    const model = (await api('/summary')).body.catalog.find(row => row.channel !== 'combo').id
    const saved = await api('/routing/save', {
      combo: { name: 'HTTP Routing', models: [model], strategy: 'smart', stickyLimit: 1, enabled: true },
    })
    assert.equal(saved.status, 200)
    const group = saved.body.combos.find(row => row.name === 'HTTP Routing')
    assert.ok((await call('/v1/models')).body.data.some(row => row.id === group.id))
    const preview = await api('/routing/preview', { models: [model], strategy: 'smart' })
    assert.equal(preview.status, 200)
    assert.ok(preview.body.capacity.contextWindow > 0)
    assert.deepEqual(preview.body.order.map(row => row.id), [model])
    assert.equal((await api('/routing/save', { combo: { ...group, models: [group.id] } })).status, 400)
    assert.equal((await api('/routing/remove', { id: group.id })).status, 200)
    assert.ok(!(await call('/v1/models')).body.data.some(row => row.id === group.id))
  })
  await check('a route group can be wired into Codex and Claude Code without leaking the gateway key', async () => {
    const model = (await api('/summary')).body.catalog.find(row => row.channel !== 'combo').id
    const saved = await api('/routing/save', {
      combo: { name: 'Wired Group', models: [model], strategy: 'smart', stickyLimit: 1, enabled: true },
    })
    assert.equal(saved.status, 200)
    const group = saved.body.combos.find(row => row.name === 'Wired Group')
    const before = (await api('/workbench')).body.clients
    const codex = before.find(row => row.id === 'codex')
    assert.equal(codex.supported, true)
    assert.equal(codex.connection, null)
    assert.equal(before.find(row => row.id === 'codex-desktop').supported, false)
    const connected = await api('/workbench/connect', { id: 'codex', model: group.id })
    assert.equal(connected.status, 200)
    assert.equal(connected.body.connection.model, group.id)
    assert.equal(JSON.stringify(connected).includes(key), false)
    const codexFile = path.join(scratch, '.codex', 'config.toml')
    const codexText = fs.readFileSync(codexFile, 'utf8')
    assert.ok(codexText.includes(`experimental_bearer_token = "${key}"`))
    assert.ok(codexText.includes('base_url = "http://'))
    const claude = await api('/workbench/connect', { id: 'claude', model: group.id })
    assert.equal(claude.status, 200)
    assert.equal(JSON.stringify(claude).includes(key), false)
    const claudeFile = path.join(scratch, '.claude', 'settings.json')
    const settings = JSON.parse(fs.readFileSync(claudeFile, 'utf8'))
    assert.equal(settings.env.ANTHROPIC_MODEL, group.id)
    assert.equal(settings.env.ANTHROPIC_AUTH_TOKEN, key)
    assert.equal((await api('/workbench/connect', { id: 'codex-desktop', model: group.id })).status, 400)
    assert.equal((await api('/workbench/disconnect', { id: 'codex' })).status, 200)
    assert.equal((await api('/workbench')).body.clients.find(row => row.id === 'codex').connection, null)
    assert.equal((await api('/workbench/disconnect', { id: 'claude' })).status, 200)
    assert.equal(fs.existsSync(claudeFile), false)
    assert.equal((await api('/routing/remove', { id: group.id })).status, 200)
  })
} finally {
  await service?.close()
  upstream.closeAllConnections()
  await new Promise(resolve => upstream.close(resolve))
  assert.ok(fs.realpathSync(scratch).startsWith(fs.realpathSync(os.tmpdir()) + path.sep))
  fs.rmSync(scratch, { recursive: true, force: true })
}
console.log(`workbench management: ${checks} HTTP integration groups passed`)
