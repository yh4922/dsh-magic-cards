/*
 * @Description: 键顺序无关的 JSON 序列化：调度器用它判断两份配置是否相同，授权模块用它计算内容指纹
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/stable.js
 */
import { isPlainObject } from '../shared/util.js'

/**
 * 键顺序无关的序列化，用来判断两份配置是否「完全相同」
 * @param {unknown} value
 * @returns {string}
 */
export function stableStringify (value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}
