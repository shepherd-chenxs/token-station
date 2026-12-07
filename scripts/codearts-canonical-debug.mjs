/**
 * 对比 statistics 的签名 uri 处理 vs chat 的
 * 看看是不是 API Gateway 对不同路径的尾斜杠有不同要求
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHmac, createHash } from 'node:crypto'

function sha256Hex(d) { return createHash('sha256').update(d).digest('hex') }
function hmacSha256Hex(k, d) { return createHmac('sha256', k).update(d).digest('hex') }

async function signAndRequest(ak, sk, st, method, urlStr, body, slashMode) {
  const u = new URL(urlStr)
  let uri = u.pathname
  if (slashMode === 'add' && !uri.endsWith('/')) uri += '/'
  if (slashMode === 'remove' && uri.endsWith('/')) uri = uri.slice(0, -1)
  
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
  
  const headers = Object.fromEntries(h)
  if (method !== 'GET') headers['Content-Type'] = 'application/json'
  
  const realUrl = slashMode === 'add' && !urlStr.endsWith('/') ? urlStr + '/' : 
                  slashMode === 'remove' && urlStr.endsWith('/') ? urlStr.slice(0, -1) : urlStr
  
  const fetchArgs = { method, headers }
  if (method !== 'GET') fetchArgs.body = body
  const r = await fetch(realUrl, fetchArgs)
  const text = await r.text()
  return { status: r.status, text: text.slice(0, 200), signedUri: uri, realUrl, canonicalRequest: cr }
}

const cp = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const cred = JSON.parse(JSON.parse(readFileSync(cp, 'utf8'))['CODEARTS_ACCOUNT_1B7BB6B1'])

console.log('═'.repeat(70))
console.log('GET /snap-manager/v1/statistics/plugin')

const statsUrl = 'https://snap-access.cn-north-4.myhuaweicloud.com/snap-manager/v1/statistics/plugin'
for (const mode of ['add', 'remove', 'none']) {
  const r = await signAndRequest(cred.access_key_id, cred.secret_access_key, cred.security_token, 'GET', statsUrl, new Uint8Array(), mode)
  console.log(`  slash=${mode} → signed uri="${r.signedUri}" real="${r.realUrl.slice(45)}" → HTTP ${r.status}`)
  if (r.status !== 200) console.log(`    ${r.text}`)
}

console.log('\n' + '═'.repeat(70))
console.log('POST /api/v2/chat/completions')

const chatUrl = 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions'
const chatBody = Buffer.from(JSON.stringify({ model: 'GLM-5.2', messages: [{ role: 'user', content: 'ping' }], max_tokens: 5, stream: false }))
for (const mode of ['add', 'remove', 'none']) {
  const r = await signAndRequest(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', chatUrl, chatBody, mode)
  console.log(`  slash=${mode} → signed uri="${r.signedUri}" real="${r.realUrl.slice(45)}" → HTTP ${r.status}: ${r.text.slice(0, 80)}`)
}

// ── 打印 statistics 的 canonical request 和 chat 的对比 ──
console.log('\n' + '═'.repeat(70))
console.log('Canonical Request 对比')
const statsReq = await signAndRequest(cred.access_key_id, cred.secret_access_key, cred.security_token, 'GET', statsUrl, new Uint8Array(), 'add')
const chatReq = await signAndRequest(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', chatUrl, chatBody, 'none')

console.log('\nstatistics (200 ✅):')
console.log(statsReq.canonicalRequest)
console.log('\nchat (401 ❌):')
console.log(chatReq.canonicalRequest)
