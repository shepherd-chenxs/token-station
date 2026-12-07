/**
 * 关键验证：让我检查 fetch 发送的 Host header 和签名里的是否一致
 * 以及试试其他差异
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHmac, createHash } from 'node:crypto'

function sha256Hex(d) { return createHash('sha256').update(d).digest('hex') }
function hmacSha256Hex(k, d) { return createHmac('sha256', k).update(d).digest('hex') }

const cp = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const cred = JSON.parse(JSON.parse(readFileSync(cp, 'utf8'))['CODEARTS_ACCOUNT_1B7BB6B1'])

const chatBody = JSON.stringify({ model: 'GLM-5.2', messages: [{ role: 'user', content: 'ping' }], max_tokens: 5, stream: false })

// ── 测试 1: 手动构造 headers 完全匹配源码 ──
console.log('═'.repeat(70))
console.log('测试: 完全对齐 llm-adapter 的 chat 请求')

const url = 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions'
const u = new URL(url)
const body = Buffer.from(chatBody)

// 完整复制源码 signRequestHuawei 逻辑
let uri = u.pathname; if (!uri.endsWith('/')) uri += '/'  // 原版加尾斜杠
const query = u.search.slice(1)
const dateStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const payloadHash = sha256Hex(body)

console.log(`\n  签名 uri: ${uri}`)
console.log(`  query: "${query}"`)
console.log(`  dateStamp: ${dateStamp}`)
console.log(`  payloadHash: ${payloadHash}`)

const signH = new Map()
signH.set('host', u.host)
signH.set('x-sdk-date', dateStamp)
signH.set('x-sdk-content-sha256', payloadHash)
signH.set('x-security-token', cred.security_token)
signH.set('content-type', 'application/json')  // POST 请求源码里也是这个

const signedHeaders = []; signH.forEach((_, k) => signedHeaders.push(k)); signedHeaders.sort()
const headerLines = signedHeaders.map(k => `${k}:${signH.get(k)}`)
const canonicalRequest = ['POST', uri, query, headerLines.join('\n'), '', signedHeaders.join(';'), payloadHash].join('\n')
const canonicalHash = sha256Hex(Buffer.from(canonicalRequest))
const stringToSign = `SDK-HMAC-SHA256\n${dateStamp}\n${canonicalHash}`
const signature = hmacSha256Hex(Buffer.from(cred.secret_access_key), Buffer.from(stringToSign))
signH.set('Authorization', `SDK-HMAC-SHA256 Access=${cred.access_key_id},SignedHeaders=${signedHeaders.join(';')},Signature=${signature}`)

console.log(`\n  Canonical Request:`)
console.log(canonicalRequest)
console.log(`\n  Canonical Hash: ${canonicalHash}`)
console.log(`  String To Sign: ${stringToSign}`)
console.log(`  Signature: ${signature}`)

// 构造 fetch headers（和源码一样）
const fetchHeaders = new Headers()
signH.forEach((value, key) => { if (key !== 'content-type') fetchHeaders.set(key, value) })
fetchHeaders.set('Content-Type', 'application/json')

// 额外加上源码里的 Chat-Id, Session-Id, lang
fetchHeaders.set('Chat-Id', 'test-chat-123')
fetchHeaders.set('Session-Id', 'test-session-456')
fetchHeaders.set('lang', 'en')

console.log(`\n  发送的 headers:`)
for (const [k, v] of fetchHeaders.entries()) console.log(`    ${k}: ${v.slice(0, 60)}${v.length > 60 ? '...' : ''}`)

const r = await fetch(url, { method: 'POST', headers: fetchHeaders, body })
const t = await r.text()
console.log(`\n  HTTP ${r.status}`)
console.log(`  响应: ${t.slice(0, 300)}`)

// ── 测试 2: 试试去掉 content-type 签名 ──
console.log('\n' + '═'.repeat(70))
console.log('测试: GET statistics 用相同的 POST 签名逻辑（但 body 空）')
{
  const sUrl = 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions'
  const sU = new URL(sUrl)
  let sUri = sU.pathname; if (!sUri.endsWith('/')) sUri += '/'
  const sBody = new Uint8Array()
  const sHash = sha256Hex(sBody)
  const sDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const sH = new Map()
  sH.set('host', sU.host); sH.set('x-sdk-date', sDate); sH.set('x-sdk-content-sha256', sHash); sH.set('x-security-token', cred.security_token)
  // GET 不加 content-type！
  const sSh = []; sH.forEach((_, k) => sSh.push(k)); sSh.sort()
  const sCl = sSh.map(k => `${k}:${sH.get(k)}`)
  const sCr = ['GET', sUri, '', sCl.join('\n'), '', sSh.join(';'), sHash].join('\n')
  const sCh = sha256Hex(Buffer.from(sCr))
  const sSts = `SDK-HMAC-SHA256\n${sDate}\n${sCh}`
  const sSig = hmacSha256Hex(Buffer.from(cred.secret_access_key), Buffer.from(sSts))
  sH.set('Authorization', `SDK-HMAC-SHA256 Access=${cred.access_key_id},SignedHeaders=${sSh.join(';')},Signature=${sSig}`)
  const fh = Object.fromEntries(sH)
  const r = await fetch(sUrl, { method: 'GET', headers: fh })
  const t = await r.text()
  console.log(`  GET chat → HTTP ${r.status}: ${t.slice(0, 100)}`)
}
