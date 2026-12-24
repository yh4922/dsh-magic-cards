/*
 * @Description: 密钥的使用位置（纯函数）：从卡片规格里找出引用了 {{secret.键}} 的数据源与动作，说明它会被发到哪里，填写前让用户看清楚
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/client/overlays/secretModel.js
 */
import { collectRefs, getPath } from '../../shared/template.js'
import { t } from '../i18n.js'
import { describeWhere } from './authModel.js'

const PARAM_REF_RE = /\{\{\s*params\.([^{}\s]+)\s*\}\}/g
/** 目标地址最多显示这么长：这里只是给人看的提示，完整内容在规格里 */
const TARGET_MAX = 80

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * 只展开地址里的 {{params.x}}，其余引用（数据源的数据、密钥）保持字面：
 * 参数是用户自己填的、页面拿得到；别的值要到宿主运行时才知道
 * @param {string} url
 * @param {Record<string, unknown>} values 卡片的参数取值
 * @returns {string}
 */
export function expandParams (url, values) {
  return url.replace(PARAM_REF_RE, (raw, path) => {
    const value = getPath(values, path)
    return typeof value === 'string' || typeof value === 'number' ? String(value) : raw
  })
}

/**
 * 一个地址会把请求发到哪台主机、是否加密
 * @param {unknown} url 规格里的地址（可能带模板）
 * @param {Record<string, unknown>} values 卡片的参数取值
 * @returns {{ host: string, insecure: boolean } | { literal: string } | null}
 * 解析得出主机名时给 host（不是 https 的 insecure 为真）；地址要到运行时才确定（主机名本身是模板）时给 literal；没有地址时为 null
 */
export function urlTarget (url, values) {
  if (typeof url !== 'string' || url.trim() === '') return null
  const expanded = expandParams(url.trim(), values)
  try {
    const parsed = new URL(expanded)
    // 主机名里还留着模板（{{…}} 被解析成了转义字符）说明它要到运行时才知道
    if (parsed.hostname && !/%7b|\{/i.test(parsed.hostname)) return { host: parsed.host, insecure: parsed.protocol !== 'https:' }
  } catch {}
  return { literal: expanded.length > TARGET_MAX ? `${expanded.slice(0, TARGET_MAX)}…` : expanded }
}

/** 类型的名称：数据源或动作；词条里没有的原样显示 */
function typeName (prefix, type) {
  const key = `${prefix}${type}`
  return t(key) === key ? String(type ?? '') : t(key)
}

/**
 * 一处使用位置的说明
 * @param {string} where 位置，如 sources.main、onClick
 * @param {any} card
 * @param {{ url: unknown, command: boolean, email: boolean, typeText: string }} holder 这个位置上的数据源 / 动作的要点
 * @returns {{ where: string, whereText: string, kind: 'host' | 'dynamic' | 'command' | 'email' | 'other', text: string, insecure: boolean }}
 */
function usageOf (where, card, holder) {
  const base = { where, whereText: describeWhere(where, card), insecure: false }
  if (holder.command) return { ...base, kind: 'command', text: t('usageCommand') }
  if (holder.email) return { ...base, kind: 'email', text: t('usageEmail') }
  const target = urlTarget(holder.url, isObject(card?.params?.values) ? card.params.values : {})
  if (target === null) return { ...base, kind: 'other', text: t('usageOther', { name: holder.typeText }) }
  if (target.host !== undefined) return { ...base, kind: 'host', text: t('usageSendTo', { host: target.host }), insecure: target.insecure }
  // 地址要到运行时才确定：把字面地址给出来。只有明写着不是 https 的协议才提示「未加密」，看不出协议的不乱说
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(target.literal)
  return { ...base, kind: 'dynamic', text: t('usageSendToDynamic', { url: target.literal }), insecure: scheme !== null && scheme[1].toLowerCase() !== 'https' }
}

/**
 * 这个密钥会被用在哪里：数据源的配置、点击事件、告警规则的动作、卡片按钮的动作里，凡是引用了 {{secret.键}} 的都列出来。
 * 引用可以出现在地址、请求头、请求体、命令等任何位置
 * @param {any} card 卡片规格
 * @param {string} key 密钥参数的键
 * @returns {ReturnType<typeof usageOf>[]} 没有任何地方引用时为空数组
 */
export function secretUsages (card, key) {
  if (!isObject(card) || typeof key !== 'string' || key === '') return []
  const ref = `secret.${key}`
  const uses = node => isObject(node) && collectRefs(node).includes(ref)
  const out = []
  const action = (where, item) => {
    if (!uses(item)) return
    out.push(usageOf(where, card, { url: item.url, command: item.type === 'command', email: item.type === 'email', typeText: typeName('act_', item.type) }))
  }
  for (const source of Array.isArray(card.sources) ? card.sources : []) {
    if (!isObject(source) || !uses(source.config)) continue
    out.push(usageOf(`sources.${source.id}`, card, { url: source.config.url, command: source.type === 'command', email: false, typeText: typeName('srcType_', source.type) }))
  }
  action('onClick', card.onClick)
  for (const rule of Array.isArray(card.rules) ? card.rules : []) {
    if (!isObject(rule) || !Array.isArray(rule.actions)) continue
    rule.actions.forEach((item, index) => action(`rules.${rule.id}.actions.${index}`, item))
  }
  const children = Array.isArray(card.view?.children) ? card.view.children : []
  children.forEach((child, index) => { if (isObject(child) && child.type === 'button') action(`view.children.${index}.action`, child.action) })
  return out
}
