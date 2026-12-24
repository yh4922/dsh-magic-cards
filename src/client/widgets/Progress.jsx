/*
 * @Description: 进度条组件：一条或多条横向进度，可带左右两端的说明文字
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Progress.jsx
 */
import { colorStyle, progressPercent, toList, toText } from './calc.js'

/**
 * 进度条
 * @param {{ item: { items?: Array<{ left?: string, right?: string, value?: number, max?: number, color?: string }>, color?: string } }} props
 * 只写了 left 没写 right 时，右端自动显示百分比
 */
export function Progress ({ item }) {
  const rows = toList(item.items).filter(row => row !== null && typeof row === 'object')
  return (
    <div className='mc-prog' style={colorStyle(item.color)}>
      {rows.map((row, index) => {
        const percent = progressPercent(row.value, row.max)
        const left = toText(row.left)
        const right = toText(row.right) || (left ? `${percent}%` : '')
        return [
          (left || right) && (
            <div key={`t${index}`} className='mc-cf between'><span>{left}</span><span>{right}</span></div>
          ),
          <div
            key={`b${index}`}
            className='mc-bar'
            style={colorStyle(row.color)}
            role='progressbar'
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-label={left || undefined}
          >
            <i style={{ width: `${percent}%` }} />
          </div>
        ]
      })}
    </div>
  )
}
