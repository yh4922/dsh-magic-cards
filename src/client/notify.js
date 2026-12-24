/*
 * @Description: 通知仓库（应用级，与看板仓库解耦）：通知列表、未读数、已读操作；看板卸载后仍随实时连接更新，侧栏角标与通知弹层共用
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/client/notify.js
 */
import * as defaultApi from './api.js'

/** 页面上最多保留的通知条数，与宿主保留的条数一致 */
export const NOTIFY_KEEP = 200
/** 角标上最多显示到多少，再多写成「99+」 */
export const BADGE_MAX = 99

export const NOTIFY_LEVELS = Object.freeze(['info', 'ok', 'warn', 'err'])

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' ? value : (typeof value === 'number' && Number.isFinite(value) ? String(value) : ''))

/**
 * 把宿主给的一条通知整理成固定形状。标题、正文都只当纯文本用
 * @param {unknown} raw
 * @returns {{ id: string, at: number | null, cardId: string | null, cardTitle: string, title: string, body: string, level: 'info' | 'ok' | 'warn' | 'err', read: boolean } | null} 没有 id 时返回 null
 */
export function normalizeNotification (raw) {
  if (!isObject(raw)) return null
  const id = text(raw.id)
  if (id === '') return null
  let at = null
  if (typeof raw.at === 'number' && Number.isFinite(raw.at)) at = raw.at
  else if (typeof raw.at === 'string' && Number.isFinite(Date.parse(raw.at))) at = Date.parse(raw.at)
  return {
    id,
    at,
    cardId: text(raw.cardId) || null,
    cardTitle: text(raw.cardTitle),
    title: text(raw.title),
    body: text(raw.body),
    level: NOTIFY_LEVELS.includes(raw.level) ? raw.level : 'info',
    read: raw.read === true
  }
}

/**
 * 整理未读数：只认非负整数
 * @param {unknown} value
 * @returns {number | null} 不合法时返回 null，由调用方自己数
 */
export function toUnread (value) {
  return Number.isInteger(value) && value >= 0 ? value : null
}

/**
 * 角标上的文字
 * @param {unknown} unread
 * @returns {string} 没有未读时为空串（不显示角标），超过 99 写成「99+」
 */
export function badgeText (unread) {
  const count = toUnread(unread) ?? 0
  if (count === 0) return ''
  return count > BADGE_MAX ? `${BADGE_MAX}+` : String(count)
}

/**
 * 按时间倒序排列（新的在前）；时间相同或缺失时保持原来的先后
 * @param {Array<{ at: number | null }>} list
 * @returns {any[]} 新数组
 */
export function sortNotifications (list) {
  return list
    .map((item, index) => ({ item, index }))
    .sort((a, b) => ((b.item.at ?? -Infinity) - (a.item.at ?? -Infinity)) || (a.index - b.index))
    .map(entry => entry.item)
}

/** 页面是否在前台；拿不到 document 时按可见处理 */
function defaultPageVisible () {
  try {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  } catch {
    return true
  }
}

/** 监听页面可见性变化，返回取消监听的函数 */
function defaultWatchVisibility (listener) {
  try {
    document.addEventListener('visibilitychange', listener)
    return () => { try { document.removeEventListener('visibilitychange', listener) } catch {} }
  } catch {
    return () => {}
  }
}

/**
 * 创建通知仓库
 * @param {{ api?: { listNotifications: Function, markNotificationsRead: Function }, isPageVisible?: () => boolean, watchVisibility?: (listener: () => void) => () => void }} [options]
 * api 与可见性探测可替换，便于测试
 */
export function createNotifyStore ({ api = defaultApi, isPageVisible = defaultPageVisible, watchVisibility = defaultWatchVisibility } = {}) {
  let state = {
    /** idle 还没拉过列表 / loading 首次拉取中 / ready 已有列表 / error 拉取失败 */
    status: 'idle',
    error: null,
    /** @type {ReturnType<typeof normalizeNotification>[]} */
    list: [],
    unread: 0
  }
  const listeners = new Set()
  /** 新通知到达时要告知的对象（看板用它弹轻提示） */
  const arrivals = new Set()
  // 只认最后一次发起的拉取：慢的旧响应不能覆盖新的结果
  let loadSeq = 0
  /** 页面在后台期间攒下的变化，回到前台再通知订阅者 */
  let dirty = false
  let offVisibility = null
  /**
   * 本地已经标为已读、宿主还没在列表里确认的通知。
   * 标已读是乐观更新：这之前发出的拉取请求晚一步回来时带的还是「未读」，不能让它把刚点掉的未读标记又变回来
   */
  const localRead = new Set()

  const countUnread = list => list.reduce((sum, item) => sum + (item.read ? 0 : 1), 0)

  /** 把拉到的列表与本地刚标的已读对齐：宿主已经确认的从名单里去掉，还没确认的按已读算 */
  function reconcile (list, unread) {
    if (localRead.size === 0) return { list, unread }
    let fixed = 0
    const next = list.map(item => {
      if (!localRead.has(item.id)) return item
      if (item.read) {
        localRead.delete(item.id)
        return item
      }
      fixed++
      return { ...item, read: true }
    })
    return { list: next, unread: Math.max(0, unread - fixed) }
  }

  function flush () {
    dirty = false
    for (const listener of [...listeners]) listener()
  }

  /** 页面在后台时只记账不通知：角标、弹层都不必在看不见的时候重渲染 */
  function emit () {
    if (listeners.size === 0) return
    if (isPageVisible()) flush()
    else dirty = true
  }

  const setState = patch => {
    state = { ...state, ...patch }
    emit()
  }

  function onVisibility () {
    if (dirty && isPageVisible()) flush()
  }

  /**
   * 拉取通知列表。已有列表时是静默刷新：失败只记录错误，不清空已有的内容
   * @returns {Promise<boolean>} 是否成功
   */
  async function load () {
    const seq = ++loadSeq
    const hadData = state.status === 'ready'
    if (!hadData) setState({ status: 'loading', error: null })
    try {
      const data = await api.listNotifications()
      if (seq !== loadSeq) return false
      const list = sortNotifications((Array.isArray(data?.list) ? data.list : []).map(normalizeNotification).filter(Boolean)).slice(0, NOTIFY_KEEP)
      setState({ status: 'ready', error: null, ...reconcile(list, toUnread(data?.unread) ?? countUnread(list)) })
      return true
    } catch (err) {
      if (seq !== loadSeq) return false
      const error = { message: typeof err?.message === 'string' && err.message ? err.message : String(err), kind: typeof err?.kind === 'string' ? err.kind : 'unknown', status: typeof err?.status === 'number' ? err.status : 0 }
      // 没拉到过列表时，推送攒下的几条仍然留着：未读数与角标不受这次失败影响
      setState(hadData ? { error } : { status: 'error', error })
      return false
    }
  }

  /**
   * 合并一条 notify.new 推送
   * @param {unknown} raw 通知
   * @param {unknown} [unread] 宿主给的未读总数；没给就自己数
   * @returns {boolean} 是否是一条新的通知
   */
  function applyNew (raw, unread) {
    const item = normalizeNotification(raw)
    if (!item) {
      // 通知本身不认识，但未读数是可信的，角标照样更新
      const count = toUnread(unread)
      if (count !== null && count !== state.unread) setState({ unread: count })
      return false
    }
    const known = state.list.some(entry => entry.id === item.id)
    const list = sortNotifications([item, ...state.list.filter(entry => entry.id !== item.id)]).slice(0, NOTIFY_KEEP)
    // 还没拉过完整列表时本地数不准，只能在原来的基础上加一
    const fallback = state.status === 'ready' ? countUnread(list) : state.unread + (known || item.read ? 0 : 1)
    setState({ list, unread: toUnread(unread) ?? fallback })
    if (!known) {
      for (const listener of [...arrivals]) {
        try { listener(item) } catch {}
      }
    }
    return !known
  }

  /**
   * 合并一条 notify.state 推送（别处标了已读、清空了通知）
   * @param {unknown} unread
   */
  function applyState (unread) {
    const count = toUnread(unread)
    if (count === null) return
    if (count === 0) {
      if (state.unread === 0 && state.list.every(item => item.read)) return
      setState({ unread: 0, list: state.list.map(item => (item.read ? item : { ...item, read: true })) })
      return
    }
    const mismatch = state.status === 'ready' && countUnread(state.list) !== count
    if (count !== state.unread) setState({ unread: count })
    // 未读数对不上说明哪几条已读是在别处变的，这里分不出来，重新拉一次
    if (mismatch) load().catch(() => {})
  }

  /** 提交已读；失败时重新拉一次，把乐观改掉的状态对回来 */
  async function submitRead (body, ids) {
    // 名单里的 id 要等某次拉取确认后才去掉；早就挤出列表的通知不会再被确认，攒多了整个清掉
    if (localRead.size > NOTIFY_KEEP * 2) localRead.clear()
    for (const id of ids) localRead.add(id)
    try {
      const data = await api.markNotificationsRead(body)
      const count = toUnread(data?.unread)
      if (count !== null && count !== state.unread) setState({ unread: count })
      return true
    } catch {
      for (const id of ids) localRead.delete(id)
      await load()
      return false
    }
  }

  /**
   * 把几条通知标为已读（乐观更新）
   * @param {string[]} ids
   * @returns {Promise<boolean>} 没有需要标的条目时直接返回 true
   */
  function markRead (ids) {
    const targets = new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string'))
    const hit = state.list.filter(item => targets.has(item.id) && !item.read)
    if (hit.length === 0) return Promise.resolve(true)
    setState({
      list: state.list.map(item => (targets.has(item.id) && !item.read ? { ...item, read: true } : item)),
      unread: Math.max(0, state.unread - hit.length)
    })
    const hitIds = hit.map(item => item.id)
    return submitRead({ ids: hitIds }, hitIds)
  }

  /**
   * 全部标为已读（乐观更新）
   * @returns {Promise<boolean>}
   */
  function markAllRead () {
    if (state.unread === 0 && state.list.every(item => item.read)) return Promise.resolve(true)
    const ids = state.list.filter(item => !item.read).map(item => item.id)
    setState({ unread: 0, list: state.list.map(item => (item.read ? item : { ...item, read: true })) })
    return submitRead({ all: true }, ids)
  }

  return {
    getState: () => state,
    /**
     * 订阅仓库变化。页面在后台时变化会攒着，回到前台再一次性通知
     * @param {() => void} listener
     * @returns {() => void} 取消订阅
     */
    subscribe (listener) {
      if (listeners.size === 0) offVisibility = watchVisibility(onVisibility)
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          try { offVisibility?.() } catch {}
          offVisibility = null
        }
      }
    },
    /** 未读数（给角标用的快照，数字不变就不会重渲染） */
    getUnread: () => state.unread,
    /**
     * 新通知到达时回调（不含拉列表拿到的旧通知）
     * @param {(item: ReturnType<typeof normalizeNotification>) => void} listener
     * @returns {() => void} 取消订阅
     */
    onArrival (listener) {
      arrivals.add(listener)
      return () => arrivals.delete(listener)
    },
    load,
    applyNew,
    applyState,
    markRead,
    markAllRead
  }
}

/** 页面使用的通知仓库单例：看板卸载后仍然存活，侧栏角标一直订阅着它 */
export const notifyStore = createNotifyStore()
