/*
 * @Description: 卡片业务层测试：增删改查、指定 id 重建、布局冲突、复制、运行时信息、导入导出往返
 * @Author: Yohann
 * @Date: 2026-12-24 15:45:00
 * @FilePath: /test/host-cards.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createCardService, ERR } from '../src/host/cards.js'
import { createCardStore } from '../src/host/store.js'
import { hasOverlap } from '../src/shared/layout.js'
import { CARD_SOFT_LIMIT, TITLE_MAX } from '../src/shared/limits.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-cards-'))
const stores = []
// 先把各用例的存储落盘（顺带取消还没到点的写入定时器，否则进程要等它），再删临时目录
after(async () => {
  await Promise.all(stores.map(store => store.flush()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

let seq = 0
/** 每个用例一套独立的存储与业务层；clock.t 可手动拨动 */
function setup () {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'cards.json')
  // 合并窗口拉长，避免用例结束后还有定时写入；需要落盘的用例自己 flush
  const store = createCardStore({ file, debounceMs: 60000 })
  store.load()
  stores.push(store)
  const clock = { t: Date.parse('2026-12-24T08:00:00.000Z') }
  const cards = createCardService({ store, now: () => clock.t })
  return { file, store, cards, clock }
}

/** 一张带 static 数据源的合法卡片 */
const sample = (over = {}) => ({
  title: '示例',
  sources: [{ id: 'main', type: 'static', config: { value: { price: 12, list: [1, 2] } } }],
  view: { type: 'stack', children: [{ type: 'metric', value: '{{main.price}}' }] },
  ...over
})

const layoutsOf = cards => cards.list().filter(item => !item.card.hidden).map(item => item.card.layout)
const codeIs = code => err => { assert.equal(err.code, code, err.message); return true }

test('cards：create 补全默认值并返回运行时信息', () => {
  const { cards } = setup()
  assert.equal(cards.softLimit, CARD_SOFT_LIMIT)
  const { card, runtime } = cards.create(sample())
  assert.match(card.id, /^c_[a-z0-9]{8}$/)
  assert.equal(card.version, 1)
  assert.equal(card.createdBy, 'user')
  assert.equal(card.createdAt, '2026-12-24T08:00:00.000Z')
  assert.equal(card.updatedAt, '2026-12-24T08:00:00.000Z')
  assert.deepEqual(card.layout, { x: 1, y: 1, w: 3, h: 2 })
  assert.deepEqual(runtime, {
    data: { main: { price: 12, list: [1, 2] } },
    status: { main: { ok: true, at: '2026-12-24T08:00:00.000Z' } },
    history: {},
    pendingAuth: [],
    authorized: [],
    secrets: {},
    rules: {}
  })
  assert.equal(cards.count(), 1)
  assert.deepEqual(cards.get(card.id).card, card)

  assert.equal(cards.create(sample(), { createdBy: 'ai' }).card.createdBy, 'ai')
  assert.equal(cards.create(sample({ createdBy: 'ai' })).card.createdBy, 'ai', '未指定选项时保留输入里的创建者（撤销删除用）')
  assert.equal(cards.create(sample({ createdBy: 'ai' }), { createdBy: 'user' }).card.createdBy, 'user', '选项优先')
  assert.equal(cards.create(sample({ createdBy: 'robot' })).card.createdBy, 'user')
})

test('cards：runtime 只填 static 数据源，敏感内容全部列为待授权', () => {
  const { cards } = setup()
  const { runtime } = cards.create(sample({
    sources: [
      { id: 'main', type: 'static', config: { value: 'hello' } },
      { id: 'empty', type: 'static', config: {} },
      { id: 'cmd', type: 'command', config: { command: 'git status', cwd: 'D:/repo' } },
      { id: 'log', type: 'file', config: { path: 'C:/logs/app.log' } }
    ],
    rules: [{ when: { changed: 'main' }, actions: [{ type: 'webhook', url: 'https://example.com/hook' }] }]
  }))
  assert.deepEqual(runtime.data, { main: 'hello', empty: null })
  assert.deepEqual(Object.keys(runtime.status), ['main', 'empty'])
  assert.deepEqual(runtime.pendingAuth.map(({ fingerprint, ...rest }) => rest), [
    { kind: 'command', where: 'sources.cmd', value: 'git status\nD:/repo' },
    { kind: 'file', where: 'sources.log', value: 'C:/logs/app.log' },
    { kind: 'webhook', where: 'rules.r1.actions.0', value: 'https://example.com/hook' }
  ])
  assert.ok(runtime.pendingAuth.every(item => /^[0-9a-f]{32}$/.test(item.fingerprint)), '每项待授权内容都带指纹')
  assert.deepEqual(runtime.authorized, [])
  assert.deepEqual(runtime.rules, { r1: { lastFiredAt: null, matched: false } }, '没接规则引擎时每条规则都是没触发过')
})

test('cards：create 未给位置或位置被占时自动找空位，空着的位置原样保留', () => {
  const { cards } = setup()
  const a = cards.create(sample()).card
  const b = cards.create(sample()).card
  assert.deepEqual(a.layout, { x: 1, y: 1, w: 3, h: 2 })
  assert.deepEqual(b.layout, { x: 4, y: 1, w: 3, h: 2 }, '没给布局：排到第一个空位')
  const c = cards.create(sample({ layout: { x: 2, y: 1, w: 4, h: 3 } })).card
  assert.deepEqual(c.layout, { x: 7, y: 1, w: 4, h: 3 }, '位置被占：保留尺寸另找空位')
  const d = cards.create(sample({ layout: { x: 5, y: 9, w: 2, h: 2 } })).card
  assert.deepEqual(d.layout, { x: 5, y: 9, w: 2, h: 2 }, '位置空着：原样保留')
  const e = cards.create(sample({ layout: { w: 6, h: 1 } })).card
  assert.deepEqual({ w: e.layout.w, h: e.layout.h }, { w: 6, h: 1 }, '只给尺寸：尺寸保留')
  assert.equal(hasOverlap(layoutsOf(cards)), false)
})

test('cards：校验失败抛 1001 并带 errors，不写入', () => {
  const { cards } = setup()
  assert.throws(() => cards.create(sample({ skin: 'neon', color: 'c9' })), err => {
    assert.equal(err.code, ERR.VALIDATION)
    assert.deepEqual(err.errors.map(item => item.path), ['skin', 'color'])
    assert.match(err.message, /卡片校验失败/)
    return true
  })
  assert.throws(() => cards.create(sample({ id: 'bad id!' })), codeIs(1001))
  assert.throws(() => cards.create('nope'), codeIs(1400))
  assert.throws(() => cards.create(null), codeIs(1400))
  assert.equal(cards.count(), 0)
})

test('cards：允许指定 id 重建（撤销删除），已存在报 1409', () => {
  const { cards, clock } = setup()
  const original = cards.create(sample({ title: '会被删掉', tags: ['监控'] }), { createdBy: 'ai' }).card
  assert.equal(original.createdBy, 'ai')
  assert.throws(() => cards.create(sample({ id: original.id })), codeIs(1409))

  assert.deepEqual(cards.remove(original.id), { id: original.id })
  assert.equal(cards.count(), 0)
  clock.t += 5000
  const restored = cards.create(original).card
  assert.equal(restored.id, original.id)
  assert.equal(restored.createdAt, original.createdAt, '创建时间保留')
  assert.equal(restored.updatedAt, '2026-12-24T08:00:05.000Z')
  assert.deepEqual({ ...restored, updatedAt: '' }, { ...original, updatedAt: '' }, '其余内容与删除前一致')

  assert.equal(cards.create(sample({ id: 'c_custom', createdAt: 'not a date' })).card.createdAt, '2026-12-24T08:00:05.000Z')
})

test('cards：update 浅合并顶层字段，id 与 createdAt 不可改，刷新 updatedAt', () => {
  const { cards, clock } = setup()
  const created = cards.create(sample({ tags: ['a', 'b'], params: { schema: [{ key: 'city', type: 'text' }], values: { city: '上海' } } })).card
  clock.t += 60000
  const { card, runtime } = cards.update(created.id, {
    id: 'c_hacked',
    createdAt: '2000-01-01T00:00:00.000Z',
    title: '  新标题  ',
    tags: ['c'],
    sources: [{ id: 'main', type: 'static', config: { value: 99 } }]
  })
  assert.equal(card.id, created.id)
  assert.equal(card.createdAt, created.createdAt)
  assert.equal(card.updatedAt, '2026-12-24T08:01:00.000Z')
  assert.equal(card.title, '新标题')
  assert.deepEqual(card.tags, ['c'], '顶层字段整体替换，不做深合并')
  assert.deepEqual(card.params, created.params, '没提到的字段保持不变')
  assert.deepEqual(runtime.data, { main: 99 })
  assert.deepEqual(cards.get(created.id).card, card)

  assert.throws(() => cards.update(created.id, { color: 'c9' }), err => {
    assert.equal(err.code, 1001)
    assert.equal(err.errors[0].path, 'color')
    return true
  })
  assert.equal(cards.get(created.id).card.color, 'c1', '校验失败不落库')
  assert.throws(() => cards.update('c_missing', { title: 'x' }), codeIs(1404))
  assert.throws(() => cards.update(created.id, ['x']), codeIs(1400))
})

test('cards：update 改布局撞到别的卡片报 1002；只给部分布局字段时其余保持原值', () => {
  const { cards } = setup()
  const a = cards.create(sample({ layout: { x: 1, y: 1, w: 3, h: 2 } })).card
  const b = cards.create(sample({ layout: { x: 4, y: 1, w: 3, h: 2 } })).card
  assert.throws(() => cards.update(b.id, { layout: { x: 2, y: 1, w: 3, h: 2 } }), codeIs(1002))
  assert.throws(() => cards.update(a.id, { layout: { w: 4 } }), codeIs(1002), '变宽后压到右边的卡片')
  assert.deepEqual(cards.get(b.id).card.layout, b.layout, '被拒绝后不改动')

  assert.deepEqual(cards.update(b.id, { layout: { y: 5 } }).card.layout, { x: 4, y: 5, w: 3, h: 2 })
  assert.deepEqual(cards.update(a.id, { layout: { w: 6, h: 3 } }).card.layout, { x: 1, y: 1, w: 6, h: 3 })
  assert.deepEqual(cards.update(a.id, { title: '只改标题' }).card.layout, { x: 1, y: 1, w: 6, h: 3 })
})

test('cards：隐藏的卡片不占位；取消隐藏时原位置被占则另找空位', () => {
  const { cards } = setup()
  const a = cards.create(sample({ layout: { x: 1, y: 1, w: 3, h: 2 } })).card
  assert.equal(cards.update(a.id, { hidden: true }).card.hidden, true)
  const b = cards.create(sample({ layout: { x: 1, y: 1, w: 3, h: 2 } })).card
  assert.deepEqual(b.layout, { x: 1, y: 1, w: 3, h: 2 }, '隐藏卡片让出的位置可以直接用')
  const shown = cards.update(a.id, { hidden: false }).card
  assert.deepEqual(shown.layout, { x: 4, y: 1, w: 3, h: 2 })
  assert.equal(hasOverlap(layoutsOf(cards)), false)
})

test('cards：remove 与 duplicate', () => {
  const { cards, clock } = setup()
  const source = cards.create(sample({ title: '原卡', pinned: true, tags: ['监控'], layout: { x: 1, y: 1, w: 12, h: 2 } }), { createdBy: 'ai' }).card
  clock.t += 1000
  const { card: copy, runtime } = cards.duplicate(source.id)
  assert.notEqual(copy.id, source.id)
  assert.equal(copy.title, '原卡 副本')
  assert.equal(copy.pinned, false)
  assert.deepEqual(copy.layout, { x: 1, y: 3, w: 12, h: 2 }, '尺寸不变，排到空位')
  assert.equal(copy.createdAt, '2026-12-24T08:00:01.000Z')
  assert.deepEqual(copy.tags, ['监控'])
  assert.deepEqual(copy.sources, source.sources)
  assert.deepEqual(runtime.data, { main: { price: 12, list: [1, 2] } })
  assert.equal(cards.get(source.id).card.pinned, true, '原卡不受影响')

  const long = cards.create(sample({ title: '长'.repeat(TITLE_MAX) })).card
  const longCopy = cards.duplicate(long.id).card
  assert.equal(longCopy.title.length, TITLE_MAX, '标题到上限时截短后再加后缀')
  assert.ok(longCopy.title.endsWith(' 副本'))

  assert.throws(() => cards.duplicate('c_missing'), codeIs(1404))
  assert.throws(() => cards.remove('c_missing'), codeIs(1404))
  assert.deepEqual(cards.remove(copy.id), { id: copy.id })
  assert.throws(() => cards.get(copy.id), codeIs(1404))
  assert.equal(hasOverlap(layoutsOf(cards)), false)
})

test('cards：updateLayouts 批量生效，忽略不存在的 id，有重叠则整体拒绝', () => {
  const { cards } = setup()
  const a = cards.create(sample({ layout: { x: 1, y: 1, w: 3, h: 2 } })).card
  const b = cards.create(sample({ layout: { x: 4, y: 1, w: 3, h: 2 } })).card
  const c = cards.create(sample({ layout: { x: 7, y: 1, w: 3, h: 2 } })).card
  const before = cards.get(a.id).card.updatedAt

  // 交换 a 与 b：单看任何一步都重叠，整批一起看不重叠
  const swapped = cards.updateLayouts([
    { id: a.id, x: 4, y: 1, w: 3, h: 2 },
    { id: b.id, x: 1, y: 1, w: 3, h: 2 },
    { id: 'c_missing', x: 1, y: 1, w: 1, h: 1 }
  ])
  assert.deepEqual(swapped, { updated: 2, ids: [a.id, b.id] })
  assert.deepEqual(cards.get(a.id).card.layout, { x: 4, y: 1, w: 3, h: 2 })
  assert.deepEqual(cards.get(b.id).card.layout, { x: 1, y: 1, w: 3, h: 2 })
  assert.equal(cards.get(a.id).card.updatedAt, before)

  assert.throws(() => cards.updateLayouts([
    { id: a.id, x: 10, y: 5, w: 3, h: 2 },
    { id: b.id, x: 6, y: 1, w: 3, h: 2 }
  ]), err => {
    assert.equal(err.code, ERR.LAYOUT_CONFLICT)
    assert.ok(err.message.includes(c.id))
    return true
  })
  assert.deepEqual(cards.get(a.id).card.layout, { x: 4, y: 1, w: 3, h: 2 }, '整体拒绝：不冲突的那张也不改')
  assert.deepEqual(cards.get(b.id).card.layout, { x: 1, y: 1, w: 3, h: 2 })

  assert.deepEqual(cards.updateLayouts([{ id: c.id, y: 4 }]), { updated: 1, ids: [c.id] })
  assert.deepEqual(cards.get(c.id).card.layout, { x: 7, y: 4, w: 3, h: 2 }, '只给部分字段时其余保持原值')
  assert.deepEqual(cards.updateLayouts([{ id: c.id, x: 99, y: 0, w: 2, h: 2 }]).ids, [c.id])
  assert.deepEqual(cards.get(c.id).card.layout, { x: 11, y: 1, w: 2, h: 2 }, '越界的值被钳制进网格')
  assert.deepEqual(cards.updateLayouts([]), { updated: 0, ids: [] })

  assert.throws(() => cards.updateLayouts({ id: a.id }), codeIs(1400))
  assert.throws(() => cards.updateLayouts([null]), codeIs(1400))
  assert.throws(() => cards.updateLayouts([{ x: 1 }]), codeIs(1400))
  assert.throws(() => cards.updateLayouts([{ id: a.id, x: '3' }]), codeIs(1400))

  // 隐藏的卡片不参与冲突判断
  cards.update(c.id, { hidden: true })
  assert.deepEqual(cards.updateLayouts([{ id: a.id, x: 11, y: 1, w: 2, h: 2 }]).ids, [a.id])
})

test('cards：导出后导入，换新 id、不重叠、创建者记为 user，内容一致', async () => {
  const { cards, store, file, clock } = setup()
  const a = cards.create(sample({ title: '甲', tags: ['x'], pinned: true }), { createdBy: 'ai' }).card
  const b = cards.create(sample({ title: '乙', skin: 'solid', color: 'c4' })).card
  const hidden = cards.create(sample({ title: '丙', hidden: true })).card

  const all = cards.exportCards()
  assert.equal(all.version, 1)
  assert.equal(all.exportedAt, '2026-12-24T08:00:00.000Z')
  assert.deepEqual(all.cards.map(card => card.id), [a.id, b.id, hidden.id])
  assert.deepEqual(cards.exportCards([b.id, 'c_missing']).cards.map(card => card.id), [b.id])
  assert.deepEqual(cards.exportCards([]).cards, [])
  assert.throws(() => cards.exportCards('c_a'), codeIs(1400))

  // 经过一次 JSON 往返，模拟写文件再读回
  clock.t += 3600000
  const result = cards.importCards(JSON.parse(JSON.stringify(all)))
  assert.equal(result.imported, 3)
  assert.deepEqual(result.skipped, [])
  assert.equal(cards.count(), 6)
  const ids = new Set(cards.list().map(item => item.card.id))
  assert.equal(ids.size, 6, '导入的卡片都换了新 id')
  result.cards.forEach(({ card, runtime }, index) => {
    const source = all.cards[index]
    assert.notEqual(card.id, source.id)
    assert.equal(card.createdBy, 'user')
    assert.equal(card.createdAt, '2026-12-24T09:00:00.000Z')
    const strip = item => ({ ...item, id: '', layout: null, createdAt: '', updatedAt: '', createdBy: '' })
    assert.deepEqual(strip(card), strip(source), '除 id、位置、时间、创建者外内容一致')
    assert.deepEqual({ w: card.layout.w, h: card.layout.h }, { w: source.layout.w, h: source.layout.h })
    assert.deepEqual(runtime.data, { main: { price: 12, list: [1, 2] } })
  })
  assert.equal(hasOverlap(layoutsOf(cards)), false)

  // 落盘后重新打开，内容还在
  assert.equal(await store.flush(), true)
  const reopened = createCardStore({ file })
  assert.equal(reopened.load().count, 6)
  assert.deepEqual(reopened.list(), store.list())
})

test('cards：导入时单张不合格只跳过这一张；内容不对报 1400', () => {
  const { cards } = setup()
  const result = cards.importCards([sample({ title: '好的' }), 'oops', sample({ skin: 'neon' }), sample({ title: '也是好的' })])
  assert.equal(result.imported, 2)
  assert.deepEqual(result.cards.map(item => item.card.title), ['好的', '也是好的'])
  assert.deepEqual(result.skipped.map(item => item.index), [1, 2])
  assert.equal(result.skipped[0].errors[0].message, '卡片必须是对象')
  assert.equal(result.skipped[1].errors[0].path, 'skin')
  assert.equal(cards.count(), 2)

  assert.deepEqual(cards.importCards({ cards: [] }), { imported: 0, cards: [], skipped: [] })
  assert.throws(() => cards.importCards({ list: [] }), codeIs(1400))
  assert.throws(() => cards.importCards(null), codeIs(1400))
  assert.throws(() => cards.importCards({ version: 2, cards: [sample()] }), codeIs(1400))
  assert.equal(cards.count(), 2)
})
