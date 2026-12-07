/**
 * 终极诊断：chat/completions 签名为什么失败
 * statistics/plugin 能过（加了尾斜杠），chat/completions 却不行
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHmac, createHash } from 'node:crypto'

function sha256Hex(d) { return createHash('sha256').update(d).digest('hex') }
function hmacSha256Hex(k, d) { return createHmac('sha256', k).update(d).digest('hex') }

// 原版（加尾斜杠）
async function sign_with_slash(ak, sk, st, method, urlStr, body) {
  const u = new URL(urlStr)
  let uri = u.pathname; if (!uri.endsWith('/')) uri += '/'
  return buildSign(ak, sk, st, method, u.host, uri, u.search.slice(1), body)
}
// 原版（不加尾斜杠）
async function sign_no_slash(ak, sk, st, method, urlStr, body) {
  const u = new URL(urlStr)
  let uri = u.pathname  // 原样
  return buildSign(ak, sk, st, method, u.host, uri, u.search.slice(1), body)
}
// 原版（用 url.pathname + url.search，完全不处理尾斜杠）
async function sign_raw(ak, sk, st, method, urlStr, body) {
  const u = new URL(urlStr)
  return buildSign(ak, sk, st, method, u.host, u.pathname, u.search.slice(1), body)
}

async function buildSign(ak, sk, st, method, host, uri, query, body) {
  const dateStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const payloadHash = sha256Hex(body)
  const h = new Map()
  h.set('host', host); h.set('x-sdk-date', dateStamp); h.set('x-sdk-content-sha256', payloadHash); h.set('x-security-token', st)
  h.set('content-type', 'application/json')
  const sh = []; h.forEach((_, k) => sh.push(k)); sh.sort()
  const cl = sh.map(k => `${k}:${h.get(k)}`)
  const cr = [method, uri, query, cl.join('\n'), '', sh.join(';'), payloadHash].join('\n')
  const ch = sha256Hex(Buffer.from(cr))
  const sts = `SDK-HMAC-SHA256\n${dateStamp}\n${ch}`
  const sig = hmacSha256Hex(Buffer.from(sk), Buffer.from(sts))
  h.set('Authorization', `SDK-HMAC-SHA256 Access=${ak},SignedHeaders=${sh.join(';')},Signature=${sig}`)
  return { headers: Object.fromEntries(h), uri, query, canonicalRequest: cr }
}

const cp = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const cred = JSON.parse(JSON.parse(readFileSync(cp, 'utf8'))['CODEARTS_ACCOUNT_1B7BB6B1'])
const body = Buffer.from(JSON.stringify({ model: 'GLM-5.2', messages: [{ role: 'user', content: 'ping' }], max_tokens: 5, stream: false }))

const chatUrl = 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions'

console.log('═'.repeat(70))
console.log(`chatUrl.pathname = ${new URL(chatUrl).pathname}`)

// 三种方案对比
for (const [label, signFn] of [
  ['① 加尾斜杠 (原版)', sign_with_slash],
  ['② 不加尾斜杠', sign_no_slash],
  ['③ raw pathname', sign_raw],
]) {
  const { headers, uri, canonicalRequest } = await signFn(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', chatUrl, body)
  const fetchHeaders = { ...headers, 'Content-Type': 'application/json' }
  const r = await fetch(chatUrl, { method: 'POST', headers: fetchHeaders, body })
  const t = await r.text()
  console.log(`\n${label}:`)
  console.log(`  signed uri: ${uri}`)
  console.log(`  HTTP ${r.status}: ${t.slice(0, 100)}`)
}

// 再试一下带尾斜杠的真实请求 URL
console.log('\n④ 真实请求 URL 带尾斜杠')
{
  const urlWithSlash = chatUrl + '/'
  const { headers, uri } = await sign_with_slash(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', urlWithSlash, body)
  const fetchHeaders = { ...headers, 'Content-Type': 'application/json' }
  const r = await fetch(urlWithSlash, { method: 'POST', headers: fetchHeaders, body })
  const t = await r.text()
  console.log(`  POST ${urlWithSlash}`)
  console.log(`  signed uri: ${uri}`)
  console.log(`  HTTP ${r.status}: ${t.slice(0, 100)}`)
}

// 再试不带尾斜杠签名，请求也不带
console.log('\n⑤ 签名不带 + 请求不带')
{
  const { headers, uri } = await sign_no_slash(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', chatUrl, body)
  const fetchHeaders = { ...headers, 'Content-Type': 'application/json' }
  const r = await fetch(chatUrl, { method: 'POST', headers: fetchHeaders, body })
  const t = await r.text()
  console.log(`  signed uri: ${uri}`)
  console.log(`  HTTP ${r.status}: ${t.slice(0, 100)}`)
}
