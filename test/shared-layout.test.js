/*
 * @Description: shared/layout 的单元测试：碰撞、钳制、级联下推、新卡片落位、一键排版与窄栏排布
 * @Author: Yohann
 * @Date: 2026-12-24 15:40:00
 * @FilePath: /test/shared-layout.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  autoArrange,
  boardHeight,
  clampItem,
  collides,
  flowLayout,
  hasOverlap,
  moveItem,
  placeNew,
  resizeItem
} from '../src/shared/layout.js'

const item = (id, x, y, w, h, pinned = false) => ({ id, x, y, w, h, pinned })
const byId = (items, id) => items.find(entry => entry.id === id)
const pos = (items, id) => {
  const { x, y, w, h } = byId(items, id)
  return [x, y, w, h]
}

/** 固定种子的伪随机数，保证随机用例可复现 */
function seeded (seed) {
  let state = seed
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296
    return state / 4294967296
  }
}

/** 生成一个不重叠的随机看板 */
function randomBoard (rand, count) {
  let items = []
  for (let i = 0; i < count; i++) {
    const w = 1 + Math.floor(rand() * 6)
    const h = 1 + Math.floor(rand() * 4)
    // 故意留空：有一定概率不放在第一个空位，而是放到更靠下的地方
    const spot = placeNew(items, { w, h })
    const y = rand() < 0.3 ? boardHeight(items) + 1 + Math.floor(rand() * 3) : spot.y
    const x = rand() < 0.3 ? 1 + Math.floor(rand() * (13 - w)) : spot.x
    const candidate = item(`i${i}`, x, y, w, h, rand() < 0.2)
    items = [...items, items.some(other => collides(other, candidate)) ? { ...candidate, ...spot } : candidate]
  }
  return items
}

test('collides / hasOverlap：共边不算重叠', () => {
  const a = item('a', 1, 1, 3, 2)
  assert.equal(collides(a, item('b', 4, 1, 3, 2)), false, '左右相邻')
  assert.equal(collides(a, item('b', 1, 3, 3, 2)), false, '上下相邻')
  assert.equal(collides(a, item('b', 3, 2, 3, 2)), true)
  assert.equal(collides(a, item('b', 2, 1, 1, 1)), true, '包含')
  assert.equal(collides(item('b', 3, 2, 3, 2), a), true, '对称')
  assert.equal(hasOverlap([]), false)
  assert.equal(hasOverlap([a, item('b', 4, 1, 3, 2), item('c', 1, 3, 12, 1)]), false)
  assert.equal(hasOverlap([a, item('b', 4, 1, 3, 2), item('c', 6, 2, 2, 2)]), true)
})

test('clampItem：取整并钳制进网格，保留其余字段', () => {
  assert.deepEqual(clampItem(item('a', 0, 0, 0, 0)), item('a', 1, 1, 1, 1))
  assert.deepEqual(clampItem(item('a', 11, 3, 4, 2)), item('a', 9, 3, 4, 2), '超出右边界时左移')
  assert.deepEqual(clampItem(item('a', 5, 2, 20, 30)), item('a', 1, 2, 12, 12))
  assert.deepEqual(clampItem(item('a', 2.6, 1.4, 3.5, 2.2)), item('a', 3, 1, 4, 2))
  assert.deepEqual(clampItem({ id: 'a', x: 'x', y: null }), { id: 'a', x: 1, y: 1, w: 3, h: 2 }, '非法值用缺省布局')
  assert.deepEqual(clampItem(item('a', 5, 1, 4, 2), 6), item('a', 3, 1, 4, 2), '窄栏列数')
  const source = item('a', 20, 1, 3, 2, true)
  const out = clampItem(source)
  assert.equal(out.pinned, true)
  assert.equal(source.x, 20, '不修改入参')
})

test('moveItem：移到空位不影响其他卡片，也不向上收紧', () => {
  const items = [item('a', 1, 1, 3, 2), item('b', 4, 1, 3, 2), item('c', 1, 5, 3, 2)]
  const moved = moveItem(items, 'a', { x: 7, y: 9 })
  assert.deepEqual(pos(moved, 'a'), [7, 9, 3, 2])
  assert.deepEqual(pos(moved, 'b'), [4, 1, 3, 2])
  assert.deepEqual(pos(moved, 'c'), [1, 5, 3, 2], '上方空出来也不上移')
  assert.deepEqual(moved.map(entry => entry.id), ['a', 'b', 'c'], '顺序不变')
  assert.deepEqual(pos(items, 'a'), [1, 1, 3, 2], '不修改入参')
  assert.notEqual(moved[1], items[1], '返回的是新对象')
})

test('moveItem：重叠的卡片被推到刚好不重叠，并级联下推', () => {
  // a 移到 b 的位置；b 被推到 a 下方后撞上 c，c 再被推并撞上 d
  const items = [
    item('a', 1, 1, 3, 2),
    item('b', 5, 1, 3, 2),
    item('c', 5, 3, 3, 3),
    item('d', 6, 6, 4, 1),
    item('e', 10, 1, 3, 2)
  ]
  const moved = moveItem(items, 'a', { x: 5, y: 1 })
  assert.deepEqual(pos(moved, 'a'), [5, 1, 3, 2], '被移动的卡片停在目标格')
  assert.deepEqual(pos(moved, 'b'), [5, 3, 3, 2])
  assert.deepEqual(pos(moved, 'c'), [5, 5, 3, 3])
  assert.deepEqual(pos(moved, 'd'), [6, 8, 4, 1])
  assert.deepEqual(pos(moved, 'e'), [10, 1, 3, 2], '无关的卡片不动')
  assert.equal(hasOverlap(moved), false)
})

test('moveItem：一次撞到多张卡片，以及目标位置被钳制', () => {
  const items = [item('a', 1, 5, 12, 1), item('b', 1, 1, 4, 2), item('c', 5, 1, 4, 3), item('d', 9, 2, 4, 2)]
  const moved = moveItem(items, 'a', { x: 1, y: 2 })
  assert.deepEqual(pos(moved, 'a'), [1, 2, 12, 1])
  assert.deepEqual(pos(moved, 'b'), [1, 3, 4, 2])
  assert.deepEqual(pos(moved, 'c'), [5, 3, 4, 3])
  assert.deepEqual(pos(moved, 'd'), [9, 3, 4, 2])
  assert.equal(hasOverlap(moved), false)

  const clamped = moveItem([item('a', 1, 1, 4, 2)], 'a', { x: 99, y: -3 })
  assert.deepEqual(pos(clamped, 'a'), [9, 1, 4, 2])
  const onlyX = moveItem([item('a', 1, 4, 4, 2)], 'a', { x: 3 })
  assert.deepEqual(pos(onlyX, 'a'), [3, 4, 4, 2], '只给 x 时 y 不变')
  assert.deepEqual(moveItem(items, 'nope', { x: 1, y: 1 }), items, 'id 不存在时原样返回')
})

test('resizeItem：变大后下推，超出右边界时左移', () => {
  const items = [item('a', 1, 1, 3, 2), item('b', 4, 1, 3, 2), item('c', 1, 3, 3, 2), item('d', 4, 3, 3, 1)]
  const wider = resizeItem(items, 'a', { w: 5, h: 3 })
  assert.deepEqual(pos(wider, 'a'), [1, 1, 5, 3])
  assert.deepEqual(pos(wider, 'b'), [4, 4, 3, 2])
  assert.deepEqual(pos(wider, 'c'), [1, 4, 3, 2])
  assert.deepEqual(pos(wider, 'd'), [4, 6, 3, 1], 'd 先被 a 推到第 4 行，再被 b 推到第 6 行')
  assert.equal(hasOverlap(wider), false)

  const smaller = resizeItem(items, 'a', { w: 1, h: 1 })
  assert.deepEqual(pos(smaller, 'a'), [1, 1, 1, 1])
  assert.deepEqual(pos(smaller, 'c'), [1, 3, 3, 2], '缩小不触发任何移动')

  const edge = resizeItem([item('a', 10, 1, 3, 2), item('b', 6, 1, 3, 2)], 'a', { w: 6 })
  assert.deepEqual(pos(edge, 'a'), [7, 1, 6, 2])
  assert.deepEqual(pos(edge, 'b'), [6, 3, 3, 2])
  const onlyH = resizeItem([item('a', 2, 2, 3, 2)], 'a', { h: 40 })
  assert.deepEqual(pos(onlyH, 'a'), [2, 2, 3, 12], '高度上限 12')
})

test('moveItem / resizeItem：随机看板上操作后始终无重叠，且未被波及的卡片不动', () => {
  const rand = seeded(20261224)
  for (let round = 0; round < 60; round++) {
    const items = randomBoard(rand, 14)
    assert.equal(hasOverlap(items), false, '前提：初始看板无重叠')
    const target = items[Math.floor(rand() * items.length)]
    const moved = rand() < 0.5
      ? moveItem(items, target.id, { x: 1 + Math.floor(rand() * 12), y: 1 + Math.floor(rand() * 10) })
      : resizeItem(items, target.id, { w: 1 + Math.floor(rand() * 12), h: 1 + Math.floor(rand() * 8) })
    assert.equal(hasOverlap(moved), false, `第 ${round} 轮出现重叠`)
    assert.deepEqual(moved.map(entry => entry.id), items.map(entry => entry.id))
    moved.forEach((entry, index) => {
      if (entry.id === target.id) return
      assert.equal(entry.x, items[index].x, '被推的卡片只改变 y')
      assert.ok(entry.y >= items[index].y, '只会向下推')
      assert.equal(entry.w, items[index].w)
      assert.equal(entry.h, items[index].h)
    })
  }
})

test('placeNew：从上到下、从左到右找第一个放得下的位置', () => {
  assert.deepEqual(placeNew([], { w: 3, h: 2 }), { x: 1, y: 1 })
  const items = [item('a', 1, 1, 3, 2), item('b', 4, 1, 3, 2), item('c', 10, 1, 3, 4)]
  assert.deepEqual(placeNew(items, { w: 3, h: 2 }), { x: 7, y: 1 }, '第一行的空隙')
  assert.deepEqual(placeNew(items, { w: 4, h: 2 }), { x: 1, y: 3 }, '空隙不够宽，换到下一行')
  assert.deepEqual(placeNew(items, { w: 12, h: 1 }), { x: 1, y: 5 }, '整行宽要到所有卡片下方')
  assert.deepEqual(placeNew(items, { w: 99, h: 1 }), { x: 1, y: 5 }, '尺寸先钳制')
  assert.deepEqual(placeNew([item('a', 1, 1, 12, 3)], { w: 2, h: 2 }), { x: 1, y: 4 })
  assert.deepEqual(placeNew([item('a', 1, 1, 6, 2)], { w: 3, h: 2 }, 6), { x: 1, y: 3 }, '窄栏列数')
  // 很靠下的卡片不会拖慢扫描，结果仍是最靠上的空位
  assert.deepEqual(placeNew([item('far', 1, 100000, 12, 1)], { w: 3, h: 2 }), { x: 1, y: 1 })
  assert.deepEqual(placeNew([item('a', 1, 2, 12, 1)], { w: 3, h: 2 }), { x: 1, y: 3 }, '第 1 行的空隙不够高')
})

test('autoArrange：置顶在前，其余按阅读顺序紧凑填充，尺寸与数组顺序不变', () => {
  const items = [
    item('late', 1, 9, 4, 2),
    item('pin', 7, 6, 4, 2, true),
    item('first', 5, 2, 4, 2),
    item('second', 9, 2, 4, 2),
    item('wide', 1, 5, 12, 1)
  ]
  const out = autoArrange(items)
  assert.deepEqual(out.map(entry => entry.id), ['late', 'pin', 'first', 'second', 'wide'], '数组顺序与输入一致')
  assert.deepEqual(pos(out, 'pin'), [1, 1, 4, 2], '置顶排最前')
  assert.deepEqual(pos(out, 'first'), [5, 1, 4, 2])
  assert.deepEqual(pos(out, 'second'), [9, 1, 4, 2])
  assert.deepEqual(pos(out, 'wide'), [1, 3, 12, 1])
  assert.deepEqual(pos(out, 'late'), [1, 4, 4, 2])
  assert.equal(hasOverlap(out), false)
  assert.equal(boardHeight(out), 5)
  assert.deepEqual(pos(items, 'late'), [1, 9, 4, 2], '不修改入参')
  assert.deepEqual(autoArrange(out), out, '已经排好的再排一次不变')
  assert.deepEqual(autoArrange([]), [])
})

test('autoArrange：多张置顶卡片之间保持阅读顺序，小卡片会填进前面的空隙', () => {
  const items = [
    item('p2', 1, 8, 6, 2, true),
    item('p1', 4, 3, 8, 2, true),
    item('n1', 1, 1, 8, 2),
    item('n2', 9, 1, 4, 1)
  ]
  const out = autoArrange(items)
  assert.deepEqual(pos(out, 'p1'), [1, 1, 8, 2])
  assert.deepEqual(pos(out, 'p2'), [1, 3, 6, 2])
  assert.deepEqual(pos(out, 'n1'), [1, 5, 8, 2])
  assert.deepEqual(pos(out, 'n2'), [9, 1, 4, 1], '第一个放得下的位置是第一行右侧的空隙')
  assert.equal(hasOverlap(out), false)
})

test('autoArrange：随机看板排版后无重叠、每张卡片都无法再上移，尺寸不变', () => {
  const rand = seeded(7)
  for (let round = 0; round < 40; round++) {
    const items = randomBoard(rand, 20)
    const out = autoArrange(items)
    assert.equal(hasOverlap(out), false, `第 ${round} 轮出现重叠`)
    out.forEach((entry, index) => {
      assert.equal(entry.id, items[index].id)
      assert.equal(entry.w, items[index].w)
      assert.equal(entry.h, items[index].h)
      assert.ok(entry.x >= 1 && entry.x + entry.w - 1 <= 12)
      assert.ok(entry.y >= 1)
      // 紧凑：原地上移一行必然撞到别的卡片，否则说明没有放到第一个放得下的位置
      if (entry.y > 1) {
        const lifted = { ...entry, y: entry.y - 1 }
        assert.ok(out.some(other => other !== entry && collides(other, lifted)), `第 ${round} 轮 ${entry.id} 还能上移`)
      }
    })
    const pinnedTop = out.filter(entry => entry.pinned)
    if (pinnedTop.length > 0) assert.ok(pinnedTop.some(entry => entry.x === 1 && entry.y === 1), '有置顶时左上角一定是置顶卡片')
  }
})

test('flowLayout：窄栏宽度换算，高度不变，排序规则同一键排版', () => {
  const items = [
    item('small', 1, 1, 3, 2),
    item('half', 4, 1, 6, 3),
    item('big', 1, 4, 7, 2),
    item('full', 1, 6, 12, 1),
    item('pin', 9, 9, 2, 1, true)
  ]
  const out = flowLayout(items)
  assert.deepEqual(out.map(entry => entry.id), ['small', 'half', 'big', 'full', 'pin'])
  assert.deepEqual(pos(out, 'pin'), [1, 1, 3, 1], '置顶在最前，窄卡片占半行')
  assert.deepEqual(pos(out, 'small'), [4, 1, 3, 2])
  assert.deepEqual(pos(out, 'half'), [1, 2, 3, 3], 'w = 6 时 w * 2 不大于 12，占半行')
  assert.deepEqual(pos(out, 'big'), [1, 5, 6, 2], 'w = 7 占满整行')
  assert.deepEqual(pos(out, 'full'), [1, 7, 6, 1])
  assert.equal(hasOverlap(out), false)
  assert.deepEqual(pos(items, 'half'), [4, 1, 6, 3], '不修改入参')
  assert.equal('sortX' in out[0], false)

  const four = flowLayout([item('a', 1, 1, 8, 1), item('b', 9, 1, 4, 2), item('c', 1, 2, 4, 2)], 4)
  assert.deepEqual(pos(four, 'a'), [1, 1, 4, 1])
  assert.deepEqual(pos(four, 'b'), [1, 2, 2, 2])
  assert.deepEqual(pos(four, 'c'), [3, 2, 2, 2])
})

test('boardHeight：占用的最大行号', () => {
  assert.equal(boardHeight([]), 0)
  assert.equal(boardHeight([item('a', 1, 1, 3, 2)]), 2)
  assert.equal(boardHeight([item('a', 1, 1, 3, 2), item('b', 4, 5, 3, 3)]), 7)
})
