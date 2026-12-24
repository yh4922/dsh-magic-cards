/*
 * @Description: 小型 JSON 状态文件的读写：同步原子写（临时文件 + rename），可选节流落盘与卸载时同步落盘。授权、设置、通知、运行记录、规则状态共用
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/jsonfile.js
 */
import fs from 'node:fs'
import path from 'node:path'

// Windows 上目标文件被杀毒软件或索引服务短暂占用时 rename 会报这些错，原地再试几次即可
const RENAME_RETRY_CODES = ['EPERM', 'EBUSY', 'EACCES']
const RENAME_RETRIES = 3

/**
 * 同步原子写一个文本文件：先写临时文件再 rename，读的一方要么看到旧内容要么看到完整的新内容
 * @param {string} file 目标文件绝对路径
 * @param {string} text
 * @param {{ mode?: number }} [options] mode 为新文件的权限位（存密钥的文件用 0o600；Windows 上不起作用）
 */
export function writeFileAtomic (file, text, { mode } = {}) {
  const dir = path.dirname(file)
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  fs.mkdirSync(dir, { recursive: true })
  try {
    fs.writeFileSync(tmp, text, mode === undefined ? 'utf8' : { encoding: 'utf8', mode })
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, file)
        return
      } catch (err) {
        if (attempt >= RENAME_RETRIES || !RENAME_RETRY_CODES.includes(err?.code)) throw err
      }
    }
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }) } catch {}
    throw err
  }
}

/**
 * 创建一个 JSON 状态文件。内容由调用方持有，这里只负责读、写与节流。
 * 这些文件都很小（几十 KB 以内），所以统一用同步写：不必处理异步写与卸载时同步落盘之间的先后问题。
 * @param {{ file: string, devlog?: { write: Function }, snapshot?: () => unknown, throttleMs?: number, mode?: number, label?: string }} options
 *   snapshot 返回要落盘的内容（节流落盘时才调用）；throttleMs 为 0 表示每次改动立即写
 */
export function createJsonFile ({ file, devlog, snapshot, throttleMs = 0, mode, label = 'state' } = {}) {
  if (typeof file !== 'string' || file === '') throw new Error('createJsonFile 需要 file')
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  let dirty = false
  let timer = null
  let writes = 0
  // 关闭之后一律不再写：插件被热重载时，新实例已经读走了这个文件并接着往里写，
  // 旧实例里迟到的回调（还没结束的动作、定时器）若再落盘，就会拿旧内容盖掉新实例的改动
  let closed = false

  /**
   * 读入并解析。文件不存在返回 null；损坏时记日志并返回 null（由调用方从空开始）
   * @returns {unknown | null}
   */
  function read () {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (err) {
      if (err?.code !== 'ENOENT') log(`${label}.load.failed`, { file, message: err?.message || String(err) })
      return null
    }
  }

  /**
   * 立即同步写入。不抛错：失败时保留脏标记并记日志
   * @param {unknown} [value] 不传则取 snapshot()
   * @returns {boolean} 是否写成功
   */
  function write (value) {
    if (closed) return false
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    try {
      writeFileAtomic(file, JSON.stringify(value === undefined ? snapshot?.() : value), { mode })
      dirty = false
      writes++
      return true
    } catch (err) {
      dirty = true
      log(`${label}.write.failed`, { file, message: err?.message || String(err) })
      return false
    }
  }

  /** 标记有改动：按节流间隔落盘，间隔为 0 时立即写 */
  function touch () {
    if (closed) return
    dirty = true
    if (!(throttleMs > 0)) {
      write()
      return
    }
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      if (dirty) write()
    }, throttleMs)
    // 只是周期性保存，不该为它让进程保持存活
    timer.unref?.()
  }

  /**
   * 有未落盘的改动就同步写掉（卸载时调用：热加载的新实例紧接着就会读文件）
   * @returns {boolean} 内存内容是否已在磁盘上
   */
  function flushSync () {
    if (closed) return true
    if (!dirty) {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      return true
    }
    return write()
  }

  /**
   * 做最后一次同步落盘，然后关闭：之后的 touch / write / flushSync 都不再碰磁盘（不置脏、不起定时器）。卸载时调用
   * @returns {boolean} 关闭前内存内容是否已在磁盘上
   */
  function close () {
    if (closed) return true
    const saved = flushSync()
    closed = true
    dirty = false
    return saved
  }

  return { file, read, write, touch, flushSync, close, stats: () => ({ writes, pending: dirty, closed }) }
}
