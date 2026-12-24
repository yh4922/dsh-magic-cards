/*
 * @Description: 条目列表组件：订阅源、消息、待办，带未读标记，条目可带链接
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Feed.jsx
 */
import { Ago } from './Ago.jsx'
import { safeHref, toList, toNumber, toText } from './calc.js'

/** 不写 max 时最多渲染的条目数：再多卡片里也放不下，只会白白增加节点 */
const DEFAULT_MAX = 20

/**
 * 条目列表
 * @param {{ item: { items?: Array<{ title?: string, time?: string | number, unread?: boolean, url?: string }>, max?: number } }} props
 * time 是数字（毫秒时间戳）时显示为「多久之前」，是字符串时原样显示
 */
export function Feed ({ item }) {
  const limit = toNumber(item.max)
  const max = limit !== null && limit >= 1 ? Math.floor(limit) : DEFAULT_MAX
  const rows = toList(item.items).filter(row => row !== null && typeof row === 'object').slice(0, max)
  return (
    <div className='mc-feed'>
      {rows.map((row, index) => {
        const href = safeHref(row.url)
        const title = toText(row.title)
        const time = toText(row.time)
        return (
          <div key={index} className={row.unread === true ? 'mc-fi new' : 'mc-fi read'}>
            <p>{href ? <a className='mc-fa' href={href} target='_blank' rel='noopener noreferrer'>{title}</a> : title}</p>
            {typeof row.time === 'number' ? <time><Ago at={row.time} /></time> : (time && <time>{time}</time>)}
          </div>
        )
      })}
    </div>
  )
}
