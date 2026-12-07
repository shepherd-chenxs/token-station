/**
 * Privacy redaction, offline.
 *
 * Two promises are checked here without a network:
 *
 * 1. **Masking** — secrets, personal data and the user's words leave a request as
 *    stable placeholders, and the same value always yields the same placeholder.
 * 2. **Restoring** — the answer has them put back, streamed text included, even
 *    when a placeholder is split across deltas; a disabled setting changes
 *    nothing.
 *
 * Run: node scripts/redact-test.mjs
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { privacyOptions, maskText, maskJSON, restoreString, createResponseRestorer, scrubSecrets, configureRedactKey } from '../src/redact.js'
import { startForwardServer } from '../src/forward.js'

configureRedactKey('redact-test-key-0123456789abcdef')

let failures = 0
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`}`)
}
const checkTrue = (name, value) => {
  if (!value) failures++
  console.log(`${value ? 'ok  ' : 'FAIL'} ${name}`)
}
const checkAsync = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`) }
  catch (error) { failures++; console.log(`FAIL ${name} — ${error?.message ?? error}`) }
}

const all = privacyOptions({ privacy: { enabled: true } })

// ---- masking -------------------------------------------------------------
{
  const { text } = maskText('mail a@b.com phone 13800138000', all)
  checkTrue('email and phone are masked', !text.includes('a@b.com') && !text.includes('13800138000'))
  check('masked text restores', restoreString(text), 'mail a@b.com phone 13800138000')
}
{
  const { text } = maskText('id 11010519491231002X card 4111111111111111', all)
  checkTrue('id card and bank card are masked', !text.includes('11010519491231002X') && !text.includes('4111111111111111'))
}
{
  const { text } = maskText('ip 8.8.8.8 and 127.0.0.1', all)
  checkTrue('public IPv4 masked', !text.includes('8.8.8.8'))
  checkTrue('loopback IPv4 kept', text.includes('127.0.0.1'))
}
{
  const { text } = maskText('key sk-abcdefghijklmnopqrstuvwxyz123456', all)
  checkTrue('api key masked', !text.includes('sk-abcdefghijklmnopqrstuvwxyz123456'))
  check('api key restores', restoreString(text), 'key sk-abcdefghijklmnopqrstuvwxyz123456')
}
{
  const a = maskText('x@y.com', all).text
  checkTrue('same value, same placeholder', maskText('z x@y.com z', all).text.includes(a))
}
{
  const opts = privacyOptions({ privacy: { enabled: true, words: ['Nightjar', '夜莺计划'] } })
  const { text } = maskText('NIGHTJAR and 夜莺计划 done', opts)
  checkTrue('own words masked, case-insensitive', !text.toLowerCase().includes('nightjar') && !text.includes('夜莺计划'))
  check('own words restore', restoreString(text), 'NIGHTJAR and 夜莺计划 done')
}
{
  const opts = privacyOptions({ privacy: { enabled: true, secrets: false, personal: false } })
  const { text } = maskText('sk-abcdefghijklmnopqrstuvwxyz123456 a@b.com', opts)
  checkTrue('secrets/personal off leaves them', text.includes('sk-abcdefghijklmnopqrstuvwxyz123456') && text.includes('a@b.com'))
}

// ---- JSON -----------------------------------------------------------------
{
  const { value } = maskJSON({ model: 'gpt-4o', messages: [{ role: 'user', content: 'my email a@b.com' }] }, all)
  check('model key untouched', value.model, 'gpt-4o')
  check('role untouched', value.messages[0].role, 'user')
  checkTrue('content masked', !value.messages[0].content.includes('a@b.com'))
}
{
  const blob = `data:image/png;base64,${'A'.repeat(600)}`
  const { value } = maskJSON({ image_url: blob, content: 'ok' }, all)
  check('image data url untouched', value.image_url, blob)
}

// ---- streamed restore -----------------------------------------------------
{
  const full = maskText('secret a@b.com here', all).text
  const restorer = createResponseRestorer()
  let out = ''
  const step = Math.ceil(full.length / 5)
  for (let i = 0; i < full.length; i += step) out += restorer.push('t:0', full.slice(i, i + step))
  out += restorer.flush('t:0')
  check('placeholder split across deltas restores', out, 'secret a@b.com here')
}

// ---- interface / log scrubbing -------------------------------------------
{
  check('scrubSecrets hides keys', scrubSecrets('oops sk-abcdefghijklmnopqrstuvwxyz123456 leaked'), 'oops [redacted] leaked')
  check('scrubSecrets leaves prose', scrubSecrets('nothing sensitive here'), 'nothing sensitive here')
}

// ---- end to end through the forward listener ------------------------------
const key = 'k-123'
let lastSeen = null
const echo = async (request, onChunk) => {
  lastSeen = request.openAi ?? {}
  const content = String(lastSeen.messages?.[0]?.content ?? '')
  if (typeof onChunk === 'function') {
    for (let i = 0; i < content.length; i += 3) onChunk({ type: 'text-delta', index: 0, text: content.slice(i, i + 3) })
    onChunk({ type: 'block-end', index: 0, block: { type: 'text', text: content } })
  }
  return { text: content, toolCalls: [], usage: undefined }
}
const original = 'please email a@b.com about 13800138000 today'

function post(port, pathname, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload)
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
    res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, data }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

const server = await startForwardServer({
  config: () => ({ host: '127.0.0.1', port: 0, enabled: true, key }),
  complete: echo,
  modelRows: () => [{ id: 'gpt-4o' }],
  privacy: () => privacyOptions({ privacy: { enabled: true } }),
})

await checkAsync('streamed answer masks upstream and restores to caller', async () => {
  const { status, data } = await post(server.port, '/v1/chat/completions', {
    model: 'gpt-4o', stream: true, messages: [{ role: 'user', content: original }],
  })
  assert.equal(status, 200)
  assert.ok(!JSON.stringify(lastSeen).includes('a@b.com'), 'upstream saw the email')
  assert.ok(!JSON.stringify(lastSeen).includes('13800138000'), 'upstream saw the phone')
  let text = ''
  for (const line of data.split('\n')) {
    const match = /^data: (.*)$/.exec(line)
    if (!match) continue
    let obj
    try { obj = JSON.parse(match[1]) } catch { continue }
    const delta = obj.choices?.[0]?.delta
    if (delta && typeof delta.content === 'string') text += delta.content
  }
  assert.equal(text, original)
})

await checkAsync('non-streamed answer restores from the folded outcome', async () => {
  const { status, data } = await post(server.port, '/v1/chat/completions', {
    model: 'gpt-4o', stream: false, messages: [{ role: 'user', content: original }],
  })
  assert.equal(status, 200)
  assert.equal(JSON.parse(data).choices[0].message.content, original)
})

await server.close()

await checkAsync('disabled privacy changes nothing', async () => {
  const off = await startForwardServer({
    config: () => ({ host: '127.0.0.1', port: 0, enabled: true, key }),
    complete: async request => { lastSeen = request.openAi; return { text: 'x', toolCalls: [] } },
    modelRows: () => [{ id: 'gpt-4o' }],
  })
  try {
    await post(off.port, '/v1/chat/completions', { model: 'gpt-4o', messages: [{ role: 'user', content: original }] })
    assert.ok(JSON.stringify(lastSeen).includes('a@b.com'))
  } finally { await off.close() }
})

if (failures > 0) {
  console.error(`redact: ${failures} check(s) failed`)
  process.exit(1)
}
console.log('redact: all checks passed')