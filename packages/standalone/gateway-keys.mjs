/**
 * 网关密钥：为每个客户端发一把独立的推理密钥，用量按密钥分组统计。
 *
 * 主密钥（settings.forwardKey）仍然是管理鉴权与免密通道的根凭据；网关密钥
 * 只是推理面（/v1/*）的替代凭据 —— 客户端拿到的是网关签发的 key，而不是
 * 上游渠道的真实凭据，泄漏时轮换/停用一把即可，不影响其他客户端。
 *
 * 存储为数据目录下的 gateway-keys.json（JsonStore，写失败 fail-soft），
 * 用量随推理请求在 forward 监听器边界上累计（见 service.mjs 的 onKeyUsage）。
 *
 * @module packages/standalone/gateway-keys.mjs
 */

import path from 'node:path'
import crypto from 'node:crypto'
import { JsonStore } from '../../src/store.js'

const INITIAL = { version: 1, keys: [], usage: {} }
const MAX_KEYS = 32
const MAX_NAME = 60
/** 每把密钥保留的按日明细天数（其余累计值不受影响）。 */
const DAY_LIMIT = 30

/** 生成一把网关密钥。独立随机的凭据，不从任何用户可见值派生。 */
function mintKey() {
  return `sk-gw-${crypto.randomBytes(18).toString('base64url')}`
}

const maskKey = key => key.length > 12 ? `${key.slice(0, 9)}…${key.slice(-4)}` : '••••'

function dayKey(at) {
  return new Date(at).toISOString().slice(0, 10)
}

function validateName(name) {
  const value = typeof name === 'string' ? name.trim() : ''
  if (value === '') throw new Error('请填写密钥名称')
  if (value.length > MAX_NAME) throw new Error(`密钥名称不能超过 ${MAX_NAME} 个字符`)
  return value
}

/**
 * 从一次完成请求的 harness 用量形状归一化出 input/output。
 * `usage` 形如 { inputTokens, cacheReadTokens, outputTokens, ... }；
 * 没有上报用量时记请求次数、记 0 token。
 */
function normalizeUsage(usage) {
  const input = Number(usage?.inputTokens)
  const cacheRead = Number(usage?.cacheReadTokens)
  const output = Number(usage?.outputTokens)
  return {
    input: Number.isFinite(input) ? input : 0,
    cacheRead: Number.isFinite(cacheRead) ? cacheRead : 0,
    output: Number.isFinite(output) ? output : 0,
  }
}

export function createGatewayKeys({ dataDir, logger = console }) {
  const store = new JsonStore(path.join(dataDir, 'gateway-keys.json'), INITIAL, {
    log: message => logger.warn?.(`our-free-model standalone: ${message}`),
  })

  const rows = () => (Array.isArray(store.get().keys) ? store.get().keys : [])
  const usageRows = () => (store.get().usage && typeof store.get().usage === 'object' ? store.get().usage : {})
  const find = id => rows().find(row => row.id === id)

  const persist = () => {
    store.flush()
    if (store.writeFailed) throw new Error('无法保存网关密钥，请检查数据目录权限和磁盘空间')
  }

  return {
    /**
     * 管理页列表：掩码 key 供行展示，`key` 是明文 —— 路由被
     * privilegedManagementRoute 保护，与 /api/management/key 返回主密钥明文
     * 同一信任级别；接入示例生成器需要用它拼出可复制的代码。
     */
    list() {
      const usage = usageRows()
      return rows().map(row => {
        const stat = usage[row.id] ?? {}
        return {
          id: row.id,
          name: row.name,
          key: row.key,
          maskedKey: maskKey(String(row.key ?? '')),
          enabled: row.enabled !== false,
          createdAt: row.createdAt ?? 0,
          calls: Number.isSafeInteger(stat.calls) ? stat.calls : 0,
          failed: Number.isSafeInteger(stat.failed) ? stat.failed : 0,
          input: Number.isSafeInteger(stat.input) ? stat.input : 0,
          output: Number.isSafeInteger(stat.output) ? stat.output : 0,
          lastUsedAt: Number.isSafeInteger(stat.lastUsedAt) ? stat.lastUsedAt : 0,
          lastModel: typeof stat.lastModel === 'string' ? stat.lastModel : '',
        }
      })
    },

    /** 新建一把密钥；完整明文只在此返回（与既有「创建时展示」惯例一致）。 */
    create({ name } = {}) {
      const value = validateName(name)
      if (rows().length >= MAX_KEYS) throw new Error(`网关密钥最多 ${MAX_KEYS} 把，请先清理不用的密钥`)
      const row = { id: crypto.randomUUID(), name: value, key: mintKey(), enabled: true, createdAt: Date.now() }
      store.edit(state => ({ ...state, keys: [...(state.keys ?? []), row] }))
      persist()
      return { id: row.id, name: row.name, key: row.key, enabled: row.enabled, createdAt: row.createdAt }
    },

    setEnabled({ id, enabled } = {}) {
      if (typeof enabled !== 'boolean') throw new Error('enabled 必须是布尔值')
      if (!find(id)) throw new Error('网关密钥不存在')
      store.edit(state => ({ ...state, keys: (state.keys ?? []).map(row => row.id === id ? { ...row, enabled } : row) }))
      persist()
    },

    remove({ id } = {}) {
      if (!find(id)) throw new Error('网关密钥不存在')
      store.edit(state => {
        const usage = { ...(state.usage ?? {}) }
        delete usage[id]
        return { ...state, keys: (state.keys ?? []).filter(row => row.id !== id), usage }
      })
      persist()
    },

    /** 推理面可用的密钥（仅启用中的），供监听器逐请求校验。 */
    plainKeys() {
      return rows().filter(row => row.enabled !== false).map(row => ({ id: row.id, key: row.key }))
    },

    /** 在监听器边界记录一次完成请求，按密钥累计。 */
    record({ keyId, model, ok, usage } = {}) {
      if (typeof keyId !== 'string' || keyId === '' || !find(keyId)) return
      const at = Date.now()
      const counted = normalizeUsage(usage)
      store.edit(state => {
        const previous = state.usage?.[keyId] ?? { calls: 0, failed: 0, input: 0, output: 0, lastUsedAt: 0, lastModel: '' }
        const day = dayKey(at)
        const days = { ...(previous.days ?? {}) }
        const daily = days[day] ?? { calls: 0, input: 0, output: 0 }
        days[day] = {
          calls: daily.calls + 1,
          input: daily.input + counted.input + counted.cacheRead,
          output: daily.output + counted.output,
        }
        // 按日明细只留最近一段窗口；累计值永远是全量的。
        for (const stale of Object.keys(days).sort().slice(0, Math.max(0, Object.keys(days).length - DAY_LIMIT))) delete days[stale]
        return {
          ...state,
          usage: {
            ...state.usage,
            [keyId]: {
              calls: previous.calls + 1,
              failed: previous.failed + (ok === true ? 0 : 1),
              input: previous.input + counted.input + counted.cacheRead,
              output: previous.output + counted.output,
              lastUsedAt: at,
              lastModel: typeof model === 'string' ? model : previous.lastModel,
              days,
            },
          },
        }
      })
    },

    flush() { store.flush() },
    dispose() { store.dispose() },
  }
}
