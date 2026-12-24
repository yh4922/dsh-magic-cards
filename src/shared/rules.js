/*
 * @Description: 告警规则的结构化条件：校验、求值（含「持续满足 N 分钟」的状态流转）与冷却判断
 * @Author: Yohann
 * @Date: 2026-12-24 15:30:00
 * @FilePath: /src/shared/rules.js
 */
import { RULE_DEPTH_MAX } from './limits.js'
import { getPath } from './template.js'
import { deepEqual, isPlainObject } from './util.js'

export const CONDITION_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'notContains', 'exists']

const NUMERIC_OPS = ['gt', 'gte', 'lt', 'lte']
const KINDS = ['all', 'any', 'field', 'changed', 'failures', 'sustained']

const isNonEmptyString = value => typeof value === 'string' && value.trim() !== ''

/**
 * 条件属于哪一种形态；不是恰好一种时返回 null
 * @param {unknown} cond
 * @returns {string | null}
 */
function kindOf (cond) {
  if (!isPlainObject(cond)) return null
  const present = KINDS.filter(kind => Object.hasOwn(cond, kind))
  return present.length === 1 ? present[0] : null
}

/**
 * 数值比较用的转换。
 * 比 Number() 更严格：null、空串、布尔、对象一律当作 NaN。
 * 抓取失败时字段常是 null 或空串，Number() 会把它们变成 0，导致「低于阈值」类告警误触发。
 * @param {unknown} value
 * @returns {number}
 */
function toNumber (value) {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && value.trim() !== '') return Number(value)
  return NaN
}

/**
 * eq / ne 用的相等判断：一侧是数字、另一侧是数字字符串时按数值比较
 * （网页抓到的数字通常是字符串），其余情况按深度相等。
 * @param {unknown} actual
 * @param {unknown} expected
 * @returns {boolean}
 */
function looseEqual (actual, expected) {
  if (deepEqual(actual, expected)) return true
  const mixed = (typeof actual === 'number' && typeof expected === 'string') ||
    (typeof actual === 'string' && typeof expected === 'number')
  if (!mixed) return false
  const a = toNumber(actual)
  const b = toNumber(expected)
  return !Number.isNaN(a) && a === b
}

/**
 * 递归校验一个条件节点
 * @param {unknown} cond
 * @param {number} depth 当前深度，根为 1
 * @param {string} at 用于错误消息的定位前缀
 * @param {string[]} errors
 */
function validateNode (cond, depth, at, errors) {
  if (depth > RULE_DEPTH_MAX) {
    errors.push(`${at}：条件嵌套不能超过 ${RULE_DEPTH_MAX} 层`)
    return
  }
  if (!isPlainObject(cond)) {
    errors.push(`${at}：条件必须是对象`)
    return
  }
  const kind = kindOf(cond)
  if (kind === null) {
    errors.push(`${at}：条件必须是 all、any、field 比较、changed、failures、sustained 之一，且只能是一种`)
    return
  }
  if (kind === 'all' || kind === 'any') {
    const list = cond[kind]
    // 空的 all 恒为真，会让规则每次都触发，直接判为不合法
    if (!Array.isArray(list) || list.length === 0) {
      errors.push(`${at}.${kind}：必须是非空数组`)
      return
    }
    list.forEach((child, index) => validateNode(child, depth + 1, `${at}.${kind}.${index}`, errors))
    return
  }
  if (kind === 'field') {
    if (!isNonEmptyString(cond.field)) errors.push(`${at}.field：必须是非空字符串`)
    if (!CONDITION_OPS.includes(cond.op)) {
      errors.push(`${at}.op：必须是 ${CONDITION_OPS.join('、')} 之一`)
      return
    }
    if (cond.op === 'exists') {
      if (cond.value !== undefined && typeof cond.value !== 'boolean') errors.push(`${at}.value：exists 的 value 只能是 true 或 false`)
      return
    }
    if (cond.value === undefined) {
      errors.push(`${at}.value：缺少比较值`)
    } else if (NUMERIC_OPS.includes(cond.op) && typeof cond.value !== 'number' && typeof cond.value !== 'string') {
      // 允许字符串：阈值可以写成 {{params.x}}，由宿主展开后再求值
      errors.push(`${at}.value：${cond.op} 的比较值必须是数字`)
    }
    return
  }
  if (kind === 'changed') {
    if (!isNonEmptyString(cond.changed)) errors.push(`${at}.changed：必须是非空的字段路径`)
    return
  }
  if (kind === 'failures') {
    const spec = cond.failures
    if (!isPlainObject(spec)) {
      errors.push(`${at}.failures：必须是 { source, count } 对象`)
      return
    }
    if (!isNonEmptyString(spec.source)) errors.push(`${at}.failures.source：必须是数据源 id`)
    if (!Number.isInteger(spec.count) || spec.count < 1) errors.push(`${at}.failures.count：必须是正整数`)
    return
  }
  const spec = cond.sustained
  if (!isPlainObject(spec)) {
    errors.push(`${at}.sustained：必须是 { cond, minutes } 对象`)
    return
  }
  if (typeof spec.minutes !== 'number' || !Number.isFinite(spec.minutes) || spec.minutes <= 0) {
    errors.push(`${at}.sustained.minutes：必须是正数`)
  }
  validateNode(spec.cond, depth + 1, `${at}.sustained.cond`, errors)
}

/**
 * 校验告警条件的结构
 * @param {unknown} when
 * @returns {string[]} 错误消息，空数组表示合法
 */
export function validateCondition (when) {
  const errors = []
  validateNode(when, 1, 'when', errors)
  return errors
}

/**
 * 单个字段比较
 * @param {{ field: string, op: string, value?: unknown }} cond
 * @param {unknown} data
 * @returns {boolean}
 */
function compare (cond, data) {
  const actual = getPath(data, cond.field)
  const expected = cond.value
  switch (cond.op) {
    case 'eq': return looseEqual(actual, expected)
    case 'ne': return !looseEqual(actual, expected)
    case 'exists': return (actual !== undefined && actual !== null) === (expected !== false)
    case 'contains':
    case 'notContains': {
      let found
      if (typeof actual === 'string' || typeof actual === 'number') found = String(actual).includes(String(expected))
      else if (Array.isArray(actual)) found = actual.some(item => looseEqual(item, expected))
      // 字段缺失或类型不对时两个运算都不匹配：数据缺失交给 failures 条件处理，不让 notContains 误报
      else return false
      return cond.op === 'contains' ? found : !found
    }
    default: {
      const a = toNumber(actual)
      const b = toNumber(expected)
      if (Number.isNaN(a) || Number.isNaN(b)) return false
      if (cond.op === 'gt') return a > b
      if (cond.op === 'gte') return a >= b
      if (cond.op === 'lt') return a < b
      if (cond.op === 'lte') return a <= b
      return false
    }
  }
}

/**
 * 递归求值。all / any 不做短路：sustained 子条件即使结果已定也要更新计时状态。
 * @param {unknown} cond
 * @param {{ data: any, prev: any, failures: any, now: number, since: Record<string, number>, next: Record<string, number> }} env
 * @param {string} key 节点在条件树里的位置，用作 sustained 状态的键
 * @param {number} depth
 * @returns {boolean}
 */
function evaluateNode (cond, env, key, depth) {
  if (depth > RULE_DEPTH_MAX) return false
  const kind = kindOf(cond)
  if (kind === null) return false
  if (kind === 'all' || kind === 'any') {
    const list = cond[kind]
    if (!Array.isArray(list) || list.length === 0) return false
    const results = list.map((child, index) => evaluateNode(child, env, `${key}.${kind}.${index}`, depth + 1))
    return kind === 'all' ? results.every(Boolean) : results.some(Boolean)
  }
  if (kind === 'field') {
    return typeof cond.field === 'string' && CONDITION_OPS.includes(cond.op) && compare(cond, env.data)
  }
  if (kind === 'changed') {
    const before = getPath(env.prev, cond.changed)
    // 没有上一次的值（首次抓取）不算变化，否则每张新卡片都会先告警一次
    if (before === undefined) return false
    return !deepEqual(getPath(env.data, cond.changed), before)
  }
  if (kind === 'failures') {
    const spec = cond.failures
    if (!isPlainObject(spec) || typeof spec.source !== 'string') return false
    const count = Object.hasOwn(env.failures, spec.source) ? Number(env.failures[spec.source]) : 0
    return Number.isInteger(spec.count) && spec.count >= 1 && count >= spec.count
  }
  const spec = cond.sustained
  if (!isPlainObject(spec)) return false
  const inner = evaluateNode(spec.cond, env, `${key}.sustained`, depth + 1)
  // 内层不成立：不写入 next，相当于清除计时
  if (!inner) return false
  const recorded = env.since[key]
  // 记录的起点晚于当前时间说明系统时钟被回拨，重新计时
  const since = typeof recorded === 'number' && recorded <= env.now ? recorded : env.now
  env.next[key] = since
  const minutes = typeof spec.minutes === 'number' && spec.minutes > 0 ? spec.minutes : NaN
  return env.now - since >= minutes * 60000
}

/**
 * 对条件求值
 * @param {unknown} when
 * @param {{ data?: Record<string, unknown>, prev?: Record<string, unknown> | null, failures?: Record<string, number>, now?: number, state?: { since?: Record<string, number> } | null }} [ctx]
 * @returns {{ matched: boolean, state: { since: Record<string, number> } }} state 交给下次调用；规则内容变化时调用方应丢弃旧 state
 */
export function evaluateCondition (when, ctx = {}) {
  const source = isPlainObject(ctx) ? ctx : {}
  const env = {
    data: isPlainObject(source.data) ? source.data : {},
    prev: isPlainObject(source.prev) ? source.prev : null,
    failures: isPlainObject(source.failures) ? source.failures : {},
    now: typeof source.now === 'number' && Number.isFinite(source.now) ? source.now : Date.now(),
    since: isPlainObject(source.state) && isPlainObject(source.state.since) ? source.state.since : {},
    next: {}
  }
  const matched = evaluateNode(when, env, '$', 1)
  return { matched, state: { since: env.next } }
}

/**
 * 条件成立后是否真的触发动作（冷却判断）
 * @param {{ matched: boolean, lastFiredAt?: number | null, cooldownMin?: number, now?: number }} input
 * @returns {boolean}
 */
export function shouldFire ({ matched, lastFiredAt = null, cooldownMin = 0, now = Date.now() } = {}) {
  if (matched !== true) return false
  if (typeof lastFiredAt !== 'number' || !Number.isFinite(lastFiredAt)) return true
  // 上次触发时间在未来说明时钟被回拨，记录已不可信，按未触发过处理
  if (lastFiredAt > now) return true
  const cooldown = typeof cooldownMin === 'number' && cooldownMin > 0 ? cooldownMin : 0
  return now - lastFiredAt >= cooldown * 60000
}
