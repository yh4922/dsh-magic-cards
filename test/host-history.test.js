/*
 * @Description: 历史采样测试：环形缓冲与上限、数值转换、按卡片清理、节流落盘与原子写、损坏文件降级
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /test/host-history.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test } from 'node:test'
import { createHistory, HISTORY_FLUSH_MS, HISTORY_VERSION, toSample } from '../src/host/history.js'
import { HISTORY_DEFAULT, HISTORY_MAX } from '../src/shared/limits.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-history-'))
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

let seq = 0
/** 每个用例一个独立的文件；clock.t 可手动拨动 */
function setup () {
  const dir = path.join(tmpRoot, String(++seq))
  const file = path.join(dir, 'history.json')
  const events = []
  const devlog = { write: (event, data) => { events.push({ event, data }); return true } }
  const clock = { t: 1000 }
  const history = createHistory({ file, devlog, now: () => clock.t })
  return { dir, file, history, clock, events, devlog }
}

const readDisk = file => JSON.parse(fs.readFileSync(file, 'utf8'))

test('history：toSample 只接受有限数与数字字符串', () => {
  assert.equal(toSample(12.5), 12.5)
  assert.equal(toSample(0), 0)
  assert.equal(toSample(' 42 '), 42)
  assert.equal(toSample('-3.5e2'), -350)
  for (const value of [null, undefined, '', '   ', 'abc', '12px', true, false, [], [5], {}, NaN, Infinity, -Infinity]) {
    assert.equal(toSample(value), null, `${JSON.stringify(value)} 不该被记录`)
  }
})

test('history：按「卡片 / 数据源.字段」记录 [时间戳, 数值]，非有限数不记录', () => {
  const { history, clock } = setup()
  assert.deepEqual(history.record('c_a', 'main.price', '12.5'), [1000, 12.5])
  clock.t = 2000
  assert.equal(history.record('c_a', 'main.price', 'N/A'), null)
  assert.equal(history.record('c_a', 'main.price', null), null)
  assert.deepEqual(history.record('c_a', 'main.price', 13), [2000, 13])
  assert.deepEqual(history.record('c_a', 'main.stock', 4, { at: 2500 }), [2500, 4], '可以指定时间戳')
  assert.deepEqual(history.record('c_b', 'main.price', 99), [2000, 99])
  assert.equal(history.record(null, 'main.price', 1), null)

  assert.deepEqual(history.get('c_a'), { 'main.price': [[1000, 12.5], [2000, 13]], 'main.stock': [[2500, 4]] })
  assert.deepEqual(history.get('c_b'), { 'main.price': [[2000, 99]] })
  assert.deepEqual(history.get('c_none'), {})
  assert.deepEqual(history.stats(), { cards: 2, series: 3, points: 4, writes: 0, pending: true })

  // get 返回副本，改了不影响内部
  history.get('c_a')['main.price'][0][1] = -1
  assert.equal(history.get('c_a')['main.price'][0][1], 12.5)
})

test('history：超过上限丢弃最旧的；缺省上限为 HISTORY_DEFAULT，最多 HISTORY_MAX', () => {
  const { history, clock } = setup()
  for (let i = 1; i <= 8; i++) {
    clock.t = i
    history.record('c_a', 'main.v', i * 10, { max: 3 })
  }
  assert.deepEqual(history.get('c_a')['main.v'], [[6, 60], [7, 70], [8, 80]])
  // 上限调小后，下一次记录时收缩
  history.record('c_a', 'main.v', 90, { max: 2, at: 9 })
  assert.deepEqual(history.get('c_a')['main.v'], [[8, 80], [9, 90]])

  for (let i = 0; i < HISTORY_DEFAULT + 20; i++) history.record('c_b', 'main.v', i, { at: i })
  assert.equal(history.get('c_b')['main.v'].length, HISTORY_DEFAULT)
  assert.deepEqual(history.get('c_b')['main.v'][0], [20, 20])

  for (let i = 0; i < HISTORY_MAX + 5; i++) history.record('c_c', 'main.v', i, { at: i, max: HISTORY_MAX * 10 })
  assert.equal(history.get('c_c')['main.v'].length, HISTORY_MAX, '声明的上限再大也不超过 HISTORY_MAX')
  for (const bad of [0, -1, 2.5, 'x', null]) history.record('c_d', 'main.v', 1, { max: bad })
  assert.equal(history.get('c_d')['main.v'].length, 5, '不合法的上限按缺省值处理')
})

test('history：prune 只保留仍在使用的序列，dropCard 清掉整张卡片', () => {
  const { history } = setup()
  history.record('c_a', 'main.price', 1)
  history.record('c_a', 'main.stock', 2)
  history.record('c_a', 'old.v', 3)
  history.record('c_b', 'main.v', 4)
  assert.equal(history.prune('c_a', ['main.price', 'main.new']), 2)
  assert.deepEqual(Object.keys(history.get('c_a')), ['main.price'])
  assert.equal(history.prune('c_a', ['main.price']), 0)
  assert.equal(history.prune('c_none', []), 0)
  assert.equal(history.prune('c_a', []), 1)
  assert.equal(history.stats().cards, 1, '序列清空后卡片条目一并移除')

  assert.equal(history.dropCard('c_b'), true)
  assert.equal(history.dropCard('c_b'), false)
  assert.deepEqual(history.stats(), { cards: 0, series: 0, points: 0, writes: 0, pending: true })
})

test('history：有改动才落盘，原子写不留临时文件，重新加载能读回', async () => {
  const { history, file, dir } = setup()
  assert.equal(await history.flush(), true)
  assert.equal(fs.existsSync(file), false, '没有改动不写文件')

  history.record('c_a', 'main.price', 12, { at: 1 })
  history.record('c_a', 'main.price', 13, { at: 2 })
  history.record('c_b', 'cpu.value', 0.5, { at: 3 })
  assert.equal(await history.flush(), true)
  assert.deepEqual(readDisk(file), { version: HISTORY_VERSION, cards: { c_a: { 'main.price': [[1, 12], [2, 13]] }, c_b: { 'cpu.value': [[3, 0.5]] } } })
  assert.deepEqual(fs.readdirSync(dir), ['history.json'])
  assert.deepEqual({ writes: history.stats().writes, pending: history.stats().pending }, { writes: 1, pending: false })

  await history.flush()
  assert.equal(history.stats().writes, 1, '没有新改动不重复写')

  // 并发调用排成串行，最后一次写的是最新内容
  history.record('c_a', 'main.price', 14, { at: 4 })
  const first = history.flush()
  history.record('c_a', 'main.price', 15, { at: 5 })
  await Promise.all([first, history.flush()])
  assert.deepEqual(readDisk(file).cards.c_a['main.price'].map(point => point[1]), [12, 13, 14, 15])

  const reopened = createHistory({ file })
  assert.deepEqual(reopened.load(), { series: 2, points: 5 })
  assert.deepEqual(reopened.get('c_a'), history.get('c_a'))
  assert.deepEqual(reopened.get('c_b'), { 'cpu.value': [[3, 0.5]] })
  assert.equal(reopened.stats().pending, false, '刚读回来的内容不算改动')
})

test('history：定时落盘只在有改动时写；dispose 停止定时并同步落盘', async () => {
  const { history, file } = setup()
  assert.equal(HISTORY_FLUSH_MS, 60000, '默认每 60 秒落盘一次')
  const stop = history.start(40)
  await delay(120)
  assert.equal(fs.existsSync(file), false)

  history.record('c_a', 'main.v', 1, { at: 1 })
  const deadline = Date.now() + 3000
  while (history.stats().writes === 0 && Date.now() < deadline) await delay(10)
  assert.deepEqual(readDisk(file).cards, { c_a: { 'main.v': [[1, 1]] } })
  const writes = history.stats().writes
  await delay(150)
  assert.equal(history.stats().writes, writes, '之后没有改动，不再写')

  // 卸载：最后的改动同步写完，函数返回时文件已是最新
  history.record('c_a', 'main.v', 2, { at: 2 })
  stop()
  assert.deepEqual(readDisk(file).cards.c_a['main.v'], [[1, 1], [2, 2]])
  history.record('c_a', 'main.v', 3, { at: 3 })
  await delay(150)
  assert.deepEqual(readDisk(file).cards.c_a['main.v'], [[1, 1], [2, 2]], '定时器已停')
  // 卸载之后就关闭了：热重载的新实例已经接手这个文件，旧实例再怎么调用都不再写
  history.dispose()
  assert.equal(history.flushSync(), true)
  assert.equal(await history.flush(), true)
  assert.deepEqual(readDisk(file).cards.c_a['main.v'], [[1, 1], [2, 2]], '关闭后的采样只留在内存里，文件内容不变')
  assert.equal(history.get('c_a')['main.v'].length, 3)
})

test('history：同步落盘与进行中的异步落盘不会互相覆盖', async () => {
  const { history, file, dir } = setup()
  history.record('c_a', 'main.v', 1, { at: 1 })
  const writing = history.flush()
  // 异步写入已经拿了旧快照，这时又来了新数据并触发同步落盘
  history.record('c_a', 'main.v', 2, { at: 2 })
  assert.equal(history.flushSync(), true)
  await writing
  await history.flush()
  assert.deepEqual(readDisk(file).cards.c_a['main.v'], [[1, 1], [2, 2]], '磁盘上是较新的那份')
  assert.deepEqual(fs.readdirSync(dir), ['history.json'], '被放弃的那次写入不留临时文件')
})

test('history：文件不存在、损坏或版本不对时从空开始，不抛错', () => {
  const missing = setup()
  assert.deepEqual(missing.history.load(), { series: 0, points: 0 })
  assert.equal(missing.events.length, 0, '文件不存在是正常情况，不记日志')

  for (const text of ['{broken', '[]', JSON.stringify({ version: 99, cards: {} }), JSON.stringify({ version: HISTORY_VERSION, cards: [] })]) {
    const { history, file, dir, events } = setup()
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file, text, 'utf8')
    assert.deepEqual(history.load(), { series: 0, points: 0 })
    assert.equal(events[0].event, 'history.load.failed')
    assert.deepEqual(history.get('c_a'), {})
  }

  // 结构对但夹着坏数据：只留合法的点
  const { history, file, dir } = setup()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    version: HISTORY_VERSION,
    cards: { c_a: { 'main.v': [[1, 10], 'x', [2], [3, null], [4, 40], null], 'main.bad': 'nope', 'main.empty': [] }, c_b: 'nope', c_c: {} }
  }), 'utf8')
  assert.deepEqual(history.load(), { series: 1, points: 2 })
  assert.deepEqual(history.get('c_a'), { 'main.v': [[1, 10], [4, 40]] })
  assert.equal(history.stats().cards, 1)
})

test('history：写入失败时保留改动并记日志，之后可以重试成功', async () => {
  const { history, dir, file, events } = setup()
  // 数据目录的位置被一个文件占着，目录建不出来
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  fs.writeFileSync(dir, 'i am a file')
  history.record('c_a', 'main.v', 1, { at: 1 })
  assert.equal(await history.flush(), false)
  assert.equal(history.flushSync(), false)
  assert.equal(history.stats().pending, true)
  assert.ok(events.filter(item => item.event === 'history.write.failed').length >= 2)

  fs.rmSync(dir)
  assert.equal(await history.flush(), true)
  assert.deepEqual(readDisk(file).cards, { c_a: { 'main.v': [[1, 1]] } })
  assert.throws(() => createHistory({}), /需要 file/)
})
