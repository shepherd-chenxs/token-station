import { Activity, BarChart3, Boxes, Cable, ChevronDown, ChevronRight, KeyRound, LayoutDashboard, LogOut, Moon, Monitor, Network, PanelsTopLeft, Route, RotateCw, ScrollText, Settings2, Sun } from 'lucide-react'
import { Fragment, useEffect, useState, useRef } from 'react'
import type { ComponentType } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { BrandMark } from './brand-mark'
import { Button } from './ui'
import { useMotionField } from '../motion/field'
import type { Host, Page, Summary } from '../types'
import { hasDesktopBridge } from '../desktop-update'

type NavIcon = ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string }>
/** 二级页没有图标，用序号（延续旧渠道标签栏的 01/02 标尺风格）。 */
interface NavChild { id: Page; name: string }
interface NavItem { id: Page; name: string; icon: NavIcon; children?: NavChild[] }
interface NavGroup { label: string; items: NavItem[] }

const CORE_NAVIGATION: NavGroup[] = [
  { label: '工作空间', items: [
    { id: 'overview', name: '概览', icon: LayoutDashboard },
    { id: 'agents', name: '客户端', icon: Monitor },
    { id: 'models', name: '模型清单', icon: Boxes },
  ] },
  { label: '渠道与连接', items: [
    { id: 'providers', name: '供应商', icon: PanelsTopLeft },
    { id: 'channels-accounts', name: '登录账号池', icon: KeyRound },
    { id: 'routing', name: '路由组', icon: Route },
    { id: 'connection', name: '网关', icon: Cable },
  ] },
  // 请求观测三页同属一个数据域（全局汇总 → 按渠道拆分 → 逐条明细），
  // 按粒度从粗到细排在同一组，入口路径一致；账号池页保留「查看用量」跳转补偿。
  { label: '用量与追踪', items: [
    { id: 'usage', name: '用量统计', icon: Activity },
    { id: 'channels-ledger', name: '渠道用量', icon: BarChart3 },
    { id: 'channels-logs', name: '请求日志', icon: ScrollText },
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
export const navigationPages: Page[] = CORE_NAVIGATION.flatMap(group => group.items.flatMap(item => [item.id, ...(item.children ?? []).map(child => child.id)]))

type Origin = { x: number; y: number }

function useTheme() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
  const apply = (next: 'light' | 'dark') => {
    document.documentElement.dataset.theme = next
    try { localStorage.setItem('tks-theme', next) } catch { /* 存储不可用时仅本次会话生效 */ }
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

export const pageNames: Record<string, string> = Object.fromEntries(CORE_NAVIGATION.flatMap(group => group.items.flatMap(item => [[item.id, item.name] as const, ...(item.children ?? []).map(child => [child.id, child.name] as const)])))

export function pageLabel(page: Page): string {
  return pageNames[page] ?? ''
}

/** 顶栏面包屑：二级页返回 [父级名, 子页名]，顶级页返回 [页名]。 */
export function pageTrail(page: Page): string[] {
  for (const group of CORE_NAVIGATION) for (const item of group.items) {
    if (item.id === page) return [item.name]
    const child = item.children?.find(entry => entry.id === page)
    if (child) return [item.name, child.name]
  }
  return []
}

/** 页面所属的导航分组名（面包屑前缀用）；未知页面返回空串。 */
export function pageGroupLabel(page: Page): string {
  return CORE_NAVIGATION.find(group => group.items.some(item => item.id === page || item.children?.some(child => child.id === page)))?.label ?? ''
}

/**
 * 二级页与父级共用一个舞台键：切换子页不重挂载页面舞台。
 * 渠道模块在自己的嵌套根容器里换节，这样模块级状态（RPC 通道等）得以保留。
 */
export function pageScope(page: Page): Page {
  for (const group of CORE_NAVIGATION) for (const item of group.items) {
    if (item.id === page || item.children?.some(child => child.id === page)) return item.id
  }
  return page
}

/** 渠道二级页 → 渠道模块内部分节；父级 id（不带子页后缀）视作默认的账号池。 */
export type ChannelSection = 'accounts' | 'ledger' | 'logs'
export function channelSectionOf(page: Page): ChannelSection {
  switch (page) {
    case 'channels-ledger': return 'ledger'
    case 'channels-logs': return 'logs'
    default: return 'accounts'
  }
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
  // 分组目录（有二级页的父项）可折叠：点击父项只开合，不跳转。
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  // 从面包屑或其它入口跳到某个子页时，把所在分组自动展开，避免页面已切换而导航项被藏住。
  useEffect(() => {
    for (const group of CORE_NAVIGATION) for (const item of group.items) {
      if (item.children?.some(child => child.id === page)) {
        setCollapsed(prev => {
          if (!prev.has(item.id)) return prev
          const next = new Set(prev)
          next.delete(item.id)
          return next
        })
      }
    }
  }, [page])
  return <>
    <a className="console-brand" href="/" aria-label="词元驿站 首页">
      <BrandMark className="console-mark" size={30} />
      <span>词元驿站<small>{summary?.version ? `v${summary.version}` : ''}</small></span>
    </a>

    <nav className="console-nav" aria-label="管理导航" ref={navRef}>{groups.map(group => <div className="nav-group" key={group.label}>
      <span className="nav-group-label">{group.label}</span>
      {group.items.filter(item => item.id !== 'updates' || hasDesktopBridge()).map(item => {
        const children = item.children ?? []
        const childActive = children.some(child => child.id === page)
        const exact = page === item.id
        // 有二级页的父项是「目录」：点击只开合折叠，不跳转 —— 进入子页走
        // 子项或面包屑。无子页的项保持原跳转行为。
        const isGroup = children.length > 0
        const open = !collapsed.has(item.id)
        return <Fragment key={item.id}>
          <button className={`console-nav-item ${exact ? 'selected' : ''} ${childActive ? 'child-active' : ''}`}
            aria-current={exact ? 'page' : undefined}
            aria-expanded={isGroup ? open : undefined}
            onClick={() => {
              if (!isGroup) { host.navigate(item.id); return }
              setCollapsed(prev => {
                const next = new Set(prev)
                if (open) next.add(item.id); else next.delete(item.id)
                return next
              })
            }}>
            <span className="console-nav-indicator" aria-hidden="true" />
            <item.icon size={16} strokeWidth={1.7} /><span>{item.name}</span>
            {item.id === 'models' && <span className="count-badge">{summary?.catalog.length ?? '—'}</span>}
            {isGroup && <ChevronDown size={13} className="console-nav-chevron" aria-hidden="true" />}
          </button>
          {isGroup && <div className="console-nav-children" data-collapsed={!open || undefined}>
            <div className="console-nav-children-inner">
              {children.map(child => <button key={child.id}
                className={`console-nav-item console-nav-sub ${page === child.id ? 'selected' : ''}`}
                aria-current={page === child.id ? 'page' : undefined} onClick={() => host.navigate(child.id)}>
                <span className="console-nav-indicator" aria-hidden="true" />
                <span>{child.name}</span>
              </button>)}
            </div>
          </div>}
        </Fragment>
      })}
    </div>)}</nav>
  </>
}
export function Topbar({ page, host }: { page: Page; host: Host }) {
  const trail = pageTrail(page)
  const groupLabel = pageGroupLabel(page)
  const content = <><div className="console-breadcrumb">{groupLabel && <span>{groupLabel}</span>}{trail.map((label, index) => <Fragment key={label}>
    <ChevronRight size={13} />
    {index === trail.length - 1
      ? <strong key={page} className="console-breadcrumb-current">{label}</strong>
      : <span>{label}</span>}
  </Fragment>)}</div>
    <div className="console-topbar-actions"><ThemeToggle /><Button variant="ghost" aria-label="退出管理" title="退出管理" onClick={() => { void host.logout().catch(host.error) }}><LogOut size={15} /></Button></div></>
  // 桌面端：面包屑与主题/退出按钮挂进原生标题栏，与窗口三键同排 —— 单行布局，
  // 内容区从拖拽带下直接开始。浏览器端没有注入的标题栏，自己渲染 40px 顶栏。
  // 注意本组件必须无条件渲染（由这里决定挂载方式）；若外层按平台条件跳过，
  // 桌面端的 portal 就不存在了。
  const titlebar = document.getElementById('tks-titlebar')
  if (!titlebar) return <header className="topbar">{content}</header>
  let mount = titlebar.querySelector<HTMLElement>('#tks-tb-app')
  if (!mount) {
    mount = document.createElement('div')
    mount.id = 'tks-tb-app'
    titlebar.insertBefore(mount, titlebar.querySelector('.tks-tb-actions'))
  }
  return createPortal(content, mount)
}
