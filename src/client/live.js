/*
 * @Description: 实时客户端：WebSocket 协议处理（纯逻辑）、断线退避重连、心跳、上报页面可见性与视口内的卡片（看板与各个右侧栏面板取并集）；没有任何界面显示时只收通知
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/live.js
 */
import { HISTORY_DEFAULT, HISTORY_MAX } from '../shared/limits.js'
import { API_BASE } from './api.js'

export const WS_PATH = `${API_BASE}/ws`
/** 心跳间隔：宿主与中间代理通常在 30–60 秒无数据后断开空闲连接 */
export const PING_INTERVAL_MS = 25000
/** 视口内卡片变化后等这么久再上报，滚动过程中不会每一帧都发 */
export const VIEW_DEBOUNCE_MS = 300
export const BACKOFF_BASE_MS = 1000
export const BACKOFF_MAX_MS = 30000
/** 实时连接连不上的时候，每隔这么久重新拉一次列表：宿主不支持升级路由或装不上 ws 包时，看板仍然会更新，只是慢一些 */
export const POLL_FALLBACK_MS = 30000

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * 第 attempt 次重连前等多久：1 秒起每次翻倍，封顶 30 秒
 * @param {number} attempt 从 0 开始
 * @returns {number} 毫秒
 */
export function backoffDelay (attempt) {
  const n = Number.isInteger(attempt) && attempt > 0 ? Math.min(attempt, 16) : 0
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** n)
}

/**
 * 解析一个文本帧
 * @param {unknown} raw
 * @returns {{ type: string, [key: string]: any } | null} 不是带 type 的 JSON 对象时返回 null
 */
export function parseFrame (raw) {
  if (typeof raw !== 'string') return null
  try {
    const frame = JSON.parse(raw)
    return isObject(frame) && typeof frame.type === 'string' ? frame : null
  } catch {
    return null
  }
}

/**
 * 某条历史序列在页面上保留多少个点：取卡片规格里该数据源的 history.max，没写就用默认值
 * @param {any} card
 * @param {string} key 形如「数据源id.字段」
 * @returns {number}
 */
export function historyLimit (card, key) {
  const sourceId = String(key).split('.')[0]
  const sources = Array.isArray(card?.sources) ? card.sources : []
  const source = sources.find(item => isObject(item) && item.id === sourceId)
  const max = source?.history?.max
  return Number.isInteger(max) && max >= 1 ? Math.min(max, HISTORY_MAX) : HISTORY_DEFAULT
}

/**
 * 把推送里新增的点追加到本地历史，超出上限时丢掉最旧的
 * @param {Record<string, Array<[number, number]>>} history 本地历史
 * @param {unknown} added 推送里的 history：{ ['数据源id.字段']: [时间戳, 数值] }，每条序列只带一个点
 * @param {(key: string) => number} limitOf
 * @returns {Record<string, Array<[number, number]>>} 没有可追加的点时原样返回入参
 */
export function appendHistory (history, added, limitOf) {
  if (!isObject(added)) return history
  let out = history
  for (const key of Object.keys(added)) {
    const point = added[key]
    if (!Array.isArray(point) || point.length < 2) continue
    const [at, value] = point
    if (typeof at !== 'number' || !Number.isFinite(at) || typeof value !== 'number' || !Number.isFinite(value)) continue
    const series = Array.isArray(out[key]) ? out[key] : []
    const last = series[series.length - 1]
    // 重连后的基线里可能已经有这个点了，时间戳相同就覆盖而不是重复追加
    const next = Array.isArray(last) && last[0] === at ? [...series.slice(0, -1), [at, value]] : [...series, [at, value]]
    const limit = Math.max(1, limitOf(key))
    out = { ...out, [key]: next.length > limit ? next.slice(next.length - limit) : next }
  }
  return out
}

/**
 * 把一条 card.data 推送合并进卡片的运行时数据
 * @param {{ card: any, runtime: { data: object, status: object, history: object, pendingAuth: any[] } }} entry
 * @param {{ sourceId?: string, data?: unknown, status?: unknown, history?: unknown }} frame
 * @returns {{ card: any, runtime: any }} 新对象；推送里没有任何可用内容时原样返回入参
 */
export function applyCardData (entry, frame) {
  const runtime = entry.runtime
  let { data, status } = runtime
  if (typeof frame.sourceId === 'string' && frame.sourceId) {
    // 抓取失败的推送不带 data：保留上一次成功的数据，卡片继续显示旧值并由 status 标出失败
    if (Object.hasOwn(frame, 'data') && frame.data !== undefined) data = { ...data, [frame.sourceId]: frame.data }
    if (isObject(frame.status)) status = { ...status, [frame.sourceId]: frame.status }
  }
  const history = appendHistory(runtime.history, frame.history, key => historyLimit(entry.card, key))
  if (data === runtime.data && status === runtime.status && history === runtime.history) return entry
  return { ...entry, runtime: { ...runtime, data, status, history } }
}

/**
 * 处理服务端发来的一帧（收到帧 → 状态变更），不碰 DOM 和网络
 * @param {unknown} frame parseFrame 的结果
 * @param {{ store: { applyCardData: Function, setLive: Function }, reload: () => unknown, notify?: { applyNew: Function, applyState: Function } | null, now?: () => number }} env
 * reload 重新拉取卡片列表（仓库在合并时会保留本地正在拖拽的布局）；notify 是通知仓库，没给时通知类的帧只认不处理
 * @returns {string | null} 处理了的帧类型；不认识的帧返回 null
 */
export function handleFrame (frame, { store, reload, notify = null, now = Date.now }) {
  if (!isObject(frame)) return null
  switch (frame.type) {
    case 'hello':
      store.setLive({
        clientId: typeof frame.clientId === 'string' ? frame.clientId : null,
        // 本机与宿主的时钟差，以后显示「多久之前」需要校准时用
        clockOffset: typeof frame.serverTime === 'number' && Number.isFinite(frame.serverTime) ? frame.serverTime - now() : 0
      })
      return 'hello'
    case 'card.data':
      if (typeof frame.id === 'string') store.applyCardData(frame)
      return 'card.data'
    case 'cards.changed':
      reload()
      return 'cards.changed'
    case 'notify.new':
      notify?.applyNew(frame.item, frame.unread)
      return 'notify.new'
    case 'notify.state':
      notify?.applyState(frame.unread)
      return 'notify.state'
    case 'pong':
      return 'pong'
    default:
      return null
  }
}

/**
 * 宿主注入的真实服务地址（桌面版才有；网页版没有）。只给 WebSocket 用：
 * 桌面版的页面由自定义协议提供，自定义协议不能升级成 WebSocket，必须连这个地址；
 * 而 HTTP 请求必须继续用页面同源的相对地址，直连这个地址拿不到登录凭据。
 * @returns {string | undefined}
 */
export function hostStreamBaseUrl () {
  try {
    const base = globalThis.__DSH_TRANSPORT__?.streamBaseUrl
    return typeof base === 'string' && base !== '' ? base : undefined
  } catch {
    return undefined
  }
}

/**
 * 实时接口的地址：优先用宿主给的真实服务地址，否则与页面同源；协议跟随所取地址（https 用 wss）
 * @param {{ protocol?: string, host?: string }} [loc] 缺省取 window.location
 * @param {string} [streamBaseUrl] 缺省取宿主注入的地址；传空串表示不使用
 * @returns {string | null} 拿不到页面地址时返回 null
 */
export function liveUrl (loc, streamBaseUrl = hostStreamBaseUrl()) {
  let source = loc
  if (streamBaseUrl) {
    // 地址不合法就退回页面地址
    try { source = new URL(streamBaseUrl) } catch {}
  }
  if (!source) {
    try { source = window.location } catch {}
  }
  if (!source || typeof source.host !== 'string' || !source.host) return null
  const secure = source.protocol === 'https:' || source.protocol === 'wss:'
  return `${secure ? 'wss:' : 'ws:'}//${source.host}${WS_PATH}`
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

/** 整理要上报的卡片 id：去重并排序，顺序不同但内容相同的两次不重复上报 */
function normalizeIds (ids) {
  return [...new Set([...(ids ?? [])].filter(id => typeof id === 'string'))].sort()
}

/**
 * 几处界面（看板、各个右侧栏面板）各自视口内的卡片合成一份上报：取并集，去重并排序
 * @param {Iterable<Iterable<string> | null | undefined>} lists
 * @returns {string[]}
 */
export function mergeViewIds (lists) {
  const all = []
  for (const list of lists ?? []) for (const id of list ?? []) all.push(id)
  return normalizeIds(all)
}

const sameIds = (a, b) => a.length === b.length && a.every((id, index) => id === b[index])

/**
 * 创建实时连接。定时器、WebSocket 与可见性探测都可注入，测试里不需要真实的网络和时钟
 * @param {{ store: { applyCardData: Function, setLive: Function, load: Function }, notify?: { applyNew: Function, applyState: Function, load: Function } | null, boardShown?: boolean, url?: string | null, WebSocketImpl?: any, timers?: { setTimeout: Function, clearTimeout: Function, setInterval: Function, clearInterval: Function }, isPageVisible?: () => boolean, watchVisibility?: (listener: () => void) => () => void }} options
 * notify 是通知仓库（可不给）；boardShown 是看板此刻是否显示着，缺省为真。
 * 应用级的连接以 boardShown: false 创建：连着但上报不可见、不订阅任何卡片，只收通知；看板挂载后用 setBoardShown 切换，
 * 右侧栏面板显示时用 setScope 把自己视口内的卡片并进来
 */
export function createLiveClient ({ store, notify = null, boardShown = true, url, WebSocketImpl, timers, isPageVisible = defaultPageVisible, watchVisibility = defaultWatchVisibility }) {
  const clock = timers ?? {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: id => clearTimeout(id),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: id => clearInterval(id)
  }
  let socket = null
  let running = false
  let everConnected = false
  let attempt = 0
  let retryTimer = null
  let pingTimer = null
  let viewTimer = null
  let pollTimer = null
  let offVisibility = null
  /** 看板视口内的卡片 */
  let boardIds = []
  /** 看板是否显示着 */
  let boardOn = boardShown !== false
  /** 看板之外正显示着的界面（右侧栏面板）：名字 → 它视口内的卡片。不显示的不在表里 */
  const scopes = new Map()
  /** 上一次成功发出的 view 内容，用来跳过没有变化的上报 */
  let lastView = null

  const isOpen = () => socket !== null && socket.readyState === 1
  /** 有没有界面正显示着卡片：都不显示时不拉卡片列表、不上报视口，宿主也就不会往这条连接推卡片数据 */
  const isShown = () => boardOn || scopes.size > 0
  /** 要上报的卡片：看板与各面板视口内的并集，同一张卡片两边都在看也只报一次 */
  const viewIds = () => mergeViewIds([boardOn ? boardIds : [], ...scopes.values()])
  /** 重新拉卡片列表；没有界面显示时不拉（看板和面板每次挂载都会自己拉一次） */
  const reloadCards = () => { if (isShown()) Promise.resolve(store.load()).catch(() => {}) }
  /** 重新拉通知：断线期间的通知推送都丢了，要靠它把未读数对回来 */
  const reloadNotify = () => { if (notify) Promise.resolve(notify.load()).catch(() => {}) }

  /** 发一帧；连接没开着时丢弃并返回 false */
  function send (frame) {
    if (!isOpen()) return false
    try {
      socket.send(JSON.stringify(frame))
      return true
    } catch {
      return false
    }
  }

  /** 立刻上报当前的可见性与视口内的卡片 */
  function flushView () {
    if (viewTimer !== null) {
      clock.clearTimeout(viewTimer)
      viewTimer = null
    }
    const frame = { type: 'view', visible: running && isShown() && isPageVisible(), ids: viewIds() }
    const key = JSON.stringify(frame)
    if (key === lastView) return
    if (send(frame)) lastView = key
  }

  /** 防抖后上报 */
  function scheduleView () {
    if (viewTimer !== null) clock.clearTimeout(viewTimer)
    viewTimer = clock.setTimeout(() => {
      viewTimer = null
      flushView()
    }, VIEW_DEBOUNCE_MS)
  }

  function stopPing () {
    if (pingTimer !== null) {
      clock.clearInterval(pingTimer)
      pingTimer = null
    }
  }

  /** 连接断开（或根本没连上）后安排下一次重连 */
  function scheduleRetry () {
    stopPing()
    socket = null
    lastView = null
    if (!running || retryTimer !== null) return
    store.setLive({ status: everConnected ? 'reconnecting' : 'connecting' })
    const delay = backoffDelay(attempt++)
    retryTimer = clock.setTimeout(() => {
      retryTimer = null
      connect()
    }, delay)
  }

  function connect () {
    if (!running || socket !== null) return
    const target = url ?? liveUrl()
    const Impl = WebSocketImpl ?? (typeof WebSocket === 'undefined' ? null : WebSocket)
    // 没有地址或运行环境不支持 WebSocket：停在「未连接」，不反复重试
    if (!target || !Impl) {
      store.setLive({ status: 'offline' })
      return
    }
    let ws
    try {
      ws = new Impl(target)
    } catch {
      scheduleRetry()
      return
    }
    socket = ws
    ws.onopen = () => {
      if (socket !== ws) return
      attempt = 0
      store.setLive({ status: 'connected' })
      stopPing()
      pingTimer = clock.setInterval(() => send({ type: 'ping' }), PING_INTERVAL_MS)
      flushView()
      // 断线期间的推送都丢了，重连成功后重新拉一次列表作为基线
      if (everConnected) {
        reloadCards()
        reloadNotify()
      }
      everConnected = true
    }
    ws.onmessage = event => {
      if (socket !== ws) return
      try {
        handleFrame(parseFrame(event?.data), { store, notify, reload: reloadCards })
      } catch (err) {
        // 一帧处理失败不能让连接的回调抛出去，否则后面的推送都收不到
        try { console.error('[magic-cards] live frame failed:', err) } catch {}
      }
    }
    // 连接失败时浏览器先触发 error 再触发 close，重连统一放在 close 里做，避免排两次
    ws.onerror = () => {}
    ws.onclose = () => {
      if (socket !== ws) return
      scheduleRetry()
    }
  }

  return {
    /** 建立连接并开始上报（插件加载后调用一次；重复调用无效） */
    start () {
      if (running) return
      running = true
      attempt = 0
      store.setLive({ status: 'connecting' })
      offVisibility = watchVisibility(scheduleView)
      // 兜底轮询：只在连接没开着、页面又在前台时才真的去拉
      pollTimer = clock.setInterval(() => {
        if (isOpen() || !isPageVisible()) return
        reloadCards()
        reloadNotify()
      }, POLL_FALLBACK_MS)
      connect()
    },
    /**
     * 看板挂载 / 卸载时切换。连接本身不动，只是告诉宿主要不要往这里推卡片数据
     * @param {boolean} next
     */
    setBoardShown (next) {
      const value = next === true
      if (value === boardOn) return
      const before = isShown()
      boardOn = value
      // 看板卸载后视口跟踪也停了，留着旧的 id 没有意义
      if (!boardOn) boardIds = []
      if (!running) return
      // 整体从「没人在看」变成「有人在看」（或反过来）时不走防抖：切走要让宿主马上停推，切回来要马上恢复。
      // 面板还显示着时看板的来去只是并集变了，按普通的视口变化处理
      if (isShown() !== before || boardOn) flushView()
      else scheduleView()
    },
    /** 看板此刻是否显示着 */
    isBoardShown: () => boardOn,
    /** 有没有界面（看板或面板）正显示着卡片 */
    isShown,
    /** 连接是否已启动（不代表已连上） */
    isRunning: () => running,
    /**
     * 更新看板视口内的卡片
     * @param {Iterable<string>} next
     */
    setIds (next) {
      const sorted = normalizeIds(next)
      if (sameIds(sorted, boardIds)) return
      boardIds = sorted
      if (running) scheduleView()
    },
    /**
     * 看板之外的界面（右侧栏面板）登记自己视口内的卡片，与看板的取并集上报。
     * 面板隐藏、会话切走或卸载时传 null 撤掉，它独占的那些卡片就不再让宿主白白采样
     * @param {string} name 每个面板实例一个名字（分栏时同一会话可以同时开着两个）
     * @param {Iterable<string> | null} next 视口内的卡片；null 表示这个界面不再显示
     */
    setScope (name, next) {
      if (typeof name !== 'string' || name === '') return
      const before = isShown()
      if (next === null || next === undefined) {
        if (!scopes.delete(name)) return
      } else {
        const sorted = normalizeIds(next)
        const current = scopes.get(name)
        if (current && sameIds(sorted, current)) return
        scopes.set(name, sorted)
      }
      if (!running) return
      if (isShown() !== before) flushView()
      else scheduleView()
    },
    /** 插件卸载时调用：告诉宿主页面不可见，然后断开 */
    stop () {
      if (!running) return
      running = false
      flushView()
      if (retryTimer !== null) {
        clock.clearTimeout(retryTimer)
        retryTimer = null
      }
      if (pollTimer !== null) {
        clock.clearInterval(pollTimer)
        pollTimer = null
      }
      stopPing()
      try { offVisibility?.() } catch {}
      offVisibility = null
      const ws = socket
      socket = null
      lastView = null
      if (ws) {
        ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null
        try { ws.close(1000) } catch {}
      }
      store.setLive({ status: 'idle', clientId: null })
    }
  }
}
