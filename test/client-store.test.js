/*
 * @Description: 页面端请求封装与状态仓库测试：错误归一、列表整理、筛选与计数、加载竞态、示例卡片写入
 * @Author: Yohann
 * @Date: 2026-12-24 17:00:00
 * @FilePath: /test/client-store.test.js
 */
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { ApiError, createCard, listCards, request } from '../src/client/api.js'
import {
  createBoardStore,
  FILTER_ALL,
  FILTER_HIDDEN,
  normalizeEntry,
  normalizeListData,
  resolveFilter,
  selectEntries,
  summarize,
  toErrorState
} from '../src/client/store.js'
import { hasOverlap } from '../src/shared/layout.js'
import { sampleCards } from '../src/shared/samples.js'

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

/** 用固定响应替换 fetch，并记录每次调用 */
function stubFetch (handler) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return handler(url, init)
  }
  return calls
}

const json = (status, body) => ({ status, json: async () => body })
const entryOf = card => ({ card, runtime: { data: {}, status: {}, history: {}, pendingAuth: [] } })
const sampleList = () => sampleCards({ now: Date.parse('2026-12-24T14:00:00+08:00') }).map(entryOf)

test('request：成功时解包 data；带请求体时用 POST 并声明 JSON', async () => {
  const calls = stubFetch(() => json(200, { code: 0, msg: 'success', data: { list: [] } }))
  assert.deepEqual(await listCards(), { list: [] })
  assert.equal(calls[0].url, '/api/dsh-magic-cards/cards')
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(calls[0].init.body, undefined)

  await createCard({ title: 'x' })
  assert.equal(calls[1].init.method, 'POST')
  assert.equal(calls[1].init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[1].init.body), { title: 'x' })

  await request('/cards/c_1', { method: 'DELETE' })
  assert.equal(calls[2].init.method, 'DELETE')
})

test('request：各种失败都归一成 ApiError', async () => {
  stubFetch(() => { throw new TypeError('Failed to fetch') })
  await assert.rejects(listCards(), err => err instanceof ApiError && err.kind === 'network' && err.message === 'Failed to fetch')

  stubFetch(() => ({ status: 404, json: async () => { throw new SyntaxError('not json') } }))
  await assert.rejects(listCards(), err => err instanceof ApiError && err.kind === 'http' && err.status === 404)

  stubFetch(() => json(200, '<html>'))
  await assert.rejects(listCards(), err => err.kind === 'http' && err.status === 200, '不是约定结构的响应按 HTTP 层失败处理')

  // 宿主在非 2xx 时响应体仍是 { code, msg, data }，要取出其中的业务码与原因
  stubFetch(() => json(400, { code: 1001, msg: '卡片校验失败：skin 皮肤不对', data: { errors: [{ path: 'skin', message: '皮肤不对' }] } }))
  await assert.rejects(createCard({}), err => {
    assert.equal(err.kind, 'api')
    assert.equal(err.status, 400)
    assert.equal(err.code, 1001)
    assert.equal(err.message, '卡片校验失败：skin 皮肤不对')
    assert.deepEqual(err.errors, [{ path: 'skin', message: '皮肤不对' }])
    return true
  })

  stubFetch(() => json(404, { code: 1404, msg: '卡片 x 不存在', data: null }))
  await assert.rejects(request('/cards/x'), err => err.kind === 'api' && err.status === 404 && err.code === 1404 && err.errors.length === 0)

  stubFetch(() => { throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }) })
  await assert.rejects(listCards(), err => err.kind === 'aborted')
})

test('normalizeEntry / normalizeListData：补齐运行时信息，丢弃不是卡片的项', () => {
  assert.equal(normalizeEntry(null), null)
  assert.equal(normalizeEntry({ card: { title: '没有 id' } }), null)
  assert.deepEqual(normalizeEntry({ card: { id: 'c_1' } }).runtime, { data: {}, status: {}, history: {}, pendingAuth: [], authorized: null, secrets: {}, rules: {} })
  const full = normalizeEntry({ card: { id: 'c_1' }, runtime: { data: { main: 1 }, status: [], history: null, pendingAuth: [{ kind: 'file' }], secrets: { token: true } } })
  assert.deepEqual(full.runtime, { data: { main: 1 }, status: {}, history: {}, pendingAuth: [{ kind: 'file' }], authorized: null, secrets: { token: true }, rules: {} })
  const m6 = normalizeEntry({ card: { id: 'c_1' }, runtime: { authorized: [{ where: 'onClick' }], rules: { r1: { lastFiredAt: null, matched: false } } } })
  assert.deepEqual(m6.runtime.authorized, [{ where: 'onClick' }], '宿主给了已授权项就带上')
  assert.deepEqual(m6.runtime.rules, { r1: { lastFiredAt: null, matched: false } })
  assert.deepEqual(normalizeEntry({ card: { id: 'c_1' }, runtime: { secrets: ['x'] } }).runtime.secrets, {}, '密钥状态不是对象时按都未设置')
  assert.deepEqual(normalizeListData(undefined), { list: [], softLimit: 100 })
  assert.deepEqual(normalizeListData({ list: 'x', softLimit: -1 }), { list: [], softLimit: 100 })
  const data = normalizeListData({ list: [{ card: { id: 'a' } }, 'bad', { card: null }], softLimit: 30 })
  assert.equal(data.list.length, 1)
  assert.equal(data.softLimit, 30)
})

test('summarize / resolveFilter：标签按未隐藏的卡片动态计数', () => {
  const list = sampleList()
  assert.deepEqual(summarize(list), {
    visible: 11,
    hidden: 2,
    tags: [{ tag: '监控', count: 5 }, { tag: '资讯', count: 2 }, { tag: '工作', count: 3 }]
  })
  assert.deepEqual(summarize([]), { visible: 0, hidden: 0, tags: [] })
  assert.deepEqual(resolveFilter({ kind: 'tag', tag: '资讯' }, list), { kind: 'tag', tag: '资讯' })
  assert.equal(resolveFilter({ kind: 'tag', tag: '不存在' }, list), FILTER_ALL)
  assert.equal(resolveFilter({ kind: 'hidden' }, list), FILTER_HIDDEN)
  assert.equal(resolveFilter(undefined, list), FILTER_ALL)
  assert.equal(resolveFilter({ kind: '乱写' }, list), FILTER_ALL)
})

test('selectEntries：全部按原位置，标签与已隐藏视图重新紧凑排布', () => {
  const list = sampleList()
  const all = selectEntries(list, FILTER_ALL)
  assert.equal(all.length, 11)
  assert.ok(all.every(entry => entry.card.hidden === false))
  assert.deepEqual(all.map(entry => entry.layout), all.map(entry => entry.card.layout))
  assert.notEqual(all[0].layout, all[0].card.layout, '返回的是副本，不会被误改到卡片规格上')

  const news = selectEntries(list, { kind: 'tag', tag: '资讯' })
  assert.deepEqual(news.map(entry => entry.card.title), ['前端周刊', '仓库动态摘要'])
  assert.deepEqual(news.map(entry => entry.layout), [{ x: 1, y: 1, w: 3, h: 3 }, { x: 4, y: 1, w: 6, h: 2 }])

  const monitor = selectEntries(list, { kind: 'tag', tag: '监控' })
  assert.equal(monitor.length, 5)
  assert.equal(monitor[0].card.title, 'CPU 使用率')
  assert.deepEqual(monitor[0].layout, { x: 1, y: 1, w: 3, h: 2 }, '置顶的排最前')
  assert.equal(hasOverlap(monitor.map(entry => entry.layout)), false)

  const hidden = selectEntries(list, FILTER_HIDDEN)
  assert.deepEqual(hidden.map(entry => entry.card.title), ['美元兑人民币', 'D 盘空间'])
  assert.deepEqual(hidden.map(entry => entry.layout), [{ x: 1, y: 1, w: 3, h: 2 }, { x: 4, y: 1, w: 3, h: 2 }], '与设计稿「已隐藏」状态的位置一致')
  assert.deepEqual(selectEntries([], FILTER_ALL), [])
})

test('toErrorState：任何抛出物都变成可序列化的普通对象', () => {
  assert.deepEqual(toErrorState(new ApiError('HTTP 404', { kind: 'http', status: 404 })), { message: 'HTTP 404', kind: 'http', status: 404, code: null })
  assert.deepEqual(toErrorState(new Error('boom')), { message: 'boom', kind: 'unknown', status: 0, code: null })
  assert.deepEqual(toErrorState('文本'), { message: '文本', kind: 'unknown', status: 0, code: null })
})

test('仓库：加载成功 / 失败 / 重试，订阅者收到通知', async () => {
  let mode = 'fail'
  const api = {
    listCards: async () => {
      if (mode === 'fail') throw new ApiError('HTTP 404', { kind: 'http', status: 404 })
      return { list: sampleList(), softLimit: 100 }
    },
    createCard: async () => ({})
  }
  const store = createBoardStore({ api })
  let notified = 0
  const off = store.subscribe(() => { notified++ })
  assert.equal(store.getState().status, 'idle')

  const pending = store.load()
  assert.equal(store.getState().status, 'loading')
  assert.equal(await pending, false)
  assert.equal(store.getState().status, 'error')
  assert.deepEqual(store.getState().error, { message: 'HTTP 404', kind: 'http', status: 404, code: null })

  mode = 'ok'
  assert.equal(await store.load(), true)
  assert.equal(store.getState().status, 'ready')
  assert.equal(store.getState().error, null)
  assert.equal(store.getState().list.length, 13)
  assert.ok(notified >= 4)

  store.setFilter({ kind: 'tag', tag: '工作' })
  assert.deepEqual(store.getState().filter, { kind: 'tag', tag: '工作' })
  store.setFilter({ kind: 'tag', tag: '没有这个标签' })
  assert.equal(store.getState().filter, FILTER_ALL)

  // 已有数据时刷新失败：保留看板，只记录错误
  mode = 'fail'
  assert.equal(await store.load(), false)
  assert.equal(store.getState().status, 'ready')
  assert.equal(store.getState().list.length, 13)
  assert.equal(store.getState().error.status, 404)

  off()
  const before = notified
  mode = 'ok'
  await store.load()
  assert.equal(notified, before, '取消订阅后不再收到通知')
})

test('仓库：连续两次加载只认后一次的结果；筛选的标签消失后退回全部', async () => {
  const resolvers = []
  const api = { listCards: () => new Promise(resolve => resolvers.push(resolve)), createCard: async () => ({}) }
  const store = createBoardStore({ api, initial: { filter: { kind: 'tag', tag: '资讯' } } })
  const first = store.load()
  const second = store.load()
  resolvers[1]({ list: sampleList().slice(0, 2) })
  assert.equal(await second, true)
  resolvers[0]({ list: sampleList() })
  assert.equal(await first, false)
  assert.equal(store.getState().list.length, 2, '先发起、后返回的旧响应不能覆盖新结果')
  assert.equal(store.getState().filter, FILTER_ALL, '前两张卡片里没有「资讯」标签')
})

test('仓库：逐张写入示例卡片并刷新；中途失败时报告写到第几张', async () => {
  const saved = []
  let failAt = -1
  const progress = []
  const api = {
    listCards: async () => ({ list: saved.map(entryOf) }),
    createCard: async card => {
      if (saved.length === failAt) throw new ApiError('卡片校验失败：skin 皮肤不对', { kind: 'api', status: 400, code: 1001 })
      saved.push(card)
      return entryOf(card)
    }
  }
  const store = createBoardStore({ api })
  store.subscribe(() => progress.push(store.getState().seed.done))
  await store.load()
  assert.equal(store.getState().list.length, 0)

  assert.equal(await store.seedSamples(), true)
  assert.equal(saved.length, 13)
  assert.deepEqual(saved.map(card => card.title).slice(0, 3), ['CPU 使用率', '内存', '网络流量'], '按顺序一张一张写')
  assert.deepEqual(store.getState().seed, { status: 'done', done: 13, total: 13, error: null })
  assert.equal(store.getState().list.length, 13, '写完后刷新了列表')
  assert.ok(progress.includes(1) && progress.includes(12), '写入过程中进度逐步更新')

  saved.length = 0
  failAt = 3
  const failing = createBoardStore({ api })
  assert.equal(await failing.seedSamples(), false)
  assert.equal(saved.length, 3)
  assert.equal(failing.getState().seed.status, 'error')
  assert.equal(failing.getState().seed.done, 3)
  assert.equal(failing.getState().seed.error.code, 1001)
  assert.equal(failing.getState().list.length, 3, '已写入的卡片照样显示出来')
})
