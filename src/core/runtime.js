import fs from 'node:fs'
import path from 'node:path'
import { FreeModelAdapter, ROUTE_MAIN, ROUTE_REGION } from '../adapter.js'
import { buildAggregateCatalog } from '../aggregate.js'
import { buildComboCatalog, normalizeCombos, pruneRotation, resolveTemplateCombos, speedIndex } from '../combos.js'
import { JsonStore, SETTINGS_INITIAL, STATS_INITIAL, STATS_VERSION, buildModelVisibility, migrateStats, pruneDays, recordTurn, recordUsage, isModelHidden } from '../store.js'
import { STATE } from '../probe.js'
import { CODE, UpstreamError } from '../http.js'
import { runModelTest, modelAvailability } from '../model-test.js'
import { declaredDefaultLevel, hasDeclaredEffortMenu } from '../effort.js'
import { createForwardCompletion, publicModelRows } from './completion.js'
import { isSubscriptionEntry, subscriptionCatalog } from '../subscription-adapter.js'

/** 路径由产品入口决定；核心不解析 DSH_HOME，也不发现宿主服务。 */
export function createRuntimeStores({ dataDir, logger = console }) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) {
    throw new TypeError('dataDir must be an absolute path')
  }
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const open = (file, initial) => new JsonStore(path.join(dataDir, file), structuredClone(initial), {
    log: message => logger.warn?.(message),
  })
  const settings = open('settings.json', SETTINGS_INITIAL)
  const stats = open('stats.json', STATS_INITIAL)
  const availability = open('availability.json', { version: 1, at: 0, egress: null, results: {} })
  // Kept for the desktop/workbench compositions that still open this file; the
  // runtime itself no longer reads it (the anonymous lane that filled it is gone).
  const catalogStore = open('catalog.json', { version: 1, at: 0, entries: [] })
  if (stats.get().version !== STATS_VERSION) stats.edit(migrateStats)
  return {
    settings, stats, availability, catalogStore,
    dispose() {
      settings.dispose(); stats.dispose(); availability.dispose(); catalogStore.dispose()
    },
  }
}

/**
 * 两个产品共同使用的模型运行时。宿主仅注入能力，不传入 Cordis ctx。
 * 创建不启动网络任务。目录只由账号渠道、聚合、订阅、扩展和组合构成——
 * 匿名免费车道已移除，核心不再拉取上游模型清单，也不再探测匿名模型。
 * Optional subscriptionRuntime supplies catalog() and complete(request, onChunk);
 * its helper owns accounting. Call syncAggregateCatalog() after account mutations.
 */
export function createModelRuntime({
  settings, stats, availability,
  logger = console,
  attributionUserAgent = 'token-station',
  resolveImage,
  onTopology = () => {},
  subscriptionRuntime,
  extensionRuntime = null,
  accountRuntime = null,
}) {
  /** The aggregate lane: one row per enabled provider/model the user configured.
   *  Derived from settings, not from a listing, so it is rebuilt on every merge. */
  let aggregateCatalog = []
  let subscriptionEntries = []
  /** The account-channel lane: rows the standalone channel worker currently serves. */
  let accountCatalog = []
  /** The virtual rows a combo contributes; rebuilt last, after every real lane. */
  let comboCatalog = []
  /** The extension lane: rows served by installed, enabled channel extensions. */
  let extensionCatalog = []
  let catalog = []
  let disposed = false
  const lifetime = new AbortController()

  const accountRows = () => {
    const rows = typeof accountRuntime?.catalog === 'function' ? accountRuntime.catalog() : accountRuntime?.publicModelRows?.()
    if (!Array.isArray(rows)) return []
    return rows.map(row => ({
      ...row,
      contextWindow: Number.isFinite(row.contextWindow) && row.contextWindow > 0 ? row.contextWindow : row.context_window,
      maxOutput: Number.isFinite(row.maxOutput) && row.maxOutput > 0 ? row.maxOutput : row.max_tokens,
    }))
  }

  /**
   * Rebuild the merged catalog from its parts, in precedence order.
   *
   * Rebuilt rather than appended to, because every one of these lists can shrink:
   * a provider the user switched off, a chain whose head was removed, a model
   * that went paid. Appending only ever grew the view, so a removed row
   * stayed dialable until the next full listing round happened to reset it.
   *
   * Combos come last on purpose — a chain's links have to already exist as real
   * rows, which is also what makes `buildComboCatalog` drop a link that is gone
   * instead of keeping a hopeful placeholder.
   */
  const rebuildCatalog = () => {
    const accountSet = new Set(accountCatalog)
    const seen = new Set()
    const merged = []
    for (const entry of [...aggregateCatalog, ...extensionCatalog, ...subscriptionEntries, ...accountCatalog]) {
      if (entry === null || entry === undefined) continue
      if (!accountSet.has(entry) && seen.has(entry.id)) continue
      if (!accountSet.has(entry)) seen.add(entry.id)
      merged.push(entry)
    }
    // A template-following chain is rebuilt from the models served now, so
    // its picks track the catalog without a settings write.
    const combos = resolveTemplateCombos(normalizeCombos(settings.get().combos), merged, {
      speed: speedIndex(stats.get()),
    })
    comboCatalog = buildComboCatalog(combos, merged)
    pruneRotation(combos)
    for (const entry of comboCatalog) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      merged.push(entry)
    }
    catalog = merged
  }
  const mergeCatalogs = () => {
    aggregateCatalog = buildAggregateCatalog(settings.get().aggregate ?? {})
    subscriptionEntries = subscriptionCatalog(subscriptionRuntime)
    extensionCatalog = extensionRuntime === null ? [] : extensionRuntime.catalog ?? []
    accountCatalog = accountRows()
    rebuildCatalog()
  }
  mergeCatalogs()
  const state = () => {
    const settingsSnapshot = settings.get()
    const visibility = buildModelVisibility(settingsSnapshot, new Map())
    return {
      catalog,
      membership: computeMembership(catalog, availability.get(), settingsSnapshot, visibility),
      settings: settingsSnapshot,
      visibility,
      attributionUserAgent,
      routing: {
        quota: subscriptionRuntime?.routingQuota?.() ?? {},
        usage: Object.fromEntries(catalog.map(row => [row.id, stats.get().models?.[row.id]?.calls ?? 0])),
      },
    }
  }
  const emitTopology = () => { if (!disposed) onTopology() }

  function recordPassiveResult(model, resultState, extra = {}) {
    availability.edit(value => ({
      ...value,
      results: {
        ...value.results,
        [model]: { ...(value.results?.[model] ?? {}), state: resultState, source: 'passive', at: Date.now(), ...extra },
      },
    }))
    availability.flush()
  }
  function onRegionBlocked(modelId) {
    if (!disposed) recordPassiveResult(modelId, STATE.regionBlocked)
  }

  const adapter = new FreeModelAdapter({
    state,
    resolveImage,
    subscriptionRuntime,
    accountRuntime,
    extensionRuntime,
    recordUsage: record => {
      if (disposed) return
      recordUsage(stats, record)
      stats.edit(value => pruneDays(value, 120))
    },
    recordTurn: record => { if (!disposed) recordTurn(stats, record) },
    warn: message => logger.warn?.(message) ?? logger.log?.(message),
    onRegionBlocked,
  })

  const latestTests = new Map()
  async function testModel(id, effort, { signal } = {}) {
    if (disposed) throw new UpstreamError('Model runtime stopped', CODE.aborted)
    if (settings.get().enabled === false) throw new UpstreamError('Inference is paused', CODE.client)
    const entry = catalog.find(candidate => candidate.id === id)
    if (!entry) throw new UpstreamError('Unknown model "' + id + '"', CODE.client, { status: 404 })
    const token = {}
    latestTests.set(id, token)
    // 目录没声明档位的模型，档位只在渠道那边知道：替它挑默认档（`balanced`）会被
    // 上游按「不支持的档位」把整轮拒掉 —— 实测 2026-12-03，`workbuddy/hy4-preview`
    // 只认 `high`，模型清单的「测试」因此永远显示实测失败。声明了菜单的模型用自己
    // 的默认档；没声明的**不下发**，让模型自身的默认生效。
    const selectedEffort = effort === undefined || effort === ''
      ? hasDeclaredEffortMenu(entry) ? declaredDefaultLevel(entry) : undefined
      : effort
    const linkedSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
    const persist = row => {
      if (disposed || linkedSignal.aborted || latestTests.get(id) !== token) return false
      availability.edit(value => ({ ...value, manualResults: { ...value.manualResults, [id]: row } }))
      availability.flush()
      emitTopology()
      return !availability.writeFailed
    }
    try {
      const measured = await runModelTest(testSignal => adapter.stream({
        provider: ROUTE_MAIN, model: entry.id,
        messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
        reasoningEffort: selectedEffort, sessionId: 'bench:' + entry.id + ':' + (selectedEffort ?? 'default'),
        signal: testSignal,
      }, entry, state()), { signal: linkedSignal })
      if (linkedSignal.aborted || disposed) throw new UpstreamError('Text test cancelled', CODE.aborted)
      const persisted = persist({ state: STATE.available, source: 'manual', at: Date.now(), ttftMs: measured.ttftMs, latencyMs: measured.totalMs })
      return { model: entry.id, effort: selectedEffort, ok: true, ...measured, persisted }
    } catch (error) {
      // Cancellation is a user action, not a fresh availability verdict. Other failures
      // remain unknown instead of silently banning a paid/region-gated route.
      if (error?.code !== CODE.aborted) persist({ state: STATE.unknown, source: 'manual', at: Date.now(), detail: String(error?.message ?? error).slice(0, 200) })
      throw error
    } finally {
      if (latestTests.get(id) === token) latestTests.delete(id)
    }
  }

  return {
    testModel, state, adapter,
    complete: createForwardCompletion({
      adapter, signal: lifetime.signal,
      state: () => {
        const snapshot = state()
        // Hiding advertisements must not invalidate requests using a saved id.
        const forwardSettings = {
          ...snapshot.settings, hiddenModelIds: [],
        }
        return { ...snapshot, membership: computeMembership(snapshot.catalog, availability.get(), forwardSettings,
          buildModelVisibility(forwardSettings, new Map())) }
      },
    }),
    publicModelRows: () => publicModelRows(state()),
    // A settings write that changes the aggregate lane or the chains (a key
    // saved, a subscription imported/toggled/removed, a combo edited) rebuilds
    // the merged view without an upstream listing round.
    syncAggregateCatalog() {
      if (disposed) return catalog
      mergeCatalogs()
      emitTopology()
      return catalog
    },
    // An extension install/enable/disable/uninstall lands here: the extension
    // runtime has already rebuilt its own rows, so this is a merge + announce.
    syncExtensionCatalog() {
      return this.syncAggregateCatalog()
    },
    syncAccountCatalog() {
      return this.syncAggregateCatalog()
    },
    get catalog() { return catalog },
    setAttributionUserAgent(value) { attributionUserAgent = value },
    dispose() {
      if (disposed) return
      disposed = true
      lifetime.abort()
    },
  }
}

export function computeMembership(catalog, availabilitySnapshot, settings, visibility) {
  const visibilityIndex = visibility ?? buildModelVisibility(settings, new Map())
  const expose = settings?.exposeRegionModels !== false
  const verdictOf = entry => modelAvailability(entry.id, availabilitySnapshot, Boolean(entry.channel)).availability
  const usable = catalog.filter(entry => verdictOf(entry) !== STATE.unavailable)
  const main = []
  const region = []
  for (const entry of usable) {
    if (isModelHidden(entry, settings, visibilityIndex)) continue
    const verdict = verdictOf(entry)
    if (verdict !== STATE.regionBlocked) main.push(entry.id)
    else if (expose) region.push(entry.id)
  }
  const membership = {}
  if (main.length > 0) membership[ROUTE_MAIN] = main
  if (region.length > 0) membership[ROUTE_REGION] = region
  return membership
}
