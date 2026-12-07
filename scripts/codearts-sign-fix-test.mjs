/**
 * 修正版：签名要和真实请求 path 完全匹配，不能乱加尾斜杠
 */
import { createHmac, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

function sha256Hex(d) { return createHash('sha256').update(d).digest('hex') }
function hmacSha256Hex(k, d) { return createHmac('sha256', k).update(d).digest('hex') }

// 原版 sign.ts 里的签名逻辑 —— 注意 pathname 加了尾斜杠
// 但 chat/completions 的 URL 没有尾斜杠！这就是 bug！
async function sign_ORIGINAL(ak, sk, st, method, urlStr, body, extraHeaders) {
  const u = new URL(urlStr)
  let uri = u.pathname                    // e.g. /api/v2/chat/completions
  if (!uri.endsWith('/')) uri += '/'      // → /api/v2/chat/completions/  ← 问题在这里！
  const query = u.search.slice(1)
  const dateStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const payloadHash = sha256Hex(body)
  const h = new Map()
  h.set('host', u.host); h.set('x-sdk-date', dateStamp); h.set('x-sdk-content-sha256', payloadHash); h.set('x-security-token', st)
  if (extraHeaders) for (const [k, v] of Object.entries(extraHeaders)) h.set(k, v)
  if (method !== 'GET') h.set('content-type', 'application/json')
  const sh = []; h.forEach((_, k) => sh.push(k)); sh.sort()
  const cl = sh.map(k => `${k}:${h.get(k)}`)
  const cr = [method, uri, query, cl.join('\n'), '', sh.join(';'), payloadHash].join('\n')
  const ch = sha256Hex(Buffer.from(cr))
  const sts = `SDK-HMAC-SHA256\n${dateStamp}\n${ch}`
  const sig = hmacSha256Hex(Buffer.from(sk), Buffer.from(sts))
  h.set('Authorization', `SDK-HMAC-SHA256 Access=${ak},SignedHeaders=${sh.join(';')},Signature=${sig}`)
  return h
}

// 修正版：pathname 不加尾斜杠！
async function sign_FIXED(ak, sk, st, method, urlStr, body, extraHeaders) {
  const u = new URL(urlStr)
  let uri = u.pathname                    // /api/v2/chat/completions —— 原样！
  const query = u.search.slice(1)
  const dateStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const payloadHash = sha256Hex(body)
  const h = new Map()
  h.set('host', u.host); h.set('x-sdk-date', dateStamp); h.set('x-sdk-content-sha256', payloadHash); h.set('x-security-token', st)
  if (extraHeaders) for (const [k, v] of Object.entries(extraHeaders)) h.set(k, v)
  if (method !== 'GET') h.set('content-type', 'application/json')
  const sh = []; h.forEach((_, k) => sh.push(k)); sh.sort()
  const cl = sh.map(k => `${k}:${h.get(k)}`)
  const cr = [method, uri, query, cl.join('\n'), '', sh.join(';'), payloadHash].join('\n')
  const ch = sha256Hex(Buffer.from(cr))
  const sts = `SDK-HMAC-SHA256\n${dateStamp}\n${ch}`
  const sig = hmacSha256Hex(Buffer.from(sk), Buffer.from(sts))
  h.set('Authorization', `SDK-HMAC-SHA256 Access=${ak},SignedHeaders=${sh.join(';')},Signature=${sig}`)
  return h
}

const cp = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const cred = JSON.parse(JSON.parse(readFileSync(cp, 'utf8'))['CODEARTS_ACCOUNT_1B7BB6B1'])

const body = JSON.stringify({
  model: 'GLM-5.2',
  messages: [{ role: 'user', content: 'ping, reply with PONG only' }],
  max_tokens: 5,
  stream: false,
})
const url = 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions'

console.log('═'.repeat(70))
console.log('路径分析:')
console.log(`  URL pathname: ${new URL(url).pathname}`)
console.log(`  原版签名用: ${new URL(url).pathname + '/'} (加了尾斜杠!)`)
console.log(`  修正签名用: ${new URL(url).pathname} (原样)`)

// ① 原版签名
console.log('\n① 原版签名 (加尾斜杠) → 请求')
{
  const signed = await sign_ORIGINAL(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', url, Buffer.from(body))
  const headers = Object.fromEntries(signed)
  headers['Content-Type'] = 'application/json'
  const r = await fetch(url, { method: 'POST', headers, body })
  const t = await r.text()
  console.log(`  HTTP ${r.status}`)
  console.log(`  ${t.slice(0, 200)}`)
}

// ② 修正签名
console.log('\n② 修正签名 (不加尾斜杠) → 请求')
{
  const signed = await sign_FIXED(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', url, Buffer.from(body))
  const headers = Object.fromEntries(signed)
  headers['Content-Type'] = 'application/json'
  const r = await fetch(url, { method: 'POST', headers, body })
  const t = await r.text()
  console.log(`  HTTP ${r.status}`)
  console.log(`  ${t.slice(0, 500)}`)
}
