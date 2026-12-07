import {
  buildComboCatalog, buildTemplate, comboChain, comboId, COMBO_PREFIX, COMBO_STRATEGIES, COMBO_TEMPLATES,
  isComboEntry, MODEL_GROUP, modelGroupKey, modelGroupLabel, normalizeCombos, picksOfTemplate,
  resolveTemplateCombos, samePicks, speedIndex,
} from '../../src/combos.js'

const fail = message => Object.assign(new Error(message), { statusCode: 400 })
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const capacity = entry => entry ? {
  contextWindow: entry.contextWindow, maxOutput: entry.maxOutput,
  vision: entry.vision, reasoning: entry.reasoning,
} : null

/** 模板在界面上的名称与一句说明；成员由服务端按当前模型目录生成。 */
const TEMPLATE_COPY = {
  smart: { name: '强模型优先', detail: '最强模型先上，额度不足或失败时落到便宜模型' },
  thrifty: { name: '便宜优先', detail: '先花便宜模型，失败或要求高推理时再用最强模型' },
  steady: { name: '永不中断', detail: '每个渠道各取最强模型，一个渠道故障或限额时换下一个' },
  plan: { name: '订阅优先', detail: '先用订阅与账号渠道的模型，再用按量供应商兜底' },
  fast: { name: '最快优先', detail: '按最近实测的首字延迟从快到慢排队' },
  even: { name: '均衡分散', detail: '同一个模型在多个渠道间轮流使用' },
}
const TEMPLATE_WHY = {
  provider: '还没有可用模型，先添加渠道或供应商',
  cheap: '没有明显更便宜的模型可与最强模型搭配',
  channels: '至少需要两个渠道各自提供模型',
  subscription: '没有订阅或账号渠道提供的模型，先添加账号或导入订阅',
  speed: '还没有实测速度数据，请先在模型页测试可用性',
  peer: '没有两个渠道提供同一个模型',
  kind: '未知的路由组模板',
}

export function createRoutingManagement({ stores, runtime, persist }) {
  const snapshot = () => runtime.state()
  const speedOf = () => speedIndex(stores.stats?.get?.())
  const catalog = () => runtime.catalog
  /** 模板组合的成员随目录变化；返回的是视图，只有保存才落库。 */
  const currentCombos = () => resolveTemplateCombos(normalizeCombos(stores.settings.get().combos), catalog(), { speed: speedOf() })
  const templates = () => COMBO_TEMPLATES.map(kind => {
    const built = buildTemplate(kind, catalog(), { speed: speedOf() })
    return {
      kind, name: TEMPLATE_COPY[kind].name, detail: TEMPLATE_COPY[kind].detail,
      models: built.models, strategy: built.strategy, stickyLimit: built.stickyLimit,
      ready: built.ready, why: built.ready ? '' : TEMPLATE_WHY[built.need] ?? TEMPLATE_WHY.kind,
    }
  })
  const list = () => {
    const combos = currentCombos()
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
      combos: combos.map(combo => ({ ...combo, members: resolved.get(combo.id) ?? combo.models })),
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
      templates: templates(),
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
  /** 保存模板组合时，只有成员、策略与当前模板生成值完全一致才继续跟随。 */
  function followOf(previous, next, grouped) {
    if (!previous?.template || grouped) return ''
    const built = buildTemplate(previous.template, catalog(), { speed: speedOf() })
    if (!built.ready || !samePicks(picksOfTemplate(built), next)) return ''
    return previous.template
  }
  function uniqueName(rows, base) {
    const taken = new Set(rows.map(row => row.name))
    let name = base
    for (let index = 2; taken.has(name); index++) name = `${base} ${index}`
    return name
  }
  function uniqueId(rows, name) {
    const taken = new Set(rows.map(row => row.id))
    const base = comboId(name)
    let id = base
    for (let index = 2; taken.has(id); index++) id = `${base}-${index}`
    return id
  }
  function write(combos) {
    persist({ combos })
    runtime.syncAggregateCatalog()
    return list()
  }
  return {
    list,
    save({ combo } = {}) {
      const rows = normalizeCombos(stores.settings.get().combos)
      const next = validateCombo(combo, rows)
      const previous = rows.find(row => row.id === next.id)
      const template = followOf(previous, next, combo?.groupBy === MODEL_GROUP)
      const saved = template
        ? { ...next, template, templatePicks: { models: [...next.models], strategy: next.strategy, stickyLimit: next.stickyLimit } }
        : next
      return write(rows.some(row => row.id === next.id) ? rows.map(row => row.id === next.id ? saved : row) : [...rows, saved])
    },
    template({ kind } = {}) {
      if (typeof kind !== 'string' || !COMBO_TEMPLATES.includes(kind)) throw fail('请选择有效的路由组模板')
      const built = buildTemplate(kind, catalog(), { speed: speedOf() })
      if (!built.ready) throw fail(TEMPLATE_WHY[built.need] ?? TEMPLATE_WHY.kind)
      const rows = normalizeCombos(stores.settings.get().combos)
      const name = uniqueName(rows, TEMPLATE_COPY[kind].name)
      const combo = {
        id: uniqueId(rows, name), name, models: built.models, strategy: built.strategy,
        stickyLimit: built.stickyLimit, enabled: true, template: kind,
        templatePicks: { models: [...built.models], strategy: built.strategy, stickyLimit: built.stickyLimit },
      }
      const result = write([...rows, combo])
      return { ...result, combo: result.combos.find(row => row.id === combo.id) ?? combo }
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
      const combined = [...runtime.catalog.filter(row => !isComboEntry(row)), ...buildComboCatalog(definitions, runtime.catalog)]
      const entry = combined.find(row => row.id === id)
      return { capacity: capacity(entry), order: entry ? comboChain(entry, combined, { ...state.routing, peek: true })
        .map(row => ({ id: row.id, name: row.name })) : [] }
    },
  }
}