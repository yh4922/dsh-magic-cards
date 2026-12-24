/*
 * @Description: 界面共用的 Hook：按卡片 id 订阅仓库（条目、刷新中的忙碌标记）、浮层的焦点移入与还原、Tab 键在浮层内循环
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/hooks.js
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * 订阅一张卡片的最新条目。只有这张卡片的规格或运行时数据变了才重渲染
 * @param {{ subscribeCard: Function, getEntry: Function }} store
 * @param {string} id
 * @returns {{ card: any, runtime: any } | undefined} 卡片不存在（已被删除）时为 undefined
 */
export function useCardEntry (store, id) {
  const subscribe = useCallback(listener => store.subscribeCard(id, listener), [store, id])
  const getSnapshot = useCallback(() => store.getEntry(id), [store, id])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/**
 * 订阅一张卡片是不是正在「立即刷新」。卡片上的忙碌标记和菜单里「立即刷新」的禁用都看它
 * @param {{ subscribeCard: Function, isBusy?: (id: string) => boolean }} store
 * @param {string} id
 * @returns {boolean}
 */
export function useCardBusy (store, id) {
  const subscribe = useCallback(listener => store.subscribeCard(id, listener), [store, id])
  const getSnapshot = useCallback(() => store.isBusy?.(id) === true, [store, id])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

/**
 * 浮层打开时把焦点移进去，关闭后还给原来的元素。
 * 优先聚焦带 data-autofocus 的元素，其次是第一个可聚焦的控件，都没有就聚焦浮层自身
 * @param {{ current: HTMLElement | null }} ref 浮层根节点（需要 tabIndex={-1} 才能兜底聚焦）
 */
export function useOverlayFocus (ref) {
  useEffect(() => {
    const node = ref.current
    if (!node) return undefined
    let previous = null
    try { previous = document.activeElement } catch {}
    const target = node.querySelector('[data-autofocus]') || node.querySelector(FOCUSABLE) || node
    try { target.focus({ preventScroll: true }) } catch {}
    return () => {
      // 原来的元素可能已经不在页面上了（比如卡片被删除），这时不强行找替代，交给浏览器
      try {
        if (previous && previous !== document.body && previous.isConnected && typeof previous.focus === 'function') {
          previous.focus({ preventScroll: true })
        }
      } catch {}
    }
  }, [ref])
}

/**
 * 让 Tab 键在浮层内循环，不跑到被遮住的看板上。在浮层根节点的 onKeyDown 里调用
 * @param {{ key: string, shiftKey: boolean, preventDefault: () => void }} event
 * @param {HTMLElement | null} node 浮层根节点
 */
export function trapTab (event, node) {
  if (event.key !== 'Tab' || !node) return
  const items = [...node.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null || el === document.activeElement)
  if (items.length === 0) {
    event.preventDefault()
    return
  }
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement
  if (!node.contains(active)) {
    // 焦点不在浮层里（比如刚才聚焦的按钮被移除了）：拉回浮层
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus()
  } else if (event.shiftKey && (active === first || active === node)) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && active === last) {
    event.preventDefault()
    first.focus()
  }
}

/** 当前打开的浮层，后打开的在后面（设置抽屉上再弹确认框时，确认框在最上层） */
const overlayStack = []

/** 文档级的按键兜底：只处理没被浮层内部处理掉的 Esc 与 Tab */
function onDocumentKey (event) {
  const top = overlayStack[overlayStack.length - 1]
  if (!top || event.defaultPrevented) return
  if (event.key === 'Escape') {
    event.preventDefault()
    top.current.onEscape()
  } else if (event.key === 'Tab') {
    trapTab(event, top.current.ref.current)
  }
}

/**
 * 浮层的按键兜底。浮层自己的 onKeyDown 只在焦点位于浮层内部时才收得到事件；
 * 一旦焦点丢了（被聚焦的控件随操作消失、用户点了浮层外的空白），Esc 就关不掉、Tab 会跑到被遮住的看板上。
 * 这里在 document 上补一层：事件没被内部处理时，交给最上层的浮层
 * @param {{ current: HTMLElement | null }} ref 浮层根节点
 * @param {() => void} onEscape
 */
export function useOverlayKeys (ref, onEscape) {
  const latest = useRef({ ref, onEscape })
  latest.current = { ref, onEscape }
  useEffect(() => {
    overlayStack.push(latest)
    if (overlayStack.length === 1) document.addEventListener('keydown', onDocumentKey)
    return () => {
      const index = overlayStack.indexOf(latest)
      if (index !== -1) overlayStack.splice(index, 1)
      if (overlayStack.length === 0) document.removeEventListener('keydown', onDocumentKey)
    }
  }, [])
}
