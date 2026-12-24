/*
 * @Description: 实时通道：经 WebSocket 把数据源结果、卡片变更与通知推给页面，数据按页面上报的可见性过滤并对同一数据源的推送做合并，通知发给所有连接
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/realtime.js
 */
import { randomUUID } from 'node:crypto'
import { isPlainObject } from '../shared/util.js'
import { API_BASE } from './meta.js'

export const WS_PATH = `${API_BASE}/ws`
/** 单帧上限（字节），收发都按它算 */
export const MAX_FRAME_BYTES = 256 * 1024
/** 同一卡片同一数据源，每个连接在这段时间内最多推一条 */
export const COALESCE_MS = 500
/** 心跳间隔：发 ping 帧，上一轮没回 pong 的连接视为已死 */
export const PING_INTERVAL_MS = 30000

const VIEW_IDS_MAX = 500
const OPEN = 1
// 升级请求的诊断日志最多记这么多条
const UPGRADE_LOG_MAX = 5
// 「上次推送时间」表超过这个大小就清一遍过期项，避免卡片换了一批又一批后只增不减
const SENT_SWEEP_SIZE = 256

/**
 * 创建实时通道（不含路由注册，便于用本地 HTTP 服务器测试）
 * @param {{
 *   WebSocketServer: any,
 *   scheduler?: { on: Function, setVisible: Function, dropClient: Function },
 *   cards?: { subscribe: Function },
 *   notify?: { on: Function },
 *   devlog?: { write: Function },
 *   now?: () => number,
 *   coalesceMs?: number,
 *   pingMs?: number
 * }} options WebSocketServer 来自 ws 包，由调用方动态加载后传入
 */
export function createRealtime ({ WebSocketServer, scheduler, cards, notify, devlog, now = Date.now, coalesceMs = COALESCE_MS, pingMs = PING_INTERVAL_MS } = {}) {
  if (typeof WebSocketServer !== 'function') throw new Error('createRealtime 需要 WebSocketServer')
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  // 超过上限的帧由 ws 直接以 1009 关闭连接，不会进到 message 回调
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES, clientTracking: false })
  // 握手被 ws 拒绝（方法、版本、密钥不对等）时不会抛错，只有这个事件能看到原因
  wss.on?.('wsClientError', err => log('realtime.handshake.failed', { message: err?.message || String(err) }))
  /** @type {Map<string, any>} clientId → 连接状态 */
  const conns = new Map()
  const counters = { sent: 0, merged: 0, dropped: 0 }
  let disposed = false
  let upgradeLogged = 0

  /**
   * 发一条消息。连接不在打开状态或发送出错都只是丢弃：页面重连后会重新拉全量
   * @param {any} conn
   * @param {object} message
   * @returns {boolean}
   */
  function send (conn, message) {
    if (conn.ws.readyState !== OPEN) return false
    try {
      let text = JSON.stringify(message)
      if (Buffer.byteLength(text) > MAX_FRAME_BYTES) {
        // 数据太大就不走推送，只告诉页面这张卡片变了，让它经 HTTP 接口重新取
        if (message.type !== 'card.data') return false
        text = JSON.stringify({ type: 'cards.changed', reason: 'data', ids: [message.id] })
      }
      conn.ws.send(text)
      counters.sent++
      return true
    } catch (err) {
      log('realtime.send.failed', { message: err?.message || String(err) })
      return false
    }
  }

  /** 这个连接此刻是否该收到某张卡片的数据 */
  const wants = (conn, cardId) => conn.visible && conn.ids.has(cardId)

  /** 清掉连接上等待合并发送的内容 */
  function clearPending (conn) {
    conn.pending.clear()
    if (conn.timer !== null) {
      clearTimeout(conn.timer)
      conn.timer = null
    }
  }

  /** 把到点的待发消息发出去，没到点的再定一次时 */
  function flush (conn) {
    conn.timer = null
    const t = now()
    let nextDue = null
    for (const [key, event] of [...conn.pending]) {
      const due = (conn.sentAt.get(key) ?? 0) + coalesceMs
      if (due > t) {
        if (nextDue === null || due < nextDue) nextDue = due
        continue
      }
      conn.pending.delete(key)
      // 等待期间页面可能已经滚走或切到后台
      if (!wants(conn, event.id)) continue
      conn.sentAt.set(key, t)
      send(conn, event)
    }
    if (conn.sentAt.size > SENT_SWEEP_SIZE) {
      for (const [key, at] of conn.sentAt) {
        if (t - at >= coalesceMs && !conn.pending.has(key)) conn.sentAt.delete(key)
      }
    }
    if (nextDue !== null) schedule(conn, nextDue - t)
  }

  /** 每个连接只用一个定时器，按最早到点的那条消息定时 */
  function schedule (conn, delay) {
    if (conn.timer !== null) return
    conn.timer = setTimeout(() => flush(conn), Math.max(1, delay))
    conn.timer.unref?.()
  }

  /**
   * 推送一条数据源结果：只给上报了这张卡片且页面可见的连接。
   * 距上次推送已超过合并窗口就立即发（常见情况，零延迟）；否则留到窗口结束时发最新的一条。
   * @param {{ type: 'card.data', id: string, sourceId: string }} event
   */
  function pushData (event) {
    if (disposed) return
    const key = `${event.id}/${event.sourceId}`
    const t = now()
    for (const conn of conns.values()) {
      if (!wants(conn, event.id)) continue
      const last = conn.sentAt.get(key)
      if (last === undefined || t - last >= coalesceMs) {
        conn.pending.delete(key)
        conn.sentAt.set(key, t)
        send(conn, event)
      } else {
        if (conn.pending.has(key)) counters.merged++
        conn.pending.set(key, event)
        schedule(conn, last + coalesceMs - t)
      }
    }
  }

  /**
   * 广播给所有连接（卡片增删改与布局变化）。页面在后台时也发：它回到前台时据此知道列表已经变了
   * @param {object} message
   */
  function broadcast (message) {
    if (disposed) return
    for (const conn of conns.values()) send(conn, message)
  }

  /** 处理页面发来的一帧 */
  function onMessage (conn, raw, isBinary) {
    if (isBinary) return
    let message
    try {
      message = JSON.parse(raw.toString('utf8'))
    } catch {
      // 非法 JSON 直接忽略，不为此断开连接
      counters.dropped++
      return
    }
    if (!isPlainObject(message)) return
    if (message.type === 'ping') {
      send(conn, { type: 'pong' })
      return
    }
    if (message.type === 'view') {
      const ids = new Set()
      for (const id of Array.isArray(message.ids) ? message.ids : []) {
        if (typeof id === 'string' && id !== '' && ids.size < VIEW_IDS_MAX) ids.add(id)
      }
      conn.visible = message.visible === true
      conn.ids = ids
      if (!conn.visible) {
        clearPending(conn)
      } else {
        for (const [key, event] of [...conn.pending]) {
          if (!ids.has(event.id)) conn.pending.delete(key)
        }
      }
      try { scheduler?.setVisible(conn.id, { visible: conn.visible, ids: [...ids] }) } catch (err) { log('realtime.view.failed', { message: err?.message || String(err) }) }
    }
  }

  /** 连接结束后的清理（close 与 error 都会走到，只处理一次） */
  function onClose (conn) {
    if (!conns.delete(conn.id)) return
    clearPending(conn)
    try { scheduler?.dropClient(conn.id) } catch {}
  }

  /** 握手完成后登记连接 */
  function onConnection (ws) {
    const conn = { id: randomUUID(), ws, visible: false, ids: new Set(), pending: new Map(), sentAt: new Map(), timer: null, alive: true }
    conns.set(conn.id, conn)
    ws.on('message', (raw, isBinary) => {
      try { onMessage(conn, raw, isBinary) } catch (err) { log('realtime.message.failed', { message: err?.message || String(err) }) }
    })
    ws.on('pong', () => { conn.alive = true })
    ws.on('close', () => onClose(conn))
    // 必须监听 error，否则对端异常断开或发来超限的帧会变成未捕获异常。
    // 这里不用主动断开：ws 自己会带着对应的关闭码（如 1009）收尾，随后触发 close
    ws.on('error', () => {})
    send(conn, { type: 'hello', serverTime: now(), clientId: conn.id })
  }

  /**
   * 接管一次 HTTP 升级请求（交给宿主的升级路由，鉴权已由宿主完成）
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:stream').Duplex} socket
   * @param {Buffer} head
   */
  function handleUpgrade (req, socket, head) {
    if (disposed) {
      try { socket.destroy() } catch {}
      return
    }
    try {
      // 只记前几次：真实宿主里升级请求长什么样只能靠日志确认，记多了会刷屏
      if (upgradeLogged < UPGRADE_LOG_MAX) {
        upgradeLogged++
        log('realtime.upgrade', {
          method: req?.method ?? null,
          url: String(req?.url ?? '').slice(0, 120),
          upgrade: req?.headers?.upgrade ?? null,
          version: req?.headers?.['sec-websocket-version'] ?? null,
          hasKey: !!req?.headers?.['sec-websocket-key'],
          host: req?.headers?.host ?? null,
          origin: req?.headers?.origin ?? null,
          head: `${head?.constructor?.name ?? typeof head}:${head?.length ?? ''}`,
          socket: socket?.constructor?.name ?? typeof socket
        })
      }
      // 套接字出错时 ws 会自行销毁它；这里兜一层，防止握手前的错误没人接
      socket.on('error', () => {})
      // 宿主给的 head 不保证是 Buffer（同宿主的其他插件也都先转一次），ws 需要 Buffer
      wss.handleUpgrade(req, socket, Buffer.from(head ?? []), onConnection)
    } catch (err) {
      log('realtime.upgrade.failed', { message: err?.message || String(err) })
      try { socket.destroy() } catch {}
    }
  }

  const offData = scheduler?.on?.(event => {
    if (event?.type === 'card.data') pushData(event)
  })
  const offCards = cards?.subscribe?.(event => {
    broadcast({ type: 'cards.changed', reason: event.reason, ids: event.ids })
  })
  // 通知帧（notify.new / notify.state）发给所有连接，包括上报了 visible: false 的：
  // 看板没打开时，页面要靠它更新侧栏入口上的未读角标
  const offNotify = notify?.on?.(frame => { broadcast(frame) })

  // 一个定时器照看所有连接：上一轮没回 pong 的直接断开，其余再发一轮 ping
  const heartbeat = setInterval(() => {
    for (const conn of [...conns.values()]) {
      if (!conn.alive) {
        try { conn.ws.terminate() } catch {}
        onClose(conn)
        continue
      }
      conn.alive = false
      try { conn.ws.ping() } catch {}
    }
  }, pingMs)
  heartbeat.unref?.()

  /**
   * 连接统计
   * @returns {{ clients: number, visible: number, sent: number, merged: number, dropped: number }}
   */
  function stats () {
    let visible = 0
    for (const conn of conns.values()) if (conn.visible) visible++
    return { clients: conns.size, visible, ...counters }
  }

  /** 关闭通道：停心跳、退订、断开全部连接 */
  function dispose () {
    if (disposed) return
    disposed = true
    clearInterval(heartbeat)
    try { offData?.() } catch {}
    try { offCards?.() } catch {}
    try { offNotify?.() } catch {}
    for (const conn of [...conns.values()]) {
      clearPending(conn)
      try { scheduler?.dropClient(conn.id) } catch {}
      // 1001：服务端正在离开。热加载后页面据此重连到新实例
      try { conn.ws.close(1001, 'reloading') } catch {}
      // close 握手要等对端回应，对端没反应的话套接字会一直挂着，所以紧跟着强制断开
      try { conn.ws.terminate() } catch {}
    }
    conns.clear()
    try { wss.close() } catch {}
  }

  return { path: WS_PATH, handleUpgrade, pushData, broadcast, stats, dispose }
}

/**
 * 创建实时通道并注册到宿主的升级路由
 * @param {any} ctx 已注入 webServer 的上下文
 * @param {Parameters<typeof createRealtime>[0]} options
 * @returns {{ realtime: ReturnType<typeof createRealtime>, dispose: () => void }}
 */
export function registerRealtime (ctx, options) {
  if (typeof ctx?.webServer?.registerUpgrade !== 'function') throw new Error('宿主不支持升级路由')
  const realtime = createRealtime(options)
  let unregister
  try {
    unregister = ctx.webServer.registerUpgrade({ path: WS_PATH, auth: 'required', handler: (req, socket, head) => realtime.handleUpgrade(req, socket, head) })
  } catch (err) {
    realtime.dispose()
    throw err
  }
  try { options?.devlog?.write('realtime.ready', { path: WS_PATH }) } catch {}
  return {
    realtime,
    dispose () {
      // 先注销路由再断开连接，避免页面在这个空档里重连到即将消失的实例
      try { unregister?.() } catch {}
      realtime.dispose()
    }
  }
}
