/*
 * @Description: 实时客户端测试：协议处理（历史点追加与截断、列表合并时保留拖拽中的布局）、退避重连、心跳、视口上报，以及仓库的细粒度订阅
 * @Author: Yohann
 * @Date: 2026-12-24 17:20:00
 * @FilePath: /test/client-live.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  appendHistory,
  applyCardData,
  backoffDelay,
  BACKOFF_MAX_MS,
  createLiveClient,
  handleFrame,
  historyLimit,
  liveUrl,
  parseFrame,
  PING_INTERVAL_MS,
  POLL_FALLBACK_MS,
  VIEW_DEBOUNCE_MS,
  WS_PATH
} from '../src/client/live.js'
import { createNotifyStore } from '../src/client/notify.js'
import { createBoardStore, LOCK_KEY, mergeLoaded, normalizeEntry, visibleLayouts } from '../src/client/store.js'
import { HISTORY_DEFAULT, HISTORY_MAX } from '../src/shared/limits.js'

const cardOf = (id, extra = {}) => ({
  id,
  title: id,
  tags: [],
  hidden: false,
  pinned: false,
  layout: { x: 1, y: 1, w: 3, h: 2 },
  sources: [{ id: 'main', type: 'system', config: {}, schedule: { mode: 'interval', every: 2, unit: 's' }, history: { field: 'cpu', max: 3 } }],
  ...extra
})
const entryOf = (id, extra, runtime) => normalizeEntry({ card: cardOf(id, extra), runtime })

/** 可以手动拨动的定时器 */
function fakeTimers () {
  let now = 0
  let seq = 0
  const jobs = new Map()
  return {
    setTimeout: (fn, ms) => { jobs.set(++seq, { fn, at: now + ms, every: null }); return seq },
    clearTimeout: id => { jobs.delete(id) },
    setInterval: (fn, ms) => { jobs.set(++seq, { fn, at: now + ms, every: ms }); return seq },
    clearInterval: id => { jobs.delete(id) },
    /** 前进一段时间，按到期顺序执行期间到点的任务 */
    advance (ms) {
      const end = now + ms
      for (;;) {
        const due = [...jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        const [id, job] = due
        now = job.at
        if (job.every === null) jobs.delete(id)
        else job.at += job.every
        job.fn()
      }
      now = end
    },
    pending: () => jobs.size
  }
}

/** 假的 WebSocket：记录发出的帧，由测试决定何时连上、断开、收到消息 */
function fakeSockets () {
  const sockets = []
  class FakeSocket {
    constructor (url) {
      this.url = url
      this.readyState = 0
      this.sent = []
      this.closed = null
      sockets.push(this)
    }

    send (text) { this.sent.push(JSON.parse(text)) }
    close (code) { this.closed = code; this.readyState = 3 }
    open () { this.readyState = 1; this.onopen?.() }
    drop () { this.readyState = 3; this.onerror?.(); this.onclose?.() }
    receive (frame) { this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) }) }
  }
  return { sockets, FakeSocket }
}

test('backoffDelay：1 秒起每次翻倍，封顶 30 秒', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 50].map(backoffDelay), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000])
  assert.equal(backoffDelay(-1), 1000)
  assert.equal(backoffDelay(undefined), 1000)
  assert.equal(BACKOFF_MAX_MS, 30000)
})

test('liveUrl / parseFrame：地址跟随页面协议，帧必须是带 type 的 JSON 对象', () => {
  assert.equal(WS_PATH, '/api/dsh-magic-cards/ws')
  assert.equal(liveUrl({ protocol: 'http:', host: '127.0.0.1:38309' }), 'ws://127.0.0.1:38309/api/dsh-magic-cards/ws')
  assert.equal(liveUrl({ protocol: 'https:', host: 'dsh.example.com' }), 'wss://dsh.example.com/api/dsh-magic-cards/ws')
  assert.equal(liveUrl({ protocol: 'http:', host: '' }), null)
  assert.equal(liveUrl(), null, '不在浏览器里时拿不到页面地址')
  // 桌面版：页面由自定义协议提供，WebSocket 必须连宿主给的真实地址
  assert.equal(liveUrl({ protocol: 'dsh-app:', host: 'app' }, 'http://127.0.0.1:11934'), 'ws://127.0.0.1:11934/api/dsh-magic-cards/ws')
  assert.equal(liveUrl({ protocol: 'dsh-app:', host: 'app' }, 'https://host.example.com:8443/'), 'wss://host.example.com:8443/api/dsh-magic-cards/ws')
  assert.equal(liveUrl({ protocol: 'http:', host: '127.0.0.1:1' }, '不是地址'), 'ws://127.0.0.1:1/api/dsh-magic-cards/ws', '地址不合法时退回页面地址')

  assert.deepEqual(parseFrame('{"type":"pong"}'), { type: 'pong' })
  for (const bad of ['', 'not json', '[]', 'null', '{"type":1}', '{"id":"a"}', undefined, { type: 'pong' }]) {
    assert.equal(parseFrame(bad), null)
  }
})

test('historyLimit：取数据源声明的上限，没写用默认值', () => {
  const card = cardOf('a', { sources: [{ id: 'main', history: { max: 3 } }, { id: 'net', history: {} }, { id: 'big', history: { max: 999999 } }] })
  assert.equal(historyLimit(card, 'main.cpu'), 3)
  assert.equal(historyLimit(card, 'net.down'), HISTORY_DEFAULT)
  assert.equal(historyLimit(card, 'big.x'), HISTORY_MAX)
  assert.equal(historyLimit(card, 'nope.x'), HISTORY_DEFAULT)
  assert.equal(historyLimit(null, 'main.cpu'), HISTORY_DEFAULT)
})

test('appendHistory：追加新增的点，超出上限丢最旧的，不修改入参', () => {
  const history = { 'main.cpu': [[1, 10], [2, 20]] }
  const limit = () => 3
  const one = appendHistory(history, { 'main.cpu': [3, 30] }, limit)
  assert.deepEqual(one['main.cpu'], [[1, 10], [2, 20], [3, 30]])
  assert.deepEqual(history['main.cpu'], [[1, 10], [2, 20]], '原数组不变')

  const two = appendHistory(one, { 'main.cpu': [4, 40] }, limit)
  assert.deepEqual(two['main.cpu'], [[2, 20], [3, 30], [4, 40]], '超出上限时丢掉最旧的点')

  const same = appendHistory(two, { 'main.cpu': [4, 44] }, limit)
  assert.deepEqual(same['main.cpu'], [[2, 20], [3, 30], [4, 44]], '时间戳相同的点覆盖而不是重复追加（重连后的基线可能已含这个点）')

  const fresh = appendHistory(two, { 'net.down': [9, 1.5] }, limit)
  assert.deepEqual(fresh['net.down'], [[9, 1.5]], '还没有的序列从头建起')
  assert.equal(fresh['main.cpu'], two['main.cpu'], '没动的序列沿用原数组')

  for (const bad of [null, undefined, 'x', [], { 'main.cpu': null }, { 'main.cpu': [5] }, { 'main.cpu': ['5', 1] }, { 'main.cpu': [5, 'x'] }, { 'main.cpu': [5, NaN] }]) {
    assert.equal(appendHistory(two, bad, limit), two, '没有可用的点时原样返回')
  }
  assert.deepEqual(appendHistory({}, { a: [1, 1] }, () => 0).a, [[1, 1]], '上限至少为 1')
})

test('applyCardData：按数据源合并数据与状态，历史按卡片声明的上限截断', () => {
  const entry = entryOf('a', {}, { data: { main: { cpu: 10 }, other: { keep: true } }, status: { main: { ok: true, at: 1 } }, history: { 'main.cpu': [[1, 10], [2, 20], [3, 30]] } })
  const next = applyCardData(entry, { type: 'card.data', id: 'a', sourceId: 'main', data: { cpu: 40 }, status: { ok: true, at: 4 }, history: { 'main.cpu': [4, 40] } })
  assert.notEqual(next, entry)
  assert.equal(next.card, entry.card, '卡片规格不变')
  assert.deepEqual(next.runtime.data, { main: { cpu: 40 }, other: { keep: true } })
  assert.deepEqual(next.runtime.status, { main: { ok: true, at: 4 } })
  assert.deepEqual(next.runtime.history['main.cpu'], [[2, 20], [3, 30], [4, 40]], '该数据源声明最多保留 3 个点')
  assert.deepEqual(entry.runtime.history['main.cpu'], [[1, 10], [2, 20], [3, 30]])
  assert.equal(next.runtime.pendingAuth, entry.runtime.pendingAuth)

  const failed = applyCardData(next, { sourceId: 'main', status: { ok: false, at: 5, error: 'timeout', failures: 1 } })
  assert.deepEqual(failed.runtime.data.main, { cpu: 40 }, '抓取失败的推送不带 data，保留上一次成功的数据')
  assert.equal(failed.runtime.status.main.ok, false)
  assert.equal(failed.runtime.history, next.runtime.history)

  const cleared = applyCardData(next, { sourceId: 'main', data: null })
  assert.equal(cleared.runtime.data.main, null, '明确推来 null 时照收')
  assert.equal(applyCardData(entry, {}), entry, '空推送不产生新对象')
  assert.equal(applyCardData(entry, { data: { cpu: 1 }, status: { ok: true } }), entry, '没有 sourceId 时不知道该放哪，忽略')
})

test('handleFrame：收到帧 → 状态变更', () => {
  const calls = []
  const store = { setLive: patch => calls.push(['live', patch]), applyCardData: frame => calls.push(['data', frame.id]) }
  const notify = { applyNew: (item, unread) => calls.push(['notify.new', item.id, unread]), applyState: unread => calls.push(['notify.state', unread]) }
  const env = { store, notify, reload: () => calls.push(['reload']), now: () => 1000 }
  assert.equal(handleFrame({ type: 'hello', serverTime: 1500, clientId: 'c1' }, env), 'hello')
  assert.equal(handleFrame({ type: 'card.data', id: 'a', sourceId: 'main', data: 1 }, env), 'card.data')
  assert.equal(handleFrame({ type: 'card.data' }, env), 'card.data', '缺 id 的推送被忽略')
  assert.equal(handleFrame({ type: 'cards.changed', reason: 'update', ids: ['a'] }, env), 'cards.changed')
  assert.equal(handleFrame({ type: 'pong' }, env), 'pong')
  assert.equal(handleFrame({ type: 'notify.new', item: { id: 'n1' }, unread: 3 }, env), 'notify.new')
  assert.equal(handleFrame({ type: 'notify.state', unread: 0 }, env), 'notify.state')
  assert.equal(handleFrame({ type: 'future.frame' }, env), null, '不认识的帧类型忽略')
  assert.equal(handleFrame(null, env), null)
  assert.deepEqual(calls, [['live', { clientId: 'c1', clockOffset: 500 }], ['data', 'a'], ['reload'], ['notify.new', 'n1', 3], ['notify.state', 0]])
  // 没接通知仓库的连接（单独挂载看板的老用法）：通知帧认得但不处理，也不抛错
  assert.equal(handleFrame({ type: 'notify.new', item: { id: 'n2' } }, { store, reload: () => {} }), 'notify.new')
  handleFrame({ type: 'hello' }, env)
  assert.deepEqual(calls.at(-1), ['live', { clientId: null, clockOffset: 0 }])
})

test('mergeLoaded：重新拉列表时保留本地拖拽中的布局，没变的卡片沿用原对象', () => {
  const local = [entryOf('a', { layout: { x: 5, y: 2, w: 3, h: 2 } }), entryOf('b'), entryOf('gone')]
  const incoming = [entryOf('a', { layout: { x: 1, y: 1, w: 3, h: 2 }, title: '宿主改了标题' }), entryOf('b'), entryOf('new')]

  const merged = mergeLoaded(incoming, local, new Set(['a']))
  assert.deepEqual(merged.map(entry => entry.card.id), ['a', 'b', 'new'], '顺序与增删以宿主为准')
  assert.deepEqual(merged[0].card.layout, { x: 5, y: 2, w: 3, h: 2 }, '正在拖的卡片保留本地位置')
  assert.equal(merged[0].card.title, '宿主改了标题', '其余字段照常更新')
  assert.equal(merged[1], local[1], '内容没变的卡片沿用本地对象，不会跟着重渲染')
  assert.equal(merged[2], incoming[2])

  const plain = mergeLoaded(incoming, local)
  assert.deepEqual(plain[0].card.layout, { x: 1, y: 1, w: 3, h: 2 }, '没在拖的卡片以宿主的位置为准')
  assert.deepEqual(incoming[0].card.layout, { x: 1, y: 1, w: 3, h: 2 }, '不修改入参')
})

test('仓库：cards.changed 触发的重新拉取不会打断拖拽，也不会覆盖还没确认的布局', async () => {
  let remote = [entryOf('a'), entryOf('b', { layout: { x: 4, y: 1, w: 3, h: 2 } })]
  const store = createBoardStore({ api: { listCards: async () => ({ list: remote }), createCard: async () => ({}) }, storage: null })
  await store.load()

  // 拖拽中：a 的让位预览在第 7 列
  store.setDraft({ id: 'a', kind: 'move', items: { a: { x: 7, y: 1, w: 3, h: 2 }, b: { x: 4, y: 1, w: 3, h: 2 } } })
  remote = [entryOf('a', { title: '改名' }), entryOf('b', { layout: { x: 4, y: 1, w: 3, h: 2 } }), entryOf('c', { layout: { x: 1, y: 5, w: 3, h: 2 } })]
  handleFrame({ type: 'cards.changed', reason: 'create', ids: ['c'] }, { store, reload: () => store.load() })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.getState().list.length, 3, '新卡片进来了')
  assert.equal(store.getEntry('a').card.title, '改名')
  assert.notEqual(store.getState().draft, null, '拖拽预览还在')
  assert.deepEqual(store.getState().draft.items.a, { x: 7, y: 1, w: 3, h: 2 })

  // 松手：本地先生效，提交还在路上时又来一次列表刷新（宿主那边还是旧位置）
  const before = store.applyLayouts([{ id: 'a', x: 7, y: 1, w: 3, h: 2 }])
  assert.deepEqual(before, [{ id: 'a', x: 1, y: 1, w: 3, h: 2 }])
  assert.equal(store.getState().draft, null)
  store.markLayoutPending(['a'], true)
  await store.load()
  assert.deepEqual(store.getEntry('a').card.layout, { x: 7, y: 1, w: 3, h: 2 }, '提交确认之前保留本地位置')
  store.markLayoutPending(['a'], false)
  await store.load()
  assert.deepEqual(store.getEntry('a').card.layout, { x: 1, y: 1, w: 3, h: 2 }, '确认之后以宿主为准')
})

test('仓库：推送只通知对应的卡片，看板级订阅不被触发', async () => {
  const store = createBoardStore({ initial: { status: 'ready', list: [entryOf('a'), entryOf('b')] }, storage: null })
  const seen = { board: 0, a: 0, b: 0, all: 0 }
  store.subscribeBoard(() => { seen.board++ })
  store.subscribe(() => { seen.all++ })
  const offA = store.subscribeCard('a', () => { seen.a++ })
  store.subscribeCard('b', () => { seen.b++ })
  const boardBefore = store.getBoardState()
  const bBefore = store.getEntry('b')

  assert.equal(store.applyCardData({ id: 'a', sourceId: 'main', data: { cpu: 55 }, status: { ok: true, at: 9 }, history: { 'main.cpu': [9, 55] } }), true)
  assert.deepEqual(seen, { board: 0, a: 1, b: 0, all: 1 })
  assert.equal(store.getBoardState(), boardBefore, '看板快照没有换对象，看板组件不会重渲染')
  assert.equal(store.getEntry('b'), bBefore)
  assert.deepEqual(store.getEntry('a').runtime.data.main, { cpu: 55 })
  assert.deepEqual(store.getEntry('a').runtime.history['main.cpu'], [[9, 55]])
  assert.equal(store.getState().list[0], store.getEntry('a'), '完整状态里的列表是最新的')

  assert.equal(store.applyCardData({ id: 'a' }), false, '没有内容的推送不通知')
  assert.equal(store.applyCardData({ id: '不存在', sourceId: 'main', data: 1 }), false)
  assert.deepEqual(seen, { board: 0, a: 1, b: 0, all: 1 })

  assert.equal(store.setRuntime('b', { data: { main: { cpu: 1 } }, status: {}, history: {}, pendingAuth: [] }), true)
  assert.deepEqual(seen, { board: 0, a: 1, b: 1, all: 2 }, '「立即刷新」的结果同样只通知这张卡片')

  // 看板级的变更：改了卡片规格的那张卡片也会收到通知，没变的不会
  store.patchCard('a', { pinned: true })
  assert.deepEqual(seen, { board: 1, a: 2, b: 1, all: 3 })
  assert.notEqual(store.getBoardState(), boardBefore)
  assert.equal(store.getBoardState().list[0].runtime.data.main.cpu, 55, '看板级变更后快照带上了最新的运行时数据')

  store.removeEntry('b')
  assert.deepEqual(seen, { board: 2, a: 2, b: 2, all: 4 }, '被删除的卡片也通知它的订阅者')
  assert.equal(store.getEntry('b'), undefined)

  offA()
  store.applyCardData({ id: 'a', sourceId: 'main', data: { cpu: 60 } })
  assert.equal(seen.a, 2, '取消订阅后不再收到通知')
})

test('仓库：浮层、轻提示、锁定布局与连接状态', () => {
  const saved = new Map([[LOCK_KEY, '1']])
  const storage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) }
  const store = createBoardStore({ initial: { status: 'ready', list: [entryOf('a'), entryOf('h', { hidden: true })] }, storage })
  assert.equal(LOCK_KEY.startsWith('mcx:'), true)
  assert.equal(store.getState().locked, true, '从 localStorage 读回上次的开关')
  store.setLocked(false)
  assert.equal(saved.get(LOCK_KEY), '0')
  assert.equal(store.getState().locked, false)

  const broken = { getItem () { throw new Error('denied') }, setItem () { throw new Error('quota') } }
  const guarded = createBoardStore({ storage: broken })
  assert.equal(guarded.getState().locked, false, '读不到时按未锁定处理')
  assert.doesNotThrow(() => guarded.setLocked(true))
  assert.equal(guarded.getState().locked, true, '写不进去也不影响本次会话内的开关')

  store.openOverlay({ kind: 'detail', id: 'a' })
  assert.deepEqual(store.getState().overlay, { kind: 'detail', id: 'a' })
  store.removeEntry('a')
  assert.equal(store.getState().overlay, null, '卡片没了，它的抽屉跟着关掉')

  const first = store.showToast({ text: '第一条' })
  const second = store.showToast({ text: '第二条', actionLabel: '撤销', duration: 6000 })
  assert.equal(store.getState().toast.text, '第二条', '新的提示替换旧的')
  assert.equal(store.getState().toast.duration, 6000)
  store.dismissToast(first)
  assert.equal(store.getState().toast?.id, second, '旧提示的定时器到点时不会收掉新提示')
  store.dismissToast(second)
  assert.equal(store.getState().toast, null)

  let boardNotified = 0
  store.subscribeBoard(() => { boardNotified++ })
  store.setLive({ status: 'connected' })
  store.setLive({ status: 'connected' })
  assert.equal(boardNotified, 1, '状态没变不通知')
  assert.equal(store.getState().live.status, 'connected')

  assert.deepEqual(visibleLayouts(store.getState().list), [], '隐藏的卡片不占位')
})

test('实时客户端：连接、心跳、推送与不认识的帧', async () => {
  const timers = fakeTimers()
  const { sockets, FakeSocket } = fakeSockets()
  const store = createBoardStore({ initial: { status: 'ready', list: [entryOf('a')] }, api: { listCards: async () => ({ list: [entryOf('a')] }), createCard: async () => ({}) }, storage: null })
  const live = createLiveClient({ store, url: 'ws://host/api/dsh-magic-cards/ws', WebSocketImpl: FakeSocket, timers, isPageVisible: () => true, watchVisibility: () => () => {} })

  live.setIds(['b', 'a', 'a'])
  live.start()
  assert.equal(store.getState().live.status, 'connecting')
  assert.equal(sockets.length, 1)
  assert.equal(sockets[0].url, 'ws://host/api/dsh-magic-cards/ws')
  live.start()
  assert.equal(sockets.length, 1, '重复启动不会开第二条连接')

  sockets[0].open()
  assert.equal(store.getState().live.status, 'connected')
  assert.deepEqual(sockets[0].sent, [{ type: 'view', visible: true, ids: ['a', 'b'] }], '连上后立刻上报视口（去重、排序）')

  timers.advance(PING_INTERVAL_MS)
  assert.deepEqual(sockets[0].sent.at(-1), { type: 'ping' })
  timers.advance(PING_INTERVAL_MS * 2)
  assert.equal(sockets[0].sent.filter(frame => frame.type === 'ping').length, 3, '每 25 秒一次')

  sockets[0].receive({ type: 'hello', serverTime: Date.now(), clientId: 'c9' })
  assert.equal(store.getState().live.clientId, 'c9')
  sockets[0].receive({ type: 'card.data', id: 'a', sourceId: 'main', data: { cpu: 77 }, status: { ok: true, at: 1 }, history: { 'main.cpu': [1, 77] } })
  assert.deepEqual(store.getEntry('a').runtime.data.main, { cpu: 77 })
  assert.doesNotThrow(() => {
    sockets[0].receive('不是 JSON')
    sockets[0].receive({ type: 'future.frame' })
    sockets[0].receive({ type: 'pong' })
  })

  live.stop()
  assert.deepEqual(sockets[0].sent.at(-1), { type: 'view', visible: false, ids: ['a', 'b'] }, '卸载时先告诉宿主页面不可见')
  assert.equal(sockets[0].closed, 1000)
  assert.equal(store.getState().live.status, 'idle')
  assert.equal(timers.pending(), 0, '停止后不留定时器')
})

test('实时客户端：视口变化防抖上报，内容没变不重复发', () => {
  const timers = fakeTimers()
  const { sockets, FakeSocket } = fakeSockets()
  const store = createBoardStore({ storage: null })
  let pageVisible = true
  let onVisibility = null
  const live = createLiveClient({ store, url: 'ws://host/ws', WebSocketImpl: FakeSocket, timers, isPageVisible: () => pageVisible, watchVisibility: listener => { onVisibility = listener; return () => { onVisibility = null } } })
  live.start()
  sockets[0].open()
  const views = () => sockets[0].sent.filter(frame => frame.type === 'view')
  assert.deepEqual(views(), [{ type: 'view', visible: true, ids: [] }])

  live.setIds(['a'])
  live.setIds(['a', 'b'])
  timers.advance(VIEW_DEBOUNCE_MS - 1)
  assert.equal(views().length, 1, '防抖时间内不发')
  live.setIds(['a', 'b', 'c'])
  timers.advance(VIEW_DEBOUNCE_MS - 1)
  assert.equal(views().length, 1, '期间又变了就重新计时')
  timers.advance(1)
  assert.deepEqual(views().at(-1), { type: 'view', visible: true, ids: ['a', 'b', 'c'] })
  assert.equal(views().length, 2, '滚动过程中的多次变化只发最后一次')

  live.setIds(['c', 'b', 'a'])
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.equal(views().length, 2, '同一批卡片换个顺序不算变化')

  pageVisible = false
  onVisibility()
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.deepEqual(views().at(-1), { type: 'view', visible: false, ids: ['a', 'b', 'c'] }, '页面切到后台时上报不可见')
  pageVisible = true
  onVisibility()
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.equal(views().at(-1).visible, true)

  live.stop()
  assert.equal(onVisibility, null, '停止后不再监听页面可见性')
})

test('实时客户端：断线后按退避重连，重连成功重新拉列表并补报视口', async () => {
  const timers = fakeTimers()
  const { sockets, FakeSocket } = fakeSockets()
  let loads = 0
  const store = createBoardStore({ api: { listCards: async () => { loads++; return { list: [entryOf('a')] } }, createCard: async () => ({}) }, storage: null })
  const live = createLiveClient({ store, url: 'ws://host/ws', WebSocketImpl: FakeSocket, timers, isPageVisible: () => true, watchVisibility: () => () => {} })
  live.setIds(['a'])
  live.start()

  // 第一次就连不上（宿主的实时接口还没加载）：停在「连接中」，按 1、2、4 秒退避
  sockets[0].drop()
  assert.equal(store.getState().live.status, 'connecting')
  timers.advance(999)
  assert.equal(sockets.length, 1)
  timers.advance(1)
  assert.equal(sockets.length, 2)
  sockets[1].drop()
  timers.advance(1999)
  assert.equal(sockets.length, 2)
  timers.advance(1)
  assert.equal(sockets.length, 3)
  sockets[2].drop()
  timers.advance(4000)
  assert.equal(sockets.length, 4)

  sockets[3].open()
  assert.equal(store.getState().live.status, 'connected')
  assert.equal(loads, 0, '首次连上不额外拉列表（看板挂载时已经拉过）')
  assert.deepEqual(sockets[3].sent, [{ type: 'view', visible: true, ids: ['a'] }])

  // 连上之后断开：显示「重连中」，退避从 1 秒重新开始
  sockets[3].drop()
  assert.equal(store.getState().live.status, 'reconnecting')
  timers.advance(PING_INTERVAL_MS / 25)
  assert.equal(sockets.length, 5, '退避计数在连上后清零')
  assert.equal(sockets[3].sent.filter(frame => frame.type === 'ping').length, 0, '断开后停止心跳')
  sockets[4].open()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(loads, 1, '重连成功后重新拉一次列表作为基线')
  assert.deepEqual(sockets[4].sent[0], { type: 'view', visible: true, ids: ['a'] }, '新连接上重新上报视口，即使内容没变')
  assert.equal(store.getState().list.length, 1)

  // 很久都连不上时间隔封顶 30 秒
  sockets[4].drop()
  for (let i = 0; i < 8; i++) {
    timers.advance(BACKOFF_MAX_MS)
    sockets.at(-1).drop()
  }
  const count = sockets.length
  timers.advance(BACKOFF_MAX_MS - 1)
  assert.equal(sockets.length, count)
  timers.advance(1)
  assert.equal(sockets.length, count + 1)

  live.stop()
  timers.advance(BACKOFF_MAX_MS * 2)
  assert.equal(sockets.length, count + 1, '停止后不再重连')
  // 停止前已经断开的旧连接晚到的事件不应再触发重连
  sockets.at(-1).drop()
  timers.advance(BACKOFF_MAX_MS * 2)
  assert.equal(sockets.length, count + 1)
})

test('实时客户端：运行环境没有 WebSocket 或构造失败时不抛错，连不上期间退回定时拉取', async () => {
  let loads = 0
  const store = createBoardStore({ api: { listCards: async () => { loads++; return { list: [] } }, createCard: async () => ({}) }, storage: null })
  const timers = fakeTimers()
  let pageVisible = true
  const offline = createLiveClient({ store, url: null, WebSocketImpl: null, timers, isPageVisible: () => pageVisible, watchVisibility: () => () => {} })
  assert.doesNotThrow(() => offline.start())
  assert.equal(store.getState().live.status, 'offline')
  timers.advance(POLL_FALLBACK_MS - 1)
  assert.equal(loads, 0)
  timers.advance(1)
  assert.equal(loads, 1, '没有实时连接时每 30 秒拉一次列表')
  pageVisible = false
  timers.advance(POLL_FALLBACK_MS * 3)
  assert.equal(loads, 1, '页面在后台时不拉')
  pageVisible = true
  timers.advance(POLL_FALLBACK_MS)
  assert.equal(loads, 2)
  offline.stop()
  timers.advance(POLL_FALLBACK_MS * 3)
  assert.equal(loads, 2, '停止后不再拉')
  assert.equal(timers.pending(), 0)
  await new Promise(resolve => setImmediate(resolve))

  let attempts = 0
  class Throwing { constructor () { attempts++; throw new Error('blocked') } }
  const blocked = createLiveClient({ store, url: 'ws://host/ws', WebSocketImpl: Throwing, timers, isPageVisible: () => true, watchVisibility: () => () => {} })
  assert.doesNotThrow(() => blocked.start())
  timers.advance(1000)
  assert.equal(attempts, 2, '构造失败同样按退避重试')
  blocked.stop()
  assert.equal(timers.pending(), 0)
})

test('应用级连接：看板没显示时连着但不可见、不订阅卡片，只收通知；看板挂载后复用同一条连接切成可见', async () => {
  const timers = fakeTimers()
  const { sockets, FakeSocket } = fakeSockets()
  let cardLoads = 0
  let notifyLoads = 0
  const store = createBoardStore({ initial: { status: 'ready', list: [entryOf('a')] }, api: { listCards: async () => { cardLoads++; return { list: [entryOf('a')] } }, createCard: async () => ({}) }, storage: null })
  const notify = createNotifyStore({ api: { listNotifications: async () => { notifyLoads++; return { list: [], unread: 0 } }, markNotificationsRead: async () => ({ unread: 0 }) }, isPageVisible: () => true, watchVisibility: () => () => {} })
  let pageVisible = true
  let onVisibility = null
  const live = createLiveClient({ store, notify, boardShown: false, url: 'ws://host/ws', WebSocketImpl: FakeSocket, timers, isPageVisible: () => pageVisible, watchVisibility: listener => { onVisibility = listener; return () => {} } })
  const views = index => sockets[index].sent.filter(frame => frame.type === 'view')

  live.start()
  assert.equal(live.isRunning(), true)
  assert.equal(live.isBoardShown(), false)
  sockets[0].open()
  assert.deepEqual(views(0), [{ type: 'view', visible: false, ids: [] }], '看板没显示：上报不可见，不带任何卡片')

  // 看板卸载期间：通知照收，cards.changed 不触发拉列表
  sockets[0].receive({ type: 'notify.new', item: { id: 'n1', at: '2026-12-24T10:00:00.000Z', title: '构建机连续 3 次检查失败', level: 'err', read: false }, unread: 1 })
  assert.equal(notify.getUnread(), 1, '看板卸载后通知仓库仍在更新')
  assert.equal(notify.getState().list[0].title, '构建机连续 3 次检查失败')
  sockets[0].receive({ type: 'cards.changed', reason: 'update', ids: ['a'] })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cardLoads, 0, '看板没显示时不拉卡片列表（它挂载时会自己拉）')
  live.setIds(['a'])
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.equal(views(0).length, 1, '看板没显示时视口变化不上报')

  // 看板挂载：同一条连接，立刻切成可见
  live.setBoardShown(true)
  assert.equal(sockets.length, 1, '复用同一条连接')
  assert.deepEqual(views(0).at(-1), { type: 'view', visible: true, ids: ['a'] }, '不等防抖，马上告诉宿主可以推数据了')
  live.setBoardShown(true)
  assert.equal(views(0).length, 2, '重复切换不重复上报')
  sockets[0].receive({ type: 'cards.changed', reason: 'update', ids: ['a'] })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cardLoads, 1, '看板显示着时 cards.changed 照常重新拉列表')

  // 整个页面切到后台：连接保持，上报不可见
  pageVisible = false
  onVisibility()
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.deepEqual(views(0).at(-1), { type: 'view', visible: false, ids: ['a'] })
  assert.equal(sockets[0].closed, null, '页面在后台时不断开')
  pageVisible = true
  onVisibility()
  timers.advance(VIEW_DEBOUNCE_MS)

  // 看板卸载：连接留着，只切回不可见
  live.setBoardShown(false)
  assert.deepEqual(views(0).at(-1), { type: 'view', visible: false, ids: [] })
  assert.equal(sockets[0].closed, null)
  assert.equal(store.getState().live.status, 'connected')
  sockets[0].receive({ type: 'notify.state', unread: 0 })
  assert.equal(notify.getUnread(), 0)

  // 断线重连：通知要重新拉一次对账；卡片列表在看板没显示时不拉
  sockets[0].drop()
  timers.advance(1000)
  sockets[1].open()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(notifyLoads, 1, '重连后重新拉通知')
  assert.equal(cardLoads, 1)
  assert.deepEqual(views(1), [{ type: 'view', visible: false, ids: [] }])

  // 连不上期间的兜底轮询也带上通知
  sockets[1].drop()
  timers.advance(POLL_FALLBACK_MS)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(notifyLoads >= 2, '实时连接断着时定时拉通知，角标不至于停住')
  assert.equal(cardLoads, 1)

  live.stop()
  assert.equal(live.isRunning(), false)
  assert.equal(store.getState().live.status, 'idle')
  assert.equal(timers.pending(), 0)
})
