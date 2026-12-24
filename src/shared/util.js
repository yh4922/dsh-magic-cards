/*
 * @Description: shared 内部共用的小工具：普通对象判断、JSON 深拷贝、深度相等
 * @Author: Yohann
 * @Date: 2026-12-24 15:30:00
 * @FilePath: /src/shared/util.js
 */

// 拷贝深度上限：规格来自 JSON，正常不会这么深；超过说明是环引用或恶意输入，直接截断成 null
const MAX_CLONE_DEPTH = 64

/**
 * 是否为非数组的对象
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlainObject (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 深拷贝 JSON 值。函数、symbol、undefined 属性被丢弃，数组里的这些值变成 null（与 JSON.stringify 一致）。
 * 不用 JSON.parse(JSON.stringify()) 是因为遇到环引用会抛错，而这里要保证不抛。
 * @param {unknown} value
 * @param {number} [depth] 内部递归用
 * @returns {any}
 */
export function cloneJson (value, depth = 0) {
  if (value === null || value === undefined) return value
  const type = typeof value
  if (type === 'string' || type === 'boolean') return value
  if (type === 'number') return Number.isFinite(value) ? value : null
  if (type !== 'object') return undefined
  if (depth >= MAX_CLONE_DEPTH) return null
  if (Array.isArray(value)) {
    return value.map(item => {
      const copy = cloneJson(item, depth + 1)
      return copy === undefined ? null : copy
    })
  }
  const out = {}
  for (const key of Object.keys(value)) {
    // JSON.parse 会把 "__proto__" 解析成自有属性，直接赋值会改写原型，必须跳过
    if (key === '__proto__') continue
    const copy = cloneJson(value[key], depth + 1)
    if (copy !== undefined) out[key] = copy
  }
  return out
}

/**
 * JSON 值的深度相等（NaN 与 NaN 视为相等）
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function deepEqual (a, b) {
  if (a === b) return true
  if (typeof a === 'number' && typeof b === 'number') return Number.isNaN(a) && Number.isNaN(b)
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  const aIsArray = Array.isArray(a)
  if (aIsArray !== Array.isArray(b)) return false
  if (aIsArray) {
    if (a.length !== b.length) return false
    return a.every((item, index) => deepEqual(item, b[index]))
  }
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every(key => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
}
