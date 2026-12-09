import { createRoot } from 'react-dom/client'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'

import { Sidebar, Topbar, navigationPages, pageScope, channelSectionOf } from './components/shell'
import type { ChannelSection } from './components/shell'
import { CircleAlert } from 'lucide-react'
import { BrandMark } from './components/brand-mark'
import { Overview } from './components/overview'
import { Connection } from './connection'
import { Agents } from './agents'
import { Providers } from './providers'
import { Routing } from './routing'
import type { Host, Page, ServiceSettings, Snapshot } from './types'
import { DesktopUpdate } from './desktop-update'
import { ToastHost, clearToasts, showError, showSuccess } from './components/feedback'
import './app.css'
import './workbench.css'

const API = '/api/management'
const platform = document.getElementById('root')?.dataset.loginPlatform ?? (/Windows/i.test(navigator.userAgent) ? 'windows' : /Macintosh|Mac OS/i.test(navigator.userAgent) ? 'macos' : 'unsupported')
const terminalName = platform === 'windows' ? 'PowerShell' : '终端'
type Request = <T = any>(path: string, body?: unknown, timeoutMs?: number, signal?: AbortSignal) => Promise<T>
const messageOf = (error: unknown) => error instanceof Error ? error.name === 'TimeoutError' ? '请求超时，请检查服务是否仍在运行。' : error.message : '请求失败，请重试。'


function LoginScreen({ request, notice }: { request: Request; notice?: string }) {
  const [key, setKey] = useState(''), [error, setError] = useState(''), [status, setStatus] = useState(''), [busy, setBusy] = useState(false)
  // 将军令账号登录（2026-12-09）：手机号 + 密码，product=token-station 由服务端固定
  const [phone, setPhone] = useState(''), [password, setPassword] = useState(''), [hubBusy, setHubBusy] = useState(false)
  const command = platform === 'windows'
    ? '$tksLogin = Get-Content -LiteralPath "$env:USERPROFILE\\.token-station\\settings.json" -Raw -Encoding UTF8 | ConvertFrom-Json; $(if ($tksLogin.managementKey) { $tksLogin.managementKey } else { $tksLogin.forwardKey }) | Set-Clipboard'
    : platform === 'macos'
      ? `node -e 'const fs = require("node:fs"); const {execFileSync} = require("node:child_process"); const settings = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); const key = settings.managementKey ?? settings.forwardKey; if (typeof key !== "string" || !key.trim()) throw new Error("missing login token"); execFileSync("/usr/bin/pbcopy", [], {input: key});' "$HOME/.token-station/settings.json"`
      : `node -e 'const fs = require("node:fs"); const settings = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); const key = settings.managementKey ?? settings.forwardKey; if (typeof key !== "string" || !key.trim()) throw new Error("missing login token"); process.stdout.write(key + "\\n");' "$HOME/.token-station/settings.json"`
  const submit = async (event: FormEvent) => { event.preventDefault(); if (busy || hubBusy) return; setBusy(true); setError(''); try { await request('/session', { key: key.trim() }); setKey(''); window.dispatchEvent(new CustomEvent('tks:logged-in')) } catch (reason) { setError(messageOf(reason)) } finally { setBusy(false) } }
  const submitHub = async (event: FormEvent) => { event.preventDefault(); if (busy || hubBusy) return; setHubBusy(true); setError(''); try { await request('/login/hub', { username: phone.trim(), password }, 20000); setPhone(''); setPassword(''); window.dispatchEvent(new CustomEvent('tks:logged-in')) } catch (reason) { setError(messageOf(reason)) } finally { setHubBusy(false) } }
  const openTerminal = async () => { if (platform === 'unsupported' || busy) return; setBusy(true); setStatus(`正在本机打开${terminalName}…`); try { await request('/login/terminal', {}, 15000); setStatus(''); document.getElementById('login-key')?.focus() } catch { setStatus('') } finally { setBusy(false) } }
  const copyCommand = async () => { try { await navigator.clipboard.writeText(command); setStatus(`命令已复制。在${terminalName}执行后，回到这里粘贴令牌。`) } catch { const input = document.getElementById('login-command') as HTMLTextAreaElement | null; input?.focus(); input?.select(); setStatus(`浏览器未允许复制，已选中命令，请按 ${platform === 'macos' ? 'Command+C' : 'Ctrl+C'} 手动复制。`) } }
  return <section id="login-screen" className="login-shell" data-testid="login-screen"><div className="login-card login-card-enter"><span className="login-card-glow" aria-hidden="true" /><div className="brand-lockup" aria-hidden="true"><BrandMark size={26} /><span className="brand-lockup-name">词元驿站</span></div>
    <span className="eyebrow">TOKEN STATION / LOCAL CONSOLE</span>
    {notice && <p className="login-notice" role="status"><CircleAlert size={13} aria-hidden="true" />{notice}</p>}
    <form id="login-hub-form" onSubmit={event => { void submitHub(event) }}><label htmlFor="login-hub-phone">将军令账号（词元驿站）</label><input id="login-hub-phone" name="username" type="tel" inputMode="tel" autoComplete="username" placeholder="手机号" required value={phone} onChange={event => setPhone(event.target.value)} /><input id="login-hub-password" name="password" type="password" autoComplete="current-password" placeholder="密码" required value={password} onChange={event => setPassword(event.target.value)} /><button className={"primary" + (hubBusy ? " is-busy" : "")} type="submit" disabled={hubBusy || busy}>{hubBusy && <span className="ui-spinner" aria-hidden="true" />}<span className="login-submit-label">用将军令登录</span> <span aria-hidden="true">→</span></button></form>
    <p className="login-divider">或使用本机管理令牌</p>
    <form id="login-form" onSubmit={event => { void submit(event) }}><label htmlFor="login-key">本机管理令牌</label><input id="login-key" name="key" type="password" autoComplete="off" placeholder="tks-…" required value={key} onChange={event => setKey(event.target.value)} /><button className={"primary" + (busy ? " is-busy" : "")} type="submit" disabled={busy}>{busy && <span className="ui-spinner" aria-hidden="true" />}<span className="login-submit-label">进入控制台</span> <span aria-hidden="true">→</span></button><button id="login-terminal" className="login-secondary" type="button" data-login-platform={platform} disabled={platform === 'unsupported' || busy} onClick={() => void openTerminal()}>打开{platform === 'windows' ? ' PowerShell ' : '终端'}获取令牌 ↗</button></form>
    {error && <p id="login-error" role="alert" className="error login-error-enter">{error}</p>}<div className="login-help"><p id="login-help-status" role="status">{status}</p><details><summary>手动获取与其他系统</summary><p>默认位置：用户目录下的 <code>.token-station/settings.json</code>，取 <code>managementKey</code> 字段。</p><label id="login-command-label" htmlFor="login-command">获取令牌命令（默认目录）</label><textarea id="login-command" readOnly rows={4} spellCheck={false} value={command} /><button id="copy-login-command" className="text-button" type="button" onClick={() => void copyCommand()}>复制获取令牌命令</button></details></div><small>登录仅用于本机管理。会话在 8 小时后或服务重启后失效。</small></div></section>
}
function LoadingScreen() { return <div id="loading-screen" className="loading-screen"><div className="loading-inner"><div className="brand-lockup loading-brand"><BrandMark size={30} /><span className="brand-lockup-name">词元驿站</span></div><span className="loading-bar" aria-hidden="true"><span className="loading-bar-fill" /></span><p>正在连接本地服务…</p></div></div> }
function ChannelMount({ section, summary }: { section: ChannelSection; summary: Snapshot['summary'] & { reload(): void } }) {
  const [module, setModule] = useState<typeof import('./channels.mjs')>(); const generation = useRef(0); const summaryRef = useRef(summary); summaryRef.current = summary
  useEffect(() => { const current = ++generation.current; let alive = true; void import('./channels.mjs').then(value => { if (alive && current === generation.current) setModule(value) }); return () => { alive = false; generation.current++ } }, [])
  useEffect(() => { if (!module) return; module.show(section, summaryRef.current); return () => module.hide() }, [module, section])
  return <div id="channel-root" className="tks_root" role={module ? undefined : 'status'}>{module ? null : '正在加载渠道管理…'}</div>
}
function LazyPage({ name, snapshot, host, active }: { name: 'models' | 'usage' | 'settings'; snapshot: Snapshot; host: Host; active: boolean }) {
  const [module, setModule] = useState<any>(); useEffect(() => { let alive = true; const loaded = name === 'models' ? import('./models') : name === 'usage' ? import('./usage') : import('./settings'); void loaded.then(value => { if (alive) setModule(value) }); return () => { alive = false } }, [name])
  if (!module) return <p role="status">正在加载页面…</p>; const Component = module[name === 'models' ? 'Models' : name === 'usage' ? 'Usage' : 'Settings']; return <Component summary={snapshot.summary} stats={snapshot.stats} host={host} active={active} />
}
function App() {
  const [mode, setMode] = useState<'loading' | 'login' | 'ready'>('loading'), [snapshot, setSnapshot] = useState<Snapshot>(), [page, setPage] = useState<Page>('overview')
  const [visited, setVisited] = useState<Page[]>([])
  /** 登录页顶部的一次性说明（会话失效等）：登录页没有浮层提示，说明就写在表单上方 */
  const [loginNotice, setLoginNotice] = useState('')

  const generation = useRef(0), loading = useRef<Promise<void> | undefined>(undefined), authenticated = useRef(false), settingsRevision = useRef(0)
  const enterLogin = (reason = '') => { generation.current++; loading.current = undefined; authenticated.current = false; setSnapshot(undefined); setVisited([]); setPage('overview'); setMode('login'); setLoginNotice(reason); clearToasts() }
  const request: Request = async (path, body, timeoutMs = 10000, signal) => { const current = generation.current; const response = await fetch(API + path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', cache: 'no-store', headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) }); const value = await response.json(); if (!response.ok) { const reason = Object.assign(new Error(value.error ?? `请求失败（${response.status}）`), { status: response.status }); if (current === generation.current && response.status === 401 && path !== '/session') enterLogin(); throw reason } if (current !== generation.current) throw new Error('管理会话已变化，请重新操作。'); return value }
  const loadData = async () => { if (loading.current) return loading.current; const current = generation.current, revision = settingsRevision.current; const pending = Promise.all([request('/summary'), request('/stats')]).then(([summary, stats]) => { if (current !== generation.current) return; setSnapshot(previous => ({ summary: revision !== settingsRevision.current && previous ? { ...summary, settings: previous.summary.settings } : summary, stats })); authenticated.current = true; setLoginNotice(''); setMode('ready') }).finally(() => { if (loading.current === pending) loading.current = undefined }); loading.current = pending; return pending }
  const host = useMemo<Host>(() => ({ navigate: next => { if (navigationPages.includes(next)) { setPage(next); setVisited(previous => previous.includes(next) ? previous : [...previous, next]) } }, refresh: async () => { await loadData() }, copy: async (value, message) => { await navigator.clipboard.writeText(value); showSuccess(message ?? '已复制到剪贴板') }, getApiKey: async () => (await request<{ key: string }>('/key')).key, rotateKey: async () => (await request<{ key: string }>('/key/rotate', { confirm: true })).key, logout: async () => { await request('/logout', {}); enterLogin() }, error: reason => showError(messageOf(reason)), testModel: (model, signal) => request('/models/test', { model }, 330000, signal), refreshModels: async (probe, signal) => { await request('/models/refresh', { probe }, 300000, signal); if (!signal.aborted) await loadData() }, saveSettings: async (settings: Partial<ServiceSettings>) => { const value = await request<{ settings: ServiceSettings }>('/settings', settings); settingsRevision.current++; setSnapshot(previous => previous ? { ...previous, summary: { ...previous.summary, settings: value.settings } } : previous); return value.settings }, request: (path, body, timeoutMs) => request(path, body, timeoutMs) }), [])
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }) }, [page])
  useEffect(() => { const onUnauthorized = () => enterLogin(); window.addEventListener('tks:unauthorized', onUnauthorized); return () => window.removeEventListener('tks:unauthorized', onUnauthorized) }, [])
  // 无法直接拿到 host 的深层组件（如渠道骨架）用全局事件跳页；host.navigate
  // 自带 navigationPages 白名单校验，越权目标自动忽略。
  useEffect(() => { const onNavigate = (event: Event) => host.navigate((event as CustomEvent<Page>).detail); window.addEventListener('tks:navigate', onNavigate); return () => window.removeEventListener('tks:navigate', onNavigate) }, [host])
  useEffect(() => { const token = new URLSearchParams(location.hash.slice(1)).get('login'); if (token) history.replaceState(null, '', location.pathname + location.search); void (async () => { try { if (token) await request('/session', { bootstrapToken: token }); await loadData() } catch (reason) { enterLogin((reason as any)?.status === 401 && !token ? '' : messageOf(reason)) } })() }, [])
  useEffect(() => {
    if (mode !== 'ready') return
    const update = () => {
      if (document.hidden) return
      // 会话失效已经切到登录页并在页面内说明了，不必再叠一条“刷新失败”的浮层
      void loadData().catch(reason => { if ((reason as { status?: number })?.status === 401) return; showError('刷新失败，稍后会自动重试。', messageOf(reason)) })
    }
    const timer = window.setInterval(update, 15000)
    // 页面内已没有手动刷新按钮：切回前台时立刻拉一次，不必干等下一轮轮询。
    const onVisible = () => { if (!document.hidden) update() }
    if (typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      if (typeof document.removeEventListener === 'function') document.removeEventListener('visibilitychange', onVisible)
    }
  }, [mode])
  // 渠道的四个二级页共享同一个模块挂载；父级 id（不带子页后缀）兜底到默认分节。
  const onChannels = page === 'channels' || page.startsWith('channels-')
  const content: ReactNode = snapshot && page === 'updates' ? <DesktopUpdate /> : snapshot && page === 'routing' ? <Routing active host={host} /> : snapshot && page === 'agents' ? <Agents summary={snapshot.summary} active host={host} /> : snapshot && page === 'providers' ? <Providers active host={host} /> : snapshot && page === 'overview' ? <Overview {...snapshot} host={host} /> : snapshot && page === 'connection' ? <Connection summary={snapshot.summary} host={host} active /> : snapshot && onChannels ? <ChannelMount key="channels" section={channelSectionOf(page)} summary={{ ...snapshot.summary, reload: () => { void loadData() } }} /> : null
  if (mode === 'loading') return <LoadingScreen />
  if (mode === 'login') return <LoginScreen notice={loginNotice} request={async (...args) => { const result = await request(...args); if (args[0] === '/session' || args[0] === '/login/hub') await loadData(); return result }} />
  return <div id="app" className="app-shell"><aside className="sidebar"><Sidebar page={page} summary={snapshot?.summary} host={host} /></aside><main><Topbar page={page} host={host} />{snapshot?.summary.networkMode === 'fixture' && <div className="notice test-mode-notice notice-enter" role="alert">当前为本机替身测试模式：账号、模型回答与额度均为测试数据。</div>}<section className="page"><div className="page-stage" key={pageScope(page)}>{content}</div>{snapshot && (['models', 'usage', 'settings'] as const).filter(name => visited.includes(name)).map(name => <div key={name} hidden={page !== name}><LazyPage name={name} snapshot={snapshot} host={host} active={page === name} /></div>)}</section></main><ToastHost /></div>
}
createRoot(document.getElementById('root')!).render(<App />)
