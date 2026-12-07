/**
 * 研究脚本：CodeArts 积分链路探索
 * 1. 试 chat/completions（扣哪个积分池？插件层 600 能用不？）
 * 2. 逆向 Space 客户端可能用的 portal 端点
 * 3. 找账户总积分的真实来源
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHmac, createHash } from 'node:crypto'
import { homedir } from 'node:os'

function sha256Hex(data) { return createHash('sha256').update(data).digest('hex') }
function hmacSha256Hex(key, data) { return createHmac('sha256', key).update(data).digest('hex') }

async function signRequestHuawei(ak, sk, securityToken, method, urlStr, body, extraHeaders) {
  const url = new URL(urlStr)
  let uri = url.pathname
  if (!uri.endsWith('/')) uri += '/'
  const query = url.search.slice(1)
  const dateStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  const payloadHash = sha256Hex(body)
  const headers = new Map()
  headers.set('host', url.host)
  headers.set('x-sdk-date', dateStamp)
  headers.set('x-sdk-content-sha256', payloadHash)
  headers.set('x-security-token', securityToken)
  if (extraHeaders !== undefined) for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v)
  if (method.toUpperCase() !== 'GET') headers.set('content-type', 'application/json')
  const signedHeaders = []; headers.forEach((_, k) => signedHeaders.push(k)); signedHeaders.sort()
  const headerLines = signedHeaders.map((k) => `${k}:${headers.get(k)}`)
  const canonicalRequest = [method, uri, query, headerLines.join('\n'), '', signedHeaders.join(';'), payloadHash].join('\n')
  const canonicalHash = sha256Hex(Buffer.from(canonicalRequest))
  const stringToSign = `SDK-HMAC-SHA256\n${dateStamp}\n${canonicalHash}`
  const signature = hmacSha256Hex(Buffer.from(sk), Buffer.from(stringToSign))
  headers.set('Authorization', `SDK-HMAC-SHA256 Access=${ak},SignedHeaders=${signedHeaders.join(';')},Signature=${signature}`)
  return headers
}

// 读取一个 CodeArts 凭据（用第一个）
const credsPath = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const allCreds = JSON.parse(readFileSync(credsPath, 'utf8'))
const codeartsKey = Object.keys(allCreds).find(k => k.startsWith('CODEARTS'))
const cred = JSON.parse(allCreds[codeartsKey])
console.log(`🔑 用凭据: ${codeartsKey}`)

const SNAP = 'https://snap-access.cn-north-4.myhuaweicloud.com'

async function req(path, method = 'GET', bodyText = undefined, extraHeaders = {}) {
  const url = `${SNAP}${path}`
  const body = bodyText ? Buffer.from(bodyText) : new Uint8Array()
  const signed = await signRequestHuawei(cred.access_key_id, cred.secret_access_key, cred.security_token, method, url, body)
  const headers = Object.fromEntries(signed)
  headers['Agent-Type'] = 'PromptCenter'
  headers['X-Language'] = 'zh-cn'
  for (const [k, v] of Object.entries(extraHeaders)) headers[k] = v

  const resp = await fetch(url, { method, headers, ...bodyText ? { body: bodyText } : {} })
  const text = await resp.text()
  let json
  try { json = JSON.parse(text) } catch { json = null }
  return { status: resp.status, text, json, headers: Object.fromEntries(resp.headers) }
}

// ── 1. 试 chat/completions ──
console.log('\n' + '═'.repeat(70))
console.log('① 试 chat/completions（看看插件配额 600 能不能用）')

const chatResp = await req(
  '/snap-manager/v1/model/builtin/chat/completions',
  'POST',
  JSON.stringify({
    model: 'deepseek-v4-flash',
    messages: [{ role: 'user', content: 'ping' }],
    max_tokens: 10,
    stream: false,
  }),
  { 'content-type': 'application/json;charset=UTF-8' }
)
console.log(`POST /chat/completions → HTTP ${chatResp.status}`)
console.log(JSON.stringify(chatResp.json ?? chatResp.text, null, 2).slice(0, 1000))

// ── 2. 找 portal 端点（Space 客户端可能用的）──
console.log('\n' + '═'.repeat(70))
console.log('② 探测 portal 端点（Space 客户端可能从这里拿到总积分 4492）')

const PORTAL_BASE = 'https://codearts.huaweicloud.com'
const IAM_BASE = 'https://auth.huaweicloud.com'

// 试试 portal 的几个常见路径
const portalPaths = [
  '/portal/api/credit/package',
  '/portal/api/credit/balance',
  '/portal/api/credit/detail',
  '/portal/api/account/balance',
  '/portal/api/package/detail',
  '/portal/api/credit/package/detail',
  '/portal/api/statistics',
  '/portal/bff/api/credit/balance',
  '/portal/bff/api/account',
  '/snap-manager/v1/statistics',
  '/snap-manager/v1/statistics/account',
]

for (const path of portalPaths) {
  const url = `${PORTAL_BASE}${path}`
  try {
    const resp = await fetch(url, { method: 'GET', redirect: 'manual' })
    const loc = resp.headers.get('location') || ''
    // 302 到 auth 说明是 Cookie 鉴权路径
    if (resp.status === 302 || resp.status === 307) {
      console.log(`  ${resp.status} → ${path} → 重定向到 ${loc.slice(0, 100)}`)
    } else if (resp.status !== 404) {
      const text = await resp.text()
      console.log(`  ${resp.status} → ${path}: ${text.slice(0, 200)}`)
    }
  } catch (e) {
    console.log(`  ERR → ${path}: ${e.message.slice(0, 80)}`)
  }
}

// ── 3. 看看 statistics/plugin 还有没有其他参数能拿更多信息 ──
console.log('\n' + '═'.repeat(70))
console.log('③ statistics/plugin 带额外参数探测')

const extraQueries = [
  '',
  '?scope=user',
  '?scope=account',
  '?scope=enterprise',
  '?with_detail=true',
  '?version=2',
  '?channel=Web',
  '?channel=IDE',
]

for (const q of extraQueries) {
  const r = await req(`/snap-manager/v1/statistics/plugin${q}`)
  // 比较 total credit remain 是否变化
  const totalRemain = r.json?.metrics?.find(m => m.name === 'usageTotalPackageCredit')?.package_credit_remain
  const pkgName = r.json?.package?.package_name_cn || r.json?.package?.package_name_en
  if (totalRemain !== undefined || pkgName) {
    console.log(`  ${q || '(无)'} → remain=${totalRemain} pkg=${pkgName} start=${r.json?.start_date}`)
  } else if (r.status !== 200) {
    console.log(`  ${q || '(无)'} → HTTP ${r.status}: ${r.text?.slice(0, 150)}`)
  }
}

// ── 4. 用 portal base 试试 snap-manager 端点 ──
console.log('\n' + '═'.repeat(70))
console.log('④ 试 portal 域名 + snap-manager 路径')

const portalSnapResp = await fetch(
  `${PORTAL_BASE}/snap-manager/v1/statistics/plugin`,
  {
    method: 'GET',
    headers: { 'Agent-Type': 'PromptCenter', 'X-Language': 'zh-cn' },
    redirect: 'manual',
  }
)
console.log(`  portal/snap-manager → HTTP ${portalSnapResp.status} location=${portalSnapResp.headers.get('location')?.slice(0, 100)}`)
