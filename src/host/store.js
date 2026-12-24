/*
 * @Description: 卡片持久化：内存为准、串行队列落盘、临时文件 + rename 原子写、损坏文件保留后从空开始
 * @Author: Yohann
 * @Date: 2026-12-24 15:45:00
 * @FilePath: /src/host/store.js
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { clampItem } from '../shared/layout.js'
import { GRID_COLS } from '../shared/limits.js'
import { normalizeCard } from '../shared/spec.js'
import { cloneJson, isPlainObject } from '../shared/util.js'

export const STORE_VERSION = 1
/** 合并写入的时间窗（毫秒） */
export const WRITE_DEBOUNCE_MS = 150

// 落盘失败后的自动重试：间隔与连续次数上限。超过上限后等下一次写入或 flush 再试，避免刷屏
const RETRY_DELAY_MS = 1000
const RETRY_MAX = 5
// Windows 上目标文件被杀毒软件或索引服务短暂占用时 rename 会报这些错，稍等重试即可
const RENAME_RETRY_CODES = ['EPERM', 'EBUSY', 'EACCES']
const RENAME_RETRY_DELAYS = [20, 60, 150]

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * 带业务码的错误（与业务层共用一套码：1400 参数不对、1404 不存在、1409 已存在）
 * @param {number} code
 * @param {string} message
 * @returns {Error & { code: number }}
 */
function storeError (code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

/**
 * 重命名，目标被短暂占用时重试几次
 * @param {string} from
 * @param {string} to
 */
async function renameWithRetry (from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(from, to)
      return
    } catch (err) {
      if (attempt >= RENAME_RETRY_DELAYS.length || !RENAME_RETRY_CODES.includes(err?.code)) throw err
      await sleep(RENAME_RETRY_DELAYS[attempt])
    }
  }
}

/**
 * 创建卡片存储。读取同步走内存；写入先改内存，再经串行队列合并落盘。
 * @param {{ file: string, devlog?: { write: (event: string, data?: unknown) => boolean }, debounceMs?: number }} options
 *   file 为 cards.json 的绝对路径；debounceMs 仅供测试调整
 * @returns {{
 *   file: string,
 *   load: () => { count: number, corrupt: string | null },
 *   list: () => object[],
 *   get: (id: string) => object | null,
 *   has: (id: string) => boolean,
 *   count: () => number,
 *   insert: (card: object) => object,
 *   replace: (id: string, card: object) => object,
 *   remove: (id: string) => boolean,
 *   updateLayouts: (items: Array<{ id: string, x?: number, y?: number, w?: number, h?: number }>) => string[],
 *   flush: () => Promise<boolean>,
 *   stats: () => { writes: number, pending: boolean, lastError: string | null }
 * }}
 */
export function createCardStore ({ file, devlog, debounceMs = WRITE_DEBOUNCE_MS } = {}) {
  if (typeof file !== 'string' || file === '') throw new Error('createCardStore 需要 file')
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  const dir = path.dirname(file)
  const base = path.basename(file)

  /** @type {any[]} 内存中的卡片，顺序即创建顺序 */
  let cards = []
  let dirty = false
  let timer = null
  // 当前定时器是不是失败后的重试：新的改动到来时要换回正常的短时间窗
  let retrying = false
  let chain = Promise.resolve()
  let seq = 0
  let writes = 0
  let failures = 0
  let lastError = null
  // 是否有异步写入正在进行，以及同步落盘发生过几次：两者配合，防止较旧的异步快照盖掉同步写入的内容
  let writing = false
  let syncEpoch = 0
  // 卸载时的最终落盘之后置位：热重载的新实例已经接手这个文件，旧实例里迟到的写入不能再落盘
  let closed = false

  /**
   * 把读不了的原文件挪到一边保留，供用户手工恢复
   * @returns {string | null} 备份文件路径，挪不走时为 null
   */
  function quarantine () {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    let target = `${file}.corrupt-${stamp}`
    // 同一毫秒内重复发生时加序号，不覆盖上一份备份
    for (let n = 1; fs.existsSync(target); n++) target = `${file}.corrupt-${stamp}-${n}`
    try {
      fs.renameSync(file, target)
      return target
    } catch {}
    try {
      fs.copyFileSync(file, target)
      return target
    } catch {}
    return null
  }

  /** 清掉上次进程崩溃时遗留的临时文件；失败无所谓 */
  function sweepTemp () {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (name.startsWith(`${base}.tmp-`)) fs.rmSync(path.join(dir, name), { force: true })
      }
    } catch {}
  }

  /**
   * 解析文件内容，结构不对时抛错
   * @param {string} text
   * @returns {any[]}
   */
  function parse (text) {
    const json = JSON.parse(text)
    if (!isPlainObject(json) || !Array.isArray(json.cards)) throw new Error('结构不正确：缺少 cards 数组')
    // 更高版本的文件按损坏处理（保留原文件），绝不能用旧逻辑覆盖掉看不懂的数据
    if (json.version !== STORE_VERSION) throw new Error(`不支持的存储版本：${json.version}`)
    return json.cards
  }

  /**
   * 从磁盘读入全部卡片（同步，只在启动时调用一次）。
   * 文件不存在视为空；损坏时保留原文件并从空开始。
   * @returns {{ count: number, corrupt: string | null }} corrupt 为损坏文件的备份路径
   */
  function load () {
    sweepTemp()
    cards = []
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch (err) {
      if (err?.code === 'ENOENT') return { count: 0, corrupt: null }
      const backup = quarantine()
      log('store.load.unreadable', { file, backup, message: err?.message || String(err) })
      return { count: 0, corrupt: backup }
    }
    let raw
    try {
      raw = parse(text)
    } catch (err) {
      const backup = quarantine()
      log('store.load.corrupt', { file, backup, message: err?.message || String(err) })
      return { count: 0, corrupt: backup }
    }
    const seen = new Set()
    let dropped = 0
    for (const item of raw) {
      // 非对象条目无从归一化；id 重复的只留第一张，否则按 id 的读写会错乱
      if (!isPlainObject(item)) { dropped++; continue }
      const card = normalizeCard(item)
      if (seen.has(card.id)) { dropped++; continue }
      seen.add(card.id)
      cards.push(card)
    }
    if (dropped > 0) log('store.load.dropped', { file, dropped })
    return { count: cards.length, corrupt: null }
  }

  /** 把当前内存快照写到磁盘。永不抛错：失败时保留 dirty 等待重试 */
  async function persist () {
    if (!dirty || closed) return
    // 先清标记再取快照：写盘期间发生的新修改会重新置脏，由下一轮写入
    dirty = false
    writing = true
    const epoch = syncEpoch
    const text = JSON.stringify({ version: STORE_VERSION, cards }, null, 2)
    const tmp = `${file}.tmp-${process.pid}-${++seq}`
    try {
      await fsp.mkdir(dir, { recursive: true })
      const handle = await fsp.open(tmp, 'w')
      try {
        await handle.writeFile(text, 'utf8')
        // 落到磁盘后再 rename，断电时要么是旧文件要么是完整的新文件
        await handle.sync()
      } finally {
        await handle.close()
      }
      // 写盘期间发生过同步落盘：磁盘上已是更新的内容，这份较旧的快照不能再盖上去
      if (epoch !== syncEpoch || closed) {
        try { await fsp.rm(tmp, { force: true }) } catch {}
        return
      }
      await renameWithRetry(tmp, file)
      writes++
      failures = 0
      lastError = null
    } catch (err) {
      dirty = true
      failures++
      lastError = err?.message || String(err)
      log('store.write.failed', { file, failures, message: lastError })
      try { await fsp.rm(tmp, { force: true }) } catch {}
      if (failures <= RETRY_MAX && !timer) arm(RETRY_DELAY_MS, true)
    } finally {
      writing = false
    }
  }

  /** 把一次落盘排进串行队列，保证同一时刻只有一个写入在进行 */
  function enqueue () {
    chain = chain.then(persist)
    return chain
  }

  /**
   * 启动定时器
   * @param {number} delay
   * @param {boolean} background 重试定时器不应阻止进程退出；正常写入的定时器要保留，退出前把数据写完
   */
  function arm (delay, background) {
    retrying = background
    timer = setTimeout(() => {
      timer = null
      retrying = false
      enqueue()
    }, delay)
    if (background) timer.unref?.()
  }

  /**
   * 标记有改动待落盘。时间窗从第一次改动算起且不随后续改动顺延：
   * 拖拽时会连续不断地改布局，顺延的话拖多久就多久不落盘。
   */
  function touch () {
    if (closed) return
    dirty = true
    failures = 0
    if (timer && retrying) {
      clearTimeout(timer)
      timer = null
    }
    if (!timer) arm(debounceMs, false)
  }

  const indexOf = id => cards.findIndex(card => card.id === id)

  /**
   * 全部卡片的副本（按创建顺序）
   * @returns {object[]}
   */
  function list () {
    return cards.map(card => cloneJson(card))
  }

  /**
   * 取一张卡片的副本
   * @param {string} id
   * @returns {object | null}
   */
  function get (id) {
    const index = indexOf(id)
    return index === -1 ? null : cloneJson(cards[index])
  }

  /**
   * 新增卡片。调用方负责归一化与校验
   * @param {{ id: string }} card
   * @returns {object} 存入内容的副本
   */
  function insert (card) {
    if (!isPlainObject(card) || typeof card.id !== 'string' || card.id === '') throw storeError(1400, '卡片缺少 id')
    if (indexOf(card.id) !== -1) throw storeError(1409, `卡片 ${card.id} 已存在`)
    cards.push(cloneJson(card))
    touch()
    return cloneJson(card)
  }

  /**
   * 整张替换，位置不变。id 以参数为准
   * @param {string} id
   * @param {object} card
   * @returns {object} 存入内容的副本
   */
  function replace (id, card) {
    const index = indexOf(id)
    if (index === -1) throw storeError(1404, `卡片 ${id} 不存在`)
    if (!isPlainObject(card)) throw storeError(1400, '卡片必须是对象')
    cards[index] = { ...cloneJson(card), id }
    touch()
    return cloneJson(cards[index])
  }

  /**
   * 删除卡片
   * @param {string} id
   * @returns {boolean} 是否确实删掉了
   */
  function remove (id) {
    const index = indexOf(id)
    if (index === -1) return false
    cards.splice(index, 1)
    touch()
    return true
  }

  /**
   * 批量改布局：只动 layout，不刷新 updatedAt（拖一张卡片会连带推开很多张，都算「修改过」没有意义）。
   * 不存在的 id 忽略；是否重叠由业务层判断。
   * @param {Array<{ id: string, x?: number, y?: number, w?: number, h?: number }>} items
   * @returns {string[]} 实际改动的卡片 id
   */
  function updateLayouts (items) {
    const updated = []
    for (const item of Array.isArray(items) ? items : []) {
      if (!isPlainObject(item)) continue
      const index = indexOf(item.id)
      if (index === -1) continue
      const next = { ...cards[index].layout }
      for (const key of ['x', 'y', 'w', 'h']) {
        if (item[key] !== undefined && item[key] !== null) next[key] = item[key]
      }
      cards[index] = { ...cards[index], layout: clampItem(next, GRID_COLS) }
      if (!updated.includes(item.id)) updated.push(item.id)
    }
    if (updated.length > 0) touch()
    return updated
  }

  /**
   * 立即落盘并等待完成（含正在进行的写入）
   * @returns {Promise<boolean>} 内存内容是否已全部写到磁盘；失败不抛错，原因见 dev.log
   */
  async function flush () {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    await enqueue()
    return !dirty
  }

  /**
   * 同步落盘，供插件卸载时调用。
   * 宿主端会热加载：卸载后新实例马上重新读文件，异步落盘来不及时新实例会读到旧内容，
   * 随后的写入再把刚才的改动覆盖掉。所以卸载路径必须在返回前把内存内容写到磁盘。
   * 已知的极小窗口：异步写入恰好已发出 rename 时，它可能晚于这里落地并盖回较旧的快照。
   * @returns {boolean} 内存内容是否已全部写到磁盘；失败不抛错，原因见 dev.log
   */
  function flushSync () {
    if (closed) return true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    // 正在进行的异步写入拿的是较旧的快照且已清掉 dirty，所以这种情况也要重写
    if (!dirty && !writing) return true
    const tmp = `${file}.tmp-${process.pid}-${++seq}`
    try {
      fs.mkdirSync(dir, { recursive: true })
      const fd = fs.openSync(tmp, 'w')
      try {
        fs.writeFileSync(fd, JSON.stringify({ version: STORE_VERSION, cards }, null, 2), 'utf8')
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      fs.renameSync(tmp, file)
      syncEpoch++
      dirty = false
      writes++
      lastError = null
      return true
    } catch (err) {
      dirty = true
      lastError = err?.message || String(err)
      log('store.write.failed', { file, sync: true, message: lastError })
      try { fs.rmSync(tmp, { force: true }) } catch {}
      return false
    }
  }

  /**
   * 做最后一次同步落盘，然后关闭：之后的任何改动都只停留在内存里，不再写文件。插件卸载时调用
   * @returns {boolean} 关闭前内存内容是否已全部写到磁盘
   */
  function close () {
    if (closed) return true
    const saved = flushSync()
    closed = true
    dirty = false
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    return saved
  }

  /**
   * 写入统计，供测试与诊断
   * @returns {{ writes: number, pending: boolean, lastError: string | null }}
   */
  function stats () {
    return { writes, pending: dirty, lastError }
  }

  return {
    file,
    load,
    list,
    get,
    has: id => indexOf(id) !== -1,
    count: () => cards.length,
    insert,
    replace,
    remove,
    updateLayouts,
    flush,
    flushSync,
    close,
    stats
  }
}
