import { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Check, CircleAlert, X } from 'lucide-react'
import { Button } from './ui'
import './feedback.css'

type Tone = 'success' | 'error'
interface ToastInput {
  title: string
  detail?: string
  tone?: Tone
  action?: { label: string; onClick(): void }
}
interface ToastItem extends ToastInput { id: number; tone: Tone }

const SUCCESS_LIFETIME = 3200
/** 错误提示停留更久，但带「重试」这类操作时要一直留着等用户处理 */
const ERROR_LIFETIME = 9000
const MAX_TOASTS = 4
const items: ToastItem[] = []
const listeners = new Set<() => void>()
let sequence = 0
let snapshot: ToastItem[] = []

const publish = () => {
  snapshot = items.slice()
  for (const listener of listeners) listener()
}

export const dismissToast = (id: number) => {
  const index = items.findIndex(item => item.id === id)
  if (index < 0) return
  items.splice(index, 1)
  publish()
}

/** 会话结束时清空待展示的提示：它们属于上一个会话，重新登录后再弹出来只会让人困惑 */
export const clearToasts = () => {
  if (!items.length) return
  items.length = 0
  publish()
}

const pushToast = (input: ToastInput) => {
  const tone = input.tone ?? 'success'
  if (items.some(item => item.tone === tone && item.title === input.title && item.detail === input.detail)) return
  const item: ToastItem = { ...input, tone, id: ++sequence }
  items.push(item)
  while (items.length > MAX_TOASTS) items.shift()
  publish()
  if (tone === 'success') window.setTimeout(() => dismissToast(item.id), SUCCESS_LIFETIME)
  else if (!item.action) window.setTimeout(() => dismissToast(item.id), ERROR_LIFETIME)
}

export const showSuccess = (title: string, detail?: string) => pushToast({ title, detail })
export const showError = (title: string, detail?: string, action?: ToastInput['action']) => pushToast({ title, detail, tone: 'error', action })

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const getSnapshot = () => snapshot

/**
 * 模态对话框打开时，页面其余内容是 inert 的：普通定位或 popover 都会被弹窗
 * 拦截指针事件。因此把浮层直接挂到最上层弹窗内部，保证既能看见也能点关闭。
 */
function useOverlayTarget() {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const resolve = () => {
      const open = document.querySelectorAll<HTMLDialogElement>('dialog.wb-dialog[open]')
      setTarget(open[open.length - 1] ?? null)
    }
    resolve()
    const observer = new MutationObserver(resolve)
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] })
    return () => observer.disconnect()
  }, [])
  return target
}

export function ToastHost() {
  const toasts = useSyncExternalStore(subscribe, getSnapshot)
  const target = useOverlayTarget()
  if (toasts.length === 0) return null
  return createPortal(
    <div className="fb-toasts" aria-label="操作提示">
      {toasts.map(item => <article className={`fb-toast fb-toast-${item.tone}`} key={item.id} role="status" aria-live="polite">
        <span className="fb-toast-icon" aria-hidden="true">{item.tone === 'success' ? <Check size={15} /> : <CircleAlert size={16} />}</span>
        <div className="fb-toast-body">
          <strong>{item.title}</strong>
          {item.detail && <p>{item.detail}</p>}
          {item.action && <Button variant="outline" size="sm" onClick={() => { item.action?.onClick(); dismissToast(item.id) }}>{item.action.label}</Button>}
        </div>
        <button type="button" className="fb-toast-close" aria-label="关闭提示" title="关闭提示" onClick={() => dismissToast(item.id)}><X size={14} /></button>
      </article>)}
    </div>,
    target ?? document.body,
  )
}