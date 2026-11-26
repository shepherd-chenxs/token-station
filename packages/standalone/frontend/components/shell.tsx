import { Activity, Boxes, Cable, ChevronRight, LayoutDashboard, LogOut, Moon, Monitor, Network, PanelsTopLeft, Route, RotateCw, Settings2, Sun } from 'lucide-react'
import { useEffect, useState, useRef } from 'react'
import type { ComponentType } from 'react'
import { flushSync } from 'react-dom'
import { BrandMark } from './brand-mark'
import { Button } from './ui'
import { useMotionField } from '../motion/field'
import type { Host, Page, Summary } from '../types'
import { hasDesktopBridge } from '../desktop-update'

type NavIcon = ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string }>
interface NavItem { id: Page; name: string; icon: NavIcon }
interface NavGroup { label: string; items: NavItem[] }

const CORE_NAVIGATION: NavGroup[] = [
  { label: '工作空间', items: [
    { id: 'overview', name: '概览', icon: LayoutDashboard },
    { id: 'agents', name: '客户端', icon: Monitor },
    { id: 'models', name: '模型清单', icon: Boxes },
    { id: 'usage', name: '用量统计', icon: Activity },
  ] },
  { label: '渠道与连接', items: [
    { id: 'providers', name: '供应商', icon: PanelsTopLeft },
    { id: 'channels', name: '免费账号渠道', icon: Network },
    { id: 'routing', name: '路由组', icon: Route },
    { id: 'connection', name: '网关', icon: Cable },
  ] },
  { label: '管理', items: [

    { id: 'settings', name: '服务设置', icon: Settings2 },
    { id: 'updates', name: '应用更新', icon: RotateCw },
  ] },
]

/**
 * The sidebar is the only list of pages — nothing may restate it.
 *
 * A page that is not in this whitelist is silently unreachable, so both the
 * shell and the host read the same source.
 *
 * 此前 `app.tsx` 自己又写了一份同样的数组，两份一漂移就出了侧边栏
 * 点了没反应的问题 —— 侧边栏有这一项、白名单里没有，`navigate(...)` 直接被
 * `includes` 短路（#678）。从侧边栏**推导**而不是重述，是让两份永远不可能再
 * 漂移的唯一办法。
 */
export const navigationPages: Page[] = CORE_NAVIGATION.flatMap(group => group.items.map(item => item.id))

type Origin = { x: number; y: number }

function useTheme() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  const apply = (next: 'light' | 'dark') => {
    document.documentElement.dataset.theme = next
    try { localStorage.setItem('ofm-theme', next) } catch { /* 存储不可用时仅本次会话生效 */ }
    setTheme(next)
  }
  const toggle = (origin?: Origin) => {
    const next = theme === 'dark' ? 'light' : 'dark'
    // 没有 View Transition、或用户要求减少动效时直接切换，不做扩散。
    if (!origin || typeof document.startViewTransition !== 'function'
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { apply(next); return }
    const root = document.documentElement
    // 半径取按钮中心到视口最远角的距离，保证圆盘一定盖满整屏。
    const radius = Math.hypot(Math.max(origin.x, window.innerWidth - origin.x), Math.max(origin.y, window.innerHeight - origin.y))
    root.style.setProperty('--theme-reveal-x', `${origin.x}px`)
    root.style.setProperty('--theme-reveal-y', `${origin.y}px`)
    root.style.setProperty('--theme-reveal-r', `${radius}px`)
    // 扩散期间关掉 300ms 的底色过渡，否则"新主题"快照会抓到过渡中间色。
    root.classList.add('theme-transitioning')
    const transition = document.startViewTransition(() => { flushSync(() => apply(next)) })
    const finish = () => {
      root.classList.remove('theme-transitioning')
      root.style.removeProperty('--theme-reveal-x')
      root.style.removeProperty('--theme-reveal-y')
      root.style.removeProperty('--theme-reveal-r')
    }
    transition.finished.then(finish, finish)
  }
  return { theme, toggle }
}

export function ThemeToggle() {
  const { theme, toggle } = useTheme()
  const label = theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'
  return <Button variant="ghost" className="theme-toggle" aria-label={label} title={theme === 'dark' ? '浅色' : '深色'}
    onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); toggle({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) }}>
    {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
  </Button>
}

export const pageNames: Record<string, string> = Object.fromEntries(CORE_NAVIGATION.flatMap(group => group.items.map(item => [item.id, item.name])))

export function pageLabel(page: Page): string {
  return pageNames[page] ?? ''
}

export function Sidebar({ page, summary, host }: { page: Page; summary?: Summary; host: Host }) {
  // 装饰层挂到 document.body（见 motion/field.tsx 里的理由：外壳的
  // backdrop-filter 与 overflow 会成为 fixed 后代的裁剪容器）。
  useMotionField()
  // 窄屏侧边栏是横向滚动条带：切页后把当前项滚进视野（居中）。
  // 用 rect 差值而不是 offsetLeft —— 后者相对最近的定位祖先，
  // 在条带布局下会算错。scrollTo 只作用于这个容器，不会顶走页面。
  const navRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const nav = navRef.current
    if (!nav) return
    const scroll = () => {
      if (nav.scrollWidth <= nav.clientWidth) return
      const active = nav.querySelector<HTMLElement>('.console-nav-item.selected')
      if (!active) return
      const navRect = nav.getBoundingClientRect()
      const activeRect = active.getBoundingClientRect()
      const delta = activeRect.left - navRect.left - (nav.clientWidth - activeRect.width) / 2
      // 不用 behavior:'smooth' —— 无头/低功耗环境下可能被跳过，
      // 结果活动项留在视野外。这里直接跳到位，可靠优先。
      nav.scrollLeft = Math.max(0, nav.scrollLeft + delta)
    }
    scroll()
    // 首帧布局未稳定时再补一次；窗口尺寸变化（桌面→窄屏）也要重算。
    const timer = window.setTimeout(scroll, 120)
    window.addEventListener('resize', scroll)
    return () => { window.clearTimeout(timer); window.removeEventListener('resize', scroll) }
  }, [page])
  const groups: NavGroup[] = CORE_NAVIGATION
  return <>
    <a className="console-brand" href="/" aria-label="词元驿站 首页">
      <BrandMark className="console-mark" size={30} />
      <span>词元驿站<small>{summary?.version ? `v${summary.version}` : ''}</small></span>
    </a>

    <nav className="console-nav" aria-label="管理导航" ref={navRef}>{groups.map(group => <div className="nav-group" key={group.label}>
      <span className="nav-group-label">{group.label}</span>
      {group.items.filter(item => item.id !== 'updates' || hasDesktopBridge()).map(item => <button key={item.id} className={`console-nav-item ${page === item.id ? 'selected' : ''}`}
        aria-current={page === item.id ? 'page' : undefined} onClick={() => host.navigate(item.id)}>
        <span className="console-nav-indicator" aria-hidden="true" />
        <item.icon size={16} strokeWidth={1.7} /><span>{item.name}</span>
        {item.id === 'models' && <span className="count-badge">{summary?.catalog.length ?? '—'}</span>}
      </button>)}
    </div>)}</nav>
  </>
}
export function Topbar({ page, host }: { page: Page; host: Host }) {
  return <><div className="console-breadcrumb"><span>工作空间</span><ChevronRight size={13} /><strong key={page} className="console-breadcrumb-current">{pageLabel(page)}</strong></div>
    <div className="console-topbar-actions"><ThemeToggle /><Button variant="ghost" aria-label="退出管理" title="退出管理" onClick={() => { void host.logout().catch(host.error) }}><LogOut size={15} /></Button></div></>
}
