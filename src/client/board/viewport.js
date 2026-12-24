/*
 * @Description: 视口跟踪：用一个共享的 IntersectionObserver 记录哪些卡片在视口内，供卡片决定要不要渲染内容、供实时客户端上报
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/board/viewport.js
 */
import { useCallback, useSyncExternalStore } from 'react'
import { GRID_GAP, GRID_ROW_HEIGHT } from './geometry.js'

/** 视口上下各多算一行：刚要滚进来的卡片提前渲染，滚动时不会先看到一排空壳 */
const ROOT_MARGIN = `${GRID_ROW_HEIGHT + GRID_GAP}px 0px`

/**
 * 创建视口跟踪器。运行环境没有 IntersectionObserver（测试、很旧的内核）时所有卡片都算可见
 * @param {{ Observer?: any }} [options] Observer 供测试注入
 */
export function createViewTracker ({ Observer } = {}) {
  const Impl = Observer ?? (typeof IntersectionObserver === 'undefined' ? null : IntersectionObserver)
  const supported = Impl !== null
  /** @type {Map<Element, string>} */
  const elements = new Map()
  /** @type {Set<string>} */
  const visible = new Set()
  /** @type {Map<string, Set<() => void>>} */
  const listeners = new Map()
  let observer = null
  let root = null
  /** 视口内的卡片变化时的回调（实时客户端接在这里），随时可以换 */
  let onChange = null

  const notify = id => {
    const set = listeners.get(id)
    if (set) for (const listener of [...set]) listener()
  }
  const report = () => { try { onChange?.([...visible]) } catch {} }

  /** 观察器的回调：只处理状态真的变了的卡片 */
  function handle (entries) {
    let changed = false
    for (const entry of entries) {
      const id = elements.get(entry.target)
      if (id === undefined) continue
      const now = entry.isIntersecting === true
      if (now === visible.has(id)) continue
      if (now) visible.add(id)
      else visible.delete(id)
      changed = true
      notify(id)
    }
    if (changed) report()
  }

  /** 按当前的滚动容器重建观察器，并重新观察已登记的卡片 */
  function rebuild () {
    try { observer?.disconnect() } catch {}
    observer = null
    if (!supported) return
    try {
      observer = new Impl(handle, { root, rootMargin: ROOT_MARGIN })
      for (const el of elements.keys()) observer.observe(el)
    } catch {
      observer = null
    }
  }

  return {
    supported,
    /**
     * 设置滚动容器（观察器的 root）。卡片可能先于它登记，所以设置时会把已登记的卡片补上
     * @param {Element | null} el
     */
    setRoot (el) {
      if (el === root && observer !== null) return
      root = el ?? null
      rebuild()
    },
    /**
     * 登记一张卡片的根节点
     * @param {string} id
     * @param {Element} el
     * @returns {() => void} 取消登记
     */
    observe (id, el) {
      elements.set(el, id)
      if (observer === null) {
        // 第一张卡片登记时才建观察器；rebuild 会把已登记的节点（包括这一个）都观察上
        if (supported) rebuild()
      } else {
        try { observer.observe(el) } catch {}
      }
      return () => {
        elements.delete(el)
        try { observer?.unobserve(el) } catch {}
        // 同一张卡片换了根节点（出错后重新渲染）时新节点已经登记，不能把它的可见状态清掉
        if ([...elements.values()].includes(id)) return
        if (visible.delete(id)) {
          notify(id)
          report()
        }
      }
    },
    /**
     * 这张卡片是否在视口内
     * @param {string} id
     * @returns {boolean}
     */
    isVisible: id => !supported || visible.has(id),
    /**
     * 订阅一张卡片的可见性变化
     * @param {string} id
     * @param {() => void} listener
     * @returns {() => void}
     */
    subscribe (id, listener) {
      let set = listeners.get(id)
      if (!set) listeners.set(id, (set = new Set()))
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0 && listeners.get(id) === set) listeners.delete(id)
      }
    },
    /** 当前在视口内的卡片 id */
    ids: () => [...visible],
    /**
     * 设置「视口内的卡片变了」的回调
     * @param {((ids: string[]) => void) | null} callback
     */
    setOnChange (callback) {
      onChange = callback ?? null
    },
    /** 停止观察（看板卸载）。登记信息保留，再次 setRoot 时恢复 */
    disconnect () {
      try { observer?.disconnect() } catch {}
      observer = null
      root = null
    }
  }
}

const alwaysVisible = () => true
const noopSubscribe = () => () => {}

/**
 * 这张卡片是否在视口内。没有跟踪器（单独渲染一张卡片、服务端渲染）时恒为可见
 * @param {ReturnType<typeof createViewTracker> | undefined} tracker
 * @param {string} id
 * @returns {boolean}
 */
export function useInView (tracker, id) {
  const subscribe = useCallback(listener => (tracker ? tracker.subscribe(id, listener) : noopSubscribe()), [tracker, id])
  const getSnapshot = useCallback(() => (tracker ? tracker.isVisible(id) : true), [tracker, id])
  return useSyncExternalStore(subscribe, getSnapshot, alwaysVisible)
}
