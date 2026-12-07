/**
 * Privacy redaction for the inference gateway.
 *
 * The idea is borrowed from magpie's `internal/redact`: the secrets, personal
 * data and the user's own words a request carries are swapped for stable
 * placeholders before the request leaves this machine, so a vendor never sees
 * the real value, and the vendor's answer is put back as it comes — streams
 * included — so the caller still reads the real thing.
 *
 * A placeholder is the same for the same value every time (a keyed hash of it),
 * so a conversation's history reads the same turn after turn and a vendor's
 * prompt cache stays valid. The values behind them are held in memory only, by
 * placeholder; a restart loses nothing, because the next request brings them
 * again.
 *
 * Nothing here is protocol-specific: `maskJSON` walks whatever JSON body the
 * caller sent and masks every string that is content; `createResponseRestorer`
 * puts placeholders back in the streamed text deltas, holding a trailing
 * fragment that may be the start of one until the delta that finishes it
 * arrives.
 *
 * @module src/redact.js
 */

import crypto from 'node:crypto'

// ---------------------------------------------------------------------------
// Key and placeholder store
// ---------------------------------------------------------------------------

/** HMAC key that turns a value into its stable placeholder. */
let hmacKey = crypto.randomBytes(32)

/**
 * Set the process-wide placeholder key. Persisting it (see service.mjs) keeps a
 * value's placeholder identical across restarts; without one a random key is
 * used, which is still consistent for the life of the process.
 */
export function configureRedactKey(key) {
  if (key === undefined || key === null) return
  const bytes = Buffer.isBuffer(key) ? key : Buffer.from(key)
  if (bytes.length >= 16) hmacKey = bytes
}

/** How many distinct values are remembered before the oldest half is dropped. */
const MAX_VALUES = 5000

/** placeholder -> real value */
const values = new Map()
/** placeholder -> last-touched clock */
const touched = new Map()
let clock = 0

function remember(placeholder, value) {
  values.set(placeholder, value)
  touched.set(placeholder, ++clock)
  if (values.size > MAX_VALUES) {
    const order = [...touched.entries()].sort((a, b) => a[1] - b[1])
    for (const [placeholder] of order.slice(0, Math.floor(order.length / 2))) {
      values.delete(placeholder)
      touched.delete(placeholder)
    }
  }
}

/** Look a placeholder's value up, if this process still remembers it. */
export function valueOf(placeholder) {
  return values.get(placeholder)
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

function tokenOf(kind, value) {
  const digest = crypto.createHmac('sha256', hmacKey).update(kind).update('\u0000').update(value).digest()
  let out = ''
  let bits = 0
  let acc = 0
  for (const byte of digest) {
    acc = (acc << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32[(acc >>> (bits - 5)) & 31]
      bits -= 5
    }
    if (out.length >= 12) break
  }
  return out.slice(0, 12)
}

function placeholderOf(kind, value) {
  return `{{${kind}_${tokenOf(kind, value)}}}`
}

/** Matches a placeholder this module could have produced. */
const PLACEHOLDER_RE = /\{\{([A-Z][A-Z0-9_]*)_([a-z2-7]{8,16})\}\}/g

/** Put every remembered placeholder in `text` back to its value. */
export function restoreString(text) {
  if (typeof text !== 'string' || text.indexOf('{{') === -1) return text
  return text.replace(PLACEHOLDER_RE, match => {
    const value = values.get(match)
    return value === undefined ? match : value
  })
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

/**
 * @typedef {object} Rule
 * @property {string} kind            placeholder kind, e.g. EMAIL, OPENAI_KEY
 * @property {RegExp} re              global + indices regex; group 1 is the value when present
 * @property {'secrets'|'personal'} cat
 * @property {string} [kindId]        for a personal kind, the settings toggle that enables it
 * @property {string} [marker]        skip the scan when the text lacks this substring
 * @property {(text: string, start: number, end: number) => boolean} [ok]
 */

/** @type {Rule[]} */
const RULES = [
  // ---- secrets -----------------------------------------------------------
  {
    kind: 'PRIVATE_KEY', cat: 'secrets', marker: 'PRIVATE KEY',
    re: /-----BEGIN(?: [A-Z0-9]+)* PRIVATE KEY-----[\s\S]*?-----END(?: [A-Z0-9]+)* PRIVATE KEY-----/gd,
  },
  { kind: 'AWS_KEY', cat: 'secrets', marker: 'AKIA', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gd },
  { kind: 'GITHUB_TOKEN', cat: 'secrets', marker: '_', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/gd },
  { kind: 'GITHUB_PAT', cat: 'secrets', marker: 'github_pat_', re: /\bgithub_pat_[A-Za-z0-9_]{50,}\b/gd },
  { kind: 'OPENAI_KEY', cat: 'secrets', marker: 'sk-', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/gd },
  { kind: 'SLACK_TOKEN', cat: 'secrets', marker: 'xox', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gd },
  { kind: 'GOOGLE_KEY', cat: 'secrets', marker: 'AIza', re: /\bAIza[0-9A-Za-z_-]{35}\b/gd },
  { kind: 'JWT', cat: 'secrets', marker: 'eyJ', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gd },
  // password in a URI: scheme://user:PASSWORD@host
  { kind: 'CONN_PASSWORD', cat: 'secrets', marker: '@', re: /:\/\/[^:/@\s]+:([^@/\s]{3,})@/gd },
  // field assignments: password=..., "api_key": "...", token: '...'
  {
    kind: 'SECRET_ASSIGN', cat: 'secrets',
    re: /["']?(?:password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|access[_-]?key|private[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer)["']?\s*[:=]\s*["']?([^\s"',;}]{6,})/gid,
  },

  // ---- personal data -----------------------------------------------------
  { kind: 'EMAIL', cat: 'personal', kindId: 'email', marker: '@', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gd },
  { kind: 'PHONE_CN_86', cat: 'personal', kindId: 'phone', marker: '86', re: /(?<!\d)\+?86[\s-]?1[3-9]\d{9}(?!\d)/gd },
  { kind: 'PHONE_CN', cat: 'personal', kindId: 'phone', marker: '1', re: /(?<!\d)1[3-9]\d{9}(?!\d)/gd },
  {
    kind: 'ID_CARD_CN', cat: 'personal', kindId: 'idcard',
    re: /(?<!\d)\d{17}[\dXx](?!\d)/gd, ok: validIdCard,
  },
  {
    kind: 'BANK_CARD', cat: 'personal', kindId: 'bankcard',
    re: /(?<!\d)\d{16,19}(?!\d)/gd, ok: luhnValid,
  },
  {
    kind: 'IPV4', cat: 'personal', kindId: 'ipv4', marker: '.',
    re: /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/gd,
    ok: isPublicIpv4,
  },
]

function luhnValid(text, start, end) {
  const digits = text.slice(start, end).replace(/\D/g, '')
  if (digits.length < 16 || digits.length > 19) return false
  let sum = 0
  let double = false
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48
    if (double) { n *= 2; if (n > 9) n -= 9 }
    sum += n
    double = !double
  }
  return sum % 10 === 0
}

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
const ID_CHECK = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2']

function validIdCard(text, start, end) {
  const id = text.slice(start, end)
  if (!/^\d{17}[\dXx]$/.test(id)) return false
  let sum = 0
  for (let i = 0; i < 17; i += 1) sum += (id.charCodeAt(i) - 48) * ID_WEIGHTS[i]
  return ID_CHECK[sum % 11] === id[17].toUpperCase()
}

function isPublicIpv4(text, start, end) {
  const [a, b] = text.slice(start, end).split('.').map(Number)
  if (a === 0 || a === 10 || a === 127) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 169 && b === 254) return false
  if (a === 100 && b >= 64 && b <= 127) return false // CGNAT
  if (a >= 224) return false // multicast / reserved
  return true
}

const SKIP_KEYS = new Set([
  'model', 'stream', 'role', 'type', 'tool_call_id', 'call_id', 'object', 'finish_reason',
  'base_url', 'url', 'image_url', 'encoding_format', 'response_format', 'media_type',
  'mime_type', 'format', 'voice', 'b64_json', 'file_id', 'provider', 'route',
  'reasoning_effort', 'effort', 'tool_choice', 'index', 'status', 'created',
])

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

const DEFAULT_KINDS = { email: true, phone: true, idcard: true, bankcard: true, ipv4: true }

/**
 * Turn the stored `settings.privacy` into the shape the masker reads. Missing
 * fields fall back to the safe defaults (everything on once the feature is on).
 */
export function privacyOptions(settings) {
  const p = settings?.privacy ?? {}
  return {
    enabled: p.enabled === true,
    secrets: p.secrets !== false,
    personal: p.personal !== false,
    kinds: { ...DEFAULT_KINDS, ...(p.kinds && typeof p.kinds === 'object' ? p.kinds : {}) },
    words: Array.isArray(p.words) ? p.words.filter(w => typeof w === 'string' && w.trim() !== '') : [],
    wordsAnyCase: p.wordsAnyCase !== false,
    wordsWhole: p.wordsWhole === true,
  }
}

function ruleEnabled(rule, options) {
  if (rule.cat === 'secrets') return options.secrets === true
  if (!options.personal) return false
  return !rule.kindId || options.kinds?.[rule.kindId] !== false
}

const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Build the regex for the user's own words, or null when there are none. */
function wordsRule(options) {
  if (!Array.isArray(options.words) || options.words.length === 0) return null
  const words = [...new Set(options.words)].sort((a, b) => b.length - a.length).map(escapeRe)
  let source = `(?:${words.join('|')})`
  if (options.wordsWhole) source = `(?<![\\p{L}\\p{N}_])(?:${words.join('|')})(?![\\p{L}\\p{N}_])`
  const flags = options.wordsAnyCase ? 'gdiu' : 'gdu'
  try { return new RegExp(source, flags) } catch { return null }
}

// ---------------------------------------------------------------------------
// Masking
// ---------------------------------------------------------------------------

/** Collect non-overlapping spans (leftmost, longest first) from every rule. */
function findSpans(text, options) {
  const spans = []
  const consider = (rule, re) => {
    if (rule.marker && text.indexOf(rule.marker) === -1) return
    re.lastIndex = 0
    let m
    while ((m = re.exec(text)) !== null) {
      let start
      let end
      if (m.indices && m.indices[1]) {
        start = m.indices[1][0]
        end = m.indices[1][1]
      } else {
        start = m.index
        end = start + m[0].length
      }
      if (end > start && (!rule.ok || rule.ok(text, start, end))) {
        spans.push({ start, end, kind: rule.kind })
      }
      if (m[0].length === 0) re.lastIndex += 1
    }
  }
  for (const rule of RULES) {
    if (ruleEnabled(rule, options)) consider(rule, rule.re)
  }
  const words = wordsRule(options)
  if (words) consider({ kind: 'WORD' }, words)

  spans.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
  const chosen = []
  let cursor = 0
  for (const span of spans) {
    if (span.start >= cursor) {
      chosen.push(span)
      cursor = span.end
    }
  }
  return chosen
}

/**
 * Mask one string. Returns the masked text and how many values it replaced.
 * Each value is remembered so `restoreString` can put it back.
 *
 * @param {string} text
 * @param {ReturnType<typeof privacyOptions>} options
 * @returns {{ text: string, count: number }}
 */
export function maskText(text, options) {
  if (typeof text !== 'string' || text === '') return { text, count: 0 }
  const spans = findSpans(text, options)
  if (spans.length === 0) return { text, count: 0 }
  let out = ''
  let pos = 0
  for (const span of spans) {
    out += text.slice(pos, span.start)
    const value = text.slice(span.start, span.end)
    const placeholder = placeholderOf(span.kind, value)
    remember(placeholder, value)
    out += placeholder
    pos = span.end
  }
  out += text.slice(pos)
  return { text: out, count: spans.length }
}

/** Whether a string value should be left alone (image blobs, structured fields). */
function skipString(key, value) {
  if (SKIP_KEYS.has(key)) return true
  if (value.startsWith('data:')) return true
  // a long base64 / hex blob is media, not prose
  if (value.length > 512 && /^[A-Za-z0-9+/=\s]+$/.test(value)) return true
  return false
}

/**
 * Mask every content string in a JSON value, returning a fresh structure. Keys
 * that identify a protocol object (model, role, ids, …) are copied verbatim so
 * routing and message shapes survive.
 *
 * @param {*} value
 * @param {ReturnType<typeof privacyOptions>} options
 * @returns {{ value: *, count: number }}
 */
export function maskJSON(value, options) {
  let count = 0
  const walk = (node, key) => {
    if (typeof node === 'string') {
      if (skipString(key, node)) return node
      const result = maskText(node, options)
      count += result.count
      return result.text
    }
    if (Array.isArray(node)) return node.map(item => walk(item, key))
    if (node !== null && typeof node === 'object') {
      const out = {}
      for (const [k, v] of Object.entries(node)) out[k] = walk(v, k)
      return out
    }
    return node
  }
  return { value: walk(value, ''), count }
}

// ---------------------------------------------------------------------------
// Restoring streamed answers
// ---------------------------------------------------------------------------

/** Length of the longest prefix of `s` that cannot end a half-finished placeholder. */
function safePrefix(s) {
  // A '{{' with no '}}' after it may be the start of a placeholder.
  for (let open = s.indexOf('{{'); open !== -1; open = s.indexOf('{{', open + 2)) {
    if (s.indexOf('}}', open + 2) === -1) return open
  }
  // A trailing lone '{' may become the '{{' of one.
  if (s.endsWith('{')) return s.length - 1
  return s.length
}

/**
 * Puts placeholders back in a stream, holding a trailing fragment that may be
 * the beginning of one until the next chunk that finishes it.
 *
 * A `key` separates different texts — each block of text, each tool call's
 * arguments — so a fragment held for one is never stitched onto another.
 *
 * @returns {{ push: (key: string, text: string) => string, flush: (key: string) => string, flushAll: () => Array<{ key: string, text: string }> }}
 */
export function createResponseRestorer() {
  const carries = new Map()
  return {
    push(key, text) {
      if (typeof text !== 'string' || text === '') return ''
      const buffer = (carries.get(key) ?? '') + text
      const cut = safePrefix(buffer)
      if (cut <= 0) {
        carries.set(key, buffer)
        return ''
      }
      carries.set(key, buffer.slice(cut))
      return restoreString(buffer.slice(0, cut))
    },
    flush(key) {
      const buffer = carries.get(key) ?? ''
      carries.delete(key)
      return buffer === '' ? '' : restoreString(buffer)
    },
    flushAll() {
      const out = []
      for (const [key, buffer] of carries) {
        if (buffer !== '') out.push({ key, text: restoreString(buffer) })
      }
      carries.clear()
      return out
    },
  }
}

// ---------------------------------------------------------------------------
// Display scrubbing (interface / log masking)
// ---------------------------------------------------------------------------

/**
 * Replace secret-shaped runs in a string with `[redacted]`, without remembering
 * them. This is the interface/log half of redaction: an error message, a
 * provider refusal, a preview — anything shown to a person or written to a log
 * — never carries a key even when it echoed one back.
 *
 * @param {string} text
 * @returns {string}
 */
export function scrubSecrets(text) {
  if (typeof text !== 'string' || text === '') return text
  const spans = findSpans(text, { secrets: true, personal: false, kinds: {}, words: [] })
  if (spans.length === 0) return text
  let out = ''
  let pos = 0
  for (const span of spans) {
    out += text.slice(pos, span.start) + '[redacted]'
    pos = span.end
  }
  return out + text.slice(pos)
}