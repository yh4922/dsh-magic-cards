/*
 * @Description: 日历热力图组件：按天统计的活跃度或次数，颜色深浅表示强度
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Heatmap.jsx
 */
import { colorStyle, heatLevels, toNumber } from './calc.js'

/** 设计稿里一行 14 格（两周） */
const DEFAULT_COLS = 14
const COLS_MAX = 53

/**
 * 日历热力图
 * @param {{ item: { values?: number[], cols?: number, color?: string } }} props values 每格 0–100
 */
export function Heatmap ({ item }) {
  const levels = heatLevels(item.values)
  const wanted = toNumber(item.cols)
  const cols = wanted !== null && wanted >= 1 ? Math.min(COLS_MAX, Math.floor(wanted)) : DEFAULT_COLS
  const style = { ...colorStyle(item.color) }
  // 只在列数与样式表的默认值不同时才内联，保持默认情况下的 DOM 与设计稿一致
  if (cols !== DEFAULT_COLS) style.gridTemplateColumns = `repeat(${cols}, 1fr)`
  return (
    <div className='mc-heat' aria-hidden='true' style={style}>
      {levels.map((level, index) => <i key={index} style={{ '--v': level }} />)}
    </div>
  )
}
