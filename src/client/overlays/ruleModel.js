/*
 * @Description: 动作与告警规则的表单模型（纯函数）：规格 ⇄ 表单值的转换、可选字段的枚举、就地校验；条件嵌套超过一层时只读保留
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/client/overlays/ruleModel.js
 */
import { ACTION_TYPES, RULE_ACTION_TYPES, SESSION_ID_RE } from '../../shared/spec.js'
import { deepEqual } from '../../shared/util.js'
import { t } from '../i18n.js'
import { NOTIFY_LEVELS } from '../notify.js'

export { ACTION_TYPES, NOTIFY_LEVELS, RULE_ACTION_TYPES }

/**
 * 只能用于点击的动作（打开详情、打开链接、刷新卡片、打开弹窗、打开会话）：它们在页面上执行，要有人在页面前才有意义。
 * 规则是宿主在后台触发的，这几种动作不会执行，所以规则里不提供；宿主的校验也会拒绝带着它们的规则
 */
export const CLICK_ONLY_ACTION_TYPES = Object.freeze(ACTION_TYPES.filter(type => !RULE_ACTION_TYPES.includes(type)))
export const LINK_TARGETS = Object.freeze(['browser', 'sidebar'])
export const WEBHOOK_METHODS = Object.freeze(['POST', 'GET', 'PUT', 'PATCH', 'DELETE'])
/** 比较条件的运算：missing 是规格里 exists 且 value 为 false 的写法，表单里拆成单独一项 */
export const COMPARE_OPS = Object.freeze(['gt', 'gte', 'lt', 'lte', 'eq', 'ne', 'contains', 'notContains', 'exists', 'missing'])
/** 条件的几种形态；raw 是表单编辑不了的（嵌套超过一层等），原样保留只读展示 */
export const CONDITION_KINDS = Object.freeze(['compare', 'changed', 'failures', 'sustained', 'group'])
/** 「且 / 或」组合里可以放的条件 */
export const GROUP_ITEM_KINDS = Object.freeze(['compare', 'changed', 'failures', 'sustained'])
/** 字段下拉里最多列出多少项 */
export const FIELD_OPTIONS_MAX = 60
/** 新规则默认的冷却时间（分钟），与规格归一化时补的默认值一致 */
export const DEFAULT_COOLDOWN_MIN = 60

const NUMBER_RE = /^[+-]?(\d+\.?\d*|\.\d+)$/
const HTTP_RE = /^https?:\/\//i
const TEMPLATE_RE = /\{\{/
const NO_VALUE_OPS = ['exists', 'missing']
const TEXT_OPS = ['contains', 'notContains']

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' ? value : (typeof value === 'number' && Number.isFinite(value) ? String(value) : ''))

/* ———————————————————— 动作 ———————————————————— */

/**
 * 一个空的动作表单。各类型的字段都留着位置，切换类型时已经填过的内容不丢
 * @param {string} [type]
 * @returns {{ type: string, url: string, target: string, popup: string, prompt: string, title: string, body: string, level: string, desktop: boolean, method: string, headers: string, payload: string, to: string, subject: string, text: string, command: string, cwd: string, timeoutSec: string, stdin: boolean }}
 * popup 是「打开弹窗」动作要打开的弹窗 id；stdin 是命令动作的开关：是否把卡片数据从标准输入传给命令（规格里写作 stdin: 'data'）
 */
export function emptyActionForm (type = 'detail') {
  return {
    type,
    // link / webhook 共用
    url: '',
    target: 'browser',
    popup: '',
    // openSession：要打开的会话 id，可以是模板
    sessionId: '',
    prompt: '',
    title: '',
    body: '',
    level: 'info',
    desktop: true,
    method: 'POST',
    headers: '',
    payload: '',
    to: '',
    subject: '',
    text: '',
    command: '',
    cwd: '',
    timeoutSec: '',
    stdin: false
  }
}

/**
 * 请求头对象 → 表单里的多行文本，一行一个「名称: 值」
 * @param {unknown} headers
 * @returns {string}
 */
export function headersToText (headers) {
  if (!isObject(headers)) return ''
  return Object.keys(headers).map(key => `${key}: ${text(headers[key]) || String(headers[key] ?? '')}`).join('\n')
}

/**
 * 多行文本 → 请求头对象
 * @param {string} input
 * @returns {{ headers: Record<string, string>, bad: number }} bad 是写得不对（没有冒号或名称为空）的行数
 */
export function textToHeaders (input) {
  const headers = {}
  let bad = 0
  for (const line of String(input ?? '').split(/\r?\n/)) {
    if (line.trim() === '') continue
    const at = line.indexOf(':')
    const name = at === -1 ? '' : line.slice(0, at).trim()
    if (name === '') {
      bad++
      continue
    }
    headers[name] = line.slice(at + 1).trim()
  }
  return { headers, bad }
}

/**
 * 动作对象 → 表单值
 * @param {unknown} action
 * @returns {ReturnType<typeof emptyActionForm>} 类型不认识时按原样带出类型名（界面上显示为只读的「其他」）
 */
export function actionToForm (action) {
  const source = isObject(action) ? action : { type: 'detail' }
  const form = emptyActionForm(typeof source.type === 'string' && source.type ? source.type : 'detail')
  switch (form.type) {
    case 'link':
      form.url = text(source.url)
      // 不认识的取值原样留着（界面上两个选项都不选中），保存别的字段时不会被悄悄改掉
      form.target = typeof source.target === 'string' && source.target ? source.target : 'browser'
      break
    case 'popup':
      form.popup = typeof source.popup === 'string' ? source.popup : ''
      break
    case 'openSession':
      form.sessionId = text(source.sessionId)
      break
    case 'session':
      form.prompt = text(source.prompt)
      break
    case 'notify':
      form.title = text(source.title)
      form.body = text(source.body)
      form.level = NOTIFY_LEVELS.includes(source.level) ? source.level : 'info'
      form.desktop = source.desktop !== false
      break
    case 'webhook':
      form.url = text(source.url)
      form.method = typeof source.method === 'string' && source.method ? source.method.toUpperCase() : 'POST'
      form.headers = headersToText(source.headers)
      if (typeof source.body === 'string') form.payload = source.body
      else if (source.body !== undefined && source.body !== null) {
        try { form.payload = JSON.stringify(source.body, null, 2) ?? '' } catch {}
      }
      break
    case 'email':
      form.to = Array.isArray(source.to) ? source.to.filter(item => typeof item === 'string').join(', ') : text(source.to)
      form.subject = text(source.subject)
      // 正文字段是 text，早期的规格写的是 body
      form.text = typeof source.text === 'string' ? source.text : text(source.body)
      break
    case 'command':
      form.command = text(source.command)
      form.cwd = text(source.cwd)
      form.timeoutSec = typeof source.timeoutMs === 'number' && Number.isFinite(source.timeoutMs) && source.timeoutMs > 0 ? String(source.timeoutMs / 1000) : ''
      // 宿主只认 'data' 这一个取值，别的都等于没开
      form.stdin = source.stdin === 'data'
      break
    default:
  }
  return form
}

/** 把可选的字符串字段写进去：空的不写（原来有也删掉） */
function setOptional (out, key, value) {
  if (value === '') delete out[key]
  else out[key] = value
}

/**
 * 表单值 → 动作对象。类型没换时以原来的动作为底，表单里没有的字段原样保留
 * @param {ReturnType<typeof emptyActionForm>} form
 * @param {unknown} [original] 这个位置上原来的动作
 * @returns {object}
 */
export function formToAction (form, original) {
  const base = isObject(original) && original.type === form.type ? { ...original } : {}
  const out = { ...base, type: form.type }
  switch (form.type) {
    case 'detail':
      return { type: 'detail' }
    case 'refresh':
      return { type: 'refresh' }
    case 'popup':
      // 只有类型和弹窗 id 两个字段：弹窗的内容在卡片的 popups 里，不在动作上
      return { type: 'popup', popup: form.popup }
    case 'openSession':
      out.sessionId = form.sessionId.trim()
      break
    case 'link':
      out.url = form.url.trim()
      // 默认就是系统浏览器，原来没写就不多写一个字段
      if (form.target !== 'browser' || Object.hasOwn(base, 'target')) out.target = form.target
      break
    case 'session':
      out.prompt = form.prompt
      break
    case 'notify':
      out.title = form.title.trim()
      setOptional(out, 'body', form.body)
      if (form.level !== 'info' || Object.hasOwn(base, 'level')) out.level = form.level
      out.desktop = form.desktop === true
      break
    case 'webhook': {
      out.url = form.url.trim()
      if (form.method !== 'POST' || Object.hasOwn(base, 'method')) out.method = form.method
      const { headers } = textToHeaders(form.headers)
      if (Object.keys(headers).length > 0) out.headers = headers
      else delete out.headers
      if (form.payload.trim() === '') delete out.body
      else {
        out.body = form.payload
        // 原来是结构化的请求体：改完还是合法 JSON 就继续按结构存，否则退成文本
        if (base.body !== undefined && typeof base.body !== 'string') {
          try { out.body = JSON.parse(form.payload) } catch {}
        }
      }
      break
    }
    case 'email': {
      const list = form.to.split(/[,;，；\s]+/).map(item => item.trim()).filter(Boolean)
      out.to = list.length > 1 ? list : (list[0] ?? '')
      out.subject = form.subject
      out.text = form.text
      // 早期写法的 body 已经并进 text，不留两份
      delete out.body
      break
    }
    case 'command': {
      out.command = form.command
      setOptional(out, 'cwd', form.cwd.trim())
      const seconds = NUMBER_RE.test(form.timeoutSec.trim()) ? Number(form.timeoutSec.trim()) : NaN
      if (seconds > 0) out.timeoutMs = Math.round(seconds * 1000)
      else delete out.timeoutMs
      // 缺省不传数据：没开就不写这个字段
      if (form.stdin === true) out.stdin = 'data'
      else delete out.stdin
      break
    }
    default:
      // 不认识的类型（规格比页面新）：原样带回去
      return isObject(original) ? original : { type: form.type }
  }
  return out
}

/**
 * 就地校验一个动作表单
 * @param {ReturnType<typeof emptyActionForm>} form
 * @param {{ popups?: string[] }} [context] popups 是这张卡片现有弹窗的 id；给了就检查「打开弹窗」选的那个还在不在
 * @returns {Record<string, string>} 字段名 → 原因；空对象表示可以保存
 */
export function actionFormErrors (form, context = {}) {
  const errors = {}
  const needUrl = () => {
    const url = form.url.trim()
    if (url === '') errors.url = t('errUrlRequired')
    // 地址可以整个是模板（{{params.url}}），展开后由宿主再检查
    else if (!HTTP_RE.test(url) && !TEMPLATE_RE.test(url)) errors.url = t('errUrlScheme')
  }
  if (form.type === 'link') needUrl()
  else if (form.type === 'popup') {
    if (form.popup === '') errors.popup = t('errPopupRequired')
    else if (Array.isArray(context.popups) && !context.popups.includes(form.popup)) errors.popup = t('errPopupMissing')
  } else if (form.type === 'openSession') {
    const sessionId = form.sessionId.trim()
    if (sessionId === '') errors.sessionId = t('errSessionIdRequired')
    // 写了模板的展开之后由宿主再检查
    else if (!TEMPLATE_RE.test(sessionId) && !SESSION_ID_RE.test(sessionId)) errors.sessionId = t('errSessionIdFormat')
  } else if (form.type === 'notify') {
    if (form.title.trim() === '') errors.title = t('errNotifyTitle')
  } else if (form.type === 'webhook') {
    needUrl()
    if (textToHeaders(form.headers).bad > 0) errors.headers = t('errHeaders')
  } else if (form.type === 'email') {
    if (form.to.trim() === '') errors.to = t('errEmailTo')
  } else if (form.type === 'command') {
    if (form.command.trim() === '') errors.command = t('errCommand')
    const raw = form.timeoutSec.trim()
    if (raw !== '' && !(NUMBER_RE.test(raw) && Number(raw) > 0)) errors.timeoutSec = t('errTimeout')
  }
  return errors
}

/* ———————————————————— 条件 ———————————————————— */

/**
 * 一个空的条件表单
 * @param {string} kind compare / changed / failures / sustained / group
 * @param {{ field?: string, source?: string }} [defaults] 字段与数据源的默认值
 * @returns {object}
 */
export function emptyConditionForm (kind, defaults = {}) {
  const field = defaults.field ?? ''
  const compare = { kind: 'compare', field, op: 'gt', value: '' }
  if (kind === 'changed') return { kind, field }
  if (kind === 'failures') return { kind, source: defaults.source ?? '', count: '3' }
  if (kind === 'sustained') return { kind, minutes: '5', cond: compare }
  if (kind === 'group') return { kind, mode: 'all', items: [compare] }
  return compare
}

/** 比较值 → 表单里的文本 */
function valueToText (value) {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === undefined || value === null) return ''
  try { return JSON.stringify(value) ?? '' } catch { return '' }
}

/**
 * 表单里填的比较值 → 规格里的值：写的是数字就存成数字，「包含 / 不包含」保持文本，「等于 / 不等于」另外认 true / false
 * @param {string} op
 * @param {string} input
 * @returns {string | number | boolean}
 */
export function coerceValue (op, input) {
  const raw = String(input ?? '')
  if (TEXT_OPS.includes(op)) return raw
  const trimmed = raw.trim()
  if (NUMBER_RE.test(trimmed)) return Number(trimmed)
  if ((op === 'eq' || op === 'ne') && (trimmed === 'true' || trimmed === 'false')) return trimmed === 'true'
  return raw
}

/**
 * 条件 → 表单值。表单只管到一层「且 / 或」，更深的、或者写法不认识的，整个保留成只读的 raw
 * @param {unknown} when
 * @param {boolean} [nested] 是否已经在一个「且 / 或」组合里面
 * @returns {object} kind 为 compare / changed / failures / sustained / group / raw
 */
export function conditionToForm (when, nested = false) {
  const raw = { kind: 'raw', raw: when }
  if (!isObject(when)) return raw
  const keys = Object.keys(when)
  if (keys.length === 1 && (keys[0] === 'all' || keys[0] === 'any')) {
    const list = when[keys[0]]
    if (nested || !Array.isArray(list) || list.length === 0) return raw
    const items = list.map(child => conditionToForm(child, true))
    return items.some(item => item.kind === 'raw') ? raw : { kind: 'group', mode: keys[0], items }
  }
  if (keys.length === 1 && keys[0] === 'changed') return typeof when.changed === 'string' ? { kind: 'changed', field: when.changed } : raw
  if (keys.length === 1 && keys[0] === 'failures') {
    const spec = when.failures
    return isObject(spec) && typeof spec.source === 'string' ? { kind: 'failures', source: spec.source, count: text(spec.count) } : raw
  }
  if (keys.length === 1 && keys[0] === 'sustained') {
    const spec = when.sustained
    if (!isObject(spec)) return raw
    const cond = conditionToForm(spec.cond, true)
    // 「持续满足」里面只编辑一个比较条件，包着别的形态时只读
    return cond.kind === 'compare' ? { kind: 'sustained', minutes: text(spec.minutes), cond } : raw
  }
  if (typeof when.field === 'string' && typeof when.op === 'string' && keys.every(key => key === 'field' || key === 'op' || key === 'value')) {
    if (when.op === 'exists') return { kind: 'compare', field: when.field, op: when.value === false ? 'missing' : 'exists', value: '' }
    if (COMPARE_OPS.includes(when.op)) return { kind: 'compare', field: when.field, op: when.op, value: valueToText(when.value) }
  }
  return raw
}

/**
 * 表单值 → 条件
 * @param {any} form conditionToForm 的结果（或界面上改过的）
 * @returns {unknown}
 */
export function formToCondition (form) {
  if (!isObject(form)) return form
  switch (form.kind) {
    case 'compare': {
      const field = String(form.field ?? '').trim()
      if (form.op === 'exists') return { field, op: 'exists' }
      if (form.op === 'missing') return { field, op: 'exists', value: false }
      return { field, op: form.op, value: coerceValue(form.op, form.value) }
    }
    case 'changed':
      return { changed: String(form.field ?? '').trim() }
    case 'failures':
      return { failures: { source: String(form.source ?? ''), count: NUMBER_RE.test(String(form.count).trim()) ? Number(String(form.count).trim()) : NaN } }
    case 'sustained':
      return { sustained: { cond: formToCondition(form.cond), minutes: NUMBER_RE.test(String(form.minutes).trim()) ? Number(String(form.minutes).trim()) : NaN } }
    case 'group':
      return { [form.mode === 'any' ? 'any' : 'all']: (Array.isArray(form.items) ? form.items : []).map(formToCondition) }
    default:
      return form.raw
  }
}

/**
 * 就地校验一个条件表单（不含 group，由调用方逐项检查）
 * @param {any} form
 * @returns {string | null} 不能保存时返回原因
 */
function leafError (form) {
  if (form.kind === 'compare') {
    if (String(form.field).trim() === '') return t('errField')
    if (NO_VALUE_OPS.includes(form.op)) return null
    if (String(form.value).trim() === '' && !TEXT_OPS.includes(form.op) && form.op !== 'eq' && form.op !== 'ne') return t('errThreshold')
    if (TEXT_OPS.includes(form.op) && String(form.value) === '') return t('errThreshold')
    // 阈值可以写成 {{params.x}}，由宿主展开后再比较
    if (['gt', 'gte', 'lt', 'lte'].includes(form.op) && !NUMBER_RE.test(String(form.value).trim()) && !TEMPLATE_RE.test(String(form.value))) return t('errNumber')
    return null
  }
  if (form.kind === 'changed') return String(form.field).trim() === '' ? t('errField') : null
  if (form.kind === 'failures') {
    if (String(form.source) === '') return t('errSource')
    const count = String(form.count).trim()
    return /^\d+$/.test(count) && Number(count) >= 1 ? null : t('errCount')
  }
  if (form.kind === 'sustained') {
    const minutes = String(form.minutes).trim()
    if (!(NUMBER_RE.test(minutes) && Number(minutes) > 0)) return t('errMinutes')
    return leafError(form.cond)
  }
  return null
}

/**
 * 就地校验一个条件表单
 * @param {any} form
 * @returns {Record<string, string>} 键是 when（整体或单个条件）或 when.<组合里的下标>
 */
export function conditionFormErrors (form) {
  const errors = {}
  if (!isObject(form) || form.kind === 'raw') return errors
  if (form.kind === 'group') {
    if (!Array.isArray(form.items) || form.items.length === 0) errors.when = t('errGroupEmpty')
    else {
      form.items.forEach((item, index) => {
        const problem = leafError(item)
        if (problem) errors[`when.${index}`] = problem
      })
    }
    return errors
  }
  const problem = leafError(form)
  if (problem) errors.when = problem
  return errors
}

/* ———————————————————— 规则 ———————————————————— */

/**
 * 一条规则 → 表单值
 * @param {unknown} rule
 * @param {number} origin 它在卡片规格 rules 里的下标；新建的规则为 -1
 * @returns {{ origin: number, id: string, when: object, actions: ReturnType<typeof emptyActionForm>[], cooldown: string }}
 */
export function ruleToForm (rule, origin) {
  const source = isObject(rule) ? rule : {}
  return {
    origin,
    id: text(source.id),
    when: conditionToForm(source.when),
    actions: (Array.isArray(source.actions) ? source.actions : []).map(actionToForm),
    cooldown: typeof source.cooldownMin === 'number' && Number.isFinite(source.cooldownMin) ? String(source.cooldownMin) : String(DEFAULT_COOLDOWN_MIN)
  }
}

/**
 * 卡片的全部规则 → 表单值
 * @param {any} card
 * @returns {ReturnType<typeof ruleToForm>[]}
 */
export function rulesToForm (card) {
  return (Array.isArray(card?.rules) ? card.rules : []).map((rule, index) => ruleToForm(rule, index))
}

/**
 * 表单值 → 规则。条件是只读的 raw 时原样带回
 * @param {ReturnType<typeof ruleToForm>} form
 * @param {unknown} [original] 这条规则原来的规格
 * @returns {object}
 */
export function formToRule (form, original) {
  const base = isObject(original) ? original : {}
  const oldActions = Array.isArray(base.actions) ? base.actions : []
  // 动作可能调过顺序：按「表单值相同」去认原来的那个，认得出的原样带回，认不出的重新生成
  const pool = oldActions.map(action => ({ action, form: actionToForm(action), used: false }))
  const actions = form.actions.map((item, index) => {
    const same = pool.find(entry => !entry.used && deepEqual(entry.form, item))
    if (same) {
      same.used = true
      return same.action
    }
    return formToAction(item, oldActions[index])
  })
  const cooldown = String(form.cooldown).trim()
  return {
    ...base,
    id: form.id,
    when: formToCondition(form.when),
    actions,
    cooldownMin: NUMBER_RE.test(cooldown) ? Number(cooldown) : NaN
  }
}

/**
 * 给新规则取一个标识：r1、r2… 里最小的没被占用的（与规格归一化补标识的办法一致）
 * @param {Array<{ id: string }>} rules 现有的规则表单
 * @returns {string}
 */
export function nextRuleId (rules) {
  const used = new Set(rules.map(rule => rule.id))
  let seq = 1
  while (used.has(`r${seq}`)) seq++
  return `r${seq}`
}

/**
 * 一条新规则的表单：某个字段大于阈值时发通知
 * @param {ReturnType<typeof ruleToForm>[]} rules 现有的规则表单
 * @param {{ field?: string, title?: string }} [defaults]
 * @returns {ReturnType<typeof ruleToForm>}
 */
export function newRuleForm (rules, defaults = {}) {
  return {
    origin: -1,
    id: nextRuleId(rules),
    when: emptyConditionForm('compare', { field: defaults.field ?? '' }),
    actions: [{ ...emptyActionForm('notify'), title: defaults.title ?? '' }],
    cooldown: String(DEFAULT_COOLDOWN_MIN)
  }
}

/**
 * 就地校验一条规则
 * @param {ReturnType<typeof ruleToForm>} form
 * @returns {Record<string, string>} 键：when、when.<下标>、actions、actions.<下标>.<字段>、cooldown
 */
export function ruleFormErrors (form) {
  const errors = { ...conditionFormErrors(form.when) }
  if (form.actions.length === 0) errors.actions = t('errActionsEmpty')
  form.actions.forEach((action, index) => {
    // 规则里不能用页面端动作：报在类型上，其余字段不必再查
    if (CLICK_ONLY_ACTION_TYPES.includes(action.type)) {
      errors[`actions.${index}.type`] = t('errActionClickOnly')
      return
    }
    const problems = actionFormErrors(action)
    for (const key of Object.keys(problems)) errors[`actions.${index}.${key}`] = problems[key]
  })
  const cooldown = String(form.cooldown).trim()
  if (!(NUMBER_RE.test(cooldown) && Number(cooldown) >= 0)) errors.cooldown = t('errCooldown')
  return errors
}

/**
 * 把数组里的一项挪一格
 * @template T
 * @param {T[]} list
 * @param {number} index
 * @param {-1 | 1} step
 * @returns {T[]} 挪不动时返回原数组
 */
export function moveItem (list, index, step) {
  const target = index + step
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return list
  const next = [...list]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}

/**
 * 条件里可选的字段：各数据源当前数据里的键（两层以内），写成「数据源.键」
 * @param {any} runtime
 * @returns {string[]} 最多 FIELD_OPTIONS_MAX 项
 */
export function fieldOptions (runtime) {
  const data = isObject(runtime?.data) ? runtime.data : {}
  const out = []
  const push = path => { if (out.length < FIELD_OPTIONS_MAX && !out.includes(path)) out.push(path) }
  for (const sourceId of Object.keys(data)) {
    const value = data[sourceId]
    if (!isObject(value)) {
      push(sourceId)
      continue
    }
    for (const key of Object.keys(value)) {
      push(`${sourceId}.${key}`)
      if (isObject(value[key])) for (const sub of Object.keys(value[key])) push(`${sourceId}.${key}.${sub}`)
    }
  }
  return out
}

/**
 * 条件里用到的数据源下拉：卡片的全部数据源 id
 * @param {any} card
 * @returns {string[]}
 */
export function sourceOptions (card) {
  return (Array.isArray(card?.sources) ? card.sources : []).filter(isObject).map(source => text(source.id)).filter(Boolean)
}

/**
 * 换一种条件形态时带过去能带的内容（字段名），其余用默认值
 * @param {any} form 当前的条件表单
 * @param {string} kind 要换成的形态
 * @param {{ field?: string, source?: string }} [defaults]
 * @returns {object}
 */
export function switchConditionKind (form, kind, defaults = {}) {
  if (form?.kind === kind) return form
  // 「持续满足」拆掉时里面的比较条件留下；套上时把现有的比较条件包进去
  if (kind === 'compare' && form?.kind === 'sustained') return form.cond
  if (kind === 'sustained' && form?.kind === 'compare') return { kind: 'sustained', minutes: '5', cond: form }
  if (kind === 'group' && GROUP_ITEM_KINDS.includes(form?.kind)) return { kind: 'group', mode: 'all', items: [form] }
  if (kind !== 'group' && form?.kind === 'group' && form.items[0]?.kind === kind) return form.items[0]
  const field = form?.kind === 'compare' || form?.kind === 'changed' ? form.field : (form?.kind === 'sustained' ? form.cond.field : defaults.field)
  return emptyConditionForm(kind, { field: field ?? '', source: defaults.source })
}
