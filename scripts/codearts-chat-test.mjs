/**
 * 最终测试：用正确的 CHAT_API_BASE 试聊天请求
 * 以及看实际扣的是哪个积分池（插件层 600 还是主积分 4500）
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

const cp = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const cred = JSON.parse(JSON.parse(readFileSync(cp, 'utf8'))['CODEARTS_ACCOUNT_1B7BB6B1'])

// 先查积分
async function fetchCredits() {
  const url = 'https://snap-access.cn-north-4.myhuaweicloud.com/snap-manager/v1/statistics/plugin'
  const signed = await sign(cred.access_key_id, cred.secret_access_key, cred.security_token, 'GET', url, new Uint8Array())
  const headers = Object.fromEntries(signed)
  headers['Agent-Type'] = 'PromptCenter'; headers['X-Language'] = 'zh-cn'
  const r = await fetch(url, { method: 'GET', headers })
  const j = await r.json()
  const total = j.metrics?.find(m => m.name === 'usageTotalPackageCredit')?.package_credit_remain
  console.log(`📊 当前插件层积分: ${total} (package=${j.package?.package_name_cn}, start=${j.start_date} ~ ${j.end_date})`)
  return total
}

// 发一次对话
async function chat(model, maasType) {
  const url = 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions'
  const body = JSON.stringify({
    model,
    messages: [{ role: 'user', content: 'ping, reply with only PONG' }],
    max_tokens: 5,
    stream: false,
    ...(maasType ? { maas_type: maasType } : {}),
  })
  const signed = await sign(cred.access_key_id, cred.secret_access_key, cred.security_token, 'POST', url, Buffer.from(body), {})
  const headers = Object.fromEntries(signed)
  headers['Agent-Type'] = 'PromptCenter'; headers['X-Language'] = 'zh-cn'; headers['Content-Type'] = 'application/json;charset=UTF-8'
  const r = await fetch(url, { method: 'POST', headers, body })
  const text = await r.text()
  let json
  try { json = JSON.parse(text) } catch { json = null }
  return { status: r.status, json, text: text?.slice(0, 300) }
}

// ── 先查对话前积分 ──
console.log('═' .repeat(60))
console.log('① 对话前积分')
const before = await fetchCredits()

// ── 发几次对话 ──
console.log('\n② 试不同模型 + maas_type')
const configs = [
  { model: 'GLM-5.2', maasType: undefined, desc: 'GLM-5.2 无 benefit' },
  { model: 'deepseek-v4-flash', maasType: undefined, desc: 'deepseek-v4-flash 无 benefit' },
  { model: 'deepseek-v4.1-flash', maasType: 'benefit', desc: 'deepseek-v4.1-flash + benefit' },
]

for (const cfg of configs) {
  console.log(`\n  → ${cfg.desc}`)
  const r = await chat(cfg.model, cfg.maasType)
  if (r.status === 200 && r.json?.choices?.[0]?.message?.content) {
    console.log(`    ✅ 成功: ${r.json.choices[0].message.content?.slice(0, 100)}`)
    if (r.json?.usage) console.log(`    📊 usage: ${JSON.stringify(r.json.usage)}`)
  } else {
    // 可能是 SSE 流 —— 检查开头
    const startsWithData = r.text?.startsWith('data:') || r.text?.includes('data:')
    console.log(`    HTTP ${r.status} ${startsWithData ? '(可能是 SSE)' : ''}`)
    if (r.text) console.log(`    ${r.text.slice(0, 200)}`)
  }
}

// ── 对话后再查积分 ──
console.log('\n③ 对话后积分')
const after = await fetchCredits()
console.log(`\n💡 积分变化: ${before} → ${after} ${after !== before ? '(有变化!)' : '(没变化)'}`)

// ── 额外：试 portal 主账户积分的其他端点 ──
console.log('\n' + '═'.repeat(60))
console.log('④ 试试能否通过签名请求拿到主积分池')
const extraPaths = [
  { host: 'https://snap-access.cn-north-4.myhuaweicloud.com', path: '/snap-manager/v1/statistics' },
  { host: 'https://snap-access.cn-north-4.myhuaweicloud.com', path: '/snap-manager/v1/account/statistics' },
  { host: 'https://snap-access.cn-north-4.myhuaweicloud.com', path: '/v1/account/balance' },
  { host: 'https://opengw.developer.huaweicloud.com', path: '/api/v1/account/balance' },
  { host: 'https://opengw.developer.huaweicloud.com', path: '/api/v1/credit/balance' },
]
for (const { host, path } of extraPaths) {
  const url = `${host}${path}`
  const signed = await sign(cred.access_key_id, cred.secret_access_key, cred.security_token, 'GET', url, new Uint8Array())
  const headers = Object.fromEntries(signed)
  headers['Agent-Type'] = 'PromptCenter'; headers['X-Language'] = 'zh-cn'
  try {
    const r = await fetch(url, { method: 'GET', headers })
    const t = await r.text()
    if (r.status !== 404) {
      console.log(`  ${r.status} → ${host.split('//')[1].slice(0, 20)}${path}: ${t.slice(0, 200)}`)
    }
  } catch (e) { console.log(`  ERR ${path}: ${e.message.slice(0, 60)}`) }
}
