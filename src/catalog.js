/**
 * Model catalog for the free lane.
 *
 * Two sources, deliberately layered so no single one can break the plugin:
 *
 * 1. the upstream listing itself (`/inference/v1/models`) — the authoritative set
 *    of ids the gateway will currently name;
 * 2. a vetted local capability table (context window / vision / reasoning),
 *    because the upstream listing discloses an id and nothing else.
 *
 * @module src/catalog.js
 */

import { baseModelId, isResponsesModel } from './upstream.js'

/** Ids that are free-tier without carrying the `-free` suffix. */
/** Free-tier ids the listing does not mark with a `-free` suffix. `big-pickle`
 *  is the lane's own long-standing free id (9router keeps the same id in its
 *  `KNOWN_FREE_OPENCODE_MODELS` for exactly this reason); models.dev prices it
 *  at 0/0. `union-alpha` (the lane's Messages-wire id) and `space-bunny-free`
 *  retired from the live listing in the 2026-10-31 churn and are no longer
 *  advertised — they stay classified here so a listing that revives them is
 *  still served, and so the wire tests keep an honest Messages vehicle. */
const ALWAYS_FREE = new Set(['big-pickle', 'union-alpha', 'space-bunny-free'])

/**
 * Cross-namespace names the directory itself has identified as one model. The
 * keys are full model names after removing one terminal `-free`/`:free` marker;
 * values are the shared family key. Names without an entry stay namespaced, so
 * `vendor-a/shared` and `vendor-b/shared` are not merged by a coincidence of
 * their last path segment.
 */
const FAMILY_ALIASES = new Map([
  ...['beam', 'opencode/beam', 'reflection/beam'].map(name => [name, 'beam']),
  ...['nemotron-3.5-lightning', 'opencode/nemotron-3.5-lightning', 'nvidia/nemotron-3.5-lightning']
    .map(name => [name, 'nemotron-3.5-lightning']),
  ...['nemotron-3.5-super-vl', 'opencode/nemotron-3.5-super-vl', 'nvidia/nemotron-3.5-super-vl']
    .map(name => [name, 'nemotron-3.5-super-vl']),
  ...['big-pickle', 'opencode/big-pickle'].map(name => [name, 'big-pickle']),
  ...['gpt-oss-20b', 'openai/gpt-oss-20b'].map(name => [name, 'gpt-oss-20b']),
  ...['longcat-2.5', 'opencode/longcat-2.5'].map(name => [name, 'longcat-2.5']),
  ...['tidepool-alpha', 'opencode/tidepool-alpha'].map(name => [name, 'tidepool-alpha']),
  ...['iceman', 'opencode/iceman'].map(name => [name, 'iceman']),
  ...['flint-40b', 'opencode/flint-40b'].map(name => [name, 'flint-40b']),
])

function terminalFreeName(id) {
  const value = typeof id === 'string' ? id : ''
  if (value === '') return null
  const terminal = value.slice(value.lastIndexOf('/') + 1)
  if (terminal === '' || terminal === 'free') return null
  const stripped = terminal.endsWith('-free') || terminal.endsWith(':free') ? value.slice(0, -5) : value
  const strippedTerminal = stripped.slice(stripped.lastIndexOf('/') + 1)
  if (stripped === '' || strippedTerminal === '' || strippedTerminal === 'free') return null
  return stripped
}

function catalogFamilyKey(id) {
  const name = terminalFreeName(id)
  return name === null ? null : (FAMILY_ALIASES.get(name) ?? name)
}

/**
 * The full ids the current directory says may participate in family matching.
 *
 * Only the free and anonymous rows are candidates. A full id also
 * produced by an aggregate, subscription, combo, extension or other row is
 * ambiguous and therefore omitted: both rows fall back to exact matching. The
 * map's value is the family key, or null when a terminal `free` segment means
 * the id may only be matched exactly. This function reads candidate rows alone;
 * settings, provider prefixes and registries cannot add or remove eligibility.
 *
 * @param {Array<object>} candidates - rows before the runtime's id dedupe
 * @returns {ReadonlyMap<string, string|null>}
 */
export function catalogFamilyKeys(candidates) {
  const eligible = new Set()
  const foreign = new Set()
  for (const entry of Array.isArray(candidates) ? candidates : []) {
    const id = typeof entry?.id === 'string' ? entry.id : ''
    if (id === '') continue
    const lane = entry.channel
    if (lane === undefined || lane === null || lane === 'anonymous') eligible.add(id)
    else foreign.add(id)
  }
  const keys = new Map()
  for (const id of eligible) {
    if (!foreign.has(id)) keys.set(id, catalogFamilyKey(id))
  }
  return keys
}

/**
 * Local capability baseline. `contextWindow`/`maxOutput` are the provider's
 * published capacities; `vision` is what this lane actually accepted under a
 * direct image-input probe, not what a model card claims.
 *
 * ## The free lane declares real thinking levels (2026-10-17)
 *
 * The lane's own probe on 2026-09-24 concluded that `reasoning_effort` was
 * ignored here, so thinking strength was built as an output-token ladder
 * instead (see {@link module:src/effort.js}). A re-probe on 2026-10-17 found
 * that conclusion no longer holds: the gateway now **validates** the field
 * (an undeclared value answers `400 invalid_value` with the accepted set, e.g.
 * `none|minimal|low|medium|high|xhigh|max`) and the level measurably moves the
 * reasoning volume — on `deepseek-v4.1-flash-free`, medians over three samples
 * ran none 0, low 793, high 700, xhigh 1405, max 1906.
 *
 * So an entry that declares `efforts` carries the model's own level menu and
 * its level rides the wire as `reasoning_effort`, exactly like the absorbed
 * channels — `effortPatch` uses `$effort` as the selected level's placeholder,
 * and `effortOffPatch` replaces it for the off rung. The declared set is the
 * model's own contract (models.dev's `reasoning_options`); a level outside it
 * would be a value the upstream may reject, so it is not offered.
 *
 * An entry with no `efforts` keeps the free lane's token-budget ladder: its
 * reasoning cannot be levelled on the wire, and a rung that only cut the answer
 * would be a control the model never promised to honour.
 */
export const CAPABILITIES = [
  { match: /^mimo.*v2\.6/, vision: true, reasoning: true, contextWindow: 1048576, maxOutput: 131072, canDisableThinking: false },
  { match: /^mimo.*v2\.5/, vision: true, reasoning: true, contextWindow: 1048576, maxOutput: 131072, canDisableThinking: false },
  { match: /^mimo/, vision: true, reasoning: true, contextWindow: 262144, maxOutput: 131072 },
  { match: /^muse.?spark/, vision: true, reasoning: true, contextWindow: 1048576, maxOutput: 131072 },
  { match: /^nemotron/, vision: false, reasoning: true, contextWindow: 128000, maxOutput: 32768 },
  { match: /^ling/, vision: false, reasoning: true, contextWindow: 128000, maxOutput: 32768 },
  { match: /^space.?bunny/, vision: true, reasoning: true, contextWindow: 262144, maxOutput: 65536 },
  { match: /^union/, vision: true, reasoning: false, contextWindow: 262144, maxOutput: 131072 },
  { match: /^deepseek/, vision: false, reasoning: true, contextWindow: 128000, maxOutput: 64000 },
  { match: /^jev/, vision: false, reasoning: false, contextWindow: 32768, maxOutput: 4096 },
]

/**
 * Per-id overrides for the ids the lane actually serves today, where the family
 * pattern above would mis-state the model. Keyed by exact base id, consulted
 * before {@link CAPABILITIES}, so a pattern can stay the family-wide default.
 *
 * ## Where these numbers come from (the 9router / models.dev convention)
 *
 * The gateway's listing discloses an id and nothing else, and this lane's own
 * probes are expensive and rate-limited. 9router answers the same question by
 * reading models.dev's `opencode` entry for every id it serves — the same
 * source the official CLI uses (`packages/core/src/models-dev.ts`) — and so
 * does this plugin's channel-pack side (`vendor/channel-pack/src/
 * opencode-capability.ts`). This table adopts that convention for the free
 * lane's own catalog: `modalities.input` gives `vision`, `limit.context` /
 * `limit.output` give the window and output ceiling, and `reasoning_options`
 * gives the thinking menu.
 *
 * ### The level menu is the declared `effort.values`, and only that
 *
 * 9router's `thinkingLevels.js` derives its picker from `reasoning_options`
 * the same way, and its `normalizeEfforts` (channel-pack) is explicit that
 * only `type:'effort'` produces levels — `toggle` and `budget_tokens` produce
 * **none**, because the wire's one expression is `reasoning_effort` and a
 * fabricated rung is a value the upstream may reject (it **validates** the
 * field: an undeclared value answers `400 invalid_value` naming the accepted
 * set). So a `toggle`-only model declares no menu here and keeps the free
 * lane's token ladder; a `budget_tokens` model does the same.
 *
 * ### Where this table departs from models.dev, and why
 *
 * - `contextWindow`: models.dev publishes `200000` for the `-free` ids, but
 *   the same upstream accepted a ~1M-token prompt on `deepseek-v4.1-flash-free`
 *   (1025229 prompt tokens, 200) and on `glm-5.3-flash-free` (900694, 200), so
 *   the published figure is a floor, not the wire's limit. The served window
 *   is used, matching what `deepseek-v4.1-flash` (the paid id) publishes.
 * - `disabled` rung: offered only where the model's own `effort.values`
 *   includes `none`. GLM 5.3 Flash does not list `none`, and four samples at
 *   `none` still spent a median 552 reasoning tokens — an Off rung there would
 *   be a control the model does not honour.
 * - `space-bunny-free` declares `low…max` with no `none`; a `none` request is
 *   rejected outright, so its menu has no Off rung either.
 * - `vision` for `longcat-2.5-preview-free` follows the channel-pack's
 *   measured override (models.dev lists `image`, but an image request 500s).
 */
const FREE_ID_OVERRIDES = {
  // models.dev: effort low|high|max; limit 200000/32000 (floor — see above).
  'deepseek-v4.1-flash-free': {
    vision: true, contextWindow: 1048576, maxOutput: 384000,
    efforts: ['disabled', 'low', 'high', 'max'], effortDefault: 'high',
    effortPatch: { reasoning_effort: '$effort' },
    effortOffPatch: { reasoning_effort: 'none' },
  },
  // models.dev: effort low|high|max. No `none` in the set, and thinking does
  // not switch off in practice, so the menu starts at low.
  'glm-5.3-flash-free': {
    vision: true, contextWindow: 1048576, maxOutput: 131072,
    efforts: ['low', 'high', 'max'], effortDefault: 'high',
    effortPatch: { reasoning_effort: '$effort' },
  },
  // models.dev: effort none|minimal|low|medium|high|xhigh; 1M window.
  'nemotron-3.5-super-vl-free': {
    vision: true, contextWindow: 1048576, maxOutput: 131072,
    efforts: ['disabled', 'minimal', 'low', 'medium', 'high', 'xhigh'], effortDefault: 'high',
    effortPatch: { reasoning_effort: '$effort' },
    effortOffPatch: { reasoning_effort: 'none' },
  },
  // models.dev (2026-11-06 roster): the live free set as the Oct-31 churn left
  // it. Numbers are models.dev's published limits; region-gated ids (beam,
  // crouton, pulse) are marked in REGION_SENSITIVE, not here.
  'beam-free': {
    vision: false, contextWindow: 1048576, maxOutput: 131072,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'], effortDefault: 'high',
    effortPatch: { reasoning_effort: '$effort' },
  },
  'flint-40b-free': {
    vision: false, contextWindow: 262144, maxOutput: 65536,
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'], effortDefault: 'high',
    effortPatch: { reasoning_effort: '$effort' },
  },
  'pulse-alpha-free': {
    vision: true, contextWindow: 1048576, maxOutput: 131072,
    efforts: ['low', 'high', 'max'], effortDefault: 'high',
    effortPatch: { reasoning_effort: '$effort' },
  },
  // models.dev: 1M window, 270000 output, effort minimal..max (no `none` —
  // thinking does not switch off in practice, so the menu starts at minimal).
  'crouton-alpha-free': {
    vision: true, contextWindow: 1048576, maxOutput: 262144,
    efforts: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], effortDefault: 'high',
    effortPatch: { reasoning_effort: '$effort' },
  },
  // models.dev: 262144/262144, reasoning_options empty → no level menu, so the
  // free lane's token ladder applies.
  'nemotron-3.5-lightning-free': {
    vision: false, contextWindow: 262144, maxOutput: 262144,
  },
  // models.dev: 1M window, 131072 output, reasoning_options `toggle` only →
  // no level menu, so the free lane's token ladder applies.
  // The roster later renamed this id `longcat-2.5-free` (the `-preview` segment
  // is gone), so both spellings are kept: the old one still answers from cached
  // catalogs, and a rename upstream must not drop the row to the default.
  'longcat-2.5-preview-free': {
    vision: false, contextWindow: 1048576, maxOutput: 131072,
  },
  'longcat-2.5-free': {
    vision: false, contextWindow: 1048576, maxOutput: 262144,
  },
  // models.dev: 200000/32000, no reasoning_options. The lane accepted a
  // 265360-token prompt, so the window is the served one.
  'big-pickle': { vision: true, contextWindow: 262144, maxOutput: 131072 },
  // The four ids below were absent from this table while the lane already
  // served them, so they fell through to 131072/32768 — the 32768 output cap
  // is what made a ~37k-token conversation fail to compact. Numbers are the
  // listing's own (2026-11-21) and act as the offline floor.
  //
  // `mimo-v2.6-flash-free` is deliberately NOT listed: it already matches the
  // `^mimo.*v2.6` family row, which carries `canDisableThinking: false` — a
  // measured fact (its thinking cannot be switched off). An exact-id entry here
  // would shadow that row and silently re-enable an off-switch the model
  // ignores.
  'hy4-flash-free': {
    vision: true, contextWindow: 1048576, maxOutput: 65536,
  },
  'iceman-free': {
    vision: false, contextWindow: 262144, maxOutput: 131072,
  },
  'tidepool-alpha-free': {
    vision: false, contextWindow: 1048576, maxOutput: 131072,
  },
}

/** Human-facing display names, so a raw upstream id never reaches the picker. */
const DISPLAY_NAMES = {
  'mimo-v2.6-flash-free': 'MiMo V2.6 Flash',
  'beam-free': 'Beam Free',
  'flint-40b-free': 'Flint 40B Free',
  'pulse-alpha-free': 'Pulse Alpha Free',
  'crouton-alpha-free': 'Crouton Alpha Free',
  'nemotron-3.5-lightning-free': 'Nemotron 3.5 Lightning',
  'deepseek-v4.1-flash-free': 'DeepSeek V4.1 Flash',
  'glm-5.3-flash-free': 'GLM 5.3 Flash',
  'big-pickle': 'Big Pickle',
  'hy4-flash-free': 'Hy4 Flash',
  'iceman-free': 'Iceman',
  'longcat-2.5-free': 'LongCat 2.5',
  'tidepool-alpha-free': 'Tidepool Alpha',
}

/** Ids whose regional availability is known to be egress-dependent. The 2.2
 * docs name Beam Free, Crouton Alpha Free and Pulse Alpha Free as region-gated;
 * `muse-spark` kept its marker from the era it served. */
const REGION_SENSITIVE = [/^muse.?spark/, /^beam/, /crouton/, /pulse-alpha/]

/**
 * Is this id on the免密 lane? The gateway's listing mixes paid and free ids;
 * only these answer without a per-user key.
 */
export function isFreeLane(modelId) {
  const base = baseModelId(modelId)
  if (ALWAYS_FREE.has(base)) return true
  return /(?:^|[-_])free(?:$|[-_.])/.test(base)
}

/**
 * Capacities the upstream listing itself publishes for one row.
 *
 * The gateway's `/v1/models` answers with `context_length`, `max_output`,
 * `reasoning_efforts`, `reasoning` and modality hints — the serving platform's
 * own numbers, which is the only source that keeps up with a roster that
 * churns weekly. Returns `null` for a bare id (an older listing, or a row that
 * carries none of these fields) so the caller falls back to the local table.
 */
export function upstreamCapabilities(row) {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) return null
  const contextWindow = number(row.context_length) ?? number(row.context_window)
  const maxOutput = number(row.max_output)
  const efforts = Array.isArray(row.reasoning_efforts)
    ? row.reasoning_efforts.filter(level => typeof level === 'string' && level !== '').slice(0, 8)
    : []
  if (contextWindow === undefined && maxOutput === undefined && efforts.length === 0) return null
  const caps = {}
  if (contextWindow !== undefined) caps.contextWindow = contextWindow
  if (maxOutput !== undefined) caps.maxOutput = maxOutput
  if (typeof row.reasoning === 'boolean') caps.reasoning = row.reasoning
  if (efforts.length > 0) {
    caps.efforts = efforts
    // `none` is the wire's off-switch; the listing names it as an effort level.
    if (efforts.includes('none')) caps.effortOffPatch = { reasoning_effort: 'none' }
  }
  const inputs = row?.modalities?.input ?? row?.metadata?.input_modalities
  if (Array.isArray(inputs)) caps.vision = inputs.includes('image')
  return caps
}

/**
 * Look up the baseline capacities for one model id.
 *
 * Resolution order, highest first:
 *  1. the upstream listing's own numbers (`upstreamCapabilities`)
 *  2. an exact id override for a model the lane serves today
 *  3. the family-wide pattern
 *  4. the conservative default
 *
 * Where 1 and 2 disagree on a window the larger value wins: models.dev (which
 * the listing mirrors) publishes a floor, and the lane has been observed
 * accepting far more than it advertises — a ~1M-token prompt on
 * `deepseek-v4.1-flash-free` against an advertised 200000. Taking the smaller
 * figure would shrink a window the wire actually serves.
 */
export function capabilitiesFor(modelId, row) {
  const base = baseModelId(modelId)
  const fromWire = upstreamCapabilities(row)
  const local = localCapabilitiesFor(base)
  if (fromWire === null) return local
  const merged = { ...local, ...fromWire }
  if (fromWire.contextWindow !== undefined && local.contextWindow !== undefined) {
    merged.contextWindow = Math.max(fromWire.contextWindow, local.contextWindow)
  }
  if (fromWire.maxOutput !== undefined && local.maxOutput !== undefined) {
    merged.maxOutput = Math.max(fromWire.maxOutput, local.maxOutput)
  }
  // A local menu is curated against the model's real behaviour (a rung the
  // model refuses, an off-switch it ignores), so it outranks the listing's
  // coarser ladder when one is declared.
  if (Array.isArray(local.efforts) && local.efforts.length > 0) {
    merged.efforts = [...local.efforts]
    merged.effortDefault = local.effortDefault
    if (local.effortPatch !== undefined) merged.effortPatch = local.effortPatch
    else delete merged.effortPatch
    if (local.effortOffPatch !== undefined) merged.effortOffPatch = local.effortOffPatch
    else delete merged.effortOffPatch
  }
  return merged
}

/** The local table alone: an exact id override, else a family pattern, else the default. */
function localCapabilitiesFor(base) {
  const override = FREE_ID_OVERRIDES[base]
  if (override !== undefined) return { reasoning: true, ...override }
  for (const entry of CAPABILITIES) if (entry.match.test(base)) {
    // A `-vl` segment is the vendor's own vision-language marker (nemotron's
    // `nemotron-3.5-super-vl` shipped this way): a family row that predates the
    // variant must not advertise the variant as text-only (#458).
    if (!entry.vision && /(?:^|[-_])vl(?:$|[-_.])/i.test(base)) return { ...entry, vision: true }
    return entry
  }
  return { vision: false, reasoning: true, contextWindow: 131072, maxOutput: 32768 }
}

export function isRegionSensitive(modelId) {
  const base = baseModelId(modelId)
  return REGION_SENSITIVE.some(pattern => pattern.test(base))
}

/** Title-case a bare upstream id into something a picker can show. */
export function displayModelName(modelId) {
  const base = baseModelId(modelId)
  const known = DISPLAY_NAMES[base]
  if (known !== undefined) return known
  const words = base
    .replace(/[-_.]+/g, ' ')
    .replace(/(\d)\s+/g, '$1 ')
    .trim()
    .split(' ')
    .map(word => (/^\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ')
  return words
}

/**
 * Merge the upstream listing with the local capability table.
 *
 * @param {string[]} ids - raw upstream model ids
 * @returns {Array<object>} catalog entries in listing order
 */
export function buildCatalog(ids) {
  const seen = new Set()
  const entries = []
  for (const raw of ids) {
    // A listing row carries the upstream's own numbers; a bare id does not.
    const row = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
    const id = String((row === null ? raw : row.id) ?? '').trim()
    if (id === '' || !isFreeLane(id)) continue
    const base = baseModelId(id)
    if (seen.has(base)) continue
    seen.add(base)
    const caps = capabilitiesFor(base, row)
    entries.push({
      id: base,
      name: displayModelName(base),
      wire: isResponsesModel(base) ? 'responses' : 'chat',
      vision: caps.vision === true,
      reasoning: caps.reasoning !== false,
      contextWindow: number(caps.contextWindow) ?? 131072,
      maxOutput: number(caps.maxOutput) ?? 32768,
      canDisableThinking: Array.isArray(caps.efforts)
        ? caps.efforts.includes('disabled')
        : caps.canDisableThinking !== false,
      regionSensitive: isRegionSensitive(base),
      // A model that declares its own thinking menu carries it end to end, the
      // same shape the absorbed channels use: the level is the real control on
      // the wire. Without a menu the free lane's token-budget ladder applies.
      ...Array.isArray(caps.efforts) ? {
        efforts: [...caps.efforts],
        effortDefault: caps.effortDefault,
        ...caps.effortPatch === undefined ? {} : { effortPatch: caps.effortPatch },
        ...caps.effortOffPatch === undefined ? {} : { effortOffPatch: caps.effortOffPatch },
      } : {},
    })
  }
  // Capability tags ride along on every row: the summary spreads the entry
  // straight into the client, so this is the one place they need computing.
  for (const entry of entries) entry.tags = capabilityTagsOf(entry)
  return entries
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined
}

/**
 * Parse the gateway's `{"data":[{"id":…}]}` listing.
 *
 * Rows are kept whole by default rather than reduced to ids: `buildCatalog`
 * reads each row's own `context_length`/`max_output`/`reasoning_efforts`, which
 * is what keeps the picker's numbers in step with the roster without a release.
 * Pass `{ idsOnly: true }` for a lane whose builder wants bare ids.
 */
export function parseListing(payload, { idsOnly = false } = {}) {
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : Array.isArray(payload) ? payload : []
  const kept = rows.filter(row => typeof row === 'string' ? row !== '' : typeof row?.id === 'string' && row.id !== '')
  return idsOnly ? kept.map(row => (typeof row === 'string' ? row : row.id)) : kept
}

// ── the extension lane ─────────────────────────────────────────────────────────

/** Catalog tag for models an installed extension serves. */
export const EXTENSION_CHANNEL = 'extension'

/** Wire spellings an extension channel may speak. */
const EXTENSION_WIRES = new Set(['chat', 'responses', 'messages'])

/**
 * The catalog id one extension model answers to. Extension models are
 * namespaced (`ext:<plugin>/<model>`) so a third-party roster can never shadow
 * a built-in id by accident.
 */
export function extensionModelId(manifestId, modelId) {
  const clean = String(modelId ?? '').trim()
  return `ext:${String(manifestId ?? '').trim()}/${clean}`
}

/** Is this catalog row served by an installed extension? */
export function isExtensionEntry(entry) {
  return entry?.channel === EXTENSION_CHANNEL
}

/** Normalize one `listModels`/manifest model row into a catalog entry, or null. */
function extensionEntryOf(manifest, row) {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) return null
  const modelId = typeof row.id === 'string' ? row.id.trim() : ''
  if (modelId === '' || modelId.length > 128) return null
  const wire = EXTENSION_WIRES.has(row.wire) ? row.wire : 'chat'
  const contextWindow = number(row.contextWindow) ?? 131072
  const entry = {
    id: extensionModelId(manifest.id, modelId),
    name: typeof row.name === 'string' && row.name.trim() !== '' ? row.name.trim() : displayModelName(modelId),
    channel: EXTENSION_CHANNEL,
    extensionId: manifest.id,
    extensionName: typeof manifest.name === 'string' ? manifest.name : manifest.id,
    modelId,
    wire,
    vision: row.vision === true,
    reasoning: row.reasoning !== false,
    contextWindow,
    maxOutput: number(row.maxOutput) ?? Math.min(32768, contextWindow),
    canDisableThinking: true,
    regionSensitive: false,
    source: 'manifest',
  }
  if (Array.isArray(row.efforts) && row.efforts.length > 0) {
    const efforts = row.efforts.filter(level => typeof level === 'string' && level !== '').slice(0, 8)
    if (efforts.length > 0) {
      entry.efforts = efforts
      entry.effortDefault = efforts.includes(row.effortDefault) ? row.effortDefault : efforts[efforts.length - 1]
      // The declared level rides the wire as the model's own effort field — the
      // extension names its own spelling via `effortKey` when it is not the
      // common `reasoning_effort`/`reasoning.effort` shapes.
      const key = typeof row.effortKey === 'string' && row.effortKey.trim() !== '' ? row.effortKey.trim() : null
      entry.effortPatch = key !== null ? { [key]: '$effort' } : { reasoning_effort: '$effort' }
      entry.canDisableThinking = efforts.includes('disabled') || efforts.includes('none')
    }
  }
  return entry
}

/**
 * Build the extension lane's catalog rows from one installed channel
 * extension's model list. Rows that repeat an id are dropped.
 */
export function buildExtensionCatalog(manifest, rows) {
  if (!manifest || typeof manifest !== 'object' || typeof manifest.id !== 'string') return []
  const seen = new Set()
  const entries = []
  for (const row of Array.isArray(rows) ? rows : []) {
    const entry = extensionEntryOf(manifest, row)
    if (entry === null || seen.has(entry.id)) continue
    seen.add(entry.id)
    entries.push(entry)
  }
  return entries
}

/**
 * A model's capability tags, derived from fields the catalog already carries.
 *
 * The roster already shows vision/text, thinking, context and output as raw
 * numbers, which answers "what are its limits" but not "what is it good at"
 * (issue #869: 「好多模型都不认识，能不能加几个标签」). These tags answer the
 * second question, and every one of them is *derived* — no new catalog field,
 * no per-model hand-written list that would drift from the real specs.
 *
 * Ids are stable and locale-independent; the client translates them. A tag is
 * only emitted when the underlying fact is known, so an unprobed model gets
 * fewer tags rather than wrong ones.
 *
 * @param {object} entry - a catalog entry (free or channel row).
 * @returns {string[]} tag ids, most distinguishing first.
 */
export function capabilityTagsOf(entry) {
  if (entry === null || typeof entry !== 'object') return []
  const tags = []
  const context = Number(entry.contextWindow)
  const maxOutput = Number(entry.maxOutput)
  const efforts = Array.isArray(entry.efforts) ? entry.efforts : []
  // 200k is the boundary the market settled on for "long context"; anything at
  // or above it can hold a whole repository or book. Below that, only a
  // genuinely large window earns the tag (128k is now ordinary).
  if (Number.isFinite(context) && context >= 200_000) tags.push('long-context')
  if (entry.vision === true) tags.push('vision')
  // Reasoning is only worth advertising when the model lets the caller steer it
  // — a fixed-thinking model is not a feature you can choose to use.
  if (entry.reasoning === true && (efforts.length > 0 || entry.canDisableThinking === true)) tags.push('reasoning')
  // A wide menu is a different claim from a toggle: it means the caller can
  // trade latency for depth on the wire.
  if (efforts.length >= 4) tags.push('thinking-levels')
  if (entry.fast === true) tags.push('fast')
  // A large output ceiling is its own capability — long-form generation and
  // whole-file rewrites are gated by it, not by the input window.
  if (Number.isFinite(maxOutput) && maxOutput >= 65_536) tags.push('long-output')
    return tags
}
