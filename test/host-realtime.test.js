/*
 * @Description: 实时通道测试：用 ws 客户端连本地临时 HTTP 服务器，验证握手、协议、可见性过滤、推送合并、帧上限、断开清理与路由注册
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /test/host-realtime.test.js
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test } from 'node:test'
import WebSocket, { WebSocketServer } from 'ws'
import { COALESCE_MS, createRealtime, MAX_FRAME_BYTES, PING_INTERVAL_MS, registerRealtime, WS_PATH } from '../src/host/realtime.js'

/** @type {Array<() => Promise<void> | void>} 用例里开的服务器与连接，结束时统一收掉 */
const cleanups = []
after(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** 桩调度器：记录可见性上报，并能手动发出 card.data 事件 */
function stubScheduler () {
  const listeners = new Set()
  const calls = []
  return {
    calls,
    listeners,
    on (listener) { listeners.add(listener); return () => listeners.delete(listener) },
    setVisible (clientId, view) { calls.push(['setVisible', clientId, view]) },
    dropClient (clientId) { calls.push(['dropClient', clientId]) },
    emit (event) { for (const listener of listeners) listener(event) }
  }
}

/** 桩卡片业务层：只提供变更订阅 */
function stubCards () {
  const listeners = new Set()
  return {
    listeners,
    subscribe (listener) { listeners.add(listener); return () => listeners.delete(listener) },
    emit (event) { for (const listener of listeners) listener(event) }
  }
}

/**
 * 起一个本地 HTTP 服务器，把升级请求交给实时通道（相当于宿主的升级路由）
 * @param {object} [options] 透传给 createRealtime
 */
async function setup (options = {}) {
  const scheduler = stubScheduler()
  const cards = stubCards()
  const events = []
  const devlog = { write: (event, data) => { events.push({ event, data }); return true } }
  const realtime = createRealtime({ WebSocketServer, scheduler, cards, devlog, ...options })
  const server = http.createServer((req, res) => { res.writeHead(404); res.end() })
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://local').pathname !== WS_PATH) return socket.destroy()
    realtime.handleUpgrade(req, socket, head)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `ws://127.0.0.1:${server.address().port}${WS_PATH}`
  const sockets = []
  cleanups.push(async () => {
    for (const ws of sockets) { try { ws.terminate() } catch {} }
    realtime.dispose()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  })

  /** 连上并等到 hello；返回的对象带消息队列与按条件等待 */
  async function connect () {
    const ws = new WebSocket(url)
    sockets.push(ws)
    const client = { ws, messages: [], closed: null, pings: 0 }
    ws.on('message', (raw, isBinary) => { if (!isBinary) client.messages.push(JSON.parse(raw.toString('utf8'))) })
    ws.on('close', (code, reason) => { client.closed = { code, reason: reason.toString() } })
    ws.on('ping', () => { client.pings++ })
    ws.on('error', () => {})
    client.send = message => ws.send(typeof message === 'string' ? message : JSON.stringify(message))
    client.waitFor = async (predicate, label = '消息') => {
      const deadline = Date.now() + 3000
      for (;;) {
        const hit = client.messages.find(predicate)
        if (hit) return hit
        if (Date.now() > deadline) throw new Error(`等待${label}超时，已收到：${JSON.stringify(client.messages)}`)
        await delay(5)
      }
    }
    client.ofType = type => client.messages.filter(message => message.type === type)
    client.hello = await client.waitFor(message => message.type === 'hello', ' hello')
    return client
  }

  /** 等到调度器收到某个连接的第 n 次可见性上报 */
  async function viewed (client, n = 1) {
    const deadline = Date.now() + 3000
    while (scheduler.calls.filter(call => call[0] === 'setVisible' && call[1] === client.hello.clientId).length < n) {
      if (Date.now() > deadline) throw new Error('等待可见性上报超时')
      await delay(5)
    }
  }

  return { realtime, scheduler, cards, events, connect, viewed, url, server }
}

const dataEvent = (id, sourceId, value, extra = {}) => ({ type: 'card.data', id, sourceId, data: { value }, status: { ok: true, at: '2026-12-24T08:00:00.000Z' }, ...extra })

test('realtime：常量与路径', () => {
  assert.equal(WS_PATH, '/api/dsh-magic-cards/ws')
  assert.equal(MAX_FRAME_BYTES, 256 * 1024)
  assert.equal(COALESCE_MS, 500)
  assert.equal(PING_INTERVAL_MS, 30000)
  assert.throws(() => createRealtime({}), /需要 WebSocketServer/)
})

test('realtime：连接建立后收到 hello，ping 得到 pong，非法帧被忽略', async () => {
  const { connect, realtime } = await setup()
  const before = Date.now()
  const a = await connect()
  const b = await connect()
  assert.deepEqual(Object.keys(a.hello), ['type', 'serverTime', 'clientId'])
  assert.ok(a.hello.serverTime >= before && a.hello.serverTime <= Date.now())
  assert.match(a.hello.clientId, /^[0-9a-f-]{36}$/)
  assert.notEqual(a.hello.clientId, b.hello.clientId, '每个连接有自己的 clientId')
  assert.deepEqual({ clients: realtime.stats().clients, visible: realtime.stats().visible }, { clients: 2, visible: 0 })

  // 非法 JSON、非对象、未知类型、二进制帧都不该断开连接，也不该有回应
  a.send('{not json')
  a.send('[1,2,3]')
  a.send('"text"')
  a.send({ type: 'unknown', x: 1 })
  a.ws.send(Buffer.from([1, 2, 3]))
  a.send({ type: 'ping' })
  await a.waitFor(message => message.type === 'pong', ' pong')
  assert.deepEqual(a.messages.map(message => message.type), ['hello', 'pong'])
  assert.equal(a.closed, null)
  assert.equal(realtime.stats().dropped, 1)
})

test('realtime：card.data 只推给页面可见且上报了该卡片的连接', async () => {
  const { connect, viewed, scheduler, realtime } = await setup()
  const watching = await connect()
  const other = await connect()
  const background = await connect()
  const silent = await connect()
  watching.send({ type: 'view', visible: true, ids: ['c_a', 'c_b', 'c_a', 42, ''] })
  other.send({ type: 'view', visible: true, ids: ['c_b'] })
  background.send({ type: 'view', visible: false, ids: ['c_a', 'c_b'] })
  await Promise.all([viewed(watching), viewed(other), viewed(background)])
  assert.deepEqual(scheduler.calls.find(call => call[1] === watching.hello.clientId), ['setVisible', watching.hello.clientId, { visible: true, ids: ['c_a', 'c_b'] }], 'ids 去重并丢弃非字符串')
  assert.deepEqual(scheduler.calls.find(call => call[1] === background.hello.clientId)[2], { visible: false, ids: ['c_a', 'c_b'] })
  assert.equal(realtime.stats().visible, 2)

  const point = { 'main.value': [1798070400000, 1] }
  scheduler.emit(dataEvent('c_a', 'main', 1, { history: point }))
  scheduler.emit(dataEvent('c_b', 'main', 2))
  scheduler.emit(dataEvent('c_zzz', 'main', 3))
  // 不是 card.data 的调度事件不转发
  scheduler.emit({ type: 'something.else', id: 'c_a' })

  const got = await watching.waitFor(message => message.type === 'card.data' && message.id === 'c_a', ' c_a 的数据')
  assert.deepEqual(got, { type: 'card.data', id: 'c_a', sourceId: 'main', data: { value: 1 }, status: { ok: true, at: '2026-12-24T08:00:00.000Z' }, history: point })
  await watching.waitFor(message => message.type === 'card.data' && message.id === 'c_b')
  await other.waitFor(message => message.type === 'card.data' && message.id === 'c_b')
  assert.equal(Object.hasOwn(other.ofType('card.data')[0], 'history'), false, '没有新增历史点时不带 history')
  await delay(60)
  assert.deepEqual(watching.ofType('card.data').map(message => message.id), ['c_a', 'c_b'])
  assert.deepEqual(other.ofType('card.data').map(message => message.id), ['c_b'])
  assert.deepEqual(background.ofType('card.data'), [], '页面不可见的连接不推送')
  assert.deepEqual(silent.ofType('card.data'), [], '从没上报过的连接不推送')

  // 页面回到前台后开始收到；滚出视口的卡片不再收到
  background.send({ type: 'view', visible: true, ids: ['c_a'] })
  watching.send({ type: 'view', visible: true, ids: ['c_b'] })
  await Promise.all([viewed(background, 2), viewed(watching, 2)])
  scheduler.emit(dataEvent('c_a', 'other', 9))
  await background.waitFor(message => message.type === 'card.data' && message.sourceId === 'other')
  await delay(60)
  assert.equal(watching.ofType('card.data').length, 2)
})

test('realtime：同一卡片同一数据源每 500 毫秒最多一条，取最新；不同数据源互不影响', async () => {
  const { connect, viewed, scheduler, realtime } = await setup()
  const client = await connect()
  client.send({ type: 'view', visible: true, ids: ['c_a', 'c_b'] })
  await viewed(client)

  const started = Date.now()
  scheduler.emit(dataEvent('c_a', 'main', 1))
  scheduler.emit(dataEvent('c_a', 'main', 2))
  scheduler.emit(dataEvent('c_a', 'cpu', 100))
  scheduler.emit(dataEvent('c_b', 'main', 200))
  scheduler.emit(dataEvent('c_a', 'main', 3))
  scheduler.emit(dataEvent('c_a', 'main', 4, { history: { 'main.value': [5, 4] } }))

  // 第一条立即发出，同一窗口内的后续几条先攒着
  await client.waitFor(message => message.type === 'card.data' && message.id === 'c_b')
  await delay(150)
  const early = client.ofType('card.data')
  assert.deepEqual(early.map(message => [message.id, message.sourceId, message.data.value]), [['c_a', 'main', 1], ['c_a', 'cpu', 100], ['c_b', 'main', 200]])

  const merged = await client.waitFor(message => message.type === 'card.data' && message.data.value === 4, '合并后的数据')
  const waited = Date.now() - started
  assert.ok(waited >= COALESCE_MS - 30, `合并后的那条应在窗口结束时发出，实际 ${waited} 毫秒`)
  assert.deepEqual(merged.history, { 'main.value': [5, 4] })
  await delay(100)
  assert.deepEqual(client.ofType('card.data').filter(message => message.id === 'c_a' && message.sourceId === 'main').map(message => message.data.value), [1, 4], '中间的 2、3 被合并掉')
  assert.equal(realtime.stats().merged, 2)

  // 窗口过后又可以立即发
  await delay(COALESCE_MS)
  scheduler.emit(dataEvent('c_a', 'main', 5))
  await client.waitFor(message => message.type === 'card.data' && message.data.value === 5)
})

test('realtime：等待合并期间页面切到后台或卡片滚走，攒着的数据不再发出', async () => {
  const { connect, viewed, scheduler } = await setup({ coalesceMs: 200 })
  const client = await connect()
  client.send({ type: 'view', visible: true, ids: ['c_a', 'c_b'] })
  await viewed(client)
  scheduler.emit(dataEvent('c_a', 'main', 1))
  scheduler.emit(dataEvent('c_b', 'main', 1))
  scheduler.emit(dataEvent('c_a', 'main', 2))
  scheduler.emit(dataEvent('c_b', 'main', 2))
  await client.waitFor(message => message.type === 'card.data' && message.id === 'c_b')
  // c_a 滚出视口
  client.send({ type: 'view', visible: true, ids: ['c_b'] })
  await viewed(client, 2)
  await client.waitFor(message => message.type === 'card.data' && message.id === 'c_b' && message.data.value === 2)
  await delay(100)
  assert.deepEqual(client.ofType('card.data').map(message => [message.id, message.data.value]), [['c_a', 1], ['c_b', 1], ['c_b', 2]])

  scheduler.emit(dataEvent('c_b', 'main', 3))
  client.send({ type: 'view', visible: false, ids: ['c_b'] })
  await viewed(client, 3)
  await delay(350)
  assert.equal(client.ofType('card.data').some(message => message.data.value === 3), false, '切到后台后不推送')
})

test('realtime：卡片变更广播给所有连接，包括页面不可见的', async () => {
  const { connect, viewed, cards, realtime } = await setup()
  const front = await connect()
  const back = await connect()
  front.send({ type: 'view', visible: true, ids: [] })
  back.send({ type: 'view', visible: false, ids: [] })
  await Promise.all([viewed(front), viewed(back)])
  cards.emit({ reason: 'create', ids: ['c_new'], cards: [{ id: 'c_new', title: '不该整张推过去' }] })
  cards.emit({ reason: 'layout', ids: ['c_a', 'c_b'], cards: [] })
  for (const client of [front, back]) {
    await client.waitFor(message => message.type === 'cards.changed' && message.reason === 'layout')
    assert.deepEqual(client.ofType('cards.changed'), [
      { type: 'cards.changed', reason: 'create', ids: ['c_new'] },
      { type: 'cards.changed', reason: 'layout', ids: ['c_a', 'c_b'] }
    ])
  }
  realtime.broadcast({ type: 'cards.changed', reason: 'manual' })
  await front.waitFor(message => message.reason === 'manual')
})

test('realtime：数据超过单帧上限时改发 cards.changed，让页面走接口重新取', async () => {
  const { connect, viewed, scheduler } = await setup()
  const client = await connect()
  client.send({ type: 'view', visible: true, ids: ['c_big'] })
  await viewed(client)
  scheduler.emit(dataEvent('c_big', 'main', 'x'.repeat(MAX_FRAME_BYTES)))
  const notice = await client.waitFor(message => message.type === 'cards.changed')
  assert.deepEqual(notice, { type: 'cards.changed', reason: 'data', ids: ['c_big'] })
  assert.deepEqual(client.ofType('card.data'), [])
})

test('realtime：页面发来超过 256KB 的帧时连接被关闭', async () => {
  const { connect, realtime } = await setup()
  const client = await connect()
  client.send(JSON.stringify({ type: 'view', visible: true, ids: ['x'.repeat(MAX_FRAME_BYTES)] }))
  const deadline = Date.now() + 3000
  while (client.closed === null && Date.now() < deadline) await delay(10)
  assert.equal(client.closed?.code, 1009, '1009：消息过大')
  while (realtime.stats().clients > 0 && Date.now() < deadline) await delay(10)
  assert.equal(realtime.stats().clients, 0)
})

test('realtime：连接断开时通知调度器，且不再向它推送', async () => {
  const { connect, viewed, scheduler, realtime } = await setup()
  const gone = await connect()
  const stay = await connect()
  gone.send({ type: 'view', visible: true, ids: ['c_a'] })
  stay.send({ type: 'view', visible: true, ids: ['c_a'] })
  await Promise.all([viewed(gone), viewed(stay)])
  gone.ws.close()
  const deadline = Date.now() + 3000
  while (!scheduler.calls.some(call => call[0] === 'dropClient') && Date.now() < deadline) await delay(5)
  assert.deepEqual(scheduler.calls.filter(call => call[0] === 'dropClient'), [['dropClient', gone.hello.clientId]])
  assert.equal(realtime.stats().clients, 1)
  scheduler.emit(dataEvent('c_a', 'main', 1))
  await stay.waitFor(message => message.type === 'card.data')
  assert.doesNotThrow(() => realtime.pushData(dataEvent('c_a', 'main', 2)))

  // 异常断开（不走关闭握手）同样会清理
  stay.ws.terminate()
  while (realtime.stats().clients > 0 && Date.now() < deadline) await delay(5)
  assert.equal(realtime.stats().clients, 0)
  assert.equal(scheduler.calls.filter(call => call[0] === 'dropClient').length, 2)
})

test('realtime：心跳发 ping 帧，没回应的连接被清理', async () => {
  const { connect, realtime, scheduler } = await setup({ pingMs: 60 })
  const alive = await connect()
  const dead = await connect()
  // 让这个连接收不到任何帧，也就不会自动回 pong，相当于对端已经没了
  dead.ws._socket.pause()
  const deadline = Date.now() + 3000
  while (realtime.stats().clients > 1 && Date.now() < deadline) await delay(10)
  assert.equal(realtime.stats().clients, 1, '没回 pong 的连接在下一轮心跳被断开')
  assert.deepEqual(scheduler.calls.filter(call => call[0] === 'dropClient'), [['dropClient', dead.hello.clientId]])
  await delay(150)
  assert.ok(alive.pings >= 2, `活着的连接持续收到 ping，实际 ${alive.pings} 次`)
  assert.equal(alive.closed, null)
  assert.equal(realtime.stats().clients, 1)
})

test('realtime：dispose 断开全部连接、退订事件，之后的升级请求被拒绝', async () => {
  const { connect, viewed, realtime, scheduler, cards, url } = await setup()
  const client = await connect()
  client.send({ type: 'view', visible: true, ids: ['c_a'] })
  await viewed(client)
  assert.equal(scheduler.listeners.size, 1)
  assert.equal(cards.listeners.size, 1)

  realtime.dispose()
  realtime.dispose()
  assert.equal(scheduler.listeners.size, 0)
  assert.equal(cards.listeners.size, 0)
  assert.equal(realtime.stats().clients, 0)
  assert.deepEqual(scheduler.calls.filter(call => call[0] === 'dropClient'), [['dropClient', client.hello.clientId]])
  const deadline = Date.now() + 3000
  while (client.closed === null && Date.now() < deadline) await delay(10)
  assert.notEqual(client.closed, null, '已有连接被断开')
  assert.doesNotThrow(() => { realtime.pushData(dataEvent('c_a', 'main', 1)); realtime.broadcast({ type: 'cards.changed', reason: 'x' }) })

  const late = new WebSocket(url)
  const outcome = await new Promise(resolve => {
    late.on('open', () => resolve('open'))
    late.on('error', () => resolve('error'))
  })
  assert.equal(outcome, 'error', '卸载后不再接受新连接')
})

test('realtime：注册到宿主的升级路由，默认鉴权；注销时一并关闭', () => {
  const routes = new Map()
  const ctx = {
    webServer: {
      registerUpgrade (route) {
        if (routes.has(route.path)) throw new Error(`duplicate upgrade route ${route.path}`)
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      }
    }
  }
  const scheduler = stubScheduler()
  const cards = stubCards()
  const first = registerRealtime(ctx, { WebSocketServer, scheduler, cards })
  const route = routes.get(WS_PATH)
  assert.equal(route.auth, 'required')
  assert.equal(typeof route.handler, 'function')
  assert.equal(scheduler.listeners.size, 1)

  // 路径重复：宿主抛错，已经建好的通道要收干净，不留定时器与订阅
  assert.throws(() => registerRealtime(ctx, { WebSocketServer, scheduler, cards }), /duplicate upgrade route/)
  assert.equal(scheduler.listeners.size, 1)

  first.dispose()
  assert.equal(routes.size, 0)
  assert.equal(scheduler.listeners.size, 0)
  assert.equal(cards.listeners.size, 0)

  // 热加载：注销后可以重新注册
  const second = registerRealtime(ctx, { WebSocketServer, scheduler, cards })
  assert.equal(routes.size, 1)
  second.dispose()

  assert.throws(() => registerRealtime({ webServer: {} }, { WebSocketServer }), /不支持升级路由/)
  // 已卸载的通道收到升级请求时直接销毁套接字
  let destroyed = false
  first.realtime.handleUpgrade({}, { destroy () { destroyed = true } }, Buffer.alloc(0))
  assert.equal(destroyed, true)
})
