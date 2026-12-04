import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Copy, Eye, EyeClosed, Info, KeyRound, Link2, LockKeyhole, Plus, RotateCcw, Server, ShieldCheck, Terminal, Trash2, Wifi } from 'lucide-react'
import { Badge, Button, Card, Input, Switch } from './components/ui'
import { showError, showSuccess } from './components/feedback'
import { ConfirmDialog } from './components/confirm-dialog'
import { ModelPickerDialog } from './components/model-picker-dialog'
import type { RouteGroup } from './components/model-picker-dialog'
import { WorkbenchDialog } from './components/workbench-dialog'
import { useManagementResource } from './management'
import type { Host, Summary } from './types'
// API 接入与服务设置共用同一套表单语言（分组卡片 / 字段行 / 凭据框）。
// 这个 import 是必需的：connection 在主包里，而 settings.css 原先只被
// 懒加载的 settings.tsx 引入 —— 只访问本页时样式根本没下载。
import './settings.css'

interface GatewayKeyRow {
  id: string
  name: string
  key: string
  maskedKey: string
  enabled: boolean
  createdAt: number
  calls: number
  failed: number
  input: number
  output: number
  lastUsedAt: number
  lastModel: string
}

type ApiKind = 'openai' | 'anthropic' | 'gemini'
type Lang = 'shell' | 'python' | 'node'

const API_KINDS: { id: ApiKind; label: string; note: string }[] = [
  { id: 'openai', label: 'OpenAI', note: 'Chat Completions，多数工具使用的 API。任何可设置 OpenAI base URL 的工具都能用。' },
  { id: 'anthropic', label: 'Anthropic', note: 'Messages API，Claude Code 与 Anthropic SDK 使用的协议。' },
  { id: 'gemini', label: 'Gemini', note: 'generateContent API，Gemini CLI 与 Google SDK 使用的协议。' },
]
const LANGS: { id: Lang; label: string }[] = [
  { id: 'shell', label: 'Shell' },
  { id: 'python', label: 'Python' },
  { id: 'node', label: 'Node' },
]

const number = (value: number) => new Intl.NumberFormat('zh-CN').format(value)
const compact = (value: number) => value >= 1e6 ? `${Number((value / 1e6).toFixed(1))}M`
  : value >= 1e3 ? `${Number((value / 1e3).toFixed(1))}K` : number(value)

/** 归一化根地址（去掉结尾 /v1），各协议按需拼自己的路径。 */
function rootOf(url: string) {
  return url.replace(/\/+$/, '').replace(/\/v1$/, '')
}

function buildExample({ api, lang, windows, url, key, model }: {
  api: ApiKind; lang: Lang; windows: boolean; url: string; key: string; model: string
}) {
  const root = rootOf(url)
  if (api === 'openai') {
    if (lang === 'shell') {
      const data = `{"model":"${model}","messages":[{"role":"user","content":"你好"}]}`
      return windows
        ? `$body = '${data}'\ncurl.exe ${url}/chat/completions \`\n  -H "Authorization: Bearer ${key}" \`\n  -H "Content-Type: application/json" \`\n  --data $body`
        : `curl ${url}/chat/completions \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '${data}'`
    }
    if (lang === 'python') {
      return `from openai import OpenAI\n\nclient = OpenAI(base_url="${url}", api_key="${key}")\n\nresponse = client.chat.completions.create(\n    model="${model}",\n    messages=[{"role": "user", "content": "你好"}],\n)\nprint(response.choices[0].message.content)`
    }
    return `import OpenAI from "openai"\n\nconst client = new OpenAI({ baseURL: "${url}", apiKey: "${key}" })\n\nconst response = await client.chat.completions.create({\n  model: "${model}",\n  messages: [{ role: "user", content: "你好" }],\n})\nconsole.log(response.choices[0]?.message?.content)`
  }
  if (api === 'anthropic') {
    if (lang === 'shell') {
      const data = `{"model":"${model}","max_tokens":1024,"messages":[{"role":"user","content":"你好"}]}`
      return windows
        ? `$body = '${data}'\ncurl.exe ${root}/v1/messages \`\n  -H "x-api-key: ${key}" \`\n  -H "anthropic-version: 2023-06-01" \`\n  -H "Content-Type: application/json" \`\n  --data $body`
        : `curl ${root}/v1/messages \\\n  -H "x-api-key: ${key}" \\\n  -H "anthropic-version: 2023-06-01" \\\n  -H "Content-Type: application/json" \\\n  -d '${data}'`
    }
    if (lang === 'python') {
      return `from anthropic import Anthropic\n\nclient = Anthropic(base_url="${root}", api_key="${key}")\n\nmessage = client.messages.create(\n    model="${model}",\n    max_tokens=1024,\n    messages=[{"role": "user", "content": "你好"}],\n)\nprint(message.content[0].text)`
    }
    return `import Anthropic from "@anthropic-ai/sdk"\n\nconst client = new Anthropic({ baseURL: "${root}", apiKey: "${key}" })\n\nconst message = await client.messages.create({\n  model: "${model}",\n  max_tokens: 1024,\n  messages: [{ role: "user", content: "你好" }],\n})\nconsole.log(message.content[0]?.text)`
  }
  const endpoint = `${root}/v1beta/models/${model}:generateContent`
  if (lang === 'shell') {
    return windows
      ? `$body = '{"contents":[{"parts":[{"text":"你好"}]}]}'\ncurl.exe "${endpoint}" \`\n  -H "x-goog-api-key: ${key}" \`\n  -H "Content-Type: application/json" \`\n  --data $body`
      : `curl "${endpoint}" \\\n  -H "x-goog-api-key: ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"contents":[{"parts":[{"text":"你好"}]}]}'`
  }
  if (lang === 'python') {
    return `from google import genai\nfrom google.genai import types\n\nclient = genai.Client(api_key="${key}", http_options=types.HttpOptions(base_url="${root}"))\n\nresponse = client.models.generate_content(model="${model}", contents="你好")\nprint(response.text)`
  }
  return `import { GoogleGenAI } from "@google/genai"\n\nconst ai = new GoogleGenAI({\n  apiKey: "${key}",\n  httpOptions: { baseUrl: "${root}" },\n})\n\nconst response = await ai.models.generateContent({ model: "${model}", contents: "你好" })\nconsole.log(response.text)`
}

export function Connection({ summary, host, active }: { summary: Summary; host: Host; active: boolean }) {
  const [apiKey, setApiKey] = useState('')
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState('')
  const [confirming, setConfirming] = useState(false)

  // 网关密钥
  const [keys, setKeys] = useState<GatewayKeyRow[]>([])
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [created, setCreated] = useState<GatewayKeyRow | null>(null)
  const [removing, setRemoving] = useState<GatewayKeyRow | null>(null)
  const keysLoaded = useRef(false)

  // 局域网共享
  const lan = summary.lan
  const lanEnabled = summary.settings.standaloneLanEnabled === true
  const [lanKey, setLanKey] = useState('')
  const [lanKeyRevealed, setLanKeyRevealed] = useState(false)
  const [confirmingLan, setConfirmingLan] = useState(false)
  const [portDraft, setPortDraft] = useState(String(summary.settings.standaloneLanPort ?? 0))
  const portSynced = useRef(summary.settings.standaloneLanPort ?? 0)

  // 接入示例生成器
  const lanUrls: string[] = summary.lan?.running === true ? (summary.lan.baseUrls ?? []) : []
  const [apiKind, setApiKind] = useState<ApiKind>('openai')
  const [lang, setLang] = useState<Lang>('shell')
  const [windowsShell, setWindowsShell] = useState(navigator.userAgent.includes('Windows'))
  const [urlChoice, setUrlChoice] = useState('local')
  const [keyChoice, setKeyChoice] = useState('main')
  const routable = summary.catalog.filter(row => row.routable)
  const [modelId, setModelId] = useState(routable[0]?.id ?? 'MODEL_ID')
  const [pickingModel, setPickingModel] = useState(false)
  const routing = useManagementResource<{ combos?: RouteGroup[] }>('/routing', active)
  const routes = (routing.data?.combos ?? []).filter(route => route.enabled !== false)

  /** 进入页面即读取密钥与网关密钥列表。 */
  useEffect(() => {
    if (!active) return
    let live = true
    if (!keysLoaded.current) {
      keysLoaded.current = true
      void host.getApiKey().then(value => { if (live) setApiKey(value) }).catch(() => { if (live) setApiKey('') })
    }
    void host.request<{ keys: GatewayKeyRow[] }>('/gateway-keys').then(value => { if (live) setKeys(value.keys ?? []) })
      .catch(() => { if (live) setKeys([]) })
    return () => { live = false }
  }, [active, host])
  // 局域网共享开启后读取局域网密钥；summary 每 15 秒自动刷新，这里只在开关变化时拉取。
  useEffect(() => {
    if (!active || !lanEnabled) return
    let live = true
    void host.request<{ key: string }>('/lan/key').then(value => { if (live) setLanKey(value.key ?? '') })
      .catch(() => { if (live) setLanKey('') })
    return () => { live = false }
  }, [active, host, lanEnabled])
  // summary 带回的端口与本地草稿不同步时（例如别处改过），重置草稿。
  useEffect(() => {
    const port = summary.settings.standaloneLanPort ?? 0
    if (port !== portSynced.current) { portSynced.current = port; setPortDraft(String(port)) }
  }, [summary.settings.standaloneLanPort])
  if (!active) return null

  const endpoint = `${summary.baseUrl}/v1`
  const lanSelected = urlChoice !== 'local'
  // 局域网中继只收局域网密钥 / 网关密钥；主密钥只在本机监听器上有效。
  const selectedKey = keyChoice === 'main' ? (apiKey || 'YOUR_API_KEY')
    : keyChoice === 'lan' ? (lanKey || 'YOUR_LAN_KEY')
    : keys.find(row => row.id === keyChoice)?.key ?? 'YOUR_API_KEY'
  const selectedUrl = urlChoice === 'local' ? endpoint : lanUrls[Number(urlChoice)] ?? endpoint
  const example = buildExample({ api: apiKind, lang, windows: windowsShell, url: selectedUrl, key: selectedKey, model: modelId })
  const apiNote = API_KINDS.find(kind => kind.id === apiKind)?.note ?? ''
  const modelName = routes.find(route => route.id === modelId)?.name
    ?? summary.catalog.find(model => model.id === modelId)?.name ?? modelId

  const run = async (action: () => Promise<void>, message = '') => {
    setBusy(true)
    try { await action(); if (message) showSuccess(message) }
    catch (reason) { showError('操作失败', reason instanceof Error ? reason.message : '请重试。') }
    finally { setBusy(false) }
  }
  const copy = async (id: string, text: string, message: string) => run(async () => {
    await host.copy(text, message)
    setCopied(id)
    window.setTimeout(() => setCopied(current => current === id ? '' : current), 1600)
  })
  const toggleKey = () => {
    if (revealed) { setRevealed(false); return }
    if (apiKey) { setRevealed(true); return }
    void run(async () => { setApiKey(await host.getApiKey()); setRevealed(true) })
  }
  const rotate = () => {
    setConfirming(false)
    void run(async () => setApiKey(await host.rotateKey()), '密钥已轮换，请更新所有客户端配置。')
  }

  const reloadKeys = async () => { const value = await host.request<{ keys: GatewayKeyRow[] }>('/gateway-keys'); setKeys(value.keys ?? []) }
  const submitCreate = () => {
    if (!newName.trim()) return
    void run(async () => {
      const value = await host.request<{ row: GatewayKeyRow }>('/gateway-keys/create', { name: newName.trim() })
      await reloadKeys()
      setCreating(false)
      setNewName('')
      setCreated(value.row)
    })
  }
  const toggleEnabled = (row: GatewayKeyRow) => {
    void run(async () => {
      await host.request('/gateway-keys/enabled', { id: row.id, enabled: !row.enabled })
      await reloadKeys()
    })
  }
  const removeKey = () => {
    const row = removing
    setRemoving(null)
    if (!row) return
    void run(async () => {
      await host.request('/gateway-keys/remove', { id: row.id })
      await reloadKeys()
      if (keyChoice === row.id) setKeyChoice('main')
    }, `已删除密钥「${row.name}」，使用它的客户端会立即失去访问。`)
  }

  // 局域网共享：开关 / 端口都走 /settings，保存后服务端会自动启停中继，再刷一次 summary 拿最新地址。
  const toggleLan = () => {
    void run(async () => {
      await host.saveSettings({ standaloneLanEnabled: !lanEnabled })
      await host.refresh()
    }, !lanEnabled ? '局域网共享已开启。' : '局域网共享已关闭。')
  }
  const applyLanPort = () => {
    const port = Number(portDraft) || 0
    void run(async () => {
      await host.saveSettings({ standaloneLanPort: port })
      await host.refresh()
    }, port === 0 ? '局域网端口已改为自动分配。' : `局域网端口已改为 ${port}。`)
  }
  const revealLanKey = () => {
    if (lanKeyRevealed) { setLanKeyRevealed(false); return }
    if (lanKey) { setLanKeyRevealed(true); return }
    void run(async () => {
      const value = await host.request<{ key: string }>('/lan/key')
      setLanKey(value.key ?? '')
      setLanKeyRevealed(true)
    })
  }
  const rotateLanKey = () => {
    setConfirmingLan(false)
    void run(async () => {
      const value = await host.request<{ key: string }>('/lan/key/rotate', { confirm: true })
      setLanKey(value.key ?? '')
      setLanKeyRevealed(true)
    }, '局域网密钥已轮换，局域网里的设备需要换用新密钥。')
  }

  const keyOptions: { id: string; label: string }[] = [
    { id: 'main', label: '主密钥（仅本机）' },
    ...(lanEnabled && lanKey ? [{ id: 'lan', label: '局域网密钥' }] : []),
    ...keys.map(row => ({ id: row.id, label: `${row.name}${row.enabled ? '' : '（已停用）'}` })),
  ]
  const urlOptions: { id: string; label: string }[] = [
    { id: 'local', label: `本机 ${summary.baseUrl}` },
    ...lanUrls.map((url, index) => ({ id: String(index), label: `局域网 ${url}` })),
  ]
  /** 选中局域网地址时，主密钥无法通过中继，自动换成局域网密钥或第一把启用中的网关密钥。 */
  const onUrlChoiceChange = (next: string) => {
    setUrlChoice(next)
    if (next !== 'local' && keyChoice === 'main') {
      setKeyChoice(lanKey ? 'lan' : keys.find(row => row.enabled)?.id ?? 'main')
    }
  }

  return <div className="connection-browser" data-testid="connection-ready">
    <div className="connection-card-heading"><span className="cx-icon"><Server size={13} /></span><h2>本地网关</h2></div>
    <Card className="connection-card">
      <p className="connection-card-note">管理会话与推理密钥相互独立，密钥用于客户端调用，请妥善保管。</p>
      <div className="connection-field">
        <label className="field-label" htmlFor="connection-endpoint">API Base URL</label>
        <div className="copy-field"><div className="cx-field"><Link2 size={14} /><input id="connection-endpoint" readOnly value={endpoint} /></div>
          <div className="cx-actions"><Button variant="outline" className={copied === 'endpoint' ? 'cx-copied' : undefined} disabled={busy} onClick={() => void copy('endpoint', endpoint, '地址已复制。')}>{copied === 'endpoint' ? <Check size={14} /> : <Copy size={14} />}复制地址</Button></div></div>
      </div>
      <div className="connection-field">
        <label className="field-label" htmlFor="connection-key">API Key</label>
        <div className="copy-field"><div className={`cx-field${revealed ? ' cx-revealed' : ''}`}><LockKeyhole size={14} /><input id="connection-key" type={revealed ? 'text' : 'password'} readOnly value={apiKey} placeholder="密钥暂不可用" />
          <button type="button" className="cx-eye" disabled={busy} onClick={toggleKey}
            aria-label={revealed ? '隐藏密钥' : '查看密钥'} title={revealed ? '隐藏密钥' : '查看密钥'}>{revealed ? <EyeClosed size={14} /> : <Eye size={14} />}</button></div>
          <div className="cx-actions"><Button variant="outline" className="cx-danger-btn" disabled={busy} onClick={() => setConfirming(true)}><RotateCcw size={15} />轮换密钥</Button>
          <Button variant="outline" className={copied === 'key' ? 'cx-copied' : undefined} disabled={!apiKey || busy} onClick={() => void copy('key', apiKey, '密钥已复制。')}>{copied === 'key' ? <Check size={14} /> : <Copy size={14} />}复制</Button></div></div>
      </div>
    </Card>

    <div className="connection-card-heading"><span className="cx-icon"><Wifi size={13} /></span><h2>局域网共享</h2></div>
    <Card className="connection-card">
      <div className="gw-lan-head">
        <p className="connection-card-note">开启后，同一局域网内的设备可通过下面的地址接入网关。局域网中继不接受主密钥，请使用局域网密钥或网关密钥。</p>
        <Switch checked={lanEnabled} disabled={busy} onCheckedChange={toggleLan} aria-label="启用局域网共享" />
      </div>
      {lanEnabled && <div className="gw-lan-body">
        {lan?.running === true ? <div className="connection-field">
          <span className="field-label">局域网地址</span>
          {lanUrls.map(url => <div className="copy-field" key={url}>
            <div className="cx-field"><Link2 size={14} /><input readOnly value={url} onFocus={event => event.currentTarget.select()} /></div>
            <div className="cx-actions"><Button variant="outline" className={copied === url ? 'cx-copied' : undefined} disabled={busy}
              onClick={() => void copy(url, url, '地址已复制。')}>{copied === url ? <Check size={14} /> : <Copy size={14} />}复制</Button></div></div>)}
          {lanUrls.length === 0 && <p className="gw-key-empty">{lan.error ? `局域网中继启动失败：${lan.error}` : '没有检测到局域网 IPv4 地址。'}</p>}
        </div> : <p className="gw-key-empty">{lan?.error ? `局域网中继启动失败：${lan.error}` : '局域网中继正在启动，稍后自动显示地址…'}</p>}
        <div className="connection-field">
          <label className="field-label" htmlFor="gw-lan-port">局域网端口</label>
          <div className="copy-field">
            <div className="cx-field gw-port-field"><input id="gw-lan-port" inputMode="numeric" value={portDraft}
              onChange={event => setPortDraft(event.target.value.replace(/\D/g, ''))} /></div>
            <div className="cx-actions"><Button variant="outline" disabled={busy || portDraft === String(summary.settings.standaloneLanPort ?? 0)}
              onClick={applyLanPort}>应用</Button></div>
          </div>
          <p className="gw-port-hint">0 表示自动分配，留空也可以。</p>
        </div>
        <div className="connection-field">
          <label className="field-label" htmlFor="gw-lan-key">局域网密钥</label>
          <div className="copy-field"><div className={`cx-field${lanKeyRevealed ? ' cx-revealed' : ''}`}><LockKeyhole size={14} />
            <input id="gw-lan-key" type={lanKeyRevealed ? 'text' : 'password'} readOnly value={lanKey} placeholder="开启共享后可用" />
            <button type="button" className="cx-eye" disabled={busy} onClick={revealLanKey}
              aria-label={lanKeyRevealed ? '隐藏局域网密钥' : '查看局域网密钥'}>{lanKeyRevealed ? <EyeClosed size={14} /> : <Eye size={14} />}</button></div>
            <div className="cx-actions">
              <Button variant="outline" className="cx-danger-btn" disabled={busy || !lanKey} onClick={() => setConfirmingLan(true)}><RotateCcw size={15} />轮换密钥</Button>
              <Button variant="outline" className={copied === 'lan-key' ? 'cx-copied' : undefined} disabled={!lanKey || busy}
                onClick={() => void copy('lan-key', lanKey, '局域网密钥已复制。')}>{copied === 'lan-key' ? <Check size={14} /> : <Copy size={14} />}复制</Button>
            </div></div>
        </div>
      </div>}
    </Card>

    <div className="connection-card-heading">
      <span className="cx-icon"><KeyRound size={13} /></span><h2>网关密钥</h2>
      <Button variant="ghost" onClick={() => { setNewName(''); setCreating(true) }}><Plus size={15} />添加网关密钥</Button>
    </div>
    <Card className="connection-card">
      {/* 无密钥时卡片只有这一行说明：去掉列表间距（note 默认 margin-bottom），
          文字在 padding 内垂直居中，观感与局域网共享卡一致。 */}
      <p className={`connection-card-note${keys.length > 0 ? '' : ' gw-note-only'}`}>为每个客户端创建一把独立密钥：客户端拿到的是网关签发的密钥而不是上游凭据，用量按密钥分组统计，泄漏时停用或删除一把即可。</p>
      {keys.length > 0 && <div className="gw-key-list">
      {keys.map(row => <div className={`gw-key-row${row.enabled ? '' : ' gw-key-disabled'}`} key={row.id} data-testid="gateway-key-row">
          <div className="gw-key-main">
            <div className="gw-key-name"><strong>{row.name}</strong>
              <Badge tone={row.enabled ? 'success' : 'neutral'} dot={row.enabled}>{row.enabled ? '启用中' : '已停用'}</Badge></div>
            <code className="gw-key-masked" title="点击复制完整密钥">{row.maskedKey}</code>
            <span className="gw-key-usage">
              请求 {number(row.calls)}{row.failed > 0 ? <em>（失败 {number(row.failed)}）</em> : null}
              {' · '}Token {compact(row.input + row.output)}
              {row.lastUsedAt > 0 && <>{' · '}最近 {new Date(row.lastUsedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</>}
            </span>
          </div>
          <div className="gw-key-actions">
            <Switch checked={row.enabled} disabled={busy} onCheckedChange={() => toggleEnabled(row)}
              aria-label={row.enabled ? `停用 ${row.name}` : `启用 ${row.name}`} />
            <Button variant="outline" size="sm" className="cx-danger-btn" disabled={busy}
              onClick={() => setRemoving(row)} aria-label={`删除 ${row.name}`}><Trash2 size={14} />删除</Button>
          </div>
        </div>)}
      </div>}
    </Card>

    <div className="connection-card-heading"><span className="cx-icon"><Terminal size={13} /></span><h2>接入示例</h2>
      <Button variant="ghost" className={copied === 'example' ? 'cx-copied' : undefined} disabled={busy} onClick={() => void copy('example', example, '示例已复制。')}>{copied === 'example' ? <Check size={14} /> : <Copy size={14} />}复制示例</Button></div>
    <Card className="connection-card">
      <div className="gw-picker" role="group" aria-label="接入示例配置">
        <div className="gw-picker-row"><span className="gw-picker-label">API</span>
          <div className="channel-filters" role="group" aria-label="选择 API 协议">{API_KINDS.map(kind => <button key={kind.id} aria-pressed={apiKind === kind.id}
            onClick={() => setApiKind(kind.id)}>{kind.label}</button>)}</div></div>
        <div className="gw-picker-row"><span className="gw-picker-label">地址</span>
          <select aria-label="选择接入地址" value={urlChoice} onChange={event => onUrlChoiceChange(event.target.value)}>
            {urlOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></div>
        <div className="gw-picker-row"><span className="gw-picker-label">密钥</span>
          <select aria-label="选择接入密钥" value={keyChoice} onChange={event => setKeyChoice(event.target.value)}>
            {keyOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></div>
        <div className="gw-picker-row"><span className="gw-picker-label">模型</span>
          <Button variant="outline" className="wb-picker-trigger gw-picker-trigger" aria-label="选择示例模型"
            aria-haspopup="dialog" onClick={() => setPickingModel(true)}>
            <span>{modelName}</span><ChevronDown size={14} /></Button></div>
        <div className="gw-picker-row"><span className="gw-picker-label">示例</span>
          <div className="gw-picker-groups">
            <div className="channel-filters" role="group" aria-label="选择示例语言">{LANGS.map(item => <button key={item.id} aria-pressed={lang === item.id}
              onClick={() => setLang(item.id)}>{item.label}</button>)}</div>
            {lang === 'shell' && <div className="channel-filters" role="group" aria-label="选择操作系统">
              <button aria-pressed={!windowsShell} onClick={() => setWindowsShell(false)}>macOS · Linux</button>
              <button aria-pressed={windowsShell} onClick={() => setWindowsShell(true)}>Windows</button></div>}
          </div></div>
      </div>
      <p className="connection-card-note">{apiNote}</p>
      {lanSelected && keyChoice === 'main' && <p className="connection-card-note gw-lan-warn" role="status">局域网中继不接受主密钥，示例里的密钥换成网关密钥或局域网密钥后才能接通。</p>}
      <pre className="connection-example cx-code">{example}</pre>
    </Card>

    {pickingModel && <ModelPickerDialog title="选择接入示例的模型或路由组"
      hint="选择后接入示例会用该模型或路由组生成代码；路由组的成员增减会自动跟随。"
      catalog={summary.catalog} routes={routes} current={modelId} busy={busy}
      onClose={() => setPickingModel(false)} onPick={id => { setModelId(id); setPickingModel(false) }} />}

    {confirming && <ConfirmDialog title="轮换 API Key" message="轮换后旧 API Key 会立即失效，确认继续吗？"
      detail="所有已接入本机网关的客户端都需要改用新密钥。" confirmLabel="确认轮换"
      busy={busy} onCancel={() => setConfirming(false)} onConfirm={rotate} />}

    {confirmingLan && <ConfirmDialog title="轮换局域网密钥" message="轮换后旧局域网密钥会立即失效，确认继续吗？"
      detail="局域网里的所有设备都需要改用新密钥；本机接入不受影响。" confirmLabel="确认轮换"
      busy={busy} onCancel={() => setConfirmingLan(false)} onConfirm={rotateLanKey} />}

    {creating && <WorkbenchDialog title="添加网关密钥" onClose={() => !busy && setCreating(false)} busy={busy}>
      <form className="gw-create-form" onSubmit={event => { event.preventDefault(); if (newName.trim() && !busy) submitCreate() }}>

        <div className="gw-create-field">
          <label className="gw-create-label" htmlFor="gw-create-name">
            密钥名称<span className="gw-create-count">{newName.length}/60</span>
          </label>
          <div className="gw-create-input">
            <KeyRound size={15} aria-hidden="true" />
            <Input id="gw-create-name" value={newName} placeholder="例如：Claude Code、我的脚本…" autoFocus
              maxLength={60} disabled={busy}
              onChange={event => setNewName(event.target.value)} />
          </div>
          <div className="gw-create-note"><Info size={13} aria-hidden="true" />
            <p>为每个客户端单独发一把密钥：客户端只拿到网关签发的密钥，不会暴露上游凭据；用量按密钥分组统计。名称只用于区分客户端，创建后可随时停用或删除。</p>
          </div>
        </div>
        <div className="gw-create-actions">
          <span className="gw-create-kbd">Enter 创建</span>
          <div className="gw-create-buttons">
            <Button variant="outline" disabled={busy} onClick={() => setCreating(false)}>取消</Button>
            <Button type="submit" disabled={!newName.trim()} busy={busy}>创建密钥</Button>
          </div>
        </div>
      </form>
    </WorkbenchDialog>}

    {created && <WorkbenchDialog title="网关密钥已创建" onClose={() => setCreated(null)}>
      <div className="gw-create-form">
        <div className="gw-create-intro">
          <span className="gw-create-glyph gw-create-glyph-ok" aria-hidden="true"><ShieldCheck size={16} /></span>
          <div className="gw-create-copy">
            <strong>「{created.name}」的密钥已生成</strong>
            <p>这串密钥只在这里显示一次，请立即复制并妥善保存。</p>
          </div>
        </div>
        <div className="cx-field cx-revealed gw-created-key"><LockKeyhole size={14} /><input readOnly value={created.key} onFocus={event => event.currentTarget.select()} /></div>
        <div className="gw-create-actions">
          <span className="gw-create-kbd">Esc 关闭</span>
          <div className="gw-create-buttons">
            <Button variant="outline" onClick={() => setCreated(null)}>完成</Button>
            <Button onClick={() => void copy('created', created.key, '密钥已复制。')}>
              {copied === 'created' ? <Check size={14} /> : <Copy size={14} />}复制密钥</Button>
          </div>
        </div>
      </div>
    </WorkbenchDialog>}

    {removing && <ConfirmDialog title="删除网关密钥" message={`确认删除密钥「${removing.name}」吗？`}
      detail="使用这把密钥的客户端会立即失去访问，用量统计保留但不再累计。" confirmLabel="确认删除"
      busy={busy} onCancel={() => setRemoving(null)} onConfirm={removeKey} />}
  </div>
}
