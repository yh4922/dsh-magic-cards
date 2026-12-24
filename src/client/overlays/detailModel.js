/*
 * @Description: 详情抽屉的数据整理（纯函数）：历史序列与图表坐标、统计、定时与告警规则的文字描述、各数据源的状态行（含待授权、待填密钥）、运行记录（成功 / 失败 / 已跳过 / 待授权 / 不可用）
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/detailModel.js
 */
import { statusKind } from '../board/model.js'
import { t } from '../i18n.js'
import { round, toText, toTime } from '../widgets/calc.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const pad2 = value => String(value).padStart(2, '0')

/** 图表画布：尺寸取自设计稿详情抽屉里的走势图，上下各留 14 像素给最高、最低处的描边与圆点 */
export const CHART_BOX = Object.freeze({ width: 346, height: 132, top: 14, bottom: 14 })
/** 原始数据最多显示的字符数，再长就截断（抽屉里放不下，也没人会读完） */
export const RAW_MAX_CHARS = 20000
/** 抽屉开着期间有新数据到达时，运行记录最多隔这么久重新拉一次 */
export const RUNS_REFRESH_MS = 5000
/** 宿主给「待授权」的数据源写的原因就是这三个字（src/host/scheduler.js），别的待确认原因（如密钥的使用位置待确认）各有各的说法 */
const HOST_PENDING_TEXT = '待授权'

/**
 * 数字的展示文本：最多两位小数，整数部分加千分位。不用 toLocaleString，结果不随机器语言变化
 * @param {unknown} value
 * @returns {string} 不是有限数字时返回空串
 */
export function formatNumber (value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  const [whole, fraction] = String(Math.abs(round(value, 2))).split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${value < 0 && round(value, 2) !== 0 ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`
}

/**
 * 秒数的文字描述，取能整除的最大单位（1800 → 30 分钟）
 * @param {number} seconds
 * @returns {string}
 */
export function durationText (seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return ''
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600} ${t('unitHourLong')}`
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} ${t('unitMinLong')}`
  return `${round(seconds, 1)} ${t('unitSecLong')}`
}

/**
 * 星期几的名称
 * @param {number} day 1–7，1 为周一，7 为周日（与卡片规格一致）
 * @returns {string}
 */
export function weekdayName (day) {
  // 文案里的星期从周日开始排，规格里的 7（周日）对应第 0 个
  return t('weekdays').split(',')[day % 7] ?? String(day)
}

/**
 * 定时配置的文字描述
 * @param {unknown} schedule
 * @returns {string}
 */
export function describeSchedule (schedule) {
  if (!isObject(schedule) || schedule.mode === 'manual') return t('schedManual')
  if (schedule.mode === 'interval') {
    const unit = { s: 'unitSecLong', m: 'unitMinLong', h: 'unitHourLong' }[schedule.unit]
    return unit ? t('schedEvery', { n: toText(schedule.every), unit: t(unit) }) : t('schedManual')
  }
  if (schedule.mode === 'times') {
    const parts = (Array.isArray(schedule.times) ? schedule.times : []).filter(isObject).map(entry => {
      const at = toText(entry.at)
      if (entry.days === 'daily') return t('schedDaily', { time: at })
      const days = (Array.isArray(entry.days) ? entry.days : []).map(weekdayName).join('、')
      return t('schedWeekly', { days, time: at })
    })
    return parts.length > 0 ? parts.join('，') : t('schedManual')
  }
  return t('schedManual')
}

/**
 * 取这张卡片第一条有历史的序列：先按数据源声明的 history.field 找，找不到再用运行时里第一条非空的
 * @param {any} card
 * @param {any} runtime
 * @returns {{ key: string, points: Array<[number, number]> } | null} 没有任何历史时返回 null
 */
export function pickHistory (card, runtime) {
  const history = isObject(runtime?.history) ? runtime.history : {}
  const clean = key => (Array.isArray(history[key]) ? history[key] : [])
    .filter(point => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]))
    .map(point => [point[0], point[1]])
  const declared = (Array.isArray(card?.sources) ? card.sources : [])
    .filter(source => isObject(source) && isObject(source.history) && typeof source.history.field === 'string' && source.history.field)
    .map(source => `${source.id}.${source.history.field}`)
  for (const key of [...declared, ...Object.keys(history)]) {
    if (!Object.hasOwn(history, key)) continue
    const points = clean(key)
    if (points.length > 0) return { key, points }
  }
  return null
}

/**
 * 当前 / 最高 / 最低
 * @param {Array<[number, number]>} points
 * @returns {{ current: number, max: number, min: number } | null}
 */
export function historyStats (points) {
  if (!Array.isArray(points) || points.length === 0) return null
  let max = -Infinity
  let min = Infinity
  for (const [, value] of points) {
    if (value > max) max = value
    if (value < min) min = value
  }
  return { current: points[points.length - 1][1], max, min }
}

/**
 * 横轴上的时间文本：跨度不到两天时写「时:分」，更长写「月-日」
 * @param {number} at
 * @param {number} span 整条序列的时间跨度（毫秒）
 * @returns {string}
 */
function axisTime (at, span) {
  const date = new Date(at)
  return span < 2 * 86400000
    ? `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
    : `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/**
 * 把历史序列换算成图表：折线坐标（横向按时间比例）、纵轴刻度、横轴的起止与中间时刻
 * @param {Array<[number, number]>} points 按时间从旧到新
 * @param {{ width: number, height: number, top: number, bottom: number }} [box]
 * @returns {{ line: Array<[number, number]>, ticks: Array<{ value: number, text: string, y: number }>, labels: string[] } | null} 没有数据时返回 null
 */
export function historyChart (points, box = CHART_BOX) {
  const stats = historyStats(points)
  if (!stats) return null
  const { max, min } = stats
  const usable = box.height - box.top - box.bottom
  const span = max - min
  // 所有值相等时画在纵向中间，刻度也只有一个
  const yOf = value => round(span === 0 ? box.top + usable / 2 : box.top + (1 - (value - min) / span) * usable)
  const start = points[0][0]
  const end = points[points.length - 1][0]
  const duration = end - start
  const line = points.length === 1 || duration <= 0
    ? [[0, yOf(points[points.length - 1][1])], [box.width, yOf(points[points.length - 1][1])]]
    : points.map(([at, value]) => [round(((at - start) / duration) * box.width), yOf(value)])
  // 刻度是把范围三等分算出来的，直接显示会带一串小数；按范围大小决定留几位，范围越小留得越多
  const digits = span >= 20 || span === 0 ? 0 : (span >= 2 ? 1 : 2)
  const tick = value => ({ value, text: formatNumber(span === 0 ? value : round(value, digits)), y: yOf(value) })
  const ticks = span === 0
    ? [tick(max)]
    : [0, 1, 2, 3].map(step => tick(max - (span * step) / 3))
  const labels = duration <= 0
    ? [axisTime(end, 0)]
    : [0, 1, 2, 3, 4].map(step => axisTime(start + (duration * step) / 4, duration))
  // 相邻的时间文本相同（跨度很短）时只留起止，免得横轴上一排一样的字
  const distinct = labels.every((label, index) => index === 0 || label !== labels[index - 1])
  return { line, ticks, labels: distinct ? labels : [labels[0], labels[labels.length - 1]] }
}

/**
 * 卡片内容里的第一个数值指标，作为详情抽屉顶部的主数值
 * @param {Array<Record<string, any>>} children board/model.js 的 renderChildren 结果
 * @returns {Record<string, any> | null}
 */
export function mainMetric (children) {
  return (Array.isArray(children) ? children : []).find(child => child.type === 'metric' && toText(child.value) !== '') ?? null
}

/**
 * 各数据源的状态行：类型、定时、上次运行的结果与时间
 * @param {any} card
 * @param {any} runtime
 * @returns {Array<{ id: string, type: string, typeText: string, schedule: string, kind: 'never' | 'pending' | 'secret' | 'unavailable' | 'skipped' | 'err' | 'ok', state: 'ok' | 'err' | 'off', label: string, reason: string, secretKey: string | null, ran: boolean, at: number | null, text: string }>}
 * kind 是上次运行的结论，label 是它的名称（成功 / 失败 / 已跳过 / 待授权 / 待填密钥 / 不可用 / 尚未运行），reason 是宿主给的原因；
 * secretKey 是待填的密钥参数键（只有待填密钥时有，界面据此给出「去填写」）；text 是连名称带原因的一句话；ran 为假表示这个数据源还没有任何运行记录
 */
export function sourceRows (card, runtime) {
  const status = isObject(runtime?.status) ? runtime.status : {}
  const filled = isObject(runtime?.secrets) ? runtime.secrets : {}
  return (Array.isArray(card?.sources) ? card.sources : []).filter(isObject).map(source => {
    const id = toText(source.id)
    let last = isObject(status[id]) ? status[id] : null
    // 密钥刚填好、数据源还没重跑出结果：旧状态里的「待填密钥」已经不成立，按还没有运行记录显示（与卡片上的标签同一口径）
    if (statusKind(last) === 'secret' && filled[last.needsSecret] === true) last = null
    const type = toText(source.type)
    const kind = statusKind(last)
    const reason = last ? toText(last.error) : ''
    let state = 'off'
    let text = t('runNever')
    let label = t('runNever')
    if (kind === 'pending') {
      // pending 的数据源还没出结果：宿主给了原因（如「待授权」）就用它，否则是正在运行
      text = reason || t('runPending')
      label = reason ? t('pendingAuth') : t('runPending')
    } else if (kind === 'secret') {
      // 等用户填密钥，和待授权一样不是失败；原因里说的是哪个密钥，留着
      label = t('needsSecret')
      text = reason || label
    } else if (kind === 'unavailable' || kind === 'skipped') {
      // 被跳过、用不了都不是失败：没有真的去抓，上次成功的数据还留着
      label = t(kind === 'skipped' ? 'runSkipped' : 'unavailable')
      text = reason ? t(kind === 'skipped' ? 'runSkippedWhy' : 'runUnavailableWhy', { reason }) : label
    } else if (kind === 'err') {
      state = 'err'
      text = reason || t('runFailed')
      label = t('runFailed')
    } else if (kind === 'ok') {
      state = 'ok'
      text = label = t('runOk')
    }
    return {
      id,
      type,
      typeText: t(`srcType_${type}`) === `srcType_${type}` ? type : t(`srcType_${type}`),
      schedule: describeSchedule(source.schedule),
      kind,
      state,
      label,
      // 待授权的原因若就是「待授权」三个字，和名称重复，不再说一遍；说了具体在等什么的（密钥的使用位置待确认）照常显示
      reason: kind === 'pending' && (reason === HOST_PENDING_TEXT || reason === label) ? '' : reason,
      secretKey: kind === 'secret' ? last.needsSecret : null,
      ran: last !== null,
      at: last ? toTime(last.at) : null,
      text
    }
  })
}

/** 比较运算的文案键 */
const OP_KEYS = { eq: 'opEq', ne: 'opNe', gt: 'opGt', gte: 'opGte', lt: 'opLt', lte: 'opLte', contains: 'opContains', notContains: 'opNotContains' }

/**
 * 把告警条件拆成一串词：pill 为真的画成胶囊（字段、比较），其余是连接词（且 / 或）
 * @param {unknown} when
 * @param {number} [depth] 内部递归用
 * @returns {Array<{ text: string, pill: boolean }>}
 */
export function describeCondition (when, depth = 0) {
  if (!isObject(when) || depth > 8) return []
  const pill = text => ({ text, pill: true })
  for (const kind of ['all', 'any']) {
    if (!Array.isArray(when[kind])) continue
    const out = []
    when[kind].forEach((child, index) => {
      const part = describeCondition(child, depth + 1)
      if (part.length === 0) return
      if (out.length > 0 && index > 0) out.push({ text: t(kind === 'all' ? 'ruleAnd' : 'ruleOr'), pill: false })
      out.push(...part)
    })
    return out
  }
  if (typeof when.changed === 'string') return [pill(when.changed), pill(t('ruleChanged'))]
  if (isObject(when.failures)) return [pill(toText(when.failures.source)), pill(t('ruleFailures', { n: toText(when.failures.count) }))]
  if (isObject(when.sustained)) {
    return [...describeCondition(when.sustained.cond, depth + 1), pill(t('ruleSustained', { n: toText(when.sustained.minutes) }))]
  }
  if (typeof when.field === 'string') {
    if (when.op === 'exists') return [pill(when.field), pill(t(when.value === false ? 'opMissing' : 'opExists'))]
    const key = OP_KEYS[when.op]
    return [pill(when.field), pill(key ? t(key, { v: toText(when.value) }) : `${toText(when.op)} ${toText(when.value)}`)]
  }
  return []
}

/**
 * 一条告警规则的只读展示内容
 * @param {unknown} rule
 * @param {Record<string, { lastFiredAt?: unknown, matched?: unknown }>} [states] runtime.rules：各条规则的上次触发时间与当前是否满足
 * @returns {{ id: string, when: Array<{ text: string, pill: boolean }>, actions: string[], cooldown: string, firedAt: number | null, matched: boolean | null }}
 * firedAt 为 null 表示没触发过（或宿主没给状态）；matched 为 null 表示不知道当前是否满足
 */
export function describeRule (rule, states) {
  const source = isObject(rule) ? rule : {}
  const actions = (Array.isArray(source.actions) ? source.actions : []).filter(isObject).map(action => {
    const key = `act_${toText(action.type)}`
    return t(key) === key ? toText(action.type) : t(key)
  })
  const minutes = typeof source.cooldownMin === 'number' && Number.isFinite(source.cooldownMin) ? source.cooldownMin : 0
  const id = toText(source.id)
  const state = isObject(states) && Object.hasOwn(states, id) && isObject(states[id]) ? states[id] : null
  return {
    id,
    when: describeCondition(source.when),
    actions,
    cooldown: minutes > 0 ? t('ruleCooldown', { text: durationText(minutes * 60) }) : t('ruleNoCooldown'),
    firedAt: state ? toTime(state.lastFiredAt) : null,
    matched: state && typeof state.matched === 'boolean' ? state.matched : null
  }
}

/**
 * 耗时的文字：不到一秒写毫秒，否则写秒（一位小数）
 * @param {unknown} ms
 * @returns {string} 不是有效的耗时时返回空串
 */
export function elapsedText (ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return ''
  return ms < 1000 ? t('elapsedMs', { n: Math.round(ms) }) : t('elapsedSec', { n: round(ms / 1000, 1) })
}

/**
 * 运行记录的展示行。数据源执行与动作执行分开标注；失败、跳过、不可用、待授权都带上原因
 * @param {unknown} list GET /cards/:id/runs 的 list（新的在前）
 * @returns {Array<{ key: string, kind: 'source' | 'action', result: 'ok' | 'err' | 'skipped' | 'pending' | 'unavailable', at: number | null, state: 'ok' | 'err' | 'warn' | 'off', label: string, text: string, elapsed: string, count: number }>}
 * result 是这次运行的结论；state 是状态点的样式：ok 成功、err 失败、warn 待授权、off 跳过或不可用（没有真的执行）
 */
export function runRows (list) {
  return (Array.isArray(list) ? list : []).filter(isObject).map((run, index) => {
    const isAction = run.kind === 'action'
    // skipped 可以是原因文字，也可以只是一个 true
    const skipped = typeof run.skipped === 'string' ? run.skipped : ''
    const reason = toText(run.message) || toText(run.error)
    let state = 'ok'
    let result = 'ok'
    let text
    if (run.pending === true) {
      state = 'warn'
      result = 'pending'
      text = t('runAuthPending')
    } else if (run.unavailable === true) {
      // 不可用的记录同时带着 skipped（原因在里面）：先于「已跳过」判断
      state = 'off'
      result = 'unavailable'
      text = skipped || reason ? t('runUnavailableWhy', { reason: skipped || reason }) : t('unavailable')
    } else if (skipped || run.skipped === true) {
      state = 'off'
      result = 'skipped'
      text = skipped ? t('runSkippedWhy', { reason: skipped }) : t('runSkipped')
    } else if (run.ok === false) {
      state = 'err'
      result = 'err'
      text = reason || t('runFailed')
    } else {
      text = reason || t('runOk')
    }
    let label
    if (isAction) {
      const type = toText(run.type) || toText(run.action)
      const name = t(`act_${type}`) === `act_${type}` ? type : t(`act_${type}`)
      const trigger = run.trigger === 'rule'
        ? t('runByRule', { id: toText(run.ruleId) })
        : t(run.trigger === 'test' ? 'runByTest' : 'runByClick')
      label = t('runAction', { name, trigger })
    } else {
      label = t('runSource', { id: toText(run.sourceId) })
    }
    const at = toTime(run.at)
    return {
      key: `${index}:${toText(run.at)}`,
      kind: isAction ? 'action' : 'source',
      result,
      at,
      state,
      label,
      text,
      elapsed: elapsedText(run.ms),
      count: Number.isInteger(run.count) && run.count > 1 ? run.count : 1
    }
  })
}

/**
 * 原始数据的格式化 JSON
 * @param {unknown} data runtime.data
 * @returns {{ text: string, truncated: boolean }}
 */
export function rawJson (data) {
  let text = ''
  try {
    text = JSON.stringify(data ?? {}, null, 2) ?? ''
  } catch {
    text = String(data)
  }
  return text.length > RAW_MAX_CHARS ? { text: text.slice(0, RAW_MAX_CHARS), truncated: true } : { text, truncated: false }
}
