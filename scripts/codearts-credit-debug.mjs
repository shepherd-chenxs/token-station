/**
 * CodeArts 积分调试 - 正确签名版本
 * node scripts/codearts-credit-debug.mjs
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHmac, createHash } from 'node:crypto'
import { homedir } from 'node:os'

// ── 正确的 SDK-HMAC-SHA256 签名（从 vendor/channel-pack/src/sign.ts 移植） ──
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
  if (extraHeaders !== undefined) {
    for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value)
  }
  if (method.toUpperCase() !== 'GET') headers.set('content-type', 'application/json')

  const signedHeaders = []
  headers.forEach((_, k) => signedHeaders.push(k))
  signedHeaders.sort()

  const headerLines = signedHeaders.map((k) => `${k}:${headers.get(k)}`)
  const canonicalRequest = [method, uri, query, headerLines.join('\n'), '', signedHeaders.join(';'), payloadHash].join('\n')
  const canonicalHash = sha256Hex(Buffer.from(canonicalRequest))
  const stringToSign = `SDK-HMAC-SHA256\n${dateStamp}\n${canonicalHash}`
  const signature = hmacSha256Hex(Buffer.from(sk), Buffer.from(stringToSign))
  headers.set('Authorization', `SDK-HMAC-SHA256 Access=${ak},SignedHeaders=${signedHeaders.join(';')},Signature=${signature}`)
  return headers
}

// ── 读取实际凭据 ──
const credsPath = join(
  process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
  'bandi', 'externals', 'tokenstation-data', 'channel-credentials.json'
)
console.log('📂 凭据路径:', credsPath)

const raw = readFileSync(credsPath, 'utf8')
const allCreds = JSON.parse(raw)
const codeartsKeys = Object.keys(allCreds).filter(k => k.startsWith('CODEARTS'))
console.log(`✅ 找到 ${codeartsKeys.length} 个 CodeArts 凭据\n`)

const SNAP = 'https://snap-access.cn-north-4.myhuaweicloud.com'

for (const key of codeartsKeys) {
  const cred = JSON.parse(allCreds[key])
  console.log('='.repeat(70))
  console.log(`🔑 ${key}`)
  console.log(`   user_id: ${cred.user_id || '(无)'}`)
  console.log(`   domain_id: ${cred.domain_id || '(无)'}`)

  try {
    const url = `${SNAP}/snap-manager/v1/statistics/plugin`
    const signed = await signRequestHuawei(
      cred.access_key_id, cred.secret_access_key, cred.security_token,
      'GET', url, new Uint8Array()
    )
    // 签名后追加 Agent-Type 和 X-Language（不参与签名）
    const headers = Object.fromEntries(signed)
    headers['Agent-Type'] = 'PromptCenter'
    headers['X-Language'] = 'zh-cn'
    headers['Content-Type'] = 'application/json;charset=UTF-8'

    const resp = await fetch(url, { method: 'GET', headers })
    const text = await resp.text()
    console.log(`\n📡 statistics/plugin → HTTP ${resp.status}`)

    let json
    try { json = JSON.parse(text) } catch {
      console.log('❌ 非 JSON:', text.slice(0, 500))
      continue
    }

    console.log('\n📦 完整 JSON:')
    console.log(JSON.stringify(json, null, 2))

    // 重点分析 metrics
    const metrics = json?.metrics || []
    if (metrics.length > 0) {
      console.log(`\n🎯 METRICS 逐项分析 (${metrics.length} 项):`)
      for (const m of metrics) {
        const remain = m.package_credit_remain
        const amount = m.package_credit_amount
        const used = m.package_credit_used
        console.log(`  "${m.name}"  amount=${amount}  used=${used}  remain=${remain}`)
        // 打印所有字段
        const others = {}
        for (const [k, v] of Object.entries(m)) {
          if (!['name', 'package_credit_amount', 'package_credit_used', 'package_credit_remain'].includes(k)) {
            others[k] = v
          }
        }
        if (Object.keys(others).length > 0) {
          console.log(`    其他字段: ${JSON.stringify(others)}`)
        }
      }
    } else {
      console.log('\n⚠️ metrics 为空或不存在')
    }

    // 看看有没有其他顶级字段可能包含积分
    console.log(`\n📋 顶级 keys: ${Object.keys(json).join(', ')}`)

    // 打印 package 所有字段
    const pkg = json?.package || {}
    if (Object.keys(pkg).length > 0) {
      console.log(`\n📦 package 完整字段:`)
      console.log(JSON.stringify(pkg, null, 2))
    }
  } catch (e) {
    console.error('❌ 请求异常:', e.message)
  }
  console.log()
}
