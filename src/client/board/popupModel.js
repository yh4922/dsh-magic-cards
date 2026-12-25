/*
 * @Description: 卡片自定义弹窗的纯函数：从规格里取弹窗、尺寸、组件动作的位置（正文与弹窗两种前缀）与按位置找动作、弹窗该不该继续开着、弹窗所属卡片并入可见卡片上报
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /src/client/board/popupModel.js
 */
import { POPUPS_MAX } from '../../shared/limits.js'
import { POPUP_ID_RE, POPUP_SIZES } from '../../shared/spec.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 卡片正文里组件动作的位置前缀 */
export const VIEW_BASE = 'view'

/** 三档尺寸的宽度（像素），与样式表里 .mc-popup.sm / .md / .lg 一致（测试里有对照）；实际宽度不超过容器的 92% */
export const POPUP_WIDTHS = Object.freeze({ sm: 420, md: 640, lg: 920 })
/** 弹窗最多占容器宽、高的百分比，与样式表一致 */
export const POPUP_MAX_PERCENT = Object.freeze({ width: 92, height: 86 })

/**
 * 弹窗的尺寸档
 * @param {unknown} size
 * @returns {'sm' | 'md' | 'lg'} 不认识的取值按中等
 */
export function popupSize (size) {
  return POPUP_SIZES.includes(size) ? size : 'md'
}

/**
 * 这张卡片的弹窗。规格是 AI 写的、不可信：id 写法不合格的、重复的、超出数量上限的都不要，页面上其余地方只认这份清单
 * @param {any} card
 * @returns {Array<{ id: string, title: unknown, size: 'sm' | 'md' | 'lg', view: Record<string, any> }>}
 * title 是规格原文（可能带模板，也可能不是字符串）；view 缺了或不是对象时给一个空的 stack
 */
export function cardPopups (card) {
  const out = []
  for (const raw of Array.isArray(card?.popups) ? card.popups : []) {
    if (out.length >= POPUPS_MAX) break
    if (!isObject(raw) || typeof raw.id !== 'string' || !POPUP_ID_RE.test(raw.id) || out.some(item => item.id === raw.id)) continue
    out.push({ id: raw.id, title: raw.title, size: popupSize(raw.size), view: isObject(raw.view) ? raw.view : { type: 'stack', children: [] } })
  }
  return out
}

/**
 * 这张卡片现有弹窗的 id
 * @param {any} card
 * @returns {string[]}
 */
export function popupIds (card) {
  return cardPopups(card).map(popup => popup.id)
}

/**
 * 按 id 找弹窗
 * @param {any} card
 * @param {unknown} id
 * @returns {ReturnType<typeof cardPopups>[number] | null}
 */
export function findPopup (card, id) {
  if (typeof id !== 'string') return null
  return cardPopups(card).find(popup => popup.id === id) ?? null
}

/**
 * 弹窗的称呼：规格里写了标题就用标题（原文，不展开模板），否则用 id。授权说明、设置抽屉里的列表都用它
 * @param {{ id: string, title?: unknown } | null | undefined} popup
 * @returns {string}
 */
export function popupName (popup) {
  if (!popup) return ''
  return typeof popup.title === 'string' && popup.title.trim() !== '' ? popup.title.trim() : popup.id
}

/**
 * 弹窗视图在规格里的位置：弹窗的自定义 HTML 按这个位置单独授权，弹窗里组件动作的位置也以它为前缀
 * @param {string} id 弹窗 id
 * @returns {string}
 */
export function popupBase (id) {
  return `popups.${id}.view`
}

/**
 * 一个组件的点击动作在规格里的位置。宿主按这个位置找到动作并执行，页面不把动作内容发过去
 * @param {string} base VIEW_BASE（卡片正文）或 popupBase(id)（弹窗）
 * @param {number} index 组件在 children 里的下标
 * @returns {string}
 */
export function widgetWhere (base, index) {
  return `${base}.children.${index}.action`
}

/**
 * 一个组件的行级动作（feed 的 rowAction）在规格里的位置。点的是哪一行另外用行的 id 告诉宿主
 * @param {string} base VIEW_BASE（卡片正文）或 popupBase(id)（弹窗）
 * @param {number} index 组件在 children 里的下标
 * @returns {string}
 */
export function rowWhere (base, index) {
  return `${base}.children.${index}.rowAction`
}

const WIDGET_WHERE_RE = /^(?:view|popups\.([a-z][a-z0-9_-]{0,31})\.view)\.children\.(\d+)\.(action|rowAction)$/

/**
 * 把组件动作的位置拆开
 * @param {unknown} where
 * @returns {{ popupId: string | null, index: number, row?: true } | null} popupId 为 null 表示卡片正文；row 为真表示行级动作；不是组件动作的位置时返回 null
 */
export function parseWidgetWhere (where) {
  const match = typeof where === 'string' ? WIDGET_WHERE_RE.exec(where) : null
  if (!match) return null
  const at = { popupId: match[1] ?? null, index: Number(match[2]) }
  return match[3] === 'rowAction' ? { ...at, row: true } : at
}

/**
 * 按位置找到规格里的那个组件和它的动作
 * @param {any} card
 * @param {unknown} where widgetWhere / rowWhere 给出的位置
 * @returns {{ child: Record<string, any>, action: Record<string, any> | null } | null} 位置不对、弹窗或组件不存在时返回 null
 */
export function actionAt (card, where) {
  const at = parseWidgetWhere(where)
  if (!at) return null
  const view = at.popupId === null ? card?.view : findPopup(card, at.popupId)?.view
  const child = isObject(view) && view.type === 'stack' && Array.isArray(view.children) ? view.children[at.index] : null
  if (!isObject(child)) return null
  const action = at.row === true ? child.rowAction : child.action
  return { child, action: isObject(action) ? action : null }
}

/**
 * 弹窗要不要占满允许的高度：自定义内容（iframe 没有自己的高度）和带图片的弹窗（图片撑满内容区）占满，其余随内容走
 * @param {{ view: any } | null | undefined} popup
 * @returns {boolean}
 */
export function popupFill (popup) {
  const view = popup?.view
  if (!isObject(view)) return false
  if (view.type === 'html') return true
  return Array.isArray(view.children) && view.children.some(child => isObject(child) && child.type === 'image')
}

/**
 * 弹窗还该不该开着：卡片被删除、被隐藏，或它的 popups 里不再有这个 id 时自动关闭
 * @param {{ card: any } | null | undefined} entry 仓库里这张卡片的条目
 * @param {unknown} popupId
 * @returns {boolean}
 */
export function popupAlive (entry, popupId) {
  if (!entry || !isObject(entry.card) || entry.card.hidden === true) return false
  return findPopup(entry.card, popupId) !== null
}

/**
 * 弹窗开着时要并入「可见卡片」上报的卡片：弹窗所属的那一张。
 * 它在看板上可能已经滚出视口，不并进来宿主就不再给它推数据，弹窗里的内容会停更
 * @param {{ kind?: string, id?: unknown } | null | undefined} overlay 当前打开的浮层
 * @returns {string[] | null} 没有开着弹窗时为 null
 */
export function popupViewIds (overlay) {
  return overlay?.kind === 'popup' && typeof overlay.id === 'string' && overlay.id !== '' ? [overlay.id] : null
}
