/*
 * @Description: 拖拽与缩放的状态机（纯函数）：按下 → 超过阈值才算拖拽 → 目标格变化时重算让位结果 → 松手给出要提交的改动
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/board/drag.js
 */
import { clampItem, moveItem, resizeItem } from '../../shared/layout.js'
import { DRAG_THRESHOLD, moveTarget, resizeTarget } from './geometry.js'

const LAYOUT_KEYS = ['x', 'y', 'w', 'h']

/**
 * 两份布局里位置或尺寸不同的卡片
 * @param {Array<{ id: string, x: number, y: number, w: number, h: number }>} base
 * @param {Array<{ id: string, x: number, y: number, w: number, h: number }>} next
 * @returns {Array<{ id: string, x: number, y: number, w: number, h: number }>} 取 next 里的值；base 里没有的卡片不算
 */
export function diffLayouts (base, next) {
  const before = new Map(base.map(item => [item.id, item]))
  const out = []
  for (const item of next) {
    const old = before.get(item.id)
    if (old && LAYOUT_KEYS.some(key => old[key] !== item[key])) out.push({ id: item.id, x: item.x, y: item.y, w: item.w, h: item.h })
  }
  return out
}

/**
 * 按下时创建一次拖拽会话
 * @param {{ kind: 'move' | 'resize', id: string, items: Array<{ id: string, x: number, y: number, w: number, h: number }>, metrics: ReturnType<typeof import('./geometry.js').gridMetrics>, point: { x: number, y: number, scrollX?: number, scrollY?: number }, enabled?: boolean }} input
 * items 是当前看板上占位的全部卡片；enabled 为 false（布局已锁定、或处于临时筛选视图）时只区分「点击」与「没点」
 * @returns {object | null} 卡片不在 items 里时返回 null
 */
export function startDrag ({ kind, id, items, metrics, point, enabled = true }) {
  const base = items.map(item => {
    const { x, y, w, h } = clampItem(item, metrics.cols)
    return { id: item.id, x, y, w, h }
  })
  const origin = base.find(item => item.id === id)
  if (!origin) return null
  return {
    /** pending 已按下 / active 拖拽中 / moved 移动过但不允许拖 / done / click / cancelled */
    phase: 'pending',
    kind: kind === 'resize' ? 'resize' : 'move',
    id,
    enabled: enabled !== false,
    metrics,
    base,
    origin,
    start: { x: point.x, y: point.y, scrollX: point.scrollX ?? 0, scrollY: point.scrollY ?? 0 },
    dx: 0,
    dy: 0,
    target: { x: origin.x, y: origin.y, w: origin.w, h: origin.h },
    items: base,
    // 目标格每变一次加一：外面靠它判断要不要刷新让位预览，指针在同一格里移动时不触发任何重渲染
    revision: 0
  }
}

/**
 * 指针移动（或滚动容器滚动）后的新状态
 * @param {object} session
 * @param {{ x: number, y: number, scrollX?: number, scrollY?: number }} point 指针的视口坐标与滚动容器当前的滚动位置
 * @returns {object} 新会话；已结束的会话原样返回
 */
export function dragMove (session, point) {
  if (session.phase !== 'pending' && session.phase !== 'active') return session
  const rawX = point.x - session.start.x
  const rawY = point.y - session.start.y
  // 滚动容器在拖拽中滚动时，卡片的原位置跟着内容走了，位移要把滚动量补回来
  const dx = rawX + ((point.scrollX ?? session.start.scrollX) - session.start.scrollX)
  const dy = rawY + ((point.scrollY ?? session.start.scrollY) - session.start.scrollY)
  if (session.phase === 'pending') {
    // 阈值只看指针自己移动了多少：按住不动时页面滚动不应该被当成拖拽
    if (Math.hypot(rawX, rawY) <= DRAG_THRESHOLD) return session
    if (!session.enabled) return { ...session, phase: 'moved' }
  }
  const { origin, metrics } = session
  const target = session.kind === 'move'
    ? { ...moveTarget(origin, dx, dy, metrics), w: origin.w, h: origin.h }
    : { x: origin.x, y: origin.y, ...resizeTarget(origin, dx, dy, metrics) }
  const same = LAYOUT_KEYS.every(key => target[key] === session.target[key])
  if (same) return { ...session, phase: 'active', dx, dy }
  const items = session.kind === 'move'
    ? moveItem(session.base, session.id, { x: target.x, y: target.y }, metrics.cols)
    : resizeItem(session.base, session.id, { w: target.w, h: target.h }, metrics.cols)
  return { ...session, phase: 'active', dx, dy, target, items, revision: session.revision + 1 }
}

/**
 * 松手
 * @param {object} session
 * @returns {{ session: object, outcome: { type: 'click' } | { type: 'commit', changes: Array<{ id: string, x: number, y: number, w: number, h: number }> } | { type: 'none' } }}
 * click：没有超过阈值；commit：有卡片的位置或尺寸变了；none：拖了但回到原处，或本来就不允许拖
 */
export function dragEnd (session) {
  if (session.phase === 'pending') return { session: { ...session, phase: 'click' }, outcome: { type: 'click' } }
  if (session.phase !== 'active') return { session, outcome: { type: 'none' } }
  const changes = diffLayouts(session.base, session.items)
  return {
    session: { ...session, phase: 'done' },
    outcome: changes.length > 0 ? { type: 'commit', changes } : { type: 'none' }
  }
}

/**
 * 取消（按 Esc、指针被系统收走）：让位预览作废，布局回到按下之前
 * @param {object} session
 * @returns {object}
 */
export function dragCancel (session) {
  return { ...session, phase: 'cancelled', items: session.base, target: { ...session.origin }, dx: 0, dy: 0 }
}

/**
 * 让位预览：拖拽中每张卡片应该显示在哪里
 * @param {object} session
 * @returns {{ id: string, kind: 'move' | 'resize', items: Record<string, { x: number, y: number, w: number, h: number }> } | null} 没在拖拽时返回 null
 */
export function dragPreview (session) {
  if (session.phase !== 'active') return null
  const items = {}
  for (const { id, x, y, w, h } of session.items) items[id] = { x, y, w, h }
  return { id: session.id, kind: session.kind, items }
}
