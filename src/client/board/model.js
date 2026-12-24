/*
 * @Description: 卡片的展示模型（纯函数）：模板展开、状态标记、类名与网格定位样式
 * @Author: Yohann
 * @Date: 2026-12-24 16:15:00
 * @FilePath: /src/client/board/model.js
 */
import { COLORS, SKINS } from '../../shared/spec.js'
import { renderDeep } from '../../shared/template.js'
import { toTime } from '../widgets/calc.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * 模板作用域：各数据源的最新数据按数据源 id 平铺，外加卡片参数
 * @param {any} card
 * @param {any} runtime
 * @returns {Record<string, unknown>}
 */
export function cardScope (card, runtime) {
  const data = isObject(runtime?.data) ? runtime.data : {}
  const values = isObject(card?.params?.values) ? card.params.values : {}
  // params 放在后面：数据源 id 不允许叫 params，这里再兜一层，保证参数不会被数据覆盖
  return { ...data, params: values }
}

/**
 * 展开卡片里每个组件的模板，得到可以直接交给组件渲染的属性
 * @param {any} card
 * @param {any} runtime
 * @returns {Array<Record<string, any>>} 不是 stack 视图时返回空数组；不是对象的子项保留为 { type: undefined } 交给「不支持的组件」处理
 */
export function renderChildren (card, runtime) {
  const view = card?.view
  if (!isObject(view) || view.type !== 'stack' || !Array.isArray(view.children)) return []
  const scope = cardScope(card, runtime)
  return view.children.map(child => {
    if (!isObject(child)) return { type: undefined }
    const rendered = renderDeep(child, scope)
    // type 不参与模板：组件类型必须是规格里写死的，不能由数据决定
    return { ...rendered, type: child.type }
  })
}

/**
 * 需要在卡片上提示的异常数：状态列表里标为异常的项，加上最近一次抓取失败的数据源
 * @param {Array<Record<string, any>>} children renderChildren 的结果
 * @param {any} runtime
 * @returns {number}
 */
export function countAlerts (children, runtime) {
  let count = 0
  for (const child of children) {
    if (child.type !== 'status' && child.type !== 'uptime') continue
    for (const item of Array.isArray(child.items) ? child.items : []) {
      if (isObject(item) && item.state === 'err') count++
    }
  }
  const status = isObject(runtime?.status) ? runtime.status : {}
  for (const key of Object.keys(status)) {
    if (isObject(status[key]) && status[key].ok === false) count++
  }
  return count
}

/**
 * 最近一次数据更新的时刻
 * @param {any} runtime
 * @returns {number | null} 毫秒时间戳；没有任何数据源状态时返回 null
 */
export function latestAt (runtime) {
  const status = isObject(runtime?.status) ? runtime.status : {}
  let latest = null
  for (const key of Object.keys(status)) {
    const stamp = toTime(status[key]?.at)
    if (stamp !== null && (latest === null || stamp > latest)) latest = stamp
  }
  return latest
}

/**
 * 卡片的状态标记
 * @param {any} card
 * @param {any} runtime
 * @param {Array<Record<string, any>>} children
 * @returns {{ skin: string, color: string, showTitle: boolean, hidden: boolean, pending: boolean, alerts: number, ai: boolean }}
 */
export function cardFlags (card, runtime, children) {
  const hidden = card?.hidden === true
  return {
    skin: SKINS.includes(card?.skin) ? card.skin : 'plain',
    color: COLORS.includes(card?.color) ? card.color : 'c1',
    showTitle: card?.showTitle !== false,
    hidden,
    pending: Array.isArray(runtime?.pendingAuth) && runtime.pendingAuth.length > 0,
    // 隐藏的卡片已停止刷新和告警，不再用红框提示
    alerts: hidden ? 0 : countAlerts(children, runtime),
    ai: Array.isArray(card?.sources) && card.sources.some(source => isObject(source) && source.type === 'ai')
  }
}

/**
 * 卡片根节点的类名：外观（sk-*）、无标题栏（no-h）、异常 / 待授权 / 已隐藏
 * @param {ReturnType<typeof cardFlags>} flags
 * @returns {string}
 */
export function cardClassName (flags) {
  const classes = ['mc-card']
  if (flags.skin !== 'plain') classes.push(`sk-${flags.skin}`)
  if (!flags.showTitle) classes.push('no-h')
  if (flags.alerts > 0) classes.push('is-alert')
  if (flags.pending) classes.push('is-pending')
  if (flags.hidden) classes.push('is-off')
  return classes.join(' ')
}

/**
 * 卡片根节点的内联样式：网格定位变量与主题色。
 * 默认外观把主题色给 --k（图表颜色）；浅色底与纯色把它给 --sk（底色），图表色由样式表从 --sk 推出或固定为白色，
 * 所以这两种外观不能再内联 --k，否则会盖掉样式表里的设置。
 * @param {ReturnType<typeof cardFlags>} flags
 * @param {{ x: number, y: number, w: number, h: number }} layout
 * @returns {Record<string, string | number>}
 */
export function cardStyle (flags, layout) {
  const style = { '--x': layout.x, '--y': layout.y, '--w': layout.w, '--h': layout.h }
  const index = flags.color.slice(1)
  if (flags.skin === 'plain') style['--k'] = `var(--mc-c${index})`
  else if (flags.skin === 'tint') style['--sk'] = `var(--mc-c${index})`
  else if (flags.skin === 'solid') style['--sk'] = `var(--mc-s${index})`
  return style
}
