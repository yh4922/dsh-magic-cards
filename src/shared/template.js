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

/**
 * 是否为密钥引用。密钥只在宿主端展开，页面端的作用域里没有 secret。
 * @param {string} path
 * @returns {boolean}
 */
function isSecretRef (path) {
  return path === 'secret' || path.startsWith('secret.')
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
 * 渲染单个模板字符串。
 * 整个字符串就是一个引用时返回原始值（保留数字、数组等类型，图表组件依赖这一点）；
 * 否则做字符串插值。scope.secret 不存在时密钥引用原样保留，留给宿主端展开。
 * @param {unknown} str 非字符串原样返回
 * @param {Record<string, unknown>} scope
 * @returns {unknown}
 */
export function renderTemplate (str, scope) {
  if (typeof str !== 'string' || !str.includes('{{')) return str
  const hasSecret = isPlainObject(scope) && isPlainObject(scope.secret)
  const whole = WHOLE_RE.exec(str)
  if (whole) {
    if (isSecretRef(whole[1]) && !hasSecret) return str
    return getPath(scope, whole[1])
  }
  return str.replace(refRegExp(), (raw, path) => {
    if (isSecretRef(path) && !hasSecret) return raw
    const value = getPath(scope, path)
    if (value === undefined || value === null) return ''
    return typeof value === 'object' ? JSON.stringify(value) : String(value)
  })
}

/**
 * 对任意 JSON 值里的字符串递归应用 renderTemplate
 * @param {unknown} value
 * @param {Record<string, unknown>} scope
 * @returns {unknown} 新值，不修改入参
 */
export function renderDeep (value, scope) {
  if (typeof value === 'string') return renderTemplate(value, scope)
  if (Array.isArray(value)) return value.map(item => renderDeep(item, scope))
  if (isPlainObject(value)) {
    const out = {}
    for (const key of Object.keys(value)) {
      if (key === '__proto__') continue
      out[key] = renderDeep(value[key], scope)
    }
    return out
  }
  return value
}
