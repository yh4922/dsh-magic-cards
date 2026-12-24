/*
 * @Description: 规则引擎：数据源每出一次结果，对所属卡片的每条告警规则求值，结合冷却决定是否触发并依次执行动作；规则状态持久化到 rules-state.json
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/engine.js
 */
import { evaluateCondition, shouldFire } from '../shared/rules.js'
import { getPath, renderDeep } from '../shared/template.js'
import { deepEqual, isPlainObject } from '../shared/util.js'
import { createJsonFile } from './jsonfile.js'
import { stableStringify } from './stable.js'

export const RULES_STATE_VERSION = 1
/** 落盘节流（毫秒） */
export const RULES_FLUSH_MS = 5000
/** 「内容变化」条件要跨重启比较，所以把上一次的值落盘；超过这个大小（序列化后的字符数）的值不存 */
export const SEEN_MAX_CHARS = 2000

/**
 * 条件树里所有 changed 条件引用的字段路径
 * @param {unknown} cond
 * @param {string[]} [out]
 * @param {number} [depth]
 * @returns {string[]}
 */
function changedPaths (cond, out = [], depth = 0) {
  if (!isPlainObject(cond) || depth > 8) return out
  if (typeof cond.changed === 'string' && !out.includes(cond.changed)) out.push(cond.changed)
  for (const key of ['all', 'any']) {
    if (Array.isArray(cond[key])) cond[key].forEach(child => changedPaths(child, out, depth + 1))
  }
  if (isPlainObject(cond.sustained)) changedPaths(cond.sustained.cond, out, depth + 1)
  return out
}

/** 按点号路径写值（只用来把落盘的「上一次的值」还原成对象） */
function setPath (target, path, value) {
  const keys = path.split('.')
  let node = target
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i]
    if (key === '__proto__') return
    if (!isPlainObject(node[key]) && !Array.isArray(node[key])) node[key] = {}
    node = node[key]
  }
  const last = keys[keys.length - 1]
  if (last !== '__proto__') node[last] = value
}

/** 规则的签名：条件、动作、冷却任何一处改了，旧状态（上次触发时间、持续计时）就不再可信 */
const signatureOf = rule => stableStringify([rule.when ?? null, rule.actions ?? null, rule.cooldownMin ?? null])

/**
 * 创建规则引擎
 * @param {{
 *   file?: string,
 *   devlog?: { write: Function },
 *   now?: () => number,
 *   getCard: (cardId: string) => any,
 *   run: (card: any, action: any, options: object) => Promise<unknown>
 * }} options getCard 返回卡片的当前规格（只读）；run 即动作执行器的统一入口。不给 file 时状态只在内存里
 */
export function createEngine ({ file, devlog, now = Date.now, getCard, run } = {}) {
  if (typeof getCard !== 'function') throw new Error('createEngine 需要 getCard')
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }

  /** @type {Map<string, { rules: Record<string, { sig: string, lastFiredAt: number | null, since: Record<string, number>, matched: boolean }>, seen: Record<string, unknown> }>} 持久化的状态 */
  const states = new Map()
  /** @type {Map<string, { data: Record<string, unknown>, failures: Record<string, number>, known: Set<string> }>} 只在内存里的现场 */
  const live = new Map()
  /** @type {Map<string, Promise<void>>} 每张卡片一条动作执行队列，保证先后顺序 */
  const chains = new Map()
  const counters = { evaluated: 0, fired: 0 }
  let disposed = false

  const store = file
    ? createJsonFile({
      file,
      devlog,
      label: 'rules',
      throttleMs: RULES_FLUSH_MS,
      snapshot: () => ({ version: RULES_STATE_VERSION, cards: Object.fromEntries(states) })
    })
    : null

  const stateOf = cardId => {
    let state = states.get(cardId)
    if (!state) states.set(cardId, state = { rules: {}, seen: {} })
    return state
  }
  const liveOf = cardId => {
    let entry = live.get(cardId)
    if (!entry) live.set(cardId, entry = { data: {}, failures: {}, known: new Set() })
    return entry
  }

  /**
   * 从磁盘读入（同步，只在启动时调用）。损坏时从空开始：最坏的结果是冷却重新算，可能多提醒一次
   * @returns {{ cards: number }}
   */
  function load () {
    states.clear()
    const json = store?.read()
    if (isPlainObject(json) && json.version === RULES_STATE_VERSION && isPlainObject(json.cards)) {
      for (const cardId of Object.keys(json.cards)) {
        const raw = json.cards[cardId]
        if (!isPlainObject(raw)) continue
        const state = { rules: {}, seen: isPlainObject(raw.seen) ? raw.seen : {} }
        for (const ruleId of Object.keys(isPlainObject(raw.rules) ? raw.rules : {})) {
          const rule = raw.rules[ruleId]
          if (!isPlainObject(rule) || typeof rule.sig !== 'string') continue
          const since = {}
          for (const key of Object.keys(isPlainObject(rule.since) ? rule.since : {})) {
            if (Number.isFinite(rule.since[key])) since[key] = rule.since[key]
          }
          state.rules[ruleId] = { sig: rule.sig, lastFiredAt: Number.isFinite(rule.lastFiredAt) ? rule.lastFiredAt : null, since, matched: rule.matched === true }
        }
        states.set(cardId, state)
      }
    }
    return { cards: states.size }
  }

  /** 依次执行一条规则的全部动作。排在这张卡片的队列里；某个动作失败不影响后面的 */
  function fire (card, rule, data) {
    const tail = chains.get(card.id) ?? Promise.resolve()
    const job = tail.then(async () => {
      const actions = Array.isArray(rule.actions) ? rule.actions : []
      for (let index = 0; index < actions.length; index++) {
        if (disposed) return
        try {
          await run(card, actions[index], { trigger: 'rule', ruleId: rule.id, where: `rules.${rule.id}.actions.${index}`, data })
        } catch (err) {
          log('engine.action.failed', { cardId: card.id, ruleId: rule.id, index, message: err?.message || String(err) })
        }
      }
    })
    chains.set(card.id, job)
    job.then(() => { if (chains.get(card.id) === job) chains.delete(card.id) })
  }

  /**
   * 处理一次数据源结果（成功或失败；被跳过的不算结果，不要送进来）。不抛错
   * @param {{ cardId: string, sourceId: string, ok: boolean, data?: unknown, failures?: number }} result
   *   data 为该数据源的当前数据（失败时是上一次成功的数据）；failures 为连续失败次数
   */
  function handleResult (result) {
    if (disposed || !isPlainObject(result)) return
    try {
      const card = getCard(result.cardId)
      const rules = isPlainObject(card) && Array.isArray(card.rules) ? card.rules.filter(rule => isPlainObject(rule) && typeof rule.id === 'string') : []
      // 隐藏的卡片不求值；没有规则的卡片不必留着它的数据
      if (!isPlainObject(card) || card.hidden === true || rules.length === 0) {
        live.delete(result.cardId)
        return
      }
      const scene = liveOf(card.id)
      const state = stateOf(card.id)
      const prev = { ...scene.data }
      if (!scene.known.has(result.sourceId)) {
        // 重启后第一次拿到这个数据源的结果：内存里没有「上一次的值」，用落盘的补上，重启期间发生的变化才不会漏掉
        scene.known.add(result.sourceId)
        for (const path of Object.keys(state.seen)) {
          if (path.startsWith(`${result.sourceId}.`)) setPath(prev, path, state.seen[path])
        }
      }
      if (result.ok === true) scene.data[result.sourceId] = result.data ?? null
      scene.failures[result.sourceId] = result.ok === true ? 0 : (Number.isInteger(result.failures) ? result.failures : (scene.failures[result.sourceId] ?? 0) + 1)

      const t = now()
      const params = isPlainObject(card.params?.values) ? card.params.values : {}
      let dirty = false
      const tracked = []
      for (const rule of rules) {
        const sig = signatureOf(rule)
        let memo = state.rules[rule.id]
        if (!memo || memo.sig !== sig) {
          memo = state.rules[rule.id] = { sig, lastFiredAt: null, since: {}, matched: false }
          dirty = true
        }
        // 阈值可以写成 {{params.x}}：先展开参数再求值
        const when = renderDeep(rule.when, { params })
        changedPaths(rule.when, tracked)
        const outcome = evaluateCondition(when, { data: scene.data, prev, failures: scene.failures, now: t, state: { since: memo.since } })
        counters.evaluated++
        if (outcome.matched !== memo.matched || !deepEqual(outcome.state.since, memo.since)) dirty = true
        memo.matched = outcome.matched
        memo.since = outcome.state.since
        if (shouldFire({ matched: outcome.matched, lastFiredAt: memo.lastFiredAt, cooldownMin: rule.cooldownMin, now: t })) {
          memo.lastFiredAt = t
          dirty = true
          counters.fired++
          // 数据取一份浅拷贝：动作排队执行时，后来的结果不该改掉触发那一刻看到的内容
          fire(card, rule, { ...scene.data })
        }
      }
      if (result.ok === true) {
        for (const path of tracked) {
          if (!path.startsWith(`${result.sourceId}.`)) continue
          const value = getPath(scene.data, path)
          let size = Infinity
          try { size = value === undefined ? Infinity : JSON.stringify(value).length } catch {}
          if (size <= SEEN_MAX_CHARS) {
            if (!deepEqual(state.seen[path], value)) { state.seen[path] = value; dirty = true }
          } else if (Object.hasOwn(state.seen, path)) {
            delete state.seen[path]
            dirty = true
          }
        }
      }
      if (dirty) store?.touch()
    } catch (err) {
      log('engine.failed', { cardId: result.cardId, message: err?.message || String(err) })
    }
  }

  /**
   * 一张卡片各条规则的状态（给 runtime.rules）
   * @param {any} card
   * @returns {Record<string, { lastFiredAt: string | null, matched: boolean }>} 每条规则一项；规则改过或还没求过值时为 { null, false }
   */
  function statesOf (card) {
    const out = {}
    const state = isPlainObject(card) ? states.get(card.id) : undefined
    for (const rule of isPlainObject(card) && Array.isArray(card.rules) ? card.rules : []) {
      if (!isPlainObject(rule) || typeof rule.id !== 'string') continue
      const memo = state?.rules[rule.id]
      const valid = memo && memo.sig === signatureOf(rule)
      out[rule.id] = { lastFiredAt: valid && memo.lastFiredAt !== null ? new Date(memo.lastFiredAt).toISOString() : null, matched: valid ? memo.matched : false }
    }
    return out
  }

  /**
   * 卡片被修改后清理：已经不存在的规则、数据源，它们的状态不必留着
   * @param {any} card
   */
  function syncCard (card) {
    if (!isPlainObject(card) || typeof card.id !== 'string') return
    const state = states.get(card.id)
    const rules = Array.isArray(card.rules) ? card.rules.filter(isPlainObject) : []
    if (state) {
      const ids = new Set(rules.map(rule => rule.id))
      const paths = new Set(rules.flatMap(rule => changedPaths(rule.when)))
      let dirty = false
      for (const ruleId of Object.keys(state.rules)) {
        if (!ids.has(ruleId)) { delete state.rules[ruleId]; dirty = true }
      }
      for (const path of Object.keys(state.seen)) {
        if (!paths.has(path)) { delete state.seen[path]; dirty = true }
      }
      if (rules.length === 0) {
        states.delete(card.id)
        dirty = true
      }
      if (dirty) store?.touch()
    }
    const scene = live.get(card.id)
    if (scene) {
      const sourceIds = new Set((Array.isArray(card.sources) ? card.sources : []).map(source => source?.id))
      for (const sourceId of Object.keys(scene.data)) {
        if (!sourceIds.has(sourceId)) { delete scene.data[sourceId]; delete scene.failures[sourceId]; scene.known.delete(sourceId) }
      }
      if (rules.length === 0) live.delete(card.id)
    }
  }

  /**
   * 清掉一张卡片的全部状态（卡片被删除后调用）
   * @param {string} cardId
   * @returns {boolean}
   */
  function dropCard (cardId) {
    live.delete(cardId)
    const had = states.delete(cardId)
    if (had) store?.touch()
    return had
  }

  /** 等排队中的动作都执行完（测试用） */
  async function idle () {
    while (chains.size > 0) await Promise.all([...chains.values()])
  }

  /** 停止：不再求值，排队中的动作不再执行，状态同步落盘后关闭（之后不再写文件） */
  function dispose () {
    disposed = true
    store?.close()
  }

  return {
    load,
    handleResult,
    statesOf,
    syncCard,
    dropCard,
    idle,
    dispose,
    cardIds: () => [...states.keys()],
    stats: () => ({ ...counters, cards: states.size }),
    flushSync: () => store?.flushSync() ?? true,
    /** 最后一次落盘并关闭：之后的改动不再写文件（卸载时调用，见 jsonfile.js） */
    close: () => store?.close() ?? true
  }
}
