/*
 * @Description: 轻提示：底部居中，文字最多折两行，可带一个操作按钮（如「撤销」），到时间自动消失；同时只显示一条
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/Toast.jsx
 */
import { useEffect } from 'react'

/**
 * 轻提示。内容放在仓库里，新的提示直接替换旧的
 * @param {{ store: { dismissToast: (id?: number) => void }, toast: { id: number, text: string, actionLabel?: string, onAction?: () => unknown, duration: number, error?: boolean } | null }} props
 * 停留多久由仓库定（带错误原因的更久）；这里只管显示：两行还放不下的截断，完整内容在 title 里
 */
export function Toast ({ store, toast }) {
  useEffect(() => {
    if (!toast) return undefined
    // 带上 id：这条提示的定时器到点时，不会把后来替换上来的新提示收掉
    const timer = setTimeout(() => store.dismissToast(toast.id), toast.duration)
    return () => clearTimeout(timer)
  }, [store, toast])
  if (!toast) return null
  return (
    <div className={toast.actionLabel ? 'mc-toast' : 'mc-toast plain'} role='status' aria-live='polite'>
      <span className='mc-ell' title={toast.text}>{toast.text}</span>
      {toast.actionLabel && <button type='button' onClick={() => toast.onAction?.()}>{toast.actionLabel}</button>}
    </div>
  )
}
