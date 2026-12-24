/*
 * @Description: 通知中心：保存最近 200 条通知，提供列表、已读、清空，向实时通道发 notify.new / notify.state，并按设置发系统桌面通知
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/notify.js
 */
import { randomUUID } from 'node:crypto'
import { NOTIFY_KEEP } from '../shared/limits.js'
import { isPlainObject } from '../shared/util.js'
import { createJsonFile } from './jsonfile.js'

export const NOTIFY_VERSION = 1
export const NOTIFY_LEVELS = Object.freeze(['info', 'ok', 'warn', 'err'])
export const NOTIFY_TITLE_MAX = 200
export const NOTIFY_BODY_MAX = 2000
/** 落盘节流（毫秒）：告警密集时不必每条都写一次文件 */
export const NOTIFY_FLUSH_MS = 2000

const cut = (value, max) => {
  const text = String(value ?? '').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/**
 * 创建通知中心
 * @param {{
 *   file?: string,
 *   devlog?: { write: Function },
 *   settings?: { get: () => { notify: { desktop: boolean, desktopAppId: string | null } } },
 *   desktop?: (input: { title: string, body?: string, appId?: string | null }) => Promise<{ ok: boolean, error?: string }>,
 *   now?: () => number,
 *   keep?: number
 * }} [options] desktop 为系统通知的发送函数，可注入（测试用桩）；不给则不发系统通知
 */
export function createNotifyCenter ({ file, devlog, settings, desktop, now = Date.now, keep = NOTIFY_KEEP } = {}) {
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  /** @type {Array<{ id: string, at: string, cardId?: string, cardTitle?: string, title: string, body?: string, level: string, read: boolean }>} 新的在前 */
  let items = []
  /** @type {Set<(frame: object) => void>} */
  const listeners = new Set()
  const store = file
    ? createJsonFile({ file, devlog, label: 'notify', throttleMs: NOTIFY_FLUSH_MS, snapshot: () => ({ version: NOTIFY_VERSION, items }) })
    : null

  const unreadCount = () => items.reduce((count, item) => count + (item.read ? 0 : 1), 0)

  function emit (frame) {
    for (const listener of listeners) {
      try { listener(frame) } catch (err) { log('notify.listener.failed', { message: err?.message || String(err) }) }
    }
  }

  /**
   * 从磁盘读入（同步，只在启动时调用）
   * @returns {{ count: number, unread: number }}
   */
  function load () {
    items = []
    const json = store?.read()
    if (isPlainObject(json) && json.version === NOTIFY_VERSION && Array.isArray(json.items)) {
      for (const raw of json.items) {
        if (!isPlainObject(raw) || typeof raw.id !== 'string' || typeof raw.title !== 'string') continue
        const item = { id: raw.id, at: String(raw.at ?? ''), title: raw.title, level: NOTIFY_LEVELS.includes(raw.level) ? raw.level : 'info', read: raw.read === true }
        if (typeof raw.cardId === 'string') item.cardId = raw.cardId
        if (typeof raw.cardTitle === 'string') item.cardTitle = raw.cardTitle
        if (typeof raw.body === 'string' && raw.body !== '') item.body = raw.body
        items.push(item)
        if (items.length >= keep) break
      }
    }
    return { count: items.length, unread: unreadCount() }
  }

  /**
   * 通知列表与未读数
   * @returns {{ list: object[], unread: number }} list 新的在前
   */
  function list () {
    return { list: items.map(item => ({ ...item })), unread: unreadCount() }
  }

  /**
   * 发一条通知：写入通知中心、推给所有页面，并按设置发系统通知。
   * 写入与推送是同步完成的；系统通知在后台发，结果在返回的 sent 里（不会 reject）。
   * @param {{ title: unknown, body?: unknown, level?: unknown, cardId?: string, cardTitle?: string, desktop?: boolean }} input
   *   desktop 为 false 时这一条不发系统通知（即使设置里开着）
   * @returns {{ item: object, unread: number, sent: Promise<{ ok: boolean, skipped?: string, error?: string, ms?: number }> }}
   */
  function push (input) {
    const source = isPlainObject(input) ? input : {}
    const item = {
      id: `n_${randomUUID()}`,
      at: new Date(now()).toISOString(),
      title: cut(source.title, NOTIFY_TITLE_MAX) || '（无标题）',
      level: NOTIFY_LEVELS.includes(source.level) ? source.level : 'info',
      read: false
    }
    if (typeof source.cardId === 'string' && source.cardId !== '') item.cardId = source.cardId
    if (typeof source.cardTitle === 'string' && source.cardTitle !== '') item.cardTitle = cut(source.cardTitle, NOTIFY_TITLE_MAX)
    const body = cut(source.body, NOTIFY_BODY_MAX)
    if (body !== '') item.body = body
    items.unshift(item)
    if (items.length > keep) items.length = keep
    store?.touch()
    const unread = unreadCount()
    emit({ type: 'notify.new', item: { ...item }, unread })

    let sent
    let config = null
    try { config = settings?.get()?.notify ?? null } catch {}
    if (typeof desktop !== 'function') sent = Promise.resolve({ ok: false, skipped: '系统通知不可用' })
    else if (source.desktop === false) sent = Promise.resolve({ ok: false, skipped: '这条通知不发系统通知' })
    else if (config && config.desktop === false) sent = Promise.resolve({ ok: false, skipped: '系统通知已在设置里关闭' })
    else {
      // 发送函数自己不该抛错，这里再兜一层：系统通知出任何问题都不影响通知中心
      sent = Promise.resolve()
        .then(() => desktop({ title: item.cardTitle ? `${item.cardTitle}：${item.title}` : item.title, body: item.body ?? '', appId: config?.desktopAppId ?? null }))
        .then(result => (isPlainObject(result) ? result : { ok: false, error: '发送函数没有返回结果' }))
        .catch(err => {
          const error = String(err?.message || err).slice(0, 300)
          log('notify.desktop.failed', { error })
          return { ok: false, error }
        })
    }
    return { item: { ...item }, unread, sent }
  }

  /**
   * 标记已读
   * @param {{ ids?: unknown, all?: unknown }} input
   * @returns {{ unread: number }}
   */
  function markRead (input) {
    const all = input?.all === true
    const ids = new Set(Array.isArray(input?.ids) ? input.ids.filter(id => typeof id === 'string') : [])
    let changed = 0
    for (const item of items) {
      if (item.read || !(all || ids.has(item.id))) continue
      item.read = true
      changed++
    }
    const unread = unreadCount()
    if (changed > 0) {
      store?.touch()
      emit({ type: 'notify.state', unread })
    }
    return { unread }
  }

  /**
   * 清空通知
   * @returns {{ unread: number }}
   */
  function clear () {
    if (items.length > 0) {
      items = []
      store?.touch()
      emit({ type: 'notify.state', unread: 0 })
    }
    return { unread: 0 }
  }

  /**
   * 订阅要推给页面的帧：{ type: 'notify.new', item, unread } 与 { type: 'notify.state', unread }
   * @param {(frame: object) => void} listener
   * @returns {() => void}
   */
  function on (listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  return { load, list, push, markRead, clear, on, unread: unreadCount, flushSync: () => store?.flushSync() ?? true, close: () => store?.close() ?? true }
}
