/*
 * @Description: 动作模块共用的小工具：区分「可信」与「不可信」的模板引用、截短输出
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/actions/util.js
 */

/**
 * 可信的模板根：params 已经算进授权指纹（改了就要重新授权），secret 只能由用户本人填写。
 * 其余的根——数据源的数据、卡片标题——可能来自网页、接口或 AI，不能让它们决定「执行什么命令、发到哪里去」。
 */
export const TRUSTED_ROOTS = Object.freeze(['params', 'secret'])

const REF_RE = /\{\{\s*([^{}\s]+)\s*\}\}/g

/**
 * 模板字符串里引用的不可信的根
 * @param {unknown} text
 * @returns {string[]}
 */
export function untrustedRoots (text) {
  const roots = []
  if (typeof text !== 'string') return roots
  for (const match of text.matchAll(REF_RE)) {
    const root = match[1].split('.')[0]
    if (!TRUSTED_ROOTS.includes(root) && !roots.includes(root)) roots.push(root)
  }
  return roots
}

/**
 * 把不可信的引用换成占位字符，可信的引用原样保留（之后再按可信作用域展开）
 * @param {string} text
 * @param {string} [placeholder]
 * @returns {string}
 */
export function maskUntrusted (text, placeholder = 'x') {
  return text.replace(REF_RE, (raw, path) => (TRUSTED_ROOTS.includes(path.split('.')[0]) ? raw : placeholder))
}

/**
 * 截短一段要返回给页面或写进记录的文本
 * @param {unknown} text
 * @param {number} max
 * @returns {string}
 */
export function clip (text, max) {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max)}…` : value
}
