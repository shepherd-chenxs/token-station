/**
 * The aggregate lane, offline.
 *
 * The lane makes four promises, and each one is checkable without a network:
 *
 * 1. **Rows** — a provider contributes models only when the user's config makes
 *    it dialable: enabled, keyed where the registry demands a key, and pointed
 *    at an endpoint that can actually be composed.
 * 2. **Resolution** — one provider, one effective credential/host/header set,
 *    shared by the poster and both probes; an unresolvable provider fails with
 *    a code outside the retryable set.
 * 3. **Turn** — a streamed answer reaches `onData` untouched; a JSON answer to a
 *    streamed request is synthesised into the frame sequence that row's wire
 *    decodes; refusals classify into the harness vocabulary.
 * 4. **Keys** — no thrown error, however talkative the provider's 401 body, ever
 *    contains the credential.
 *
 * The transport is a real `node:http` server on 127.0.0.1 whose reply each test
 * scripts; the provider records are the shipped registry, so the base URLs the
 * tests override are the ones users would override.
 *
 * Run: node scripts/aggregate-test.mjs
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { AGGREGATE_CHANNEL, buildAggregateCatalog, fetchProviderModels, isAggregateEntry, postAggregateStreamed, resolveProvider, testProvider } from '../src/aggregate.js'
import { UpstreamError } from '../src/http.js'
import { toClaudeMessages } from '../src/messages.js'
import { parseProviderModelId } from '../src/providers/index.js'
import { finishReason, readStream } from '../src/stream.js'

let failures = 0
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`}`)
}
const checkAsync = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`) }
  catch (error) { failures++; console.log(`FAIL ${name} — ${error?.message ?? error}`) }
}
/** Run a thunk and return whatever it threw, or null. */
const thrown = fn => {
  try { fn(); return null } catch (error) { return error }
}
/** One decoded payload list through the plugin's own stream reader. */
async function decode(payloads, wire) {
  const lines = (async function * () { for (const payload of payloads) yield payload })()
  const reader = readStream(lines, wire, new Map())
  const chunks = []
  while (true) {
    const row = await reader.next()
    if (row.done) return { chunks, outcome: row.value }
    chunks.push(row.value)
  }
}
/** A port nothing listens on: bind, read the number, close. */
async function closedPort() {
  const server = http.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

// ── 1. the catalog, pure ─────────────────────────────────────────────────────
const catalogConfig = {
  enabled: true,
  providers: {
    siliconflow: { enabled: true, apiKey: 'k-siliconflow' },
    minimax: { enabled: true },
    deepseek_bridge: { enabled: true, apiKey: 'k-dsf-bridge' },
    'not-a-provider': { enabled: true, apiKey: 'k' },
    glm: { enabled: true, apiKey: 'k-glm' },
    baidu: { enabled: true, apiKey: 'k-baidu' },
    kimi: { enabled: true, apiKey: 'k-kimi', discovered: ['kimi-k2.5'] },
    zai_api: { enabled: true, apiKey: 'k-zai', models: ['custom-a', 'custom-b'], discovered: ['live-x'] },
    deepseek: { enabled: false, apiKey: 'k-deepseek' },
  },
}
const rows = buildAggregateCatalog(catalogConfig)
const ids = rows.map(entry => entry.id)
const row = id => rows.find(entry => entry.id === id)

check('an enabled apiKey provider with a key contributes its registry models',
  ids.includes('siliconflow/deepseek-ai/DeepSeek-V4-Pro') && ids.includes('siliconflow/deepseek-ai/DeepSeek-V4-Flash'), true)
check('an enabled apiKey provider with no key is skipped', ids.some(id => id.startsWith('minimax/')), false)
check('a local provider contributes its registry models once keyed',
  ids.includes('deepseek_bridge/deepseek-chat'), true)
check('an unknown provider id is skipped', ids.some(id => id.startsWith('not-a-provider/')), false)
check('a disabled provider is skipped', ids.some(id => id.startsWith('deepseek/')), false)
check('the user\'s models override replaces the registry list',
  ids.filter(id => id.startsWith('zai_api/')), ['zai_api/custom-a', 'zai_api/custom-b'])
check('a configured models list is marked static', row('zai_api/custom-a').source, 'static')
check('a discovered list is served and marked discovered', row('kimi/kimi-k2.5').source, 'discovered')
check('the registry format maps to the plugin wire',
  [row('siliconflow/deepseek-ai/DeepSeek-V4-Pro').wire, row('glm/glm-5.3').wire],
  ['chat', 'messages'])
check('the registry format rides the row too',
  [row('siliconflow/deepseek-ai/DeepSeek-V4-Pro').format, row('glm/glm-5.3').format],
  ['openai-chat', 'anthropic-messages'])
check('every row is an aggregate row with provider/model identity',
  rows.every(entry => entry.channel === AGGREGATE_CHANNEL && isAggregateEntry(entry)
    && entry.id === `${entry.providerId}/${entry.modelId}`), true)
check('every id round-trips through parseProviderModelId', rows.every(entry => {
  const parsed = parseProviderModelId(entry.id)
  return parsed !== null && parsed.providerId === entry.providerId && parsed.modelId === entry.modelId
}), true)
check('published capacities ride the row',
  [row('baidu/deepseek-v4-pro').contextWindow, row('baidu/deepseek-v4-pro').maxOutput], [1048576, 32768])
check('a row with no published capacity falls back to the plugin defaults',
  [row('siliconflow/deepseek-ai/DeepSeek-V4-Pro').contextWindow, row('siliconflow/deepseek-ai/DeepSeek-V4-Pro').maxOutput,
    row('siliconflow/deepseek-ai/DeepSeek-V4-Pro').vision, row('siliconflow/deepseek-ai/DeepSeek-V4-Pro').reasoning],
  [131072, 32768, false, true])
check('a row declares no provider-native menu, so the shared ladder is the control',
  [row('siliconflow/deepseek-ai/DeepSeek-V4-Pro').efforts, row('siliconflow/deepseek-ai/DeepSeek-V4-Pro').canDisableThinking], [undefined, true])
check('the name is provider-first, the other lanes\' tag-first shape',
  row('baidu/deepseek-v4-pro').name, 'Baidu Qianfan DeepSeek V4 Pro')
check('the section switch off means no rows at all',
  buildAggregateCatalog({ enabled: false, providers: { siliconflow: { enabled: true, apiKey: 'k' } } }), [])
check('a config with no providers object builds nothing',
  [buildAggregateCatalog(undefined), buildAggregateCatalog({})], [[], []])
check('isAggregateEntry refuses other lanes\' rows',
  [isAggregateEntry({ channel: 'anonymous' }), isAggregateEntry({ id: 'x' }), isAggregateEntry(null)], [false, false, false])


// ── 1b. custom (user-defined) providers ──────────────────────────────────────
// Custom providers live entirely in the settings entry (`custom`, `name`,
// `format`) and resolve through the same catalog/gateway path as presets, so
// the checks mirror section 1 with a synthetic registry record.
const customConfig = {
  enabled: true,
  providers: {
    'custom-my-relay': { custom: true, enabled: true, apiKey: 'k-relay', name: '我的中转站', format: 'openai-chat', baseUrl: 'https://relay.example.com/v1', models: ['gpt-x', 'claude-y'] },
    'custom-anthropic': { custom: true, enabled: true, apiKey: 'k-a', name: 'Anthropic 兼容网关', format: 'anthropic-messages', baseUrl: 'https://a.example.com', models: ['claude-z'] },
    'custom-responses': { custom: true, enabled: true, apiKey: 'k-r', name: 'Responses 网关', format: 'openai-responses', baseUrl: 'https://r.example.com', models: ['resp-1'] },
    'custom-no-name': { custom: true, enabled: true, apiKey: 'k', format: 'openai-chat', baseUrl: 'https://x.example.com' },
    'custom-no-format': { custom: true, enabled: true, apiKey: 'k', name: '无协议', baseUrl: 'https://x.example.com' },
    'custom-off': { custom: true, enabled: false, apiKey: 'k', name: '停用的', format: 'openai-chat', baseUrl: 'https://y.example.com' },
  },
}
const customRows = buildAggregateCatalog(customConfig)
const customRow = id => customRows.find(entry => entry.id === id)
check('a custom provider contributes its roster models',
  customRows.filter(entry => entry.providerId === 'custom-my-relay').map(entry => entry.id),
  ['custom-my-relay/gpt-x', 'custom-my-relay/claude-y'])
check('a custom row carries the user name, not the id',
  customRow('custom-my-relay/gpt-x').name, '我的中转站 Gpt X')
check('a custom openai-chat entry rides the chat wire', customRow('custom-my-relay/gpt-x').wire, 'chat')
check('a custom anthropic entry rides the messages wire', customRow('custom-anthropic/claude-z').wire, 'messages')
check('a custom responses entry rides the responses wire', customRow('custom-responses/resp-1').wire, 'responses')
check('a custom entry without a name is skipped', customRows.some(entry => entry.id.startsWith('custom-no-name/')), false)
check('a custom entry without a format is skipped', customRows.some(entry => entry.id.startsWith('custom-no-format/')), false)
check('a disabled custom entry is skipped', customRows.some(entry => entry.id.startsWith('custom-off/')), false)


// ── 2. provider resolution ───────────────────────────────────────────────────
const unknown = thrown(() => resolveProvider({}, 'not-a-provider'))
check('an unknown provider id throws an UpstreamError', unknown instanceof UpstreamError, true)
check('...with a request-defect code', unknown?.code, 'CLIENT_ERROR')
const missingKey = thrown(() => resolveProvider({ providers: { siliconflow: { enabled: true } } }, 'siliconflow'))
check('a missing key throws a credential code', missingKey?.code, 'INVALID_CREDENTIAL')
check('...naming the provider, never a key',
  [missingKey.message.includes('SiliconFlow'), /needs an API key/.test(missingKey.message)], [true, true])
check('a switched-off provider refuses to resolve',
  thrown(() => resolveProvider({ providers: { siliconflow: { enabled: false, apiKey: 'k' } } }, 'siliconflow'))?.code, 'CLIENT_ERROR')

const withKey = { providers: { siliconflow: { enabled: true, apiKey: 'k-siliconflow' } } }
const plain = resolveProvider(withKey, 'siliconflow')
check('a key resolves with the registry host and the format\'s endpoint',
  [plain.apiKey, plain.baseUrl, plain.chatUrl, plain.modelsUrl, plain.wire],
  ['k-siliconflow', 'https://api.siliconflow.com/v1', 'https://api.siliconflow.com/v1/chat/completions', 'https://api.siliconflow.com/v1/models', 'chat'])
check('the key rides in the authorization header',
  [plain.headers.authorization, plain.headers['content-type'], plain.headers['user-agent']],
  ['Bearer k-siliconflow', 'application/json', 'dsh-our-free-model'])
const overridden = resolveProvider({ providers: { siliconflow: { enabled: true, apiKey: 'k', baseUrl: 'http://127.0.0.1:9/siliconflow/' } } }, 'siliconflow')
check('a base URL override moves the turn and the listing with it',
  [overridden.baseUrl, overridden.chatUrl, overridden.modelsUrl],
  ['http://127.0.0.1:9/siliconflow', 'http://127.0.0.1:9/siliconflow/chat/completions', 'http://127.0.0.1:9/siliconflow/models'])

const messages = resolveProvider({ providers: { glm: { enabled: true, apiKey: 'sk-glm' } } }, 'glm')
check('an Anthropic-wire row resolves to x-api-key plus the version header',
  [messages.chatUrl, messages.headers['x-api-key'], messages.headers.authorization, messages.headers['anthropic-version'], messages.wire, messages.modelsUrl],
  ['https://api.z.ai/api/anthropic/v1/messages', 'sk-glm', undefined, '2023-06-01', 'messages', null])

const resolvedRelay = resolveProvider(customConfig, 'custom-my-relay')
check('a custom provider resolves with its settings base URL', resolvedRelay.baseUrl, 'https://relay.example.com/v1')
check('...with the chat wire, composed endpoint and a derived listing URL',
  [resolvedRelay.wire, resolvedRelay.chatUrl, resolvedRelay.modelsUrl],
  ['chat', 'https://relay.example.com/v1/chat/completions', 'https://relay.example.com/v1/models'])
check('...with a bearer header for its key', resolvedRelay.headers.authorization, 'Bearer k-relay')
const resolvedMessagesCustom = resolveProvider(customConfig, 'custom-anthropic')
check('a custom anthropic entry composes the messages endpoint and x-api-key',
  [resolvedMessagesCustom.chatUrl, resolvedMessagesCustom.headers['x-api-key'], resolvedMessagesCustom.headers['anthropic-version'], resolvedMessagesCustom.modelsUrl],
  ['https://a.example.com/messages', 'k-a', '2023-06-01', null])
const unknownCustom = thrown(() => resolveProvider(customConfig, 'custom-missing'))
check('an unknown custom id still throws an UpstreamError', unknownCustom instanceof UpstreamError, true)

// ── 3. the turn, against a loopback provider ─────────────────────────────────
const SILICONFLOW_KEY = 'sk-siliconflow-secret'
const GLM_KEY = 'sk-glm-secret'
const seen = []
let script = () => {}
const openResponses = new Set()
const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', chunk => chunks.push(chunk))
  req.on('end', () => {
    const record = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') }
    seen.push(record)
    openResponses.add(res)
    res.on('close', () => openResponses.delete(res))
    script(req, res, record)
  })
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const liveConfig = {
  enabled: true,
  providers: {
    siliconflow: { enabled: true, apiKey: SILICONFLOW_KEY, baseUrl: `${base}/siliconflow` },
    glm: { enabled: true, apiKey: GLM_KEY, baseUrl: `${base}/glm` },
  },
}
const last = () => seen[seen.length - 1]
const lastGet = url => [...seen].reverse().find(record => record.method === 'GET' && record.url === url)

const CHAT_FRAMES = [
  JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'deepseek-ai/DeepSeek-V4-Pro', choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'weighing' }, finish_reason: null }] }),
  JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'deepseek-ai/DeepSeek-V4-Pro', choices: [{ index: 0, delta: { content: 'Aggregate ' }, finish_reason: null }] }),
  JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'deepseek-ai/DeepSeek-V4-Pro', choices: [{ index: 0, delta: { content: 'answer' }, finish_reason: null }] }),
  JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'deepseek-ai/DeepSeek-V4-Pro', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_7', type: 'function', function: { name: 'read', arguments: '{"path":"x"}' } }] }, finish_reason: null }] }),
  JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 1, model: 'deepseek-ai/DeepSeek-V4-Pro', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 12, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 2 } } }),
]

await checkAsync('a streamed answer is pushed through verbatim, in order', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(': KEEP-ALIVE\n\n')
    for (const frame of CHAT_FRAMES) res.write(`data: ${frame}\n\n`)
    res.end('data: [DONE]\n\n')
  }
  const pushed = []
  const result = await postAggregateStreamed({
    config: liveConfig, providerId: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V4-Pro',
    body: { model: 'deepseek-ai/DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] },
    onData: value => pushed.push(value),
  })
  assert.deepEqual(pushed, CHAT_FRAMES)
  assert.equal(result.status, 200)
  const request = last()
  assert.equal(request.url, '/siliconflow/chat/completions')
  assert.equal(request.headers.authorization, `Bearer ${SILICONFLOW_KEY}`)
  assert.equal(request.headers.accept, 'text/event-stream')
  assert.equal(JSON.parse(request.body).stream, true)
  const { chunks, outcome } = await decode(pushed, 'chat')
  assert.ok(chunks.some(chunk => chunk.type === 'reasoning-delta' && chunk.text === 'weighing'))
  assert.ok(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === 'Aggregate '))
  assert.deepEqual(
    chunks.filter(chunk => chunk.type === 'block-end' && chunk.block?.type === 'tool-call').map(chunk => chunk.block),
    [{ type: 'tool-call', id: 'call_7', name: 'read', arguments: '{"path":"x"}' }])
  assert.deepEqual(outcome.usage, { inputTokens: 10, outputTokens: 9, cacheReadTokens: 2, totalTokens: 21 })
  assert.equal(finishReason(outcome.finish).kind, 'tool-calls')
})

const COMPLETION = {
  id: 'cmpl-1',
  object: 'chat.completion',
  model: 'deepseek-ai/DeepSeek-V4-Pro',
  choices: [{
    index: 0,
    message: {
      role: 'assistant',
      reasoning_content: 'deliberating',
      content: 'Aggregate answer',
      tool_calls: [{ id: 'call_9', type: 'function', function: { name: 'read', arguments: '{"path":"y"}' } }],
    },
    finish_reason: 'tool_calls',
  }],
  usage: { prompt_tokens: 20, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4 } },
}

await checkAsync('a JSON answer to a streamed chat request is synthesised into a complete turn', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(COMPLETION))
  }
  const pushed = []
  await postAggregateStreamed({
    config: liveConfig, providerId: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V4-Pro',
    body: { model: 'deepseek-ai/DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] },
    onData: value => pushed.push(value),
  })
  assert.ok(pushed.length >= 3, `expected a frame sequence, got ${pushed.length} payload(s)`)
  for (const frame of pushed) assert.equal(typeof JSON.parse(frame), 'object')
  const { chunks, outcome } = await decode(pushed, 'chat')
  assert.ok(chunks.some(chunk => chunk.type === 'reasoning-delta' && chunk.text === 'deliberating'))
  assert.ok(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === 'Aggregate answer'))
  assert.deepEqual(
    chunks.filter(chunk => chunk.type === 'block-end' && chunk.block?.type === 'tool-call').map(chunk => chunk.block),
    [{ type: 'tool-call', id: 'call_9', name: 'read', arguments: '{"path":"y"}' }])
  assert.deepEqual(outcome.usage, { inputTokens: 16, outputTokens: 5, cacheReadTokens: 4, totalTokens: 25 })
  assert.equal(finishReason(outcome.finish).kind, 'tool-calls')
})

const ANTHROPIC_JSON = {
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'glm-5.3',
  content: [
    { type: 'thinking', thinking: 'hmm' },
    { type: 'text', text: 'Hello' },
    { type: 'tool_use', id: 'toolu_1', name: 'read', input: { path: 'z' } },
  ],
  stop_reason: 'tool_use',
  usage: { input_tokens: 7, output_tokens: 3 },
}

await checkAsync('a JSON answer to a streamed messages request is synthesised into Anthropic events', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(ANTHROPIC_JSON))
  }
  const pushed = []
  await postAggregateStreamed({
    config: liveConfig, providerId: 'glm', modelId: 'glm-5.3',
    body: { model: 'glm-5.3', max_tokens: 128, messages: [{ role: 'user', content: 'hi' }] },
    onData: value => pushed.push(value),
  })
  assert.ok(pushed.every(frame => typeof JSON.parse(frame).type === 'string'), 'every frame names its Anthropic event')
  const { chunks, outcome } = await decode(pushed, 'messages')
  assert.ok(chunks.some(chunk => chunk.type === 'reasoning-delta' && chunk.text === 'hmm'))
  assert.ok(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === 'Hello'))
  assert.deepEqual(
    chunks.filter(chunk => chunk.type === 'block-end' && chunk.block?.type === 'tool-call').map(chunk => chunk.block),
    [{ type: 'tool-call', id: 'toolu_1', name: 'read', arguments: '{"path":"z"}' }])
  assert.deepEqual(outcome.usage, { inputTokens: 7, outputTokens: 3, totalTokens: 10 })
  assert.equal(finishReason(outcome.finish).kind, 'tool-calls')
})


const ANTHROPIC_SSE = [
  JSON.stringify({ type: 'message_start', message: { id: 'msg_2', type: 'message', role: 'assistant', model: 'glm-5.3', usage: { input_tokens: 11, cache_read_input_tokens: 3, output_tokens: 0 } } }),
  JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } }),
  JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'considering' } }),
  JSON.stringify({ type: 'content_block_stop', index: 0 }),
  JSON.stringify({ type: 'content_block_start', index: 1, content_block: { type: 'text' } }),
  JSON.stringify({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Claude answer' } }),
  JSON.stringify({ type: 'content_block_stop', index: 1 }),
  JSON.stringify({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_2', name: 'read' } }),
  JSON.stringify({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":"q"}' } }),
  JSON.stringify({ type: 'content_block_stop', index: 2 }),
  JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 6 } }),
  JSON.stringify({ type: 'message_stop' }),
]

await checkAsync('an Anthropic answer stays on its own wire and the messages decoder reads it whole', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const frame of ANTHROPIC_SSE) res.write(`event: ${JSON.parse(frame).type}\ndata: ${frame}\n\n`)
    res.end()
  }
  // The request body is the one the plugin's own shaper produces for this wire,
  // so the check below pins the whole request mapping, not a hand-written body.
  const shaped = toClaudeMessages([
    { role: 'system', content: [{ type: 'text', text: 'be brief' }] },
    { role: 'user', content: [{ type: 'text', text: 'hi' }] },
  ], undefined, [])
  const body = { model: 'glm-5.3', messages: shaped.messages, system: shaped.system, max_tokens: 512 }
  const pushed = []
  await postAggregateStreamed({
    config: liveConfig, providerId: 'glm', modelId: 'glm-5.3',
    body, onData: value => pushed.push(value),
  })
  const request = last()
  assert.equal(request.url, '/glm/messages')
  assert.equal(request.headers['x-api-key'], GLM_KEY)
  assert.equal(request.headers.authorization, undefined)
  assert.equal(request.headers['anthropic-version'], '2023-06-01')
  const sent = JSON.parse(request.body)
  assert.equal(sent.max_tokens, 512)
  assert.equal(sent.system, 'be brief')
  assert.deepEqual(sent.messages, [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }])
  assert.equal(sent.stream, true)
  // Untouched: the frames the provider sent are the frames the decoder gets.
  assert.deepEqual(pushed, ANTHROPIC_SSE)
  const { chunks, outcome } = await decode(pushed, 'messages')
  assert.ok(chunks.some(chunk => chunk.type === 'reasoning-delta' && chunk.text === 'considering'))
  assert.ok(chunks.some(chunk => chunk.type === 'text-delta' && chunk.text === 'Claude answer'))
  assert.deepEqual(
    chunks.filter(chunk => chunk.type === 'block-end' && chunk.block?.type === 'tool-call').map(chunk => chunk.block),
    [{ type: 'tool-call', id: 'toolu_2', name: 'read', arguments: '{"path":"q"}' }])
  assert.deepEqual(outcome.usage, { inputTokens: 8, outputTokens: 6, cacheReadTokens: 3, totalTokens: 17 })
  assert.equal(finishReason(outcome.finish).kind, 'tool-calls')
})

await checkAsync('a 401 is a credential failure and never carries the key', async () => {
  script = (req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      error: {
        message: `Incorrect API key provided: ${SILICONFLOW_KEY}. You can find your API key at https://example.test/keys`,
        type: 'invalid_request_error',
        code: 'invalid_api_key',
      },
    }))
  }
  let failure
  try {
    await postAggregateStreamed({
      config: liveConfig, providerId: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V4-Pro',
      body: { model: 'deepseek-ai/DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] },
      onData: () => {},
    })
  } catch (error) { failure = error }
  assert.ok(failure instanceof UpstreamError, 'an UpstreamError, not a bare Error')
  assert.equal(failure.code, 'INVALID_CREDENTIAL')
  assert.equal(failure.status, 401)
  assert.ok(failure.message.includes('[redacted]'), `the echo should be redacted, got: ${failure.message}`)
  const rendered = `${String(failure)}\n${JSON.stringify(failure)}\n${failure.stack ?? ''}`
  assert.ok(!rendered.includes(SILICONFLOW_KEY), `the key leaked into the error: ${rendered}`)
})

await checkAsync('a key that JSON escapes is redacted in its escaped spelling too', async () => {
  const awkward = 'sk-"weird\\key'
  script = (req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: `bad key ${awkward}`, type: 'invalid_request_error' } }))
  }
  let failure
  try {
    await postAggregateStreamed({
      config: { providers: { siliconflow: { enabled: true, apiKey: awkward, baseUrl: `${base}/siliconflow` } } },
      providerId: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V4-Pro',
      body: { model: 'deepseek-ai/DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] },
      onData: () => {},
    })
  } catch (error) { failure = error }
  assert.equal(failure?.code, 'INVALID_CREDENTIAL')
  const rendered = `${String(failure)}\n${JSON.stringify(failure)}`
  assert.ok(!rendered.includes('weird'), `the key leaked in some spelling: ${rendered}`)
  assert.ok(failure.message.includes('[redacted]'))
})

await checkAsync('a 429 is a rate-limit failure with the retry hint', async () => {  script = (req, res) => {
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '2' })
    res.end(JSON.stringify({ error: { message: 'Rate limit reached for this key', type: 'rate_limit_error' } }))
  }
  let failure
  try {
    await postAggregateStreamed({
      config: liveConfig, providerId: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V4-Pro',
      body: { model: 'deepseek-ai/DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] },
      onData: () => {},
    })
  } catch (error) { failure = error }
  assert.equal(failure?.code, 'RATE_LIMIT')
  assert.equal(failure?.status, 429)
  assert.equal(failure?.providerRetryAfterMs, 2000)
})

await checkAsync('a 200 JSON refusal is classified by its error type, not retried as SERVER', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'fixture refusal', type: 'invalid_request_error' } }))
  }
  let failure
  try {
    await postAggregateStreamed({
      config: liveConfig, providerId: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V4-Pro',
      body: { model: 'deepseek-ai/DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] },
      onData: () => {},
    })
  } catch (error) { failure = error }
  assert.equal(failure?.code, 'CLIENT_ERROR')
  assert.equal(failure?.status, 200)
})

await checkAsync('a 200 refusal keeps dedicated judgements ahead of the generic type', async () => {
  const cases = [
    { type: 'invalid_request_error', message: 'Model is unavailable.', code: 'SERVER', unavailable: true },
    { type: 'rate_limit_error', message: "OpenCode's free tier can only be used from within OpenCode.", code: 'LANE_LOCKED' },
    { type: 'rate_limit_error', message: '需要 GitHub 授权，请先登录', reason: 'missing', code: 'AUTHORIZATION_REQUIRED' },
  ]
  for (const fixture of cases) {
    script = (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { type: fixture.type, message: fixture.message, ...(fixture.reason ? { reason: fixture.reason } : {}) } }))
    }
    let failure
    try {
      await postAggregateStreamed({
        config: liveConfig, providerId: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V4-Pro',
        body: { model: 'deepseek-ai/DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] },
        onData: () => {},
      })
    } catch (error) { failure = error }
    assert.equal(failure?.code, fixture.code, `${fixture.type} + ${fixture.message}`)
    if (fixture.unavailable !== undefined) assert.equal(failure?.unavailable, fixture.unavailable)
    if (fixture.reason !== undefined) assert.equal(failure?.reason, fixture.reason)
  }
})

await checkAsync('an HTML 200 body is the front proxy speaking, not a retryable fault', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<!doctype html><html><body>524: A timeout occurred</body></html>')
  }
  let failure
  try {
    await postAggregateStreamed({
      config: liveConfig, providerId: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V4-Pro',
      body: { model: 'deepseek-ai/DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] },
      onData: () => {},
    })
  } catch (error) { failure = error }
  assert.equal(failure?.code, 'CLIENT_ERROR')
  assert.match(failure?.message ?? '', /HTML error page/)
})

await checkAsync('an aborted signal ends the turn as ABORTED', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(`data: ${CHAT_FRAMES[1]}\n\n`)
    // Deliberately left open: the abort has to land while the reader waits.
  }
  const controller = new AbortController()
  const pushed = []
  const pending = postAggregateStreamed({
    config: liveConfig, providerId: 'siliconflow', modelId: 'deepseek-ai/DeepSeek-V4-Pro',
    body: { model: 'deepseek-ai/DeepSeek-V4-Pro', messages: [{ role: 'user', content: 'hi' }] },
    signal: controller.signal, onData: value => pushed.push(value),
  })
  const deadline = Date.now() + 3000
  while (pushed.length === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(pushed.length, 1, 'the first frame should arrive before the abort')
  controller.abort()
  let failure
  try { await pending } catch (error) { failure = error }
  assert.equal(failure?.code, 'ABORTED')
})

// ── 4. the key probes ────────────────────────────────────────────────────────
const LISTING = { data: [{ id: 'live-a' }, { id: 'live-b' }] }

await checkAsync('testProvider accepts a 200 listing and counts it', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(LISTING))
  }
  const answer = await testProvider(liveConfig, 'siliconflow')
  assert.equal(answer.ok, true)
  assert.equal(answer.status, 200)
  assert.equal(answer.modelCount, 2)
  const request = lastGet('/siliconflow/models')
  assert.equal(request.headers.authorization, `Bearer ${SILICONFLOW_KEY}`)
  assert.equal(request.headers.accept, 'application/json')
})

await checkAsync('testProvider reports a rejected key without echoing it', async () => {
  script = (req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: `Invalid key: ${SILICONFLOW_KEY}`, type: 'invalid_request_error' } }))
  }
  const answer = await testProvider(liveConfig, 'siliconflow')
  assert.equal(answer.ok, false)
  assert.equal(answer.status, 401)
  assert.ok(!answer.message.includes(SILICONFLOW_KEY), `the key leaked: ${answer.message}`)
  assert.ok(answer.message.includes('[redacted]'))
})

await checkAsync('testProvider refuses to guess a listing URL', async () => {
  const answer = await testProvider(liveConfig, 'glm')
  assert.equal(answer.ok, false)
  assert.equal(answer.status, 0)
  assert.match(answer.message, /declares no model listing/)
})

await checkAsync('testProvider answers a refused connection instead of throwing', async () => {
  const port = await closedPort()
  const answer = await testProvider({
    providers: { siliconflow: { enabled: true, apiKey: 'k-refused', baseUrl: `http://127.0.0.1:${port}/siliconflow` } },
  }, 'siliconflow')
  assert.equal(answer.ok, false)
  assert.equal(answer.status, 0)
  assert.match(answer.message, /could not be reached/)
})

await checkAsync('fetchProviderModels returns the ids a listing names', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(LISTING))
  }
  assert.deepEqual(await fetchProviderModels(liveConfig, 'siliconflow'), ['live-a', 'live-b'])
  const request = lastGet('/siliconflow/models')
  assert.equal(request.headers.authorization, `Bearer ${SILICONFLOW_KEY}`)
})

await checkAsync('fetchProviderModels reads the dialects the registry points at', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ models: [{ name: 'command-r' }, { name: 'command-r' }, { model_name: 'other' }] }))
  }
  assert.deepEqual(await fetchProviderModels(liveConfig, 'siliconflow'), ['command-r', 'other'])
})

await checkAsync('fetchProviderModels distinguishes an empty roster from a failure', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [] }))
  }
  assert.deepEqual(await fetchProviderModels(liveConfig, 'siliconflow'), [])
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: {} }))
  }
  assert.equal(await fetchProviderModels(liveConfig, 'siliconflow'), null)
  script = (req, res) => {
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'listing exploded' } }))
  }
  assert.equal(await fetchProviderModels(liveConfig, 'siliconflow'), null)
})

await checkAsync('fetchProviderModels stays null where there is nothing to fetch', async () => {
  assert.equal(await fetchProviderModels(liveConfig, 'glm'), null)
  assert.equal(await fetchProviderModels(liveConfig, 'not-a-provider'), null)
  const port = await closedPort()
  const refusedConfig = {
    providers: { siliconflow: { enabled: true, apiKey: 'k-refused', baseUrl: `http://127.0.0.1:${port}/siliconflow` } },
  }
  assert.equal(await fetchProviderModels(refusedConfig, 'siliconflow'), null)
})

await checkAsync('testProvider verifies a custom provider against its own base URL', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'relay-1' }, { id: 'relay-2' }, { id: 'relay-3' }] }))
  }
  const answer = await testProvider({
    providers: { 'custom-relay': { custom: true, enabled: true, apiKey: 'k-custom', name: '我的中转站', format: 'openai-chat', baseUrl: `${base}/relay` } },
  }, 'custom-relay')
  assert.equal(answer.ok, true)
  assert.equal(answer.modelCount, 3)
  const request = lastGet('/relay/models')
  assert.equal(request.headers.authorization, 'Bearer k-custom')
})

await checkAsync('fetchProviderModels reads a custom provider listing', async () => {
  script = (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'live-relay-a' }, { id: 'live-relay-b' }] }))
  }
  const ids = await fetchProviderModels({
    providers: { 'custom-relay': { custom: true, enabled: true, apiKey: 'k-custom', name: '我的中转站', format: 'openai-chat', baseUrl: `${base}/relay` } },
  }, 'custom-relay')
  assert.deepEqual(ids, ['live-relay-a', 'live-relay-b'])
})

// ── teardown ─────────────────────────────────────────────────────────────────
for (const response of openResponses) response.destroy()
server.closeAllConnections?.()
await new Promise(resolve => server.close(resolve))
console.log(failures === 0 ? '\naggregate-test: all checks passed' : `\naggregate-test: ${failures} check(s) failed`)
process.exitCode = failures === 0 ? 0 : 1
