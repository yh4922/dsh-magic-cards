/*
 * @Description: 看板拖拽的纯逻辑测试：网格与像素的换算、拖拽 / 缩放状态机、视口跟踪
 * @Author: Yohann
 * @Date: 2026-12-24 17:20:00
 * @FilePath: /test/client-drag.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { diffLayouts, dragCancel, dragEnd, dragMove, dragPreview, startDrag } from '../src/client/board/drag.js'
import { cellRect, DRAG_THRESHOLD, GRID_GAP, GRID_ROW_HEIGHT, GRID_STYLE, gridMetrics, moveTarget, pointToCell, resizeTarget } from '../src/client/board/geometry.js'
import { createViewTracker } from '../src/client/board/viewport.js'
import { hasOverlap } from '../src/shared/layout.js'
import { GRID_COLS } from '../src/shared/limits.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 网格宽 1188：每格 (1188 − 11×12) / 12 = 88，相邻两格起点相距 100，换算结果都是整数
const WIDTH = 1188
const metrics = gridMetrics(WIDTH)

/** 三张并排的卡片，下面还有一张通栏的 */
const board = () => [
  { id: 'a', x: 1, y: 1, w: 3, h: 2 },
  { id: 'b', x: 4, y: 1, w: 3, h: 2 },
  { id: 'c', x: 7, y: 1, w: 3, h: 2 },
  { id: 'd', x: 1, y: 3, w: 12, h: 1 }
]

const begin = (overrides = {}) => startDrag({ kind: 'move', id: 'a', items: board(), metrics, point: { x: 500, y: 400 }, ...overrides })
const layoutOf = (session, id) => session.items.find(item => item.id === id)

test('网格常量：与样式表读的是同一份数字', () => {
  assert.equal(GRID_ROW_HEIGHT, 78)
  assert.equal(GRID_GAP, 12)
  assert.deepEqual({ ...GRID_STYLE }, { '--mc-cols': GRID_COLS, '--mc-row': '78px', '--mc-gap': '12px' })
  const css = fs.readFileSync(path.join(root, 'src', 'client', 'styles.css'), 'utf8')
  const rule = css.split('\n').find(line => line.startsWith('.mcx .mc-grid {'))
  assert.ok(rule.includes('repeat(var(--mc-cols, 12), minmax(0, 1fr))'), '列数取内联变量')
  assert.ok(rule.includes(`grid-auto-rows: var(--mc-row, ${GRID_ROW_HEIGHT}px)`), '行高取内联变量，回退值与常量一致')
  assert.ok(rule.includes(`gap: var(--mc-gap, ${GRID_GAP}px)`), '间距取内联变量，回退值与常量一致')
})

test('gridMetrics：由网格宽度算出格宽与步长；量不到宽度时不出 NaN', () => {
  assert.deepEqual(metrics, { cols: 12, gap: 12, rowHeight: 78, colWidth: 88, stepX: 100, stepY: 90 })
  assert.equal(gridMetrics(600, 6).colWidth, 90)
  for (const bad of [0, -5, NaN, undefined, null, '1188']) {
    const m = gridMetrics(bad)
    assert.equal(m.colWidth, 0)
    assert.deepEqual(pointToCell(300, 200, m), { x: 1, y: 3 }, '横向落到第 1 列，纵向照常')
    assert.deepEqual(moveTarget({ x: 4, y: 2, w: 3, h: 2 }, 500, 0, m), { x: 4, y: 2 })
  }
  assert.equal(gridMetrics(WIDTH, 0).cols, 12, '非法列数回到默认')
})

test('cellRect：格 → 像素矩形', () => {
  assert.deepEqual(cellRect({ x: 1, y: 1, w: 1, h: 1 }, metrics), { left: 0, top: 0, width: 88, height: 78 })
  assert.deepEqual(cellRect({ x: 4, y: 3, w: 3, h: 2 }, metrics), { left: 300, top: 180, width: 288, height: 168 })
  const full = cellRect({ x: 1, y: 1, w: 12, h: 1 }, metrics)
  assert.equal(full.width, WIDTH, '通栏卡片正好占满网格宽度')
})

test('pointToCell：指针位置 → 所在的格，间距归给更近的一格，横向钳制', () => {
  assert.deepEqual(pointToCell(0, 0, metrics), { x: 1, y: 1 })
  assert.deepEqual(pointToCell(87, 77, metrics), { x: 1, y: 1 })
  assert.deepEqual(pointToCell(93, 0, metrics), { x: 1, y: 1 }, '间距的前半归左边的格')
  assert.deepEqual(pointToCell(94, 0, metrics), { x: 2, y: 1 }, '间距的后半归右边的格')
  assert.deepEqual(pointToCell(0, 84, metrics), { x: 1, y: 2 })
  assert.deepEqual(pointToCell(1187, 0, metrics), { x: 12, y: 1 })
  assert.deepEqual(pointToCell(5000, 0, metrics), { x: 12, y: 1 })
  assert.deepEqual(pointToCell(-300, -300, metrics), { x: 1, y: 1 })
  assert.deepEqual(pointToCell(0, 9000, metrics), { x: 1, y: 101 }, '纵向不设上限')
  // 每个格的左上角换算回去就是它自己
  for (const cell of [{ x: 1, y: 1 }, { x: 7, y: 4 }, { x: 12, y: 30 }]) {
    const rect = cellRect({ ...cell, w: 1, h: 1 }, metrics)
    assert.deepEqual(pointToCell(rect.left, rect.top, metrics), cell)
    assert.deepEqual(pointToCell(rect.left + rect.width / 2, rect.top + rect.height / 2, metrics), cell)
  }
})

test('moveTarget / resizeTarget：位移就近吸附到整格，并钳制在网格内', () => {
  const card = { x: 4, y: 2, w: 3, h: 2 }
  assert.deepEqual(moveTarget(card, 0, 0, metrics), { x: 4, y: 2 })
  assert.deepEqual(moveTarget(card, 49, 44, metrics), { x: 4, y: 2 }, '不到半格不动')
  assert.deepEqual(moveTarget(card, 51, 46, metrics), { x: 5, y: 3 }, '过半格进一格')
  assert.deepEqual(moveTarget(card, -260, -500, metrics), { x: 1, y: 1 })
  assert.deepEqual(moveTarget(card, 5000, 0, metrics), { x: 10, y: 2 }, '右边界：x + w − 1 不超过 12')
  assert.deepEqual(moveTarget({ x: 1, y: 1, w: 12, h: 1 }, 400, 180, metrics), { x: 1, y: 3 }, '通栏卡片只能上下移')

  assert.deepEqual(resizeTarget(card, 0, 0, metrics), { w: 3, h: 2 })
  assert.deepEqual(resizeTarget(card, 100, 90, metrics), { w: 4, h: 3 })
  assert.deepEqual(resizeTarget(card, -5000, -5000, metrics), { w: 1, h: 1 }, '最小 1×1')
  assert.deepEqual(resizeTarget(card, 5000, 0, metrics), { w: 9, h: 2 }, '左上角不动，最宽到网格右边界')
  assert.deepEqual(resizeTarget({ x: 1, y: 1, w: 3, h: 2 }, 5000, 5000, metrics), { w: 12, h: 12 }, '最大宽 12、高 12')
})

test('拖拽状态机：没超过阈值算点击', () => {
  const session = begin()
  assert.equal(session.phase, 'pending')
  const nudged = dragMove(session, { x: 500 + DRAG_THRESHOLD, y: 400 })
  assert.equal(nudged, session, '刚好 5 像素还不算拖拽，状态原样返回')
  assert.equal(dragMove(session, { x: 503, y: 404 }).phase, 'pending', '斜向位移按直线距离算')
  const { session: ended, outcome } = dragEnd(nudged)
  assert.deepEqual(outcome, { type: 'click' })
  assert.equal(ended.phase, 'click')
  assert.equal(dragPreview(session), null)
  assert.equal(startDrag({ kind: 'move', id: '不存在', items: board(), metrics, point: { x: 0, y: 0 } }), null)
})

test('拖拽状态机：超过阈值进入拖拽，目标格变化时才重算让位', () => {
  let session = dragMove(begin(), { x: 520, y: 400 })
  assert.equal(session.phase, 'active')
  assert.equal(session.dx, 20)
  assert.equal(session.revision, 0, '还在原来的格里')
  assert.deepEqual(session.target, { x: 1, y: 1, w: 3, h: 2 })

  const before = session
  session = dragMove(session, { x: 530, y: 410 })
  assert.equal(session.revision, 0)
  assert.equal(session.items, before.items, '目标格没变时让位结果沿用同一个数组')
  assert.equal(session.dx, 30)

  // 右移 3 格：占掉 b 的位置，b 被推到下面，并把通栏的 d 继续往下推
  session = dragMove(session, { x: 800, y: 400 })
  assert.equal(session.revision, 1)
  assert.deepEqual(session.target, { x: 4, y: 1, w: 3, h: 2 })
  assert.deepEqual(layoutOf(session, 'a'), { id: 'a', x: 4, y: 1, w: 3, h: 2 })
  assert.deepEqual(layoutOf(session, 'b'), { id: 'b', x: 4, y: 3, w: 3, h: 2 })
  assert.deepEqual(layoutOf(session, 'c'), { id: 'c', x: 7, y: 1, w: 3, h: 2 })
  assert.deepEqual(layoutOf(session, 'd'), { id: 'd', x: 1, y: 5, w: 12, h: 1 })
  assert.equal(hasOverlap(session.items), false)
  assert.deepEqual(dragPreview(session), {
    id: 'a',
    kind: 'move',
    items: { a: { x: 4, y: 1, w: 3, h: 2 }, b: { x: 4, y: 3, w: 3, h: 2 }, c: { x: 7, y: 1, w: 3, h: 2 }, d: { x: 1, y: 5, w: 12, h: 1 } }
  })

  const { session: ended, outcome } = dragEnd(session)
  assert.equal(ended.phase, 'done')
  assert.equal(outcome.type, 'commit')
  assert.deepEqual(outcome.changes, [
    { id: 'a', x: 4, y: 1, w: 3, h: 2 },
    { id: 'b', x: 4, y: 3, w: 3, h: 2 },
    { id: 'd', x: 1, y: 5, w: 12, h: 1 }
  ], '只提交位置变了的卡片')
  assert.equal(dragMove(ended, { x: 0, y: 0 }), ended, '结束后的会话不再响应移动')
})

test('拖拽状态机：每次都从按下时的布局重算，拖回原处等于没动', () => {
  let session = dragMove(begin(), { x: 800, y: 400 })
  assert.equal(layoutOf(session, 'b').y, 3)
  session = dragMove(session, { x: 505, y: 402 })
  assert.equal(session.revision, 2)
  assert.deepEqual(session.items, session.base, '被推开的卡片回到原位，而不是在上一次的结果上继续推')
  assert.deepEqual(dragEnd(session).outcome, { type: 'none' })
})

test('拖拽状态机：滚动量计入位移，但不算作「指针移动了」', () => {
  const start = begin({ point: { x: 500, y: 400, scrollX: 0, scrollY: 100 } })
  const scrolledOnly = dragMove(start, { x: 500, y: 400, scrollX: 0, scrollY: 400 })
  assert.equal(scrolledOnly.phase, 'pending', '按住不动时页面滚动不触发拖拽')
  const active = dragMove(start, { x: 500, y: 410, scrollX: 0, scrollY: 280 })
  assert.equal(active.phase, 'active')
  assert.equal(active.dy, 190, '指针移了 10，内容滚了 180')
  assert.equal(active.target.y, 3)
})

test('拖拽状态机：不允许拖动时只区分点击与移动', () => {
  const locked = begin({ enabled: false })
  assert.deepEqual(dragEnd(locked).outcome, { type: 'click' }, '锁定布局后卡片仍然可以点')
  const moved = dragMove(locked, { x: 900, y: 700 })
  assert.equal(moved.phase, 'moved')
  assert.equal(dragPreview(moved), null, '不出让位预览')
  assert.deepEqual(moved.items, moved.base)
  assert.deepEqual(dragEnd(moved).outcome, { type: 'none' }, '拖了但没有任何改动，也不算点击')
  assert.equal(dragMove(moved, { x: 0, y: 0 }), moved)
})

test('拖拽状态机：取消后回到按下之前', () => {
  const session = dragMove(begin(), { x: 800, y: 580 })
  assert.notDeepEqual(session.items, session.base)
  const cancelled = dragCancel(session)
  assert.equal(cancelled.phase, 'cancelled')
  assert.deepEqual(cancelled.items, cancelled.base)
  assert.deepEqual(cancelled.target, { id: 'a', x: 1, y: 1, w: 3, h: 2 })
  assert.equal(dragPreview(cancelled), null)
  assert.deepEqual(dragEnd(cancelled).outcome, { type: 'none' })
})

test('缩放状态机：按格缩放，挤开右边和下面的卡片，最小 1×1、最宽到右边界', () => {
  const start = begin({ kind: 'resize' })
  assert.equal(start.kind, 'resize')
  let session = dragMove(start, { x: 600, y: 490 })
  assert.deepEqual(session.target, { x: 1, y: 1, w: 4, h: 3 })
  assert.deepEqual(layoutOf(session, 'a'), { id: 'a', x: 1, y: 1, w: 4, h: 3 })
  assert.deepEqual(layoutOf(session, 'b'), { id: 'b', x: 4, y: 4, w: 3, h: 2 }, '被变宽的卡片盖住的往下让')
  assert.deepEqual(layoutOf(session, 'd'), { id: 'd', x: 1, y: 6, w: 12, h: 1 })
  assert.equal(hasOverlap(session.items), false)
  assert.equal(dragPreview(session).kind, 'resize')
  assert.deepEqual(dragEnd(session).outcome.changes.map(item => item.id), ['a', 'b', 'd'])

  session = dragMove(start, { x: -4000, y: -4000 })
  assert.deepEqual(session.target, { x: 1, y: 1, w: 1, h: 1 })
  assert.deepEqual(dragEnd(session).outcome, { type: 'commit', changes: [{ id: 'a', x: 1, y: 1, w: 1, h: 1 }] }, '缩小不影响别的卡片')

  session = dragMove(start, { x: 9000, y: 400 })
  assert.equal(session.target.w, 12, '位于第 1 列的卡片最宽 12 格')
  const fromMiddle = dragMove(begin({ kind: 'resize', id: 'c' }), { x: 9000, y: 400 })
  assert.deepEqual(fromMiddle.target, { x: 7, y: 1, w: 6, h: 2 }, '左上角不动，不会越过右边界')
})

test('startDrag：入参里多余的字段与越界的布局都被整理掉', () => {
  const session = startDrag({
    kind: 'move',
    id: 'a',
    items: [{ id: 'a', x: 11, y: 0, w: 5, h: 2, pinned: true, extra: 1 }, { id: 'b', x: 1, y: 1, w: 3, h: 2 }],
    metrics,
    point: { x: 0, y: 0 }
  })
  assert.deepEqual(session.base[0], { id: 'a', x: 8, y: 1, w: 5, h: 2 })
  assert.deepEqual(session.origin, session.base[0])
})

test('diffLayouts：只列出位置或尺寸变了的卡片', () => {
  const base = board()
  const next = base.map(item => (item.id === 'c' ? { ...item, h: 3, pinned: true } : { ...item }))
  assert.deepEqual(diffLayouts(base, next), [{ id: 'c', x: 7, y: 1, w: 3, h: 3 }])
  assert.deepEqual(diffLayouts(base, base), [])
  assert.deepEqual(diffLayouts(base, [...base, { id: 'new', x: 1, y: 9, w: 1, h: 1 }]), [], '原来没有的卡片不算')
})

test('视口跟踪：共用一个观察器，按卡片通知可见性变化，并汇报视口内的卡片', () => {
  const instances = []
  class FakeObserver {
    constructor (callback, options) {
      this.callback = callback
      this.options = options
      this.targets = new Set()
      this.disconnected = false
      instances.push(this)
    }

    observe (el) { this.targets.add(el) }
    unobserve (el) { this.targets.delete(el) }
    disconnect () { this.disconnected = true }
    fire (changes) { this.callback(changes.map(([target, isIntersecting]) => ({ target, isIntersecting }))) }
  }
  const tracker = createViewTracker({ Observer: FakeObserver })
  assert.equal(tracker.supported, true)
  const reports = []
  tracker.setOnChange(ids => reports.push([...ids].sort()))
  const elA = { name: 'a' }
  const elB = { name: 'b' }
  const offA = tracker.observe('a', elA)
  tracker.observe('b', elB)
  assert.equal(instances.length, 1, '卡片共用同一个观察器')
  assert.equal(tracker.isVisible('a'), false, '观察器还没回报时按不可见处理：首屏不会把所有卡片都渲染一遍')

  const root = { name: 'scroll' }
  tracker.setRoot(root)
  assert.equal(instances.length, 2, '滚动容器确定后重建观察器')
  assert.equal(instances[0].disconnected, true)
  const observer = instances[1]
  assert.equal(observer.options.root, root)
  assert.equal(observer.options.rootMargin, '90px 0px', '上下各多算一行，提前渲染快要滚进来的卡片')
  assert.deepEqual([...observer.targets], [elA, elB], '先登记的卡片被补进新的观察器')

  let notified = 0
  const off = tracker.subscribe('a', () => { notified++ })
  observer.fire([[elA, true], [elB, false]])
  assert.equal(tracker.isVisible('a'), true)
  assert.equal(tracker.isVisible('b'), false)
  assert.equal(notified, 1)
  assert.deepEqual(reports, [['a']])

  observer.fire([[elA, true]])
  assert.equal(notified, 1, '状态没变不重复通知')
  assert.equal(reports.length, 1)

  observer.fire([[elB, true], [{ name: '没登记的节点' }, true]])
  assert.deepEqual(tracker.ids().sort(), ['a', 'b'])
  assert.deepEqual(reports[1], ['a', 'b'])
  assert.equal(notified, 1, '只通知发生变化的那张卡片')

  offA()
  assert.equal(tracker.isVisible('a'), false, '卡片卸载后不再算在视口内')
  assert.equal(notified, 2)
  assert.deepEqual(reports[2], ['b'])
  assert.equal(observer.targets.has(elA), false)
  off()

  tracker.disconnect()
  assert.equal(observer.disconnected, true)

  const fallback = createViewTracker({ Observer: null })
  assert.equal(fallback.supported, typeof IntersectionObserver !== 'undefined')
  if (!fallback.supported) {
    assert.equal(fallback.isVisible('任何卡片'), true, '没有 IntersectionObserver 时全部按可见处理')
    assert.doesNotThrow(() => { fallback.setRoot({}); fallback.observe('x', {})(); fallback.disconnect() })
  }
})
