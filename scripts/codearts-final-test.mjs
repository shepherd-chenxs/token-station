/**
 * 完整闭环：发一次对话 → 查积分变化
 * 确认扣的是 600 插件层还是另一个池
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHmac, createHash } from 'node:crypto'

function sha256Hex(d) { return createHash('sha256').update(d).digest('hex') }
function hmacSha256Hex(k, d) { return createHmac('sha256', k).update(d).digest('hex') }

// 正确签名（加尾斜杠 + 用 Headers 对象处理 content-type）
async function signHuawei(ak, sk, st, method, urlStr, body, extraHeaders) {
  const u = new URL(urlStr)
  let uri = u.pathname; if (!uri.endsWith('/')) uri += '/'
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

async function doRequest(cred, method, url, bodyText, extraSigned) {
  const body = bodyText ? Buffer.from(bodyText) : new Uint8Array()
  const signed = await signHuawei(cred.access_key_id, cred.secret_access_key, cred.security_token, method, url, body, extraSigned)
  const headers = new Headers()
  signed.forEach((v, k) => { if (k !== 'content-type') headers.set(k, v) })
  if (method !== 'GET') headers.set('Content-Type', 'application/json')
  const r = await fetch(url, { method, headers, ...bodyText ? { body: bodyText } : {} })
  const text = await r.text()
  let json; try { json = JSON.parse(text) } catch { json = null }
  return { status: r.status, json, text }
}

const cp = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json')
const cred = JSON.parse(JSON.parse(readFileSync(cp, 'utf8'))['CODEARTS_ACCOUNT_1B7BB6B1'])

async function fetchCredits() {
  const r = await doRequest(cred, 'GET', 'https://snap-access.cn-north-4.myhuaweicloud.com/snap-manager/v1/statistics/plugin')
  if (r.json) {
    const total = r.json.metrics?.find(m => m.name === 'usageTotalPackageCredit')
    const basic = r.json.metrics?.find(m => m.name === 'usageBasicPackageCredit')
    const bonus = r.json.metrics?.find(m => m.name === 'usageBonusPackageCredit')
    console.log(`📊 插件层积分:`)
    console.log(`  总计:  ${total?.package_credit_amount}/${total?.package_credit_used}/${total?.package_credit_remain} (amount/used/remain)`)
    console.log(`  基础包: ${basic?.package_credit_amount}/${basic?.package_credit_used}/${basic?.package_credit_remain}`)
    console.log(`  赠送包: ${bonus?.package_credit_amount}/${bonus?.package_credit_used}/${bonus?.package_credit_remain}`)
    console.log(`  package: ${r.json.package?.package_name_cn} (${r.json.package?.spec_code})`)
    console.log(`  周期: ${r.json.start_date} ~ ${r.json.end_date}`)
    return { total, basic, bonus }
  }
  return null
}

console.log('═'.repeat(70))
console.log('① 对话前积分')
const before = await fetchCredits()

console.log('\n② 发起 3 次 GLM-5.2 对话')
for (let i = 1; i <= 3; i++) {
  const r = await doRequest(cred, 'POST', 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions',
    JSON.stringify({ model: 'GLM-5.2', messages: [{ role: 'user', content: `计算 1+${i*10}=? 只回答数字` }], max_tokens: 10, stream: false, tool_stream: true }))
  if (r.status === 200) {
    const usage = r.json?.usage
    const answer = r.json?.choices?.[0]?.message?.content?.slice(0, 50)
    console.log(`  #${i} ✅ HTTP 200 tokens_in=${usage?.prompt_tokens}/${usage?.completion_tokens} out="${answer}"`)
  } else {
    console.log(`  #${i} ❌ HTTP ${r.status}: ${r.text?.slice(0, 100)}`)
  }
}

console.log('\n③ 对话后积分')
const after = await fetchCredits()

console.log('\n' + '═'.repeat(70))
console.log('💡 积分变化对比:')
console.log(`  总积分 remain: ${before?.total?.package_credit_remain} → ${after?.total?.package_credit_remain}`)
console.log(`  总积分 used:   ${before?.total?.package_credit_used} → ${after?.total?.package_credit_used}`)
console.log(`  基础包 used:   ${before?.basic?.package_credit_used} → ${after?.basic?.package_credit_used}`)
console.log(`  赠送包 used:   ${before?.bonus?.package_credit_used} → ${after?.bonus?.package_credit_used}`)

// ④ 试一下 benefit 模型 deepseek-v4.1-flash
console.log('\n④ 试 benefit 模型 (deepseek-v4.1-flash + maas_type: benefit)')
{
  const r = await doRequest(cred, 'POST', 'https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions',
    JSON.stringify({ model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: 'ping, reply with PONG' }], max_tokens: 10, stream: false }),
    { maas_type: 'benefit' })
  if (r.status === 200) {
    const usage = r.json?.usage
    console.log(`  ✅ HTTP 200 tokens_in=${usage?.prompt_tokens}/${usage?.completion_tokens}`)
    console.log(`  备注: benefit 模型扣的是免费额度（插件层 600）吗？还是另一个池？`)
  } else {
    console.log(`  HTTP ${r.status}: ${r.text?.slice(0, 200)}`)
  }
}

// ⑤ benefit 后再查
console.log('\n⑤ benefit 模型后积分')
const afterBenefit = await fetchCredits()
console.log(`  remain: ${after?.total?.package_credit_remain} → ${afterBenefit?.total?.package_credit_remain}`)
