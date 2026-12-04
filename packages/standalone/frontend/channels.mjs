import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { shared } from 'tks-shared-client'
import { ChannelBrowser } from './components/channel-browser'
import 'tks-shared-styles.css'
import './channel-studio.css'

const { DICT, LedgerPage, LogsPage } = shared
const h = React.createElement
const t = key => DICT.zh[key] ?? key
t.locale = 'zh'
let requestLifetime = new AbortController()
const ctx = {
  connection: { rpc: {
    async call(_base, _method, payload, signal) {
      const lifetime = requestLifetime.signal
      const response = await fetch('/api/management/channels/rpc', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload), signal: AbortSignal.any([signal, lifetime]), credentials: 'same-origin',
      })
      const result = await response.json()
      lifetime.throwIfAborted()
      if (response.status === 401) window.dispatchEvent(new CustomEvent('tks:unauthorized'))
      if (!response.ok) throw new Error(result.error ?? '渠道请求失败')
      return result
    },
  } },
}
async function rpc(method, payload = {}) {
  const result = await ctx.connection.rpc.call('/api', 'channel-pack', { method, payload }, AbortSignal.timeout(180000))
  if (!result.ok) throw new Error(result.error?.message ?? '渠道操作失败')
  return result.value
}
/**
 * 渠道的二级页由 components/shell.tsx 的 channels 子项驱动；原「供应商与备份」
 * 已并入登录账号池，tools 仅作为旧链接兜底，仍打开账号池。
 */
function ChannelConsole({ section, summary }) {
  return section === 'ledger' ? h(LedgerPage, { t, ctx, summary })
    : section === 'logs' ? h(LogsPage, { t, ctx, summary })
      : h(ChannelBrowser, { rpc, summary })
}

let root
export function show(section, summary) {
  if (!root) {
    requestLifetime = new AbortController()
    root = createRoot(document.getElementById('channel-root'))
  }
  root.render(h(ChannelConsole, { section, summary }))
}
export function hide() {
  requestLifetime.abort()
  if (root) { root.unmount(); root = undefined }
}
