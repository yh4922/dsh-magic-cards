/*
 * @Description: shared/schedule 的单元测试：校验、最小间隔钳制、下次执行时间（含跨天、跨周、跨年）
 * @Author: Yohann
 * @Date: 2026-12-24 15:40:00
 * @FilePath: /test/shared-schedule.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clampSchedule, intervalSeconds, nextRunAt, validateSchedule } from '../src/shared/schedule.js'

// 用本地时间构造，断言与运行机器的时区无关。2026-12-24 是周四
const at = (month, day, hour, minute = 0, second = 0, year = 2026) => new Date(year, month - 1, day, hour, minute, second, 0).getTime()

test('validateSchedule：三种模式的合法写法', () => {
  assert.deepEqual(validateSchedule({ mode: 'manual' }, 'http'), [])
  assert.deepEqual(validateSchedule({ mode: 'interval', every: 10, unit: 's' }, 'http'), [])
  assert.deepEqual(validateSchedule({ mode: 'interval', every: 6, unit: 'h' }, 'browser'), [])
  assert.deepEqual(validateSchedule({ mode: 'interval', every: 0.5, unit: 'h' }, 'ai'), [])
  assert.deepEqual(validateSchedule({ mode: 'times', times: [{ days: 'daily', at: '08:00' }, { days: [1, 7], at: '23:59' }] }, 'ai'), [])
  // 类型未知时不检查下限
  assert.deepEqual(validateSchedule({ mode: 'interval', every: 1, unit: 's' }), [])
})

test('validateSchedule：各类错误', () => {
  assert.equal(validateSchedule(null, 'http').length, 1)
  assert.equal(validateSchedule({ mode: 'cron' }, 'http').length, 1)
  assert.equal(validateSchedule({ mode: 'interval', every: 0, unit: 's' }, 'http').length, 1)
  assert.equal(validateSchedule({ mode: 'interval', every: '10', unit: 's' }, 'http').length, 1)
  assert.equal(validateSchedule({ mode: 'interval', every: 10, unit: 'd' }, 'http').length, 1)
  assert.equal(validateSchedule({ mode: 'interval', every: -1, unit: 'x' }, 'http').length, 2)
  assert.equal(validateSchedule({ mode: 'times', times: [] }, 'http').length, 1)
  assert.equal(validateSchedule({ mode: 'times' }, 'http').length, 1)
  for (const bad of ['24:00', '8:00', '08:60', '0800', '', 800]) {
    assert.equal(validateSchedule({ mode: 'times', times: [{ days: 'daily', at: bad }] }, 'http').length, 1, String(bad))
  }
  for (const bad of [[], [0], [8], [1.5], ['1'], 'weekly', undefined]) {
    assert.equal(validateSchedule({ mode: 'times', times: [{ days: bad, at: '08:00' }] }, 'http').length, 1, JSON.stringify(bad))
  }
  assert.equal(validateSchedule({ mode: 'times', times: ['08:00'] }, 'http').length, 1)
})

test('validateSchedule：间隔不得小于数据源类型的最小间隔', () => {
  assert.match(validateSchedule({ mode: 'interval', every: 9, unit: 's' }, 'http')[0], /10 秒/)
  assert.match(validateSchedule({ mode: 'interval', every: 4, unit: 'm' }, 'browser')[0], /5 分钟/)
  assert.match(validateSchedule({ mode: 'interval', every: 29, unit: 'm' }, 'ai')[0], /30 分钟/)
  assert.deepEqual(validateSchedule({ mode: 'interval', every: 30, unit: 'm' }, 'ai'), [])
  assert.deepEqual(validateSchedule({ mode: 'interval', every: 2, unit: 's' }, 'system'), [])
  assert.equal(validateSchedule({ mode: 'interval', every: 1, unit: 's' }, 'system').length, 1)
})

test('intervalSeconds：换算成秒，其他模式返回 null', () => {
  assert.equal(intervalSeconds({ mode: 'interval', every: 30, unit: 's' }), 30)
  assert.equal(intervalSeconds({ mode: 'interval', every: 5, unit: 'm' }), 300)
  assert.equal(intervalSeconds({ mode: 'interval', every: 6, unit: 'h' }), 21600)
  assert.equal(intervalSeconds({ mode: 'manual' }), null)
  assert.equal(intervalSeconds({ mode: 'times', times: [] }), null)
  assert.equal(intervalSeconds({ mode: 'interval', every: 5, unit: 'd' }), null)
  assert.equal(intervalSeconds(undefined), null)
})

test('clampSchedule：小于最小间隔时提升，返回新对象', () => {
  const short = { mode: 'interval', every: 1, unit: 'm' }
  assert.deepEqual(clampSchedule(short, 'browser'), { schedule: { mode: 'interval', every: 5, unit: 'm' }, clamped: true })
  assert.deepEqual(short, { mode: 'interval', every: 1, unit: 'm' }, '不修改入参')
  assert.deepEqual(clampSchedule({ mode: 'interval', every: 3, unit: 's' }, 'http'), { schedule: { mode: 'interval', every: 10, unit: 's' }, clamped: true })
  assert.deepEqual(clampSchedule({ mode: 'interval', every: 60, unit: 's' }, 'ai').schedule, { mode: 'interval', every: 30, unit: 'm' })

  const fine = { mode: 'interval', every: 6, unit: 'h' }
  const kept = clampSchedule(fine, 'browser')
  assert.deepEqual(kept, { schedule: fine, clamped: false })
  assert.notEqual(kept.schedule, fine)
  assert.equal(clampSchedule({ mode: 'manual' }, 'ai').clamped, false)
  assert.equal(clampSchedule({ mode: 'times', times: [{ days: 'daily', at: '08:00' }] }, 'ai').clamped, false)
})

test('nextRunAt：manual 与非法配置返回 null', () => {
  assert.equal(nextRunAt({ mode: 'manual' }, { now: 1000 }), null)
  assert.equal(nextRunAt(null, { now: 1000 }), null)
  assert.equal(nextRunAt({ mode: 'interval', every: 0, unit: 's' }, { now: 1000 }), null)
  assert.equal(nextRunAt({ mode: 'times', times: [{ days: 'daily', at: '25:00' }] }, { now: 1000 }), null)
})

test('nextRunAt：interval 模式', () => {
  const schedule = { mode: 'interval', every: 5, unit: 'm' }
  const now = at(12, 24, 15, 0)
  assert.equal(nextRunAt(schedule, { now }), now, '从未执行过立即执行')
  assert.equal(nextRunAt(schedule, { now, lastRunAt: now - 60000 }), now + 240000)
  assert.equal(nextRunAt(schedule, { now, lastRunAt: now - 300000 }), now, '刚好到期')
  assert.equal(nextRunAt(schedule, { now, lastRunAt: now - 3600000 }), now, '已过期返回 now')
  // 时钟回拨导致 lastRunAt 在未来时，最多再等一个间隔
  assert.equal(nextRunAt(schedule, { now, lastRunAt: now + 86400000 }), now + 300000)
})

test('nextRunAt：times 模式，当天稍后与跨天', () => {
  const daily = { mode: 'times', times: [{ days: 'daily', at: '08:00' }, { days: 'daily', at: '18:30' }] }
  assert.equal(nextRunAt(daily, { now: at(12, 24, 7, 59, 59) }), at(12, 24, 8, 0))
  assert.equal(nextRunAt(daily, { now: at(12, 24, 15, 0) }), at(12, 24, 18, 30))
  assert.equal(nextRunAt(daily, { now: at(12, 24, 18, 30) }), at(12, 25, 8, 0), '严格晚于 now：正好等于时取下一个')
  assert.equal(nextRunAt(daily, { now: at(12, 24, 23, 0) }), at(12, 25, 8, 0), '跨天')
  // lastRunAt 晚于 now 时以它为基准，避免同一时刻重复执行
  assert.equal(nextRunAt(daily, { now: at(12, 24, 7, 59), lastRunAt: at(12, 24, 8, 0) }), at(12, 24, 18, 30))
  assert.equal(nextRunAt(daily, { now: at(12, 24, 9, 0), lastRunAt: at(12, 24, 8, 0) }), at(12, 24, 18, 30))
})

test('nextRunAt：times 模式，按星期与跨周、跨年', () => {
  const now = at(12, 24, 15, 0)
  assert.equal(new Date(now).getDay(), 4, '前提：2026-12-24 是周四')
  const on = (days, time) => ({ mode: 'times', times: [{ days, at: time }] })
  assert.equal(nextRunAt(on([4], '18:00'), { now }), at(12, 24, 18, 0), '当天稍后')
  assert.equal(nextRunAt(on([4], '09:00'), { now }), at(12, 31, 9, 0), '今天的时刻已过，跨到下周同一天')
  assert.equal(nextRunAt(on([1], '09:00'), { now }), at(12, 28, 9, 0), '周一在下周')
  assert.equal(nextRunAt(on([7], '09:00'), { now }), at(12, 27, 9, 0), '7 表示周日')
  assert.equal(nextRunAt(on([3], '23:59'), { now }), at(12, 30, 23, 59), '周三已过，等下周三')
  assert.equal(nextRunAt(on([1, 5], '09:00'), { now }), at(12, 25, 9, 0), '多个星期取最近的')
  assert.equal(nextRunAt(on([5], '00:00'), { now: at(12, 31, 23, 59) }), at(1, 1, 0, 0, 0, 2027), '跨年：2027-01-01 是周五')

  const mixed = { mode: 'times', times: [{ days: [1], at: '09:00' }, { days: 'daily', at: '07:00' }, { days: [6, 7], at: '10:00' }] }
  assert.equal(nextRunAt(mixed, { now }), at(12, 25, 7, 0), '多条取最早的一个')
  assert.equal(nextRunAt(mixed, { now: at(12, 26, 7, 0) }), at(12, 26, 10, 0))
  assert.equal(nextRunAt(mixed, { now: at(12, 28, 7, 30) }), at(12, 28, 9, 0))
})
