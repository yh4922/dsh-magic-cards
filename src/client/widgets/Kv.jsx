/*
 * @Description: 键值对组件：几项固定属性的名称和取值
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Kv.jsx
 */
import { toList, toText } from './calc.js'

/**
 * 键值对
 * @param {{ item: { items?: Array<{ k?: string, v?: unknown }> } }} props
 */
export function Kv ({ item }) {
  const rows = toList(item.items).filter(row => row !== null && typeof row === 'object')
  return (
    <dl className='mc-kv'>
      {rows.map((row, index) => [
        <dt key={`k${index}`}>{toText(row.k)}</dt>,
        <dd key={`v${index}`}>{toText(row.v)}</dd>
      ])}
    </dl>
  )
}
