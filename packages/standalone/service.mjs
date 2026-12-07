import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import crypto from 'node:crypto'
import { createModelRuntime, createRuntimeStores } from '../../src/core/runtime.js'
import { ROUTE_MAIN, ROUTE_REGION } from '../../src/adapter.js'
import { modelAvailability } from '../../src/model-test.js'
import { STATE } from '../../src/probe.js'
import { buildModelVisibility, isModelHidden } from '../../src/store.js'
import { publicModelRows as publicCoreModelRows } from '../../src/core/completion.js'
import { generateKey, rankLanAddresses, startForwardServer, startLanRelay } from '../../src/forward.js'
import { isLoopbackHost } from '../../src/trust.js'
import { createManagement } from './management.mjs'
import { createChannelRuntime } from './channels/runtime.mjs'
import { createGatewayKeys } from './gateway-keys.mjs'
import { createSubscriptions } from '../../src/subscriptions.js'
import { createSubscriptionRuntime } from '../../src/subscription-completion.js'
import { configureRedactKey, privacyOptions } from '../../src/redact.js'


const PRODUCT = 'token-station-standalone'
// 版本真源唯一：仓库根目录 version.json（安装版由打包流程摊到服务根目录）。
const VERSION = JSON.parse(fs.readFileSync(new URL('../../version.json', import.meta.url), 'utf8')).version

export function resolveStandaloneDataDir(env = process.env, home = os.homedir()) {
  const configured = typeof env.TOKEN_STATION_HOME === 'string' ? env.TOKEN_STATION_HOME.trim() : ''
  return configured === '' ? path.join(home, '.token-station') : path.resolve(configured)
}

/** 内核自动释放的互斥端点，串行化同一数据目录的锁检查与回收。 */
async function acquireProcessGuard(dataDir) {
  // 其他平台保留原来的保守文件锁行为，不使用会遗留文件的 Unix Socket。
  if (process.platform !== 'win32' && process.platform !== 'linux') return null
  let canonical = fs.realpathSync.native(dataDir)
  if (process.platform === 'win32') canonical = canonical.toLowerCase()
  const id = crypto.createHash('sha256').update(canonical).digest('hex')
  const address = process.platform === 'win32' ? `\\\\.\\pipe\\tks-service-lock-${id}` : `\0tks-service-lock-${id}`
  const server = net.createServer(socket => socket.destroy())
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(address, resolve)
    })
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      throw Object.assign(new Error('数据目录已被服务占用'), { code: 'EEXIST', cause: error })
    }
    throw error
  }
  server.unref()
  return () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
}

async function acquireServiceLock(dataDir) {
  const releaseGuard = await acquireProcessGuard(dataDir)
  const lockFile = path.join(dataDir, 'service.lock')
  const token = crypto.randomUUID()
  let lock
  let ownedStat
  const removeOwnedLock = () => {
    try {
      const current = fs.lstatSync(lockFile)
      if (current.isFile() && current.dev === ownedStat.dev && current.ino === ownedStat.ino) {
        fs.unlinkSync(lockFile)
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  try {
    try { lock = fs.openSync(lockFile, 'wx', 0o600) }
    catch (error) {
      if (error.code !== 'EEXIST' || !releaseGuard) throw error
      const previousStat = fs.lstatSync(lockFile)
      if (!previousStat.isFile()) throw error
      const previous = fs.readFileSync(lockFile, 'utf8')
      let owner
      try { owner = JSON.parse(previous) } catch { throw error }
      if (owner?.product !== PRODUCT || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw error
      // 只有 ESRCH 能证明进程已经退出；无权限、PID 复用等情况均保留原锁。
      let exited = false
      try { process.kill(owner.pid, 0) }
      catch (probeError) { exited = probeError.code === 'ESRCH' }
      if (!exited) throw error
      const current = fs.lstatSync(lockFile)
      if (current.dev !== previousStat.dev || current.ino !== previousStat.ino ||
          fs.readFileSync(lockFile, 'utf8') !== previous) throw error
      fs.unlinkSync(lockFile)
      lock = fs.openSync(lockFile, 'wx', 0o600)
    }
    ownedStat = fs.fstatSync(lock)
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, product: PRODUCT, token }))
  } catch (error) {
    try {
      if (lock !== undefined) {
        fs.closeSync(lock)
        if (ownedStat) removeOwnedLock()
      }
    } finally { await releaseGuard?.() }
    throw error
  }
  return async () => {
    try {
      // 在关闭文件句柄前核对归属，避免异常替换的锁被本实例清理。
      const current = JSON.parse(fs.readFileSync(lockFile, 'utf8'))
      if (current?.token === token && current.pid === process.pid && current.product === PRODUCT) removeOwnedLock()
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    } finally {
      try { fs.closeSync(lock) } finally { await releaseGuard?.() }
    }
  }
}

/** 直接创建核心和 HTTP 服务，不加载插件入口、Cordis 或 DSH 凭据。 */
export async function startStandalone({
  dataDir = resolveStandaloneDataDir(), host = '127.0.0.1', port,
  logger = console, refresh = true, probe, lanEnabled, lanPort,
  startRelay = startLanRelay,
  workbenchOptions, subscriptionOptions,
  // The desktop updater judges the host it runs on (`win32` + `x64` only). It
  // already takes `platform`/`arch` at its own boundary, so they are threaded
  // through here rather than re-derived: a test runner is never a Windows x64
  // host, and the update flow has to be exercisable where CI actually runs.
  desktopPlatform = process.platform, desktopArch = process.arch,
} = {}) {
  if (!isLoopbackHost(host)) throw new TypeError('the standalone service binds a loopback address only')
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw new TypeError('dataDir must be an absolute path')
  if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) {
    throw new TypeError('port must be an integer between 0 and 65535')
  }
  if (lanEnabled !== undefined && typeof lanEnabled !== 'boolean') throw new TypeError('lanEnabled must be a boolean')
  if (lanPort !== undefined && (!Number.isInteger(lanPort) || lanPort < 0 || lanPort > 65535)) {
    throw new TypeError('lanPort must be an integer between 0 and 65535')
  }
  if (typeof desktopPlatform !== 'string' || desktopPlatform === '') throw new TypeError('desktopPlatform must be a non-empty string')
  if (typeof desktopArch !== 'string' || desktopArch === '') throw new TypeError('desktopArch must be a non-empty string')
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  // 隐私脱敏的占位符密钥：持久化到数据目录，使同一敏感值跨重启仍是同一占位符。
  try {
    const redactKeyFile = path.join(dataDir, 'redact.key')
    let redactKey = fs.existsSync(redactKeyFile) ? fs.readFileSync(redactKeyFile) : null
    if (!redactKey || redactKey.length < 16) {
      redactKey = crypto.randomBytes(32)
      fs.writeFileSync(redactKeyFile, redactKey, { mode: 0o600 })
      try { fs.chmodSync(redactKeyFile, 0o600) } catch { /* Windows 上尽力而为 */ }
    }
    configureRedactKey(redactKey)
  } catch (error) {
    logger.warn?.(`token-station standalone: could not set up the redaction key (${error?.message ?? error}); placeholders stay in-process only`)
  }
  const releaseLock = await acquireServiceLock(dataDir)
  // 插件中心已下线，第三方插件不再被任何代码加载；按产品决定一并清除其
  // 插件包、密钥与审计日志，避免旧代码留在数据目录里。
  const retiredPlugins = path.join(dataDir, 'extensions')
  if (fs.existsSync(retiredPlugins)) {
    try {
      fs.rmSync(retiredPlugins, { recursive: true, force: true })
      logger.info?.('token-station standalone: removed the retired plugin directory')
    } catch (error) {
      logger.warn?.(`token-station standalone: could not remove the retired plugin directory (${error?.message ?? error})`)
    }
  }
  let stores
  let runtime
  let listener
  let management
  let channels
  let gatewayKeys
  let subscriptions
  let timer
  let refreshInFlight
  let closing
  let stopped = false
  let relay
  let relayTarget
  let relayRequestedPort
  let relayError = null
  let relayChanges = Promise.resolve()
  const lanState = () => {
    const value = stores.settings.get()
    const addresses = rankLanAddresses(os.networkInterfaces())
    return {
      enabled: value.standaloneLanEnabled === true,
      running: relay !== undefined,
      host: relay?.host ?? '0.0.0.0',
      requestedPort: value.standaloneLanPort ?? 0,
      port: relay?.port ?? null,
      addresses,
      baseUrls: relay ? addresses.map(address => `http://${address}:${relay.port}/v1`) : [],
      error: relayError,
    }
  }
  async function closeRelay() {
    const current = relay
    const target = relayTarget
    relay = undefined
    relayTarget = undefined
    relayRequestedPort = undefined
    await Promise.all([current?.close(), target?.close()])
  }
  function reconcileRelay() {
    relayChanges = relayChanges.then(async () => {
      const value = stores.settings.get()
      const wantedPort = value.standaloneLanPort ?? 0
      relayError = null
      if (stopped || value.enabled === false || value.standaloneLanEnabled !== true) {
        await closeRelay()
        return
      }
      if (relay && relayRequestedPort === wantedPort) return
      await closeRelay()
      try {
        if (typeof value.standaloneLanKey !== 'string' || value.standaloneLanKey === '' ||
            value.standaloneLanKey === value.forwardKey) {
          settingsPersist({ standaloneLanKey: generateKey() })
        }
        // The shared relay targets IPv4 loopback. An IPv6 management bind needs
        // a separate inference-only loopback target, with no management handler.
        if (listener.server.address().address !== '127.0.0.1') {
          relayTarget = await startForwardServer({
            config: () => ({
              host: '127.0.0.1', port: 0,
              enabled: !stopped && stores.settings.get().enabled !== false,
              key: stores.settings.get().forwardKey,
            }),
            complete: runtime.complete, modelRows: runtime.publicModelRows,
            gatewayKeys: () => gatewayKeys.plainKeys(),
            onKeyUsage: event => gatewayKeys.record(event),
            privacy: () => privacyOptions(stores.settings.get()),
          })
        }
        const targetPort = relayTarget?.port ?? listener.port
        const started = await startRelay({
          config: () => ({
            enabled: !stopped && stores.settings.get().enabled !== false && stores.settings.get().standaloneLanEnabled === true,
            host: '0.0.0.0', port: wantedPort, targetPort,
            lanKey: stores.settings.get().standaloneLanKey,
            localKey: stores.settings.get().forwardKey,
            gatewayKeys: gatewayKeys.plainKeys(),
          }),
          log: message => logger.warn?.(`token-station standalone LAN: ${message}`),
        })
        relay = started
        relayRequestedPort = wantedPort
        if (stopped || stores.settings.get().enabled === false || stores.settings.get().standaloneLanEnabled !== true) await closeRelay()
      } catch (error) {
        await closeRelay()
        relayError = `LAN relay could not start (${/^[A-Z0-9_]+$/.test(error.code ?? '') ? error.code : 'START_FAILED'})`
        logger.warn?.(relayError)
      }
    })
    return relayChanges
  }
  function settingsPersist(patch) {
    const previous = stores.settings.get()
    stores.settings.update(patch)
    stores.settings.flush()
    if (stores.settings.writeFailed) {
      stores.settings.value = previous
      throw new Error('could not persist the standalone LAN settings')
    }
  }
  try {
    stores = createRuntimeStores({ dataDir, logger })
    const { settings } = stores
    const savedPort = settings.get().standalonePort
    const requestedPort = port ?? (Number.isInteger(savedPort) && savedPort >= 0 && savedPort <= 65535 ? savedPort : 18063)
    const existingKey = settings.get().forwardKey
    const key = typeof existingKey === 'string' && existingKey !== '' ? existingKey : generateKey()
    const savedLanPort = settings.get().standaloneLanPort
    settings.update({
      forwardKey: key,
      managementKey: typeof settings.get().managementKey === 'string' && settings.get().managementKey !== ''
        && settings.get().managementKey !== key ? settings.get().managementKey : generateKey(),
      standaloneLanEnabled: lanEnabled ?? settings.get().standaloneLanEnabled === true,
      standaloneLanPort: lanPort ?? (Number.isInteger(savedLanPort) && savedLanPort >= 0 && savedLanPort <= 65535 ? savedLanPort : 0),
    })
    settings.flush()
    if (settings.writeFailed) throw new Error('could not persist the standalone API key')
    gatewayKeys = createGatewayKeys({ dataDir, logger })
    subscriptions = createSubscriptions({ dataDir, ...subscriptionOptions })
    const subscriptionRuntime = createSubscriptionRuntime({ subscriptions, stats: stores.stats, logger })
    channels = await createChannelRuntime({
      dataDir, logger, stats: stores.stats,
      onChanged: () => { runtime?.syncAccountCatalog?.() },
    })
    runtime = createModelRuntime({
      ...stores, logger, attributionUserAgent: `${PRODUCT}/${VERSION}`,
      subscriptionRuntime,
      accountRuntime: channels,
    })
    const core = runtime
    const channelRows = () => channels.publicModelRows()
    const completeCatalog = () => core.catalog
    const completeState = () => {
      const base = core.state()
      const catalog = completeCatalog()
      const familyKeysById = new Map(base.visibility.familyKeysById)
      for (const row of channelRows()) familyKeysById.set(row.id, null)
      const visibility = buildModelVisibility(base.settings, familyKeysById)
      const available = stores.availability.get()
      const settings = base.settings
      const expose = settings?.exposeRegionModels !== false
      const verdictOf = entry => modelAvailability(entry.id, available, Boolean(entry.channel)).availability
      const usable = catalog.filter(entry => verdictOf(entry) !== STATE.unavailable)
      const main = []
      const region = []
      for (const entry of usable) {
        if (isModelHidden(entry, settings, visibility)) continue
        if (verdictOf(entry) !== STATE.regionBlocked) main.push(entry)
        else if (expose) region.push(entry)
      }
      const routableRows = new Set([...main, ...region])
      const membership = {}
      if (main.length > 0) membership[ROUTE_MAIN] = [...new Set(main.map(entry => entry.id))]
      if (region.length > 0) membership[ROUTE_REGION] = [...new Set(region.map(entry => entry.id))]
      return {
        ...base,
        catalog,
        visibility,
        membership,
        routableRows,
      }
    }
    const publicRows = () => {
      const snapshot = completeState()
      const routableKeys = new Set([...snapshot.routableRows].map(row => `${row.channel}/${row.id}`))
      const accountRows = channelRows()
      const accountKeys = new Set(accountRows.map(row => `${row.channel}/${row.id}`))
      const coreRoutable = snapshot.catalog.filter(row => routableKeys.has(`${row.channel}/${row.id}`) && !accountKeys.has(`${row.channel}/${row.id}`))
      const coreMembership = { [ROUTE_MAIN]: [...new Set(coreRoutable.map(row => row.id))] }
      return [
        ...publicCoreModelRows({ ...snapshot, catalog: coreRoutable, membership: coreMembership }),
        ...accountRows.filter(row => routableKeys.has(`${row.channel}/${row.id}`)),
      ]
    }
    runtime = {
      ...core,
      get catalog() { return core.catalog },
      state: completeState,
      publicModelRows: publicRows,
      complete: (request, onChunk) => channels.handles(request.model) ? channels.complete(request, onChunk) : core.complete(request, onChunk),
      async refreshCatalog(options) {
        if (stopped) return
        const channelResult = await channels.refresh(options).catch(error => { if (!stopped) throw error })
        if (options?.report) return { catalog: core.catalog, sources: { ...channelResult?.sources } }
      },
    }
    runtime.syncAccountCatalog()
    management = createManagement({
      stores, runtime, channels, subscriptions, workbenchOptions,
      gatewayKeys,
      desktopPlatform, desktopArch,
      onSubscriptionsChanged: () => runtime?.syncAggregateCatalog?.(),
      info: () => ({
        product: PRODUCT, version: VERSION, dataDir,
        baseUrl: `http://${host === '::1' ? '[::1]' : host}:${listener?.port ?? requestedPort}`,
        automaticRefresh: refresh,
        networkMode: process.env.TOKEN_STATION_TEST_UPSTREAM ? 'fixture' : 'live',
        capabilities: { accountChannels: true, webUi: true, lan: true },
        lan: lanState(),
      }),
      onSettingsChanged: async () => {
        if (!refreshInFlight) scheduleRefresh()
        await reconcileRelay()
      },
    })
    listener = await startForwardServer({
      config: () => ({ host, port: requestedPort, enabled: settings.get().enabled !== false, key: settings.get().forwardKey }),
      complete: runtime.complete,
      modelRows: runtime.publicModelRows,
      gatewayKeys: () => gatewayKeys.plainKeys(),
      onKeyUsage: event => gatewayKeys.record(event),
      privacy: () => privacyOptions(stores.settings.get()),
      health: () => ({
        ok: true, service: PRODUCT, product: 'standalone', version: VERSION,
        capabilities: { accountChannels: true, webUi: true },
      }),
      handleRequest: management.handleRequest,
      log: message => logger.warn?.(`token-station standalone: ${message}`),
    })
    management.setPort(listener.port)
    settings.update({ standalonePort: listener.port })
    settings.flush()

    await reconcileRelay()

    function scheduleRefresh() {
      clearTimeout(timer)
      if (stopped || !refresh) return
      const minutes = Number(settings.get().probeIntervalMinutes)
      timer = setTimeout(() => { void refreshModels() }, (Number.isFinite(minutes) && minutes > 0 ? Math.max(1, minutes) : 15) * 60_000)
      timer.unref?.()
    }
    function refreshModels(force = false) {
      if (refreshInFlight) return refreshInFlight
      // Automatic availability probing is disabled by owner policy: periodic and
      // boot refreshes only reload the listing. The management "probe" action
      // still asks for an explicit probe through the runtime API.
      refreshInFlight = runtime.refreshCatalog({ probe: false, force })
        .catch(error => {
          if (!stopped) logger.warn?.(`token-station standalone: catalog refresh failed (${error?.message ?? error})`)
        })
        .finally(() => { refreshInFlight = undefined; scheduleRefresh() })
      return refreshInFlight
    }
    // 启动与周期刷新只更新清单，不自动探测；手动“探测可用性”仍走运行时 API。
    const ready = Promise.all([channels.ready, refresh ? refreshModels(false) : Promise.resolve()])
    return {
      product: PRODUCT, version: VERSION, dataDir,
      url: `http://${host === '::1' ? '[::1]' : host}:${listener.port}`,
      managementUrl: `http://${host === '::1' ? '[::1]' : host}:${listener.port}/${management.bootstrapFragment}`,
      port: listener.port,
      keyFile: path.join(dataDir, 'settings.json'),
      runtime, channels, ready,
      get lan() { return lanState() },
      close() {
        if (closing !== undefined) return closing
        stopped = true
        clearTimeout(timer)
        const managementClosing = management.dispose()
        runtime.dispose()
        closing = (async () => {
          try {
            await relayChanges
            await Promise.all([managementClosing, closeRelay(), listener.close(), channels.close()])
          } finally {
            try { gatewayKeys?.dispose() } finally { try { stores.dispose() } finally { await releaseLock() } }
          }
        })()
        return closing
      },
    }
  } catch (error) {
    stopped = true
    clearTimeout(timer)
    await management?.dispose()

    runtime?.dispose()
    await relayChanges
    await closeRelay()
    if (listener) await listener.close()
    await channels?.close()
    gatewayKeys?.dispose()
    try { stores?.dispose() } finally { await releaseLock() }
    throw error
  }
}
