/*
 * @Description: 定时表达的校验、最小间隔约束与下次执行时间计算（按间隔 / 固定时刻 / 仅手动）
 * @Author: Yohann
 * @Date: 2026-12-24 15:30:00
 * @FilePath: /src/shared/schedule.js
 */
import { MIN_INTERVAL_SEC, TIMES_MAX } from './limits.js'
import { cloneJson, isPlainObject } from './util.js'

const UNIT_SEC = { s: 1, m: 60, h: 3600 }
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const WEEK_MINUTES = 7 * 24 * 60

/**
 * 某数据源类型的最小间隔（秒）；类型未知时返回 null，表示不做下限约束
 * @param {string} [sourceType]
 * @returns {number | null}
 */
function minSeconds (sourceType) {
  return typeof sourceType === 'string' && Object.hasOwn(MIN_INTERVAL_SEC, sourceType)
    ? MIN_INTERVAL_SEC[sourceType]
    : null
}

/**
 * 把秒数换成能整除的最大单位，界面上显示「30 分钟」而不是「1800 秒」
 * @param {number} seconds
 * @returns {{ every: number, unit: 's' | 'm' | 'h' }}
 */
function toEveryUnit (seconds) {
  if (seconds % 3600 === 0) return { every: seconds / 3600, unit: 'h' }
  if (seconds % 60 === 0) return { every: seconds / 60, unit: 'm' }
  return { every: seconds, unit: 's' }
}

/**
 * 秒数的中文表述，用于错误消息
 * @param {number} seconds
 * @returns {string}
 */
function describeSeconds (seconds) {
  const { every, unit } = toEveryUnit(seconds)
  return `${every} ${{ s: '秒', m: '分钟', h: '小时' }[unit]}`
}

/**
 * days 是否合法：'daily' 或由 1–7 组成的非空整数数组（1 = 周一，7 = 周日）
 * @param {unknown} days
 * @returns {boolean}
 */
function isValidDays (days) {
  if (days === 'daily') return true
  return Array.isArray(days) && days.length > 0 &&
    days.every(day => Number.isInteger(day) && day >= 1 && day <= 7)
}

/**
 * times 模式按一周展开后，相邻两次触发之间最短隔多少秒（含周日到周一的回绕）。
 * 只有一个触发时刻时就是整整一周。
 * @param {Array<{ days: 'daily' | number[], at: string }>} times 已通过格式校验
 * @returns {number}
 */
function minGapSeconds (times) {
  const marks = new Set()
  for (const entry of times) {
    const match = TIME_RE.exec(entry.at)
    const minute = Number(match[1]) * 60 + Number(match[2])
    const days = entry.days === 'daily' ? [1, 2, 3, 4, 5, 6, 7] : entry.days
    for (const day of days) marks.add((day - 1) * 1440 + minute)
  }
  const sorted = [...marks].sort((a, b) => a - b)
  let gap = WEEK_MINUTES
  for (let i = 0; i < sorted.length; i++) {
    const next = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + WEEK_MINUTES
    gap = Math.min(gap, next - sorted[i])
  }
  return gap * 60
}

/**
 * 校验定时配置
 * @param {unknown} schedule
 * @param {string} [sourceType] 数据源类型，用于最小间隔约束；缺省或未知时不检查下限
 * @returns {string[]} 错误消息，空数组表示合法
 */
export function validateSchedule (schedule, sourceType) {
  if (!isPlainObject(schedule)) return ['定时配置必须是对象']
  const errors = []
  if (schedule.mode === 'manual') return errors
  if (schedule.mode === 'interval') {
    const everyOk = typeof schedule.every === 'number' && Number.isFinite(schedule.every) && schedule.every > 0
    const unitOk = typeof schedule.unit === 'string' && Object.hasOwn(UNIT_SEC, schedule.unit)
    if (!everyOk) errors.push('every 必须是正数')
    if (!unitOk) errors.push('unit 必须是 s、m 或 h')
    const min = minSeconds(sourceType)
    if (everyOk && unitOk && min !== null && schedule.every * UNIT_SEC[schedule.unit] < min) {
      errors.push(`刷新间隔不能小于 ${describeSeconds(min)}（数据源类型 ${sourceType}）`)
    }
    return errors
  }
  if (schedule.mode === 'times') {
    if (!Array.isArray(schedule.times) || schedule.times.length === 0) return ['times 必须是非空数组']
    if (schedule.times.length > TIMES_MAX) return [`times 最多写 ${TIMES_MAX} 个时刻`]
    schedule.times.forEach((entry, index) => {
      if (!isPlainObject(entry)) {
        errors.push(`times.${index} 必须是对象`)
        return
      }
      if (typeof entry.at !== 'string' || !TIME_RE.test(entry.at)) {
        errors.push(`times.${index}.at 必须是 HH:mm 格式的合法时刻`)
      }
      if (!isValidDays(entry.days)) {
        errors.push(`times.${index}.days 必须是 'daily' 或由 1–7 组成的非空数组`)
      }
    })
    // 固定时刻也受最小间隔约束：不然把 24 个时刻挤在同一个小时里，就绕过了「AI 刷新最短 30 分钟一次」这类下限
    const min = minSeconds(sourceType)
    if (errors.length === 0 && min !== null && minGapSeconds(schedule.times) < min) {
      errors.push(`相邻两次定时之间不能小于 ${describeSeconds(min)}（数据源类型 ${sourceType}）`)
    }
    return errors
  }
  return ['mode 必须是 interval、times 或 manual']
}

/**
 * interval 模式换算成秒
 * @param {unknown} schedule
 * @returns {number | null} 非 interval 模式或配置不合法时返回 null
 */
export function intervalSeconds (schedule) {
  if (!isPlainObject(schedule) || schedule.mode !== 'interval') return null
  const { every, unit } = schedule
  if (typeof every !== 'number' || !Number.isFinite(every) || every <= 0) return null
  if (typeof unit !== 'string' || !Object.hasOwn(UNIT_SEC, unit)) return null
  return every * UNIT_SEC[unit]
}

/**
 * interval 小于该数据源类型的最小间隔时提升到最小间隔
 * @param {unknown} schedule
 * @param {string} [sourceType]
 * @returns {{ schedule: any, clamped: boolean }} schedule 为新对象
 */
export function clampSchedule (schedule, sourceType) {
  const copy = cloneJson(schedule)
  const seconds = intervalSeconds(schedule)
  const min = minSeconds(sourceType)
  if (seconds === null || min === null || seconds >= min) return { schedule: copy, clamped: false }
  return { schedule: { ...copy, ...toEveryUnit(min) }, clamped: true }
}

/**
 * times 模式：严格晚于 base 的最近一个本地时刻
 * @param {unknown[]} times
 * @param {number} base 毫秒时间戳
 * @returns {number | null}
 */
function nextTimeAfter (times, base) {
  const start = new Date(base)
  let best = null
  for (const entry of times) {
    if (!isPlainObject(entry) || !isValidDays(entry.days)) continue
    const match = typeof entry.at === 'string' ? TIME_RE.exec(entry.at) : null
    if (!match) continue
    // 往后看 8 天：今天的时刻已过且只选了今天这个星期几时，下一次落在整整一周后
    for (let offset = 0; offset <= 7; offset++) {
      // 用本地年月日构造，日期溢出由 Date 自动进位，跨月跨年不用单独处理
      const candidate = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset, Number(match[1]), Number(match[2]), 0, 0)
      const time = candidate.getTime()
      if (time <= base) continue
      const weekday = candidate.getDay() === 0 ? 7 : candidate.getDay()
      if (entry.days !== 'daily' && !entry.days.includes(weekday)) continue
      if (best === null || time < best) best = time
      break
    }
  }
  return best
}

/**
 * 计算下次执行时间
 * @param {unknown} schedule
 * @param {{ lastRunAt?: number | null, now?: number }} [options]
 * @returns {number | null} 毫秒时间戳；manual 或配置不合法时返回 null
 */
export function nextRunAt (schedule, { lastRunAt = null, now = Date.now() } = {}) {
  if (!isPlainObject(schedule)) return null
  const last = typeof lastRunAt === 'number' && Number.isFinite(lastRunAt) ? lastRunAt : null
  if (schedule.mode === 'interval') {
    const seconds = intervalSeconds(schedule)
    if (seconds === null) return null
    if (last === null) return now
    const step = seconds * 1000
    // 上限取 now + 间隔：系统时钟被往回拨时 lastRunAt 会落在未来，不加上限会让任务长时间不执行
    return Math.max(now, Math.min(last + step, now + step))
  }
  if (schedule.mode === 'times') {
    if (!Array.isArray(schedule.times)) return null
    return nextTimeAfter(schedule.times, last === null ? now : Math.max(now, last))
  }
  return null
}
