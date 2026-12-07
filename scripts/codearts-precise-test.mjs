/**
 * 精确复现原版 sign.ts + 原始 URL 的组合
 * 之前 credit-debug 就是这个组合，返回了 200
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHmac, createHash } from 'node:crypto'

function sha256Hex(d) { return createHash('sha256').update(d).digest('hex') }
function hmacSha256Hex(k, d) { return createHmac('sha256', k).update(d).digest('hex') }

// 原版签名：uri 加尾斜杠
async function signOriginal(ak, sk, st, method, urlStr, body) {
  const u = new URL(urlStr)
  let uri = u.pathname; if (!uri.endsWith('/')) uri += '/'
  const query = u.search.slice(1)
  const dateStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const payloadHash = sha256Hex(body)
  const h = new Map()
  h.set('host', u.host); h.set('x-sdk-date', dateStamp); h.set('x-sdk-content-sha256', payloadHash); h.set('x-security-token', st)
  if (method !== 'GET') h.set('content-type', 'application/json')
  const sh = []; h.forEach((_, k) => sh.push(k)); sh.sort()
  const cl = sh.map(k => `${k}:${h.get(k)}`)
  const cr = [method, uri, query, cl.join('\n'), '', sh.join(';'), payloadHash].join('\n')
  const ch = sha256Hex(Buffer.from(cr))
  const sts = `SDK-HMAC-SHA256\n${dateStamp}\n${ch}`
  const sig = hmacSha256Hex(Buffer.from(sk), Buffer.from(sts))
  h.set('Authorization', `SDK-HMAC-SHA256 Access=${ak},SignedHeaders=${sh.join(';')},Signature=${sig}`)
  return { headers: Object.fromEntries(h), signedUri: uri }
}

const cp = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const cred = JSON.parse(JSON.parse(readFileSync(cp, 'utf8'))['CODEARTS_ACCOUNT_1B7BB6B1'])

console.log('═'.repeat(70))
console.log('精确复现原版逻辑: 签名加尾斜杠 + fetch 原始 URL')

// ── statistics ──
console.log('\n① statistics/plugin')
{
  const url = 'https://snap-access.cn-north-4.myhuaweicloud.com/snap-manager/v1/statistics/plugin'
  const { headers, signedUri } = await signOriginal(cred.access_key_id, cred.secret_access_key, cred.security_token, 'GET', url, new Uint8Array())
  console.log(`  签名 uri: "${signedUri}" (加了尾斜杠!)`)
  console.log(`  fetch URL: "${url}" (原始, 无斜杠)`)
  console.log(`  两者不一致: ${signedUri !== new URL(url).pathname ? '⚠️ YES!' : '一致'}`)
  const r = await fetch(url, { method: 'GET', headers })
  const t = await r.text()
  console.log(`  HTTP ${r.status}: ${r.status === 200 ? '✅ OK' : '❌ FAIL'}`)
  if (r.status === 200) {
    const j = JSON.parse(t)
    console.log(`  remain = ${j.metrics?.find(m => m.name === 'usageTotalPackageCredit')?.package_credit_remain}`)
  }
}

// ── chat ──
console.log('\n② chat/completions (同样逻辑)')
{
  const url = 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions'
  const body = Buffer.from(JSON.stringify({ model: 'GLM-5.2', messages: [{ role: 'user', content: 'ping' }], max_tokens: 5, stream: false }))
  const { headers, signedUri } = await signOriginal(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', url, body)
  const fetchHeaders = { ...headers, 'Content-Type': 'application/json' }
  console.log(`  签名 uri: "${signedUri}"`)
  console.log(`  fetch URL: "${url}"`)
  console.log(`  两者不一致: ${signedUri !== new URL(url).pathname ? '⚠️ YES!' : '一致'}`)
  const r = await fetch(url, { method: 'POST', headers: fetchHeaders, body })
  const t = await r.text()
  console.log(`  HTTP ${r.status}: ${r.status === 200 ? '✅ OK' : '❌ FAIL'}`)
  if (r.status !== 200) console.log(`  ${t.slice(0, 150)}`)
}

// ── 关键测试：statistics 的签名 uri (带斜杠) vs API Gateway 实际收到的 path ──
console.log('\n③ 猜想: API Gateway 把 /snap-manager/v1/statistics/plugin/ 和 /snap-manager/v1/statistics/plugin 视为同一个路径')
console.log('   但 /api/v2/chat/completions 和 /api/v2/chat/completions/ 视为不同路径？')
console.log('   所以 chat 的签名 uri 带斜杠但实际请求 URL 不带 → 签名不匹配')
console.log('\n   验证 chat: 签名加斜杠 + 请求也加斜杠')
{
  const url = 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions/'
  const body = Buffer.from(JSON.stringify({ model: 'GLM-5.2', messages: [{ role: 'user', content: 'ping' }], max_tokens: 5, stream: false }))
  const { headers, signedUri } = await signOriginal(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', url, body)
  const fetchHeaders = { ...headers, 'Content-Type': 'application/json' }
  console.log(`  签名 uri: "${signedUri}"`)
  console.log(`  fetch URL: "${url}"`)
  const r = await fetch(url, { method: 'POST', headers: fetchHeaders, body })
  const t = await r.text()
  console.log(`  HTTP ${r.status}: ${t.slice(0, 100)}`)
}

console.log('\n   验证 chat: 签名不加斜杠 + 请求也不加斜杠')
{
  const u0 = new URL('https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions')
  let uri = u0.pathname  // 不加尾斜杠
  const query = u0.search.slice(1)
  const body = Buffer.from(JSON.stringify({ model: 'GLM-5.2', messages: [{ role: 'user', content: 'ping' }], max_tokens: 5, stream: false }))
  const dateStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const payloadHash = sha256Hex(body)
  const h = new Map()
  h.set('host', u0.host); h.set('x-sdk-date', dateStamp); h.set('x-sdk-content-sha256', payloadHash); h.set('x-security-token', cred.security_token)
  h.set('content-type', 'application/json')
  const sh = []; h.forEach((_, k) => sh.push(k)); sh.sort()
  const cl = sh.map(k => `${k}:${h.get(k)}`)
  const cr = ['POST', uri, query, cl.join('\n'), '', sh.join(';'), payloadHash].join('\n')
  const ch = sha256Hex(Buffer.from(cr))
  const sts = `SDK-HMAC-SHA256\n${dateStamp}\n${ch}`
  const sig = hmacSha256Hex(Buffer.from(cred.secret_access_key), Buffer.from(sts))
  h.set('Authorization', `SDK-HMAC-SHA256 Access=${cred.access_key_id},SignedHeaders=${sh.join(';')},Signature=${sig}`)
  const fetchHeaders = { ...Object.fromEntries(h), 'Content-Type': 'application/json' }
  const r = await fetch(u0.toString(), { method: 'POST', headers: fetchHeaders, body })
  const t = await r.text()
  console.log(`  签名 uri: "${uri}"`)
  console.log(`  fetch URL: "${u0}"`)
  console.log(`  HTTP ${r.status}: ${t.slice(0, 150)}`)
}
