/*
 * @Description: 卡片存储测试：原子写、合并落盘、串行队列、损坏文件的保留与恢复、基本读写
 * @Author: Yohann
 * @Date: 2026-12-24 15:45:00
 * @FilePath: /test/host-store.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test } from 'node:test'
import { createCardStore, WRITE_DEBOUNCE_MS } from '../src/host/store.js'
import { normalizeCard } from '../src/shared/spec.js'

// 一律用系统临时目录，测完删除，不碰真实的 DSH 数据目录
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-store-'))
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

let seq = 0
const tmpFile = () => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, 'cards.json')
}

/** 记录事件的假 devlog */
function fakeLog () {
  const events = []
  return { events, write: (event, data) => { events.push({ event, data }); return true } }
}

const card = (id, over = {}) => normalizeCard({ id, title: `卡片 ${id}`, ...over })
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const siblings = file => fs.readdirSync(path.dirname(file)).sort()

test('store：flushSync 在返回前落盘，新实例立刻能读到（热加载场景）', () => {
  const file = tmpFile()
  const store = createCardStore({ file, devlog: fakeLog() })
  store.load()
  store.insert(card('c_a'))
  // 不等合并窗口，也不 await：卸载路径是同步的
  assert.equal(store.flushSync(), true)
  assert.deepEqual(readJson(file).cards.map(item => item.id), ['c_a'])
  assert.deepEqual(siblings(file), ['cards.json'])

  const next = createCardStore({ file, devlog: fakeLog() })
  assert.deepEqual(next.load(), { count: 1, corrupt: null })
  assert.equal(store.flushSync(), true, '没有改动时直接返回')
  assert.equal(store.stats().pending, false)
})

test('store：flushSync 之后，先前已开始的异步写入不会把较旧的快照盖回去', async () => {
  const file = tmpFile()
  const store = createCardStore({ file, devlog: fakeLog() })
  store.load()
  store.insert(card('c_a'))
  // 启动一次异步落盘（快照里只有 c_a），不等它完成
  const inFlight = store.flush()
  store.insert(card('c_b'))
  assert.equal(store.flushSync(), true)
  assert.deepEqual(readJson(file).cards.map(item => item.id), ['c_a', 'c_b'])
  await inFlight
  await store.flush()
  assert.deepEqual(readJson(file).cards.map(item => item.id), ['c_a', 'c_b'], '较旧的异步快照没有盖回去')
  assert.deepEqual(siblings(file), ['cards.json'], '被放弃的临时文件已清理')
})

test('store：文件不存在视为空，写入后落盘为 { version: 1, cards }，不留临时文件', async () => {
  const file = tmpFile()
  const store = createCardStore({ file, devlog: fakeLog() })
  assert.deepEqual(store.load(), { count: 0, corrupt: null })
  assert.deepEqual(store.list(), [])
  assert.equal(fs.existsSync(file), false, '只读不写时不应创建文件')

  store.insert(card('c_a'))
  store.insert(card('c_b'))
  assert.equal(await store.flush(), true)
  const json = readJson(file)
  assert.equal(json.version, 1)
  assert.deepEqual(json.cards.map(item => item.id), ['c_a', 'c_b'])
  assert.deepEqual(siblings(file), ['cards.json'])
})

test('store：父目录不存在时写入会自动创建', async () => {
  const file = path.join(path.dirname(tmpFile()), 'deep', 'er', 'cards.json')
  const store = createCardStore({ file })
  store.load()
  store.insert(card('c_a'))
  assert.equal(await store.flush(), true)
  assert.equal(readJson(file).cards.length, 1)
})

test('store：时间窗内的多次写合并成一次落盘，到点自动写入', async () => {
  assert.equal(WRITE_DEBOUNCE_MS, 150)
  const file = tmpFile()
  const store = createCardStore({ file, debounceMs: 40 })
  store.load()
  for (let i = 0; i < 20; i++) store.insert(card(`c_${i}`))
  store.replace('c_0', card('c_0', { title: '改过' }))
  store.remove('c_19')
  assert.equal(store.stats().writes, 0, '改动先进内存，不会同步写盘')
  assert.equal(fs.existsSync(file), false)
  assert.equal(store.list().length, 19, '读取立即看到最新内容')

  // 不调用 flush，等定时器自己触发
  const deadline = Date.now() + 3000
  while (store.stats().writes === 0 && Date.now() < deadline) await delay(20)
  assert.equal(store.stats().writes, 1, '22 次改动只落盘一次')
  assert.equal(store.stats().pending, false)
  const json = readJson(file)
  assert.equal(json.cards.length, 19)
  assert.equal(json.cards[0].title, '改过')
})

test('store：flush 立即落盘并等待完成；并发的 flush 与写入串行执行，磁盘最终与内存一致', async () => {
  const file = tmpFile()
  const store = createCardStore({ file, debounceMs: 10000 })
  store.load()
  store.insert(card('c_a'))
  const started = Date.now()
  assert.equal(await store.flush(), true)
  assert.ok(Date.now() - started < 5000, 'flush 不等合并窗口')
  assert.equal(store.stats().writes, 1)

  assert.equal(await store.flush(), true)
  assert.equal(store.stats().writes, 1, '没有改动时 flush 不重复写盘')

  // 一边写一边连续 flush：每次落盘都是完整文件，最后一次包含全部改动
  const pending = []
  for (let i = 0; i < 12; i++) {
    store.insert(card(`c_n${i}`))
    pending.push(store.flush())
  }
  assert.deepEqual(await Promise.all(pending), new Array(12).fill(true))
  assert.deepEqual(readJson(file).cards.map(item => item.id), store.list().map(item => item.id))
  assert.equal(readJson(file).cards.length, 13)
  assert.deepEqual(siblings(file), ['cards.json'])
})

test('store：落盘失败时保留旧文件、清理临时文件、记录日志，恢复后可重试', async () => {
  const file = tmpFile()
  const log = fakeLog()
  const store = createCardStore({ file, devlog: log, debounceMs: 10000 })
  store.load()
  store.insert(card('c_a'))
  assert.equal(await store.flush(), true)
  const before = fs.readFileSync(file, 'utf8')

  // 把目标换成同名的非空目录：临时文件能写出来，但 rename 必然失败
  const parked = `${file}.parked`
  fs.renameSync(file, parked)
  fs.mkdirSync(file)
  fs.writeFileSync(path.join(file, 'keep.txt'), 'x')
  store.insert(card('c_b'))
  assert.equal(await store.flush(), false)
  assert.equal(store.stats().pending, true, '失败后改动仍待落盘')
  assert.match(store.stats().lastError, /.+/)
  assert.ok(log.events.some(item => item.event === 'store.write.failed'))
  assert.deepEqual(siblings(file), ['cards.json', 'cards.json.parked'], '失败的临时文件已清理')
  assert.equal(fs.readFileSync(parked, 'utf8'), before, '旧内容原样保留')

  fs.rmSync(file, { recursive: true, force: true })
  assert.equal(await store.flush(), true)
  assert.deepEqual(readJson(file).cards.map(item => item.id), ['c_a', 'c_b'])
  assert.equal(store.stats().lastError, null)
})

test('store：损坏文件改名保留，从空开始，并写 devlog；之后可正常写入', async () => {
  const cases = [
    ['不是 JSON', '{"version":1,"cards":[{"id":'],
    ['结构不对', JSON.stringify({ version: 1, cards: { a: 1 } })],
    ['顶层是数组', JSON.stringify([{ id: 'c_a' }])],
    ['版本不认识', JSON.stringify({ version: 2, cards: [] })]
  ]
  for (const [label, text] of cases) {
    const file = tmpFile()
    fs.writeFileSync(file, text, 'utf8')
    const log = fakeLog()
    const store = createCardStore({ file, devlog: log })
    const result = store.load()
    assert.equal(result.count, 0, label)
    assert.match(path.basename(result.corrupt), /^cards\.json\.corrupt-\d{4}-\d{2}-\d{2}T[\d-]+Z(-\d+)?$/, label)
    assert.equal(fs.readFileSync(result.corrupt, 'utf8'), text, `${label}：原内容原样保留`)
    assert.equal(fs.existsSync(file), false, `${label}：原文件已挪走`)
    assert.deepEqual(store.list(), [], label)
    const entry = log.events.find(item => item.event === 'store.load.corrupt')
    assert.ok(entry, `${label}：应写 devlog`)
    assert.equal(entry.data.backup, result.corrupt)

    store.insert(card('c_new'))
    assert.equal(await store.flush(), true)
    assert.deepEqual(readJson(file).cards.map(item => item.id), ['c_new'])
    assert.equal(fs.readFileSync(result.corrupt, 'utf8'), text, `${label}：备份不受后续写入影响`)
  }
})

test('store：连续两次损坏各留一份备份，互不覆盖', () => {
  const file = tmpFile()
  const backups = []
  for (const text of ['bad-1', 'bad-2']) {
    fs.writeFileSync(file, text, 'utf8')
    backups.push(createCardStore({ file }).load().corrupt)
  }
  assert.notEqual(backups[0], backups[1])
  assert.equal(fs.readFileSync(backups[0], 'utf8'), 'bad-1')
  assert.equal(fs.readFileSync(backups[1], 'utf8'), 'bad-2')
})

test('store：读入时逐张归一化，丢弃非对象与重复 id，并清理遗留的临时文件', async () => {
  const file = tmpFile()
  fs.writeFileSync(file, JSON.stringify({
    version: 1,
    cards: [{ id: 'c_a', title: '  只有标题  ' }, 'oops', null, { id: 'c_a', title: '重复' }, { id: 'c_b', layout: { x: 99, y: -3, w: 40, h: 99 } }]
  }), 'utf8')
  const stale = `${file}.tmp-123-1`
  fs.writeFileSync(stale, 'half', 'utf8')
  const log = fakeLog()
  const store = createCardStore({ file, devlog: log })
  assert.deepEqual(store.load(), { count: 2, corrupt: null })
  assert.equal(fs.existsSync(stale), false, '上次崩溃遗留的临时文件应被清理')
  const [a, b] = store.list()
  assert.equal(a.title, '只有标题')
  assert.equal(a.skin, 'plain')
  assert.deepEqual(a.view, { type: 'stack', children: [] })
  assert.deepEqual(b.layout, { x: 1, y: 1, w: 12, h: 12 }, '越界布局被钳制进网格')
  assert.deepEqual(log.events.find(item => item.event === 'store.load.dropped')?.data.dropped, 3)

  // 重新打开能读回同样的内容
  store.insert(card('c_c'))
  await store.flush()
  const again = createCardStore({ file })
  assert.equal(again.load().count, 3)
  assert.deepEqual(again.list(), store.list())
})

test('store：增删改查与批量布局', async () => {
  const file = tmpFile()
  const store = createCardStore({ file, debounceMs: 10000 })
  store.load()
  const a = store.insert(card('c_a', { layout: { x: 1, y: 1, w: 3, h: 2 } }))
  store.insert(card('c_b', { layout: { x: 4, y: 1, w: 3, h: 2 } }))
  assert.equal(store.count(), 2)
  assert.equal(store.has('c_a'), true)
  assert.equal(store.has('c_x'), false)
  assert.equal(store.get('c_x'), null)

  // 返回的都是副本，改它不影响存储
  a.title = '外部改动'
  store.get('c_b').tags.push('x')
  store.list()[0].layout.x = 9
  assert.equal(store.get('c_a').title, '卡片 c_a')
  assert.deepEqual(store.get('c_b').tags, [])
  assert.equal(store.get('c_a').layout.x, 1)

  assert.throws(() => store.insert(card('c_a')), err => err.code === 1409)
  assert.throws(() => store.replace('c_x', card('c_x')), err => err.code === 1404)

  const replaced = store.replace('c_a', card('c_other', { title: '新标题' }))
  assert.equal(replaced.id, 'c_a', '替换时 id 以参数为准')
  assert.deepEqual(store.list().map(item => item.id), ['c_a', 'c_b'], '替换不改变顺序')

  const stamp = store.get('c_b').updatedAt
  const updated = store.updateLayouts([{ id: 'c_b', x: 7, y: 3, w: 2, h: 4 }, { id: 'c_missing', x: 1, y: 1, w: 1, h: 1 }, { id: 'c_a', h: 5 }])
  assert.deepEqual(updated, ['c_b', 'c_a'])
  assert.deepEqual(store.get('c_b').layout, { x: 7, y: 3, w: 2, h: 4 })
  assert.deepEqual(store.get('c_a').layout, { x: 1, y: 1, w: 3, h: 5 }, '没给的字段保持原值')
  assert.equal(store.get('c_b').updatedAt, stamp, '只改布局不刷新 updatedAt')
  assert.deepEqual(store.updateLayouts([{ id: 'c_missing', x: 1 }]), [])

  assert.equal(store.remove('c_a'), true)
  assert.equal(store.remove('c_a'), false)
  assert.equal(await store.flush(), true)
  assert.deepEqual(readJson(file).cards.map(item => item.id), ['c_b'])
  assert.equal(store.stats().writes, 1)
})
