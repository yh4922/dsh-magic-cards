/*
 * @Description: file 数据源：读取本机文件的尾部、全文、JSON 或 CSV，或列出一个目录里的图片（相册）。属于敏感能力，是否允许执行由调度器的授权闸门决定
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/file.js
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isPlainObject } from '../../shared/util.js'
import { clampInt } from '../fetching.js'
import { API_BASE } from '../meta.js'

export const MAX_FILE_BYTES = 262144
const MODES = ['tail', 'text', 'json', 'csv', 'images']
const TAIL_DEFAULT = 20
const TAIL_MAX = 500
const CSV_ROWS_DEFAULT = 200
const CSV_ROWS_MAX = 1000
/** 相册只认这些扩展名。SVG 不在其中：它可以带脚本 */
export const IMAGE_TYPES = Object.freeze({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' })
/** 相册里单张图片的大小上限（10MB），超出的不列出、也不提供 */
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024
const IMAGES_DEFAULT = 50
const IMAGES_MAX = 200
const IMAGE_ORDERS = ['name', 'mtime', 'random']
// 一个目录最多检查这么多个图片文件：每个都要取一次大小与修改时间，目录再大也不能无限制地查下去
const IMAGES_SCAN_MAX = 2000
// 文件名排序固定用同一套规则（数字按数值比）：跟着系统语言走的话，同一个相册在不同机器上顺序不一样
const NAME_ORDER = new Intl.Collator('en', { numeric: true })

/**
 * 解析路径：支持以 ~ 开头表示用户目录，其余按绝对路径处理。
 * 交到这里的路径只展开过参数：还留着 {{…}} 说明规格里引用了数据源的数据或密钥，
 * 那样的路径取决于运行时才知道的值，用户授权时看到的不是真正要读的位置——直接拒绝，不去碰文件系统
 * @param {unknown} raw
 * @returns {string}
 */
export function resolveFile (raw) {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error('缺少 path')
  const text = raw.trim()
  if (text.includes('{{')) throw new Error('path 里有未展开的引用（{{…}}）：文件路径只能写死或引用参数（{{params.x}}），不能引用数据源的数据或密钥')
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
 * 图片文件名对应的 content-type；扩展名不在白名单里返回 null
 * @param {unknown} name
 * @returns {string | null}
 */
export function imageTypeOf (name) {
  if (typeof name !== 'string') return null
  const ext = path.extname(name).slice(1).toLowerCase()
  return Object.hasOwn(IMAGE_TYPES, ext) ? IMAGE_TYPES[ext] : null
}

/**
 * 列出目录里的图片：只看直接子项里的普通文件（不递归、不跟随符号链接），扩展名在白名单内且不超过大小上限
 * @param {string} dir 已解析的绝对路径
 * @param {{ limit?: unknown, order?: unknown }} config
 * @param {() => number} [random] 可注入，测试里让乱序可预期
 * @returns {Promise<{ items: Array<{ name: string, size: number, mtime: string }>, total: number }>} total 为符合条件的图片总数
 */
export async function listImages (dir, config, random = Math.random) {
  const order = config.order === undefined || config.order === null ? 'name' : config.order
  if (!IMAGE_ORDERS.includes(order)) throw new Error(`order 必须是 ${IMAGE_ORDERS.join('、')} 之一`)
  const limit = clampInt(config.limit, { min: 1, max: IMAGES_MAX, fallback: IMAGES_DEFAULT })
  let entries
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (err?.code === 'ENOENT') throw new Error(`目录不存在：${dir}`)
    if (err?.code === 'ENOTDIR') throw new Error(`不是目录：${dir}`)
    throw new Error(`目录无法读取：${err?.message || String(err)}`)
  }
  // isFile 对符号链接为 false：链接指向哪里不可控，一律不列
  const names = entries.filter(entry => entry.isFile() && imageTypeOf(entry.name) !== null).map(entry => entry.name).slice(0, IMAGES_SCAN_MAX)
  const found = []
  for (const name of names) {
    try {
      const stat = await fsp.lstat(path.join(dir, name))
      if (stat.isFile() && stat.size <= IMAGE_MAX_BYTES) found.push({ name, size: stat.size, mtime: stat.mtime.toISOString(), time: stat.mtimeMs })
    } catch {}
  }
  if (order === 'mtime') {
    found.sort((a, b) => b.time - a.time || NAME_ORDER.compare(a.name, b.name))
  } else if (order === 'random') {
    for (let i = found.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[found[i], found[j]] = [found[j], found[i]]
    }
  } else {
    found.sort((a, b) => NAME_ORDER.compare(a.name, b.name))
  }
  return { items: found.slice(0, limit).map(({ name, size, mtime }) => ({ name, size, mtime })), total: found.length }
}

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
    summary: '读取本机文件：日志尾部、全文、JSON 或 CSV；或列出一个目录里的图片（相册）。需要用户授权后才会执行',
    config: [
      { key: 'path', type: 'string', required: true, description: '文件的绝对路径（images 模式下是目录），可用 ~ 表示用户目录' },
      { key: 'mode', type: "'tail' | 'text' | 'json' | 'csv' | 'images'", required: false, description: "读取方式，缺省 'text'" },
      { key: 'lines', type: 'number', required: false, description: 'tail 模式取最后几行（缺省 20，上限 500）；csv 模式最多返回几行（缺省 200，上限 1000）' },
      { key: 'maxBytes', type: 'number', required: false, description: '最多读取的字节数，缺省与上限均为 262144；json / csv 模式下文件超过它会报错' },
      { key: 'limit', type: 'number', required: false, description: 'images 模式最多列出几张，缺省 50，上限 200' },
      { key: 'order', type: "'name' | 'mtime' | 'random'", required: false, description: "images 模式的排序：文件名（缺省）、修改时间从新到旧、随机" }
    ],
    output: 'tail：{ lines, text, size, mtime }；text：{ text, size, mtime, truncated }；json：解析后的 JSON 值本身；csv：{ columns, rows: [{ 列名: 值 }], count, truncated }；images：{ items: [{ name, size, mtime, url }], total }'
  },
  /**
   * 按任务加工结果：相册图片的地址里带着卡片 id 与数据源 id，而同配置的数据源会合并成一次执行，所以地址只能在分发给各任务时补上
   * @param {any} data
   * @param {{ cardId: string, sourceId: string, config: any }} task
   * @returns {any}
   */
  localize (data, { cardId, sourceId, config }) {
    if (config?.mode !== 'images' || !isPlainObject(data) || !Array.isArray(data.items)) return data
    const base = `${API_BASE}/cards/${encodeURIComponent(cardId)}/files/${encodeURIComponent(sourceId)}/`
    return { ...data, items: data.items.map(item => ({ ...item, url: base + encodeURIComponent(item.name) })) }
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
    if (mode === 'images') return listImages(file, config)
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
