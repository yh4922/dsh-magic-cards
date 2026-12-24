/*
 * @Description: 密钥的使用位置（纯函数）：以宿主给的密钥使用项为准列出每一处用法及其确认状态、算出填写密钥时要一并确认的指纹；页面自己从规格里推算的清单只用来提示不允许的位置与尚未保存的修改
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/client/overlays/secretModel.js
 */
import { pinnedOrigin, SECRET_FIELDS, SECRET_KIND, SECRET_LOCAL_TARGET, sensitiveItems } from '../../shared/spec.js'
import { collectRefs, expandParams } from '../../shared/template.js'
import { t } from '../i18n.js'
import { toText } from '../widgets/calc.js'
import { describeWhere, grantedItems, pendingItems } from './authModel.js'

/** 目标地址最多显示这么长：这里只是给人看的提示，完整内容在规格里 */
const TARGET_MAX = 80

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 类型的名称：数据源或动作；词条里没有的原样显示 */
function typeName (prefix, type) {
  const key = `${prefix}${type}`
  return t(key) === key ? String(type ?? '') : t(key)
}

/**
 * 页面自己从规格里推算的「这个密钥会被用在哪里」。凡是引用了 {{secret.键}} 的位置都列出来，口径与宿主一致（判断用的是同一份 shared/spec.js）：
 * 只有 http / html / rss 数据源与 webhook 动作的地址、请求头、请求体，以及 command 的命令文本里可以用密钥，
 * 目标是「协议 + 主机 + 端口」或本机命令；其余位置（旧数据里可能有）标成不允许，保存时宿主会拒绝。
 * 和宿主一样先展开参数再看：参数值也是规格的一部分。
 * 这份清单只用来给提示（不允许的位置、尚未保存的修改），不作为确认的依据：用户确认的是宿主列出的那些项（见 secretPlaces）
 * @param {any} card 卡片规格
 * @param {string} key 密钥参数的键
 * @returns {Array<{ where: string, whereText: string, kind: 'origin' | 'command' | 'dynamic' | 'other', target: string | null, text: string, insecure: boolean, forbidden: boolean, unpinned: boolean }>}
 * 没有任何地方引用时为空数组。target 与宿主授权项里的 target 是同一个写法（源字符串或 'local-command'），定不下来时为 null；
 * forbidden 表示这个位置（或其中某个字段）不允许使用密钥；unpinned 表示地址的协议、主机、端口不是写死的，目标定不下来
 */
export function secretUsages (card, key) {
  if (!isObject(card) || typeof key !== 'string' || key === '') return []
  const ref = `secret.${key}`
  const uses = node => collectRefs(node).some(path => path === ref || path.startsWith(`${ref}.`))
  const values = isObject(card.params?.values) ? card.params.values : {}
  const out = []
  /** 一处数据源配置或动作 */
  const site = (scope, type, target, where, typeText) => {
    if (!isObject(target)) return
    const expanded = expandParams(target, values)
    if (!isObject(expanded)) return
    const fields = Object.keys(expanded).filter(field => uses(expanded[field]))
    if (fields.length === 0) return
    const table = SECRET_FIELDS[scope]
    const allowed = typeof type === 'string' && Object.hasOwn(table, type) ? table[type] : []
    const base = { where, whereText: describeWhere(where, card), target: null, insecure: false, forbidden: fields.some(field => !allowed.includes(field)), unpinned: false }
    if (!fields.some(field => allowed.includes(field))) {
      // 整个位置都不允许用密钥：没有「目标」可言，只说它出现在哪一类东西里
      out.push({ ...base, kind: 'other', text: t('usageOther', { name: typeText }) })
    } else if (type === 'command') {
      out.push({ ...base, kind: 'command', target: SECRET_LOCAL_TARGET, text: t('usageCommand') })
    } else {
      const origin = pinnedOrigin(expanded.url)
      if (origin !== null) {
        out.push({ ...base, kind: 'origin', target: origin, text: t('usageSendTo', { target: origin }), insecure: origin.startsWith('http:') })
        return
      }
      // 地址的源取决于运行时才知道的值：把字面地址给出来。只有明写着不是 https 的协议才提示「未加密」，看不出协议的不乱说
      const url = toText(expanded.url).trim()
      const literal = url.length > TARGET_MAX ? `${url.slice(0, TARGET_MAX)}…` : url
      const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(literal)
      out.push({ ...base, kind: 'dynamic', text: t('usageSendToDynamic', { url: literal }), insecure: scheme !== null && scheme[1].toLowerCase() !== 'https', unpinned: true })
    }
  }
  const action = (where, item) => {
    if (isObject(item)) site('action', item.type, item, where, typeName('act_', item.type))
  }
  const sources = Array.isArray(card.sources) ? card.sources : []
  for (const source of sources) {
    if (isObject(source)) site('source', source.type, source.config, `sources.${source.id}`, typeName('srcType_', source.type))
  }
  action('onClick', card.onClick)
  const rules = Array.isArray(card.rules) ? card.rules : []
  for (const rule of rules) {
    if (!isObject(rule) || !Array.isArray(rule.actions)) continue
    rule.actions.forEach((item, index) => action(`rules.${rule.id}.actions.${index}`, item))
  }
  const view = card.view
  const children = isObject(view) && Array.isArray(view.children) ? view.children : []
  children.forEach((child, index) => { if (isObject(child) && child.type === 'button') action(`view.children.${index}.action`, child.action) })
  // 上面几处之外的任何地方（标题、文本组件、自定义内容、数据源的其他字段……）都不该出现密钥：按规格的顶层字段各列一条
  const rest = {
    ...card,
    sources: Array.isArray(card.sources) ? sources.map(source => (isObject(source) ? { ...source, config: undefined } : source)) : card.sources,
    onClick: undefined,
    rules: Array.isArray(card.rules) ? rules.map(rule => (isObject(rule) ? { ...rule, actions: undefined } : rule)) : card.rules,
    view: isObject(view) && Array.isArray(view.children)
      ? { ...view, children: children.map(child => (isObject(child) && child.type === 'button' ? { ...child, action: undefined } : child)) }
      : view
  }
  for (const field of Object.keys(rest)) {
    if (!uses(rest[field])) continue
    out.push({ where: field, whereText: field === 'view' ? t('whereView') : t('whereField', { path: field }), kind: 'other', target: null, text: '', insecure: false, forbidden: true, unpinned: false })
  }
  return out
}

/**
 * 这个密钥还等着用户确认的使用位置（宿主把「密钥 → 目标」当成一类授权：密钥填好之后规格又改了、多出新的目标时会出现）
 * @param {any} runtime
 * @param {string} key 密钥参数的键
 * @returns {ReturnType<typeof pendingItems>}
 */
export function pendingSecretUses (runtime, key) {
  return pendingItems(runtime).filter(item => item.kind === SECRET_KIND && item.key === key)
}

/**
 * 设置抽屉里一个密钥参数的「使用位置」。
 * rows 以宿主给的密钥使用项为准（已确认的在前，待确认的在后）：每一项的文本、指纹都是宿主按已保存的规格算的，
 * 用户看着它们填写密钥，填写时一并确认的也只能是它们。
 * hints 是页面自己推算出来、宿主那边没有对应项的位置，只作提示、不参与确认：
 * 不允许使用密钥的位置（保存时会被拒绝），以及表单里还没保存的修改带来的新用法（保存之后宿主才会列出来，届时另行确认）
 * @param {any} card 已保存的卡片规格
 * @param {any} runtime 宿主给的运行时信息
 * @param {string} key 密钥参数的键
 * @param {any} [draft] 套上表单里未保存改动之后的规格；缺省就是已保存的那一版
 * @returns {{
 *   rows: Array<{ fingerprint: string, where: string, whereText: string, value: string, target: string, state: 'granted' | 'pending', insecure: boolean }>,
 *   hints: Array<{ where: string, whereText: string, text: string, insecure: boolean, forbidden: boolean, unpinned: boolean, unsaved: boolean, mono: boolean }>
 * }}
 */
export function secretPlaces (card, runtime, key, draft = card) {
  const mine = item => item.kind === SECRET_KIND && item.key === key
  const insecure = target => /^http:/i.test(toText(target))
  const row = state => item => ({ fingerprint: item.fingerprint, where: item.where, whereText: describeWhere(item.where, card), value: item.value, target: toText(item.target), state, insecure: insecure(item.target) })
  const rows = [...grantedItems(runtime).filter(mine).map(row('granted')), ...pendingItems(runtime).filter(mine).map(row('pending'))]
  const hints = []
  for (const usage of secretUsages(draft, key)) {
    if (!usage.forbidden && !usage.unpinned) continue
    hints.push({ where: usage.where, whereText: usage.whereText, text: usage.text, insecure: usage.insecure, forbidden: usage.forbidden, unpinned: usage.unpinned, unsaved: false, mono: usage.kind === 'origin' || usage.kind === 'dynamic' })
  }
  // 草稿里的用法用同一份 shared/spec.js 算出来，文本与宿主给的逐字相同：对不上的就是宿主还不知道的（没保存的修改）
  let planned = []
  try { planned = sensitiveItems(draft).filter(mine) } catch {}
  for (const item of planned) {
    const local = item.target === SECRET_LOCAL_TARGET
    const known = rows.some(entry => (local ? entry.target === SECRET_LOCAL_TARGET : entry.where === item.where && entry.value === item.value))
    if (!known) hints.push({ where: item.where, whereText: describeWhere(item.where, draft), text: item.value, insecure: insecure(item.target), forbidden: false, unpinned: false, unsaved: true, mono: true })
  }
  return { rows, hints }
}

/**
 * 填写密钥时要一并确认的指纹：清单上待确认、且有指纹的那些项。
 * seen 是用户开始填写那一刻清单上待确认项的指纹：给了它，就只确认那时已经摆在眼前的——
 * 输入的过程中才冒出来的用法（卡片在别处被改了），用户未必留意到，留给他之后单独确认
 * @param {ReturnType<typeof secretPlaces>['rows']} rows
 * @param {string[]} [seen]
 * @returns {string[]}
 */
export function secretConfirm (rows, seen) {
  const list = (Array.isArray(rows) ? rows : []).filter(row => row.state === 'pending' && row.fingerprint).map(row => row.fingerprint)
  return Array.isArray(seen) ? list.filter(fingerprint => seen.includes(fingerprint)) : list
}
