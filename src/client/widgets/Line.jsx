/*
 * @Description: 折线 / 面积图组件：多条序列、可选网格线、阶梯线与填充，序列带名称时在下方出图例
 * @Author: Yohann
 * @Date: 2026-12-24 16:20:00
 * @FilePath: /src/client/widgets/Line.jsx
 */
import { areaPath, chartPoints, colorStyle, linePath, resolveSeries, toList, toText } from './calc.js'

// 画布尺寸取自设计稿里「显示器到手价」的走势图
const WIDTH = 280
const HEIGHT = 84
const BOX = { width: WIDTH, height: HEIGHT, top: 12, bottom: 12 }
// 网格线画在最大值、中间值、最小值三个位置，与数据的纵向范围对齐
const GRID_PATH = [BOX.top, HEIGHT / 2, HEIGHT - BOX.bottom].map(y => `M0 ${y}H${WIDTH}`).join('')

/**
 * 折线 / 面积图
 * @param {{ item: { series?: Array<{ values?: number[], from?: string, color?: string, label?: string }>, step?: boolean, grid?: boolean, area?: boolean, color?: string }, ctx?: { history?: object } }} props
 */
export function Line ({ item, ctx }) {
  const series = toList(item.series)
  const step = item.step === true
  const lines = chartPoints(series.map(entry => resolveSeries(entry, ctx?.history)), BOX)
  const first = lines.findIndex(points => points.length > 0)
  const legend = series
    .map((entry, index) => ({ label: toText(entry?.label), color: entry?.color, index }))
    .filter(entry => entry.label)
  return (
    <>
      <svg className='mc-spark' viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio='none' aria-hidden='true' style={colorStyle(item.color)}>
        {item.grid === true && <path className='gd' d={GRID_PATH} />}
        {item.area === true && first !== -1 && (
          <path className='ar' style={colorStyle(series[first]?.color)} d={areaPath(lines[first], HEIGHT, step)} />
        )}
        {lines.map((points, index) => points.length > 0 && (
          <path key={index} className='ln' style={colorStyle(series[index]?.color)} d={linePath(points, step)} />
        ))}
      </svg>
      {legend.length > 0 && (
        <div className='mc-row mc-legend' style={colorStyle(item.color)}>
          {legend.map(entry => (
            <span key={entry.index} className='mc-lg' style={colorStyle(entry.color)}>{entry.label}</span>
          ))}
        </div>
      )}
    </>
  )
}
