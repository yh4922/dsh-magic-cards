/*
 * @Description: 数值指标组件：一个大数字，可带前缀、单位、涨跌标记和右侧补充说明
 * @Author: Yohann
 * @Date: 2026-12-24 16:20:00
 * @FilePath: /src/client/widgets/Metric.jsx
 */
import { colorStyle, toText } from './calc.js'

const TONES = ['ok', 'warn', 'err']

/**
 * 数值指标
 * @param {{ item: { value?: unknown, unit?: string, prefix?: string, delta?: { text?: string, tone?: 'ok' | 'warn' | 'err' | 'neutral' }, aside?: string, size?: 'lg' | 'md', color?: string } }} props
 */
export function Metric ({ item }) {
  const prefix = toText(item.prefix)
  const unit = toText(item.unit)
  const aside = toText(item.aside)
  const delta = item.delta !== null && typeof item.delta === 'object' ? item.delta : null
  const deltaText = delta ? toText(delta.text) : ''
  const tone = delta && TONES.includes(delta.tone) ? ` ${delta.tone}` : ''
  return (
    <div className={item.size === 'md' ? 'mc-big mid' : 'mc-big'} style={colorStyle(item.color)}>
      {prefix && <small>{prefix}</small>}
      {toText(item.value)}
      {unit && <small>{unit}</small>}
      {deltaText && <span className={`mc-tag${tone}`}>{deltaText}</span>}
      {aside && <span className='mc-aside'>{aside}</span>}
    </div>
  )
}
