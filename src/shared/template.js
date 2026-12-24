/*
 * @Description: {{source.field}} / {{params.x}} / {{secret.x}} 模板的取值、引用收集与渲染
 * @Author: Yohann
 * @Date: 2026-12-24 15:30:00
 * @FilePath: /src/shared/template.js
 */
import { isPlainObject } from './util.js'

// 路径里不允许空白和花括号，避免把普通文本里的 "{{ a b }}" 误当成引用
const REF_SOURCE = '\\{\\{\\s*([^{}\\s]+)\\s*\\}\\}'
const WHOLE_RE = new RegExp(`^\\s*${REF_SOURCE}\\s*$`)

/** 每次新建带 g 标志的正则，避免 lastIndex 在调用之间串状态 */
const refRegExp = () => new RegExp(REF_SOURCE, 'g')

// 「只展开某一个根」用的写法：必须带字段（params.x），无字段的 {{params}} 不算引用，保持字面
const rootRefSource = root => `\\{\\{\\s*(${root}\\.[^{}\\s]+)\\s*\\}\\}`
// 只展开一个根时的递归深度上限：超过的子树整体换成 null，不原样放行
const EXPAND_MAX_DEPTH = 32

/**
 * 是否为密钥引用。密钥只在宿主端展开，页面端的作用域里没有 secret。
 * @param {string} path
 * @returns {boolean}
 */
function isSecretRef (path) {
  return path === 'secret' || path.startsWith('secret.')
}

/**
 * 是否为参数引用
 * @param {string} path
 * @returns {boolean}
 */
function isParamRef (path) {
  return path === 'params' || path.startsWith('params.')
}

/**
 * 按点号路径取值，支持数组下标（items.0.title）。只读自有属性，避免取到原型链上的东西。
 * @param {unknown} obj
 * @param {string} path
 * @returns {unknown} 中途为空或路径不合法时返回 undefined
 */
export function getPath (obj, path) {
  if (typeof path !== 'string' || path === '') return undefined
  let current = obj
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined
    if (!Object.hasOwn(current, key)) return undefined
    current = current[key]
  }
  return current
}

/**
 * 深度遍历任意 JSON 值，收集其中所有 {{ path }} 引用的路径
 * @param {unknown} value
 * @returns {string[]} 去重后的路径，保持首次出现的顺序
 */
export function collectRefs (value) {
  const seen = new Set()
  const walk = node => {
    if (typeof node === 'string') {
      for (const match of node.matchAll(refRegExp())) seen.add(match[1])
    } else if (Array.isArray(node)) {
      node.forEach(walk)
    } else if (isPlainObject(node)) {
      Object.values(node).forEach(walk)
    }
  }
  walk(value)
  return [...seen]
}

/**
 * 渲染单个模板字符串（renderTemplate 与 renderRest 共用）
 * @param {unknown} str
 * @param {Record<string, unknown>} scope
 * @param {boolean} keepParams 为 true 时参数引用保持字面
 * @returns {unknown}
 */
function renderString (str, scope, keepParams) {
  if (typeof str !== 'string' || !str.includes('{{')) return str
  const hasSecret = isPlainObject(scope) && isPlainObject(scope.secret)
  const literal = path => (isSecretRef(path) && !hasSecret) || (keepParams && isParamRef(path))
  const whole = WHOLE_RE.exec(str)
  if (whole) {
    if (literal(whole[1])) return str
    return getPath(scope, whole[1])
  }
  return str.replace(refRegExp(), (raw, path) => {
    if (literal(path)) return raw
    const value = getPath(scope, path)
    if (value === undefined || value === null) return ''
    return typeof value === 'object' ? JSON.stringify(value) : String(value)
  })
}

/**
 * 对任意 JSON 值里的字符串递归应用 renderString
 * @param {unknown} value
 * @param {Record<string, unknown>} scope
 * @param {boolean} keepParams
 * @returns {unknown} 新值，不修改入参
 */
function renderValue (value, scope, keepParams) {
  if (typeof value === 'string') return renderString(value, scope, keepParams)
  if (Array.isArray(value)) return value.map(item => renderValue(item, scope, keepParams))
  if (isPlainObject(value)) {
    const out = {}
    for (const key of Object.keys(value)) {
      if (key === '__proto__') continue
      out[key] = renderValue(value[key], scope, keepParams)
    }
    return out
  }
  return value
}

/**
 * 渲染单个模板字符串。
 * 整个字符串就是一个引用时返回原始值（保留数字、数组等类型，图表组件依赖这一点）；
 * 否则做字符串插值。scope.secret 不存在时密钥引用原样保留，留给宿主端展开。
 * @param {unknown} str 非字符串原样返回
 * @param {Record<string, unknown>} scope
 * @returns {unknown}
 */
export function renderTemplate (str, scope) {
  return renderString(str, scope, false)
}

/**
 * 对任意 JSON 值里的字符串递归应用 renderTemplate
 * @param {unknown} value
 * @param {Record<string, unknown>} scope
 * @returns {unknown} 新值，不修改入参
 */
export function renderDeep (value, scope) {
  return renderValue(value, scope, false)
}

/**
 * 两步展开里的第二步：放进数据源的数据、卡片信息与密钥，参数引用一律保持字面。
 * 参数在第一步（expandParams）已经展开过，而且只展开那一次——授权指纹算的就是那一步的结果。
 * 这里还能看到的 {{params.x}} 只可能来自参数值本身（老数据；现在的校验不放行）：
 * 作用域里没有 params，照常渲染会把它变成空串，实际执行的内容就和用户确认过的文本对不上了
 * @param {unknown} value 已展开参数的任意 JSON 值
 * @param {Record<string, unknown>} scope 不含 params 的作用域
 * @returns {unknown} 新值，不修改入参
 */
export function renderRest (value, scope) {
  return renderValue(value, scope, true)
}

/**
 * 只展开以 root 为根、且带字段的引用（{{root.x}}），其余引用一律保持字面。
 * 整个字符串就是一个这样的引用时返回原始值（保留类型，取不到为 null）；否则做字符串插值（取不到为空串）。
 * @param {unknown} value 任意 JSON 值
 * @param {string} root
 * @param {Record<string, unknown>} bag root 对应的取值
 * @returns {unknown} 新值，不修改入参
 */
function expandRoot (value, root, bag) {
  const scope = { [root]: isPlainObject(bag) ? bag : {} }
  const source = rootRefSource(root)
  const wholeRe = new RegExp(`^\\s*${source}\\s*$`)
  const walk = (node, depth) => {
    if (typeof node === 'string') {
      if (!node.includes('{{')) return node
      const whole = wholeRe.exec(node)
      if (whole) return getPath(scope, whole[1]) ?? null
      return node.replace(new RegExp(source, 'g'), (_raw, path) => {
        const hit = getPath(scope, path)
        if (hit === undefined || hit === null) return ''
        return typeof hit === 'object' ? JSON.stringify(hit) : String(hit)
      })
    }
    if (depth > EXPAND_MAX_DEPTH) return null
    if (Array.isArray(node)) return node.map(item => walk(item, depth + 1))
    if (isPlainObject(node)) {
      const out = {}
      for (const key of Object.keys(node)) {
        if (key !== '__proto__') out[key] = walk(node[key], depth + 1)
      }
      return out
    }
    return node
  }
  return walk(value, 0)
}

/**
 * 只展开 {{params.x}}，其余引用原样保留。授权指纹的计算与真正的执行都必须经过这同一个函数：
 * 指纹按「参数展开后的实际内容」算——否则把命令写成 {{params.cmd}}，之后改参数就能换掉实际执行的命令而不触发重新授权；
 * 而执行若用另一套展开规则（比如把无字段的 {{params}} 渲染成整个参数对象），执行的内容就和用户确认过的对不上了。
 * {{secret.x}} 不展开：密钥只能由用户本人填写，真实值不该进授权记录。数据源的数据（{{main.x}}）也不展开：它每次取数都在变。
 * @param {unknown} value 任意 JSON 值
 * @param {Record<string, unknown>} params 卡片的 params.values
 * @returns {unknown} 新值，不修改入参
 */
export function expandParams (value, params) {
  return expandRoot(value, 'params', params)
}

/**
 * 只展开 {{secret.x}}，其余引用原样保留。宿主在 expandParams 之后、执行之前调用：
 * 这样真正执行的内容与授权时看到的内容只差密钥的真实值，别的一个字节都不变。
 * @param {unknown} value 任意 JSON 值（已展开参数）
 * @param {Record<string, unknown>} secret 密钥键 → 真实值
 * @returns {unknown} 新值，不修改入参
 */
export function expandSecrets (value, secret) {
  return expandRoot(value, 'secret', secret)
}
