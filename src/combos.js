/**
 * Combos: one model name that is really an ordered chain.
 *
 * The failure this exists for is not exotic. A quota wall, a region refusal, an
 * expired credential or a 5xx from one upstream all arrive as "your turn died",
 * even though three other lanes on this machine were idle and would have
 * answered. A combo turns that into a retry the user never sees: the chain is
 * walked in order, and the first candidate that produces output wins.
 *
 * A combo is a *virtual catalog entry*. It carries `channel: 'combo'` and a
 * `combo` list of real model ids, so the picker advertises it beside the real
 * models and the forward gateway dials it by name. `combo:` is the prefix, and
 * it is deliberately not a valid provider id — `parseProviderModelId` refuses
 * it, so an aggregate row can never be mistaken for a combo.
 *
 * Five strategies: `fallback` always starts at the head of the list;
 * `round-robin` starts at the next candidate each turn (sticky for
 *   `stickyLimit` consecutive turns), so a chain of equivalent models spreads
 *   its load. The rotation cursor lives in memory: a restart losing it costs
 *   nothing but a different starting point.
 *
 * Capacities are the *intersection*, not the union. A chain that advertises
 * vision because its head supports it hands a fallback an image it cannot read;
 * a chain that advertises a 1M window because its head has one overruns a
 * fallback at 128K. The honest numbers are the ones every candidate can honour.
 *
 * @module src/combos.js
 */

import { createHash } from 'node:crypto'

export const COMBO_CHANNEL = 'combo'
export const COMBO_PREFIX = 'combo:'
export const COMBO_STRATEGIES = ['fallback', 'round-robin', 'smart', 'usage', 'pace']
export const MODEL_GROUP = 'model'

/**
 * Preset routing groups made of the models this machine already serves.
 *
 * A template is not a fixed list of names: what is "strong" and what is
 * "cheap" is read from the catalog each time a template is built, so the
 * picks follow models as channels come and go. A saved combo that carries
 * `template` is rebuilt from the catalog on every merge, until the user
 * changes its members, strategy or sticky turns — then it becomes their own.
 *
 * The kinds mirror magpie's routing templates, mapped onto what this catalog
 * actually knows: names, capabilities, channels, context windows and the
 * first-token samples the stats store already records. There is no
 * intent classifier here, so `smart` is an ordered ladder rather than a
 * hard/easy split.
 */
export const COMBO_TEMPLATES = ['smart', 'thrifty', 'steady', 'plan', 'fast', 'even']

const nonChat = /embed|rerank|image|imagen|dall-e|tts|whisper|audio|realtime|transcribe|moderation|ocr|veo|sora|speech|research|guard|computer-use/
const strongWords = new Set(['pro', 'max', 'opus', 'sonnet', 'ultra', 'premier', 'large', 'reasoner', 'thinking'])
const weakWords = new Set(['mini', 'nano', 'flash', 'haiku', 'lite', 'small', 'air', 'turbo', 'fast', 'instant', 'tiny', 'highspeed'])
const sizeWord = /^(\d+(?:\.\d+)?)b$/

/** `zcode/GLM-5.3-Flash` -> `glm-5.3-flash`, and `deepseek-v4.1-flash-free` -> `deepseek-v4.1-flash`. */
export function modelGroupKey(id) {
  const value = typeof id === 'string' ? id.trim() : ''
  if (value === '') return ''
  const slash = value.indexOf('/')
  const name = slash >= 0 ? value.slice(slash + 1) : value
  const stripped = name.endsWith('-free') || name.endsWith(':free') ? name.slice(0, -5) : name
  return stripped.trim().toLowerCase()
}

/** The same name a group key was read from, with its original casing and no `-free` tail. */
export function modelGroupLabel(id) {
  const value = typeof id === 'string' ? id.trim() : ''
  if (value === '') return ''
  const slash = value.indexOf('/')
  const name = slash >= 0 ? value.slice(slash + 1) : value
  return (name.endsWith('-free') || name.endsWith(':free') ? name.slice(0, -5) : name).trim()
}

/** Rotation cursors, keyed by combo id. In-memory on purpose (see the header). */
const rotation = new Map()

export function isComboEntry(entry) {
  return entry?.channel === COMBO_CHANNEL && Array.isArray(entry.combo)
}

/** `My Fast Chain` -> `combo:my-fast-chain`. */
export function comboId(name) {
  const normalized = String(name ?? '').trim().toLowerCase()
  if (normalized === '') return ''
  const slug = normalized
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  // Non-Latin names still need a stable, URL-safe identity after a reload.
  const identity = slug && !/[^\x20-\x7e]/.test(normalized) ? slug
    : `${slug || 'u'}-${createHash('sha256').update(normalized).digest('hex').slice(0, 16)}`
  return `${COMBO_PREFIX}${identity}`
}

/**
 * Coerce the stored settings value into a list of well-formed combos.
 *
 * A stored combo is user input that survived a JSON file, so every field is
 * treated as untrusted: a non-array `models` becomes empty, a non-string id is
 * dropped, and an unknown strategy falls back to `fallback` rather than being
 * honoured as a typo. A combo with no members is kept: the console lets people
 * create a shell group first and fill its members in later, and such a combo
 * simply never surfaces in the catalog (see `buildComboCatalog`).
 */
export function normalizeCombos(raw) {
  const rows = Array.isArray(raw) ? raw : []
  const seen = new Set()
  const out = []
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    const id = typeof row.id === 'string' && row.id.startsWith(COMBO_PREFIX) ? row.id : comboId(row.name ?? row.id)
    if (id === '' || seen.has(id)) continue
    const groupKey = typeof row.groupKey === 'string' ? row.groupKey.trim() : ''
    const grouped = row.groupBy === MODEL_GROUP && groupKey !== '' && groupKey.length <= 300 && !/[\0\r\n]/.test(groupKey)
    const models = [...new Set((Array.isArray(row.models) ? row.models : [])
      .map(value => String(value ?? '').trim())
      .filter(value => value !== '' && value !== id && !value.startsWith(COMBO_PREFIX)))]
    const strategy = COMBO_STRATEGIES.includes(row.strategy) ? row.strategy : 'fallback'
    const stickyLimit = Number.isFinite(Number(row.stickyLimit)) && Number(row.stickyLimit) > 0 ? Math.trunc(Number(row.stickyLimit)) : 1
    const template = COMBO_TEMPLATES.includes(row.template) ? row.template : ''
    seen.add(id)
    out.push({
      id,
      name: String(row.name ?? '').trim() || id.slice(COMBO_PREFIX.length),
      models,
      strategy,
      stickyLimit,
      enabled: row.enabled !== false,
      ...(grouped ? { groupBy: MODEL_GROUP, groupKey } : {}),
      ...(template ? { template, templatePicks: cleanPicks(row.templatePicks, models, strategy, stickyLimit) } : {}),
    })
  }
  return out
}

/**
 * Build the virtual catalog rows for every enabled combo.
 *
 * Models that are not in the catalog *right now* are dropped from the chain
 * rather than kept as a hopeful entry: a chain whose second link does not exist
 * would report "tried 2 candidates" for a turn that only ever had one. The
 * combo itself disappears when fewer than one candidate survives, which is the
 * same rule the picker applies to a lane with no models.
 *
 * @param {Array<object>} combos - from `normalizeCombos`
 * @param {Array<object>} catalog - every real catalog entry
 */
export function buildComboCatalog(combos, catalog) {
  const byId = new Map()
  for (const entry of catalog) if (!isComboEntry(entry)) byId.set(entry.id, entry)

  const modelMembers = combo => {
    const key = modelGroupKey(combo.groupKey)
    if (key === '') return []
    const hint = new Map(combo.models.map((id, index) => [id, index]))
    const seen = new Set()
    const rows = []
    for (const entry of catalog) {
      if (isComboEntry(entry) || seen.has(entry.id) || modelGroupKey(entry.id) !== key) continue
      seen.add(entry.id)
      rows.push(entry)
    }
    return rows
      .sort((left, right) => (hint.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (hint.get(right.id) ?? Number.MAX_SAFE_INTEGER))
      .slice(0, 100)
  }
  const out = []
  for (const combo of combos) {
    if (combo.enabled === false) continue
    const members = combo.groupBy === MODEL_GROUP
      ? modelMembers(combo)
      : combo.models.map(id => byId.get(id)).filter(Boolean)
    if (members.length === 0) continue
    out.push({
      id: combo.id, name: combo.name, channel: COMBO_CHANNEL,
      combo: members.map(member => member.id), strategy: combo.strategy, stickyLimit: combo.stickyLimit,
      vision: members.every(member => member.vision === true),
      reasoning: members.some(member => member.reasoning === true),
      contextWindow: Math.min(...members.map(member => number(member.contextWindow) ?? 131072)),
      maxOutput: Math.min(...members.map(member => number(member.maxOutput) ?? 32768)),
      canDisableThinking: members.every(member => member.canDisableThinking !== false),
      regionSensitive: false, wire: 'chat',
      lanes: [...new Set(members.flatMap(member => member.lanes ?? [member.channel ?? 'free']))],
    })
  }
  return out
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined
}

/**
 * Resolve a combo row into the ordered candidate entries for one turn.
 *
 * `fallback` returns the list as stored. `round-robin` rotates the starting
 * point and then keeps it for `stickyLimit` turns, which is the behaviour the
 * upstream router settled on: a strict per-turn rotation defeats prompt caching
 * on every provider in the chain, and a strictly sticky cursor makes the other
 * candidates decoration.
 *
 * @param {object} entry - a combo catalog row
 * @param {Array<object>} catalog
 * @param {{peek?: boolean}} [options] - `peek` computes the order without consuming a turn
 */
export function comboChain(entry, catalog, options = {}) {
  const ids = Array.isArray(entry?.combo) ? entry.combo : []
  const byId = new Map()
  for (const row of catalog) byId.set(row.id, row)
  const dedup = new Set()
  const members = ids.map(id => byId.get(id)).filter(row => row && !isComboEntry(row))
    .filter(row => { if (dedup.has(row.id)) return false; dedup.add(row.id); return true })
  if (members.length <= 1) return members
  if (['smart', 'usage', 'pace'].includes(entry.strategy)) {
    const now = Number.isFinite(options.now) ? options.now : Date.now()
    const readings = row => {
      const quota = options.quota?.[row.id]
      const checked = Date.parse(quota?.checkedAt ?? '')
      if (!quota || !['ok', 'available'].includes(quota.status) || !Number.isFinite(checked) || now - checked > 15 * 60_000 || checked > now + 60_000) return []
      return (quota.windows ?? []).filter(window => {
        const reset = Date.parse(window.resetsAt ?? '')
        return typeof window.remainingPercent === 'number' && window.remainingPercent >= 0 && window.remainingPercent <= 100
          && (!Number.isFinite(reset) || reset > now)
      })
    }
    const score = (row, index) => {
      const windows = readings(row)
      const exhausted = windows.some(window => window.remainingPercent <= 0)
      const reset = Math.min(...windows.filter(window => window.remainingPercent > 0)
        .map(window => Date.parse(window.resetsAt ?? '')).filter(Number.isFinite))
      const weekly = windows.find(window => window.kind === 'weekly' || window.windowSeconds === 604800)
      const hours = weekly ? (Date.parse(weekly.resetsAt ?? '') - now) / 3600000 : NaN
      const pace = weekly && Number.isFinite(hours) && hours > 0 ? weekly.remainingPercent / Math.max(hours, 1 / 60) : null
      const use = options.usage?.[row.id]
      const usage = typeof use === 'number' && Number.isFinite(use) && use >= 0 ? use : null
      return { row, index, exhausted, known: windows.length > 0, reset, pace, usage }
    }
    return members.map(score).sort((left, right) => {
      if (left.exhausted !== right.exhausted) return left.exhausted ? 1 : -1
      if (entry.strategy === 'usage') {
        if ((left.usage !== null) !== (right.usage !== null)) return left.usage !== null ? -1 : 1
        if (left.usage !== null && right.usage !== null && left.usage !== right.usage) return left.usage - right.usage
      } else if (entry.strategy === 'pace') {
        if ((left.pace !== null) !== (right.pace !== null)) return left.pace !== null ? -1 : 1
        if (left.pace !== null && right.pace !== null && left.pace !== right.pace) return right.pace - left.pace
      } else {
        if (left.known !== right.known) return left.known ? -1 : 1
        if (left.reset !== right.reset) return left.reset - right.reset
      }
      return left.index - right.index
    }).filter(value => !value.exhausted).map(value => value.row)
  }
  if (entry.strategy !== 'round-robin') return members
  const limit = Number.isFinite(Number(entry.stickyLimit)) && Number(entry.stickyLimit) > 0 ? Math.trunc(Number(entry.stickyLimit)) : 1
  const cursor = rotation.get(entry.id) ?? { index: 0, used: 0 }
  const index = Math.min(Math.max(cursor.index, 0), members.length - 1)
  const ordered = [...members.slice(index), ...members.slice(0, index)]
  if (options.peek !== true) {
    const used = cursor.used + 1
    rotation.set(entry.id, used >= limit ? { index: (index + 1) % members.length, used: 0 } : { index, used })
  }
  return ordered
}

/** Drop rotation cursors for combos that no longer exist, so the map cannot grow forever. */
export function pruneRotation(combos) {
  const live = new Set(combos.map(combo => combo.id))
  for (const key of rotation.keys()) if (!live.has(key)) rotation.delete(key)
}

/** Test seam: the rotation map is process state. */
export function resetRotation() {
  rotation.clear()
}
/** Average first-token latency per model id, from the store's raw stats. */
export function speedIndex(stats) {
  const out = {}
  const models = stats?.models
  if (!models || typeof models !== 'object') return out
  for (const [id, row] of Object.entries(models)) {
    const samples = Number(row?.ttftSamples)
    const total = Number(row?.ttftMs)
    if (Number.isFinite(samples) && samples > 0 && Number.isFinite(total) && total > 0) out[id] = total / samples
  }
  return out
}

const compareIds = (left, right) => String(left.id ?? '') < String(right.id ?? '') ? -1 : String(left.id ?? '') > String(right.id ?? '') ? 1 : 0
const displayName = entry => typeof entry?.name === 'string' && entry.name !== '' ? entry.name : String(entry?.id ?? '')
/** Channels billed by the request rather than by an account or a plan. */
const payAsYouGo = new Set(['aggregate', 'extension', 'combo', 'free', 'unknown'])
/** A subscription account, or one of the app's own account channels (trae, codearts…). */
const isPlanRow = entry => typeof entry?.subscriptionId === 'string' || entry?.channel === 'subscription'
  || (typeof entry?.channel === 'string' && !payAsYouGo.has(entry.channel))

/** The account, provider or channel a row belongs to. */
export function entryChannel(entry) {
  const value = entry?.subscriptionId ?? entry?.providerId ?? entry?.channel
  return typeof value === 'string' && value !== '' ? value : 'unknown'
}

/** A model's own name without a router's provider prefix or a `-free` tail. */
function bareModelOf(entry) {
  const id = String(entry?.id ?? '').toLowerCase()
  return id.slice(id.lastIndexOf('/') + 1).replace(/(:free|-free)$/, '')
}

function isRealChat(entry) {
  if (!entry || typeof entry.id !== 'string' || entry.id === '' || isComboEntry(entry)) return false
  return !nonChat.test(entry.id.toLowerCase())
}

/**
 * Rank a model by what its own name says about its tier, then by what the
 * catalog knows: reasoning and a large window. This is a heuristic on
 * purpose — the catalog carries no prices or release dates.
 */
function tierOf(entry) {
  const tokens = `${entry.id ?? ''} ${entry.name ?? ''}`.toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean)
  let strong = false
  let weak = false
  for (const token of tokens) {
    if (strongWords.has(token)) strong = true
    if (weakWords.has(token)) weak = true
    const size = sizeWord.exec(token)
    if (size) {
      const billions = Number(size[1])
      if (billions >= 100) strong = true
      if (billions <= 15) weak = true
    }
  }
  const contextWindow = typeof entry.contextWindow === 'number' && entry.contextWindow > 0 ? entry.contextWindow : 0
  let score = (strong ? 3 : 0) - (weak ? 4 : 0)
  if (entry.reasoning === true) score += 1
  if (contextWindow >= 500_000) score += 2
  else if (contextWindow >= 200_000) score += 1
  return { score, weak, contextWindow }
}

function rankedModels(catalog) {
  return catalog.filter(isRealChat).map(entry => ({ entry, ...tierOf(entry) }))
    .sort((left, right) => right.score - left.score
      || right.contextWindow - left.contextWindow
      || compareIds(left.entry, right.entry))
}

function cheapOrder(rows, strong) {
  return rows
    .filter(row => row.entry.id !== strong.entry.id && (row.weak || row.score < strong.score))
    .sort((left, right) => left.score - right.score
      || left.contextWindow - right.contextWindow
      || compareIds(left.entry, right.entry))
}

function cleanPicks(raw, models, strategy, stickyLimit) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { models: [...models], strategy, stickyLimit }
  const picks = [...new Set((Array.isArray(raw.models) ? raw.models : [])
    .map(value => String(value ?? '').trim())
    .filter(value => value !== '' && !value.startsWith(COMBO_PREFIX)))].slice(0, 100)
  return {
    models: picks,
    strategy: COMBO_STRATEGIES.includes(raw.strategy) ? raw.strategy : strategy,
    stickyLimit: Number.isFinite(Number(raw.stickyLimit)) && Number(raw.stickyLimit) > 0 ? Math.trunc(Number(raw.stickyLimit)) : stickyLimit,
  }
}

/** The picks a built template makes, as saved on the combo following it. */
export function picksOfTemplate(template) {
  return { models: [...template.models], strategy: template.strategy, stickyLimit: template.stickyLimit }
}

/** Whether two picks choose the same members, in the same order, the same way. */
export function samePicks(left, right) {
  if (!left || !right) return false
  if (left.strategy !== right.strategy || left.stickyLimit !== right.stickyLimit) return false
  if (!Array.isArray(left.models) || !Array.isArray(right.models) || left.models.length !== right.models.length) return false
  return left.models.every((id, index) => id === right.models[index])
}

/**
 * Build one template from the models served now.
 *
 * `ready: false` with a `need` code says why it can't be made (the console
 * turns that into the user's language). `models` is empty then, so a group
 * is never saved half-made.
 */
export function buildTemplate(kind, catalog, options = {}) {
  const miss = (need, of = '') => ({ kind, models: [], strategy: 'fallback', stickyLimit: 1, ready: false, need, of })
  if (!COMBO_TEMPLATES.includes(kind)) return miss('kind')
  const rows = rankedModels(Array.isArray(catalog) ? catalog : [])
  if (rows.length === 0) return miss('provider')
  const best = rows[0]
  const made = (models, strategy = 'fallback', stickyLimit = 1) => ({
    kind, models: [...new Set(models)], strategy, stickyLimit, ready: true, need: '', of: '',
  })
  if (kind === 'smart') {
    const cheap = cheapOrder(rows, best)[0]
    if (!cheap) return miss('cheap', displayName(best.entry))
    return made([best.entry.id, cheap.entry.id])
  }
  if (kind === 'thrifty') {
    const cheap = cheapOrder(rows, best)
    if (cheap.length === 0) return miss('cheap', displayName(best.entry))
    const models = [cheap[0].entry.id]
    const other = cheap.find(row => entryChannel(row.entry) !== entryChannel(cheap[0].entry))
    if (other) models.push(other.entry.id)
    models.push(best.entry.id)
    return made(models)
  }
  if (kind === 'steady' || kind === 'plan') {
    if (kind === 'plan' && !rows.some(row => isPlanRow(row.entry))) return miss('subscription')
    const pool = kind === 'plan'
      ? [...rows.filter(row => isPlanRow(row.entry)), ...rows.filter(row => !isPlanRow(row.entry))]
      : rows
    const models = []
    const seen = new Set()
    for (const row of pool) {
      const channel = entryChannel(row.entry)
      if (seen.has(channel)) continue
      seen.add(channel)
      models.push(row.entry.id)
      if (models.length === 3) break
    }
    if (models.length < 2) return miss('channels')
    return made(models)
  }
  if (kind === 'fast') {
    const speed = options.speed && typeof options.speed === 'object' ? options.speed : {}
    const measured = rows.filter(row => Number.isFinite(speed[row.entry.id]) && speed[row.entry.id] > 0)
      .sort((left, right) => speed[left.entry.id] - speed[right.entry.id] || compareIds(left.entry, right.entry))
    if (measured.length === 0) return miss('speed')
    const models = []
    const seen = new Set()
    // Measured models first, fastest first; any remaining channel is a
    // fallback behind them, so the chain still has somewhere to go.
    for (const row of [...measured, ...rows]) {
      if (models.length === 3) break
      const channel = entryChannel(row.entry)
      if (seen.has(channel)) continue
      seen.add(channel)
      models.push(row.entry.id)
    }
    return made(models)
  }
  if (kind === 'even') {
    const key = bareModelOf(best.entry)
    const peers = rows.filter(row => bareModelOf(row.entry) === key)
    const models = []
    const seen = new Set()
    for (const row of peers) {
      const channel = entryChannel(row.entry)
      if (seen.has(channel)) continue
      seen.add(channel)
      models.push(row.entry.id)
      if (models.length === 4) break
    }
    if (models.length < 2) return miss('peer', displayName(best.entry))
    return made(models, 'round-robin', 1)
  }
  return miss('kind')
}

/**
 * Rebuild every template-following combo from the catalog served now.
 *
 * A template that can't be made at this moment leaves the combo's picks as
 * they are, so a signed-out subscription never empties a working group. The
 * returned combos are a view; only a save writes them back.
 */
export function resolveTemplateCombos(combos, catalog, options = {}) {
  const rows = []
  for (const combo of combos) {
    if (!combo.template) { rows.push(combo); continue }
    const built = buildTemplate(combo.template, catalog, options)
    if (!built.ready || built.models.length === 0) { rows.push(combo); continue }
    const picks = picksOfTemplate(built)
    if (samePicks(picks, combo.templatePicks)) { rows.push(combo); continue }
    rows.push({ ...combo, models: picks.models, strategy: picks.strategy, stickyLimit: picks.stickyLimit, templatePicks: picks })
  }
  return rows
}
