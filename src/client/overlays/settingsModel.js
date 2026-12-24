/*
 * @Description: 设置抽屉的表单模型（纯函数）：规格 ⇄ 表单值的转换、就地校验、只提交改动过的字段、宿主校验错误到字段的映射
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/settingsModel.js
 */
import { MIN_INTERVAL_SEC, TITLE_MAX } from '../../shared/limits.js'
import { validateSchedule } from '../../shared/schedule.js'
import { COLORS, SKINS } from '../../shared/spec.js'
import { deepEqual } from '../../shared/util.js'
import { t } from '../i18n.js'
import { durationText } from './detailModel.js'

/** 尺寸快捷档：小 3×2、中 3×3、宽 6×2、大 6×4 */
export const SIZE_PRESETS = Object.freeze([
  { key: 'small', w: 3, h: 2 },
  { key: 'medium', w: 3, h: 3 },
  { key: 'wide', w: 6, h: 2 },
  { key: 'large', w: 6, h: 4 }
])

const UNIT_SEC = { s: 1, m: 60, h: 3600 }
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const NUMBER_RE = /^[+-]?(\d+\.?\d*|\.\d+)$/
const DURATION_RE = /^(\d+(?:\.\d+)?)\s*([smh])$/
const HTTP_RE = /^https?:\/\//i

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' ? value : (typeof value === 'number' && Number.isFinite(value) ? String(value) : ''))

/**
 * 秒数换成能整除的最大单位，表单里显示「30 分钟」而不是「1800 秒」
 * @param {number} seconds
 * @returns {{ n: string, unit: 's' | 'm' | 'h' }}
 */
export function splitSeconds (seconds) {
  if (seconds >= 3600 && seconds % 3600 === 0) return { n: String(seconds / 3600), unit: 'h' }
  if (seconds >= 60 && seconds % 60 === 0) return { n: String(seconds / 60), unit: 'm' }
  return { n: String(seconds), unit: 's' }
}

/**
 * 表单里填的数字。只接受十进制数字写法，「1e3」「0x10」「 」都不算
 * @param {unknown} value
 * @returns {number} 不是数字时返回 NaN
 */
export function parseNumber (value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  return NUMBER_RE.test(raw) ? Number(raw) : NaN
}

/**
 * 定时配置 → 表单值。三种方式的输入框各自保留内容，来回切换不丢已填的值
 * @param {unknown} schedule
 * @param {string} type 数据源类型，决定切到「按间隔」时的默认值（该类型的最小间隔）
 * @returns {{ mode: 'interval' | 'times' | 'manual', every: string, unit: 's' | 'm' | 'h', times: Array<{ day: string, at: string }> }}
 * times 每行一个时刻：day 为 'daily' 或 '1'–'7'（周一到周日）
 */
export function scheduleToForm (schedule, type) {
  const fallback = splitSeconds(Object.hasOwn(MIN_INTERVAL_SEC, type) ? MIN_INTERVAL_SEC[type] : 60)
  const form = { mode: 'manual', every: fallback.n, unit: fallback.unit, times: [] }
  if (!isObject(schedule)) return form
  if (schedule.mode === 'interval') {
    form.mode = 'interval'
    form.every = text(schedule.every)
    form.unit = Object.hasOwn(UNIT_SEC, schedule.unit) ? schedule.unit : fallback.unit
  } else if (schedule.mode === 'times') {
    form.mode = 'times'
    for (const entry of Array.isArray(schedule.times) ? schedule.times : []) {
      if (!isObject(entry)) continue
      const at = text(entry.at)
      // 规格里一条可以写多个星期几，表单里拆成一行一个，改起来直观
      if (entry.days === 'daily') form.times.push({ day: 'daily', at })
      else for (const day of [...(Array.isArray(entry.days) ? entry.days : [])].sort()) form.times.push({ day: String(day), at })
    }
  }
  return form
}

/**
 * 表单值 → 定时配置。同一时刻的多个星期几合并回一条
 * @param {ReturnType<typeof scheduleToForm>} form
 * @returns {object}
 */
export function formToSchedule (form) {
  if (form.mode === 'interval') return { mode: 'interval', every: parseNumber(form.every), unit: form.unit }
  if (form.mode !== 'times') return { mode: 'manual' }
  const times = []
  /** @type {Map<string, { days: number[], at: string }>} */
  const weekly = new Map()
  for (const row of form.times) {
    const at = row.at.trim()
    if (row.day === 'daily') {
      if (!times.some(entry => entry.days === 'daily' && entry.at === at)) times.push({ days: 'daily', at })
      continue
    }
    const day = Number(row.day)
    let entry = weekly.get(at)
    if (!entry) {
      entry = { days: [], at }
      weekly.set(at, entry)
      times.push(entry)
    }
    if (!entry.days.includes(day)) entry.days.push(day)
  }
  for (const entry of weekly.values()) entry.days.sort((a, b) => a - b)
  return { mode: 'times', times }
}

/**
 * 定时配置能不能保存。以 validateSchedule 的结论为准（页面与宿主用同一套规则），提示语换成当前语言
 * @param {ReturnType<typeof scheduleToForm>} form
 * @param {string} type 数据源类型
 * @returns {string | null} 不能保存时返回原因
 */
export function scheduleError (form, type) {
  const schedule = formToSchedule(form)
  const problems = validateSchedule(schedule, type)
  if (problems.length === 0) return null
  if (schedule.mode === 'interval') {
    if (!(schedule.every > 0)) return t('errEveryInvalid')
    const min = Object.hasOwn(MIN_INTERVAL_SEC, type) ? MIN_INTERVAL_SEC[type] : null
    if (min !== null && schedule.every * UNIT_SEC[schedule.unit] < min) return t('errMinInterval', { min: durationText(min) })
  }
  if (schedule.mode === 'times') {
    if (schedule.times.length === 0) return t('errTimesEmpty')
    if (schedule.times.some(entry => !TIME_RE.test(entry.at))) return t('errTimeInvalid')
  }
  return problems[0]
}

/**
 * select 参数的选项。选项可以直接写值，也可以写 { value, label }
 * @param {any} def 参数定义
 * @returns {Array<{ key: string, value: unknown, label: string }>} key 是表单里用的字符串形式
 */
export function selectOptions (def) {
  return (Array.isArray(def?.options) ? def.options : []).map(option => {
    const value = isObject(option) ? option.value : option
    const label = isObject(option) && option.label !== undefined ? option.label : value
    return { key: String(value), value, label: String(label) }
  })
}

/**
 * 参数的值 → 表单值
 * @param {any} def 参数定义 { key, type, options? }
 * @param {unknown} value
 * @returns {unknown} text / url / number / select 为字符串，switch 为布尔，duration 为 { n, unit }，secret 为 null
 */
export function paramToForm (def, value) {
  switch (def?.type) {
    case 'switch': return value === true
    case 'secret': return null
    case 'select': return value === undefined || value === null ? '' : String(value)
    case 'duration': {
      // 时长按秒存；兼容手写的 "5m" 这类字符串
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return splitSeconds(value)
      const match = typeof value === 'string' ? DURATION_RE.exec(value.trim()) : null
      return match ? { n: match[1], unit: match[2] } : { n: '', unit: 'm' }
    }
    default: return value === undefined || value === null ? '' : (typeof value === 'object' ? JSON.stringify(value) : String(value))
  }
}

/**
 * 表单值 → 参数的值
 * @param {any} def
 * @param {unknown} formValue
 * @returns {unknown} undefined 表示这个参数不写进 values（数字或时长留空）
 */
export function formToParam (def, formValue) {
  switch (def?.type) {
    case 'switch': return formValue === true
    case 'number': {
      const num = parseNumber(formValue)
      return Number.isNaN(num) ? undefined : num
    }
    case 'select': {
      const option = selectOptions(def).find(item => item.key === formValue)
      return option ? option.value : undefined
    }
    case 'duration': {
      const num = parseNumber(formValue?.n)
      return Number.isNaN(num) ? undefined : num * UNIT_SEC[formValue.unit]
    }
    case 'url': return typeof formValue === 'string' ? formValue.trim() : ''
    default: return typeof formValue === 'string' ? formValue : ''
  }
}

/**
 * 某个密钥参数是否已经设置。只有宿主明确说「已设置」才算；字段缺失、宿主版本较旧都按未设置
 * @param {{ secrets?: Record<string, unknown> } | null | undefined} runtime 卡片的运行时信息
 * @param {string} key 参数键
 * @returns {boolean}
 */
export function isSecretSet (runtime, key) {
  const secrets = runtime?.secrets
  return isObject(secrets) && Object.hasOwn(secrets, key) && secrets[key] === true
}

/** 参数定义列表（只留写对了 key 的） */
function paramDefs (card) {
  const schema = Array.isArray(card?.params?.schema) ? card.params.schema : []
  return schema.filter(def => isObject(def) && typeof def.key === 'string' && def.key)
}

/**
 * 卡片规格 → 设置表单的值
 * @param {any} card
 * @returns {{ title: string, showTitle: boolean, clickType: 'detail' | 'link' | 'keep', clickUrl: string, tags: string[], skin: string, color: string, w: number, h: number, sources: Array<{ id: string, type: string } & ReturnType<typeof scheduleToForm>>, params: Record<string, unknown> }}
 * clickType 的 keep 表示保留规格里原有的其他动作（发起会话、执行命令等，本里程碑不可编辑）
 */
export function specToForm (card) {
  const onClick = isObject(card?.onClick) ? card.onClick : { type: 'detail' }
  const values = isObject(card?.params?.values) ? card.params.values : {}
  const params = {}
  for (const def of paramDefs(card)) params[def.key] = paramToForm(def, values[def.key])
  return {
    title: text(card?.title),
    showTitle: card?.showTitle !== false,
    clickType: onClick.type === 'link' ? 'link' : (onClick.type === 'detail' || onClick.type === undefined ? 'detail' : 'keep'),
    clickUrl: onClick.type === 'link' ? text(onClick.url) : '',
    tags: (Array.isArray(card?.tags) ? card.tags : []).filter(tag => typeof tag === 'string' && tag),
    skin: SKINS.includes(card?.skin) ? card.skin : 'plain',
    color: COLORS.includes(card?.color) ? card.color : 'c1',
    w: Number.isInteger(card?.layout?.w) ? card.layout.w : 3,
    h: Number.isInteger(card?.layout?.h) ? card.layout.h : 2,
    sources: (Array.isArray(card?.sources) ? card.sources : []).filter(isObject).map(source => ({
      id: text(source.id),
      type: text(source.type),
      ...scheduleToForm(source.schedule, source.type)
    })),
    params
  }
}

/**
 * 加一个标签：去首尾空白，空的和重复的不加
 * @param {string[]} tags
 * @param {string} input
 * @returns {string[]} 没有变化时返回原数组
 */
export function addTag (tags, input) {
  const tag = String(input ?? '').trim()
  return tag && !tags.includes(tag) ? [...tags, tag] : tags
}

/**
 * 就地校验表单
 * @param {any} card
 * @param {ReturnType<typeof specToForm>} form
 * @returns {Record<string, string>} 字段键 → 原因；空对象表示可以保存。
 * 字段键：title、clickUrl、source:<数据源id>、param:<参数key>
 */
export function validateForm (card, form) {
  const errors = {}
  if (form.title.trim().length > TITLE_MAX) errors.title = t('errTitleLong', { n: TITLE_MAX })
  if (form.clickType === 'link' && form.clickUrl.trim() === '') errors.clickUrl = t('errUrlRequired')
  for (const source of form.sources) {
    const problem = scheduleError(source, source.type)
    if (problem) errors[`source:${source.id}`] = problem
  }
  for (const def of paramDefs(card)) {
    const value = form.params[def.key]
    if (def.type === 'number' && typeof value === 'string' && value.trim() !== '' && Number.isNaN(parseNumber(value))) {
      errors[`param:${def.key}`] = t('errNumber')
    } else if (def.type === 'duration' && isObject(value) && value.n.trim() !== '' && !(parseNumber(value.n) >= 0)) {
      errors[`param:${def.key}`] = t('errNumber')
    } else if (def.type === 'url' && typeof value === 'string' && value.trim() !== '' && !HTTP_RE.test(value.trim())) {
      errors[`param:${def.key}`] = t('errUrlScheme')
    }
  }
  return errors
}

/**
 * 表单相对卡片规格有没有改动
 * @param {any} card
 * @param {ReturnType<typeof specToForm>} form
 * @returns {boolean}
 */
export function isDirty (card, form) {
  return !deepEqual(specToForm(card), form)
}

/**
 * 表单值 → 要提交的改动。只带改过的字段：没碰过的数据源、参数原样保留，不会因为表单的归一化被悄悄改写
 * @param {any} card
 * @param {ReturnType<typeof specToForm>} form
 * @returns {{ patch: object, size: { w: number, h: number } | null }} patch 交给 PUT /cards/:id；size 单独走布局接口
 */
export function formToPatch (card, form) {
  const base = specToForm(card)
  const patch = {}
  const title = form.title.trim()
  if (title !== base.title) patch.title = title
  if (form.showTitle !== base.showTitle) patch.showTitle = form.showTitle
  if (form.clickType !== base.clickType || (form.clickType === 'link' && form.clickUrl.trim() !== base.clickUrl)) {
    if (form.clickType === 'link') patch.onClick = { ...(card?.onClick?.type === 'link' ? card.onClick : {}), type: 'link', url: form.clickUrl.trim() }
    else if (form.clickType === 'detail') patch.onClick = { type: 'detail' }
  }
  if (!deepEqual(form.tags, base.tags)) patch.tags = [...form.tags]
  if (form.skin !== base.skin) patch.skin = form.skin
  if (form.color !== base.color) patch.color = form.color

  const sources = (Array.isArray(card?.sources) ? card.sources : []).filter(isObject)
  if (sources.some((source, index) => !deepEqual(form.sources[index], base.sources[index]))) {
    patch.sources = sources.map((source, index) => (
      deepEqual(form.sources[index], base.sources[index]) ? source : { ...source, schedule: formToSchedule(form.sources[index]) }
    ))
  }

  const defs = paramDefs(card)
  const changed = defs.filter(def => def.type !== 'secret' && !deepEqual(form.params[def.key], base.params[def.key]))
  if (changed.length > 0) {
    const values = { ...(isObject(card?.params?.values) ? card.params.values : {}) }
    for (const def of changed) {
      const value = formToParam(def, form.params[def.key])
      if (value === undefined) delete values[def.key]
      else values[def.key] = value
    }
    patch.params = { schema: card.params.schema, values }
  }

  const size = form.w !== base.w || form.h !== base.h ? { w: form.w, h: form.h } : null
  return { patch, size }
}

/**
 * 把宿主返回的校验错误（code 1001 的 errors）分到对应的字段上，分不到的放在抽屉顶部
 * @param {Array<{ path: string, message: string }>} errors
 * @param {any} card
 * @returns {{ fields: Record<string, string>, rest: string[] }}
 */
export function mapServerErrors (errors, card) {
  const fields = {}
  const rest = []
  const sources = (Array.isArray(card?.sources) ? card.sources : []).filter(isObject)
  for (const item of Array.isArray(errors) ? errors : []) {
    if (!isObject(item)) continue
    const path = typeof item?.path === 'string' ? item.path : ''
    const message = typeof item?.message === 'string' ? item.message : String(item?.message ?? '')
    let key = null
    const source = /^sources\.(\d+)\.schedule/.exec(path)
    const param = /^params\.values\.([^.]+)/.exec(path)
    if (path === 'title') key = 'title'
    else if (path === 'onClick' || path.startsWith('onClick.')) key = 'clickUrl'
    else if (path === 'tags') key = 'tags'
    else if (path === 'layout' || path.startsWith('layout.')) key = 'size'
    else if (source && sources[Number(source[1])]) key = `source:${text(sources[Number(source[1])].id)}`
    else if (param) key = `param:${param[1]}`
    if (key === null) rest.push(path ? `${path}：${message}` : message)
    // 同一个字段有多条时只显示第一条，改掉一条再保存就能看到下一条
    else if (!Object.hasOwn(fields, key)) fields[key] = message
  }
  return { fields, rest }
}
