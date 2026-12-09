import { modelAvailability } from '../../src/model-test.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { buildStats } from '../../src/core/stats.js'
import { routableModelIds } from '../../src/core/completion.js'
import { generateKey } from '../../src/forward.js'
import { structuralRejection } from '../../src/trust.js'
import { openLoginTerminal } from './login-terminal.mjs'
import { loginWithHub } from './hub-login.mjs'
import { publicModelVisibility, validateModelVisibility, isModelHidden, hiddenIdsFor } from '../../src/store.js'
import { createWorkbench } from './workbench.mjs'
import { createProviderManagement } from './providers.mjs'
import { createRoutingManagement } from './routing.mjs'
import { createDesktopUpdater } from './desktop-update.mjs'


const PREFIX = '/api/management'
const BOOTSTRAP_MS = 10 * 60_000
const SESSION_MS = 8 * 60 * 60_000
const MAX_BODY_BYTES = 16 * 1024
const ASSETS = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
])
const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
}

function fail(statusCode, message) {
  return Object.assign(new Error(message), { statusCode })
}

function matches(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string' || expected === '') return false
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

async function readBody(req, limit = MAX_BODY_BYTES) {
  if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
    throw fail(415, '请求必须使用 application/json')
  }
  let bytes = 0
  const chunks = []
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > limit) throw fail(413, '请求内容过大')
    chunks.push(chunk)
  }
  let value
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw fail(400, '请求不是有效 JSON') }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw fail(400, '请求必须是 JSON 对象')
  return value
}

const PRIVACY_KINDS = ['email', 'phone', 'idcard', 'bankcard', 'ipv4']

/** The privacy block as the settings page edits and displays it. */
function publicPrivacy(value) {
  const v = value && typeof value === 'object' ? value : {}
  const kinds = {}
  for (const kind of PRIVACY_KINDS) kinds[kind] = v.kinds?.[kind] !== false
  return {
    enabled: v.enabled === true,
    secrets: v.secrets !== false,
    personal: v.personal !== false,
    kinds,
    words: Array.isArray(v.words) ? [...new Set(v.words.filter(w => typeof w === 'string' && w.trim() !== ''))].slice(0, 500) : [],
    wordsAnyCase: v.wordsAnyCase !== false,
    wordsWhole: v.wordsWhole === true,
  }
}

/** Validate an incoming privacy patch; unknown fields are refused. */
function validatePrivacy(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw fail(400, 'privacy 必须是对象')
  const allowed = new Set(['enabled', 'secrets', 'personal', 'kinds', 'words', 'wordsAnyCase', 'wordsWhole'])
  const out = {}
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw fail(400, `不支持的隐私字段：${key}`)
  }
  for (const key of ['enabled', 'secrets', 'personal', 'wordsAnyCase', 'wordsWhole']) {
    if (value[key] === undefined) continue
    if (typeof value[key] !== 'boolean') throw fail(400, `privacy.${key} 必须是布尔值`)
    out[key] = value[key]
  }
  if (value.kinds !== undefined) {
    if (value.kinds === null || typeof value.kinds !== 'object' || Array.isArray(value.kinds)) throw fail(400, 'privacy.kinds 必须是对象')
    const kinds = {}
    for (const kind of PRIVACY_KINDS) {
      if (value.kinds[kind] === undefined) continue
      if (typeof value.kinds[kind] !== 'boolean') throw fail(400, `privacy.kinds.${kind} 必须是布尔值`)
      kinds[kind] = value.kinds[kind]
    }
    out.kinds = kinds
  }
  if (value.words !== undefined) {
    if (!Array.isArray(value.words)) throw fail(400, 'privacy.words 必须是数组')
    const words = []
    for (const word of value.words) {
      if (typeof word !== 'string') throw fail(400, 'privacy.words 必须是字符串数组')
      const trimmed = word.trim()
      if (trimmed === '') continue
      if (trimmed.length > 200) throw fail(400, '自定义词单项过长（上限 200 字）')
      words.push(trimmed)
    }
    out.words = [...new Set(words)].slice(0, 500)
  }
  return out
}

function validateSettings(patch) {
  const visibility = validateModelVisibility(patch)
  const booleans = new Set(['enabled', 'exposeRegionModels', 'streamRecovery', 'standaloneLanEnabled', 'developerPlugins', 'autoUpdateExtensions'])
  const numbers = { probeIntervalMinutes: [1, 1440], defaultMaxTokens: [512, 131072], standaloneLanPort: [0, 65535] }
  const result = {}
  if (Object.hasOwn(patch, 'privacy')) result.privacy = validatePrivacy(patch.privacy)
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'privacy') continue
    if (Object.hasOwn(visibility, key)) { result[key] = visibility[key]; continue }
    if (booleans.has(key)) {
      if (typeof value !== 'boolean') throw fail(400, `${key} 必须是布尔值`)
    } else if (Object.hasOwn(numbers, key)) {
      const [min, max] = numbers[key]
      if (!Number.isInteger(value) || value < min || value > max) throw fail(400, `${key} 必须是 ${min} 到 ${max} 的整数`)
    } else throw fail(400, `不支持的设置字段：${key}`)
    result[key] = value
  }
  return result
}

export function managementSettings(value) {
  return {
    ...publicModelVisibility(value),
    enabled: value.enabled !== false,
    exposeRegionModels: value.exposeRegionModels !== false,
    streamRecovery: value.streamRecovery !== false,
    standaloneLanEnabled: value.standaloneLanEnabled === true,
    standaloneLanPort: value.standaloneLanPort ?? 0,
    probeIntervalMinutes: value.probeIntervalMinutes ?? 15,
    defaultMaxTokens: value.defaultMaxTokens ?? 32768,
    developerPlugins: value.developerPlugins === true,
    autoUpdateExtensions: value.autoUpdateExtensions === true,
    privacy: publicPrivacy(value.privacy),
  }
}

/** 管理读写要求鉴权；登录恢复仅允许同源页面触发固定本机动作。 */
export function createManagement({ stores, runtime, channels, subscriptions, gatewayKeys, workbenchOptions, onSubscriptionsChanged, info, onSettingsChanged, loginTerminal = openLoginTerminal, desktopPlatform = process.platform, desktopArch = process.arch }) {
  // `desktopPlatform`/`desktopArch` are threaded from the caller instead of read
  // from `process` so the Windows-only update flow stays exercisable on a test
  // runner that is neither (`desktop-update.mjs` already takes them this way).
  const desktopUpdate = createDesktopUpdater({ dataDir: info().dataDir, version: process.env.TOKEN_STATION_DESKTOP_VERSION, platform: desktopPlatform, arch: desktopArch })
  let bootstrap = { token: crypto.randomBytes(32).toString('base64url'), until: Date.now() + BOOTSTRAP_MS }
  const sessions = new Map()
  const privilegedSessions = new Set()
  let cookieName
  let closed = false
  let terminalOpening = false
  let terminalOpenedAt = null
  const loginPlatform = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'unsupported'
  /**
   * TOKEN_STATION_DEV_ASSETS=1 时走"每次请求重读磁盘"的开发模式，
   * 免去每次改 CSS/JS 都要重启宿主进程的痛苦。
   * 生产环境不加这个环境变量 → 仍走启动时一次性 readFileSync 的缓存模式，零运行时开销。
   */
  const devAssetsMode = process.env.TOKEN_STATION_DEV_ASSETS === '1'
  const WEB_DIR = new URL('./web/', import.meta.url)
  const STATIC_FILES = new Map([...ASSETS].map(([url, [file, type]]) => [url, { file, type }]))
  const INDEX_HTML = STATIC_FILES.get('/')?.file
  const manifest = JSON.parse(fs.readFileSync(new URL('assets.json', WEB_DIR), 'utf8'))
  if (!Array.isArray(manifest) || manifest.some(name => typeof name !== 'string' || !/^[\w-]+\.(js|css)$/.test(name))) {
    throw new Error('独立端资源清单无效')
  }
  for (const name of manifest) STATIC_FILES.set(`/assets/${name}`, {
    file: name,
    type: name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
  })
  const readAssetBody = entry => {
    if (entry.file === INDEX_HTML) {
      return Buffer.from(fs.readFileSync(new URL(entry.file, WEB_DIR), 'utf8')
        .replace('data-login-platform="unsupported"', `data-login-platform="${loginPlatform}"`))
    }
    return fs.readFileSync(new URL(entry.file, WEB_DIR))
  }
  /** 启动时一次性加载（生产缓存模式）；开发模式下该 Map 永不命中。 */
  const assets = devAssetsMode ? new Map() : new Map(
    [...STATIC_FILES].map(([url, entry]) => [url, { type: entry.type, body: readAssetBody(entry) }])
  )
  const json = (res, status, payload, headers = {}) => {
    res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', ...headers })
    res.end(JSON.stringify(payload))
  }
  const cookie = req => {
    const parts = String(req.headers.cookie ?? '').split(';')
    return parts.map(value => value.trim()).find(value => value.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1)
  }
  const clearCookie = () => `${cookieName}=; Path=${PREFIX}; HttpOnly; SameSite=Strict; Max-Age=0`
  const pruneSessions = () => {
    for (const [id, until] of sessions) if (until <= Date.now()) {
      sessions.delete(id)
      privilegedSessions.delete(id)
    }
  }
  /**
   * Sliding renewal: an active console session never expires mid-use.
   *
   * A fixed 8h deadline killed the page while the user was looking at it
   * (issue #557) — the cookie outlived the server-side record, so the next
   * request 401'd with no way to recover but a manual re-login. Touching the
   * record on each authenticated request keeps an idle console expiring on
   * schedule while a busy one stays alive. The cookie's `Max-Age` is not
   * rewritten here, so a closed tab still drops the session within 8h.
   */
  const touchSession = id => {
    if (typeof id !== 'string' || id === '') return
    const until = sessions.get(id)
    if (until === undefined) return
    const renewed = Date.now() + SESSION_MS
    // Only write when the extension is meaningful, so a busy console does not
    // rewrite the map on every request.
    if (renewed - until > 60_000) sessions.set(id, renewed)
  }
  const authenticated = req => {
    const bearer = /^Bearer (.+)$/i.exec(String(req.headers.authorization ?? ''))?.[1]
    if (matches(bearer, stores.settings.get().forwardKey)) return true
    pruneSessions()
    const id = cookie(req)
    touchSession(id)
    return sessions.has(id)
  }
  const sessionAuthenticated = req => {
    pruneSessions()
    const id = cookie(req)
    touchSession(id)
    return sessions.has(id) && privilegedSessions.has(id)
  }
  const persist = patch => {
    const previous = stores.settings.get()
    stores.settings.update(patch)
    stores.settings.flush()
    if (stores.settings.writeFailed) {
      // 不向页面谎报保存成功；保留原运行配置并由后续写入重试落盘。
      stores.settings.value = previous
      throw fail(500, '无法保存设置，请检查数据目录权限和磁盘空间')
    }
  }
  const workbench = runtime && typeof info().dataDir === 'string' ? createWorkbench({
    dataDir: info().dataDir,
    info: () => ({ ...info(), enabled: stores.settings.get().enabled !== false }),
    key: () => stores.settings.get().forwardKey,
    modelRows: () => runtime.publicModelRows(),
    // 目录投喂用：路由组与模型行一起写进 Claude Code 的 modelPicker。
    combos: () => stores.settings.get().combos ?? [],
    ...workbenchOptions,
  }) : undefined
  const providerManagement = runtime ? createProviderManagement({ stores, runtime, persist }) : undefined
  const routingManagement = runtime ? createRoutingManagement({ stores, runtime, persist }) : undefined
  const gatewayKeysManagement = gatewayKeys ?? undefined
  const summary = () => {
    const state = runtime.state()
    const available = stores.availability.get()
    // The full service reports routability per concrete row. A core runtime
    // only reports routable ids, so keep this management module usable by both.
    const routableRows = state.routableRows
    const routableIds = routableRows === undefined ? routableModelIds(state) : null
    return {
      ...info(),
      channels: channels?.state(),
      settings: managementSettings(stores.settings.get()),
      catalogSyncedAt: stores.settings.get().catalogSyncedAt ?? 0,
      probedAt: available.at ?? 0,

      catalog: state.catalog.map(entry => {
        const measured = modelAvailability(entry.id, available, Boolean(entry.channel))
        return ({
        id: entry.id, name: entry.name, channel: entry.channel ?? 'unknown',
        vision: entry.vision === true, reasoning: entry.reasoning === true || (entry.reasoning !== null && typeof entry.reasoning === 'object'),
        contextWindow: entry.contextWindow ?? entry.context_window, maxOutput: entry.maxOutput ?? entry.max_tokens,
        routable: routableRows === undefined ? routableIds.has(entry.id) : routableRows.has(entry),
        hiddenByUser: isModelHidden(entry, state.settings, state.visibility),
        hiddenIds: hiddenIdsFor(entry, state.visibility),
        ...measured, availability: measured.availabilitySource === 'listing' ? 'listed' : measured.availability,
      }) }),
    }
  }


  async function route(req, res, pathname) {

    const method = req.method ?? 'GET'
    const reply = (statusCode, payload, headers) => json(res, statusCode, payload, headers)
    if (method === 'POST' && pathname === `${PREFIX}/login/terminal`) {
      // 此入口发生在登录前，必须有浏览器的同源 Origin，拒绝跨站和无来源调用。
      if (req.headers.origin !== new URL(`http://${req.headers.host}`).origin ||
          req.headers['sec-fetch-site'] !== 'same-origin') {
        throw fail(403, '请从本机登录页面点击获取令牌')
      }
      const body = await readBody(req)
      if (Object.keys(body).length !== 0) throw fail(400, '获取令牌不接受路径或命令参数')
      if (terminalOpening || (terminalOpenedAt !== null && Date.now() - terminalOpenedAt < 30_000)) {
        throw fail(429, '已请求打开终端，请检查弹出的窗口，30 秒后可重试')
      }
      terminalOpening = true
      try {
        await loginTerminal(info().dataDir)
        terminalOpenedAt = Date.now()
        json(res, 200, { ok: true })
      } finally { terminalOpening = false }
      return
    }
    if (method === 'POST' && pathname === `${PREFIX}/login/hub`) {
      // 登录前入口：必须来自本机登录页的同源提交（与 /login/terminal 同一条口径）
      if (req.headers.origin !== new URL(`http://${req.headers.host}`).origin ||
          req.headers['sec-fetch-site'] !== 'same-origin') {
        throw fail(403, '请从本机登录页面使用将军令登录')
      }
      const body = await readBody(req)
      const username = String(body.username ?? '').trim()
      const password = String(body.password ?? '')
      if (!username || !password) throw fail(400, '请填写手机号和密码')
      // 认证在将军令做；本机只落一枚管理会话，不存密码
      const { account } = await loginWithHub({ username, password })
      pruneSessions()
      if (sessions.size >= 64) throw fail(429, '管理会话过多，请稍后重试')
      const id = crypto.randomBytes(32).toString('base64url')
      sessions.set(id, Date.now() + SESSION_MS)
      // 将军令账号 = 人证：与输入 managementKey 一样进入特权会话（可改渠道 / 路由等）
      privilegedSessions.add(id)
      json(res, 200, { ok: true, account }, {
        'set-cookie': `${cookieName}=${id}; Path=${PREFIX}; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`,
      })
      return
    }
    if (method === 'POST' && pathname === `${PREFIX}/session`) {
      const body = await readBody(req)
      const validBootstrap = bootstrap !== null && bootstrap.until > Date.now() && matches(body.bootstrapToken, bootstrap.token)
      const validManagementKey = matches(body.key, stores.settings.get().managementKey)
      if (!validBootstrap && !validManagementKey && !matches(body.key, stores.settings.get().forwardKey)) throw fail(401, '登录链接已失效或登录令牌不正确')
      pruneSessions()
      if (sessions.size >= 64) throw fail(429, '管理会话过多，请稍后重试')
      // The bootstrap link is deliberately single-use (a test pins that: a
      // replayable one-time link is a replayable credential). What #557 asked
      // for is the *session* surviving normal use, which `touchSession` now
      // handles — a live console is renewed on every authenticated request
      // instead of dying at a fixed 8h mark.
      if (validBootstrap) bootstrap = null
      const id = crypto.randomBytes(32).toString('base64url')
      sessions.set(id, Date.now() + SESSION_MS)
      if (validBootstrap || validManagementKey) privilegedSessions.add(id)
      json(res, 200, { ok: true }, {
        'set-cookie': `${cookieName}=${id}; Path=${PREFIX}; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`,
      })
      return
    }
    const privilegedManagementRoute =
      pathname === `${PREFIX}/desktop-update` || pathname.startsWith(`${PREFIX}/desktop-update/`)
      ||
      pathname === `${PREFIX}/workbench` || pathname.startsWith(`${PREFIX}/workbench/`)
      || pathname === `${PREFIX}/providers` || pathname.startsWith(`${PREFIX}/providers/`)
      || pathname === `${PREFIX}/subscriptions` || pathname.startsWith(`${PREFIX}/subscriptions/`)
      || pathname === `${PREFIX}/routing` || pathname.startsWith(`${PREFIX}/routing/`)
      || pathname === `${PREFIX}/gateway-keys` || pathname.startsWith(`${PREFIX}/gateway-keys/`)
    if (!authenticated(req)) throw fail(401, '请先登录管理页面')
    if (privilegedManagementRoute && !sessionAuthenticated(req)) {
      throw fail(403, '此管理操作需要已登录的本地管理会话')
    }

    if (method === 'POST' && pathname === `${PREFIX}/logout`) {
      await readBody(req)
      sessions.delete(cookie(req))
      privilegedSessions.delete(cookie(req))
      json(res, 200, { ok: true }, { 'set-cookie': clearCookie() })
    } else if (pathname === `${PREFIX}/desktop-update` && method === 'GET') {
      json(res, 200, desktopUpdate.status())
    } else if (pathname === `${PREFIX}/desktop-update/check` && method === 'POST') {
      await readBody(req)
      json(res, 200, desktopUpdate.check())
    } else if (pathname === `${PREFIX}/desktop-update/download` && method === 'POST') {
      await readBody(req)
      json(res, 200, desktopUpdate.download())
    } else if (method === 'GET' && pathname === `${PREFIX}/summary`) {
      json(res, 200, summary())
    } else if (method === 'GET' && pathname === `${PREFIX}/stats`) {
      json(res, 200, buildStats(stores.stats.get(), runtime.catalog))
    } else if (pathname === `${PREFIX}/workbench` && method === 'GET' && workbench) {
      json(res, 200, { clients: workbench.clients(), accounts: subscriptions?.list() ?? [] })
    } else if (pathname === `${PREFIX}/workbench/connect` && method === 'POST' && workbench) {
      const body = await readBody(req)
      json(res, 200, { connection: workbench.connect({ id: body.id, model: body.model }) })
    } else if (pathname === `${PREFIX}/workbench/disconnect/preview` && method === 'POST' && workbench) {
      const body = await readBody(req)
      json(res, 200, { preview: workbench.disconnectPreview({ id: body.id }) })
    } else if (pathname === `${PREFIX}/workbench/disconnect` && method === 'POST' && workbench) {
      const body = await readBody(req)
      json(res, 200, { connection: workbench.disconnect({ id: body.id }) })
    } else if (pathname === `${PREFIX}/routing` && method === 'GET' && routingManagement) {
      json(res, 200, routingManagement.list())
    } else if (pathname.startsWith(`${PREFIX}/routing/`) && method === 'POST' && routingManagement) {
      const action = pathname.slice(`${PREFIX}/routing/`.length)
      if (!['save', 'remove', 'preview', 'template'].includes(action)) throw fail(404, '路由组操作不存在')
      json(res, 200, routingManagement[action](await readBody(req, 128 * 1024)))
    } else if (pathname === `${PREFIX}/providers` && method === 'GET' && providerManagement) {
      json(res, 200, providerManagement.list())
    } else if (pathname.startsWith(`${PREFIX}/providers/`) && method === 'POST' && providerManagement) {
      const action = pathname.slice(`${PREFIX}/providers/`.length)
      const body = await readBody(req, 128 * 1024)
      if (!['save', 'remove', 'test', 'discover'].includes(action)) throw fail(404, '供应商操作不存在')
      const controller = new AbortController()
      const abort = () => controller.abort()
      res.once('close', abort)
      try { json(res, 200, await providerManagement[action](body, controller.signal)) }
      finally { res.removeListener('close', abort) }
    } else if (pathname === `${PREFIX}/subscriptions` && method === 'GET' && subscriptions) {
      json(res, 200, { accounts: subscriptions.list() })
    } else if (pathname === `${PREFIX}/subscriptions/discover` && method === 'GET' && subscriptions) {
      const discovered = await subscriptions.discover()
      json(res, 200, { candidates: [
        { provider: 'codex', label: 'Codex / ChatGPT' },
        { provider: 'claude', label: 'Claude Code' },
        { provider: 'gemini', label: 'Gemini CLI' },
      ].map(row => ({ ...row, available: discovered.some(candidate => candidate.provider === row.provider) })) })
    } else if (pathname.startsWith(`${PREFIX}/subscriptions/`) && method === 'POST' && subscriptions) {
      const action = pathname.slice(`${PREFIX}/subscriptions/`.length)
      const body = await readBody(req, 1024 * 1024)
      if (action === 'import') await subscriptions.import(body)
      else if (action === 'import-local') await subscriptions.importLocal(body)
      else if (action === 'enabled') await subscriptions.setEnabled(body)
      else if (action === 'remove') await subscriptions.remove(body)
      else if (action === 'quota') {
        const controller = new AbortController()
        const abort = () => controller.abort()
        res.once('close', abort)
        try { await subscriptions.refreshQuota({ ...body, signal: controller.signal }) }
        finally { res.removeListener('close', abort) }
      } else throw fail(404, '订阅操作不存在')
      runtime.syncAggregateCatalog()
      json(res, 200, { accounts: subscriptions.list() })
    } else if (method === 'POST' && pathname === `${PREFIX}/channels/rpc` && channels) {
      // 渠道备份导入包含多账号凭据，仍限制总大小，但不能套设置表单的 16KB。
      const body = await readBody(req, 8 * 1024 * 1024)
      if (body.method === 'gateway.getEnabled' || body.method === 'gateway.setEnabled') {
        if (body.method === 'gateway.setEnabled') {
          if (typeof body.payload?.enabled !== 'boolean') throw fail(400, 'enabled 必须是布尔值')
          persist({ enabled: body.payload.enabled })
          await onSettingsChanged()
        }
        const base = new URL(info().baseUrl)
        json(res, 200, { ok: true, value: {
          enabled: stores.settings.get().enabled !== false, running: stores.settings.get().enabled !== false,
          blockedByEnv: false, address: { host: base.hostname, port: Number(base.port) },
          apiKey: { value: stores.settings.get().forwardKey, path: `${info().dataDir}/settings.json`, fromEnv: false },
          models: runtime.publicModelRows(), modelsSource: 'catalog',
        } })
      } else {
        const controller = new AbortController()
        const abort = () => controller.abort()
        res.once('close', abort)
        try { json(res, 200, await channels.rpc(body, controller.signal)) }
        finally { res.removeListener('close', abort) }
      }
    } else if (pathname === `${PREFIX}/gateway-keys` && method === 'GET' && gatewayKeysManagement) {
      json(res, 200, { keys: gatewayKeysManagement.list() })
    } else if (pathname.startsWith(`${PREFIX}/gateway-keys/`) && method === 'POST' && gatewayKeysManagement) {
      const action = pathname.slice(`${PREFIX}/gateway-keys/`.length)
      const body = await readBody(req)
      if (action === 'create') {
        const { name } = body
        if (Object.keys(body).length !== 1) throw fail(400, '创建网关密钥只接受 name 字段')
        json(res, 200, { row: gatewayKeysManagement.create({ name }) })
      } else if (action === 'enabled') {
        if (typeof body.id !== 'string' || body.id === '') throw fail(400, '请提供密钥 id')
        gatewayKeysManagement.setEnabled(body)
        json(res, 200, { keys: gatewayKeysManagement.list() })
      } else if (action === 'remove') {
        if (typeof body.id !== 'string' || body.id === '') throw fail(400, '请提供密钥 id')
        gatewayKeysManagement.remove(body)
        json(res, 200, { keys: gatewayKeysManagement.list() })
      } else throw fail(404, '网关密钥操作不存在')
    } else if (method === 'POST' && pathname === `${PREFIX}/settings`) {
      const patch = validateSettings(await readBody(req))
      if (patch.privacy !== undefined) {
        const current = publicPrivacy(stores.settings.get().privacy)
        patch.privacy = { ...current, ...patch.privacy, kinds: { ...current.kinds, ...(patch.privacy.kinds ?? {}) } }
      }
      persist(patch)
      await onSettingsChanged()
      json(res, 200, { settings: managementSettings(stores.settings.get()), lan: info().lan })
    } else if (method === 'GET' && pathname === `${PREFIX}/lan/key`) {
      json(res, 200, { key: stores.settings.get().standaloneLanKey ?? '' })
    } else if (method === 'POST' && pathname === `${PREFIX}/lan/key/rotate`) {
      const body = await readBody(req)
      if (body.confirm !== true || Object.keys(body).length !== 1) throw fail(400, 'LAN key rotation requires only confirm: true')
      persist({ standaloneLanKey: generateKey() })
      json(res, 200, { key: stores.settings.get().standaloneLanKey })
    } else if (method === 'GET' && pathname === `${PREFIX}/key`) {
      json(res, 200, { key: stores.settings.get().forwardKey })
    } else if (method === 'POST' && pathname === `${PREFIX}/key/rotate`) {
      const body = await readBody(req)
      if (body.confirm !== true) throw fail(400, '请确认轮换 API Key')
      const id = cookie(req)
      persist({ forwardKey: generateKey() })
      // 仅当前管理会话保留；旧密钥与其他会话立即失效。
      const until = sessions.get(id)
      const privileged = privilegedSessions.has(id)
      sessions.clear()
      privilegedSessions.clear()
      if (until) sessions.set(id, until)
      if (until && privileged) privilegedSessions.add(id)
      bootstrap = null
      json(res, 200, { key: stores.settings.get().forwardKey })
    } else if (method === 'POST' && pathname === `${PREFIX}/models/refresh`) {
      const body = await readBody(req)
      // `probe` is retained in the contract for older clients, but there is no
      // anonymous lane left to probe; only its type is still validated.
      if (body.probe !== undefined && typeof body.probe !== 'boolean') throw fail(400, 'probe 必须是布尔值')
      const { sources } = await runtime.refreshCatalog({ force: true, report: true })
      json(res, 200, { ...summary(), sources })
    } else if (method === 'POST' && pathname === `${PREFIX}/models/test`) {
      const body = await readBody(req)
      if (stores.settings.get().enabled === false) throw fail(503, '推理服务已暂停，请先在服务设置中启用')
      if (typeof body.model !== 'string' || body.model.length > 300) throw fail(400, '请选择有效模型')
      const controller = new AbortController()
      const abort = () => controller.abort()
      res.once('close', abort)
      try {
        const result = await runtime.testModel(body.model, undefined, { signal: controller.signal })
        if (!controller.signal.aborted) json(res, 200, result)
      } catch (error) {
        if (!controller.signal.aborted) throw fail(error.status === 404 ? 404 : error.code === 'TIMEOUT' ? 504 : 502, String(error.message ?? '模型测试失败'))
      } finally {
        res.removeListener('close', abort)
      }
    } else throw fail(404, '管理接口不存在')
  }

  return {
    setPort(port) { cookieName = `tks_management_${port}` },
    get bootstrapFragment() { return bootstrap === null ? '' : `#login=${bootstrap.token}` },
    async handleRequest(req, res) {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      // dev 模式每次重读磁盘；生产模式走启动时缓存的 assets Map
      const staticEntry = STATIC_FILES.get(pathname)
      const asset = staticEntry
        ? devAssetsMode
          ? { type: staticEntry.type, body: readAssetBody(staticEntry) }
          : assets.get(pathname)
        : null
      const isApi = pathname === PREFIX || pathname.startsWith(`${PREFIX}/`)
      if (!asset && !isApi) return false
      // 不接受插件专用 dsh-app Referer；独立管理只允许本页面的 HTTP 来源。
      const referer = req.headers.referer
      const origin = req.headers.origin
      const malformedSource = [referer, origin].some(value => value !== undefined && (
        typeof value !== 'string' || !value.startsWith('http://')
      ))
      if (closed || !cookieName) json(res, 503, { error: '服务正在停止或启动' })
      else if (malformedSource || structuralRejection(req) !== undefined) json(res, 403, { error: '管理接口仅允许本机同源访问' })
      else if (asset) {
        if (req.method !== 'GET' && req.method !== 'HEAD') json(res, 405, { error: '资源仅支持 GET 或 HEAD' })
        else {
          res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': asset.type })
          res.end(req.method === 'HEAD' ? undefined : asset.body)
        }
      } else {
        try { await route(req, res, pathname) } catch (error) {
          // 没有 statusCode = 代码里没预料到的异常。页面上只能回一句「请查看服务日志」，
          // 所以日志里必须真有东西 —— 否则那句提示就是把用户往空日志里指
          // （2026-12-04 打包漏 codex-base-prompt.md 那次，日志里一行都没有）。
          if (!error?.statusCode) console.error(`[management] ${req.method} ${pathname} 处理失败：`, error)
          if (!res.destroyed && !res.headersSent) json(res, error.statusCode ?? 500, {
            error: error.statusCode ? error.message : '管理操作失败，请查看服务日志',
          })
        }
      }
      return true
    },
    dispose() { desktopUpdate.close(); closed = true; bootstrap = null; sessions.clear(); privilegedSessions.clear(); return workbench?.dispose() },
  }
}
