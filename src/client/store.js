/*
 * @Description: 看板的外部状态仓库（配合 useSyncExternalStore）：卡片列表、加载与错误状态、当前筛选、示例卡片写入进度
 * @Author: Yohann
 * @Date: 2026-12-24 16:10:00
 * @FilePath: /src/client/store.js
 */
import { autoArrange } from '../shared/layout.js'
import { CARD_SOFT_LIMIT } from '../shared/limits.js'
import { sampleCards } from '../shared/samples.js'
import * as defaultApi from './api.js'

/** 筛选：全部（未隐藏的）/ 某个标签 / 已隐藏 */
export const FILTER_ALL = Object.freeze({ kind: 'all', tag: null })
export const FILTER_HIDDEN = Object.freeze({ kind: 'hidden', tag: null })

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * 把宿主返回的一项整理成固定形状，后面的渲染代码就不用到处判空
 * @param {unknown} entry
 * @returns {{ card: any, runtime: { data: object, status: object, history: object, pendingAuth: any[] } } | null} 不是合法卡片时返回 null
 */
export function normalizeEntry (entry) {
  if (!isObject(entry) || !isObject(entry.card) || typeof entry.card.id !== 'string') return null
  const runtime = isObject(entry.runtime) ? entry.runtime : {}
  return {
    card: entry.card,
    runtime: {
      data: isObject(runtime.data) ? runtime.data : {},
      status: isObject(runtime.status) ? runtime.status : {},
      history: isObject(runtime.history) ? runtime.history : {},
      pendingAuth: Array.isArray(runtime.pendingAuth) ? runtime.pendingAuth : []
    }
  }
}

/**
 * 整理 GET /cards 的结果
 * @param {unknown} data
 * @returns {{ list: Array<{ card: any, runtime: any }>, softLimit: number }}
 */
export function normalizeListData (data) {
  const source = isObject(data) ? data : {}
  const list = (Array.isArray(source.list) ? source.list : []).map(normalizeEntry).filter(Boolean)
  const softLimit = Number.isInteger(source.softLimit) && source.softLimit > 0 ? source.softLimit : CARD_SOFT_LIMIT
  return { list, softLimit }
}

/**
 * 筛选栏上的数字。标签只统计未隐藏的卡片，与「全部」的口径一致
 * @param {Array<{ card: any }>} list
 * @returns {{ visible: number, hidden: number, tags: Array<{ tag: string, count: number }> }} tags 按首次出现的顺序
 */
export function summarize (list) {
  const tags = new Map()
  let visible = 0
  let hidden = 0
  for (const { card } of list) {
    if (card.hidden === true) {
      hidden++
      continue
    }
    visible++
    for (const tag of Array.isArray(card.tags) ? card.tags : []) {
      if (typeof tag === 'string' && tag) tags.set(tag, (tags.get(tag) ?? 0) + 1)
    }
  }
  return { visible, hidden, tags: [...tags].map(([tag, count]) => ({ tag, count })) }
}

/**
 * 筛选指向的标签已经不存在时（比如刷新后那张卡片被删了）退回「全部」
 * @param {{ kind: string, tag: string | null }} filter
 * @param {Array<{ card: any }>} list
 * @returns {{ kind: 'all' | 'tag' | 'hidden', tag: string | null }}
 */
export function resolveFilter (filter, list) {
  if (filter?.kind === 'hidden') return FILTER_HIDDEN
  if (filter?.kind === 'tag' && summarize(list).tags.some(item => item.tag === filter.tag)) return { kind: 'tag', tag: filter.tag }
  return FILTER_ALL
}

/**
 * 当前筛选下要显示的卡片及其位置。
 * 「全部」按卡片保存的位置原样摆放；按标签或「已隐藏」只是临时视图，
 * 把选中的卡片重新紧凑排一遍（不保存），否则会留下被筛掉的卡片的空洞。
 * @param {Array<{ card: any, runtime: any }>} list
 * @param {{ kind: string, tag: string | null }} filter
 * @returns {Array<{ card: any, runtime: any, layout: { x: number, y: number, w: number, h: number } }>}
 */
export function selectEntries (list, filter) {
  const active = resolveFilter(filter, list)
  const picked = list.filter(({ card }) => {
    if (active.kind === 'hidden') return card.hidden === true
    if (card.hidden === true) return false
    return active.kind === 'all' || (Array.isArray(card.tags) && card.tags.includes(active.tag))
  })
  if (active.kind === 'all') return picked.map(entry => ({ ...entry, layout: { ...entry.card.layout } }))
  const arranged = autoArrange(picked.map(({ card }) => ({ ...card.layout, id: card.id, pinned: card.pinned === true })))
  return picked.map((entry, index) => {
    const { x, y, w, h } = arranged[index]
    return { ...entry, layout: { x, y, w, h } }
  })
}

/**
 * 把抛出的错误整理成可以放进状态里的普通对象
 * @param {unknown} err
 * @returns {{ message: string, kind: string, status: number, code: number | null }}
 */
export function toErrorState (err) {
  return {
    message: typeof err?.message === 'string' && err.message ? err.message : String(err),
    kind: typeof err?.kind === 'string' ? err.kind : 'unknown',
    status: typeof err?.status === 'number' ? err.status : 0,
    code: typeof err?.code === 'number' ? err.code : null
  }
}

/**
 * 创建看板状态仓库
 * @param {{ api?: { listCards: Function, createCard: Function }, initial?: object, samples?: () => object[] }} [options]
 * api 与 samples 可替换，便于测试；initial 用于注入初始状态（渲染测试不走网络）
 */
export function createBoardStore ({ api = defaultApi, initial, samples = sampleCards } = {}) {
  let state = {
    /** idle 尚未加载 / loading 首次加载中 / ready 已有数据 / error 加载失败 */
    status: 'idle',
    error: null,
    list: [],
    softLimit: CARD_SOFT_LIMIT,
    filter: FILTER_ALL,
    seed: { status: 'idle', done: 0, total: 0, error: null },
    ...initial
  }
  const listeners = new Set()
  // 只认最后一次发起的加载：连点「重试」时，慢的旧响应不能覆盖新的结果
  let loadSeq = 0

  const setState = patch => {
    state = { ...state, ...patch }
    for (const listener of [...listeners]) listener()
  }

  /**
   * 拉取全部卡片。已有数据时是静默刷新：失败只记录错误，不清空看板
   * @returns {Promise<boolean>} 是否成功
   */
  async function load () {
    const seq = ++loadSeq
    const hadData = state.status === 'ready'
    if (!hadData) setState({ status: 'loading', error: null })
    try {
      const { list, softLimit } = normalizeListData(await api.listCards())
      if (seq !== loadSeq) return false
      setState({ status: 'ready', error: null, list, softLimit, filter: resolveFilter(state.filter, list) })
      return true
    } catch (err) {
      if (seq !== loadSeq || err?.kind === 'aborted') return false
      setState(hadData ? { error: toErrorState(err) } : { status: 'error', error: toErrorState(err) })
      return false
    }
  }

  /**
   * 切换筛选
   * @param {{ kind: 'all' | 'tag' | 'hidden', tag?: string | null }} filter
   */
  function setFilter (filter) {
    setState({ filter: resolveFilter(filter, state.list) })
  }

  /**
   * 逐张写入示例卡片，完成（或中断）后刷新列表。
   * 一张一张写而不是并发：宿主为新卡片落位时依赖已有卡片，顺序写入结果才稳定；中途失败也能说清写到了第几张。
   * @returns {Promise<boolean>} 是否全部写入成功
   */
  async function seedSamples () {
    if (state.seed.status === 'running') return false
    const cards = samples()
    let done = 0
    setState({ seed: { status: 'running', done, total: cards.length, error: null } })
    let failure = null
    for (const card of cards) {
      try {
        await api.createCard(card)
        done++
        setState({ seed: { status: 'running', done, total: cards.length, error: null } })
      } catch (err) {
        failure = toErrorState(err)
        break
      }
    }
    setState({ seed: { status: failure ? 'error' : 'done', done, total: cards.length, error: failure } })
    await load()
    return failure === null
  }

  return {
    getState: () => state,
    subscribe (listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    load,
    setFilter,
    seedSamples
  }
}

/** 页面使用的仓库单例：主区页面被宿主卸载再挂载时，卡片列表和筛选不丢 */
export const boardStore = createBoardStore()
