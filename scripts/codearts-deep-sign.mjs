import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHmac, createHash } from 'node:crypto'

function sha256Hex(d) { return createHash('sha256').update(d).digest('hex') }
function hmacSha256Hex(k, d) { return createHmac('sha256', k).update(d).digest('hex') }

async function sign(ak, sk, st, method, urlStr, body) {
  const u = new URL(urlStr)
  let uri = u.pathname; if (!uri.endsWith('/')) uri += '/'
  const query = u.search.slice(1)
  const dateStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const payloadHash = sha256Hex(body)
  const h = new Map()
  h.set('host', u.host); h.set('x-sdk-date', dateStamp); h.set('x-sdk-content-sha256', payloadHash); h.set('x-security-token', st)
  h.set('content-type', 'application/json')
  const sh = []; h.forEach((_, k) => sh.push(k)); sh.sort()
  const cl = sh.map(k => `${k}:${h.get(k)}`)
  const cr = [method, uri, query, cl.join('\n'), '', sh.join(';'), payloadHash].join('\n')
  const ch = sha256Hex(Buffer.from(cr))
  const sts = `SDK-HMAC-SHA256\n${dateStamp}\n${ch}`
  const sig = hmacSha256Hex(Buffer.from(sk), Buffer.from(sts))
  h.set('Authorization', `SDK-HMAC-SHA256 Access=${ak},SignedHeaders=${sh.join(';')},Signature=${sig}`)
  return { headers: Object.fromEntries(h), uri }
}

const cp = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const allCreds = JSON.parse(readFileSync(cp, 'utf8'))
const cred = JSON.parse(allCreds['CODEARTS_ACCOUNT_1B7BB6B1'])

// ── 检查凭据是否过期 ──
console.log('═'.repeat(70))
console.log('凭据检查:')
console.log(`  expires_at: ${cred.expires_at}`)
console.log(`  现在:       ${new Date().toISOString()}`)
console.log(`  过期: ${new Date(cred.expires_at) < new Date() ? '⚠️ 已过期!' : '✅ 有效'}`)
console.log(`  security_token 长度: ${cred.security_token?.length || 0}`)
console.log(`  access_key_id: ${cred.access_key_id}`)
console.log(`  secret_access_key 长度: ${cred.secret_access_key?.length || 0}`)

// ── 先确认 statistics 能不能用（测试签名有效性）──
console.log('\n① statistics/plugin（之前成功过的）')
{
  const url = 'https://snap-access.cn-north-4.myhuaweicloud.com/snap-manager/v1/statistics/plugin'
  const { headers } = await sign(cred.access_key_id, cred.secret_access_key, cred.security_token, 'GET', url, new Uint8Array())
  const r = await fetch(url, { method: 'GET', headers })
  const t = await r.text()
  console.log(`  HTTP ${r.status}`)
  if (r.status === 200) {
    const j = JSON.parse(t)
    console.log(`  ✅ 成功！total remain = ${j.metrics?.find(m => m.name === 'usageTotalPackageCredit')?.package_credit_remain}`)
  } else {
    console.log(`  ❌ ${t.slice(0, 200)}`)
  }
}

// ── chat/completions 详细对比 ──
console.log('\n② chat/completions 详细对比')
const body = Buffer.from(JSON.stringify({
  model: 'GLM-5.2',
  messages: [{ role: 'user', content: 'ping' }],
  max_tokens: 5,
  stream: false,
}))
const chatUrl = 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions'

// 打印签名内容
const { headers: signedHeaders, uri: signedUri } = await sign(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', chatUrl, body)
console.log(`  URL pathname: ${new URL(chatUrl).pathname}`)
console.log(`  签名 uri:    ${signedUri}`)
console.log(`  Content-Type 头: ${signedHeaders['content-type']}`)
console.log(`  x-sdk-date: ${signedHeaders['x-sdk-date']}`)
console.log(`  x-sdk-content-sha256: ${signedHeaders['x-sdk-content-sha256']}`)
console.log(`  Authorization: ${signedHeaders['Authorization']?.slice(0, 80)}...`)

// 用 signed headers + 加上一些额外头试试
const headers = { ...signedHeaders, 'Content-Type': 'application/json' }
const r = await fetch(chatUrl, { method: 'POST', headers, body })
const t = await r.text()
console.log(`\n  HTTP ${r.status}`)
console.log(`  响应: ${t.slice(0, 300)}`)

// ── 试试不带 security_token ──
console.log('\n③ 不带 security_token 试试（会不会它的过期导致问题？）')
{
  const signNoSt = async (ak, sk, method, urlStr, body) => {
    const u = new URL(urlStr)
    let uri = u.pathname; if (!uri.endsWith('/')) uri += '/'
    const query = u.search.slice(1)
    const dateStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
    const payloadHash = sha256Hex(body)
    const h = new Map()
    h.set('host', u.host); h.set('x-sdk-date', dateStamp); h.set('x-sdk-content-sha256', payloadHash)
    h.set('content-type', 'application/json')
    const sh = []; h.forEach((_, k) => sh.push(k)); sh.sort()
    const cl = sh.map(k => `${k}:${h.get(k)}`)
    const cr = [method, uri, query, cl.join('\n'), '', sh.join(';'), payloadHash].join('\n')
    const ch = sha256Hex(Buffer.from(cr))
    const sts = `SDK-HMAC-SHA256\n${dateStamp}\n${ch}`
    const sig = hmacSha256Hex(Buffer.from(sk), Buffer.from(sts))
    h.set('Authorization', `SDK-HMAC-SHA256 Access=${ak},SignedHeaders=${sh.join(';')},Signature=${sig}`)
    return Object.fromEntries(h)
  }
  const headersNoSt = await signNoSt(cred.access_key_id, cred.secret_access_key, 'POST', chatUrl, body)
  headersNoSt['Content-Type'] = 'application/json'
  const r = await fetch(chatUrl, { method: 'POST', headers: headersNoSt, body })
  const t = await r.text()
  console.log(`  HTTP ${r.status}`)
  console.log(`  ${t.slice(0, 300)}`)
}
