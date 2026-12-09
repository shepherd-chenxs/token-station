/*
 * hub-login.mjs —— 词元驿站接入将军令（2026-12-09）。
 *
 * 将军令是统一认人的中枢：班底和词元驿站共用它，但账号按产品域隔离。
 * 这里固定带 `product=token-station`：
 *   · 同一个手机号在班底已经有账号，也不会串成同一个词元驿站账号；
 *   · 将军令的密码校验、限流与账号维护都留在中枢，本机不存密码。
 *
 * 账号由将军令统一维护：注册入口已收口，未注册手机号会被中枢直接拒绝，
 * 本机不代注册，只把中枢的 401/403 原样转给页面。
 * 控制台自己的本机管理令牌接口（/session）仍然保留，供一次性链接兑换；
 * 登录页面不再展示令牌入口。
 */

const DEFAULT_HUB_URL = 'https://hub.yuancang.space'
const PRODUCT = 'token-station'
const TIMEOUT_MS = 15_000

function fail(statusCode, message) {
  return Object.assign(new Error(message), { statusCode })
}

/** 中枢地址：TOKEN_STATION_HUB 可改（调试 / 自建），默认与班底同一个将军令 */
export function hubBaseUrl() {
  const raw = String(process.env.TOKEN_STATION_HUB ?? '').trim()
  if (!raw) return DEFAULT_HUB_URL
  const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  try {
    const u = new URL(withProto)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return DEFAULT_HUB_URL
    return `${u.protocol}//${u.host}`
  } catch {
    return DEFAULT_HUB_URL
  }
}

/**
 * 发一个 JSON 请求。错误都转成带 statusCode 的 Error，由管理路由统一回给页面。
 * @param {string} base
 * @param {string} path
 * @param {{ method?: string, body?: any, session?: string }} [opts]
 */
async function call(base, path, { method = 'GET', body, session } = {}) {
  let res
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(session ? { authorization: `Bearer ${session}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    throw fail(502, `连不上将军令（${new URL(base).host}），请检查网络后重试`)
  }
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    throw fail(502, `将军令返回的不是 JSON（HTTP ${res.status}）`)
  }
  if (!res.ok) {
    const code = data?.error?.code
    const message = data?.error?.message ?? `将军令拒绝了这次请求（HTTP ${res.status}）`
    // 认证失败原样回 401/403，页面能直接显示"手机号或密码不对"；其余按中枢故障处理
    const status = res.status === 401 || res.status === 403 ? res.status : 502
    throw fail(status, code ? `${code} · ${message}` : message)
  }
  return data
}

/**
 * 用将军令账号登录词元驿站。
 *
 * 登录成功后拿到的是将军令签的会话，但控制台仍只发自己的本机会话（见 management.mjs）——
 * 这里再问一次 `/v1/me`，一是确认会话有效，二是确认它确实是**词元驿站**的账号
 * （旧中枢若忽略 product，会把班底账号当成本产品账号，这一步把它拦下来）。
 *
 * @param {{ username: string, password: string }} input
 * @returns {Promise<{ account: { id: string, login: string, name: string|null, product: string } }>}
 */
export async function loginWithHub({ username, password }) {
  const base = hubBaseUrl()
  const out = await call(base, '/v1/auth/product-login', {
    method: 'POST',
    body: { username, password, product: PRODUCT },
  })
  const session = String(out?.session ?? '')
  if (!session) throw fail(502, '将军令没有返回登录会话')

  const me = await call(base, '/v1/me', { session })
  if (me?.product !== PRODUCT) {
    throw fail(403, '这个账号不是词元驿站的账号，请用词元驿站账号登录')
  }
  return {
    account: {
      id: String(me.id ?? ''),
      login: String(me.login ?? username),
      name: me.name ?? null,
      product: PRODUCT,
    },
  }
}
