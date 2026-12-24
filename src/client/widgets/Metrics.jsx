/*
 * @Description: 多指标组件：一行并排的几个小指标（如下载 / 上传），每个带色块图例
 * @Author: Yohann
 * @Date: 2026-12-24 16:20:00
 * @FilePath: /src/client/widgets/Metrics.jsx
 */
import { colorStyle, toList, toText } from './calc.js'

/**
 * 多指标
 * @param {{ item: { items?: Array<{ label?: string, value?: unknown, unit?: string, color?: string }>, color?: string } }} props
 */
export function Metrics ({ item }) {
  const rows = toList(item.items).filter(row => row !== null && typeof row === 'object')
  return (
    <div className='mc-duo' style={colorStyle(item.color)}>
      {rows.map((row, index) => {
        const unit = toText(row.unit)
        return (
          <div key={index}>
            <span className='mc-lg' style={colorStyle(row.color)}>{toText(row.label)}</span>
            <b>{toText(row.value)}{unit && <small>{unit}</small>}</b>
          </div>
        )
      })}
    </div>
  )
}
