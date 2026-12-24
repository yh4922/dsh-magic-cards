/*
 * @Description: 状态列表组件：多个对象各自的状态点、名称、可用性条与读数
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Status.jsx
 */
import { normalizeTicks, toList, toText } from './calc.js'
import { Ticks } from './Ticks.jsx'

/** 状态到状态点样式类的映射；ok 是默认的绿色，不需要额外的类 */
const DOT_CLASS = { ok: '', warn: ' warn', err: ' err', off: ' off' }

/**
 * 状态列表
 * @param {{ item: { items?: Array<{ name?: string, state?: 'ok' | 'warn' | 'err' | 'off', text?: string, ticks?: Array<0 | 1> }> } }} props
 */
export function Status ({ item }) {
  const rows = toList(item.items).filter(row => row !== null && typeof row === 'object')
  return (
    <div className='mc-list'>
      {rows.map((row, index) => {
        const state = Object.hasOwn(DOT_CLASS, row.state) ? row.state : 'ok'
        const ticks = normalizeTicks(row.ticks)
        const text = toText(row.text)
        return (
          <div key={index} className='mc-li'>
            <i className={`mc-st${DOT_CLASS[state]}`} />
            <span className='nm'>{toText(row.name)}</span>
            {ticks.length > 0 && <Ticks ticks={ticks} />}
            {text && <span className={state === 'err' ? 'v mc-err' : (state === 'warn' ? 'v mc-warnt' : 'v')}>{text}</span>}
          </div>
        )
      })}
    </div>
  )
}
