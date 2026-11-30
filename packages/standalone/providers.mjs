import { listProviders, getProvider } from '../../src/providers/index.js'
import { fetchProviderModels, testProvider } from '../../src/aggregate.js'
import { isDeniedChannel } from '../../src/magpie-policy.js'

const fail = message => Object.assign(new Error(message), { statusCode: 400 })
/** 自定义供应商可声明的接口协议（与 src/aggregate.js 的 WIRE_BY_FORMAT 对齐）。 */
const PROVIDER_FORMATS = ['openai-chat', 'openai-responses', 'anthropic-messages']
const CUSTOM_ID = /^custom-[a-z0-9][a-z0-9-]{0,63}$/
const modelsOf = value => {
  if (!Array.isArray(value) || value.length > 300 || value.some(id => typeof id !== 'string' || !id.trim() || id.length > 300 || /[\0\r\n]/.test(id))) {
    throw fail('模型清单必须为不超过 300 项的模型名称数组')
  }
  return [...new Set(value.map(id => id.trim()))]
}

export function publicProviders(section) {
  return Object.fromEntries(Object.entries(section?.providers ?? {}).map(([id, value]) => [id, {
    enabled: value.enabled !== false,
    hasKey: typeof value.apiKey === 'string' && value.apiKey !== '',
    keyHint: value.apiKey ? `…${value.apiKey.slice(-4)}` : '',
    baseUrl: value.baseUrl ?? '',
    models: value.models ?? [], discovered: value.discovered ?? [],
    lastTest: value.lastTest ? { ...value.lastTest, message: String(value.lastTest.message ?? '').replaceAll(value.apiKey || '\0', '[redacted]') } : undefined,
  }]))
}

export function createProviderManagement({ stores, runtime, persist }) {
  // 条目解析：预置注册表命中，或 settings 里的自定义条目（custom === true）。
  // 自定义条目的完整定义保存在它自己的 settings 段里（name/format/baseUrl）。
  const requireTarget = id => {
    if (typeof id !== 'string' || id === '') throw fail('请选择供应商')
    // A channel this build does not offer is unknown here, exactly as it is
    // absent from the directory above.
    if (isDeniedChannel(id)) throw fail('此渠道不在本应用的提供范围内')
    if (getProvider(id)) return { kind: 'registry' }
    if (stores.settings.get().aggregate?.providers?.[id]?.custom === true) return { kind: 'custom' }
    throw fail('未知供应商')
  }
  function write(id, value) {
    const section = stores.settings.get().aggregate ?? {}
    const providers = { ...section.providers }
    if (value === null) delete providers[id]
    else providers[id] = value
    persist({ aggregate: { ...section, providers } })
    runtime.syncAggregateCatalog()
    return { configured: publicProviders(stores.settings.get().aggregate) }
  }
  return {
    list() {
      // 自定义条目以注册表行的形态追加在预置厂家之后，前端无需区分两者。
      const customRows = Object.entries(stores.settings.get().aggregate?.providers ?? {})
        .filter(([, value]) => value?.custom === true)
        .map(([id, value]) => ({
          id, name: typeof value.name === 'string' && value.name !== '' ? value.name : id,
          category: '自定义', format: PROVIDER_FORMATS.includes(value.format) ? value.format : 'openai-chat',
          authKind: 'apiKey', baseUrl: value.baseUrl ?? '', modelCount: value.models?.length ?? 0,
          models: value.models ?? [], website: '', notes: '自定义供应商', credentialUrl: '', local: false,
        }))
      return {
        registry: [
          ...listProviders().map(provider => ({
            id: provider.id, name: provider.name, category: provider.category, format: provider.format,
            authKind: provider.auth.kind, baseUrl: provider.baseUrl ?? '', modelCount: provider.models.length,
            models: provider.models.map(model => model.id), website: provider.website ?? '',
            notes: provider.notes ?? '', credentialUrl: provider.auth.url ?? '', local: provider.local === true,
          })),
          ...customRows,
        ],
        configured: publicProviders(stores.settings.get().aggregate),
      }
    },
    save(patch) {
      const hasId = typeof patch?.providerId === 'string' && patch.providerId !== ''
      const preset = hasId ? getProvider(patch.providerId) : undefined
      const previousEntry = hasId ? stores.settings.get().aggregate?.providers?.[patch.providerId] : undefined
      // 自定义条目：显式声明（patch.custom）或已是自定义条目的更新。
      // 预置条目永不接受自定义字段；未知的非自定义 id 保持「未知供应商」。
      const custom = !preset && (patch?.custom === true || previousEntry?.custom === true)
      if (hasId && !preset && !custom) throw fail('未知供应商')
      if (!hasId && !custom) throw fail('请选择供应商')
      if (custom && patch.custom !== undefined && patch.custom !== true) throw fail('custom 必须为 true')
      const whitelist = ['providerId', 'enabled', 'apiKey', 'baseUrl', 'models']
      if (custom) whitelist.push('custom', 'name', 'format')
      for (const name of Object.keys(patch)) if (!whitelist.includes(name)) throw fail('不支持的供应商设置字段')
      if (preset && !['apiKey', 'none'].includes(preset.auth.kind)) throw fail('此渠道请使用订阅账号导入')
      const previous = previousEntry ?? {}
      const next = { enabled: true, ...previous, addedAt: previous.addedAt ?? Date.now() }
      let providerId = hasId ? patch.providerId : ''
      if (custom) {
        // 名称与协议：优先取 patch，其次沿用已存条目（启停切换的轻量 patch 不带身份字段）。
        const name = typeof patch.name === 'string' ? patch.name.trim() : (typeof previous.name === 'string' ? previous.name : '')
        const format = typeof patch.format === 'string' ? patch.format : (typeof previous.format === 'string' ? previous.format : '')
        if (!name || name.length > 100) throw fail('请填写不超过 100 字的供应商名称')
        if (!PROVIDER_FORMATS.includes(format)) throw fail('请选择有效的接口协议')
        if (!hasId) {
          // 服务端生成 ID：ASCII 名称走 slug，其余走时间戳后缀，避免碰撞。
          const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
          providerId = base ? `custom-${base}` : `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
          if (stores.settings.get().aggregate?.providers?.[providerId]) providerId = `custom-${base}-${Date.now().toString(36)}`
        } else if (!CUSTOM_ID.test(providerId)) throw fail('自定义供应商 ID 格式无效')
        next.custom = true
        next.name = name
        next.format = format
      }
      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') throw fail('enabled 必须为布尔值')
        next.enabled = patch.enabled
      }
      if (patch.apiKey !== undefined) {
        if (typeof patch.apiKey !== 'string' || patch.apiKey.length > 8192 || /[\0\r\n]/.test(patch.apiKey)) throw fail('API Key 格式无效')
        next.apiKey = patch.apiKey.trim()
      }
      if (patch.baseUrl !== undefined) {
        if (typeof patch.baseUrl !== 'string' || patch.baseUrl.length > 2048) throw fail('API 地址无效')
        const raw = patch.baseUrl.trim()
        if (raw) {
          let parsed
          try { parsed = new URL(raw) } catch { throw fail('请输入有效的 HTTP 或 HTTPS 地址') }
          if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash || parsed.search) throw fail('API 地址不能包含凭据、查询参数或片段')
        }
        next.baseUrl = raw.replace(/\/+$/, '')
      }
      if (patch.models !== undefined) next.models = modelsOf(patch.models)
      // 自定义条目没有注册表兜底地址：保存时必须已有 API 地址。
      if (custom && !next.baseUrl) throw fail('自定义供应商必须填写 API 地址')
      // A changed endpoint or credential invalidates the old connectivity verdict.
      if (next.baseUrl !== previous.baseUrl || next.apiKey !== previous.apiKey || (custom && next.format !== previous.format)) delete next.lastTest
      return { providerId, ...write(providerId, next) }
    },
    remove({ providerId }) { requireTarget(providerId); return write(providerId, null) },
    async test({ providerId }, signal) {
      requireTarget(providerId)
      const started = stores.settings.get().aggregate?.providers?.[providerId]
      const result = await testProvider(stores.settings.get().aggregate, providerId, { signal })
      const current = stores.settings.get().aggregate?.providers?.[providerId]
      if (current && current === started && !signal?.aborted) write(providerId, { ...current, lastTest: { ...result, at: Date.now() } })
      return result
    },
    async discover({ providerId }, signal) {
      requireTarget(providerId)
      const started = stores.settings.get().aggregate?.providers?.[providerId]
      const ids = await fetchProviderModels(stores.settings.get().aggregate, providerId, { signal })
      if (ids === null) return { models: null, note: '供应商没有可用的模型列表接口' }
      const current = stores.settings.get().aggregate?.providers?.[providerId]
      if (current && current === started && !signal?.aborted) write(providerId, { ...current, discovered: ids.slice(0, 300) })
      return { models: ids }
    },
  }
}
