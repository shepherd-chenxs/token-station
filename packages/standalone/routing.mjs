import { buildComboCatalog, comboChain, comboId, COMBO_PREFIX, COMBO_STRATEGIES, isComboEntry, MODEL_GROUP, modelGroupKey, modelGroupLabel, normalizeCombos } from '../../src/combos.js'

const fail = message => Object.assign(new Error(message), { statusCode: 400 })
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const capacity = entry => entry ? {
  contextWindow: entry.contextWindow, maxOutput: entry.maxOutput,
  vision: entry.vision, reasoning: entry.reasoning,
} : null

export function createRoutingManagement({ stores, runtime, persist }) {
  const snapshot = () => runtime.state()
  const list = () => {
    const combos = normalizeCombos(stores.settings.get().combos)
    const resolved = new Map(runtime.catalog.filter(isComboEntry).map(row => [row.id, Array.isArray(row.combo) ? row.combo : []]))
    const groups = new Map()
    for (const row of runtime.catalog) {
      if (isComboEntry(row) || typeof row?.id !== 'string') continue
      const key = modelGroupKey(row.id)
      if (key === '') continue
      const group = groups.get(key) ?? { key, label: modelGroupLabel(row.id), channels: [], models: [] }
      group.models.push(row.id)
      const channel = typeof row.providerId === 'string' && row.providerId !== ''
        ? row.providerId
        : typeof row.channel === 'string' && row.channel !== '' ? row.channel : 'free'
      if (!group.channels.includes(channel)) group.channels.push(channel)
      groups.set(key, group)
    }
    return {
      combos: combos.map(combo => ({ ...combo, members: resolved.get(combo.id) ?? [] })),
      models: runtime.catalog.map(row => ({
        id: row.id, name: row.name, channel: row.channel ?? 'free',
        provider: typeof row.providerId === 'string' && row.providerId !== '' ? row.providerId : row.channel ?? 'free',
        vision: row.vision === true,
        reasoning: row.reasoning === true,
        contextWindow: typeof row.contextWindow === 'number' ? row.contextWindow : null,
        maxOutput: typeof row.maxOutput === 'number' ? row.maxOutput : null,
      })),
      groups: [...groups.values()]
        .filter(group => group.models.length > 1)
        .sort((left, right) => right.models.length - left.models.length || left.label.localeCompare(right.label)),
      strategies: [...COMBO_STRATEGIES],
    }
  }
  function validateCombo(value, previous) {
    if (!object(value) || Object.keys(value).some(key => !['id', 'name', 'models', 'strategy', 'stickyLimit', 'enabled', 'groupBy', 'groupKey'].includes(key))) throw fail('路由组配置无效')
    if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 120 || /[\0\r\n]/.test(value.name)) throw fail('请输入有效的路由组名称')
    const id = value.id ?? comboId(value.name)
    if (typeof id !== 'string' || !/^combo:[a-z0-9][a-z0-9_-]{0,95}$/.test(id)) throw fail('路由组 ID 无效')
    if (value.id !== undefined && !previous.some(row => row.id === value.id)) throw fail('路由组不存在')
    if (value.id === undefined && previous.some(row => row.id === id)) throw fail('已有同名路由组')
    const grouped = value.groupBy === MODEL_GROUP
    if (value.groupBy !== undefined && !grouped) throw fail('路由组聚合方式无效')
    const groupKey = grouped && typeof value.groupKey === 'string' ? value.groupKey.trim() : ''
    if (grouped && (groupKey === '' || groupKey.length > 300 || /[\0\r\n]/.test(groupKey))) throw fail('请输入有效的聚合模型名')
    if (!Array.isArray(value.models) || value.models.length > 100
      || value.models.some(model => typeof model !== 'string' || !model || model.length > 300)
      || new Set(value.models).size !== value.models.length) throw fail('模型清单无效：成员不能重复且最多 100 个')
    if (value.models.some(model => model.startsWith(COMBO_PREFIX))) throw fail('路由组成员只能是模型，不能是路由组')
    if (!COMBO_STRATEGIES.includes(value.strategy)) throw fail('请选择有效的路由策略')
    if (!Number.isInteger(value.stickyLimit) || value.stickyLimit < 1 || value.stickyLimit > 100) throw fail('轮询粘滞轮数必须为 1 到 100')
    if (typeof value.enabled !== 'boolean') throw fail('enabled 必须为布尔值')
    const known = new Set(runtime.catalog.filter(row => !isComboEntry(row)).map(row => row.id))
    const oldMembers = (previous.find(row => row.id === id)?.models ?? []).filter(model => !model.startsWith(COMBO_PREFIX))
    if (!grouped && value.models.some(model => !known.has(model) && !oldMembers.includes(model))) throw fail('所选模型已不存在，请刷新模型清单')
    return {
      id, name: value.name.trim(), models: [...value.models], strategy: value.strategy, stickyLimit: value.stickyLimit, enabled: value.enabled,
      ...(grouped ? { groupBy: MODEL_GROUP, groupKey } : {}),
    }
  }
  function write(combos) {
    persist({ combos })
    runtime.syncAggregateCatalog()
    return { combos, usable: runtime.catalog.filter(isComboEntry).map(row => ({ id: row.id, ...capacity(row) })) }
  }
  return {
    list,
    save({ combo } = {}) {
      const rows = normalizeCombos(stores.settings.get().combos)
      const next = validateCombo(combo, rows)
      return write(rows.some(row => row.id === next.id) ? rows.map(row => row.id === next.id ? next : row) : [...rows, next])
    },
    remove({ id } = {}) {
      const rows = normalizeCombos(stores.settings.get().combos)
      if (!rows.some(row => row.id === id)) throw fail('路由组不存在')

      return write(rows.filter(row => row.id !== id))
    },
    preview({ models, strategy = 'fallback', groupBy, groupKey } = {}) {
      if (!Array.isArray(models) || models.length > 100 || models.some(id => typeof id !== 'string' || id.length > 300)
        || !COMBO_STRATEGIES.includes(strategy)) throw fail('预览参数无效')
      if (groupBy !== undefined && groupBy !== MODEL_GROUP) throw fail('预览参数无效')
      const grouped = groupBy === MODEL_GROUP
      const key = grouped && typeof groupKey === 'string' ? groupKey.trim() : ''
      if (grouped && (key === '' || key.length > 300)) throw fail('预览参数无效')
      const state = snapshot()
      const previous = normalizeCombos(stores.settings.get().combos)
      let id = 'combo:preview'
      while (previous.some(row => row.id === id)) id += '-next'
      const definitions = [...previous, {
        id, name: 'preview', models, strategy, stickyLimit: 1, enabled: true,
        ...(grouped ? { groupBy: MODEL_GROUP, groupKey: key } : {}),
      }]
      const catalog = [...runtime.catalog.filter(row => !isComboEntry(row)), ...buildComboCatalog(definitions, runtime.catalog)]
      const entry = catalog.find(row => row.id === id)
      return { capacity: capacity(entry), order: entry ? comboChain(entry, catalog, { ...state.routing, peek: true })
        .map(row => ({ id: row.id, name: row.name })) : [] }
    },
  }
}
