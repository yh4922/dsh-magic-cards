/*
 * @Description: 「建卡会话 → 所属项目」的对应表：在某个项目里发起的建卡会话，之后在这个会话里创建的卡片自动关联到该项目。内存为准，改动即落盘，最多保留 200 条
 * @Author: Yohann
 * @Date: 2026-12-24 22:40:00
 * @FilePath: /src/host/sessionmap.js
 */
import { isPlainObject } from '../shared/util.js'
import { createJsonFile } from './jsonfile.js'

export const SESSION_MAP_VERSION = 1
/** 最多记这么多个会话，超出时丢最旧的：会话用完就没用了，这张表不该无限长大 */
export const SESSION_MAP_MAX = 200

const isId = value => typeof value === 'string' && value !== '' && value.length <= 200

/**
 * 创建会话与项目的对应表
 * @param {{ file?: string, devlog?: { write: Function }, max?: number }} [options] 不给 file 时只在内存里记
 */
export function createSessionProjects ({ file, devlog, max = SESSION_MAP_MAX } = {}) {
  /** @type {Map<string, string>} 会话 id → 项目 id，旧的在前 */
  const map = new Map()
  const store = file
    ? createJsonFile({ file, devlog, label: 'session-projects', snapshot: () => ({ version: SESSION_MAP_VERSION, sessions: [...map] }) })
    : null

  /**
   * 从磁盘读入（同步，只在启动时调用）。文件损坏时从空开始：最坏的结果是新卡片没有自动关联项目
   * @returns {{ sessions: number }}
   */
  function load () {
    map.clear()
    const json = store?.read()
    if (isPlainObject(json) && json.version === SESSION_MAP_VERSION && Array.isArray(json.sessions)) {
      for (const pair of json.sessions.slice(-max)) {
        if (Array.isArray(pair) && isId(pair[0]) && isId(pair[1])) map.set(pair[0], pair[1])
      }
    }
    return { sessions: map.size }
  }

  /**
   * 记下一个会话所属的项目。同一个会话重复登记时以最后一次为准，并挪到最新的位置
   * @param {unknown} sessionId
   * @param {unknown} projectId
   * @returns {boolean} 是否记下了
   */
  function set (sessionId, projectId) {
    if (!isId(sessionId) || !isId(projectId)) return false
    map.delete(sessionId)
    map.set(sessionId, projectId)
    while (map.size > max) map.delete(map.keys().next().value)
    store?.touch()
    return true
  }

  /**
   * 会话所属的项目
   * @param {unknown} sessionId
   * @returns {string | null}
   */
  function get (sessionId) {
    return typeof sessionId === 'string' ? (map.get(sessionId) ?? null) : null
  }

  return {
    load,
    set,
    get,
    size: () => map.size,
    flushSync: () => store?.flushSync() ?? true,
    /** 最后一次落盘并关闭：之后的改动不再写文件（卸载时调用，见 jsonfile.js） */
    close: () => store?.close() ?? true
  }
}
