/**
 * Catalog helpers for the extension channel, plus the capability-tag derivation
 * and naming fallback shared by every catalog row.
 *
 * The rows themselves are built by the lanes that own them (aggregate by
 * src/aggregate.js, subscription by src/subscription-adapter.js, combos by
 * src/combos.js); only the extension channel needs a builder here, because its
 * rows are normalized from third-party manifests rather than from a provider
 * registry the gateway already speaks.
 *
 * @module src/catalog.js
 */

import { baseModelId } from './messages.js'

// ── the extension channel ─────────────────────────────────────────────────────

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

/** Title-case a bare upstream id into something a picker can show. */
export function displayModelName(modelId) {
  const base = baseModelId(modelId)
  const words = base
    .replace(/[-_.]+/g, ' ')
    .replace(/(\d)\s+/g, '$1 ')
    .trim()
    .split(' ')
    .map(word => (/^\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ')
  return words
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
 * Build the extension channel's catalog rows from one installed channel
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
 * @param {object} entry - a catalog row, whatever channel built it.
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

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined
}
