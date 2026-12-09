import fs from 'node:fs'
import path from 'node:path'
import { readFileSync } from 'node:fs'
/* Codex 的 base_instructions 是常量模块，不再运行时读 md：读文件的版本把「这个资产必须
   跟着发出去」变成了一条没人保证的约定 —— 班底绿包按规则收文件、把 .md 当文档排掉了，
   装在用户机器上就是接入 Codex 时 ENOENT（2026-12-04）。现在缺了它在 import 阶段就
   ERR_MODULE_NOT_FOUND，服务启动即暴露。 */
import CODEX_BASE_INSTRUCTIONS from './codex-base-prompt.mjs'

const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode })
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const SUPPORTED = new Set(['codex', 'claude', 'deepseek-harness'])
/* 接入时「不指定模型」的哨兵值：由后端挑默认目标，前端因此可以在用户
   一个模型都没选的情况下直接接入（模型之后随时能换）。 */
const AUTO_MODEL = 'auto'
const CODEX_HEADER = 'model_providers.token-station'
/* Codex 接管的全部顶层键：旧版本快照可能缺新键，重连时回填 null 保证断开还原。 */
const CODEX_TOP_KEYS = ['model_provider', 'model', 'model_catalog_json']
const CODEX_SECTION_KEYS = ['name', 'base_url', 'wire_api', 'requires_openai_auth', 'experimental_bearer_token']
const CODEX_CLEARED = ['env_key']
const CLAUDE_KEYS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL']
/* 客户端把后台小任务路由到这四个别名键上；接入本网关时统一指向所选模型，
   否则 Magpie 等工具残留的别名会把未知模型名打到本网关（404）。 */
const CLAUDE_ALIAS_KEYS = ['ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL']
/* Magpie 风格的目录投喂：接入时把模型清单/路由组写进 modelPicker.options，
   供客户端内置模型切换器使用；整个键快照还原。 */
const CLAUDE_PICKER_KEY = 'modelPicker'
const CODEX_CATALOG_NAME = 'tks-models.json'
const CLAUDE_CLEARED = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'CLAUDE_CODE_USE_MANTLE']
const DSH_ROW_ID = 'llm-deepseek'
const DSH_CREDENTIAL = 'DEEPSEEK_API_KEY'
const escapeRe = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const crOf = text => text.includes('\r\n') ? '\r' : ''
const bare = line => line.endsWith('\r') ? line.slice(0, -1) : line
const render = value => typeof value === 'boolean' ? String(value) : JSON.stringify(String(value))

function headerName(line) {
  const match = /^\s*\[([^\]]*)\]\s*(?:#.*)?$/.exec(bare(line))
  if (match === null) return null
  return match[1].split('.').map(part => part.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1')).join('.')
}

function readKey(line, key) {
  const match = new RegExp(`^(\\s*)${escapeRe(key)}\\s*=\\s*([^#\\r]*?)\\s*(#.*)?$`).exec(bare(line))
  return match === null ? null : { indent: match[1], raw: match[2].trim(), comment: match[3] ?? '' }
}

function sectionRange(lines, name) {
  const start = lines.findIndex(line => headerName(line) === name)
  if (start < 0) return null
  let end = lines.length
  for (let index = start + 1; index < lines.length; index++) {
    if (headerName(lines[index]) !== null) { end = index; break }
  }
  return { start, end }
}

function topRange(lines) {
  const first = lines.findIndex(line => headerName(line) !== null)
  return first < 0 ? lines.length : first
}

function tomlEdit(text, top, section) {
  const cr = crOf(text)
  const lines = text === '' ? [] : text.split('\n')
  const previous = { top: {}, sectionExisted: false, section: {} }
  let first = topRange(lines)
  const missingTop = []
  for (const [key, value] of Object.entries(top)) {
    const index = lines.slice(0, first).findIndex(line => readKey(line, key) !== null)
    if (index < 0) { previous.top[key] = null; missingTop.push(key); continue }
    const found = readKey(lines[index], key)
    previous.top[key] = found.raw
    lines[index] = `${found.indent}${key} = ${render(value)}${found.comment ? ` ${found.comment}` : ''}${cr}`
  }
  if (missingTop.length > 0) {
    const block = missingTop.map(key => `${key} = ${render(top[key])}${cr}`)
    if (first > 0 && bare(lines[first - 1]).trim() !== '') block.unshift(cr)
    lines.splice(first, 0, ...block)
    first += block.length
  }
  const range = sectionRange(lines, CODEX_HEADER)
  if (range === null) {
    const block = []
    if (lines.length > 0 && bare(lines[lines.length - 1]).trim() !== '') block.push(cr)
    block.push(`[${CODEX_HEADER}]${cr}`)
    for (const key of CODEX_SECTION_KEYS) {
      previous.section[key] = null
      block.push(`${key} = ${render(section[key])}${cr}`)
    }
    for (const key of CODEX_CLEARED) previous.section[key] = null
    lines.push(...block)
    return { text: lines.join('\n'), previous }
  }
  previous.sectionExisted = true
  const missing = []
  for (const key of CODEX_SECTION_KEYS) {
    const index = lines.slice(range.start + 1, range.end).findIndex(line => readKey(line, key) !== null)
    if (index < 0) { previous.section[key] = null; missing.push(key); continue }
    const at = range.start + 1 + index
    const found = readKey(lines[at], key)
    previous.section[key] = found.raw
    lines[at] = `${found.indent}${key} = ${render(section[key])}${found.comment ? ` ${found.comment}` : ''}${cr}`
  }
  for (const key of CODEX_CLEARED) {
    const index = lines.slice(range.start + 1, range.end).findIndex(line => readKey(line, key) !== null)
    if (index < 0) { previous.section[key] = null; continue }
    const at = range.start + 1 + index
    previous.section[key] = readKey(lines[at], key).raw
    lines.splice(at, 1)
    range.end -= 1
  }
  if (missing.length > 0) {
    let at = range.start + 1
    for (let index = range.start + 1; index < range.end; index++) {
      if (bare(lines[index]).trim() !== '') at = index + 1
    }
    lines.splice(at, 0, ...missing.map(key => `${key} = ${render(section[key])}${cr}`))
  }
  return { text: lines.join('\n'), previous }
}

function tomlRestore(text, previous) {
  const cr = crOf(text)
  const lines = text === '' ? [] : text.split('\n')
  const top = object(previous?.top) ? previous.top : {}
  let first = topRange(lines)
  for (const [key, raw] of Object.entries(top)) {
    const index = lines.slice(0, first).findIndex(line => readKey(line, key) !== null)
    if (raw === null || raw === undefined) {
      if (index >= 0) lines.splice(index, 1)
      continue
    }
    if (index < 0) {
      lines.splice(first, 0, `${key} = ${raw}${cr}`)
      first += 1
      continue
    }
    const found = readKey(lines[index], key)
    lines[index] = `${found.indent}${key} = ${raw}${found.comment ? ` ${found.comment}` : ''}${cr}`
  }
  const range = sectionRange(lines, CODEX_HEADER)
  if (range !== null) {
    const recorded = object(previous?.section) ? previous.section : {}
    if (previous?.sectionExisted === false) {
      let end = range.end
      while (end > range.start && bare(lines[end - 1]).trim() === '') end -= 1
      lines.splice(range.start, end - range.start)
    } else {
      for (const [key, raw] of Object.entries(recorded)) {
        const index = lines.slice(range.start + 1, range.end).findIndex(line => readKey(line, key) !== null)
        const at = index < 0 ? -1 : range.start + 1 + index
        if (raw === null || raw === undefined) {
          if (at >= 0) { lines.splice(at, 1); range.end -= 1 }
          continue
        }
        if (at < 0) {
          let insert = range.start + 1
          for (let index = range.start + 1; index < range.end; index++) {
            if (bare(lines[index]).trim() !== '') insert = index + 1
          }
          lines.splice(insert, 0, `${key} = ${raw}${cr}`)
          range.end += 1
          continue
        }
        const found = readKey(lines[at], key)
        lines[at] = `${found.indent}${key} = ${raw}${found.comment ? ` ${found.comment}` : ''}${cr}`
      }
    }
  }
  return lines.join('\n')
}

function codexFilePath(home, env) {
  const dir = typeof env.CODEX_HOME === 'string' && env.CODEX_HOME.trim() !== '' ? env.CODEX_HOME : path.join(home, '.codex')
  return path.join(dir, 'config.toml')
}

/* Codex 原生支持顶层 model_catalog_json（目录文件路径），
   /model 选择器按其中的 slug + display_name 展示全部候选。 */
function codexCatalogFile(home, env) {
  return path.join(path.dirname(codexFilePath(home, env)), CODEX_CATALOG_NAME)
}

function claudeFilePath(home, env) {
  const dir = typeof env.CLAUDE_CONFIG_DIR === 'string' && env.CLAUDE_CONFIG_DIR.trim() !== '' ? env.CLAUDE_CONFIG_DIR : path.join(home, '.claude')
  return path.join(dir, 'settings.json')
}

/* 目录投喂的候选列表：路由组在前（· routing group 后缀），模型行在后。
   行数据防御式校验——目录行来自运行时快照，字段可能缺失。 */
function claudePickerOptions(rows, combos) {
  const options = []
  const seen = new Set()
  for (const route of Array.isArray(combos) ? combos : []) {
    if (!object(route) || typeof route.id !== 'string' || route.id === '' || route.enabled === false) continue
    if (seen.has(route.id)) continue
    seen.add(route.id)
    options.push({ description: 'via 词元驿站', label: `${route.name || route.id} · routing group`, model: route.id })
  }
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!object(row) || typeof row.id !== 'string' || row.id === '' || row.routable === false) continue
    if (seen.has(row.id)) continue
    seen.add(row.id)
    options.push({
      description: 'via 词元驿站',
      label: row.name && row.channel ? `${row.name} · ${row.channel}` : row.name || row.id,
      model: row.id,
    })
  }
  return options
}

/* Codex 目录条目：路由组在前（· routing group 后缀），模型行在后。
   2026-11-30：新版 Codex（rust-v0.171.0，protocol/src/openai_models.rs 的 ModelInfo）
   把下列字段定为**必填**，缺一个 CLI 起来就崩（班底侧实报：
   "missing field supported_reasoning_levels" → 逐个收敛到全量 schema）：
     · supported_reasoning_levels：ReasoningEffortPreset 结构数组 { effort, description }，
       合法枚举 none/minimal/low/medium/high/xhigh（binary 里实测）；
     · shell_type（实测接受 "default"）、visibility（list/hide/none）、
       supported_in_api、priority、support_verbosity（布尔）、
       truncation_policy（{ mode: bytes|tokens, limit }）、experimental_supported_tools；
     · base_instructions：语义校验（deserialize_model_infos_with_legacy_base）要求
       每个模型必须带它或 model_messages.instructions_template —— 纯文本系统提示词，
       无占位符。取 codex 官方 models-manager/prompt.md（通用模型提示词，186 行），
       随本目录版本同步。 */
const CODEX_REASONING_LEVELS = [
  { effort: 'low', description: '低推理力度' },
  { effort: 'medium', description: '中推理力度' },
  { effort: 'high', description: '高推理力度' },
]
const CODEX_DEFAULT_REASONING_LEVEL = 'medium'
const CODEX_CATALOG_MODEL_BASE = {
  shell_type: 'default',
  visibility: 'list',
  supported_in_api: true,
  priority: 0,
  support_verbosity: false,
  truncation_policy: { mode: 'tokens', limit: 272000 },
  experimental_supported_tools: [],
}

function codexCatalogEntries(rows, combos) {
  const entries = []
  const seen = new Set()
  const reasoning = () => ({
    default_reasoning_level: CODEX_DEFAULT_REASONING_LEVEL,
    supported_reasoning_levels: CODEX_REASONING_LEVELS.map(level => ({ ...level })),
  })
  const base = () => ({
    ...CODEX_CATALOG_MODEL_BASE,
    ...reasoning(),
    base_instructions: CODEX_BASE_INSTRUCTIONS,
  })
  for (const route of Array.isArray(combos) ? combos : []) {
    if (!object(route) || typeof route.id !== 'string' || route.id === '' || route.enabled === false) continue
    if (seen.has(route.id)) continue
    seen.add(route.id)
    entries.push({ slug: route.id, display_name: `${route.name || route.id} · routing group`, ...base() })
  }
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!object(row) || typeof row.id !== 'string' || row.id === '' || row.routable === false) continue
    if (seen.has(row.id)) continue
    seen.add(row.id)
    entries.push({
      slug: row.id,
      display_name: row.name && row.channel ? `${row.name} · ${row.channel}` : row.name || row.id,
      ...base(),
    })
  }
  return entries
}

function claudeEdit(text, values, options) {
  const fileExisted = text.trim() !== ''
  const value = fileExisted ? JSON.parse(text) : {}
  if (!object(value)) throw fail('Claude Code 的 settings.json 必须是 JSON 对象')
  const env = object(value.env) ? value.env : {}
  const previous = {
    env: {}, fileExisted, envExisted: object(value.env),
    pickerExisted: Object.hasOwn(value, CLAUDE_PICKER_KEY), picker: value[CLAUDE_PICKER_KEY] ?? null,
  }
  for (const key of [...CLAUDE_KEYS, ...CLAUDE_ALIAS_KEYS, ...CLAUDE_CLEARED]) {
    previous.env[key] = Object.prototype.hasOwnProperty.call(env, key) ? env[key] : null
  }
  for (const key of CLAUDE_CLEARED) delete env[key]
  Object.assign(env, values)
  value.env = env
  if (options === null) delete value[CLAUDE_PICKER_KEY]
  else value[CLAUDE_PICKER_KEY] = { options }
  return { text: `${JSON.stringify(value, null, 2)}\n`, previous }
}

function claudeRestore(text, previous) {
  if (text.trim() === '') return text
  const value = JSON.parse(text)
  if (!object(value)) throw fail('Claude Code 的 settings.json 必须是 JSON 对象')
  const recorded = object(previous?.env) ? previous.env : {}
  if (!object(value.env)) value.env = {}
  for (const [key, original] of Object.entries(recorded)) {
    if (original === null || original === undefined) delete value.env[key]
    else value.env[key] = original
  }
  /* modelPicker 整键还原：接入前不存在就删掉，存在则原样放回（含非对象值）。 */
  if (previous?.pickerExisted === true) value[CLAUDE_PICKER_KEY] = previous.picker ?? null
  else if (Object.hasOwn(value, CLAUDE_PICKER_KEY)) delete value[CLAUDE_PICKER_KEY]
  if (previous?.envExisted === false && Object.keys(value.env).length === 0) delete value.env
  if (previous?.fileExisted === false && Object.keys(value).length === 0) return ''
  return `${JSON.stringify(value, null, 2)}\n`
}

/* ── DeepSeek Harness：cordis 补丁 + 凭据文档的文本级编辑 ───────────────────
   补丁文件是带注释和 !!js 表达式的 YAML 数组，不能用 YAML 解析重写；
   凭据文档同样按行编辑以保留其余记录。两处都只精确增删本网关自己的行。 */
const yamlQuote = value => JSON.stringify(String(value))

function yamlUnquote(raw) {
  if (raw === undefined || raw === null) return null
  const text = raw.trim()
  const match = /^"((?:[^"\\]|\\.)*)"$/.exec(text) ?? /^'((?:[^'\\]|\\.)*)'$/.exec(text)
  return match === null ? (text === '' ? null : text) : match[1].replace(/\\(.)/g, '$1')
}

function dshHome(home, env) {
  const custom = typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME : ''
  return custom !== '' ? custom : path.join(home, '.dsh')
}

function dshPatchFile(home, env) {
  return path.join(dshHome(home, env), 'profiles', 'desktop', 'cordis.patch.yml')
}

function dshCredentialsFile(home, env) {
  return path.join(dshHome(home, env), '.credentials.yaml')
}

function dshPatchRange(lines) {
  const start = lines.findIndex(line => /^-\s+id:\s*llm-deepseek\s*(?:#.*)?$/.test(bare(line)))
  if (start < 0) return null
  let end = lines.length
  for (let index = start + 1; index < lines.length; index++) {
    if (/^-\s/.test(bare(lines[index]))) { end = index; break }
  }
  return { start, end }
}

function dshPatchEntry(baseURL, model, name, cr) {
  return [
    `- id: ${DSH_ROW_ID}`,
    '  config:',
    `    baseURL: ${yamlQuote(baseURL)}`,
    '    models:',
    `      - id: ${yamlQuote(model)}`,
    `        name: ${yamlQuote(name)}`,
  ].map(line => `${line}${cr}`)
}

function dshSectionEnd(lines, start) {
  let end = lines.length
  for (let index = start + 1; index < lines.length; index++) {
    const raw = bare(lines[index])
    if (raw.trim() === '' || raw.startsWith('#') || /^\s/.test(raw)) continue
    end = index
    break
  }
  return end
}

function dshPatchEdit(text, baseURL, model, name) {
  const cr = crOf(text)
  const lines = text === '' ? [] : text.split('\n')
  const entry = dshPatchEntry(baseURL, model, name, cr)
  const range = dshPatchRange(lines)
  if (range === null) {
    if (lines.length > 0 && bare(lines[lines.length - 1]).trim() !== '') entry.unshift(cr)
    lines.push(...entry)
    return { text: lines.join('\n'), previous: { existed: false, entry: null } }
  }
  const previous = lines.slice(range.start, range.end).map(line => bare(line))
  const next = [...lines.slice(0, range.start), ...entry, ...lines.slice(range.end)]
  return { text: next.join('\n'), previous: { existed: true, entry: previous } }
}

function dshPatchRestore(text, previous) {
  if (!object(previous) || typeof previous.existed !== 'boolean') return text
  const cr = crOf(text)
  const lines = text === '' ? [] : text.split('\n')
  const entry = Array.isArray(previous.entry) && previous.entry.length > 0
    ? previous.entry.map(line => `${line}${cr}`)
    : []
  const range = dshPatchRange(lines)
  if (range === null) {
    if (previous.existed === true && entry.length > 0) {
      if (lines.length > 0 && bare(lines[lines.length - 1]).trim() !== '') entry.unshift(cr)
      lines.push(...entry)
    }
    return lines.join('\n')
  }
  return [...lines.slice(0, range.start), ...entry, ...lines.slice(range.end)].join('\n')
}

function dshCredentialsEdit(text, value) {
  const cr = crOf(text)
  const lines = text === '' ? [] : text.split('\n')
  const previous = { style: 'absent', value: null, fileExisted: text.trim() !== '' }
  const inlineIndex = lines.findIndex(line => /^refs\s*:\s*\{\}\s*(?:#.*)?$/.test(bare(line)))
  const refsIndex = lines.findIndex(line => /^refs\s*:\s*(?:#.*)?$/.test(bare(line)))
  if (inlineIndex >= 0) {
    previous.style = 'inline-empty'
    lines.splice(inlineIndex, 1, `refs:${cr}`, `  ${DSH_CREDENTIAL}: ${yamlQuote(value)}${cr}`)
    return { text: lines.join('\n'), previous }
  }
  if (refsIndex >= 0) {
    previous.style = 'block'
    const end = dshSectionEnd(lines, refsIndex)
    const keyRe = new RegExp(`^\\s*${DSH_CREDENTIAL}\\s*:\\s*(.*?)\\s*(?:#.*)?$`)
    const at = lines.slice(refsIndex + 1, end).findIndex(line => keyRe.test(bare(line)))
    if (at >= 0) {
      previous.value = keyRe.exec(bare(lines[refsIndex + 1 + at]))[1]
      lines[refsIndex + 1 + at] = `  ${DSH_CREDENTIAL}: ${yamlQuote(value)}${cr}`
    } else {
      let insert = refsIndex + 1
      for (let index = refsIndex + 1; index < end; index++) {
        if (bare(lines[index]).trim() !== '') insert = index + 1
      }
      lines.splice(insert, 0, `  ${DSH_CREDENTIAL}: ${yamlQuote(value)}${cr}`)
    }
    return { text: lines.join('\n'), previous }
  }
  const block = ['refs:', `  ${DSH_CREDENTIAL}: ${yamlQuote(value)}`].map(line => `${line}${cr}`)
  if (lines.length > 0 && bare(lines[lines.length - 1]).trim() !== '') block.unshift(cr)
  lines.push(...block)
  return { text: lines.join('\n'), previous }
}

function dshCredentialsRestore(text, previous) {
  const cr = crOf(text)
  const lines = text === '' ? [] : text.split('\n')
  const style = object(previous) && typeof previous.style === 'string' ? previous.style : 'absent'
  const value = object(previous) && typeof previous.value === 'string' && previous.value !== '' ? previous.value : null
  const refsIndex = lines.findIndex(line => /^refs\s*:/.test(bare(line)))
  if (refsIndex < 0) return text
  const end = dshSectionEnd(lines, refsIndex)
  const keyRe = new RegExp(`^\\s*${DSH_CREDENTIAL}\\s*:`)
  const keyAt = lines.slice(refsIndex + 1, end).findIndex(line => keyRe.test(bare(line)))
  if (keyAt >= 0) lines.splice(refsIndex + 1 + keyAt, 1)
  if (value !== null) {
    lines.splice(refsIndex + 1, 0, `  ${DSH_CREDENTIAL}: ${value}${cr}`)
    return lines.join('\n')
  }
  const remaining = lines.slice(refsIndex + 1, keyAt >= 0 ? end - 1 : end)
    .some(line => bare(line).trim() !== '' && !bare(line).startsWith('#'))
  if (remaining) return lines.join('\n')
  if (style === 'absent') lines.splice(refsIndex, (keyAt >= 0 ? end - 1 : end) - refsIndex)
  else lines[refsIndex] = `refs: {}${cr}`
  return lines.join('\n')
}

function dshCredentialsValue(text) {
  if (text === null) return null
  const keyRe = new RegExp(`^\\s*${DSH_CREDENTIAL}\\s*:\\s*(.*?)\\s*(?:#.*)?$`)
  for (const line of text.split('\n')) {
    const match = keyRe.exec(bare(line))
    if (match !== null) return yamlUnquote(match[1])
  }
  return null
}

function dshPatchProbe(text) {
  const range = dshPatchRange(text.split('\n'))
  if (range === null) return ''
  return text.split('\n').slice(range.start, range.end).map(line => bare(line)).join('\n')
}

/* ── 断开预览（magpie 风格确认框的数据源）：只读，不改任何文件 ─────────────
   对比「当前配置」与「接入前快照」，列出断开时会被还原的键。
   密钥类值统一打码；restore 为 null 表示该键断开时会被删除。 */
const SECRET_HINT = /TOKEN|KEY|SECRET|AUTH/i
const maskValue = (key, value) => value === null || value === undefined || value === ''
  ? null : /^(?:true|false)$/.test(String(value)) ? String(value)
  : SECRET_HINT.test(key) ? '••••••••' : String(value)

function displayPath(home, file) {
  const base = home.replace(/\\/g, '/').replace(/\/+$/, '')
  const uniform = file.replace(/\\/g, '/')
  if (uniform === base || uniform.startsWith(`${base}/`)) return `~${uniform.slice(base.length)}`
  return uniform
}

function claudePreview(home, env, record) {
  const file = claudeFilePath(home, env)
  const text = readFile(file)
  let parsed = null
  try { parsed = text === null ? null : JSON.parse(text) } catch { /* 损坏的配置只列快照键 */ }
  const envValues = object(parsed?.env) ? parsed.env : {}
  const recorded = object(record.previous?.env) ? record.previous.env : {}
  const entries = []
  for (const key of [...CLAUDE_KEYS, ...CLAUDE_ALIAS_KEYS, ...CLAUDE_CLEARED]) {
    const current = Object.hasOwn(envValues, key) ? envValues[key] : null
    const restore = Object.hasOwn(recorded, key) ? recorded[key] : null
    if (JSON.stringify(current) === JSON.stringify(restore)) continue
    entries.push({ key, current: maskValue(key, current), restore: maskValue(key, restore) })
  }
  const pickerNow = object(parsed) && Object.hasOwn(parsed, CLAUDE_PICKER_KEY) ? parsed[CLAUDE_PICKER_KEY] : null
  const pickerWas = record.previous?.pickerExisted === true ? record.previous.picker ?? null : null
  if (JSON.stringify(pickerNow) !== JSON.stringify(pickerWas)) {
    const summary = value => Array.isArray(value?.options) ? `${value.options.length} 个候选` : value === null ? null : '自定义内容'
    entries.push({ key: CLAUDE_PICKER_KEY, current: summary(pickerNow), restore: summary(pickerWas) })
  }
  return { files: [{ path: displayPath(home, file), entries }], note: null }
}

function codexPreview(home, env, record) {
  const file = codexFilePath(home, env)
  const text = readFile(file)
  const lines = text === null ? [] : text.split('\n')
  const topFirst = topRange(lines)
  const value = key => {
    const index = lines.slice(0, topFirst).findIndex(line => readKey(line, key) !== null)
    return index < 0 ? null : readKey(lines[index], key).raw
  }
  const range = sectionRange(lines, CODEX_HEADER)
  const sectionValue = key => {
    if (range === null) return null
    const index = lines.slice(range.start + 1, range.end).findIndex(line => readKey(line, key) !== null)
    return index < 0 ? null : readKey(lines[range.start + 1 + index], key).raw
  }
  const previous = object(record.previous) ? record.previous : {}
  const recorded = {
    top: object(previous.top) ? previous.top : {},
    section: object(previous.section) ? previous.section : {},
  }
  const entries = []
  const push = (key, current, restore) => {
    if (current === restore) return
    entries.push({ key, current: maskValue(key, current), restore: maskValue(key, restore) })
  }
  for (const key of CODEX_TOP_KEYS) push(key, value(key), Object.hasOwn(recorded.top, key) ? recorded.top[key] : null)
  for (const key of [...CODEX_SECTION_KEYS, ...CODEX_CLEARED]) {
    push(key, sectionValue(key), Object.hasOwn(recorded.section, key) ? recorded.section[key] : null)
  }
  return {
    files: [{ path: displayPath(home, file), entries }],
    note: previous.catalogFileCreated === true ? '接入时生成的模型目录文件（tks-models.json）会一并删除。' : null,
  }
}

function dshPreview(home, env, record) {
  const previous = object(record.previous) ? record.previous : {}
  const patchFile = dshPatchFile(home, env)
  const probe = dshPatchProbe(readFile(patchFile) ?? '')
  const patchWas = Array.isArray(previous.entry) ? previous.entry.join('\n') : ''
  const files = [{ path: displayPath(home, patchFile), entries: [] }]
  if (probe !== patchWas) {
    const summary = text => {
      if (text.trim() === '') return null
      const baseURL = /baseURL:\s*(\S+)/.exec(text)?.[1] ?? ''
      const model = /-\s+id:\s*(\S+)/.exec(text)?.[1] ?? ''
      return [baseURL, model].filter(Boolean).join(' · ') || '自定义内容'
    }
    files[0].entries.push({
      key: DSH_ROW_ID,
      current: summary(probe),
      restore: previous.existed === true ? '还原为原内容' : null,
    })
  }
  const credentialsFile = typeof previous.credentialsFile === 'string' ? previous.credentialsFile : dshCredentialsFile(home, env)
  const credentialNow = dshCredentialsValue(readFile(credentialsFile))
  const credentialWas = typeof previous.creds?.value === 'string' && previous.creds.value !== '' ? previous.creds.value : null
  if (credentialNow !== credentialWas) {
    files.push({
      path: displayPath(home, credentialsFile),
      entries: [{ key: DSH_CREDENTIAL, current: maskValue(DSH_CREDENTIAL, credentialNow), restore: maskValue(DSH_CREDENTIAL, credentialWas) }],
    })
  }
  return { files, note: null }
}

function readFile(file) {
  try { return fs.readFileSync(file, 'utf8') } catch (reason) {
    if (reason?.code === 'ENOENT') return null
    throw fail(`无法读取 ${file}`)
  }
}

function privateWrite(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temporary = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`)
  fs.writeFileSync(temporary, content, { mode: 0o600 })
  fs.renameSync(temporary, file)
  try { fs.chmodSync(file, 0o600) } catch { /* permissions are advisory on Windows */ }
}

export function createAgentConfig({ home, env = process.env, dataDir, key, baseUrl, models, combos }) {
  const root = path.join(dataDir, 'agents')
  const stateFile = path.join(root, 'state.json')
  const backupDir = path.join(root, 'backups')
  const gateway = () => {
    const address = typeof baseUrl === 'function' ? baseUrl() : baseUrl
    if (typeof address !== 'string' || address === '') throw fail('网关地址尚未就绪')
    return address.replace(/\/+$/, '')
  }
  const secret = () => {
    const value = typeof key === 'function' ? key() : key
    if (typeof value !== 'string' || value === '') throw fail('网关密钥尚未就绪')
    return value
  }
  const rows = () => {
    const value = typeof models === 'function' ? models() : models
    return Array.isArray(value) ? value : []
  }
  const comboRows = () => {
    const value = typeof combos === 'function' ? combos() : combos
    return Array.isArray(value) ? value : []
  }
  /* 目录投喂文件的内容：首次接入写一次，之后模型目录变化再写。两处共用同一份
     生成口径，免得 sync 重写出来的格式和首接不一致（Codex 只认 slug + display_name）。
     row.name 里带的积分倍率（如 `GLM-5.3 · x0.69`）就是这样进名单的。 */
  const catalogText = () => `${JSON.stringify({ models: codexCatalogEntries(rows(), comboRows()) }, null, 2)}\n`
  const target = id => {
    if (id === 'codex') return { file: codexFilePath(home, env), kind: 'toml' }
    if (id === 'claude') return { file: claudeFilePath(home, env), kind: 'json' }
    if (id === 'deepseek-harness') return { file: dshPatchFile(home, env), kind: 'dsh' }
    throw fail('该客户端暂不支持写入配置')
  }
  const readState = () => {
    const text = readFile(stateFile)
    if (text === null) return { version: 1, clients: {} }
    try {
      const value = JSON.parse(text)
      return {
        version: 1,
        clients: object(value?.clients) ? value.clients : {},
        /* 「上次用过的模型」要跨断开/重新接入保留，读回时不能丢。 */
        ...(object(value?.history) ? { history: value.history } : {}),
      }
    } catch { return { version: 1, clients: {} } }
  }
  const writeState = state => privateWrite(stateFile, `${JSON.stringify(state, null, 2)}\n`)
  const backup = (id, file) => {
    const text = readFile(file)
    if (text === null) return ''
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const name = `${id}-${stamp}-${path.basename(file)}`
    privateWrite(path.join(backupDir, name), text)
    return name
  }
  const desiredModel = model => {
    const list = rows()
    if (list.length === 0) throw fail('网关模型清单为空，请先在模型清单中启用可用模型')
    const ids = new Set(list.map(row => row?.id).filter(value => typeof value === 'string'))
    if (!ids.has(model)) throw fail('所选模型或路由组不在当前网关模型清单中')
  }
  const validation = model => {
    if (typeof model !== 'string' || model.trim() === '' || model.length > 300 || /[\0\r\n]/.test(model)) throw fail('请选择接入后使用的模型或路由组')
    return model.trim()
  }
  /* 接入时的「自动目标」：模型是接入之后随时能换的一个属性，不该成为接入的
     前置条件（magpie 的网关常驻，agent 指过来就能用，选模型只是改一个值）。
     优先级：这个客户端上次接入用过的模型（断开后重新接入不会跳到别的）→
     第一个启用的路由组 → 第一个可路由模型。 */
  const autoModel = (id, state) => {
    const list = rows()
    const history = object(state?.history) ? state.history : {}
    const remembered = typeof history[id] === 'string' ? history[id] : ''
    if (remembered !== '' && list.some(row => row?.id === remembered)) return remembered
    const enabled = new Set(comboRows().filter(row => row?.enabled !== false).map(row => row?.id).filter(value => typeof value === 'string'))
    const group = list.find(entry => entry?.channel === 'combo' && (enabled.size === 0 || enabled.has(entry?.id)))
    const model = list.find(entry => entry?.channel !== 'combo' && entry?.routable !== false)
    const picked = group ?? model
    if (typeof picked?.id !== 'string' || picked.id === '') throw fail('网关还没有可用模型，请先在模型清单中启用一个')
    return picked.id
  }
  const resolveModel = (model, id, state) => {
    const raw = typeof model === 'string' ? model.trim() : ''
    return raw === '' || raw === AUTO_MODEL ? autoModel(id, state) : validation(raw)
  }
  function write(id, model, previous) {
    const { file, kind } = target(id)
    if (kind === 'dsh') return dshWrite(id, model, previous)
    const address = gateway()
    const token = secret()
    const current = readFile(file)
    const source = current ?? ''
    if (kind === 'toml') {
      /* 目录投喂：每次接入都重新生成目录文件（目录变化后重新接入即刷新）；
         catalogFileCreated 只在首次接入快照，重连沿用，断开时据此清理文件。 */
      const catalogFile = codexCatalogFile(home, env)
      const catalogCreated = previous !== null && previous !== undefined
        && typeof previous.catalogFileCreated === 'boolean'
        ? previous.catalogFileCreated
        : readFile(catalogFile) === null
      privateWrite(catalogFile, catalogText())
      const edited = tomlEdit(source, { model_provider: 'token-station', model, model_catalog_json: catalogFile }, {
        name: '词元驿站',
        base_url: `${address}/v1`,
        wire_api: 'responses',
        requires_openai_auth: false,
        experimental_bearer_token: token,
      })
      privateWrite(file, edited.text)
      /* 重连沿用首接快照（不丢最初还原点），但把新版本才托管的键回填进去：
         旧快照没记录过的键视为原本不存在（断开时删除）。 */
      let snapshot = previous
      if (object(snapshot)) {
        const top = object(snapshot.top) ? { ...snapshot.top } : {}
        for (const managed of CODEX_TOP_KEYS) if (!Object.hasOwn(top, managed)) top[managed] = null
        snapshot = {
          ...snapshot, top,
          catalogFileCreated: typeof snapshot.catalogFileCreated === 'boolean' ? snapshot.catalogFileCreated : catalogCreated,
        }
      } else {
        snapshot = { ...edited.previous, catalogFileCreated: catalogCreated }
      }
      return {
        path: file, kind, model,
        previous: snapshot,
        values: { model_provider: 'token-station', model, base_url: `${address}/v1` },
      }
    }
    const edited = claudeEdit(source, {
      ANTHROPIC_BASE_URL: address,
      ANTHROPIC_AUTH_TOKEN: token,
      ANTHROPIC_MODEL: model,
      ...Object.fromEntries(CLAUDE_ALIAS_KEYS.map(alias => [alias, model])),
    }, claudePickerOptions(rows(), comboRows()))
    privateWrite(file, edited.text)
    /* 同 Codex：重连沿用首接快照，但回填新版本托管的键（别名键、modelPicker）。 */
    let snapshot = previous
    if (object(snapshot)) {
      const env = object(snapshot.env) ? { ...snapshot.env } : {}
      for (const managed of [...CLAUDE_KEYS, ...CLAUDE_ALIAS_KEYS, ...CLAUDE_CLEARED]) {
        if (!Object.hasOwn(env, managed)) env[managed] = null
      }
      snapshot = {
        ...snapshot, env,
        pickerExisted: typeof snapshot.pickerExisted === 'boolean' ? snapshot.pickerExisted : false,
        picker: snapshot.picker ?? null,
      }
    } else {
      snapshot = edited.previous
    }
    return {
      path: file, kind, model, previous: snapshot,
      values: { ANTHROPIC_BASE_URL: address, ANTHROPIC_MODEL: model },
    }
  }
  function dshWrite(id, model, previous) {
    const { file, kind } = target(id)
    const address = gateway()
    const token = secret()
    const baseURL = `${address}/v1`
    const name = rows().find(row => row?.id === model)?.name ?? model
    const current = readFile(file)
    const patch = dshPatchEdit(current ?? '', baseURL, model, name)
    privateWrite(file, patch.text)
    const credentials = dshCredentialsFile(home, env)
    const credsText = readFile(credentials) ?? ''
    const creds = dshCredentialsEdit(credsText, token)
    privateWrite(credentials, creds.text)
    return {
      path: file, kind, model,
      previous: previous ?? { ...patch.previous, creds: creds.previous, credentialsFile: credentials },
      values: { baseURL, model },
    }
  }
  function inspect(id, record) {
    const { file, kind } = target(id)
    const text = readFile(file)
    if (text === null) return { missing: true, drift: false }
    const expected = record.values
    if (kind === 'dsh') {
      const entry = dshPatchProbe(text)
      const checks = [
        entry.includes(`baseURL: ${yamlQuote(expected.baseURL)}`),
        entry.includes(`- id: ${yamlQuote(expected.model)}`),
        dshCredentialsValue(readFile(dshCredentialsFile(home, env))) === secret(),
      ]
      return { missing: false, drift: checks.some(ok => !ok) }
    }
    if (kind === 'toml') {
      const lines = text.split('\n')
      const range = sectionRange(lines, CODEX_HEADER)
      const topFirst = topRange(lines)
      const value = key => {
        const index = lines.slice(0, topFirst).findIndex(line => readKey(line, key) !== null)
        return index < 0 ? null : readKey(lines[index], key).raw
      }
      const sectionValue = key => {
        if (range === null) return null
        const index = lines.slice(range.start + 1, range.end).findIndex(line => readKey(line, key) !== null)
        return index < 0 ? null : readKey(lines[range.start + 1 + index], key).raw
      }
      const checks = [
        value('model_provider') === JSON.stringify(expected.model_provider),
        value('model') === JSON.stringify(expected.model),
        value('model_catalog_json') === JSON.stringify(codexCatalogFile(home, env)),
        sectionValue('base_url') === JSON.stringify(expected.base_url),
        sectionValue('experimental_bearer_token') === JSON.stringify(secret()),
      ]
      return { missing: false, drift: checks.some(ok => !ok) }
    }
    let parsed
    try { parsed = JSON.parse(text) } catch { return { missing: false, drift: true } }
    const envValues = object(parsed?.env) ? parsed.env : {}
    const checks = [
      envValues.ANTHROPIC_BASE_URL === expected.ANTHROPIC_BASE_URL,
      envValues.ANTHROPIC_MODEL === expected.ANTHROPIC_MODEL,
      envValues.ANTHROPIC_AUTH_TOKEN === secret(),
    ]
    return { missing: false, drift: checks.some(ok => !ok) }
  }

  function syncOne(id, state) {
    const record = state.clients[id]
    if (!object(record)) return false
    const list = rows()
    if (list.length === 0) return false
    if (!list.some(row => row?.id === record.model)) return false
    let probe
    try { probe = inspect(id, record) } catch { return false }
    if (probe.missing === true) return false
    if (probe.drift === false) return false
    const written = write(id, record.model, record.previous)
    state.clients[id] = {
      ...record, ...written,
      writtenAt: Date.now(), drift: false, missing: false,
    }
    return true
  }
  /* 目录投喂原先只在「接入」那一刻生成，之后模型目录刷新（新渠道接入、倍率
     变化、模型上下架）名单文件不会跟着变 —— 班底读到的就是旧清单：缺渠道、
     缺系数。这里按当前 rows() 比对并重写，让名单跟随目录。
     只持续维护「本网关首次接入时创建」的那份文件：用户自带的
     model_catalog_json 只在接入时投喂一次，之后不自动改写。 */
  function syncCatalog(state) {
    if (rows().length === 0) return false   // 空目录宁可留旧文件，也别把名单清空
    let owned = false
    for (const id of SUPPORTED) {
      const record = state.clients[id]
      if (!object(record) || target(id).kind !== 'toml') continue
      if (record.previous?.catalogFileCreated === true) { owned = true; break }
    }
    if (!owned) return false
    const file = codexCatalogFile(home, env)
    const next = catalogText()
    if (readFile(file) === next) return false
    privateWrite(file, next)
    return true
  }
  return {
    supported: id => SUPPORTED.has(id),
    preview(id) {
      if (!SUPPORTED.has(id)) throw fail('该客户端暂不支持写入配置')
      const state = readState()
      const record = state.clients[id]
      if (!object(record)) return null
      const kind = target(id).kind
      return kind === 'toml'
        ? codexPreview(home, env, record)
        : kind === 'dsh' ? dshPreview(home, env, record) : claudePreview(home, env, record)
    },
    status(id) {
      const state = readState()
      const record = state.clients[id]
      if (!object(record)) return null
      let probe = { drift: false, missing: false }
      try { probe = inspect(id, record) } catch { probe = { drift: false, missing: true } }
      const list = rows()
      return {
        path: record.path, model: record.model, writtenAt: record.writtenAt ?? 0,
        drift: probe.drift === true, missing: probe.missing === true,
        staleModel: list.length > 0 && !list.some(row => row?.id === record.model),
      }
    },
    connect(id, model) {
      if (!SUPPORTED.has(id)) throw fail('该客户端暂不支持写入配置')
      const state = readState()
      /* 允许不传模型：resolveModel 会落到默认目标，接入这一步不再要求先做选择。 */
      const chosen = resolveModel(model, id, state)
      desiredModel(chosen)
      const existing = object(state.clients[id]) ? state.clients[id] : null
      const kind0 = target(id).kind
      const backups = kind0 === 'dsh'
        ? [backup(id, target(id).file), backup(id, dshCredentialsFile(home, env))]
        : [backup(id, target(id).file)]
      const backupName = backups.filter(name => name !== '').join(', ')
      const written = write(id, chosen, existing?.previous)
      state.clients[id] = {
        ...written, writtenAt: Date.now(),
        ...(backupName === '' ? {} : { backup: backupName }),
      }
      /* 记住这个客户端上次用过的模型：断开（记录会被删除）后重新接入且
         不指定模型时回到它，而不是又跳到清单里第一个模型。 */
      state.history = { ...(object(state.history) ? state.history : {}), [id]: chosen }
      writeState(state)
      return this.status(id)
    },
    disconnect(id) {
      if (!SUPPORTED.has(id)) throw fail('该客户端暂不支持写入配置')
      const state = readState()
      const record = state.clients[id]
      if (!object(record)) return null
      const { file, kind } = target(id)
      const text = readFile(file)
      if (text !== null) {
        const restored = kind === 'toml'
          ? tomlRestore(text, record.previous)
          : kind === 'dsh'
            ? dshPatchRestore(text, record.previous)
            : claudeRestore(text, record.previous)
        if (restored.trim() === '' && record.previous?.fileExisted === false) {
          try { fs.unlinkSync(file) } catch { /* nothing left to remove */ }
        } else {
          privateWrite(file, restored)
        }
      }
      if (kind === 'dsh' && typeof record.previous?.credentialsFile === 'string') {
        const credsText = readFile(record.previous.credentialsFile)
        if (credsText !== null) {
          const restored = dshCredentialsRestore(credsText, record.previous.creds)
          if (restored.trim() === '' && record.previous.creds?.fileExisted === false) {
            try { fs.unlinkSync(record.previous.credentialsFile) } catch { /* nothing left to remove */ }
          } else {
            privateWrite(record.previous.credentialsFile, restored)
          }
        }
      }
      /* Codex 目录投喂：只在文件确由本网关首次接入创建时清理，
         用户自带的 model_catalog_json 指向的文件不会被删除。 */
      if (kind === 'toml' && record.previous?.catalogFileCreated === true) {
        try { fs.unlinkSync(codexCatalogFile(home, env)) } catch { /* already gone */ }
      }
      delete state.clients[id]
      writeState(state)
      return null
    },
    sync() {
      const state = readState()
      let changed = false
      for (const id of SUPPORTED) {
        if (!object(state.clients[id])) continue
        try { if (syncOne(id, state)) changed = true } catch { /* a broken catalog must not rewrite an agent */ }
      }
      if (changed) writeState(state)
      try { syncCatalog(state) } catch { /* 名单文件只读或损坏，不影响客户端状态 */ }
      return changed
    },
    /* 目录刷新后主动重写名单文件；返回是否真的写了。 */
    refreshCatalog() { return syncCatalog(readState()) },
  }
}