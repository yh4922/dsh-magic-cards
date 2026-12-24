/*
 * @Description: 看板网格布局：碰撞检测、移动与缩放时的级联下推、新卡片落位、一键排版与窄栏流式排布
 * @Author: Yohann
 * @Date: 2026-12-24 15:30:00
 * @FilePath: /src/shared/layout.js
 */
import { CARD_MAX_H, DEFAULT_LAYOUT, GRID_COLS, PANEL_COLS } from './limits.js'

/**
 * 转成整数；数字字符串也接受，其余情况用兜底值
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function toInt (value, fallback) {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof num === 'number' && Number.isFinite(num) ? Math.round(num) : fallback
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

/**
 * 列数兜底：非法值回到默认列数
 * @param {unknown} cols
 * @param {number} fallback
 * @returns {number}
 */
function safeCols (cols, fallback) {
  return Number.isInteger(cols) && cols >= 1 ? cols : fallback
}

/**
 * 两个矩形是否重叠（共边不算）
 * @param {{ x: number, y: number, w: number, h: number }} a
 * @param {{ x: number, y: number, w: number, h: number }} b
 * @returns {boolean}
 */
export function collides (a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/**
 * 是否存在任意两张卡片重叠
 * @param {Array<{ x: number, y: number, w: number, h: number }>} items
 * @returns {boolean}
 */
export function hasOverlap (items) {
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (collides(items[i], items[j])) return true
    }
  }
  return false
}

/**
 * 把位置和尺寸取整并钳制进网格：w 1–cols、h 1–12、x 1–(cols+1−w)、y ≥ 1
 * @template T
 * @param {T & { x?: number, y?: number, w?: number, h?: number }} item
 * @param {number} [cols]
 * @returns {T & { x: number, y: number, w: number, h: number }} 新对象，其余字段原样保留
 */
export function clampItem (item, cols = GRID_COLS) {
  const total = safeCols(cols, GRID_COLS)
  const source = item !== null && typeof item === 'object' ? item : {}
  const w = clamp(toInt(source.w, DEFAULT_LAYOUT.w), 1, total)
  const h = clamp(toInt(source.h, DEFAULT_LAYOUT.h), 1, CARD_MAX_H)
  const x = clamp(toInt(source.x, DEFAULT_LAYOUT.x), 1, total - w + 1)
  const y = Math.max(1, toInt(source.y, DEFAULT_LAYOUT.y))
  return { ...source, x, y, w, h }
}

/**
 * 以 anchor 为不动点，把与它重叠的卡片向下推到刚好不重叠，并级联处理被推卡片引起的新重叠。
 * 直接修改 work（调用方传入的是工作副本）。
 * @param {Array<{ x: number, y: number, w: number, h: number }>} work
 * @param {number} anchor 不动点在 work 中的下标
 */
function pushDown (work, anchor) {
  const queue = [anchor]
  // 每次下推都让某张卡片的 y 严格增大，正常必然收敛；上限只为防御异常数据导致的死循环
  let budget = work.length * work.length * 8 + 64
  while (queue.length > 0 && budget-- > 0) {
    const pusher = work[queue.shift()]
    const hit = []
    work.forEach((other, index) => {
      // 被推的卡片都落在 anchor 下方，不会反过来撞到 anchor，所以 anchor 永远不参与被推
      if (other !== pusher && index !== anchor && collides(pusher, other)) hit.push(index)
    })
    // 按阅读顺序处理，保证结果与数组顺序无关
    hit.sort((a, b) => work[a].y - work[b].y || work[a].x - work[b].x || a - b)
    for (const index of hit) {
      work[index] = { ...work[index], y: pusher.y + pusher.h }
      queue.push(index)
    }
  }
}

/**
 * 修改一张卡片后做级联下推
 * @param {Array<object>} items
 * @param {string} id
 * @param {object} patch 要覆盖的布局字段
 * @param {number} cols
 * @returns {Array<object>}
 */
function applyChange (items, id, patch, cols) {
  const total = safeCols(cols, GRID_COLS)
  const work = items.map(item => clampItem(item, total))
  const index = work.findIndex(item => item.id === id)
  if (index === -1) return work
  work[index] = clampItem({ ...work[index], ...patch }, total)
  pushDown(work, index)
  return work
}

/**
 * 只保留 patch 中给出的字段，缺省的不覆盖原值
 * @param {object} patch
 * @param {string[]} keys
 * @returns {object}
 */
function pick (patch, keys) {
  const out = {}
  if (patch === null || typeof patch !== 'object') return out
  for (const key of keys) {
    if (patch[key] !== undefined && patch[key] !== null) out[key] = patch[key]
  }
  return out
}

/**
 * 把卡片移到目标格（钳制后），与它重叠的卡片向下推并级联；不做自动向上收紧
 * @param {Array<{ id: string, x: number, y: number, w: number, h: number }>} items
 * @param {string} id
 * @param {{ x?: number, y?: number }} to
 * @param {number} [cols]
 * @returns {Array<object>} 新数组，顺序不变；id 不存在时等同于只做钳制
 */
export function moveItem (items, id, to, cols = GRID_COLS) {
  return applyChange(items, id, pick(to, ['x', 'y']), cols)
}

/**
 * 修改卡片尺寸，重叠处理同 moveItem。变宽后超出右边界时卡片向左让位，而不是被截短。
 * @param {Array<{ id: string, x: number, y: number, w: number, h: number }>} items
 * @param {string} id
 * @param {{ w?: number, h?: number }} size
 * @param {number} [cols]
 * @returns {Array<object>} 新数组，顺序不变
 */
export function resizeItem (items, id, size, cols = GRID_COLS) {
  return applyChange(items, id, pick(size, ['w', 'h']), cols)
}

/**
 * 在已放好的卡片中找第一个放得下的位置（从上到下、从左到右）。
 * 只需要尝试第 1 行和每张卡片的下一行：若某个空位的上一行也空着，它就不是最靠上的。
 * 这样行数再多也不用逐行扫描。
 * @param {Array<{ x: number, y: number, w: number, h: number }>} placed
 * @param {number} w
 * @param {number} h
 * @param {number} cols
 * @returns {{ x: number, y: number }}
 */
function firstFit (placed, w, h, cols) {
  const rows = [...new Set([1, ...placed.map(item => item.y + item.h)])].sort((a, b) => a - b)
  for (const y of rows) {
    for (let x = 1; x <= cols - w + 1; x++) {
      const candidate = { x, y, w, h }
      if (!placed.some(item => collides(item, candidate))) return { x, y }
    }
  }
  // 理论上到不了：最后一个候选行在所有卡片下方，必然放得下
  return { x: 1, y: rows[rows.length - 1] }
}

/**
 * 为新卡片找位置
 * @param {Array<{ x: number, y: number, w: number, h: number }>} items
 * @param {{ w?: number, h?: number }} size
 * @param {number} [cols]
 * @returns {{ x: number, y: number }}
 */
export function placeNew (items, size, cols = GRID_COLS) {
  const total = safeCols(cols, GRID_COLS)
  const { w, h } = clampItem(pick(size, ['w', 'h']), total)
  return firstFit(items.map(item => clampItem(item, total)), w, h, total)
}

/**
 * 按「置顶在前，其余按阅读顺序」依次放到第一个放得下的位置
 * @param {Array<object>} work 已钳制的工作副本
 * @param {number} cols
 * @returns {Array<object>} 与 work 顺序一致的新数组
 */
function arrange (work, cols) {
  const order = work.map((_, index) => index).sort((a, b) =>
    Number(work[b].pinned === true) - Number(work[a].pinned === true) ||
    work[a].y - work[b].y || work[a].x - work[b].x || a - b)
  const placed = []
  const out = new Array(work.length)
  for (const index of order) {
    const item = work[index]
    const next = { ...item, ...firstFit(placed, item.w, item.h, cols) }
    placed.push(next)
    out[index] = next
  }
  return out
}

/**
 * 一键排版：置顶的排最前，其余按当前阅读顺序（先 y 后 x）紧凑填充，尺寸不变
 * @param {Array<{ id: string, x: number, y: number, w: number, h: number, pinned?: boolean }>} items
 * @param {number} [cols]
 * @returns {Array<object>} 新数组，顺序与输入一致
 */
export function autoArrange (items, cols = GRID_COLS) {
  const total = safeCols(cols, GRID_COLS)
  return arrange(items.map(item => clampItem(item, total)), total)
}

/**
 * 窄栏排布：原宽度超过看板一半的占满整行，否则占半行；高度不变；排序与摆放规则同 autoArrange
 * @param {Array<{ id: string, x: number, y: number, w: number, h: number, pinned?: boolean }>} items
 * @param {number} [cols]
 * @returns {Array<object>} 新数组，顺序与输入一致
 */
export function flowLayout (items, cols = PANEL_COLS) {
  const total = safeCols(cols, PANEL_COLS)
  const half = Math.max(1, Math.floor(total / 2))
  // 按看板列数钳制而不是窄栏列数：排序要用看板上的阅读顺序，x 保持原值，摆放时会被覆盖
  const work = items.map(item => {
    const base = clampItem(item, GRID_COLS)
    return { ...base, w: base.w * 2 > GRID_COLS ? total : half }
  })
  return arrange(work, total)
}

/**
 * 看板占用的最大行号（空看板为 0）
 * @param {Array<{ y: number, h: number }>} items
 * @returns {number}
 */
export function boardHeight (items) {
  return items.reduce((max, item) => Math.max(max, item.y + item.h - 1), 0)
}
