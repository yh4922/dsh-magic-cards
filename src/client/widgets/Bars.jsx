/*
 * @Description: 柱状图组件：按类别或时间段比较数量，可高亮某一根、把没有数据的画成底线
 * @Author: Yohann
 * @Date: 2026-12-24 16:20:00
 * @FilePath: /src/client/widgets/Bars.jsx
 */
import { barHeights, colorStyle } from './calc.js'

/**
 * 柱状图
 * @param {{ item: { items?: Array<{ label?: string, value?: number, highlight?: boolean, empty?: boolean }>, max?: number, color?: string } }} props
 */
export function Bars ({ item }) {
  const bars = barHeights(item.items, item.max)
  // 柱子本身只是色块，读屏需要的是「标签 + 数值」的文字概括
  const summary = bars.filter(bar => !bar.empty).map(bar => `${bar.label} ${bar.value}`).join('，')
  return (
    <div className='mc-cols' role='img' aria-label={summary} style={colorStyle(item.color)}>
      {bars.map((bar, index) => (
        <div key={index} className={bar.empty ? 'nil' : (bar.highlight ? 'now' : undefined)}>
          <i style={bar.empty ? undefined : { '--v': `${bar.percent}%` }} />
          {bar.label}
        </div>
      ))}
    </div>
  )
}
