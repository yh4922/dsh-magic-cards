/*
 * @Description: 卡片的展示模型（纯函数）：模板展开、状态标记、类名与网格定位样式、点击动作的去向与宿主返回结果的处理决策
 * @Author: Yohann
 * @Date: 2026-12-24 16:15:00
 * @FilePath: /src/client/board/model.js
 */
import { COLORS, SKINS } from '../../shared/spec.js'
import { renderDeep } from '../../shared/template.js'
import { safeHref, toText, toTime } from '../widgets/calc.js'
import { imageSlides } from '../widgets/imageModel.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 数据里常见的链接字段名，详情抽屉的「打开链接」按这个顺序找 */
const LINK_KEYS = ['url', 'link', 'href']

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
 * 展开卡片里每个组件的模板，得到可以直接交给组件渲染的属性。
 * 这是页面上唯一一处把数据展开进组件属性的地方，图片要显示哪些地址也在这里定下来（slides / blocked）：
 * 远程图片能不能加载取决于规格原文里地址是怎么来的，展开之后就看不出哪一段是数据拼进去的了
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
    // 放在展开之后覆盖：规格里自己写的 slides / blocked 不作数
    if (child.type === 'image') Object.assign(rendered, imageSlides(child, rendered))
    // type 不参与模板：组件类型必须是规格里写死的，不能由数据决定
    return { ...rendered, type: child.type }
  })
}

/**
 * 一个数据源最近一次运行的结论。判定顺序有讲究：待授权、待填密钥、不可用、已跳过在宿主那边都带着 ok: false，
 * 但它们不是「失败」——没有真的去抓，上次成功的数据还留着；待授权与待填密钥等的是用户，不是数据源出了错
 * @param {unknown} last runtime.status[数据源id]
 * @returns {'never' | 'pending' | 'secret' | 'unavailable' | 'skipped' | 'err' | 'ok'} never 表示还没有运行记录；secret 表示引用的密钥还没填
 */
export function statusKind (last) {
  if (!isObject(last)) return 'never'
  if (last.pending === true) return 'pending'
  if (typeof last.needsSecret === 'string' && last.needsSecret !== '') return 'secret'
  if (last.unavailable === true) return 'unavailable'
  if (last.skipped === true) return 'skipped'
  return last.ok === false ? 'err' : 'ok'
}

/**
 * 这张卡片上因为密钥没填而停着的数据源缺的是哪些密钥
 * @param {any} runtime
 * @returns {Array<{ key: string, reason: string }>} key 是参数键，reason 是宿主给的原因；按数据源的顺序、同一个密钥只列一次
 */
export function secretNeeds (runtime) {
  const status = isObject(runtime?.status) ? runtime.status : {}
  const filled = isObject(runtime?.secrets) ? runtime.secrets : {}
  const needs = []
  for (const sourceId of Object.keys(status)) {
    if (statusKind(status[sourceId]) !== 'secret') continue
    const key = status[sourceId].needsSecret
    // 密钥刚填好、数据源还没重跑出结果的那一小段：状态还是旧的，但已经没有东西要用户填了
    if (filled[key] === true || needs.some(item => item.key === key)) continue
    needs.push({ key, reason: toText(status[sourceId].error) })
  }
  return needs
}

/**
 * 各数据源里处于某种结论的那些，把原因收在一起（卡片上悬停可见）
 * @param {any} runtime
 * @param {'skipped' | 'unavailable'} kind
 * @returns {string[]} 原因文字，去重；没有这种状态的数据源时为空数组
 */
export function statusReasons (runtime, kind) {
  const status = isObject(runtime?.status) ? runtime.status : {}
  const reasons = []
  for (const key of Object.keys(status)) {
    if (statusKind(status[key]) !== kind) continue
    const reason = toText(status[key].error)
    if (!reasons.includes(reason)) reasons.push(reason)
  }
  return reasons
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
    // 等着授权、等着填密钥、被跳过、不可用的数据源都不算「异常」：卡片上各有各的标记，不该变红
    if (statusKind(status[key]) === 'err') count++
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
 * @returns {{ skin: string, color: string, showTitle: boolean, hidden: boolean, pending: boolean, needsSecret: string | null, secretReason: string, alerts: number, ai: boolean, skipped: string | null, unavailable: string | null }}
 * skipped / unavailable 是原因文字（可能是空串），没有这种状态时为 null；
 * needsSecret 是还没填的密钥参数键（有好几个时取第一个，填完一个再提示下一个），secretReason 是宿主给的原因，都填了时为 null 与空串
 */
export function cardFlags (card, runtime, children) {
  const hidden = card?.hidden === true
  const skipped = hidden ? [] : statusReasons(runtime, 'skipped')
  const unavailable = hidden ? [] : statusReasons(runtime, 'unavailable')
  // 隐藏的卡片不刷新，缺不缺密钥都不提示
  const secret = hidden ? null : (secretNeeds(runtime)[0] ?? null)
  return {
    skin: SKINS.includes(card?.skin) ? card.skin : 'plain',
    color: COLORS.includes(card?.color) ? card.color : 'c1',
    showTitle: card?.showTitle !== false,
    hidden,
    pending: Array.isArray(runtime?.pendingAuth) && runtime.pendingAuth.length > 0,
    needsSecret: secret ? secret.key : null,
    secretReason: secret ? secret.reason : '',
    // 隐藏的卡片已停止刷新和告警，不再用红框提示
    alerts: hidden ? 0 : countAlerts(children, runtime),
    ai: hasAiSource(card),
    skipped: skipped.length > 0 ? skipped.filter(Boolean).join('；') : null,
    unavailable: unavailable.length > 0 ? unavailable.filter(Boolean).join('；') : null
  }
}

/**
 * 这张卡片有没有 AI 刷新的数据源（每次刷新消耗模型额度，手动刷新前要确认）
 * @param {any} card
 * @returns {boolean}
 */
export function hasAiSource (card) {
  return Array.isArray(card?.sources) && card.sources.some(source => isObject(source) && source.type === 'ai')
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

/**
 * 点击卡片时要做什么。打开详情不必问宿主；其余动作一律交给宿主的点击接口，由它执行或告诉页面怎么执行
 * @param {any} card
 * @param {any} runtime
 * @returns {{ type: 'detail' } | { type: 'link', url: string | null } | { type: 'remote', name: string }}
 * link 的 url 是页面自己展开模板得到的（只放行 http / https，不合法时为 null），只在宿主的点击接口不可用时兜底用
 */
export function clickAction (card, runtime) {
  const action = isObject(card?.onClick) ? card.onClick : { type: 'detail' }
  if (action.type === 'detail' || action.type === undefined) return { type: 'detail' }
  if (action.type === 'link') return { type: 'link', url: safeHref(renderDeep(action.url, cardScope(card, runtime))) }
  return { type: 'remote', name: String(action.type) }
}

/**
 * 宿主的点击 / 执行动作接口返回之后，页面该做什么（纯函数）
 * @param {unknown} result POST /cards/:id/click 或 /actions/run 的结果
 * @returns {{ do: 'detail' } | { do: 'link', url: string, target: 'browser' | 'sidebar' } | { do: 'auth', message: string } | { do: 'session', session: object, message: string } | { do: 'result', ok: boolean, message: string } | { do: 'invalid', reason: 'link' | 'shape' }}
 * detail / link 由页面执行；auth 表示这个动作还没授权，要打开授权对话框；
 * session 表示宿主为这次动作开了会话，页面要跳过去（或把没发出去的首条消息交到用户手里）；result 是宿主已经执行完的结果；
 * invalid 表示返回的内容用不了（链接不是 http / https，或结构不认识）
 */
export function clickOutcome (result) {
  if (!isObject(result)) return { do: 'invalid', reason: 'shape' }
  const message = typeof result.message === 'string' ? result.message : ''
  // 待授权优先于其他字段：没授权的动作不该在页面上被执行
  if (result.pending === true) return { do: 'auth', message }
  if (isObject(result.client)) {
    if (result.client.type === 'detail') return { do: 'detail' }
    if (result.client.type === 'link') {
      // 地址来自卡片规格与抓取到的数据，只放行 http / https
      const url = safeHref(result.client.url)
      if (!url) return { do: 'invalid', reason: 'link' }
      return { do: 'link', url, target: result.client.target === 'sidebar' ? 'sidebar' : 'browser' }
    }
    return { do: 'invalid', reason: 'shape' }
  }
  if (isObject(result.session)) return { do: 'session', session: result.session, message }
  if (typeof result.ok === 'boolean') return { do: 'result', ok: result.ok, message }
  return { do: 'invalid', reason: 'shape' }
}

/**
 * 这张卡片有没有可以打开的链接：先看点击动作，再看各数据源数据里的 url / link / href 字段
 * @param {any} card
 * @param {any} runtime
 * @returns {string | null}
 */
export function cardLink (card, runtime) {
  const action = clickAction(card, runtime)
  if (action.type === 'link' && action.url) return action.url
  const data = isObject(runtime?.data) ? runtime.data : {}
  for (const sourceId of Object.keys(data)) {
    const value = data[sourceId]
    if (!isObject(value)) continue
    for (const key of LINK_KEYS) {
      const href = safeHref(value[key])
      if (href) return href
    }
  }
  return null
}
