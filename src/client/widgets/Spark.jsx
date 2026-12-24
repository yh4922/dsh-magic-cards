/*
 * @Description: 迷你走势组件：不带坐标轴的趋势线，可叠加多条序列，第一条下方可填充
 * @Author: Yohann
 * @Date: 2026-12-24 16:20:00
 * @FilePath: /src/client/widgets/Spark.jsx
 */
import { areaPoints, chartPoints, colorStyle, polylinePoints, resolveSeries, toList } from './calc.js'

// 画布尺寸与设计稿一致；SVG 用 preserveAspectRatio="none" 拉伸铺满，线宽由样式里的 non-scaling-stroke 保持不变
const WIDTH = 200
const HEIGHT = 52
// 上下留白：最高点不贴顶、最低点不贴底，填充区域才看得出起伏
const BOX = { width: WIDTH, height: HEIGHT, top: 8, bottom: 8 }

/**
 * 迷你走势
 * @param {{ item: { series?: Array<{ values?: number[], from?: string, color?: string }>, area?: boolean, color?: string }, ctx?: { history?: object } }} props
 * area 缺省为 true：只给第一条序列填充，多条都填会互相遮挡
 */
export function Spark ({ item, ctx }) {
  const series = toList(item.series)
  const lines = chartPoints(series.map(entry => resolveSeries(entry, ctx?.history)), BOX)
  const first = lines.findIndex(points => points.length > 0)
  return (
    <svg className='mc-spark' viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio='none' aria-hidden='true' style={colorStyle(item.color)}>
      {item.area !== false && first !== -1 && (
        <polygon className='ar' style={colorStyle(series[first]?.color)} points={areaPoints(lines[first], HEIGHT)} />
      )}
      {lines.map((points, index) => points.length > 0 && (
        <polyline key={index} className='ln' style={colorStyle(series[index]?.color)} points={polylinePoints(points)} />
      ))}
    </svg>
  )
}
