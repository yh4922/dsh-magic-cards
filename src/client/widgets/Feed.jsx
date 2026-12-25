/*
 * @Description: 条目列表组件：订阅源、消息、待办、会话，带未读与运行中标记，条目可带链接；规格配了行级动作时每一行是独立的点击目标
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Feed.jsx
 */
import { t } from '../i18n.js'
import { ROW_ID_MAX } from '../../shared/limits.js'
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
 * 这一行的 id（数字转成文本，宿主只收字符串）。宿主按它在当前数据里找到这一行，没有 id、或 id 长得宿主不收的行不可点
 * @param {unknown} id
 * @returns {string | null}
 */
export function rowId (id) {
  if (typeof id === 'number') return Number.isFinite(id) ? String(id) : null
  return typeof id === 'string' && id.trim() !== '' && id.length <= ROW_ID_MAX ? id : null
}

/**
 * 可点击的行上的键盘操作：回车 / 空格转成一次真正的 click，后面与鼠标点击走同一条路
 * @param {{ key: string, target: unknown, currentTarget: { click: () => void }, preventDefault: () => void, stopPropagation: () => void }} event
 */
function onRowKey (event) {
  if ((event.key !== 'Enter' && event.key !== ' ') || event.target !== event.currentTarget) return
  event.preventDefault()
  // 外面可能还包着组件自己的可点击区域，按键只算在这一行上
  event.stopPropagation()
  event.currentTarget.click()
}

/**
 * 条目列表
 * @param {{ item: { items?: Array<{ id?: string | number, title?: string, time?: string | number, unread?: boolean, running?: boolean, url?: string }>, max?: number }, index?: number, rowClickable?: boolean }} props
 * time 是数字（毫秒时间戳）或 ISO 时间串（订阅源数据源给的就是这种）时显示为「多久之前」，其他字符串原样显示；
 * rowClickable 为真时有 id 的行可点：只用 data-index / data-row 标出是哪个组件的哪一行，跳去哪儿由宿主决定
 */
export function Feed ({ item, index: at, rowClickable = false }) {
  const limit = toNumber(item.max)
  const max = limit !== null && limit >= 1 ? Math.floor(limit) : DEFAULT_MAX
  const rows = toList(item.items).filter(row => row !== null && typeof row === 'object').slice(0, max)
  const used = new Set()
  return (
    <div className='mc-feed'>
      {rows.map((row, index) => {
        const id = rowClickable ? rowId(row.id) : null
        const href = id === null ? safeHref(row.url) : null
        const title = toText(row.title)
        const time = toText(row.time)
        // 可点的行按 id 作 key：按下与松开之间列表重新排序时节点跟着会话走，不会点到换进来的另一行；键盘焦点同理
        const key = id !== null && !used.has(id) ? `row:${id}` : index
        if (id !== null) used.add(id)
        const act = id === null ? null : { role: 'button', tabIndex: 0, 'data-act': 'row', 'data-index': at, 'data-row': id, onKeyDown: onRowKey }
        return (
          <div key={key} className={`mc-fi ${row.unread === true ? 'new' : 'read'}${act ? ' act' : ''}`} {...act}>
            <p>{href ? <a className='mc-fa' href={href} target='_blank' rel='noopener noreferrer'>{title}</a> : title}</p>
            {row.running === true && <span className='mc-run'>{t('feedRunning')}</span>}
            {isMoment(row.time) ? <time><Ago at={row.time} /></time> : (time && <time>{time}</time>)}
          </div>
        )
      })}
    </div>
  )
}
