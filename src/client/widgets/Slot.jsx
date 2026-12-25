/*
 * @Description: 组件位：按类型渲染一个内置组件；规格里给它配了动作时包成可聚焦的可点击区域，配了行级动作时由组件把每一行标成点击目标（卡片正文与弹窗共用），点击由所在的网格 / 弹窗统一处理
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /src/client/widgets/Slot.jsx
 */
import { ROW_ACTION_TYPES } from '../../shared/spec.js'
import { resolveWidget } from './registry.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 这些组件在卡片里会撑满剩余空间，外面包的可点击区域也得跟着撑开，不然它们会塌成最小高度 */
const GROW_TYPES = ['spark', 'line', 'bars', 'donut', 'status', 'uptime', 'feed', 'image', 'clock']
/** 列表类组件：内容比卡片高时自己滚动（样式见 styles.css 的「卡片内滚动」） */
export const LIST_TYPES = Object.freeze(['feed', 'table', 'status', 'uptime'])
/** 可点击区域里这些原生交互元素自己处理点击（链接照常打开、翻页按钮照常翻页），不算点了这个组件 */
const NATIVE = 'a, button, input, select, textarea, label, summary'

/**
 * 规格里的这个组件要不要包成可点击区域：带着动作对象、又不是按钮的才包。
 * 按钮组件自己就是按钮（没配动作时还是「查看并授权」的入口），行为保持原样
 * @param {unknown} raw 规格原文里的组件（展开模板之前）。看原文而不是展开后的属性：有没有动作是规格写死的，不由数据决定
 * @returns {boolean}
 */
export function isClickable (raw) {
  return isObject(raw) && raw.type !== 'button' && isObject(raw.action) && typeof raw.action.type === 'string'
}

/**
 * 规格里的这个组件能不能逐行点击：只有 feed 有行级动作，类型也只认 ROW_ACTION_TYPES。
 * 同样只看规格原文：数据里带着 rowAction 字段不算数
 * @param {unknown} raw 规格原文里的组件（展开模板之前）
 * @returns {boolean}
 */
export function isRowClickable (raw) {
  if (!isObject(raw) || raw.type !== 'feed' || !isObject(raw.rowAction)) return false
  const { type, sessionId } = raw.rowAction
  return ROW_ACTION_TYPES.includes(type) && typeof sessionId === 'string' && sessionId.trim() !== ''
}

/**
 * 一次点击落在了哪个组件的动作上（网格和弹窗的事件委托都用它）。行比组件更靠里，点在行上时只算那一行。
 * 落在可点击区域里的原生交互元素上时返回 null：交给那个元素自己，不触发组件的动作
 * @param {{ closest?: (selector: string) => any } | null | undefined} target 事件的 target
 * @returns {{ index: number, row?: string } | null} index 是组件在所属视图 children 里的下标；row 是被点的那一行的 id，点的不是某一行时没有这个字段
 */
export function widgetHit (target) {
  const act = target?.closest?.('[data-act="row"]') ?? target?.closest?.('[data-act="widget"]')
  if (!act) return null
  if (act.getAttribute('role') === 'button') {
    const inner = target.closest(NATIVE)
    if (inner && inner !== act && act.contains(inner)) return null
  }
  const raw = act.getAttribute('data-index')
  const index = raw === null || raw === '' ? NaN : Number(raw)
  if (!Number.isInteger(index) || index < 0) return null
  if (act.getAttribute('data-act') !== 'row') return { index }
  const row = act.getAttribute('data-row')
  return row ? { index, row } : null
}

/**
 * 可点击区域上的键盘操作：焦点在区域本身时，回车 / 空格等同点击。
 * 转成一次真正的 click 事件，后面就和鼠标点击走同一条路（事件委托、忙碌标记、防连点）
 * @param {{ key: string, target: unknown, currentTarget: { click: () => void }, preventDefault: () => void, stopPropagation: () => void }} event
 */
export function onActKey (event) {
  if (event.key !== 'Enter' && event.key !== ' ') return
  // 焦点在区域里的链接、按钮上时由它们自己处理
  if (event.target !== event.currentTarget) return
  event.preventDefault()
  // 不让卡片、弹窗把这次按键再当成自己的快捷键处理一遍
  event.stopPropagation()
  event.currentTarget.click()
}

/**
 * 一个组件位
 * @param {{ item: Record<string, any>, index: number, ctx?: object, clickable?: boolean, rowClickable?: boolean }} props
 * item 是展开模板后的组件属性；index 是它在所属视图 children 里的位置（宿主靠它找到要执行的动作）；
 * clickable 为真时包成可点击区域：role="button"、能用 Tab 聚焦、回车 / 空格触发。
 * rowClickable 为真时列表的每一行是独立的点击目标（见 isRowClickable），两者可以同时为真。
 * 区域自己不带点击回调，只标出位置（data-act / data-index）：动作由宿主按位置找到并执行，页面不执行规格里写的任何内容
 */
export function WidgetSlot ({ item, index, ctx, clickable = false, rowClickable = false }) {
  const Widget = resolveWidget(item.type)
  const widget = <Widget item={item} ctx={ctx} index={index} rowClickable={rowClickable} />
  // <table> 自己不能滚动，外面包一层：行数多时在卡片里滚的是它
  const body = item.type === 'table' ? <div className='mc-tblw'>{widget}</div> : widget
  if (!clickable) return body
  return (
    <div className={GROW_TYPES.includes(item.type) ? 'mc-wact grow' : 'mc-wact'} role='button' tabIndex={0} data-act='widget' data-index={index} onKeyDown={onActKey}>
      {body}
    </div>
  )
}
