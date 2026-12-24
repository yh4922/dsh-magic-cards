/*
 * @Description: 开发期诊断日志：向数据目录 logs/dev.log 追加 JSON 行，超过 1MB 时截断重写
 * @Author: Yohann
 * @Date: 2026-12-24 15:00:00
 * @FilePath: /src/host/devlog.js
 */
import fs from 'node:fs'
import path from 'node:path'

export const MAX_DEV_LOG_BYTES = 1048576

/**
 * 创建开发日志写入器。写入永不抛错：失败时返回 false
 * @param {string} file 日志文件绝对路径
 * @param {{ maxBytes?: number }} [options]
 * @returns {{ file: string, write: (event: string, data?: unknown) => boolean }}
 */
export function createDevLog (file, options = {}) {
  const maxBytes = options.maxBytes > 0 ? options.maxBytes : MAX_DEV_LOG_BYTES

  /**
   * 追加一行 { time, event, data }
   * @param {string} event 事件名
   * @param {unknown} [data] 可 JSON 序列化的数据
   * @returns {boolean} 是否写入成功
   */
  function write (event, data = null) {
    try {
      const line = JSON.stringify({ time: new Date().toISOString(), event: String(event), data }) + '\n'
      fs.mkdirSync(path.dirname(file), { recursive: true })
      let size = 0
      try { size = fs.statSync(file).size } catch {}
      if (size + Buffer.byteLength(line) > maxBytes) fs.writeFileSync(file, line, 'utf8')
      else fs.appendFileSync(file, line, 'utf8')
      return true
    } catch {
      return false
    }
  }

  return { file, write }
}
