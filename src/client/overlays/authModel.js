/*
 * @Description: 授权的数据整理（纯函数）：待授权 / 已授权项（含密钥的使用位置、浏览器抓取的站点、弹窗里的动作与自定义内容）的可读说明、对话框里的勾选与提交体、按位置查授权状态
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/client/overlays/authModel.js
 */
import { BROWSER_KIND, browserTarget, browserUseText, SECRET_KIND, SECRET_LOCAL_TARGET } from '../../shared/spec.js'
import { findPopup } from '../board/popupModel.js'
import { t } from '../i18n.js'
import { toText } from '../widgets/calc.js'
import { describeSchedule, durationText } from './detailModel.js'

/**
 * 授权的种类。secret 是「把已填的密钥用到某个目标」：密钥填好之后规格改了、多出新的目标时，要用户再确认一次才会带着密钥发出去；
 * browser 是「用浏览器抓取某个站点」：抓取用的是用户在 EGO 浏览器里的登录状态，按站点（源）逐个确认
 */
export const AUTH_KINDS = Object.freeze(['command', 'file', 'webhook', 'email', 'html', SECRET_KIND, BROWSER_KIND])
/** 自定义 HTML 视图在授权项里的位置 */
export const HTML_WHERE = 'view'
/** 需要人工授权才会执行的动作类型 */
export const AUTH_ACTION_TYPES = Object.freeze(['webhook', 'email', 'command'])

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' ? value : '')
/** 授权对话框里请求头、请求体最多显示这么长：完整内容在规格里，这里只是让用户知道这次请求还带着什么 */
const REQUEST_DETAIL_MAX = 600
/** 会带着密钥发请求的类型里，请求体确实会发出去的那几种（html / rss 只发 GET） */
const BODY_TYPES = ['http', 'webhook']

/** 截短要显示的文本 */
const clipText = value => (value.length > REQUEST_DETAIL_MAX ? `${value.slice(0, REQUEST_DETAIL_MAX)}…` : value)

/**
 * 一次请求里除了方法与地址之外还带着什么：请求头（一行一个）与请求体。
 * 密钥使用的确认范围包括它们（宿主的指纹对整个请求计算），所以在确认对话框里一并摆出来
 * @param {any} target 数据源的 config 或 webhook 动作
 * @param {string} type 数据源或动作的类型
 * @returns {Array<{ label: string, text: string, mono: boolean }>}
 */
function requestDetails (target, type) {
  const rows = []
  if (!isObject(target)) return rows
  if (isObject(target.headers) && Object.keys(target.headers).length > 0) {
    rows.push({ label: t('authHeaders'), text: clipText(Object.keys(target.headers).map(name => `${name}: ${toText(target.headers[name])}`).join('\n')), mono: true })
  }
  const body = target.body
  if (BODY_TYPES.includes(type) && body !== undefined && body !== null && body !== '') {
    let shown = ''
    try { shown = typeof body === 'string' ? body : (JSON.stringify(body) ?? '') } catch {}
    if (shown) rows.push({ label: t('authBody'), text: clipText(shown), mono: true })
  }
  return rows
}

/**
 * 把宿主给的一项授权内容整理成固定形状
 * @param {unknown} raw
 * @returns {{ kind: string, where: string, value: string, fingerprint: string, key?: string, target?: string } | null} 没有位置时返回 null。
 * key、target 只有密钥使用这一类才有：哪个密钥参数、用到哪个目标（源字符串，或表示本机命令的 'local-command'）；
 * 浏览器抓取这一类也带 target：要打开的站点（源字符串）
 */
export function normalizeAuthItem (raw) {
  if (!isObject(raw)) return null
  const where = text(raw.where)
  if (where === '') return null
  const item = { kind: AUTH_KINDS.includes(raw.kind) ? raw.kind : 'command', where, value: toText(raw.value), fingerprint: text(raw.fingerprint) }
  if (item.kind === SECRET_KIND) {
    item.key = text(raw.key)
    item.target = text(raw.target)
  }
  if (item.kind === BROWSER_KIND) item.target = text(raw.target)
  return item
}

/**
 * 这张卡片待授权的内容
 * @param {any} runtime
 * @returns {Array<{ kind: string, where: string, value: string, fingerprint: string }>}
 */
export function pendingItems (runtime) {
  return (Array.isArray(runtime?.pendingAuth) ? runtime.pendingAuth : []).map(normalizeAuthItem).filter(Boolean)
}

/**
 * 这张卡片已授权的内容，以宿主给的 authorized 为准。
 * 宿主没给（版本较旧）时不去推算：「不在待授权里」不等于「已授权」，没有依据就不显示「已授权」
 * @param {any} runtime
 * @returns {Array<{ kind: string, where: string, value: string, fingerprint: string }>}
 */
export function grantedItems (runtime) {
  return (Array.isArray(runtime?.authorized) ? runtime.authorized : []).map(normalizeAuthItem).filter(Boolean)
}

/**
 * 按位置查授权状态，设置与详情抽屉用它在数据源、动作旁边标「待授权」或给出「撤销授权」。
 * 同一个位置上可能有不止一项：这个位置自己的授权（命令、Webhook 地址……），外加若干项密钥使用。
 * 只要其中有一项待授权，这个位置就是待授权；标记指向的那一项优先取位置自己的授权，没有才取密钥使用
 * @param {any} runtime
 * @returns {Map<string, { state: 'pending' | 'granted', item: { kind: string, where: string, value: string, fingerprint: string } }>}
 */
export function authByWhere (runtime) {
  const map = new Map()
  /** 位置自己的授权排在密钥使用前面，其余保持宿主给的顺序 */
  const ordered = items => [...items.filter(item => item.kind !== SECRET_KIND), ...items.filter(item => item.kind === SECRET_KIND)]
  const put = (state, item) => {
    // 同一种状态里先到的留下（已经排过序）
    if (map.get(item.where)?.state !== state) map.set(item.where, { state, item })
  }
  for (const item of ordered(grantedItems(runtime))) put('granted', item)
  // 待授权的后写：同一位置两边都有时（内容刚改过，或另有密钥使用等着确认）以待授权为准
  for (const item of ordered(pendingItems(runtime))) put('pending', item)
  return map
}

/**
 * 某个位置上的自定义内容有没有被用户授权。没授权就不创建沙箱 iframe，也不往里送数据。
 * 只认宿主明确列在 authorized 里的那一项：字段缺失（宿主版本较旧、接口不可用）、同一位置又出现在待授权里（内容刚变）、
 * 授权的原文和现在的 html 对不上，都按未授权处理。卡片正文与各个弹窗的自定义内容各自授权，互不代替
 * @param {any} runtime
 * @param {string} where 自定义内容的位置：HTML_WHERE（卡片正文）或 popups.<弹窗id>.view
 * @param {unknown} html 这个位置上现在的 html 原文
 * @returns {boolean}
 */
export function isHtmlGrantedAt (runtime, where, html) {
  if (typeof html !== 'string' || typeof where !== 'string' || where === '') return false
  if (pendingItems(runtime).some(item => item.where === where)) return false
  return grantedItems(runtime).some(item => item.kind === 'html' && item.where === where && (item.value === '' || item.value === html))
}

/**
 * 这张卡片正文的自定义内容有没有被用户授权
 * @param {any} card
 * @param {any} runtime
 * @returns {boolean}
 */
export function isHtmlGranted (card, runtime) {
  return isHtmlGrantedAt(runtime, HTML_WHERE, card?.view?.html)
}

/**
 * 位置拆开：是哪个数据源、哪条规则的第几个动作、点击事件、卡片上的哪个组件，还是哪个弹窗（它的内容，或里面的哪个组件）
 * @param {string} where 如 sources.main、onClick、rules.r1.actions.0、view.children.2.action、popups.gallery.view、popups.gallery.view.children.0.action
 * @returns {{ scope: 'source', sourceId: string } | { scope: 'click' } | { scope: 'view' } | { scope: 'rule', ruleId: string, index: number } | { scope: 'button', index: number } | { scope: 'popupView', popupId: string } | { scope: 'popupWidget', popupId: string, index: number } | { scope: 'other' }}
 * button 是卡片正文里第 index 个组件上的点击动作（任何组件都可以带动作，名字沿用早先只有按钮能带动作时的叫法）
 */
export function parseWhere (where) {
  const raw = text(where)
  if (raw === 'onClick') return { scope: 'click' }
  if (raw === HTML_WHERE) return { scope: 'view' }
  const source = /^sources\.(.+)$/.exec(raw)
  if (source) return { scope: 'source', sourceId: source[1] }
  const rule = /^rules\.(.+)\.actions\.(\d+)$/.exec(raw)
  if (rule) return { scope: 'rule', ruleId: rule[1], index: Number(rule[2]) }
  const button = /^view\.children\.(\d+)\.action$/.exec(raw)
  if (button) return { scope: 'button', index: Number(button[1]) }
  const popup = /^popups\.([^.]+)\.view(?:\.children\.(\d+)\.action)?$/.exec(raw)
  if (popup) return popup[2] === undefined ? { scope: 'popupView', popupId: popup[1] } : { scope: 'popupWidget', popupId: popup[1], index: Number(popup[2]) }
  return { scope: 'other' }
}

/** 组件类型的名称；不认识的类型原样显示 */
function widgetName (type) {
  const key = `widget_${toText(type)}`
  return t(key) === key ? toText(type) : t(key)
}

/**
 * 弹窗位置说明后面补的那一句标题。弹窗在说明里一律用 id 称呼：标题是卡片作者写的，
 * 取名「卡片正文」就会让「弹窗「卡片正文」的内容」读起来像是在授权卡片正文；所以标题只作补充，并明说它是弹窗的标题
 * @param {any} card
 * @param {string} popupId
 * @returns {string} 没有标题、标题就是 id、弹窗已被删时为空串
 */
function popupTitleNote (card, popupId) {
  const title = findPopup(card, popupId)?.title
  const shown = typeof title === 'string' ? title.trim() : ''
  return shown !== '' && shown !== popupId ? t('wherePopupTitle', { title: shown }) : ''
}

/**
 * 位置的可读说明：哪个数据源、第几条规则的第几个动作、点击卡片时、卡片上的哪个按钮或第几个组件、哪个弹窗的内容或它里面第几个组件
 * @param {string} where
 * @param {any} card
 * @returns {string}
 */
export function describeWhere (where, card) {
  const at = parseWhere(where)
  if (at.scope === 'click') return t('whereClick')
  if (at.scope === 'view') return t('whereView')
  if (at.scope === 'source') return t('whereSource', { id: at.sourceId })
  if (at.scope === 'rule') {
    const rules = Array.isArray(card?.rules) ? card.rules : []
    const order = rules.findIndex(rule => isObject(rule) && rule.id === at.ruleId)
    // 规则在列表里找得到时说「第几条」，找不到（数字下标、规则已被删）时只能报出标识
    return order === -1
      ? t('whereRuleId', { id: at.ruleId, m: at.index + 1 })
      : t('whereRule', { n: order + 1, m: at.index + 1 })
  }
  if (at.scope === 'button') {
    const child = Array.isArray(card?.view?.children) ? card.view.children[at.index] : null
    // 按钮沿用原来的说法（有文字就报文字）；别的组件报第几个、是什么类型。规格里找不到这个组件时也按原来的说法兜底
    if (!isObject(child) || child.type === 'button' || child.type === undefined) {
      const label = isObject(child) ? toText(child.label) : ''
      return label ? t('whereButton', { label }) : t('whereButtonN', { n: at.index + 1 })
    }
    return t('whereWidget', { n: at.index + 1, type: widgetName(child.type) })
  }
  if (at.scope === 'popupView') return t('wherePopupView', { name: at.popupId }) + popupTitleNote(card, at.popupId)
  if (at.scope === 'popupWidget') return t('wherePopupWidget', { name: at.popupId, n: at.index + 1 }) + popupTitleNote(card, at.popupId)
  return text(where)
}

/**
 * 这张卡片上抓取某个站点的全部 browser 数据源。浏览器抓取的授权按站点合并（宿主的条目只带第一个数据源的位置），
 * 授权实际覆盖的是这里列出的全部；站点的算法与宿主用的是同一个函数（shared/spec.js 的 browserTarget）
 * @param {any} card
 * @param {string} target 站点（源字符串）
 * @returns {any[]} 规格里的数据源对象，按规格里的顺序
 */
function browserSourcesAt (card, target) {
  if (target === '') return []
  const params = isObject(card?.params) ? card.params.values : undefined
  return (Array.isArray(card?.sources) ? card.sources : []).filter(source => {
    if (!isObject(source) || source.type !== BROWSER_KIND) return false
    try { return browserTarget(source.config, params) === target } catch { return false }
  })
}

/**
 * 规格里这个位置上的对象（数据源或动作），用来补充工作目录、执行计划、超时这些说明
 * @param {string} where
 * @param {any} card
 * @returns {{ source?: any, action?: any }}
 */
export function specAt (where, card) {
  const at = parseWhere(where)
  if (at.scope === 'click') return { action: isObject(card?.onClick) ? card.onClick : undefined }
  if (at.scope === 'source') {
    const sources = Array.isArray(card?.sources) ? card.sources : []
    return { source: sources.find(source => isObject(source) && source.id === at.sourceId) }
  }
  if (at.scope === 'rule') {
    const rule = (Array.isArray(card?.rules) ? card.rules : []).find(item => isObject(item) && item.id === at.ruleId)
    const action = Array.isArray(rule?.actions) ? rule.actions[at.index] : undefined
    return { action: isObject(action) ? action : undefined }
  }
  if (at.scope === 'button') {
    const child = Array.isArray(card?.view?.children) ? card.view.children[at.index] : null
    return { action: isObject(child?.action) ? child.action : undefined }
  }
  if (at.scope === 'popupWidget') {
    const children = findPopup(card, at.popupId)?.view?.children
    const child = Array.isArray(children) ? children[at.index] : null
    return { action: isObject(child?.action) ? child.action : undefined }
  }
  return {}
}

/**
 * 授权对话框里的一项：类型、位置说明、完整内容，以及从规格里补充的几行说明
 * @param {{ kind: string, where: string, value: string, fingerprint: string }} item
 * @param {any} card
 * @returns {{ key: string, kind: string, kindText: string, where: string, whereText: string, value: string, fingerprint: string, danger: boolean, risk: string | null, insecure: boolean, details: Array<{ label: string, text: string, mono?: boolean }> }}
 * danger 为真的（本机命令）类型标签用红色；risk 是要醒目写出来的说明的文案键（本机命令、自定义内容、密钥使用、浏览器抓取才有）；
 * insecure 表示密钥要用到的目标是 http（不加密），对话框里另给一条醒目的提示。
 * 浏览器抓取的条目按站点合并：whereText 与 details 列出这张卡片上抓取该站点的全部数据源，value 由 target 生成——
 * 用户确认的是 target 这个站点，显示的就必须是它，不照抄宿主另给的那句文本
 */
export function authView (item, card) {
  const { source, action } = specAt(item.where, card)
  const details = []
  const site = item.kind === BROWSER_KIND ? text(item.target) : ''
  const scraping = browserSourcesAt(card, site)
  if (item.kind === 'command') {
    const cwd = toText(source ? source.config?.cwd : action?.cwd)
    if (cwd) details.push({ label: t('authCwd'), text: cwd, mono: true })
    const timeoutMs = source ? source.config?.timeoutMs : action?.timeoutMs
    if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) details.push({ label: t('authTimeout'), text: t('authTimeoutText', { text: durationText(timeoutMs / 1000) }) })
    // 命令动作开了「从标准输入传数据」：命令会读到卡片数据，授权时要让用户知道
    if (action?.stdin === 'data') details.push({ label: t('authStdin'), text: t('authStdinData') })
  }
  // 密钥用在一次请求里：方法与地址在正文里，请求头与请求体也在确认范围内
  if (item.kind === SECRET_KIND && item.target !== SECRET_LOCAL_TARGET) {
    details.push(...requestDetails(source ? source.config : action, source ? source.type : action?.type))
  }
  // 同一站点有不止一个数据源在抓：各自的执行计划都摆出来，免得只看到第一个的计划就以为只授权了它
  if (scraping.length > 1) for (const each of scraping) details.push({ label: t('whereSource', { id: toText(each.id) }), text: describeSchedule(each.schedule) })
  else if (source) details.push({ label: t('authSchedule'), text: describeSchedule(source.schedule) })
  return {
    // 同一位置的内容改了之后指纹会变，用它做 key 才不会把旧的勾选状态带到新内容上
    key: item.fingerprint || `${item.where}:${item.value}`,
    kind: item.kind,
    kindText: t(`authKind_${item.kind}`),
    where: item.where,
    whereText: scraping.length > 1 ? t('whereBrowserSources', { ids: scraping.map(each => toText(each.id)).join(t('listSep')), n: scraping.length }) : describeWhere(item.where, card),
    value: site === '' ? item.value : browserUseText(site),
    fingerprint: item.fingerprint,
    danger: item.kind === 'command',
    risk: { command: 'authCommandRisk', html: 'authHtmlRisk', [SECRET_KIND]: 'authSecretRisk', [BROWSER_KIND]: 'authBrowserRisk' }[item.kind] ?? null,
    insecure: item.kind === SECRET_KIND && /^http:/i.test(text(item.target)),
    details
  }
}

/**
 * 授权对话框要列出的全部内容
 * @param {any} card
 * @param {any} runtime
 * @returns {ReturnType<typeof authView>[]}
 */
export function authViews (card, runtime) {
  return pendingItems(runtime).map(item => authView(item, card))
}

/**
 * 勾选 / 取消勾选一项
 * @param {string[]} checked 已勾选的 key
 * @param {string} key
 * @returns {string[]} 新数组
 */
export function toggleChecked (checked, key) {
  return checked.includes(key) ? checked.filter(item => item !== key) : [...checked, key]
}

/**
 * 授权对话框里那一个提交按钮的样子：按钮说的和它提交的始终是同一批内容。
 * 只有一项时没有勾选框，提交的就是眼前这一项；多项时提交勾选的那几项——
 * 全勾着才叫「全部授权」，取消过任何一项就改叫「授权所选（n）」，一项没勾则不能提交
 * @param {ReturnType<typeof authView>[]} views 对话框里列出的全部内容
 * @param {string[]} checked 勾选的 key
 * @returns {{ label: 'authOne' | 'authAll' | 'authSelected', n: number, disabled: boolean, keys: string[] }}
 * label 是文案键，n 是要提交的项数，keys 是要提交的那几项（交给 authorizeBody）
 */
export function authSubmitPlan (views, checked) {
  if (views.length <= 1) return { label: 'authOne', n: views.length, disabled: views.length === 0, keys: views.map(view => view.key) }
  const keys = views.filter(view => checked.includes(view.key)).map(view => view.key)
  return { label: keys.length === views.length ? 'authAll' : 'authSelected', n: keys.length, disabled: keys.length === 0, keys }
}

/**
 * 授权接口的提交体。只提交用户看到并且选中的那几项的指纹，从不提交笼统的「全部」：
 * 对话框开着的时候卡片被改了，新冒出来的内容用户没看过；用户取消勾选的内容更不能顺带授权掉
 * @param {ReturnType<typeof authView>[]} views 对话框里列出的全部内容
 * @param {string[]} checked 要提交的那几项的 key
 * @returns {{ fingerprints: string[] } | null} 没有可提交的内容、或其中有哪一项没有指纹（宿主版本较旧，没法逐项指认）时返回 null
 */
export function authorizeBody (views, checked) {
  const picked = Array.isArray(checked) ? views.filter(view => checked.includes(view.key)) : []
  if (picked.length === 0 || !picked.every(view => view.fingerprint)) return null
  return { fingerprints: picked.map(view => view.fingerprint) }
}

/**
 * 撤销授权的提交体：有指纹用指纹，没有就按位置
 * @param {{ where: string, fingerprint: string }} item
 * @returns {{ fingerprint: string } | { where: string }}
 */
export function revokeBody (item) {
  return item.fingerprint ? { fingerprint: item.fingerprint } : { where: item.where }
}

/**
 * 授权对话框的标题：只有一项时直接问这一类能力，多项时报数量
 * @param {ReturnType<typeof authView>[]} views
 * @param {string} title 卡片标题
 * @returns {string}
 */
export function authTitle (views, title) {
  if (views.length === 1) return t(`authAsk_${views[0].kind}`)
  return t('authAskMany', { title, n: views.length })
}
