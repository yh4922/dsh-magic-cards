/*
 * @Description: shared/rules 的单元测试：条件校验、各运算符求值、sustained 状态流转、冷却判断
 * @Author: Yohann
 * @Date: 2026-12-24 15:40:00
 * @FilePath: /test/shared-rules.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CONDITION_OPS, evaluateCondition, shouldFire, validateCondition } from '../src/shared/rules.js'

const MIN = 60000
const data = {
  main: { price: 99, text: '库存 12 件', priceText: '99.00', tags: ['a', 'b'], empty: '', nothing: null, up: true, nested: { n: 5 } }
}
const matched = (when, ctx = {}) => evaluateCondition(when, { data, now: 0, ...ctx }).matched

test('validateCondition：合法形态', () => {
  assert.deepEqual(validateCondition({ field: 'main.price', op: 'lt', value: 100 }), [])
  assert.deepEqual(validateCondition({ field: 'main.price', op: 'lt', value: '{{params.limit}}' }), [])
  assert.deepEqual(validateCondition({ field: 'main.price', op: 'exists' }), [])
  assert.deepEqual(validateCondition({ changed: 'main.price' }), [])
  assert.deepEqual(validateCondition({ failures: { source: 'main', count: 3 } }), [])
  assert.deepEqual(validateCondition({ sustained: { cond: { field: 'main.cpu', op: 'gt', value: 90 }, minutes: 5 } }), [])
  assert.deepEqual(validateCondition({
    all: [
      { field: 'main.price', op: 'gte', value: 1 },
      { any: [{ changed: 'main.text' }, { sustained: { cond: { field: 'main.up', op: 'eq', value: false }, minutes: 1 } }] }
    ]
  }), [])
  assert.deepEqual(CONDITION_OPS, ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'notContains', 'exists'])
})

test('validateCondition：各类错误', () => {
  const bad = [
    null,
    'main.price > 1',
    {},
    { all: [] },
    { any: 'x' },
    { all: [{ changed: 'a.b' }], any: [{ changed: 'a.b' }] },
    { field: '', op: 'eq', value: 1 },
    { field: 'main.price', op: 'between', value: 1 },
    { field: 'main.price', op: 'eq' },
    { field: 'main.price', op: 'gt', value: true },
    { field: 'main.price', op: 'exists', value: 'yes' },
    { changed: 42 },
    { failures: 3 },
    { failures: { source: 'main', count: 0 } },
    { failures: { source: '', count: 2 } },
    { sustained: { cond: { changed: 'main.price' }, minutes: 0 } },
    { sustained: { minutes: 5 } },
    { all: [{ field: 'main.price', op: 'eq', value: 1 }, { nope: true }] }
  ]
  for (const when of bad) {
    const errors = validateCondition(when)
    assert.ok(errors.length > 0, `应判为不合法：${JSON.stringify(when)}`)
    assert.ok(errors.every(message => typeof message === 'string' && message.length > 0))
  }
})

test('validateCondition：嵌套深度不超过 4 层', () => {
  const leaf = { field: 'main.price', op: 'gt', value: 1 }
  const depth4 = { all: [{ any: [{ all: [leaf] }] }] }
  const depth5 = { all: [{ any: [{ all: [{ sustained: { cond: leaf, minutes: 1 } }] }] }] }
  assert.deepEqual(validateCondition(depth4), [])
  assert.match(validateCondition(depth5).join('\n'), /不能超过 4 层/)
  assert.equal(evaluateCondition(depth4, { data, now: 0 }).matched, true)
  assert.equal(evaluateCondition(depth5, { data, now: 0 }).matched, false, '超深的条件一律不匹配')
})

test('evaluateCondition：比较运算', () => {
  assert.equal(matched({ field: 'main.price', op: 'eq', value: 99 }), true)
  assert.equal(matched({ field: 'main.priceText', op: 'eq', value: 99 }), true, '数字字符串与数字按数值比较')
  assert.equal(matched({ field: 'main.empty', op: 'eq', value: 0 }), false, '空串不等于 0')
  assert.equal(matched({ field: 'main.nested', op: 'eq', value: { n: 5 } }), true)
  assert.equal(matched({ field: 'main.price', op: 'ne', value: 99 }), false)
  assert.equal(matched({ field: 'main.price', op: 'ne', value: 100 }), true)
  assert.equal(matched({ field: 'main.price', op: 'gt', value: 98 }), true)
  assert.equal(matched({ field: 'main.price', op: 'gt', value: 99 }), false)
  assert.equal(matched({ field: 'main.price', op: 'gte', value: 99 }), true)
  assert.equal(matched({ field: 'main.price', op: 'lt', value: '100' }), true)
  assert.equal(matched({ field: 'main.priceText', op: 'lte', value: 99 }), true)
  assert.equal(matched({ field: 'main.nested.n', op: 'lt', value: 5 }), false)
})

test('evaluateCondition：数值比较任一侧不是数字则不匹配', () => {
  for (const op of ['gt', 'gte', 'lt', 'lte']) {
    assert.equal(matched({ field: 'main.text', op, value: 1 }), false)
    assert.equal(matched({ field: 'main.missing', op, value: 1 }), false)
    assert.equal(matched({ field: 'main.price', op, value: 'abc' }), false)
    // 抓取失败留下的 null / 空串不能当成 0，否则「低于阈值」会误报
    assert.equal(matched({ field: 'main.nothing', op, value: 0 }), false)
    assert.equal(matched({ field: 'main.empty', op, value: 0 }), false)
    assert.equal(matched({ field: 'main.up', op, value: 1 }), false)
  }
})

test('evaluateCondition：contains / notContains / exists', () => {
  assert.equal(matched({ field: 'main.text', op: 'contains', value: '库存' }), true)
  assert.equal(matched({ field: 'main.text', op: 'contains', value: 12 }), true)
  assert.equal(matched({ field: 'main.text', op: 'notContains', value: '缺货' }), true)
  assert.equal(matched({ field: 'main.text', op: 'notContains', value: '库存' }), false)
  assert.equal(matched({ field: 'main.tags', op: 'contains', value: 'b' }), true)
  assert.equal(matched({ field: 'main.tags', op: 'notContains', value: 'c' }), true)
  assert.equal(matched({ field: 'main.missing', op: 'contains', value: 'x' }), false)
  assert.equal(matched({ field: 'main.missing', op: 'notContains', value: 'x' }), false, '字段缺失时两个运算都不匹配')
  assert.equal(matched({ field: 'main.price', op: 'exists' }), true)
  assert.equal(matched({ field: 'main.price', op: 'exists', value: true }), true)
  assert.equal(matched({ field: 'main.nothing', op: 'exists' }), false)
  assert.equal(matched({ field: 'main.missing', op: 'exists', value: false }), true)
  assert.equal(matched({ field: 'main.empty', op: 'exists' }), true)
})

test('evaluateCondition：all / any 组合与非法条件', () => {
  const yes = { field: 'main.price', op: 'eq', value: 99 }
  const no = { field: 'main.price', op: 'eq', value: 1 }
  assert.equal(matched({ all: [yes, yes] }), true)
  assert.equal(matched({ all: [yes, no] }), false)
  assert.equal(matched({ any: [no, yes] }), true)
  assert.equal(matched({ any: [no, no] }), false)
  assert.equal(matched({ all: [yes, { any: [no, { all: [yes] }] }] }), true)
  assert.equal(matched({ all: [] }), false, '空的 all 不能恒为真')
  assert.equal(matched(null), false)
  assert.equal(matched({ field: 'main.price', op: 'between', value: 1 }), false)
  assert.doesNotThrow(() => evaluateCondition({ changed: 'main.price' }))
})

test('evaluateCondition：changed 在没有上一次的值时不匹配', () => {
  const when = { changed: 'main.price' }
  assert.equal(matched(when), false, '没有 prev')
  assert.equal(matched(when, { prev: {} }), false)
  assert.equal(matched(when, { prev: { main: { text: 'x' } } }), false, 'prev 里没有该字段')
  assert.equal(matched(when, { prev: { main: { price: 99 } } }), false)
  assert.equal(matched(when, { prev: { main: { price: 120 } } }), true)
  assert.equal(matched({ changed: 'main.tags' }, { prev: { main: { tags: ['a', 'b'] } } }), false, '按深度相等判断')
  assert.equal(matched({ changed: 'main.tags' }, { prev: { main: { tags: ['a'] } } }), true)
  assert.equal(matched({ changed: 'main' }, { prev: { main: { ...data.main } } }), false)
})

test('evaluateCondition：failures 按数据源的连续失败次数', () => {
  const when = { failures: { source: 'main', count: 3 } }
  assert.equal(matched(when), false)
  assert.equal(matched(when, { failures: { main: 2 } }), false)
  assert.equal(matched(when, { failures: { main: 3 } }), true)
  assert.equal(matched(when, { failures: { other: 9 } }), false)
})

test('evaluateCondition：sustained 的状态流转', () => {
  const when = { sustained: { cond: { field: 'main.cpu', op: 'gt', value: 90 }, minutes: 5 } }
  const hot = { main: { cpu: 95 } }
  const cool = { main: { cpu: 10 } }
  const t0 = 1000000

  let result = evaluateCondition(when, { data: hot, now: t0 })
  assert.equal(result.matched, false, '首次成立只记下起点')
  assert.deepEqual(result.state, { since: { $: t0 } })

  result = evaluateCondition(when, { data: hot, now: t0 + 4 * MIN, state: result.state })
  assert.equal(result.matched, false, '未满 5 分钟')
  assert.deepEqual(result.state, { since: { $: t0 } }, '起点不随时间前移')

  result = evaluateCondition(when, { data: hot, now: t0 + 5 * MIN, state: JSON.parse(JSON.stringify(result.state)) })
  assert.equal(result.matched, true, '持续满 5 分钟；state 经 JSON 往返后仍可用')

  result = evaluateCondition(when, { data: hot, now: t0 + 9 * MIN, state: result.state })
  assert.equal(result.matched, true, '之后持续匹配，由冷却时间控制是否再次触发')

  result = evaluateCondition(when, { data: cool, now: t0 + 10 * MIN, state: result.state })
  assert.equal(result.matched, false)
  assert.deepEqual(result.state, { since: {} }, '内层不成立时清除记录')

  result = evaluateCondition(when, { data: hot, now: t0 + 11 * MIN, state: result.state })
  assert.equal(result.matched, false, '重新成立要重新计时')
  assert.deepEqual(result.state, { since: { $: t0 + 11 * MIN } })

  // 时钟回拨：记录的起点在未来，重新计时
  result = evaluateCondition(when, { data: hot, now: t0, state: { since: { $: t0 + 60 * MIN } } })
  assert.equal(result.matched, false)
  assert.deepEqual(result.state, { since: { $: t0 } })
})

test('evaluateCondition：组合中的 sustained 各自计时，且不因短路漏记', () => {
  const when = {
    all: [
      { field: 'main.enabled', op: 'eq', value: true },
      { sustained: { cond: { field: 'main.cpu', op: 'gt', value: 90 }, minutes: 2 } },
      { sustained: { cond: { field: 'main.mem', op: 'gt', value: 80 }, minutes: 1 } }
    ]
  }
  const t0 = 5000000
  // 第一个条件不成立，但后面的 sustained 仍然要开始计时
  let result = evaluateCondition(when, { data: { main: { enabled: false, cpu: 95, mem: 10 } }, now: t0 })
  assert.equal(result.matched, false)
  assert.deepEqual(result.state, { since: { '$.all.1': t0 } })

  result = evaluateCondition(when, { data: { main: { enabled: true, cpu: 95, mem: 85 } }, now: t0 + MIN, state: result.state })
  assert.equal(result.matched, false)
  assert.deepEqual(result.state, { since: { '$.all.1': t0, '$.all.2': t0 + MIN } })

  result = evaluateCondition(when, { data: { main: { enabled: true, cpu: 95, mem: 85 } }, now: t0 + 2 * MIN, state: result.state })
  assert.equal(result.matched, true)

  const input = { since: { '$.all.1': t0 } }
  const frozen = JSON.stringify(input)
  evaluateCondition(when, { data: { main: { enabled: true, cpu: 1, mem: 1 } }, now: t0 + MIN, state: input })
  assert.equal(JSON.stringify(input), frozen, '不修改传入的 state')
})

test('shouldFire：匹配且过了冷却时间才触发', () => {
  const now = 100 * MIN
  assert.equal(shouldFire({ matched: false, lastFiredAt: null, cooldownMin: 0, now }), false)
  assert.equal(shouldFire({ matched: true, lastFiredAt: null, cooldownMin: 60, now }), true, '从未触发过')
  assert.equal(shouldFire({ matched: true, cooldownMin: 60, now }), true)
  assert.equal(shouldFire({ matched: true, lastFiredAt: now - 59 * MIN, cooldownMin: 60, now }), false)
  assert.equal(shouldFire({ matched: true, lastFiredAt: now - 60 * MIN, cooldownMin: 60, now }), true)
  assert.equal(shouldFire({ matched: true, lastFiredAt: now - 1, cooldownMin: 0, now }), true, '冷却为 0 每次都触发')
  assert.equal(shouldFire({ matched: true, lastFiredAt: now + 10 * MIN, cooldownMin: 60, now }), true, '时钟回拨后旧记录作废')
  assert.equal(shouldFire({ matched: 'yes', lastFiredAt: null, cooldownMin: 0, now }), false)
})
