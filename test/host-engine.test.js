/*
 * @Description: 规则引擎测试：各类条件触发、冷却、持续满足的计时与持久化、规则修改后状态重置、连续失败计数、隐藏卡片不求值、动作互不影响；以及运行记录与调度器的结果事件
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /test/host-engine.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createActionRunner } from '../src/host/actions/index.js'
import { createAuthz } from '../src/host/authz.js'
import { createEngine, SEEN_MAX_CHARS } from '../src/host/engine.js'
import { createNotifyCenter } from '../src/host/notify.js'
import { createRegistry } from '../src/host/registry.js'
import { createRuns, RUNS_KEEP } from '../src/host/runs.js'
import { createScheduler, SYSTEM_RESAMPLE_MS } from '../src/host/scheduler.js'
import { normalizeCard } from '../src/shared/spec.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-engine-'))
after(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })
let seq = 0
const tmpFile = name => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, name)
}

const T0 = Date.parse('2026-12-24T08:00:00.000Z')
const MIN = 60000
const iso = time => new Date(time).toISOString()

/** 一张带规则的卡片 */
const cardWith = (rules, over = {}) => normalizeCard({
  id: 'c_rule',
  title: '到手价',
  params: { schema: [{ key: 'limit', type: 'number' }], values: { limit: 3000 } },
  sources: [{ id: 'main', type: 'http', config: { url: 'https://a.test/' } }, { id: 'aux', type: 'http', config: { url: 'https://b.test/' } }],
  rules,
  ...over
})

/** 引擎 + 记录每次动作执行的桩 */
function setup ({ file, card, run } = {}) {
  let t = T0
  const clock = { now: () => t, advance: ms => { t += ms } }
  const state = { card }
  const fired = []
  const engine = createEngine({
    file,
    now: clock.now,
    getCard: id => (state.card && state.card.id === id ? state.card : null),
    run: run ?? (async (target, action, options) => { fired.push({ type: action.type, title: action.title, ...options }); return { ok: true, message: '' } })
  })
  engine.load()
  /** 送一次数据源结果进去，并等动作都执行完 */
  const feed = async (data, { sourceId = 'main', ok = true, failures } = {}) => {
    engine.handleResult({ cardId: state.card.id, sourceId, ok, data, failures })
    await engine.idle()
  }
  return { clock, engine, fired, feed, state }
}

const notifyAction = title => ({ type: 'notify', title })

test('engine：字段比较成立即触发，阈值可取自参数；动作拿到触发那一刻各数据源的数据', async () => {
  const card = cardWith([{ id: 'low', when: { field: 'main.price', op: 'lt', value: '{{params.limit}}' }, actions: [notifyAction('降价'), { type: 'webhook', url: 'https://example.com/h' }], cooldownMin: 0 }])
  const { engine, fired, feed } = setup({ card })
  assert.deepEqual(engine.statesOf(card), { low: { lastFiredAt: null, matched: false } })

  await feed({ price: 3200 })
  assert.deepEqual(fired, [])
  assert.deepEqual(engine.statesOf(card), { low: { lastFiredAt: null, matched: false } })

  await feed({ price: 2999 })
  assert.deepEqual(fired.map(item => [item.type, item.trigger, item.ruleId, item.where]), [
    ['notify', 'rule', 'low', 'rules.low.actions.0'],
    ['webhook', 'rule', 'low', 'rules.low.actions.1']
  ], '依次执行这条规则的全部动作')
  assert.deepEqual(fired[0].data, { main: { price: 2999 } })
  assert.deepEqual(engine.statesOf(card), { low: { lastFiredAt: iso(T0), matched: true } })

  // 另一个数据源出结果时同样求值，动作里能同时看到两个数据源的数据
  await feed({ stock: 3 }, { sourceId: 'aux' })
  assert.deepEqual(fired.at(-1).data, { main: { price: 2999 }, aux: { stock: 3 } })
  assert.deepEqual(engine.stats(), { evaluated: 3, fired: 2, cards: 1 })

  // 参数改了：阈值跟着变（规则本身没改，状态保留）
  card.params.values.limit = 1000
  await feed({ price: 2999 })
  assert.equal(engine.statesOf(card).low.matched, false)
  assert.equal(engine.statesOf(card).low.lastFiredAt, iso(T0))
})

test('engine：冷却时间内不重复触发，过了冷却再触发', async () => {
  const card = cardWith([{ id: 'r1', when: { field: 'main.cpu', op: 'gte', value: 90 }, actions: [notifyAction('高')], cooldownMin: 10 }])
  const { clock, engine, fired, feed } = setup({ card })
  await feed({ cpu: 95 })
  assert.equal(fired.length, 1)
  for (let i = 0; i < 5; i++) {
    clock.advance(MIN)
    await feed({ cpu: 96 + i })
  }
  assert.equal(fired.length, 1, '冷却期内条件一直成立也不再触发')
  assert.deepEqual(engine.statesOf(card).r1, { lastFiredAt: iso(T0), matched: true })
  clock.advance(5 * MIN)
  await feed({ cpu: 99 })
  assert.equal(fired.length, 2)
  assert.equal(engine.statesOf(card).r1.lastFiredAt, iso(T0 + 10 * MIN))
  clock.advance(MIN)
  await feed({ cpu: 10 })
  assert.deepEqual(engine.statesOf(card).r1, { lastFiredAt: iso(T0 + 10 * MIN), matched: false })
})

test('engine：内容变化——首次取数不算，之后与上一次不同才触发；失败的结果不算变化', async () => {
  const card = cardWith([{ id: 'chg', when: { changed: 'main.price' }, actions: [notifyAction('变了')], cooldownMin: 0 }])
  const { fired, feed } = setup({ card })
  await feed({ price: 100 })
  assert.equal(fired.length, 0, '首次取数没有可比较的上一次')
  await feed({ price: 100 })
  assert.equal(fired.length, 0)
  await feed({ price: 90 })
  assert.equal(fired.length, 1)
  await feed({ price: 90 }, { ok: false, failures: 1 })
  assert.equal(fired.length, 1, '失败时数据保留上一次的，不算变化')
  await feed({ other: 1 }, { sourceId: 'aux' })
  assert.equal(fired.length, 1, '别的数据源出结果时，这个字段没变')
  await feed({ price: 95 })
  assert.equal(fired.length, 2)
})

test('engine：「上一次的值」落盘，重启期间发生的变化在重启后的第一次取数时被发现', async () => {
  const file = tmpFile('rules-state.json')
  const card = cardWith([{ id: 'chg', when: { changed: 'main.price' }, actions: [notifyAction('变了')], cooldownMin: 0 }])
  const first = setup({ file, card })
  await first.feed({ price: 100 })
  first.engine.dispose()
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).cards.c_rule.seen, { 'main.price': 100 })

  const same = setup({ file, card })
  await same.feed({ price: 100 })
  assert.equal(same.fired.length, 0, '重启后值没变：不触发')
  await same.feed({ price: 80 })
  assert.equal(same.fired.length, 1)
  same.engine.dispose()

  const changed = setup({ file, card })
  await changed.feed({ price: 70 })
  assert.equal(changed.fired.length, 1, '重启后第一次取数就与落盘的值不同：触发')
  changed.engine.dispose()

  // 太大的值不落盘（重启后的第一次取数不算变化）
  const big = cardWith([{ id: 'chg', when: { changed: 'main.items' }, actions: [notifyAction('变了')], cooldownMin: 0 }])
  const large = setup({ file: tmpFile('rules-state.json'), card: big })
  await large.feed({ items: ['x'.repeat(SEEN_MAX_CHARS)] })
  assert.deepEqual(large.engine.stats().fired, 0)
  large.engine.flushSync()
})

test('engine：连续失败达到次数才触发，成功后计数清零', async () => {
  const card = cardWith([{ id: 'down', when: { failures: { source: 'main', count: 3 } }, actions: [notifyAction('挂了')], cooldownMin: 0 }])
  const { engine, fired, feed } = setup({ card })
  await feed(null, { ok: false, failures: 1 })
  await feed(null, { ok: false, failures: 2 })
  assert.equal(fired.length, 0)
  await feed({ x: 1 }, { sourceId: 'aux' })
  assert.equal(fired.length, 0, '别的数据源成功不影响这个数据源的失败计数')
  await feed(null, { ok: false, failures: 3 })
  assert.equal(fired.length, 1)
  assert.equal(engine.statesOf(card).down.matched, true)
  await feed({ up: true })
  assert.equal(engine.statesOf(card).down.matched, false, '成功一次计数清零')
  await feed(null, { ok: false, failures: 1 })
  assert.equal(fired.length, 1)
  // 调度器没给次数时自己累加
  await feed(null, { ok: false })
  await feed(null, { ok: false })
  assert.equal(fired.length, 2)
})

test('engine：持续满足 N 分钟——计时起点持久化，中途不成立则重新计时', async () => {
  const file = tmpFile('rules-state.json')
  const card = cardWith([{ id: 'hot', when: { sustained: { cond: { field: 'main.cpu', op: 'gt', value: 80 }, minutes: 10 } }, actions: [notifyAction('持续过高')], cooldownMin: 0 }])
  const first = setup({ file, card })
  await first.feed({ cpu: 90 })
  first.clock.advance(4 * MIN)
  await first.feed({ cpu: 91 })
  assert.equal(first.fired.length, 0)
  assert.equal(first.engine.statesOf(card).hot.matched, false)
  first.engine.dispose()
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(saved.version, 1)
  assert.deepEqual(saved.cards.c_rule.rules.hot.since, { $: T0 }, '计时起点落盘')

  // 「重启」：新实例读回计时起点，接着算
  const second = setup({ file, card })
  second.clock.advance(9 * MIN)
  await second.feed({ cpu: 92 })
  assert.equal(second.fired.length, 0, '才 9 分钟')
  second.clock.advance(MIN)
  await second.feed({ cpu: 93 })
  assert.equal(second.fired.length, 1, '从重启前的起点算起满 10 分钟')
  assert.deepEqual(second.engine.statesOf(card).hot, { lastFiredAt: iso(T0 + 10 * MIN), matched: true })

  // 中途掉下去：重新计时
  second.clock.advance(MIN)
  await second.feed({ cpu: 10 })
  second.clock.advance(MIN)
  await second.feed({ cpu: 95 })
  second.clock.advance(9 * MIN)
  await second.feed({ cpu: 95 })
  assert.equal(second.fired.length, 1)
  second.clock.advance(MIN)
  await second.feed({ cpu: 95 })
  assert.equal(second.fired.length, 2)
  second.engine.dispose()
})

test('engine：all / any 组合；规则内容被修改后丢弃旧状态（冷却与计时重新开始）', async () => {
  const rule = { id: 'r1', when: { all: [{ field: 'main.price', op: 'lt', value: 100 }, { any: [{ field: 'aux.stock', op: 'gt', value: 0 }, { field: 'main.vip', op: 'eq', value: true }] }] }, actions: [notifyAction('可以买')], cooldownMin: 600 }
  const card = cardWith([rule])
  const { clock, engine, fired, feed, state } = setup({ card })
  await feed({ price: 50 })
  assert.equal(fired.length, 0, 'all 里只成立了一半')
  await feed({ stock: 2 }, { sourceId: 'aux' })
  assert.equal(fired.length, 1)
  clock.advance(MIN)
  await feed({ price: 40 })
  assert.equal(fired.length, 1, '冷却中')

  // 改了动作（条件、冷却同理）：旧的触发时间不再可信，马上可以再触发
  state.card = cardWith([{ ...rule, actions: [notifyAction('换了文案')] }])
  assert.deepEqual(engine.statesOf(state.card), { r1: { lastFiredAt: null, matched: false } }, '规则改过后运行态里不再显示旧状态')
  await feed({ price: 40 })
  assert.equal(fired.length, 2)
  assert.equal(fired[1].title, '换了文案')
  assert.equal(engine.statesOf(state.card).r1.lastFiredAt, iso(T0 + MIN))

  // 只改了与规则无关的字段：状态保留
  state.card = { ...state.card, title: '改名' }
  clock.advance(MIN)
  await feed({ price: 30 })
  assert.equal(fired.length, 2)

  // 规则被删掉：syncCard 清掉它的状态
  state.card = cardWith([])
  engine.syncCard(state.card)
  assert.deepEqual(engine.cardIds(), [])
  assert.deepEqual(engine.statesOf(state.card), {})
})

test('engine：隐藏的卡片不求值；卡片不存在或没有规则时什么都不做', async () => {
  const card = cardWith([{ id: 'r1', when: { field: 'main.x', op: 'exists' }, actions: [notifyAction('有了')], cooldownMin: 0 }], { hidden: true })
  const { engine, fired, feed, state } = setup({ card })
  await feed({ x: 1 })
  assert.equal(fired.length, 0)
  assert.equal(engine.stats().evaluated, 0)
  state.card = { ...card, hidden: false }
  await feed({ x: 1 })
  assert.equal(fired.length, 1)

  assert.doesNotThrow(() => engine.handleResult({ cardId: 'c_missing', sourceId: 'main', ok: true, data: {} }))
  assert.doesNotThrow(() => engine.handleResult(null))
  state.card = cardWith([])
  await feed({ x: 1 })
  assert.equal(fired.length, 1)
  assert.equal(engine.dropCard('c_rule'), true)
  assert.equal(engine.dropCard('c_rule'), false)
})

test('engine：一个动作失败（甚至抛错）不影响同一条规则的其余动作；多条规则各自触发；卸载后不再执行', async () => {
  const order = []
  const events = []
  const card = cardWith([
    { id: 'a', when: { field: 'main.v', op: 'gt', value: 0 }, actions: [notifyAction('一'), notifyAction('二'), notifyAction('三')], cooldownMin: 0 },
    { id: 'b', when: { field: 'main.v', op: 'gt', value: 5 }, actions: [notifyAction('乙')], cooldownMin: 0 }
  ])
  let t = T0
  const engine = createEngine({
    now: () => t,
    devlog: { write: (event, data) => events.push({ event, data }) },
    getCard: () => card,
    run: async (target, action, options) => {
      await new Promise(resolve => setImmediate(resolve))
      order.push(`${options.ruleId}:${action.title}`)
      if (action.title === '一') return { ok: false, message: '失败了' }
      if (action.title === '二') throw new Error('炸了')
      return { ok: true, message: '' }
    }
  })
  engine.handleResult({ cardId: card.id, sourceId: 'main', ok: true, data: { v: 9 } })
  await engine.idle()
  assert.deepEqual(order, ['a:一', 'a:二', 'a:三', 'b:乙'], '同一张卡片的动作按触发顺序排队执行')
  assert.deepEqual(events.map(item => item.event), ['engine.action.failed'])

  t += MIN
  engine.handleResult({ cardId: card.id, sourceId: 'main', ok: true, data: { v: 9 } })
  engine.dispose()
  await engine.idle()
  assert.equal(order.length, 4, '卸载后排队中的动作不再执行')
  engine.handleResult({ cardId: card.id, sourceId: 'main', ok: true, data: { v: 9 } })
  assert.equal(engine.stats().fired, 4)
})

test('engine + actions：规则触发通知；未授权的命令不执行，只留下待授权的运行记录', async () => {
  const execs = []
  const authz = createAuthz()
  const notify = createNotifyCenter()
  const runs = createRuns()
  const runner = createActionRunner({ authz, notify, runs, exec: async options => { execs.push(options); return { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), ms: 1 } } })
  const card = cardWith([{ id: 'r1', when: { field: 'main.price', op: 'lt', value: 100 }, actions: [{ type: 'command', command: 'shutdown /s' }, { type: 'notify', title: '降到 ¥{{main.price}}', desktop: false }], cooldownMin: 0 }])
  const engine = createEngine({ getCard: () => card, run: runner.run })
  engine.handleResult({ cardId: card.id, sourceId: 'main', ok: true, data: { price: 88 } })
  await engine.idle()
  assert.equal(execs.length, 0, '未授权的命令不执行')
  assert.deepEqual(notify.list().list.map(item => [item.title, item.cardId]), [['降到 ¥88', 'c_rule']], '同一条规则里的通知照常发出')
  assert.deepEqual(runs.list(card.id).map(entry => [entry.type, entry.ok, entry.pending ?? false, entry.where]), [
    ['notify', true, false, 'rules.r1.actions.1'],
    ['command', false, true, 'rules.r1.actions.0']
  ])

  authz.grant(card, 'all')
  engine.handleResult({ cardId: card.id, sourceId: 'main', ok: true, data: { price: 77 } })
  await engine.idle()
  assert.deepEqual(execs.map(call => call.file), ['shutdown /s'], '授权后才执行')
})

test('runs：每张卡片保留最近 50 条，新的在前；连续相同的记录合并并累计次数；落盘与读入', () => {
  let t = T0
  const file = tmpFile('runs.json')
  const runs = createRuns({ file, now: () => t })
  runs.load()
  const tick = () => { t += 2000 }
  for (let i = 0; i < 100; i++) { runs.recordSource({ cardId: 'c_1', sourceId: 'cpu', ok: true, ms: 3 + i }); tick() }
  assert.deepEqual(runs.list('c_1'), [{ kind: 'source', sourceId: 'cpu', ok: true, ms: 102, at: iso(T0 + 99 * 2000), count: 100 }], '每两秒成功一次的数据源只占一条')

  runs.recordSource({ cardId: 'c_1', sourceId: 'api', ok: false, ms: 20, error: '请求超时', failures: 1 }); tick()
  runs.recordSource({ cardId: 'c_1', sourceId: 'cpu', ok: true, ms: 4 }); tick()
  runs.recordSource({ cardId: 'c_1', sourceId: 'api', ok: false, ms: 25, error: '请求超时' }); tick()
  runs.recordSource({ cardId: 'c_1', sourceId: 'api', ok: false, ms: 9, error: 'HTTP 500' }); tick()
  runs.recordSource({ cardId: 'c_1', sourceId: 'cmd', ok: false, skipped: '待授权' }); tick()
  runs.recordAction({ cardId: 'c_1', trigger: 'rule', ruleId: 'r1', where: 'rules.r1.actions.0', type: 'notify', ok: true, message: '已发送通知' }); tick()
  runs.recordAction({ cardId: 'c_1', trigger: 'click', where: 'onClick', type: 'webhook', ok: false, pending: true, message: '待授权' })
  const list = runs.list('c_1')
  assert.deepEqual(list.map(entry => [entry.kind, entry.sourceId ?? entry.type, entry.ok, entry.count]), [
    ['action', 'webhook', false, 1],
    ['action', 'notify', true, 1],
    ['source', 'cmd', false, 1],
    ['source', 'api', false, 1],
    ['source', 'api', false, 2],
    ['source', 'cpu', true, 101]
  ])
  assert.deepEqual(list[2], { kind: 'source', sourceId: 'cmd', ok: false, skipped: '待授权', at: iso(T0 + 104 * 2000), count: 1 })
  assert.deepEqual({ error: list[3].error, ms: list[3].ms }, { error: 'HTTP 500', ms: 9 })
  assert.deepEqual({ error: list[4].error, ms: list[4].ms }, { error: '请求超时', ms: 25 }, '错误换了就另起一条')
  assert.deepEqual(list[0], { kind: 'action', trigger: 'click', where: 'onClick', type: 'webhook', ok: false, message: '待授权', pending: true, at: iso(t), count: 1 })
  assert.equal(list[1].ruleId, 'r1')

  for (let i = 0; i < RUNS_KEEP + 20; i++) runs.recordSource({ cardId: 'c_2', sourceId: `s${i}`, ok: true })
  assert.equal(runs.list('c_2').length, RUNS_KEEP)
  assert.equal(runs.list('c_2')[0].sourceId, `s${RUNS_KEEP + 19}`)
  assert.deepEqual(runs.list('c_missing'), [])
  runs.recordSource(null)
  runs.recordAction({ cardId: '', type: 'x' })

  assert.equal(fs.existsSync(file), false, '节流窗口内还没写')
  assert.equal(runs.flushSync(), true)
  const again = createRuns({ file })
  assert.deepEqual(again.load(), { cards: 2 })
  assert.deepEqual(again.list('c_1'), list)
  assert.equal(again.dropCard('c_2'), true)
  assert.deepEqual(again.cardIds(), ['c_1'])
})

test('runs：被跳过的记为「已跳过」并带原因，待授权与不可用各有标记；连续的跳过合并成一条', () => {
  let t = T0
  const runs = createRuns({ now: () => t })
  runs.recordSource({ cardId: 'c_1', sourceId: 'web', ok: true, ms: 800 }); t += 1000
  for (let i = 0; i < 3; i++) { runs.recordSource({ cardId: 'c_1', sourceId: 'web', ok: false, skipped: '浏览器未运行，已跳过', ms: 400 + i }); t += 1000 }
  runs.recordSource({ cardId: 'c_1', sourceId: 'ai', ok: false, skipped: '没有可用的默认模型', unavailable: true, ms: 1 }); t += 1000
  runs.recordSource({ cardId: 'c_1', sourceId: 'cmd', ok: false, skipped: '待授权', pending: true }); t += 1000
  runs.recordSource({ cardId: 'c_1', sourceId: 'ai', ok: false, skipped: '今日 AI 刷新次数已用完' })
  assert.deepEqual(runs.list('c_1'), [
    { kind: 'source', sourceId: 'ai', ok: false, skipped: '今日 AI 刷新次数已用完', at: iso(T0 + 6000), count: 1 },
    { kind: 'source', sourceId: 'cmd', ok: false, skipped: '待授权', pending: true, at: iso(T0 + 5000), count: 1 },
    { kind: 'source', sourceId: 'ai', ok: false, skipped: '没有可用的默认模型', unavailable: true, at: iso(T0 + 4000), count: 1 },
    { kind: 'source', sourceId: 'web', ok: false, skipped: '浏览器未运行，已跳过', at: iso(T0 + 3000), count: 3 },
    { kind: 'source', sourceId: 'web', ok: true, ms: 800, at: iso(T0), count: 1 }
  ], '跳过的不记耗时、不带 error')
})

/** 假时钟：时间只在 advance 时前进 */
function fakeClock (start = new Date(2026, 11, 24, 8, 0, 0, 0).getTime()) {
  let t = start
  let id = 0
  const timers = new Map()
  const settle = () => new Promise(resolve => setImmediate(resolve))
  return {
    now: () => t,
    setTimer (fn, ms) { const handle = { id: ++id, at: t + ms, fn, unref () {} }; timers.set(handle.id, handle); return handle },
    clearTimer (handle) { if (handle) timers.delete(handle.id) },
    async advance (ms) {
      const end = t + ms
      await settle()
      for (;;) {
        let next = null
        for (const handle of timers.values()) if (handle.at <= end && (next === null || handle.at < next.at)) next = handle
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

test('scheduler + engine：调度器每出一次结果就求值，失败计入连续失败次数；被跳过的不送规则引擎', async () => {
  const clock = fakeClock()
  let mode = 'ok'
  let n = 0
  const registry = createRegistry(['http', 'command'].map(type => ({
    type,
    describe: { summary: type, config: [], output: '' },
    run: () => (mode === 'ok' ? Promise.resolve({ n: ++n }) : Promise.reject(new Error('连不上')))
  })))
  const scheduler = createScheduler({ registry, authz: createAuthz(), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  const fired = []
  const results = []
  const runs = createRuns({ now: clock.now })
  const engine = createEngine({ now: clock.now, getCard: id => scheduler.cardOf(id), run: async (card, action, options) => { fired.push([options.ruleId, action.title, JSON.stringify(options.data)]); return { ok: true, message: '' } } })
  scheduler.onResult(result => {
    results.push(result)
    runs.recordSource(result)
    if (result.skipped === undefined) engine.handleResult(result)
  })
  const card = normalizeCard({
    id: 'c_live',
    title: '接口',
    sources: [
      { id: 'main', type: 'http', config: { url: 'https://a.test/' }, schedule: { mode: 'interval', every: 10, unit: 's' } },
      { id: 'cmd', type: 'command', config: { command: 'whoami' } }
    ],
    rules: [
      { id: 'chg', when: { changed: 'main.n' }, actions: [notifyAction('变了')], cooldownMin: 0 },
      { id: 'down', when: { failures: { source: 'main', count: 2 } }, actions: [notifyAction('挂了')], cooldownMin: 60 }
    ]
  })
  scheduler.applyCard(card)
  assert.equal(scheduler.cardOf('c_live').id, 'c_live')
  assert.equal(scheduler.cardOf('c_missing'), null)
  await clock.advance(10000)
  await engine.idle()
  assert.deepEqual(fired, [['chg', '变了', '{"main":{"n":2}}']], '第二次取数与第一次不同')
  assert.deepEqual(results.filter(result => result.sourceId === 'cmd'), [{ cardId: 'c_live', sourceId: 'cmd', ok: false, skipped: '待授权', pending: true }])
  assert.deepEqual(Object.keys(results.find(result => result.sourceId === 'main')), ['cardId', 'sourceId', 'ok', 'error', 'ms', 'failures', 'data'])

  mode = 'fail'
  await clock.advance(10000)
  await engine.idle()
  assert.equal(fired.length, 1, '失败一次还不够')
  await clock.advance(3600000)
  await engine.idle()
  assert.deepEqual(fired.at(-1).slice(0, 2), ['down', '挂了'])
  assert.equal(fired.filter(item => item[0] === 'down').length, 1, '退避重试期间反复失败，冷却内只触发一次')
  const last = results.filter(result => result.sourceId === 'main').at(-1)
  assert.deepEqual({ ok: last.ok, error: last.error, data: last.data }, { ok: false, error: '连不上', data: { n: 2 } }, '失败的结果带着上一次成功的数据')
  assert.ok(last.failures >= 2)

  const recorded = runs.list('c_live')
  assert.deepEqual(recorded.map(entry => [entry.sourceId, entry.ok, entry.skipped ?? entry.error ?? '']), [['main', false, '连不上'], ['main', true, ''], ['cmd', false, '待授权']])
  scheduler.dispose()
  engine.dispose()
})

test('scheduler：试跑 system 的 cpu / net 时首次采样为空就隔约 600 毫秒再采一次，返回第二次的结果', async () => {
  const clock = fakeClock()
  const calls = []
  const registry = createRegistry([{
    type: 'system',
    describe: { summary: 'system', config: [], output: '' },
    run: config => {
      calls.push(clock.now())
      const first = calls.length % 2 === 1
      const out = {}
      for (const name of config.metrics) {
        if (name === 'cpu') out.cpu = first ? null : 12.5
        else if (name === 'net') out.net = { rx: first ? null : 1024, tx: first ? null : 2048, rxTotal: 1, txTotal: 2 }
        else out[name] = { total: 16 }
      }
      return Promise.resolve(out)
    }
  }])
  const scheduler = createScheduler({ registry, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  const run = async config => {
    const pending = scheduler.testRun({ type: 'system', config })
    await clock.advance(SYSTEM_RESAMPLE_MS)
    return pending
  }
  let result = await run({ metrics: ['cpu', 'mem'] })
  assert.deepEqual(result.data, { cpu: 12.5, mem: { total: 16 } })
  assert.equal(calls.length, 2)
  assert.equal(calls[1] - calls[0], SYSTEM_RESAMPLE_MS)
  assert.equal(SYSTEM_RESAMPLE_MS, 600)

  result = await run({ metrics: ['net'] })
  assert.deepEqual(result.data.net, { rx: 1024, tx: 2048, rxTotal: 1, txTotal: 2 })
  assert.equal(calls.length, 4)

  // 没请求 cpu / net：只采一次
  calls.push(0) // 让下一次调用落在「第二次」的分支上也无妨：mem 不受影响
  result = await run({ metrics: ['mem'] })
  assert.deepEqual(result.data, { mem: { total: 16 } })
  assert.equal(calls.length, 6)
  scheduler.dispose()
})
