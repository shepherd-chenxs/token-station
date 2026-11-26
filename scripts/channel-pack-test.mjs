/**
 * Mount the published bundle or --source TypeScript against isolated host contracts.
 * No real credentials, profile directories or upstream calls are used.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'

import { verifyChannelCreditsRpc } from './channel-credits-rpc-test.mjs'
import { verifyChannelImagePricing } from './channel-image-pricing-test.mjs'

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ofm-channel-pack-'))
const kernel = new URL('./lib/channel-pack-kernel.mjs', import.meta.url).href

const llmKernel = `data:text/javascript,${encodeURIComponent(`
export * from ${JSON.stringify(kernel)}
export class LlmError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.code = code
    this.status = options?.status
    // 与真实 dsh-llm 的 LlmError 对齐：渠道适配器会从 failure 上读
    // providerRetryAfterMs（429 的 Retry-After 冷却时长）。
    this.failure = Object.freeze({
      message, code,
      ...(options?.status === undefined ? {} : { status: options.status }),
      ...(options?.providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs: options.providerRetryAfterMs }),
    })
  }
}
let nextMessage = 0
export function createUserMessage(value) { return { id: 'fixture-message-' + ++nextMessage, ...value } }
`)}`
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-llm') return { url: llmKernel, shortCircuit: true }
    if (specifier.startsWith('@deepseek-ai/')) return { url: kernel, shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
process.env.DSH_CHANNEL_PACK_STATE_DIR = scratch
process.env.DSH_HOME = scratch
process.env.DSH_OPENAI_GATEWAY_ENABLED = '0'
process.env.QODER_MACHINE_TOKEN_PATH = path.join(scratch, 'machine-token.json')
process.env.QODER_RUNTIME_INFO = path.join(scratch, 'missing-runtime-info.exe')
const savedFetch = globalThis.fetch
const fetched = []
/**
 * 出口替身：默认关闭，只有 issue #762 的 Gemini 配额用例会临时打开。
 * 打开后 `network.fetch` 必须走这里，而不是 `globalThis.fetch`。
 */
const outletState = { active: false, requests: [], respond: undefined }
const outlet = {
  active: () => outletState.active,
  fetch: async (input, init) => {
    outletState.requests.push(String(input instanceof Request ? input.url : input))
    if (outletState.respond === undefined) throw new Error('fixture outlet has no responder')
    return outletState.respond(input, init)
  },
}
let auditFetch
const offlineFetch = async (url, init) => {
  if (auditFetch) return auditFetch(url, init)

  fetched.push(String(url))
  throw new Error('external network is disabled in the channel mount test')
}
globalThis.fetch = offlineFetch
const dispose = []
const routes = []
const adapters = new Map()
const writes = []
const creds = new Map([['OPENCODE_ACCOUNT_EXISTING', { value: '{"api_key":"test-existing-key"}' }]])
const services = {
  profileContext: { home: scratch },
  credentials: {
    resolve: async ref => creds.get(ref),
    describe: async () => undefined,
    set: async (ref, value) => { writes.push(ref); creds.set(ref, { value }) },
    unset: async ref => { writes.push(ref); creds.delete(ref) },
  },
  llm: {
    registerAdapter(providers, adapter) { for (const provider of providers) adapters.set(provider, adapter) },
    listProviders: () => [...adapters.keys()].map(id => ({ id })),
  },
  connection: { fetch: { register: route => { routes.push(route) } } },
}
const ctx = {
  ...services,
  logger: { info() {}, warn() {}, error() {} },
  get: name => services[name],
  provide(name, service) { services[name] = service; this[name] = service },
  effect(callback) { const cleanup = callback(); if (typeof cleanup === 'function') dispose.push(cleanup) },
  inject(names, callback) { if (names.every(name => services[name] !== undefined)) callback(this) },
  emit() {},
}
const unsupportedAccounts = ['unsupported-alpha', 'unsupported-beta'].map(provider => ({
  id: `${provider}-existing`, provider, nickname: 'Historical', enabled: true, refreshable: true,
  credentialRef: `${provider.toUpperCase()}_ACCOUNT_EXISTING`, createdAt: 1, expiresAt: 1,
}))
const unsupportedCredentials = unsupportedAccounts.map(entry => [entry.credentialRef, { value: JSON.stringify({
  access_token: 'fixture-unsupported', refresh_token: 'fixture-refresh', domain: 'unsupported.invalid', expires_at: '1',
}) }])
for (const [ref, value] of unsupportedCredentials) creds.set(ref, value)
const state = {
  accounts: [{
    id: 'opencode-existing', provider: 'opencode', nickname: 'Existing',
    credentialRef: 'OPENCODE_ACCOUNT_EXISTING', enabled: true, refreshable: false, createdAt: 1,
  }, ...unsupportedAccounts],
  disabledModels: {},
}
fs.mkdirSync(path.join(scratch, 'channel-pack'))
fs.writeFileSync(path.join(scratch, 'channel-pack/state.json'), JSON.stringify(state))
try {
  const pack = await import('../vendor/channel-pack/pack.js')
  const { apply } = pack
  apply(ctx, { disableOpencode: true, outlet })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(adapters.has('opencode'), false, 'disabled account provider is not registered')
  assert.equal(adapters.size, 10, 'all other account providers remain registered')
  verifyChannelImagePricing(adapters)
  console.log('ok  十渠道同步图片计价：缺失及默认方法兜底，厂商计价优先，重复图片与已卸载图片正确计数')
  assert.equal(writes.length, 0, 'mount neither creates nor deletes credentials')
  assert.equal(fetched.some(url => url.includes('opencode') || url.includes('models.dev')), false, 'no OpenCode capability/catalog warmup')
  assert.deepEqual(ctx.accountPool.listAccountsByProvider('opencode'), state.accounts.filter(entry => entry.provider === 'opencode'), 'historical account data survives')

  const route = routes.find(row => row.path === '/api/channel-pack')
  assert.ok(route, 'real RPC route is registered')
  const call = async (method, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/channel-pack', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'test', method: 'channel-pack', payload: { method, payload } }),
    }))
    return (await response.json()).result
  }
  for (const [method, payload] of [
    ['opencode.addAccount', { apiKey: 'test-key' }],
    ['opencode.addAnonymous', {}],
    ['account.create', { provider: 'opencode' }],
  ]) {
    const result = await call(method, payload)
    assert.equal(result.ok, false, `${method} fails closed`)
    assert.equal(result.error.code, 'provider-disabled')
  }
  assert.equal((await call('account.list', { provider: 'opencode' })).value.accounts.length, 1)
  assert.equal(writes.length, 0, 'rejected RPCs leave credentials untouched')
  const beforeUnsupportedFetch = fetched.length
  for (const entry of unsupportedAccounts) {
    assert.equal(adapters.has(entry.provider), false, 'unsupported provider is never registered')
    assert.equal(ctx[`${entry.provider}Auth`], undefined, 'unsupported auth service is never mounted')
    for (const [method, payload] of [
      ...['account.create', 'account.list', 'credits.status', 'credits.balances', 'credits.claimAll', 'model.list', 'provider.setEnabled', 'credits.permanentLock'].map(method => [method, { provider: entry.provider }]),
      ...['account.refresh', 'account.test', 'account.retest', 'account.reset', 'account.update', 'account.delete', 'login.poll'].map(method => [method, { accountId: entry.id }]),
      ['account.refresh', { provider: 'cline', accountId: entry.id }],
    ]) {
      const result = await call(method, payload)
      assert.equal(result.ok, false, `${entry.provider} ${method}: fails closed`)
      assert.equal(result.error.code, 'provider-unsupported')
    }
    assert.deepEqual(ctx.accountPool.findAccount(entry.id), entry, 'unsupported account remains intact')
    assert.deepEqual(creds.get(entry.credentialRef), unsupportedCredentials.find(([ref]) => ref === entry.credentialRef)[1])
  }
  assert.equal(writes.length, 0, 'unsupported requests neither write nor delete credentials')
  assert.equal(fetched.length, beforeUnsupportedFetch, 'unsupported requests never contact upstream')
  // A supported channel proves that the automatic run really executed, rather
  // than asserting an empty state after a skipped/failed run.
  await ctx.accountPool.addAccount({ id: 'automatic-loomy', provider: 'loomy', nickname: 'Auto fixture', enabled: true, refreshable: false, credentialRef: 'AUTO_LOOMY_FIXTURE', createdAt: 1 })
  creds.set('AUTO_LOOMY_FIXTURE', { value: '{"token":"fixture"}' })
  const savedClaim = ctx.loomyAuth.claimDailyQuota
  let automaticClaims = 0
  ctx.loomyAuth.claimDailyQuota = async () => { automaticClaims++; return { kind: 'claimed', credit: 1, streakDays: 1, isStreakDay: false } }
  await call('usage.autoCheckin', { enabled: true })
  let automatic
  for (let n = 0; n < 100; n++) {
    automatic = (await call('usage.autoCheckin', {})).value.autoCheckin
    if (!automatic.running && automatic.ranToday) break
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.equal(automatic.ranToday, true, 'automatic check-in actually completed')
  assert.equal(automatic.running, false)
  assert.equal(automatic.channels.some(entry => ['unsupported-alpha', 'unsupported-beta'].includes(entry.provider)), false, 'unsupported accounts are not automatic check-in candidates')
  assert.equal(fetched.length, beforeUnsupportedFetch, 'automatic check-in sends no unsupported upstream request')
  assert.equal(automaticClaims, 1, 'supported channel actually signed in')
  assert.equal(writes.length, 0, 'startup and automatic check-in preserve all historical credentials')
  ctx.loomyAuth.claimDailyQuota = savedClaim
  await ctx.accountPool.removeAccount('automatic-loomy')
  creds.delete('AUTO_LOOMY_FIXTURE')
  console.log(`ok  generated pack: 10 providers, no OpenCode registration/warmup, historical data retained, account RPCs refused`)
  await verifyChannelCreditsRpc({ ctx, call, creds, adapters, outletState })
  console.log('ok  实际渠道 RPC：七渠道仅账号池凭据即可查余额，ZCode 账号池回退及缺凭据反馈')

  // A failed browser callback must become a terminal, readable poll result.
  // Before this regression check, the Gemini placeholder was removed and
  // `login.poll` returned `{ done: false }` forever, so the UI could only show
  // its ten-minute timeout even when Google had already rejected the exchange.
  const fetchBeforeGemini = globalThis.fetch
  let releaseToken, tokenEntered
  const tokenGate = new Promise(resolve => { releaseToken = resolve })
  const tokenStarted = new Promise(resolve => { tokenEntered = resolve })
  globalThis.fetch = async (input, init) => {
    if (String(input).startsWith('https://oauth2.googleapis.com/token')) {
      tokenEntered()
      await tokenGate
      return new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'fixture token exchange failed' }), {
        status: 400, headers: { 'content-type': 'application/json' },
      })
    }
    return savedFetch(input, init)
  }
  try {
    const started = (await call('account.create', { provider: 'gemini' })).value
    assert.ok(started.accountId && started.loginUrl)
    const authorization = new URL(started.loginUrl)
    const callback = new URL(authorization.searchParams.get('redirect_uri'))
    callback.searchParams.set('state', authorization.searchParams.get('state'))
    callback.searchParams.set('code', 'fixture-code')
    const callbackResponse = await savedFetch(callback)
    assert.equal(callbackResponse.status, 200)
    await Promise.race([
      tokenStarted,
      new Promise((_, reject) => setTimeout(() => reject(new Error('fixture token exchange did not start')), 5000).unref()),
    ])
    assert.deepEqual((await call('login.poll', { accountId: started.accountId, provider: 'gemini' })).value, { done: false },
      'callback HTTP 200 precedes asynchronous token settlement')
    releaseToken()
    let failed
    for (let i = 0; i < 100; i++) {
      failed = (await call('login.poll', { accountId: started.accountId, provider: 'gemini' })).value
      if (failed.done) break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.deepEqual(failed, { done: true, success: false, error: 'invalid_grant: fixture token exchange failed' })
    console.log('ok  Gemini OAuth: callback 200 stays pending until token settlement, then poll returns terminal failure')
  } finally {
    releaseToken()
    globalThis.fetch = fetchBeforeGemini
  }

  let bundle
  const window = { __ModuleLoader__: { load: record => { bundle = record } } }
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: 'fragment',
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect() {},
    useMemo: callback => callback(),
    useRef: () => ({ current: null }),
    useCallback: callback => callback,
  }
  new Function('window', fs.readFileSync(new URL('../packages/standalone/frontend/shared/channels-source.js', import.meta.url), 'utf8'))(window)
  const { ChannelsPage } = window.__ofmSharedFactory(name => {
    if (name === 'react') return react
    if (name === 'react-dom') {
      return { createPortal: (children, container) => ({ type: 'portal', children, container }) }
    }
    throw new Error(`the browser half may only require react or react-dom; it asked for "${name}"`)
  }).__test
  const tree = ChannelsPage({ t: key => key, ctx: {}, summary: { channels: { state: 'ready' } } })
  const cards = []
  function visit(node) {
    if (Array.isArray(node)) { node.forEach(visit); return }
    if (node === null || typeof node !== 'object') return
    if (node.props?.channel) cards.push(node.props.channel.id)
    visit(node.children)
  }
  visit(tree)
  assert.equal(cards.length, 13)
  for (const provider of ['opencode', 'unsupported-alpha', 'unsupported-beta']) assert.equal(cards.includes(provider), false)
  assert.ok([...adapters.keys()].every(provider => cards.includes(provider)), 'UI covers every mounted account provider')
  console.log('ok  actual channel page: 13 account cards, OpenCode and unsupported providers removed')

  console.log('ok  共享渠道余额：十渠道能力、失败原因、重试、签到反馈和请求交错')
  console.log('ok  共享渠道卡片：批量开关、单次请求、重复点击保护和失败恢复')

  // The retained OFM anonymous lane still enumerates and streams without any
  // account, independently of the disabled vendored OpenCode provider.
  if (!process.argv.includes('--channels-only')) {
  globalThis.fetch = savedFetch
  const { stubUpstream, chatFrames } = await import('./lib/fake-kernel.mjs')
  const stub = await stubUpstream({ listing: ['mimo-v2.6-flash-free'], answer: () => ({ body: chatFrames('anonymous-ok') }) })
  try {
    process.env.OUR_FREE_MODEL_BASE = stub.base
    const { FreeModelAdapter, ROUTE_MAIN } = await import('../src/adapter.js')
    const { buildCatalog } = await import('../src/catalog.js')
    const model = buildCatalog(['mimo-v2.6-flash-free'])[0]
    const adapter = new FreeModelAdapter({
      state: () => ({
        catalog: [model], membership: { [ROUTE_MAIN]: [model.id] },
        settings: { enabled: true }, attributionUserAgent: 'test/1.0',
      }),
      recordUsage() {}, warn() {},
    })
    assert.ok((await adapter.listModels(ROUTE_MAIN)).some(row => row.id === model.id))
    const chunks = []
    for await (const chunk of adapter.stream({
      provider: ROUTE_MAIN, model: model.id,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    })) chunks.push(chunk)
    assert.ok(JSON.stringify(chunks).includes('anonymous-ok'), 'anonymous response is delivered')
    console.log('ok  retained OFM anonymous lane: model listing and streaming with no account')
  } finally {
    await stub.close()
  }
  }
} finally {
  for (const cleanup of dispose.reverse()) await cleanup()
  globalThis.fetch = savedFetch
  hooks.deregister()
  fs.rmSync(scratch, { recursive: true, force: true })
}
