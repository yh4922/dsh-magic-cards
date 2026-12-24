/*
 * @Description: 网格与像素的换算（纯函数）：格 → 像素矩形、指针位置 → 目标格、拖拽 / 缩放的落点
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/board/geometry.js
 */
import { CARD_MAX_H, GRID_COLS } from '../../shared/limits.js'

/** 行高与间距（像素）。样式表通过网格节点上的 --mc-row / --mc-gap 读同一份数字，换算和排版不会各说各话 */
export const GRID_ROW_HEIGHT = 78
export const GRID_GAP = 12

/** 按下后移动超过这个距离（像素）才算拖拽，否则算点击 */
export const DRAG_THRESHOLD = 5

/** 网格节点的内联样式：把列数、行高、间距交给样式表 */
export const GRID_STYLE = Object.freeze({
  '--mc-cols': GRID_COLS,
  '--mc-row': `${GRID_ROW_HEIGHT}px`,
  '--mc-gap': `${GRID_GAP}px`
})

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const finite = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)

/**
 * 由网格宽度算出每格的像素尺寸
 * @param {number} width 网格内容区宽度（像素）
 * @param {number} [cols]
 * @returns {{ cols: number, gap: number, rowHeight: number, colWidth: number, stepX: number, stepY: number }}
 * stepX / stepY 是相邻两格起点的间距（格宽 + 间距）
 */
export function gridMetrics (width, cols = GRID_COLS) {
  const total = Number.isInteger(cols) && cols >= 1 ? cols : GRID_COLS
  // 宽度量不到（节点还没布局）时按 0 处理，后面的换算全部落到第 1 列，不会出现 NaN
  const colWidth = Math.max(0, (finite(width, 0) - GRID_GAP * (total - 1)) / total)
  return { cols: total, gap: GRID_GAP, rowHeight: GRID_ROW_HEIGHT, colWidth, stepX: colWidth + GRID_GAP, stepY: GRID_ROW_HEIGHT + GRID_GAP }
}

/**
 * 格 → 像素矩形（相对网格左上角）
 * @param {{ x: number, y: number, w: number, h: number }} layout
 * @param {ReturnType<typeof gridMetrics>} metrics
 * @returns {{ left: number, top: number, width: number, height: number }}
 */
export function cellRect (layout, metrics) {
  return {
    left: (layout.x - 1) * metrics.stepX,
    top: (layout.y - 1) * metrics.stepY,
    width: layout.w * metrics.colWidth + (layout.w - 1) * metrics.gap,
    height: layout.h * metrics.rowHeight + (layout.h - 1) * metrics.gap
  }
}

/**
 * 指针位置 → 所在的格。落在间距里的点归给更近的那一格
 * @param {number} px 相对网格左上角的横坐标
 * @param {number} py 相对网格左上角的纵坐标
 * @param {ReturnType<typeof gridMetrics>} metrics
 * @returns {{ x: number, y: number }} 从 1 开始；横向钳制在网格内，纵向不设上限
 */
export function pointToCell (px, py, metrics) {
  const col = metrics.colWidth > 0 ? Math.floor((finite(px, 0) + metrics.gap / 2) / metrics.stepX) : 0
  const row = Math.floor((finite(py, 0) + metrics.gap / 2) / metrics.stepY)
  return { x: clamp(col + 1, 1, metrics.cols), y: Math.max(1, row + 1) }
}

/**
 * 拖动卡片时的目标格：卡片左上角移动 (dx, dy) 后就近吸附
 * @param {{ x: number, y: number, w: number, h: number }} layout 拖动前的位置
 * @param {number} dx 横向位移（像素）
 * @param {number} dy 纵向位移（像素）
 * @param {ReturnType<typeof gridMetrics>} metrics
 * @returns {{ x: number, y: number }}
 */
export function moveTarget (layout, dx, dy, metrics) {
  const cols = metrics.colWidth > 0 ? Math.round(finite(dx, 0) / metrics.stepX) : 0
  const rows = Math.round(finite(dy, 0) / metrics.stepY)
  return {
    x: clamp(layout.x + cols, 1, Math.max(1, metrics.cols - layout.w + 1)),
    y: Math.max(1, layout.y + rows)
  }
}

/**
 * 拖右下角手柄时的目标尺寸：右下角移动 (dx, dy) 后就近吸附。
 * 手柄在右下角，卡片左上角不动，所以宽度最多到网格右边界（位于第 1 列时即 12 格）
 * @param {{ x: number, y: number, w: number, h: number }} layout 缩放前的位置与尺寸
 * @param {number} dx
 * @param {number} dy
 * @param {ReturnType<typeof gridMetrics>} metrics
 * @returns {{ w: number, h: number }} 最小 1×1
 */
export function resizeTarget (layout, dx, dy, metrics) {
  const cols = metrics.colWidth > 0 ? Math.round(finite(dx, 0) / metrics.stepX) : 0
  const rows = Math.round(finite(dy, 0) / metrics.stepY)
  return {
    w: clamp(layout.w + cols, 1, Math.max(1, metrics.cols - layout.x + 1)),
    h: clamp(layout.h + rows, 1, CARD_MAX_H)
  }
}
