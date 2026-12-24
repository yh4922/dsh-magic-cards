/*
 * @Description: file 数据源：读取本机文件的尾部、全文、JSON 或 CSV。属于敏感能力，是否允许执行由调度器的授权闸门决定
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/file.js
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isPlainObject } from '../../shared/util.js'
import { clampInt } from '../fetching.js'

export const MAX_FILE_BYTES = 262144
const MODES = ['tail', 'text', 'json', 'csv']
const TAIL_DEFAULT = 20
const TAIL_MAX = 500
const CSV_ROWS_DEFAULT = 200
const CSV_ROWS_MAX = 1000

/**
 * 解析路径：支持以 ~ 开头表示用户目录，其余按绝对路径处理
 * @param {unknown} raw
 * @returns {string}
 */
function resolveFile (raw) {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error('缺少 path')
  const text = raw.trim()
  const expanded = text === '~' || text.startsWith('~/') || text.startsWith('~\\') ? path.join(os.homedir(), text.slice(1)) : text
  if (!path.isAbsolute(expanded)) throw new Error('path 必须是绝对路径')
  return path.resolve(expanded)
}

/**
 * 读取文件的一段
 * @param {string} file
 * @param {number} start 起始字节
 * @param {number} length 字节数
 * @returns {Promise<Buffer>}
 */
async function readSlice (file, start, length) {
  if (length <= 0) return Buffer.alloc(0)
  const handle = await fsp.open(file, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, start)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

/** 去掉 UTF-8 的 BOM：Windows 记事本存的文件常带，会让 JSON 解析失败、CSV 的第一个列名多出一个看不见的字符 */
const stripBom = text => (text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text)

/**
 * 解析 CSV：支持双引号包裹、引号内的逗号与换行、两个双引号表示一个引号
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsv (text) {
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false
      } else {
        cell += ch
      }
    } else if (ch === '"' && cell === '') {
      quoted = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      cell = ''
      // 空行不算一行数据
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
    } else {
      cell += ch
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

export default {
  type: 'file',
  describe: {
    summary: '读取本机文件：日志尾部、全文、JSON 或 CSV。需要用户授权后才会执行',
    config: [
      { key: 'path', type: 'string', required: true, description: '文件的绝对路径，可用 ~ 表示用户目录' },
      { key: 'mode', type: "'tail' | 'text' | 'json' | 'csv'", required: false, description: "读取方式，缺省 'text'" },
      { key: 'lines', type: 'number', required: false, description: 'tail 模式取最后几行（缺省 20，上限 500）；csv 模式最多返回几行（缺省 200，上限 1000）' },
      { key: 'maxBytes', type: 'number', required: false, description: '最多读取的字节数，缺省与上限均为 262144；json / csv 模式下文件超过它会报错' }
    ],
    output: 'tail：{ lines, text, size, mtime }；text：{ text, size, mtime, truncated }；json：解析后的 JSON 值本身；csv：{ columns, rows: [{ 列名: 值 }], count, truncated }'
  },
  /**
   * @param {any} config
   * @returns {Promise<unknown>}
   */
  async run (config) {
    if (!isPlainObject(config)) throw new Error('file 数据源的配置必须是对象')
    const file = resolveFile(config.path)
    const mode = config.mode === undefined || config.mode === null ? 'text' : config.mode
    if (!MODES.includes(mode)) throw new Error(`mode 必须是 ${MODES.join('、')} 之一`)
    const maxBytes = clampInt(config.maxBytes, { min: 1, max: MAX_FILE_BYTES, fallback: MAX_FILE_BYTES })

    let stat
    try {
      stat = await fsp.stat(file)
    } catch (err) {
      throw new Error(err?.code === 'ENOENT' ? `文件不存在：${file}` : `文件无法读取：${err?.message || String(err)}`)
    }
    if (!stat.isFile()) throw new Error(`不是文件：${file}`)
    const mtime = stat.mtime.toISOString()

    if (mode === 'tail') {
      const length = Math.min(stat.size, maxBytes)
      const start = stat.size - length
      let text = (await readSlice(file, start, length)).toString('utf8')
      // 从中间截的话第一行多半是残缺的，丢掉
      if (start > 0) text = text.slice(text.indexOf('\n') + 1)
      const all = stripBom(text).split(/\r?\n/)
      if (all.length > 0 && all[all.length - 1] === '') all.pop()
      const lines = all.slice(-clampInt(config.lines, { min: 1, max: TAIL_MAX, fallback: TAIL_DEFAULT }))
      return { lines, text: lines.join('\n'), size: stat.size, mtime }
    }
    if (mode === 'text') {
      const text = stripBom((await readSlice(file, 0, Math.min(stat.size, maxBytes))).toString('utf8'))
      return { text, size: stat.size, mtime, truncated: stat.size > maxBytes }
    }
    // 结构化内容截断了就解析不出来，直接报错比返回半截数据好
    if (stat.size > maxBytes) throw new Error(`文件超过 ${maxBytes} 字节上限，无法按 ${mode} 读取`)
    const text = stripBom((await readSlice(file, 0, stat.size)).toString('utf8'))
    if (mode === 'json') {
      try {
        return JSON.parse(text)
      } catch {
        throw new Error('文件内容不是合法的 JSON')
      }
    }
    const table = parseCsv(text)
    const columns = (table.shift() || []).map((name, index) => name.trim() || `col${index + 1}`)
    const limit = clampInt(config.lines, { min: 1, max: CSV_ROWS_MAX, fallback: CSV_ROWS_DEFAULT })
    const rows = table.slice(0, limit).map(cells => {
      const item = {}
      columns.forEach((name, index) => { if (name !== '__proto__') item[name] = cells[index] ?? '' })
      return item
    })
    return { columns, rows, count: table.length, truncated: table.length > limit }
  }
}
