/*
 * @Description: 历史采样：按「卡片 id / 数据源 id.字段」保存环形缓冲，有改动时每分钟落盘一次，卸载时同步落盘
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/history.js
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { HISTORY_DEFAULT, HISTORY_MAX } from '../shared/limits.js'
import { isPlainObject } from '../shared/util.js'

export const HISTORY_VERSION = 1
/** 落盘间隔（毫秒） */
export const HISTORY_FLUSH_MS = 60000

/**
 * 把采样值转成数字。比 Number() 严格：null、空串、布尔、对象一律不算，
 * 否则抓取失败时的空值会被记成 0，在图表上画出一个假的低谷。
 * @param {unknown} value
 * @returns {number | null} 不是有限数时返回 null
 */
export function toSample (value) {
  const num = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN)
  return Number.isFinite(num) ? num : null
}

/**
 * 把上限钳到允许范围内
 * @param {unknown} max
 * @returns {number}
 */
function capOf (max) {
  return Number.isInteger(max) && max >= 1 ? Math.min(max, HISTORY_MAX) : HISTORY_DEFAULT
}

/**
 * 创建历史存储
 * @param {{ file: string, devlog?: { write: Function }, now?: () => number }} options file 为 history.json 的绝对路径
 */
export function createHistory ({ file, devlog, now = Date.now } = {}) {
  if (typeof file !== 'string' || file === '') throw new Error('createHistory 需要 file')
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  const dir = path.dirname(file)

  /** @type {Map<string, Map<string, Array<[number, number]>>>} 卡片 id → 「数据源 id.字段」→ 采样点 */
  const cards = new Map()
  let dirty = false
  let seq = 0
  let writes = 0
  let writing = Promise.resolve()
  let timer = null
  // 异步写入进行中的标记与代次：同步落盘会让代次加一，仍在途中的异步写入发现代次变了就放弃，不拿旧快照覆盖新文件
  let asyncBusy = false
  let generation = 0
  // 停止（卸载）之后置位：热重载的新实例已经接手这个文件，旧实例不再落盘
  let closed = false

  /**
   * 从磁盘读入（同步，只在启动时调用）。文件不存在或损坏都从空开始：历史只是趋势图的素材，丢了不值得打断启动
   * @returns {{ series: number, points: number }}
   */
  function load () {
    cards.clear()
    let json
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (err) {
      if (err?.code !== 'ENOENT') log('history.load.failed', { file, message: err?.message || String(err) })
      return { series: 0, points: 0 }
    }
    if (!isPlainObject(json) || json.version !== HISTORY_VERSION || !isPlainObject(json.cards)) {
      log('history.load.failed', { file, message: '结构不正确或版本不支持' })
      return { series: 0, points: 0 }
    }
    let series = 0
    let points = 0
    for (const cardId of Object.keys(json.cards)) {
      if (!isPlainObject(json.cards[cardId])) continue
      const bucket = new Map()
      for (const key of Object.keys(json.cards[cardId])) {
        const raw = json.cards[cardId][key]
        if (!Array.isArray(raw)) continue
        const list = raw
          .filter(point => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]))
          .slice(-HISTORY_MAX)
          .map(point => [point[0], point[1]])
        if (list.length === 0) continue
        bucket.set(key, list)
        series++
        points += list.length
      }
      if (bucket.size > 0) cards.set(cardId, bucket)
    }
    return { series, points }
  }

  /**
   * 记录一个采样点
   * @param {string} cardId
   * @param {string} key 「数据源 id.字段」
   * @param {unknown} value 会先转成数字，不是有限数则不记录
   * @param {{ max?: number, at?: number }} [options] max 为该序列的上限，超出丢弃最旧的
   * @returns {[number, number] | null} 记下的点；没记录时返回 null
   */
  function record (cardId, key, value, { max, at } = {}) {
    const sample = toSample(value)
    if (sample === null || typeof cardId !== 'string' || typeof key !== 'string') return null
    let bucket = cards.get(cardId)
    if (!bucket) cards.set(cardId, bucket = new Map())
    let list = bucket.get(key)
    if (!list) bucket.set(key, list = [])
    const point = [Number.isFinite(at) ? at : now(), sample]
    list.push(point)
    const cap = capOf(max)
    if (list.length > cap) list.splice(0, list.length - cap)
    if (!closed) dirty = true
    return [point[0], point[1]]
  }

  /**
   * 一张卡片的全部历史
   * @param {string} cardId
   * @returns {Record<string, Array<[number, number]>>} 键为「数据源 id.字段」，值是副本
   */
  function get (cardId) {
    const out = {}
    const bucket = cards.get(cardId)
    if (!bucket) return out
    for (const [key, list] of bucket) out[key] = list.map(point => [point[0], point[1]])
    return out
  }

  /**
   * 只保留仍在使用的序列（卡片改了数据源或历史字段后调用）
   * @param {string} cardId
   * @param {Iterable<string>} keys 仍要保留的「数据源 id.字段」
   * @returns {number} 清掉的序列数
   */
  function prune (cardId, keys) {
    const bucket = cards.get(cardId)
    if (!bucket) return 0
    const keep = new Set(keys)
    let removed = 0
    for (const key of [...bucket.keys()]) {
      if (keep.has(key)) continue
      bucket.delete(key)
      removed++
    }
    if (bucket.size === 0) cards.delete(cardId)
    if (removed > 0 && !closed) dirty = true
    return removed
  }

  /**
   * 清掉一张卡片的全部历史（卡片被删除时调用）
   * @param {string} cardId
   * @returns {boolean} 是否确实清掉了内容
   */
  function dropCard (cardId) {
    const had = cards.delete(cardId)
    if (had && !closed) dirty = true
    return had
  }

  /** 当前内容的 JSON 文本。不带缩进：这个文件不是给人看的，点数多时能小一半 */
  function serialize () {
    const out = {}
    for (const [cardId, bucket] of cards) out[cardId] = Object.fromEntries(bucket)
    return JSON.stringify({ version: HISTORY_VERSION, cards: out })
  }

  /**
   * 有改动时异步落盘（临时文件 + rename）。永不抛错，失败时保留脏标记等下一轮
   * @returns {Promise<boolean>} 内存内容是否已写到磁盘
   */
  function flush () {
    writing = writing.then(async () => {
      if (!dirty || closed) return
      dirty = false
      asyncBusy = true
      const mine = generation
      const tmp = `${file}.tmp-${process.pid}-${++seq}`
      try {
        await fsp.mkdir(dir, { recursive: true })
        await fsp.writeFile(tmp, serialize(), 'utf8')
        if (mine !== generation || closed) {
          await fsp.rm(tmp, { force: true })
          return
        }
        await fsp.rename(tmp, file)
        writes++
      } catch (err) {
        dirty = true
        log('history.write.failed', { file, message: err?.message || String(err) })
        try { await fsp.rm(tmp, { force: true }) } catch {}
      } finally {
        asyncBusy = false
      }
    })
    return writing.then(() => !dirty)
  }

  /**
   * 同步落盘。卸载时用：宿主随后可能直接退出，异步写入来不及完成
   * @returns {boolean} 内存内容是否已写到磁盘
   */
  function flushSync () {
    if (closed) return true
    // 异步写入还没完成时也要写：进程可能马上退出，那次写入未必来得及
    if (!dirty && !asyncBusy) return true
    generation++
    const tmp = `${file}.tmp-${process.pid}-${++seq}`
    try {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(tmp, serialize(), 'utf8')
      fs.renameSync(tmp, file)
      dirty = false
      writes++
      return true
    } catch (err) {
      log('history.write.failed', { file, message: err?.message || String(err) })
      try { fs.rmSync(tmp, { force: true }) } catch {}
      return false
    }
  }

  /**
   * 启动定时落盘
   * @param {number} [intervalMs]
   * @returns {() => void} 停止定时并同步落盘
   */
  function start (intervalMs = HISTORY_FLUSH_MS) {
    if (!timer) {
      timer = setInterval(() => { flush() }, intervalMs)
      // 只是周期性保存，不该为它让进程保持存活
      timer.unref?.()
    }
    return dispose
  }

  /** 停止定时并同步落盘，然后关闭：之后的采样只留在内存里，不再写文件 */
  function dispose () {
    if (timer) {
      clearInterval(timer)
      timer = null
    }
    flushSync()
    closed = true
    dirty = false
  }

  /**
   * 统计信息，供测试与诊断
   * @returns {{ cards: number, series: number, points: number, writes: number, pending: boolean }}
   */
  function stats () {
    let series = 0
    let points = 0
    for (const bucket of cards.values()) {
      series += bucket.size
      for (const list of bucket.values()) points += list.length
    }
    return { cards: cards.size, series, points, writes, pending: dirty }
  }

  return { file, load, record, get, prune, dropCard, flush, flushSync, start, dispose, stats, cardIds: () => [...cards.keys()] }
}
