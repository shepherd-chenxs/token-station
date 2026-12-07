/**
 * 用打包好的 business.mjs 里的 signRequestHuawei 来签名，对比 native 版
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHmac, createHash } from 'node:crypto'

const cp = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const cred = JSON.parse(JSON.parse(readFileSync(cp, 'utf8'))['CODEARTS_ACCOUNT_1B7BB6B1'])

const bodyText = JSON.stringify({
  model: 'GLM-5.2',
  messages: [{ role: 'user', content: 'ping, reply with PONG only' }],
  max_tokens: 5,
  stream: false,
})
const url = 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions'

// ── 方案 A: Node native createHash/hmac ──
function sha256HexNative(d) { return createHash('sha256').update(d).digest('hex') }
function hmacSha256HexNative(k, d) { return createHmac('sha256', k).update(d).digest('hex') }

async function signNative(ak, sk, st, method, urlStr, body) {
  const u = new URL(urlStr)
  let uri = u.pathname; if (!uri.endsWith('/')) uri += '/'
  const query = u.search.slice(1)
  const dateStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const payloadHash = sha256HexNative(body)
  const h = new Map()
  h.set('host', u.host); h.set('x-sdk-date', dateStamp); h.set('x-sdk-content-sha256', payloadHash); h.set('x-security-token', st)
  h.set('content-type', 'application/json')
  const sh = []; h.forEach((_, k) => sh.push(k)); sh.sort()
  const cl = sh.map(k => `${k}:${h.get(k)}`)
  const cr = [method, uri, query, cl.join('\n'), '', sh.join(';'), payloadHash].join('\n')
  const ch = sha256HexNative(Buffer.from(cr))
  const sts = `SDK-HMAC-SHA256\n${dateStamp}\n${ch}`
  const sig = hmacSha256HexNative(Buffer.from(sk), Buffer.from(sts))
  h.set('Authorization', `SDK-HMAC-SHA256 Access=${ak},SignedHeaders=${sh.join(';')},Signature=${sig}`)
  return h
}

// ── 方案 B: 直接用 business.mjs 里的函数 ──
const bizPath = 'file:///e:/CodeSpace/github/token-station/packages/standalone/channels/business.mjs'
const biz = await import(bizPath)

async function signBusiness(ak, sk, st, method, urlStr, body) {
  // 看看 business.mjs 有没有导出 signRequestHuawei
  if (biz.signRequestHuawei) {
    return biz.signRequestHuawei(ak, sk, st, method, urlStr, body)
  }
  // 找找其他可能的名字
  const keys = Object.keys(biz)
  const signKey = keys.find(k => k.toLowerCase().includes('sign') || k.toLowerCase().includes('huawei'))
  if (signKey) {
    console.log(`  找到导出: ${signKey}`)
    return biz[signKey](ak, sk, st, method, urlStr, body)
  }
  console.log('  business.mjs 可用的导出:', keys.filter(k => !k.startsWith('_')).slice(0, 30).join(', '))
  return null
}

const body = Buffer.from(bodyText)

console.log('═'.repeat(70))
console.log('① 方案 A: Node native 签名 → chat/completions')
{
  const signed = await signNative(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', url, body)
  const headers = Object.fromEntries(signed)
  headers['Content-Type'] = 'application/json'
  const r = await fetch(url, { method: 'POST', headers, body })
  const t = await r.text()
  console.log(`  HTTP ${r.status}`)
  console.log(`  ${t.slice(0, 300)}`)
}

console.log('\n② 方案 B: business.mjs 签名')
{
  const signed = await signBusiness(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', url, body)
  if (signed) {
    const headers = Object.fromEntries(signed)
    headers['Content-Type'] = 'application/json'
    const r = await fetch(url, { method: 'POST', headers, body })
    const t = await r.text()
    console.log(`  HTTP ${r.status}`)
    console.log(`  ${t.slice(0, 300)}`)
  }
}

// ── 对比两者的 payload hash 是不是一样 ──
console.log('\n③ 签名细节对比')
{
  const bodyArr = new Uint8Array(body)
  const nativeHash = createHash('sha256').update(body).digest('hex')
  
  // Web Crypto hash
  const subtleHash = await crypto.subtle.digest('SHA-256', bodyArr)
  const webHash = Array.from(new Uint8Array(subtleHash)).map(b => b.toString(16).padStart(2, '0')).join('')
  
  console.log(`  Node createHash:  ${nativeHash}`)
  console.log(`  Web Crypto digest: ${webHash}`)
  console.log(`  一致: ${nativeHash === webHash ? '✅' : '❌'}`)
}
