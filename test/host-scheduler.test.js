/*
 * @Description: 调度器测试（假时钟）：到期执行、并发上限、去重、最小间隔、可见性降频与暂停、失败退避、隐藏卡片、手动刷新、授权闸门、历史与运行态接入、跳过与不可用、自己排队的类型
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /test/host-scheduler.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createAuthz } from '../src/host/authz.js'
import { createCardService } from '../src/host/cards.js'
import { createEngine } from '../src/host/engine.js'
import { createHistory } from '../src/host/history.js'
import { createRegistry } from '../src/host/registry.js'
import {
  alignNext,
  createScheduler,
  INVISIBLE_INTERVAL_MS,
  MANUAL_THROTTLE_MS,
  MIN_WAKE_MS,
  RUN_TIMEOUT_MS,
  stableStringify,
  TEST_TIMEOUT_BROWSER_MS,
  TEST_TIMEOUT_MS
} from '../src/host/scheduler.js'
import { skipError, unavailableError } from '../src/host/skip.js'
import { createCardStore } from '../src/host/store.js'
import { MAX_CONCURRENCY } from '../src/shared/limits.js'
import { normalizeCard } from '../src/shared/spec.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-sched-'))
const stores = []
after(async () => {
  await Promise.all(stores.map(store => store.flush()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

// 本地时间的整点：既是 10 秒也是 1 分钟的整数倍，间隔对齐后的时刻好算
const T0 = new Date(2026, 11, 24, 8, 0, 0, 0).getTime()

/** 让已经就绪的 Promise 回调全部跑完 */
const settle = () => new Promise(resolve => setImmediate(resolve))

/** 假时钟：时间只在 advance 时前进，定时器按到点顺序触发 */
function fakeClock (start = T0) {
  let t = start
  let seq = 0
  const timers = new Map()
  return {
    now: () => t,
    setTimer (fn, ms) {
      const handle = { id: ++seq, at: t + ms, fn, unref () {} }
      timers.set(handle.id, handle)
      return handle
    },
    clearTimer (handle) { if (handle) timers.delete(handle.id) },
    timers: () => timers.size,
    async advance (ms) {
      const end = t + ms
      await settle()
      for (;;) {
        let next = null
        for (const handle of timers.values()) {
          if (handle.at <= end && (next === null || handle.at < next.at)) next = handle
        }
        if (!next) break
        timers.delete(next.id)
        t = Math.max(t, next.at)
        next.fn()
        await settle()
      }
      t = end
      await settle()
    }
  }
}

/**
 * 一套调度器 + 桩数据源。桩的行为由 impl[type] 决定，缺省立即返回 { n: 第几次调用 }
 * @param {{ authz?: object, history?: object, impl?: Record<string, Function>, services?: object, secrets?: object }} [options]
 */
function setup ({ authz = createAuthz(), history, impl = {}, services, secrets } = {}) {
  const clock = fakeClock()
  /** @type {Array<{ type: string, config: any, at: number, signal: AbortSignal, env: any }>} */
  const calls = []
  const types = ['static', 'system', 'http', 'html', 'rss', 'file', 'command', 'dsh', 'browser', 'ai']
  const registry = createRegistry(types.map(type => ({
    type,
    describe: { summary: type, config: [], output: '' },
    run (config, env) {
      calls.push({ type, config, at: clock.now(), signal: env.signal, env })
      return impl[type] ? impl[type](config, env, calls.length) : Promise.resolve({ n: calls.length })
    }
  })))
  const events = []
  const scheduler = createScheduler({ registry, history, authz, services, secrets, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  scheduler.on(event => events.push(event))
  const count = type => calls.filter(call => call.type === type).length
  /** 替用户确认一张卡片上的全部待授权内容（浏览器抓取的站点等），返回卡片本身方便链式使用 */
  const allow = item => { authz.grant(item, 'all'); return item }
  return { clock, calls, events, scheduler, registry, count, impl, authz, allow }
}

/** 可以从外部决定何时完成的 Promise */
function deferred () {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

let cardSeq = 0
/** 归一化后的卡片；sources 里的 schedule 缺省为每 10 秒 */
function card (sources, over = {}) {
  return normalizeCard({
    id: `c_${++cardSeq}`,
    title: '测试',
    sources: sources.map((source, index) => ({ id: index === 0 ? 'main' : `s${index}`, schedule: { mode: 'interval', every: 10, unit: 's' }, config: {}, ...source })),
    ...over
  })
}

test('scheduler：工具函数 stableStringify 与 alignNext', () => {
  assert.equal(stableStringify({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } }), stableStringify({ a: { c: null, d: [1, { y: 2, z: 1 }] }, b: 1 }))
  assert.notEqual(stableStringify({ a: [1, 2] }), stableStringify({ a: [2, 1] }), '数组顺序有意义')
  assert.equal(stableStringify(undefined), 'null')
  assert.equal(alignNext(T0, 10000), T0 + 10000)
  assert.equal(alignNext(T0 + 3000, 10000), T0 + 10000, '不到半个间隔：对齐到下一格')
  assert.equal(alignNext(T0 + 5001, 10000), T0 + 20000, '超过半个间隔：再往后一格，避免两次执行挨得太近')
})

test('scheduler：建卡后立即执行一次，之后按间隔到期执行；只用一个定时器', async () => {
  const { clock, scheduler, events, count } = setup()
  const a = card([{ type: 'http', config: { url: 'https://a.test/' } }])
  const b = card([{ type: 'http', config: { url: 'https://b.test/' }, schedule: { mode: 'interval', every: 1, unit: 'm' } }])
  scheduler.applyCard(a)
  scheduler.applyCard(b)
  await clock.advance(0)
  assert.equal(count('http'), 2)
  assert.equal(clock.timers(), 1, '两个任务共用一个定时器')
  assert.deepEqual(scheduler.getRuntime(a.id).data, { main: { n: 1 } })
  assert.equal(scheduler.getRuntime(a.id).status.main.ok, true)
  assert.equal(scheduler.getRuntime(a.id).status.main.at, new Date(T0).toISOString())
  assert.deepEqual(events.map(event => [event.type, event.id, event.sourceId]), [['card.data', a.id, 'main'], ['card.data', b.id, 'main']])

  await clock.advance(9999)
  assert.equal(count('http'), 2, '没到期不执行')
  await clock.advance(1)
  assert.equal(count('http'), 3)
  await clock.advance(50000)
  assert.equal(count('http'), 2 + 6 + 1, 'a 每 10 秒一次共 6 次，b 每分钟一次')
  assert.equal(clock.timers(), 1)
  assert.equal(scheduler.stats().executed, 9)

  scheduler.dispose()
  assert.equal(clock.timers(), 0, 'dispose 后不留定时器')
  await clock.advance(60000)
  assert.equal(count('http'), 9)
})

test('scheduler：唤醒间隔不小于 250 毫秒', async () => {
  const { clock, scheduler } = setup()
  const handles = []
  const raw = clock.setTimer
  const spy = createScheduler({
    registry: createRegistry([{ type: 'http', describe: {}, run: async () => ({}) }]),
    now: clock.now,
    setTimer: (fn, ms) => { handles.push(ms); return raw(fn, ms) },
    clearTimer: clock.clearTimer
  })
  spy.applyCard(card([{ type: 'http', config: { url: 'https://a.test/' } }]))
  await clock.advance(9900)
  // 距离到期只剩 100 毫秒时又来了一张卡片，触发重新定时
  spy.applyCard(card([{ type: 'http', config: { url: 'https://b.test/' } }]))
  await clock.advance(0)
  assert.ok(handles.length > 0)
  assert.ok(handles.every(ms => ms >= MIN_WAKE_MS), JSON.stringify(handles))
  spy.dispose()
  scheduler.dispose()
})

test('scheduler：并发上限内执行，超出的排队；system 不占抓取名额；同一任务不重入', async () => {
  const gates = []
  const { clock, scheduler, count, calls } = setup({
    impl: {
      http: () => { const gate = deferred(); gates.push(gate); return gate.promise },
      system: async () => ({ cpu: 1 })
    }
  })
  const cards = Array.from({ length: 6 }, (_, index) => card([{ type: 'http', config: { url: `https://x.test/${index}` } }]))
  for (const item of cards) scheduler.applyCard(item)
  await clock.advance(0)
  assert.equal(MAX_CONCURRENCY, 4)
  assert.equal(count('http'), 4)
  assert.deepEqual({ running: scheduler.stats().running, queued: scheduler.stats().queued }, { running: 4, queued: 2 })

  const sys = card([{ type: 'system', config: { metrics: ['cpu'] }, schedule: { mode: 'interval', every: 2, unit: 's' } }], { rules: [{ when: { changed: 'main.cpu' }, actions: [{ type: 'notify' }] }] })
  scheduler.applyCard(sys)
  await clock.advance(0)
  assert.equal(count('system'), 1, '抓取名额占满时本机采样照常进行')

  // 执行很久：到期时间早就过了，仍然只有一次在跑
  await clock.advance(35000)
  assert.equal(count('http'), 4)
  assert.equal(scheduler.stats().running, 4)

  gates[0].resolve({ ok: 1 })
  await clock.advance(0)
  assert.equal(count('http'), 5, '腾出一个名额，队首补上')
  assert.equal(calls.filter(call => call.type === 'http')[4].config.url, 'https://x.test/4', '先进先出')
  assert.equal(scheduler.stats().queued, 1)
  for (const gate of gates) gate.resolve({ ok: 1 })
  await clock.advance(0)
  assert.equal(scheduler.stats().queued, 0)
  scheduler.dispose()
})

test('scheduler：类型与展开后的配置完全相同的任务只执行一次，结果分发给各任务', async () => {
  const { clock, scheduler, count, events } = setup()
  const params = url => ({ schema: [{ key: 'u', type: 'url' }], values: { u: url } })
  const a = card([{ type: 'http', config: { url: '{{params.u}}', headers: { a: '1', b: '2' } } }], { params: params('https://same.test/') })
  // 配置写法不同（直接写死地址、键顺序不同），展开后一样
  const b = card([{ type: 'http', config: { headers: { b: '2', a: '1' }, url: 'https://same.test/' } }])
  const c = card([{ type: 'http', config: { url: '{{params.u}}', headers: { a: '1', b: '2' } } }], { params: params('https://other.test/') })
  // 类型不同，配置相同：不合并
  const d = card([{ type: 'html', config: { headers: { b: '2', a: '1' }, url: 'https://same.test/' }, schedule: { mode: 'interval', every: 1, unit: 'm' } }])
  for (const item of [a, b, c, d]) scheduler.applyCard(item)
  await clock.advance(0)
  assert.equal(count('http'), 2, 'a 与 b 合并成一次，加上 c 共两次')
  assert.equal(count('html'), 1)
  assert.equal(scheduler.stats().deduped, 1)

  await clock.advance(10000)
  assert.equal(count('http'), 4, '间隔对齐后 a 与 b 同时到期，仍然合并')
  assert.equal(scheduler.stats().deduped, 2)
  assert.deepEqual(scheduler.getRuntime(a.id).data, scheduler.getRuntime(b.id).data, '两张卡片拿到同一份结果')
  assert.notDeepEqual(scheduler.getRuntime(a.id).data, scheduler.getRuntime(c.id).data)
  const latest = events.filter(event => event.id === a.id || event.id === b.id).slice(-2)
  assert.deepEqual(latest.map(event => event.id).sort(), [a.id, b.id].sort())

  // 结果是各自的副本，互不影响
  scheduler.getRuntime(a.id).data.main.n = -1
  assert.notEqual(scheduler.getRuntime(a.id).data.main.n, -1)
  scheduler.dispose()
})

test('scheduler：同时建好的相同任务在排队与执行期间合并', async () => {
  const gate = deferred()
  const { clock, scheduler, count } = setup({ impl: { http: () => gate.promise } })
  const a = card([{ type: 'http', config: { url: 'https://slow.test/' } }])
  const b = card([{ type: 'http', config: { url: 'https://slow.test/' } }])
  scheduler.applyCard(a)
  await clock.advance(0)
  scheduler.applyCard(b)
  await clock.advance(0)
  assert.equal(count('http'), 1, 'a 的请求还没回来，b 并入同一次执行')
  gate.resolve({ price: 9 })
  await clock.advance(0)
  assert.deepEqual(scheduler.getRuntime(a.id).data, { main: { price: 9 } })
  assert.deepEqual(scheduler.getRuntime(b.id).data, { main: { price: 9 } })
  scheduler.dispose()
})

test('scheduler：间隔小于类型最小间隔时按最小间隔执行', async () => {
  const { clock, scheduler, count } = setup()
  const fast = card([{ type: 'http', config: { url: 'https://a.test/' }, schedule: { mode: 'interval', every: 1, unit: 's' } }])
  const page = card([{ type: 'html', config: { url: 'https://a.test/' }, schedule: { mode: 'interval', every: 5, unit: 's' } }])
  const sys = card([{ type: 'system', schedule: { mode: 'interval', every: 0.5, unit: 's' } }])
  for (const item of [fast, page, sys]) scheduler.applyCard(item)
  scheduler.setVisible('page', { visible: true, ids: [sys.id] })
  await clock.advance(0)
  assert.deepEqual([count('http'), count('html'), count('system')], [1, 1, 1])
  await clock.advance(60000)
  assert.equal(count('http'), 1 + 6, 'http 最小 10 秒')
  assert.equal(count('html'), 1 + 1, 'html 最小 60 秒')
  assert.equal(count('system'), 1 + 30, 'system 最小 2 秒')
  scheduler.dispose()
})

test('scheduler：system 只在卡片可见时按自身间隔执行；不可见且无规则时暂停', async () => {
  const { clock, scheduler, count } = setup()
  const sys = card([{ type: 'system', schedule: { mode: 'interval', every: 2, unit: 's' } }])
  const web = card([{ type: 'http', config: { url: 'https://a.test/' } }])
  scheduler.applyCard(sys)
  scheduler.applyCard(web)
  await clock.advance(30000)
  assert.equal(count('system'), 0, '没有页面在看，也没有告警规则：不采样')
  assert.equal(count('http'), 4, '其余类型不受可见性影响')
  assert.equal(scheduler.stats().paused, 1)
  assert.deepEqual(scheduler.getRuntime(sys.id).data, {})

  scheduler.setVisible('page-1', { visible: true, ids: [sys.id] })
  await clock.advance(0)
  assert.equal(count('system'), 1, '变为可见后立即补一次')
  assert.equal(scheduler.stats().paused, 0)
  assert.equal(scheduler.stats().visibleCards, 1)
  await clock.advance(10000)
  assert.equal(count('system'), 1 + 5)

  // 页面切到后台：visible 为 false 时 ids 不算数
  scheduler.setVisible('page-1', { visible: false, ids: [sys.id] })
  await clock.advance(120000)
  assert.equal(count('system'), 6)

  // 两个页面都在看，关掉一个不受影响；都不看了才暂停
  scheduler.setVisible('page-1', { visible: true, ids: [sys.id] })
  scheduler.setVisible('page-2', { visible: true, ids: [sys.id, 'c_unknown'] })
  await clock.advance(0)
  assert.equal(count('system'), 7)
  scheduler.dropClient('page-1')
  await clock.advance(4000)
  assert.equal(count('system'), 9)
  // 卡片滚出视口
  scheduler.setVisible('page-2', { visible: true, ids: [] })
  await clock.advance(60000)
  assert.equal(count('system'), 9)
  scheduler.dropClient('page-2')
  scheduler.dropClient('never-connected')
  assert.equal(scheduler.stats().clients, 0)
  scheduler.dispose()
})

test('scheduler：不可见但带告警规则的 system 降到每分钟；重新可见且数据过期时立即补一次', async () => {
  const { clock, scheduler, count } = setup()
  const sys = card(
    [{ type: 'system', schedule: { mode: 'interval', every: 2, unit: 's' } }],
    { rules: [{ when: { all: [{ field: 'main.cpu', op: 'gt', value: 90 }] }, actions: [{ type: 'notify' }] }] }
  )
  scheduler.applyCard(sys)
  await clock.advance(0)
  assert.equal(count('system'), 1)
  assert.equal(INVISIBLE_INTERVAL_MS, 60000)
  await clock.advance(180000)
  assert.equal(count('system'), 1 + 3, '每分钟一次，只为告警规则服务')

  await clock.advance(30000)
  scheduler.setVisible('page', { visible: true, ids: [sys.id] })
  await clock.advance(0)
  assert.equal(count('system'), 5, '上次采样在 30 秒前，早已过期：立即补一次')
  await clock.advance(1000)
  // 刚采过又被上报一次可见（滚动时会频繁上报），不重复采样
  scheduler.setVisible('page', { visible: true, ids: [sys.id] })
  scheduler.setVisible('page', { visible: false, ids: [] })
  scheduler.setVisible('page', { visible: true, ids: [sys.id] })
  await clock.advance(0)
  assert.equal(count('system'), 5)
  await clock.advance(9000)
  assert.equal(count('system'), 5 + 5)

  scheduler.dropClient('page')
  // 降频后对齐到整分钟：下一次在 T0 + 300 秒，再下一次 T0 + 360 秒
  await clock.advance(140000)
  assert.equal(count('system'), 10 + 2, '回到每分钟一次')
  scheduler.dispose()
})

test('scheduler：失败时记录原因与连续次数、保留上次成功的数据，并按倍数退避', async () => {
  let fail = false
  const { clock, scheduler, calls, events } = setup({
    impl: { http: async (config, env, n) => { if (fail) throw new Error('接口返回 HTTP 500'); return { n } } }
  })
  const item = card([{ type: 'http', config: { url: 'https://a.test/' } }])
  scheduler.applyCard(item)
  await clock.advance(0)
  fail = true
  await clock.advance(10000)
  let { data, status } = scheduler.getRuntime(item.id)
  assert.deepEqual(data, { main: { n: 1 } }, '失败后仍显示上一次成功的数据')
  assert.deepEqual(status.main, { ok: false, at: new Date(T0 + 10000).toISOString(), error: '接口返回 HTTP 500', failures: 1, okAt: new Date(T0).toISOString() })
  assert.deepEqual(events.at(-1).data, { n: 1 })
  assert.equal(events.at(-1).status.ok, false)

  // 之后的间隔：×2、×4、×8、×10（封顶）、×10
  await clock.advance(600000)
  const gaps = calls.map((call, index) => (index === 0 ? 0 : call.at - calls[index - 1].at)).slice(1)
  assert.deepEqual(gaps.slice(0, 6), [10000, 20000, 40000, 80000, 100000, 100000])
  assert.equal(scheduler.getRuntime(item.id).status.main.failures, calls.length - 1)
  assert.equal(scheduler.stats().failed, calls.length - 1)

  // 恢复后回到正常间隔，失败计数清零
  fail = false
  await clock.advance(100000)
  ;({ data, status } = scheduler.getRuntime(item.id))
  assert.equal(status.main.ok, true)
  assert.equal(status.main.failures, undefined)
  const before = calls.length
  await clock.advance(30000)
  assert.equal(calls.length, before + 3)
  scheduler.dispose()
})

test('scheduler：退避后的间隔不超过 1 小时；数据源同步抛错同样算失败', async () => {
  const { clock, scheduler, calls } = setup({ impl: { http: () => { throw new Error('同步抛出') } } })
  const item = card([{ type: 'http', config: { url: 'https://a.test/' }, schedule: { mode: 'interval', every: 20, unit: 'm' } }])
  scheduler.applyCard(item)
  await clock.advance(0)
  assert.equal(scheduler.getRuntime(item.id).status.main.error, '同步抛出')
  await clock.advance(8 * 3600000)
  const gaps = calls.map((call, index) => (index === 0 ? 0 : call.at - calls[index - 1].at)).slice(1)
  assert.deepEqual(gaps.slice(0, 4), [2400000, 3600000, 3600000, 3600000], '20 分钟 ×2 之后封顶在 1 小时')
  scheduler.dispose()
})

test('scheduler：隐藏的卡片不调度，取消隐藏后恢复', async () => {
  const { clock, scheduler, count } = setup()
  const hidden = card([{ type: 'http', config: { url: 'https://a.test/' } }], { hidden: true })
  scheduler.applyCard(hidden)
  await clock.advance(60000)
  assert.equal(count('http'), 0)
  assert.deepEqual({ tasks: scheduler.stats().tasks, hidden: scheduler.stats().hidden }, { tasks: 0, hidden: 1 })
  assert.equal(clock.timers(), 0, '没有要调度的任务就不留定时器')

  scheduler.handleChange({ reason: 'update', cards: [{ ...hidden, hidden: false }] })
  await clock.advance(0)
  assert.equal(count('http'), 1)
  assert.deepEqual({ tasks: scheduler.stats().tasks, byType: scheduler.stats().byType }, { tasks: 1, byType: { http: 1 } })
  await clock.advance(20000)
  assert.equal(count('http'), 3)

  scheduler.handleChange({ reason: 'update', cards: [{ ...hidden, hidden: true }] })
  await clock.advance(60000)
  assert.equal(count('http'), 3)
  assert.deepEqual(scheduler.getRuntime(hidden.id).data, { main: { n: 3 } }, '隐藏后保留最后的数据')

  // 只动了位置不影响任务表；删除后任务消失
  scheduler.handleChange({ reason: 'layout', ids: [hidden.id] })
  scheduler.handleChange({ reason: 'remove', ids: [hidden.id] })
  assert.equal(scheduler.stats().hidden, 0)
  assert.deepEqual(scheduler.getRuntime(hidden.id), { data: {}, status: {}, history: {}, pendingAuth: [] })
  scheduler.dispose()
})

test('scheduler：仅手动的数据源建好后取一次，之后只在手动刷新时执行；2 秒内最多一次', async () => {
  const { clock, scheduler, count } = setup()
  const item = card([
    { type: 'http', config: { url: 'https://a.test/' }, schedule: { mode: 'manual' } },
    { type: 'dsh', config: { kind: 'sessions' }, schedule: { mode: 'interval', every: 1, unit: 'm' } }
  ])
  scheduler.applyCard(item)
  await clock.advance(0)
  assert.deepEqual([count('http'), count('dsh')], [1, 1])
  await clock.advance(30000)
  assert.equal(count('http'), 1)

  let runtime = await scheduler.refresh(item.id)
  assert.deepEqual([count('http'), count('dsh')], [2, 2], '不传数据源：全部刷新，且不受最小间隔限制')
  assert.deepEqual(Object.keys(runtime), ['data', 'status', 'history', 'pendingAuth'])
  assert.deepEqual(runtime.data, { main: { n: 3 }, s1: { n: 4 } })

  await clock.advance(MANUAL_THROTTLE_MS - 1)
  runtime = await scheduler.refresh(item.id)
  assert.deepEqual([count('http'), count('dsh')], [2, 2], '2 秒内的重复刷新不执行，直接返回当前运行态')
  assert.deepEqual(runtime.data, { main: { n: 3 }, s1: { n: 4 } })

  await clock.advance(1)
  await scheduler.refresh(item.id, 'main')
  assert.deepEqual([count('http'), count('dsh')], [3, 2], '指定数据源：只刷新这一个')

  await assert.rejects(scheduler.refresh(item.id, 'nope'), err => err.code === 1400)
  await assert.rejects(scheduler.refresh('c_missing'), err => err.code === 1404)
  scheduler.dispose()
})

test('scheduler：手动刷新仍受并发上限约束，并等执行结束才返回', async () => {
  const gates = []
  const { clock, scheduler, count } = setup({ impl: { http: () => { const gate = deferred(); gates.push(gate); return gate.promise } } })
  const cards = Array.from({ length: 5 }, (_, index) => card([{ type: 'http', config: { url: `https://x.test/${index}` }, schedule: { mode: 'manual' } }]))
  for (const item of cards) scheduler.applyCard(item)
  await clock.advance(0)
  assert.equal(count('http'), 4)
  let done = false
  const pending = scheduler.refresh(cards[4].id).then(runtime => { done = true; return runtime })
  await clock.advance(0)
  assert.equal(done, false)
  assert.equal(count('http'), 4, '名额占满，手动刷新也要排队')
  gates[0].resolve({ v: 0 })
  await clock.advance(0)
  assert.equal(count('http'), 5)
  assert.equal(done, false)
  gates[4].resolve({ v: 4 })
  assert.deepEqual((await pending).data, { main: { v: 4 } })
  for (const gate of gates) gate.resolve({})
  await clock.advance(0)
  scheduler.dispose()
})

test('scheduler：固定时刻的任务缓存到期时间，到点执行一次', async () => {
  const { clock, scheduler, count } = setup()
  const item = card([{ type: 'http', config: { url: 'https://a.test/' }, schedule: { mode: 'times', times: [{ days: 'daily', at: '08:30' }, { days: 'daily', at: '08:45' }] } }])
  scheduler.applyCard(item)
  await clock.advance(0)
  assert.equal(count('http'), 1, '建好后先取一次')
  await clock.advance(30 * 60000 - 1)
  assert.equal(count('http'), 1)
  await clock.advance(1)
  assert.equal(count('http'), 2, '08:30 到点')
  await clock.advance(15 * 60000)
  assert.equal(count('http'), 3, '08:45 到点')
  await clock.advance(23 * 3600000)
  assert.equal(count('http'), 3)
  await clock.advance(45 * 60000)
  assert.equal(count('http'), 4, '第二天 08:30')
  scheduler.dispose()
})

test('scheduler：授权闸门拦截 command 与 file，状态为待授权且绝不执行', async () => {
  const { clock, scheduler, count, events } = setup()
  const item = card([
    { type: 'command', config: { command: 'git status', cwd: 'D:/repo' } },
    { type: 'file', config: { path: 'C:/logs/app.log', mode: 'tail' } },
    { type: 'http', config: { url: 'https://a.test/' } }
  ])
  scheduler.applyCard(item)
  await clock.advance(120000)
  assert.deepEqual([count('command'), count('file')], [0, 0])
  assert.ok(count('http') > 0, '同一张卡片上的其余数据源照常执行')
  let runtime = scheduler.getRuntime(item.id)
  assert.deepEqual(runtime.status.main, { ok: false, pending: true, error: '待授权' })
  assert.deepEqual(runtime.status.s1, { ok: false, pending: true, error: '待授权' })
  assert.equal(runtime.status.s2.ok, true)
  assert.deepEqual(runtime.pendingAuth.map(({ fingerprint, ...rest }) => rest), [
    { kind: 'command', where: 'sources.main', value: 'git status\nD:/repo' },
    { kind: 'file', where: 'sources.s1', value: 'C:/logs/app.log' }
  ])
  assert.equal(scheduler.stats().pendingAuth, 2)
  assert.ok(events.every(event => event.sourceId === 's2'))

  // 手动刷新也过不了闸门
  runtime = await scheduler.refresh(item.id)
  assert.deepEqual([count('command'), count('file')], [0, 0])
  assert.equal(runtime.status.main.pending, true)
  runtime = await scheduler.refresh(item.id, 'main')
  assert.equal(count('command'), 0)

  // 试跑同样拒绝
  for (const type of ['command', 'file']) {
    const result = await scheduler.testRun({ type, config: { command: 'whoami', path: 'C:/x' } })
    assert.equal(result.ok, false)
    assert.equal(result.error, '该类型需要授权后才能运行')
    assert.equal(typeof result.ms, 'number')
  }
  assert.deepEqual([count('command'), count('file')], [0, 0])
  assert.equal(createAuthz().isAllowed(item, runtime.pendingAuth[0]), false, '没有授权记录时闸门不放行')
  scheduler.dispose()
})

test('scheduler：闸门放行后才执行；闸门出错按未授权处理', async () => {
  const allowed = new Set()
  const seen = []
  const authz = { isAllowed: (target, item) => { seen.push(item); return allowed.has(item.value) } }
  const { clock, scheduler, count } = setup({ authz })
  const item = card([{ type: 'command', config: { command: 'echo hi' } }, { type: 'file', config: { path: '/var/log/x.log' } }])
  scheduler.applyCard(item)
  await clock.advance(20000)
  assert.deepEqual([count('command'), count('file')], [0, 0])
  assert.ok(seen.some(entry => entry.kind === 'command' && entry.where === 'sources.main' && entry.value === 'echo hi'), '闸门收到的是这条数据源对应的敏感条目')

  allowed.add('echo hi')
  scheduler.recheckAuth(item.id)
  await clock.advance(0)
  assert.deepEqual([count('command'), count('file')], [1, 0], '只放行了命令')
  assert.equal(scheduler.getRuntime(item.id).status.main.ok, true)
  assert.deepEqual(scheduler.getRuntime(item.id).pendingAuth.map(entry => entry.kind), ['file'])
  await clock.advance(10000)
  assert.equal(count('command'), 2)

  // 撤销授权：下次到期时被拦下
  allowed.clear()
  await clock.advance(10000)
  assert.equal(count('command'), 2)
  assert.equal(scheduler.getRuntime(item.id).status.main.pending, true)
  scheduler.dispose()

  const broken = setup({ authz: { isAllowed () { throw new Error('boom') } } })
  broken.scheduler.applyCard(card([{ type: 'command', config: { command: 'echo hi' } }]))
  await broken.clock.advance(20000)
  assert.equal(broken.count('command'), 0)
  broken.scheduler.dispose()

  const none = setup({ authz: null })
  none.scheduler.applyCard(card([{ type: 'file', config: { path: '/etc/hosts' } }]))
  await none.clock.advance(20000)
  assert.equal(none.count('file'), 0, '没有闸门时同样不执行')
  none.scheduler.dispose()
})

test('scheduler：缺密钥的数据源带 needsSecret，不计失败、不退避、不触发「连续失败」规则；填好后立即重跑并摘掉标记', async () => {
  const filled = new Map()
  const secrets = { has: (cardId, key) => filled.has(`${cardId}/${key}`), get: (cardId, key) => filled.get(`${cardId}/${key}`) }
  const authz = createAuthz()
  const { clock, scheduler, count, calls, events } = setup({ secrets, authz })
  const item = card(
    [
      { type: 'http', config: { url: 'https://api.test/v1', headers: { authorization: 'Bearer {{secret.token}}' } } },
      { type: 'http', config: { url: 'https://api.test/v2', headers: { 'x-key': '{{secret.plain}}' } } }
    ],
    {
      params: { schema: [{ key: 'token', type: 'secret', label: '比价接口令牌' }, { key: 'plain', type: 'secret' }], values: {} },
      rules: [{ id: 'down', when: { failures: { source: 'main', count: 1 } }, actions: [{ type: 'notify', title: '接口挂了' }] }]
    }
  )
  // 密钥发往哪里已经确认过（实际使用中，用户填写密钥的那一刻就一并确认了）：这里只看「缺密钥」这一件事
  authz.grant(item, 'all')
  // 与宿主入口同样的接法：带 skipped 的结果只进运行记录，不送规则引擎
  const fired = []
  const results = []
  const engine = createEngine({ now: clock.now, getCard: id => scheduler.cardOf(id), run: async (target, action) => { fired.push(action.type) } })
  scheduler.onResult(result => {
    results.push(result)
    if (result.skipped === undefined) engine.handleResult(result)
  })
  scheduler.applyCard(item)
  await clock.advance(120000)

  assert.equal(count('http'), 0, '缺密钥时一次都不执行')
  let { status } = scheduler.getRuntime(item.id)
  assert.deepEqual(status.main, { ok: false, needsSecret: 'token', error: '密钥「比价接口令牌」未设置' }, '带上缺的参数键；原因里用参数的名称')
  assert.deepEqual(status.s1, { ok: false, needsSecret: 'plain', error: '密钥「plain」未设置' }, '参数没起名称时才用键名')
  assert.equal(Object.hasOwn(status.main, 'failures'), false, '不累计连续失败')
  assert.equal(scheduler.stats().failed, 0, '不计为失败')
  assert.deepEqual(results.filter(result => result.sourceId === 'main'), [{ cardId: item.id, sourceId: 'main', ok: false, skipped: '密钥「比价接口令牌」未设置', needsSecret: 'token' }], '两分钟里只报了一次：没有重试，也就没有退避')
  assert.deepEqual(events.filter(event => event.sourceId === 'main').map(event => event.status.needsSecret), ['token'], '状态推给页面')
  assert.deepEqual([fired, engine.statesOf(item).down], [[], { lastFiredAt: null, matched: false }], '「连续 1 次失败」的规则没有触发')

  // 手动刷新同样过不去，也不算失败
  ;({ status } = await scheduler.refresh(item.id, 'main'))
  assert.equal(status.main.needsSecret, 'token')
  assert.deepEqual([count('http'), scheduler.stats().failed, fired.length], [0, 0, 0])

  // 填好密钥：立即重跑，标记随之消失；之后按原来的间隔执行，没有留下退避
  filled.set(`${item.id}/token`, 's3cr3t-value')
  scheduler.recheckSecrets(item.id, 'token')
  assert.equal(scheduler.getRuntime(item.id).status.main, undefined, '重跑出结果之前就不再说「待填密钥」')
  await clock.advance(0)
  ;({ status } = scheduler.getRuntime(item.id))
  assert.deepEqual([status.main.ok, Object.hasOwn(status.main, 'needsSecret')], [true, false])
  assert.equal(status.s1.needsSecret, 'plain', '另一个密钥还没填，它的数据源不受影响')
  const first = calls.at(-1).at
  await clock.advance(20000)
  assert.deepEqual(calls.filter(call => call.at > first).map(call => call.at - first), [10000, 20000])

  // 清除后回到「待填密钥」，仍然不是失败
  filled.delete(`${item.id}/token`)
  scheduler.recheckSecrets(item.id, 'token')
  await clock.advance(60000)
  assert.equal(scheduler.getRuntime(item.id).status.main.needsSecret, 'token')
  assert.deepEqual([scheduler.stats().failed, fired.length], [0, 0])
  scheduler.dispose()
})

test('scheduler：static 建好即有数据并展开参数，不按间隔重复执行', async () => {
  const { clock, scheduler, calls, events } = setup()
  const item = card(
    [{ type: 'static', config: { value: { city: '{{params.city}}', n: '{{params.n}}', text: '你好 {{params.city}}' } }, schedule: { mode: 'interval', every: 1, unit: 's' } }],
    { params: { schema: [{ key: 'city', type: 'text' }, { key: 'n', type: 'number' }], values: { city: '上海', n: 3 } } }
  )
  scheduler.applyCard(item)
  // 不推进时钟，数据已经在了
  assert.deepEqual(scheduler.getRuntime(item.id).data, { main: { city: '上海', n: 3, text: '你好 上海' } })
  assert.deepEqual(scheduler.getRuntime(item.id).status.main, { ok: true, at: new Date(T0).toISOString() })
  await clock.advance(30000)
  assert.equal(calls.length, 0, 'static 不经过注册表执行')
  assert.equal(events.length, 0, '内容没变就不反复推送')

  // 改参数后立即是新值
  scheduler.handleChange({ reason: 'update', cards: [{ ...item, params: { ...item.params, values: { city: '北京', n: 5 } } }] })
  assert.deepEqual(scheduler.getRuntime(item.id).data.main, { city: '北京', n: 5, text: '你好 北京' })
  const runtime = await scheduler.refresh(item.id)
  assert.equal(runtime.status.main.ok, true)
  assert.equal(events.length, 1, '手动刷新会推一次')
  scheduler.dispose()
})

test('scheduler：卡片修改后，没变的数据源沿用数据与排期，变了的重新执行，删掉的清除', async () => {
  const { clock, scheduler, count } = setup()
  const item = card([
    { type: 'http', config: { url: 'https://a.test/' } },
    { type: 'rss', config: { url: 'https://feed.test/' }, schedule: { mode: 'interval', every: 1, unit: 'm' } }
  ])
  scheduler.applyCard(item)
  await clock.advance(3000)
  assert.deepEqual([count('http'), count('rss')], [1, 1])

  // 只改标题
  scheduler.handleChange({ reason: 'update', cards: [{ ...item, title: '新标题' }] })
  await clock.advance(0)
  assert.deepEqual([count('http'), count('rss')], [1, 1], '数据源没变：不重新抓取')
  assert.deepEqual(scheduler.getRuntime(item.id).data, { main: { n: 1 }, s1: { n: 2 } })

  // 改了 http 的配置、删掉 rss
  const changed = { ...item, sources: [{ ...item.sources[0], config: { url: 'https://b.test/' } }] }
  scheduler.handleChange({ reason: 'update', cards: [changed] })
  await clock.advance(0)
  assert.deepEqual([count('http'), count('rss')], [2, 1])
  assert.deepEqual(scheduler.getRuntime(item.id).data, { main: { n: 3 } })
  assert.equal(scheduler.stats().tasks, 1)
  await clock.advance(60000)
  assert.equal(count('rss'), 1, '删掉的数据源不再执行')
  scheduler.dispose()
})

test('scheduler：执行期间数据源被改或卡片被删，旧结果丢弃并取消执行', async () => {
  const gates = []
  const { clock, scheduler, calls } = setup({ impl: { http: () => { const gate = deferred(); gates.push(gate); return gate.promise } } })
  const item = card([{ type: 'http', config: { url: 'https://old.test/' } }])
  scheduler.applyCard(item)
  await clock.advance(0)
  scheduler.handleChange({ reason: 'update', cards: [{ ...item, sources: [{ ...item.sources[0], config: { url: 'https://new.test/' } }] }] })
  await clock.advance(0)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].signal.aborted, true, '没人等结果的旧请求被取消')
  gates[0].resolve({ from: 'old' })
  await clock.advance(0)
  assert.deepEqual(scheduler.getRuntime(item.id).data, {}, '旧配置的结果不能写到新任务上')
  gates[1].resolve({ from: 'new' })
  await clock.advance(0)
  assert.deepEqual(scheduler.getRuntime(item.id).data, { main: { from: 'new' } })

  await clock.advance(10000)
  assert.equal(calls.length, 3)
  scheduler.handleChange({ reason: 'remove', ids: [item.id] })
  assert.equal(calls[2].signal.aborted, true)
  gates[2].resolve({ late: true })
  await clock.advance(30000)
  assert.equal(calls.length, 3)
  assert.equal(scheduler.stats().running, 0)
  scheduler.dispose()
})

test('scheduler：数据源迟迟不返回时由兜底超时收回名额', async () => {
  const { clock, scheduler, calls } = setup({ impl: { http: () => new Promise(() => {}) } })
  const item = card([{ type: 'http', config: { url: 'https://hang.test/' } }])
  scheduler.applyCard(item)
  await clock.advance(RUN_TIMEOUT_MS - 1)
  assert.equal(scheduler.stats().running, 1)
  await clock.advance(1)
  assert.equal(scheduler.stats().running, 0)
  assert.equal(calls[0].signal.aborted, true)
  const status = scheduler.getRuntime(item.id).status.main
  assert.equal(status.ok, false)
  assert.match(status.error, /执行超时/)

  // dispose 时取消进行中的执行，并放行在等结果的手动刷新
  await clock.advance(20000)
  assert.equal(scheduler.stats().running, 1)
  const waiting = scheduler.refresh(item.id)
  scheduler.dispose()
  assert.equal(calls.at(-1).signal.aborted, true)
  assert.deepEqual(await waiting, { data: {}, status: {}, history: {}, pendingAuth: [] })
})

test('scheduler：结果过大或无法序列化时算失败', async () => {
  const { clock, scheduler } = setup({ impl: { http: async config => (config.url.includes('big') ? { text: 'x'.repeat(300000) } : { fn: () => {}, when: new Date(0), nan: NaN }) } })
  const big = card([{ type: 'http', config: { url: 'https://big.test/' } }])
  const odd = card([{ type: 'http', config: { url: 'https://odd.test/' } }])
  scheduler.applyCard(big)
  scheduler.applyCard(odd)
  await clock.advance(0)
  assert.equal(scheduler.getRuntime(big.id).status.main.ok, false)
  assert.match(scheduler.getRuntime(big.id).status.main.error, /上限/)
  assert.deepEqual(scheduler.getRuntime(odd.id).data, { main: { when: {}, nan: null } }, '结果先收敛成纯 JSON')
  scheduler.dispose()
})

test('scheduler：按声明记录历史，事件只带本次新增的点；删卡片时不清历史（留给宽限期后的清理）', async () => {
  const dir = path.join(tmpRoot, 'history-1')
  fs.mkdirSync(dir, { recursive: true })
  const values = [{ price: '12.5', stock: 3, nested: { v: 1 } }, { price: 'N/A', stock: 4, nested: { v: 2 } }, { price: 14, stock: null, nested: { v: 3 } }, { price: 15, stock: 6, nested: {} }]
  let index = 0
  const clockRef = {}
  const history = createHistory({ file: path.join(dir, 'history.json'), now: () => clockRef.now() })
  const { clock, scheduler, events } = setup({ history, impl: { http: async () => values[index++ % values.length] } })
  clockRef.now = clock.now
  const item = card([{ type: 'http', config: { url: 'https://a.test/' }, history: { field: 'price', fields: ['stock', 'nested.v', 'price'], max: 3 } }])
  scheduler.applyCard(item)
  await clock.advance(0)
  assert.deepEqual(events[0].history, { 'main.price': [T0, 12.5], 'main.stock': [T0, 3], 'main.nested.v': [T0, 1] }, '数字字符串转成数字，重复声明的字段只记一次')
  await clock.advance(10000)
  assert.deepEqual(events[1].history, { 'main.stock': [T0 + 10000, 4], 'main.nested.v': [T0 + 10000, 2] }, '不是有限数的值不记录')
  await clock.advance(20000)
  assert.deepEqual(events[3].history, { 'main.price': [T0 + 30000, 15], 'main.stock': [T0 + 30000, 6] })

  const runtime = scheduler.getRuntime(item.id)
  assert.deepEqual(runtime.history['main.price'], [[T0, 12.5], [T0 + 20000, 14], [T0 + 30000, 15]])
  assert.deepEqual(runtime.history['main.stock'], [[T0, 3], [T0 + 10000, 4], [T0 + 30000, 6]], '超过 max 丢弃最旧的')
  assert.deepEqual(runtime.history['main.nested.v'].map(point => point[1]), [1, 2, 3])

  // 失败不产生历史点
  index = 0
  const failing = setup({ history, impl: { http: async () => { throw new Error('x') } } })
  const bad = card([{ type: 'http', config: { url: 'https://bad.test/' }, history: { field: 'price' } }])
  failing.scheduler.applyCard(bad)
  await failing.clock.advance(0)
  assert.equal(failing.events[0].history, undefined)
  assert.deepEqual(failing.scheduler.getRuntime(bad.id).history, {})
  failing.scheduler.dispose()

  // 改掉历史字段后，旧序列被清掉
  scheduler.handleChange({ reason: 'update', cards: [{ ...item, sources: [{ ...item.sources[0], history: { field: 'price', max: 3 } }] }] })
  assert.deepEqual(Object.keys(history.get(item.id)), ['main.price'])
  // 删卡片时调度器不清历史：删除后有几秒的撤销机会，历史由卡片变更的后续处理在宽限期过后清理
  scheduler.handleChange({ reason: 'remove', ids: [item.id] })
  assert.deepEqual(Object.keys(history.get(item.id)), ['main.price'])
  assert.deepEqual(scheduler.getRuntime(item.id), { data: {}, status: {}, history: {}, pendingAuth: [] }, '任务已经没了')
  scheduler.dispose()
})

test('scheduler：sync 用完整列表对齐任务表', async () => {
  const { clock, scheduler, count } = setup()
  const a = card([{ type: 'http', config: { url: 'https://a.test/' } }])
  const b = card([{ type: 'http', config: { url: 'https://b.test/' } }])
  scheduler.sync([a, b, null, 'x'])
  assert.equal(count('http'), 0, 'sync 本身不执行，交给时钟')
  assert.equal(clock.timers(), 1)
  await clock.advance(MIN_WAKE_MS)
  assert.equal(count('http'), 2)
  scheduler.sync([b])
  assert.equal(scheduler.stats().tasks, 1)
  assert.deepEqual(scheduler.getRuntime(a.id).data, {})
  assert.deepEqual(scheduler.getRuntime(b.id).data, { main: { n: 2 } })
  scheduler.dispose()
})

test('scheduler：testRun 试跑数据源并展开参数，受 30 秒超时约束', async () => {
  const { clock, scheduler, calls } = setup({
    impl: { http: async config => (config.url.includes('hang') ? new Promise(() => {}) : (config.url.includes('boom') ? Promise.reject(new Error('请求失败：ECONNREFUSED')) : { echo: config })) }
  })
  let result = await scheduler.testRun({ type: 'http', config: { url: '{{params.u}}', headers: { token: '{{secret.t}}' } }, params: { u: 'https://ok.test/' } })
  assert.equal(result.ok, true)
  assert.deepEqual(result.data, { echo: { url: 'https://ok.test/', headers: { token: '{{secret.t}}' } } }, '密钥引用原样保留')
  assert.equal(typeof result.ms, 'number')
  assert.equal(scheduler.stats().tasks, 0, '试跑不进任务表')

  result = await scheduler.testRun({ type: 'http', config: { url: 'https://boom.test/' } })
  assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: '请求失败：ECONNREFUSED' })
  result = await scheduler.testRun({ type: 'teleport', config: {} })
  assert.equal(result.ok, false)
  assert.match(result.error, /未知的数据源类型/)
  result = await scheduler.testRun()
  assert.equal(result.ok, false)

  const pending = scheduler.testRun({ type: 'http', config: { url: 'https://hang.test/' } })
  await clock.advance(TEST_TIMEOUT_MS - 1)
  let finished = false
  pending.then(() => { finished = true })
  await clock.advance(0)
  assert.equal(finished, false)
  await clock.advance(1)
  result = await pending
  assert.equal(result.ok, false)
  assert.match(result.error, /试跑超时/)
  assert.equal(result.ms, TEST_TIMEOUT_MS)
  assert.equal(calls.at(-1).signal.aborted, true)
  assert.equal(clock.timers(), 0, '试跑结束后清掉超时定时器')
  scheduler.dispose()
})

test('scheduler：数据源主动跳过时保留上次数据，不计连续失败、不退避、不送规则引擎，下个周期照常再试', async () => {
  let mode = 'ok'
  const { clock, scheduler, calls, events, allow } = setup({
    impl: {
      browser: async (config, env, n) => {
        if (mode === 'skip') throw skipError('浏览器未运行，已跳过')
        if (mode === 'missing') throw unavailableError('需要安装 EGO lite')
        if (mode === 'fail') throw new Error('浏览器抓取失败：Timeout')
        return { n }
      }
    }
  })
  const results = []
  scheduler.onResult(result => results.push(result))
  const step = 300000
  const item = allow(card([{ type: 'browser', config: { url: 'https://a.test/', extract: { t: 'h1' } }, schedule: { mode: 'interval', every: 5, unit: 'm' } }]))
  scheduler.applyCard(item)
  await clock.advance(0)
  assert.deepEqual(scheduler.getRuntime(item.id).data, { main: { n: 1 } })

  mode = 'skip'
  await clock.advance(step)
  let { data, status } = scheduler.getRuntime(item.id)
  assert.deepEqual(data, { main: { n: 1 } }, '跳过后仍显示上次成功的数据')
  assert.deepEqual(status.main, { ok: false, skipped: true, at: new Date(T0 + step).toISOString(), error: '浏览器未运行，已跳过', okAt: new Date(T0).toISOString() })
  assert.deepEqual({ data: events.at(-1).data, skipped: events.at(-1).status.skipped }, { data: { n: 1 }, skipped: true }, '页面收到的事件里带着原因')
  assert.deepEqual(results.at(-1), { cardId: item.id, sourceId: 'main', ok: false, skipped: '浏览器未运行，已跳过', ms: 0 }, '带 skipped 的结果只进运行记录，不送规则引擎')

  // 连续跳过：间隔始终是一个周期，没有退避
  await clock.advance(step * 4)
  assert.deepEqual(calls.map(call => call.at - T0), [0, step, step * 2, step * 3, step * 4, step * 5])
  assert.equal(scheduler.stats().failed, 0)
  assert.equal(Object.hasOwn(scheduler.getRuntime(item.id).status.main, 'failures'), false)

  // 不可用：同样不算失败，另带 unavailable
  mode = 'missing'
  await clock.advance(step)
  ;({ status } = scheduler.getRuntime(item.id))
  assert.deepEqual({ ok: status.main.ok, skipped: status.main.skipped, unavailable: status.main.unavailable, error: status.main.error }, { ok: false, skipped: true, unavailable: true, error: '需要安装 EGO lite' })
  assert.deepEqual({ skipped: results.at(-1).skipped, unavailable: results.at(-1).unavailable }, { skipped: '需要安装 EGO lite', unavailable: true })
  assert.equal(scheduler.stats().failed, 0)

  // 真失败一次（开始退避）后又被跳过：跳过不延续退避，也不把连续失败数清零
  mode = 'fail'
  await clock.advance(step)
  assert.equal(scheduler.getRuntime(item.id).status.main.failures, 1)
  const failedAt = calls.at(-1).at
  mode = 'skip'
  await clock.advance(step * 2)
  assert.equal(calls.at(-1).at - failedAt, step * 2, '失败后按 2 倍间隔重试')
  await clock.advance(step)
  assert.equal(calls.at(-1).at - failedAt, step * 3, '这次被跳过之后回到一个周期')
  mode = 'fail'
  await clock.advance(step)
  assert.equal(scheduler.getRuntime(item.id).status.main.failures, 2, '中间的跳过不算恢复')
  mode = 'ok'
  await clock.advance(step * 4)
  assert.equal(scheduler.getRuntime(item.id).status.main.ok, true)
  scheduler.dispose()
})

test('scheduler：browser 与 ai 自己排队——不占普通抓取的并发名额也不被它占，兜底超时放宽', async () => {
  const { clock, scheduler, count, calls, allow } = setup({ impl: { http: () => new Promise(() => {}), browser: () => new Promise(() => {}), ai: () => new Promise(() => {}) } })
  const slow = { mode: 'interval', every: 1, unit: 'h' }
  for (let i = 0; i < MAX_CONCURRENCY + 2; i++) scheduler.applyCard(card([{ type: 'http', config: { url: `https://slow.test/${i}` }, schedule: slow }]))
  for (let i = 0; i < 6; i++) scheduler.applyCard(allow(card([{ type: 'browser', config: { url: `https://b.test/${i}`, extract: { t: 'h1' } }, schedule: slow }])))
  for (let i = 0; i < 3; i++) scheduler.applyCard(card([{ type: 'ai', config: { prompt: `p${i}` }, schedule: slow }]))
  await clock.advance(0)
  assert.equal(count('http'), MAX_CONCURRENCY, '普通抓取照常受并发上限约束')
  assert.equal(count('browser'), 6, '全部交给抓取后端，由它自己的串行队列排')
  assert.equal(count('ai'), 3)
  assert.deepEqual({ running: scheduler.stats().running, queued: scheduler.stats().queued }, { running: MAX_CONCURRENCY + 9, queued: 2 })

  // 普通抓取 90 秒收回名额；自己排队的类型不受这个时限约束
  await clock.advance(RUN_TIMEOUT_MS + 1000)
  assert.equal(calls.filter(call => call.type === 'http' && call.signal.aborted).length, MAX_CONCURRENCY)
  assert.equal(calls.filter(call => call.type !== 'http' && call.signal.aborted).length, 0)
  assert.equal(count('http'), MAX_CONCURRENCY + 2, '收回的名额给了排队的')
  scheduler.dispose()
})

test('scheduler：运行环境里带着注入的服务与归属的任务（卡片、数据源、起因、可复用结果的最长年龄）', async () => {
  const ego = { name: 'ego' }
  const airun = { name: 'airun' }
  const { clock, scheduler, calls, allow } = setup({ services: { ego, airun } })
  const a = card([{ type: 'ai', config: { prompt: '总结' }, schedule: { mode: 'interval', every: 30, unit: 'm' } }])
  const b = allow(card([{ type: 'browser', config: { url: 'https://a.test/', extract: { t: 'h1' } }, schedule: { mode: 'times', times: [{ days: 'daily', at: '09:00' }] } }]))
  const c = card([{ type: 'ai', config: { prompt: '手动的' }, schedule: { mode: 'manual' } }])
  for (const item of [a, b, c]) scheduler.applyCard(item)
  await clock.advance(0)
  const envOf = id => calls.filter(call => call.env.task?.cardId === id).map(call => call.env)
  assert.equal(envOf(a.id)[0].ego, ego)
  assert.equal(envOf(a.id)[0].airun, airun)
  assert.ok(envOf(a.id)[0].signal instanceof AbortSignal, '注入的服务不能盖掉取消信号')
  assert.deepEqual(envOf(a.id)[0].task, { cardId: a.id, sourceId: 'main', reason: 'initial', maxAgeMs: 1800000 }, '还没执行过：起因是装载')
  assert.deepEqual(envOf(b.id)[0].task, { cardId: b.id, sourceId: 'main', reason: 'initial', maxAgeMs: 86400000 })
  assert.deepEqual(envOf(c.id)[0].task, { cardId: c.id, sourceId: 'main', reason: 'initial', maxAgeMs: null })

  await clock.advance(1800000)
  assert.equal(envOf(a.id).at(-1).task.reason, 'schedule')
  await clock.advance(MANUAL_THROTTLE_MS)
  await scheduler.refresh(c.id)
  assert.equal(envOf(c.id).at(-1).task.reason, 'manual')
  assert.equal(envOf(c.id).length, 2)
  scheduler.dispose()
})

test('scheduler：testRun 拒绝 ai（会消耗额度）；browser 只在指明的卡片已确认同一站点时试跑，被跳过与不可用如实标出，超时放宽', async () => {
  let mode = 'skip'
  const { clock, scheduler, count, calls, allow, authz } = setup({
    impl: {
      browser: async (config, env) => {
        if (mode === 'skip') throw skipError('浏览器未运行，已跳过')
        if (mode === 'missing') throw unavailableError('需要安装 EGO lite')
        if (mode === 'hang') return new Promise(() => {})
        return { title: config.url, task: env.task ?? null }
      }
    }
  })
  let result = await scheduler.testRun({ type: 'ai', config: { prompt: '总结' } })
  assert.deepEqual({ ok: result.ok, skipped: result.skipped }, { ok: false, skipped: undefined })
  assert.match(result.error, /不能试跑/)
  assert.equal(count('ai'), 0, '根本没有执行')

  // 浏览器抓取带着用户的登录态：不指明卡片、卡片不存在、卡片上的站点没确认、确认的是别的站点，一律拒绝，数据源根本不执行
  const site = allow(card([{ type: 'browser', config: { url: '{{params.u}}', extract: { t: 'h1' } }, schedule: { mode: 'manual' } }], { params: { schema: [{ key: 'u', type: 'url' }], values: { u: 'https://a.test/list' } } }))
  const fresh = card([{ type: 'browser', config: { url: 'https://a.test/', extract: { t: 'h1' } }, schedule: { mode: 'manual' } }])
  mode = 'ok'
  scheduler.applyCard(site)
  scheduler.applyCard(fresh)
  await clock.advance(0)
  assert.equal(count('browser'), 1, '只有确认过站点的那张卡片取了数')
  const refused = [
    { type: 'browser', config: { url: 'https://a.test/' } },
    { type: 'browser', config: { url: 'https://a.test/' }, cardId: 'c_missing' },
    { type: 'browser', config: { url: 'https://a.test/' }, cardId: 5 },
    { type: 'browser', config: { url: 'https://a.test/' }, cardId: fresh.id },
    { type: 'browser', config: { url: 'https://b.test/' }, cardId: site.id },
    { type: 'browser', config: { url: 'http://a.test/' }, cardId: site.id },
    { type: 'browser', config: { url: 'https://a.test:8443/' }, cardId: site.id },
    { type: 'browser', config: { url: '{{params.u}}' }, params: { u: 'https://evil.test/' }, cardId: site.id }
  ]
  for (const input of refused) {
    result = await scheduler.testRun(input)
    assert.deepEqual({ ok: result.ok, pending: result.pending, hasData: 'data' in result }, { ok: false, pending: true, hasData: false }, JSON.stringify(input))
    assert.match(result.error, /先创建卡片，待用户在看板上确认这个站点后再试跑/)
  }
  // 站点确定不了的地址连「待确认」都算不上：没有可确认的对象
  for (const url of [undefined, '', '{{main.url}}', 'https://{{main.host}}/', 'file:///C:/a.html']) {
    result = await scheduler.testRun({ type: 'browser', config: { url }, cardId: site.id })
    assert.deepEqual({ ok: result.ok, pending: result.pending }, { ok: false, pending: undefined }, String(url))
    assert.match(result.error, /无法确定浏览器抓取的站点/)
  }
  assert.equal(count('browser'), 1, '被拒绝的试跑没有碰数据源')

  mode = 'skip'
  result = await scheduler.testRun({ type: 'browser', config: { url: 'https://a.test/' }, cardId: site.id })
  assert.deepEqual({ ok: result.ok, error: result.error, skipped: result.skipped, unavailable: result.unavailable }, { ok: false, error: '浏览器未运行，已跳过', skipped: true, unavailable: undefined })
  mode = 'missing'
  result = await scheduler.testRun({ type: 'browser', config: { url: 'https://a.test/' }, cardId: site.id })
  assert.deepEqual({ skipped: result.skipped, unavailable: result.unavailable }, { skipped: true, unavailable: true })
  mode = 'ok'
  result = await scheduler.testRun({ type: 'browser', config: { url: '{{params.u}}' }, params: { u: 'https://a.test/other?x=1' }, cardId: site.id })
  assert.deepEqual(result.data, { title: 'https://a.test/other?x=1', task: null }, '同一站点上的别的页面可以试跑；试跑没有归属的任务')
  // 用户撤销之后立刻不能再试跑
  authz.revoke(site.id)
  result = await scheduler.testRun({ type: 'browser', config: { url: 'https://a.test/' }, cardId: site.id })
  assert.equal(result.pending, true)
  allow(site)

  mode = 'hang'
  const pending = scheduler.testRun({ type: 'browser', config: { url: 'https://a.test/hang' }, cardId: site.id })
  let finished = false
  pending.then(() => { finished = true })
  await clock.advance(TEST_TIMEOUT_MS + 1)
  assert.equal(finished, false, '浏览器抓取要排队，不按 30 秒算')
  await clock.advance(TEST_TIMEOUT_BROWSER_MS - TEST_TIMEOUT_MS)
  result = await pending
  assert.match(result.error, /试跑超时（120 秒）/)
  assert.equal(calls.at(-1).signal.aborted, true)
  scheduler.dispose()
})

test('cards + scheduler：运行态由调度器提供，static 建卡即有数据，增删改同步任务表并发出变更通知', async () => {
  const dir = path.join(tmpRoot, 'cards-1')
  fs.mkdirSync(dir, { recursive: true })
  const store = createCardStore({ file: path.join(dir, 'cards.json'), debounceMs: 60000 })
  store.load()
  stores.push(store)
  store.insert(normalizeCard({ id: 'c_existing', title: '已有', sources: [{ id: 'main', type: 'http', config: { url: 'https://a.test/' }, schedule: { mode: 'interval', every: 10, unit: 's' } }] }))
  const { clock, scheduler, count } = setup()
  const cards = createCardService({ store, scheduler, now: clock.now })
  const changes = []
  const off = cards.subscribe(event => changes.push({ reason: event.reason, ids: event.ids, runtimeReady: event.cards.every(item => scheduler.getRuntime(item.id).pendingAuth !== undefined) }))

  assert.equal(scheduler.stats().tasks, 1, '创建业务层时把已有卡片同步给调度器')
  await clock.advance(MIN_WAKE_MS)
  assert.equal(count('http'), 1)
  assert.deepEqual(cards.get('c_existing').runtime.data, { main: { n: 1 } })

  const made = cards.create({
    title: '便签',
    sources: [
      { id: 'main', type: 'static', config: { value: { text: '{{params.t}}' } } },
      { id: 'cmd', type: 'command', config: { command: 'whoami' } }
    ],
    params: { schema: [{ key: 't', type: 'text' }], values: { t: '记得喝水' } }
  })
  assert.deepEqual(made.runtime.data, { main: { text: '记得喝水' } }, '创建接口的返回里就带着数据')
  assert.equal(made.runtime.status.main.ok, true)
  assert.deepEqual(made.runtime.status.cmd, { ok: false, pending: true, error: '待授权' })
  assert.deepEqual(made.runtime.pendingAuth.map(({ fingerprint, ...rest }) => rest), [{ kind: 'command', where: 'sources.cmd', value: 'whoami' }])
  assert.deepEqual(made.runtime.history, {})

  const updated = cards.update(made.card.id, { params: { ...made.card.params, values: { t: '改过了' } } })
  assert.deepEqual(updated.runtime.data, { main: { text: '改过了' } })

  const copy = cards.duplicate(made.card.id)
  assert.deepEqual(copy.runtime.data, { main: { text: '改过了' } })
  cards.updateLayouts([{ id: copy.card.id, x: 1, y: 9 }])
  const imported = cards.importCards([{ title: '导入', sources: [{ id: 'main', type: 'static', config: { value: 7 } }] }])
  assert.deepEqual(imported.cards[0].runtime.data, { main: 7 })
  assert.deepEqual(cards.list().map(item => Object.keys(item.runtime.data)), [['main'], ['main'], ['main'], ['main']])

  const refreshed = await cards.refresh('c_existing')
  assert.deepEqual(refreshed, { runtime: { ...scheduler.getRuntime('c_existing'), authorized: [], secrets: {}, rules: {} } })
  assert.equal(count('http'), 2)
  await assert.rejects(cards.refresh('c_missing'), err => err.code === 1404)
  await assert.rejects(cards.refresh('c_existing', 5), err => err.code === 1400)
  await assert.rejects(cards.refresh('c_existing', 'nope'), err => err.code === 1400)

  cards.remove(copy.card.id)
  assert.deepEqual(scheduler.getRuntime(copy.card.id).data, {})
  assert.deepEqual(changes.map(change => change.reason), ['create', 'update', 'duplicate', 'layout', 'import', 'remove'])
  assert.deepEqual(changes[3].ids, [copy.card.id])
  assert.deepEqual(changes[5].ids, [copy.card.id])
  assert.ok(changes.every(change => change.runtimeReady), '订阅方收到通知时任务表已经更新')

  off()
  cards.remove(made.card.id)
  assert.equal(changes.length, 6, '退订后不再收到通知')
  // 订阅方抛错不影响业务操作
  cards.subscribe(() => { throw new Error('listener boom') })
  assert.doesNotThrow(() => cards.create({ title: '照常创建' }))
  scheduler.dispose()
})
