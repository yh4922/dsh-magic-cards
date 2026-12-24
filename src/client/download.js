/*
 * @Description: 导入导出用的文件读写：把 JSON 存成下载文件、读取用户选择的 JSON 文件
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/download.js
 */

/** 导入文件的大小上限：宿主接口的请求体上限是 512KB，留一点余量给 JSON 的封装 */
export const IMPORT_MAX_BYTES = 500 * 1024

const pad2 = value => String(value).padStart(2, '0')

/**
 * 导出文件名：magic-cards-<标题或 board>-<年月日>-<时分>.json
 * @param {string | null} title 单卡导出时是卡片标题；整个看板导出时传 null
 * @param {number} [now]
 * @returns {string}
 */
export function exportFileName (title, now = Date.now()) {
  const date = new Date(now)
  const stamp = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}`
  // 文件名里不能出现的字符与空白都换成连字符；标题为空或全是这类字符时退回 card
  const name = typeof title === 'string'
    ? (title.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40) || 'card')
    : 'board'
  return `magic-cards-${name}-${stamp}.json`
}

/**
 * 把数据存成 JSON 文件下载。临时的 <a> 不挂进文档，直接触发点击
 * @param {string} filename
 * @param {unknown} data
 */
export function downloadJson (filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  link.click()
  // 下载是异步开始的，立刻回收地址会让部分浏览器拿不到内容，晚一点再回收
  setTimeout(() => { try { URL.revokeObjectURL(url) } catch {} }, 10000)
}

/**
 * 读取用户选择的 JSON 文件
 * @param {{ size?: number, text: () => Promise<string> }} file
 * @param {number} [maxBytes]
 * @returns {Promise<unknown>} 解析后的内容；失败时抛出带 reason 的错误（tooLarge / badJson）
 */
export async function readJsonFile (file, maxBytes = IMPORT_MAX_BYTES) {
  if (typeof file?.size === 'number' && file.size > maxBytes) {
    throw Object.assign(new Error('file too large'), { reason: 'tooLarge' })
  }
  let text
  try {
    text = await file.text()
  } catch (err) {
    throw Object.assign(new Error(err?.message || 'read failed'), { reason: 'badJson' })
  }
  try {
    return JSON.parse(text)
  } catch {
    throw Object.assign(new Error('invalid json'), { reason: 'badJson' })
  }
}

/**
 * 导入结果里的两个数字
 * @param {unknown} result POST /import 的返回
 * @returns {{ imported: number, skipped: number }}
 */
export function importSummary (result) {
  const cards = Array.isArray(result?.cards) ? result.cards.length : 0
  return {
    imported: Number.isInteger(result?.imported) ? result.imported : cards,
    skipped: Array.isArray(result?.skipped) ? result.skipped.length : 0
  }
}
