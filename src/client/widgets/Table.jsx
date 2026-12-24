/*
 * @Description: 表格组件：多列数据，最后一列缺省右对齐（通常是数字）
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Table.jsx
 */
import { toList, toText } from './calc.js'

const ALIGNS = ['left', 'center', 'right']
/** 行数上限：卡片不是数据浏览器，超出的部分留给详情抽屉 */
const ROWS_MAX = 50

/**
 * 表格
 * @param {{ item: { columns?: Array<{ key: string, label?: string, align?: 'left' | 'center' | 'right' }>, rows?: object[] } }} props
 */
export function Table ({ item }) {
  const columns = toList(item.columns).filter(column => column !== null && typeof column === 'object' && typeof column.key === 'string')
  const rows = toList(item.rows).filter(row => row !== null && typeof row === 'object').slice(0, ROWS_MAX)
  // 没写 align 的列不加内联样式，交给样式表（最后一列右对齐）
  const alignOf = column => (ALIGNS.includes(column.align) ? { textAlign: column.align } : undefined)
  return (
    <table className='mc-tbl'>
      <thead>
        <tr>{columns.map(column => <th key={column.key} style={alignOf(column)}>{toText(column.label ?? column.key)}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index}>
            {columns.map(column => (
              <td key={column.key} style={alignOf(column)}>{toText(Object.hasOwn(row, column.key) ? row[column.key] : '')}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}
