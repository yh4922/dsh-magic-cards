/*
 * @Description: 环形图组件：单个百分比或占比构成，右侧可带大数字标题与图例
 * @Author: Yohann
 * @Date: 2026-12-24 16:20:00
 * @FilePath: /src/client/widgets/Donut.jsx
 */
import { colorStyle, donutArcs, toList, toText } from './calc.js'

// 圆环的几何尺寸取自设计稿：64 画布、半径 26、线宽在样式里是 8
const RADIUS = 26
const CENTER = 32

/**
 * 多段模式下没指定颜色的段按 c1…c6 轮流取色，否则所有段都是卡片主题色，分不出彼此
 * @param {unknown} color
 * @param {number} index
 * @returns {unknown}
 */
const segmentColor = (color, index) => color ?? `c${(index % 6) + 1}`

/**
 * 环形图
 * @param {{ item: { value?: number, max?: number, center?: string, segments?: Array<{ label?: string, value?: number, color?: string }>, legend?: Array<{ label?: string, value?: unknown, color?: string }>, title?: unknown, titleSub?: string, color?: string } }} props
 * 有 segments 时画多段占比，否则画 value / max 的单段；
 * legend 缺省时，多段模式自动用各段的名称与百分比做图例
 */
export function Donut ({ item }) {
  const multi = toList(item.segments).length > 0
  const arcs = donutArcs(item, RADIUS).arcs.map((arc, index) => (multi ? { ...arc, color: segmentColor(arc.color, index) } : arc))
  const explicit = toList(item.legend).filter(row => row !== null && typeof row === 'object')
  const legend = explicit.length > 0
    ? explicit.map(row => ({ label: toText(row.label), value: toText(row.value), color: row.color }))
    : (multi ? arcs.map(arc => ({ label: arc.label, value: `${arc.percent}%`, color: arc.color })) : [])
  // 单段模式缺省在圆心显示百分比；多段模式圆心留空，除非显式给了 center
  const center = item.center !== undefined && item.center !== null
    ? toText(item.center)
    : (!multi && arcs.length > 0 ? `${arcs[0].percent}%` : (multi ? '' : '0%'))
  const title = toText(item.title)
  const titleSub = toText(item.titleSub)
  return (
    <div className='mc-row fill' style={colorStyle(item.color)}>
      <div className='mc-ringw'>
        <svg className='mc-ring' width='68' height='68' viewBox='0 0 64 64' aria-hidden='true'>
          <circle className='tr' cx={CENTER} cy={CENTER} r={RADIUS} />
          {arcs.map((arc, index) => (
            <circle
              key={index}
              className={multi ? 'sg' : 'vl'}
              style={colorStyle(arc.color)}
              cx={CENTER}
              cy={CENTER}
              r={RADIUS}
              strokeDasharray={`${arc.dash} ${arc.gap}`}
              strokeDashoffset={arc.offset || undefined}
            />
          ))}
        </svg>
        {center && <span className='mc-tn'>{center}</span>}
      </div>
      {(title || legend.length > 0) && (
        <div className='mc-col'>
          {title && <div className='mc-big mid'>{title}{titleSub && <small>{titleSub}</small>}</div>}
          {legend.map((row, index) => (
            <div key={index} className='mc-lg' style={colorStyle(row.color)}>{row.label}{row.value && <b>{row.value}</b>}</div>
          ))}
        </div>
      )}
    </div>
  )
}
