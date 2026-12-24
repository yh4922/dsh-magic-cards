/*
 * @Description: 条目列表组件：订阅源、消息、待办，带未读标记，条目可带链接
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Feed.jsx
 */
import { Ago } from './Ago.jsx'
import { safeHref, toList, toNumber, toText, toTime } from './calc.js'

/** 不写 max 时最多渲染的条目数：再多卡片里也放不下，只会白白增加节点 */
const DEFAULT_MAX = 20
/** 完整的 ISO 时间串。只认这种写法：「10 分钟前」「昨天」这类已经写好的文字要原样显示 */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

/**
 * 条目的时间是不是一个时刻（而不是写好的文字）
 * @param {unknown} value
 * @returns {boolean}
 */
function isMoment (value) {
  if (typeof value === 'number') return true
  return typeof value === 'string' && ISO_TIME.test(value) && toTime(value) !== null
}

/**
 * 条目列表
 * @param {{ item: { items?: Array<{ title?: string, time?: string | number, unread?: boolean, url?: string }>, max?: number } }} props
 * time 是数字（毫秒时间戳）或 ISO 时间串（订阅源数据源给的就是这种）时显示为「多久之前」，其他字符串原样显示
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
            {isMoment(row.time) ? <time><Ago at={row.time} /></time> : (time && <time>{time}</time>)}
          </div>
        )
      })}
    </div>
  )
}
