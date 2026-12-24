/*
 * @Description: 全局秒表：所有需要「当前时间」的组件共用一个定时器，没人订阅或页面不可见时停表
 * @Author: Yohann
 * @Date: 2026-12-24 16:05:00
 * @FilePath: /src/client/time.js
 */
import { useSyncExternalStore } from 'react'

const TICK_MS = 1000
const listeners = new Set()
let current = Date.now()
let timer = null

/** 页面是否在前台。拿不到 document（测试环境）时按可见处理 */
function isVisible () {
  try {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  } catch {
    return true
  }
}

/** 更新当前时间并通知订阅者 */
function tick () {
  current = Date.now()
  for (const listener of [...listeners]) listener()
}

/** 按「有订阅者且页面可见」决定定时器的启停，保证看板不在前台时不空转 */
function sync () {
  const shouldRun = listeners.size > 0 && isVisible()
  if (shouldRun && timer === null) {
    timer = setInterval(tick, TICK_MS)
  } else if (!shouldRun && timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

/** 页面切回前台时先补一次，免得界面停在离开时的时间上等下一秒 */
function onVisibilityChange () {
  sync()
  if (isVisible() && listeners.size > 0) tick()
}

/**
 * 订阅秒表
 * @param {() => void} listener
 * @returns {() => void} 取消订阅
 */
export function subscribeClock (listener) {
  if (listeners.size === 0) {
    // 停表期间 current 是旧值，重新有人订阅时先校准
    current = Date.now()
    try { document.addEventListener('visibilitychange', onVisibilityChange) } catch {}
  }
  listeners.add(listener)
  sync()
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      try { document.removeEventListener('visibilitychange', onVisibilityChange) } catch {}
    }
    sync()
  }
}

/**
 * 订阅由当前时间算出来的一个值，只在这个值变化时重渲染。
 * 比如「3 分钟前」这样的文案一分钟才变一次，用它就不会跟着秒表每秒重渲染。
 * @template T
 * @param {(now: number) => T} select 必须返回原始值（字符串、数字），否则每次都被当成变化
 * @returns {T}
 */
export function useClock (select) {
  const getSnapshot = () => select(current)
  // 第三个参数是服务端渲染用的快照（渲染测试会走到）
  return useSyncExternalStore(subscribeClock, getSnapshot, getSnapshot)
}

/**
 * 当前时间，精确到秒
 * @returns {number} 毫秒时间戳
 */
export function useNow () {
  return useClock(now => Math.floor(now / TICK_MS) * TICK_MS)
}
