/*
 * @Description: 撤销栈：隐藏、删除、一键排版后的几秒内可以撤销，过期的条目自动作废
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/undo.js
 */

/** 撤销提示停留的时间，也是撤销条目的有效期（毫秒） */
export const UNDO_TTL_MS = 6000

/**
 * 创建撤销栈。提示条一次只显示最新的一条，但几秒内连续做了几件事时，Ctrl+Z 可以按倒序逐个撤销
 * @param {{ ttl?: number, limit?: number, now?: () => number }} [options] limit 为最多保留的条数；now 供测试注入时间
 */
export function createUndoStack ({ ttl = UNDO_TTL_MS, limit = 20, now = Date.now } = {}) {
  /** @type {Array<{ id: number, label: string, undo: () => unknown, at: number, expiresAt: number }>} */
  let entries = []
  let seq = 0

  /** 丢掉过期的条目 */
  function prune () {
    const time = now()
    entries = entries.filter(entry => entry.expiresAt > time)
  }

  /**
   * 记录一次可撤销的操作
   * @param {{ label: string, undo: () => unknown }} input undo 执行撤销，可以是异步的
   * @returns {{ id: number, label: string, undo: () => unknown, at: number, expiresAt: number }}
   */
  function push ({ label, undo }) {
    prune()
    const at = now()
    const entry = { id: ++seq, label: String(label ?? ''), undo, at, expiresAt: at + ttl }
    entries.push(entry)
    if (entries.length > limit) entries = entries.slice(entries.length - limit)
    return entry
  }

  /**
   * 取出指定的条目（提示条上的「撤销」按钮用）。取出即移除，同一条不会被撤销两次
   * @param {number} id
   * @returns {ReturnType<typeof push> | null} 已过期、已取走或不存在时返回 null
   */
  function take (id) {
    prune()
    const index = entries.findIndex(entry => entry.id === id)
    return index === -1 ? null : entries.splice(index, 1)[0]
  }

  /**
   * 取出最近的一条（Ctrl+Z 用）
   * @returns {ReturnType<typeof push> | null}
   */
  function pop () {
    prune()
    return entries.pop() ?? null
  }

  return {
    push,
    take,
    pop,
    prune,
    /** 最近的一条，不取出 */
    peek () {
      prune()
      return entries[entries.length - 1] ?? null
    },
    size () {
      prune()
      return entries.length
    },
    clear () {
      entries = []
    }
  }
}
