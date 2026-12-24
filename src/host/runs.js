/*
 * @Description: 运行记录：每张卡片保留最近 50 条数据源执行与动作执行的记录，连续相同的合并成一条，节流落盘到 runs.json
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/runs.js
 */
import { isPlainObject } from '../shared/util.js'
import { createJsonFile } from './jsonfile.js'

export const RUNS_VERSION = 1
/** 每张卡片保留的记录条数 */
export const RUNS_KEEP = 50
/** 落盘间隔（毫秒）：系统卡片每两秒就有一条，没必要跟着写文件 */
export const RUNS_FLUSH_MS = 60000

const TEXT_MAX = 500
const cut = value => {
  const text = String(value ?? '')
  return text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1)}…` : text
}

/** 判断两条记录「是不是同一件事又发生了一次」用的键：除时间、耗时、次数以外的全部内容 */
function sameKey (entry) {
  const { at, ms, count, ...rest } = entry
  return JSON.stringify(rest)
}

/**
 * 创建运行记录
 * @param {{ file?: string, devlog?: { write: Function }, now?: () => number, keep?: number }} [options] 不给 file 时只在内存里保留
 */
export function createRuns ({ file, devlog, now = Date.now, keep = RUNS_KEEP } = {}) {
  /** @type {Map<string, object[]>} 卡片 id → 记录，旧的在前 */
  const cards = new Map()
  const store = file
    ? createJsonFile({
      file,
      devlog,
      label: 'runs',
      throttleMs: RUNS_FLUSH_MS,
      snapshot: () => ({ version: RUNS_VERSION, cards: Object.fromEntries(cards) })
    })
    : null

  /**
   * 从磁盘读入（同步，只在启动时调用）
   * @returns {{ cards: number }}
   */
  function load () {
    cards.clear()
    const json = store?.read()
    if (isPlainObject(json) && json.version === RUNS_VERSION && isPlainObject(json.cards)) {
      for (const cardId of Object.keys(json.cards)) {
        const list = Array.isArray(json.cards[cardId]) ? json.cards[cardId].filter(item => isPlainObject(item) && typeof item.at === 'string' && typeof item.kind === 'string') : []
        if (list.length > 0) cards.set(cardId, list.slice(-keep))
      }
    }
    return { cards: cards.size }
  }

  /**
   * 追加一条记录。与这张卡片上「同一件事」的最近一条内容相同时不新增，只把那一条的时间更新、次数加一并挪到最后：
   * 每两秒成功一次的数据源否则会把 50 条全占满，真正值得看的失败与动作记录就被挤掉了。
   * @param {string} cardId
   * @param {object} entry 不含 at / count
   * @param {(item: object) => boolean} sameThing 哪些记录算「同一件事」（同一个数据源，或同一处动作）
   */
  function append (cardId, entry, sameThing) {
    if (typeof cardId !== 'string' || cardId === '') return
    let list = cards.get(cardId)
    if (!list) cards.set(cardId, list = [])
    const at = new Date(now()).toISOString()
    let index = -1
    for (let i = list.length - 1; i >= 0; i--) {
      if (sameThing(list[i])) { index = i; break }
    }
    if (index !== -1 && sameKey(list[index]) === sameKey(entry)) {
      const [hit] = list.splice(index, 1)
      list.push({ ...hit, ...entry, at, count: (hit.count ?? 1) + 1 })
    } else {
      list.push({ ...entry, at, count: 1 })
      if (list.length > keep) list.splice(0, list.length - keep)
    }
    store?.touch()
  }

  /**
   * 记一次数据源执行
   * @param {{ cardId: string, sourceId: string, ok: boolean, ms?: number, error?: string, skipped?: string, pending?: boolean, unavailable?: boolean }} result
   *   skipped 为没执行的原因（待授权、密钥未设置、浏览器未运行、AI 次数用完等）；pending 标出其中的「待授权」，unavailable 标出「当前环境做不了」
   */
  function recordSource (result) {
    if (!isPlainObject(result)) return
    const entry = { kind: 'source', sourceId: String(result.sourceId ?? ''), ok: result.ok === true }
    if (typeof result.skipped === 'string' && result.skipped !== '') {
      // 被跳过的不记耗时：它不是一次执行，而且耗时每次不同会让连续的「已跳过」合并不到一条里
      entry.skipped = cut(result.skipped)
      if (result.pending === true) entry.pending = true
      if (result.unavailable === true) entry.unavailable = true
    } else {
      if (Number.isFinite(result.ms)) entry.ms = Math.max(0, Math.round(result.ms))
      if (!entry.ok && result.error !== undefined) entry.error = cut(result.error)
    }
    append(result.cardId, entry, item => item.kind === 'source' && item.sourceId === entry.sourceId)
  }

  /**
   * 记一次动作执行
   * @param {{ cardId: string, trigger: string, ruleId?: string, where?: string, type: string, ok: boolean, pending?: boolean, skipped?: boolean, message?: string }} result
   */
  function recordAction (result) {
    if (!isPlainObject(result)) return
    const entry = { kind: 'action', trigger: String(result.trigger ?? ''), where: String(result.where ?? ''), type: String(result.type ?? ''), ok: result.ok === true, message: cut(result.message) }
    if (typeof result.ruleId === 'string' && result.ruleId !== '') entry.ruleId = result.ruleId
    if (result.pending === true) entry.pending = true
    if (result.skipped === true) entry.skipped = true
    append(result.cardId, entry, item => item.kind === 'action' && item.where === entry.where && item.trigger === entry.trigger)
  }

  /**
   * 一张卡片的运行记录
   * @param {string} cardId
   * @returns {object[]} 新的在前
   */
  function list (cardId) {
    return (cards.get(cardId) ?? []).map(item => ({ ...item })).reverse()
  }

  /**
   * 清掉一张卡片的记录（卡片被删除后调用）
   * @param {string} cardId
   * @returns {boolean}
   */
  function dropCard (cardId) {
    const had = cards.delete(cardId)
    if (had) store?.touch()
    return had
  }

  return { load, recordSource, recordAction, list, dropCard, cardIds: () => [...cards.keys()], flushSync: () => store?.flushSync() ?? true, close: () => store?.close() ?? true }
}
