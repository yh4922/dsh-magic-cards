/*
 * @Description: 可用性条组件：每行一个对象，显示最近若干次检查的成败与可用率
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Uptime.jsx
 */
import { normalizeTicks, toList, toText, uptimeText } from './calc.js'
import { Ticks } from './Ticks.jsx'

/**
 * 可用性条
 * @param {{ item: { items?: Array<{ name?: string, ticks?: Array<0 | 1>, text?: string, state?: 'ok' | 'warn' | 'err' | 'off' }> } }} props
 * text 缺省显示可用率；state 缺省按最近一次检查推断：失败即标红
 */
export function Uptime ({ item }) {
  const rows = toList(item.items).filter(row => row !== null && typeof row === 'object')
  return (
    <div className='mc-list'>
      {rows.map((row, index) => {
        const ticks = normalizeTicks(row.ticks)
        const failing = ticks.length > 0 && ticks[ticks.length - 1] === false
        const state = typeof row.state === 'string' ? row.state : (failing ? 'err' : 'ok')
        const text = toText(row.text) || uptimeText(ticks)
        return (
          <div key={index} className='mc-li'>
            <span className='nm'>{toText(row.name)}</span>
            <Ticks ticks={ticks} />
            {text && <span className={state === 'err' ? 'v mc-err' : (state === 'warn' ? 'v mc-warnt' : 'v')}>{text}</span>}
          </div>
        )
      })}
    </div>
  )
}
