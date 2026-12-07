/**
 * 终极探索：找 Space 客户端的后端接口
 * 以及 chat/completions 实际端点 + benefit 机制
 */
import { createHmac, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

function sha256Hex(d) { return createHash('sha256').update(d).digest('hex') }
function hmacSha256Hex(k, d) { return createHmac('sha256', k).update(d).digest('hex') }

async function sign(ak, sk, st, method, urlStr, body, extraHeaders) {
  const u = new URL(urlStr)
  let uri = u.pathname
  if (!uri.endsWith('/')) uri += '/'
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

// 取一个凭据
const cp = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const cred = JSON.parse(JSON.parse(readFileSync(cp, 'utf8'))['CODEARTS_ACCOUNT_1B7BB6B1'])
console.log(`🔑 AK: ${cred.access_key_id}`)

async function req(basePath, method = 'GET', bodyText = undefined, extraHeaders = {}) {
  const [base, path] = basePath.startsWith('http')
    ? [basePath, '']
    : ['https://snap-access.cn-north-4.myhuaweicloud.com', basePath]
  const url = path ? `${base}${path}` : base
  const body = bodyText ? Buffer.from(bodyText) : new Uint8Array()
  const signed = await sign(cred.access_key_id, cred.secret_access_key, cred.security_token, method, url, body)
  const headers = Object.fromEntries(signed)
  headers['Agent-Type'] = 'PromptCenter'
  headers['X-Language'] = 'zh-cn'
  for (const [k, v] of Object.entries(extraHeaders)) headers[k] = v
  const r = await fetch(url, { method, headers, ...bodyText ? { body: bodyText } : {} })
  const text = await r.text()
  let json
  try { json = JSON.parse(text) } catch { json = null }
  return { status: r.status, text, json }
}

// ── 1. benefit 模型端点 ──
console.log('\n① benefit 模型端点 gateway/config')
const gw = await req('https://opengw.developer.huaweicloud.com/api/v1/gateway/config')
console.log(`   HTTP ${gw.status}`)
const models = gw.json?.builtinModels || gw.json?.models || []
console.log(`   模型数: ${models.length}`)
for (const m of models.slice(0, 3)) console.log(`   - ${m.model_id || m.id} maas_type=${m.maas_type}`)

// ── 2. 试不同的 chat 端点 ──
console.log('\n② 试 chat 请求（不同路径 + maas_type=benefit）')
const modelId = 'deepseek-v4-flash'
const chatPaths = [
  '/v1/model/builtin/chat/completions',
  '/snap-manager/v1/model/builtin/chat/completions',
  '/v1/chat/completions',
  '/snap-manager/v1/chat/completions',
  '/chat/completions',
  '/snap-manager/v1/model/chat/completions',
]

for (const p of chatPaths) {
  const r = await req(p, 'POST', JSON.stringify({
    model: modelId,
    messages: [{ role: 'user', content: 'ping' }],
    max_tokens: 5, stream: false, maas_type: 'benefit',
  }), { 'content-type': 'application/json' })
  console.log(`   ${r.status} → ${p}: ${r.text?.slice(0, 120) ?? ''}`)
}

// ── 3. 试非 benefit 模型 ──
console.log('\n③ 试 GLM-5.2（非 benefit）')
const glmPaths = [
  '/v1/model/builtin/chat/completions',
  '/snap-manager/v1/model/builtin/chat/completions',
  '/v1/chat/completions',
  '/chat/completions',
]
for (const p of glmPaths) {
  const r = await req(p, 'POST', JSON.stringify({
    model: 'GLM-5.2',
    messages: [{ role: 'user', content: 'ping' }],
    max_tokens: 5, stream: false,
  }), { 'content-type': 'application/json' })
  console.log(`   ${r.status} → ${p}: ${r.text?.slice(0, 120) ?? ''}`)
}

// ── 4. 试不带签名的 portal 端点 ──
console.log('\n④ portal BFF 端点（无签名，纯 GET）')
const portalBffPaths = [
  'https://codearts.huaweicloud.com/portal/bff/api/credit/balance',
  'https://codearts.huaweicloud.com/portal/bff/api/package/list',
  'https://codearts.huaweicloud.com/portal/bff/api/account/info',
  'https://codearts.huaweicloud.com/portal/bff/api/user/info',
]
for (const url of portalBffPaths) {
  try {
    const r = await fetch(url, { redirect: 'manual', headers: { 'Accept': 'application/json' } })
    const text = await r.text()
    // 如果返回 HTML shell，跳过
    if (text.includes('<script>') && text.includes('window.location')) {
      console.log(`   ${r.status} → ${url.split('portal')[1]} → SPA HTML shell (需要登录)`)
    } else {
      console.log(`   ${r.status} → ${url.split('portal')[1]}: ${text.slice(0, 200)}`)
    }
  } catch (e) {
    console.log(`   ERR → ${url.split('portal')[1]}: ${e.message.slice(0, 60)}`)
  }
}
