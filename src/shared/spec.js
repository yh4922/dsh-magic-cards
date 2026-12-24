/*
 * @Description: 卡片规格（v1）：枚举常量、默认值归一化、结构校验、敏感内容提取
 * @Author: Yohann
 * @Date: 2026-12-24 15:30:00
 * @FilePath: /src/shared/spec.js
 */
import { clampItem } from './layout.js'
import {
  CARD_MAX_CHARS,
  CARD_MAX_H,
  GRID_COLS,
  HISTORY_DEFAULT,
  HISTORY_MAX,
  HTML_MAX_CHARS,
  MIN_INTERVAL_SEC,
  TITLE_MAX,
  VIEW_CHILDREN_MAX
} from './limits.js'
import { validateCondition } from './rules.js'
import { validateSchedule } from './schedule.js'
import { cloneJson, isPlainObject } from './util.js'

export const CARD_VERSION = 1
export const SKINS = ['plain', 'tint', 'solid', 'image']
export const COLORS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6']
export const PARAM_TYPES = ['text', 'number', 'switch', 'select', 'secret', 'duration', 'url']
export const SOURCE_TYPES = Object.keys(MIN_INTERVAL_SEC)
export const WIDGET_TYPES = [
  'metric', 'spark', 'line', 'bars', 'donut', 'gauge', 'progress', 'status', 'uptime',
  'feed', 'table', 'kv', 'text', 'heatmap', 'clock', 'image', 'button',
  'metrics', 'caption', 'spacer'
]
export const ACTION_TYPES = ['detail', 'link', 'session', 'notify', 'webhook', 'email', 'command']

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
// 卡片与规则的 id 会被宿主用作存储键，只放行不会引起路径问题的字符
const CARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const RULE_ID_RE = /^[A-Za-z0-9_-]{1,32}$/
const SOURCE_ID_RE = /^[a-z][a-z0-9_]{0,23}$/
// 参数 key 要出现在 {{params.key}} 里，不能带点号、空白或花括号
const PARAM_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/
// 模板作用域里 params 与 secret 是保留根，数据源不能叫这两个名字，否则 {{params.x}} 会有歧义
const RESERVED_SOURCE_IDS = ['params', 'secret']

const isNonEmptyString = value => typeof value === 'string' && value.trim() !== ''

/**
 * 生成短 id
 * @param {string} [prefix]
 * @returns {string} 形如 c_k3f9a2x7：前缀 + 下划线 + 8 位小写字母数字
 */
export function createId (prefix = 'c') {
  let tail = ''
  for (let i = 0; i < 8; i++) tail += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)]
  return `${prefix}_${tail}`
}

/**
 * 标签：去首尾空白、去空、去重
 * @param {unknown} tags
 * @returns {string[]}
 */
function normalizeTags (tags) {
  const list = Array.isArray(tags) ? tags : (typeof tags === 'string' ? [tags] : [])
  const out = []
  for (const tag of list) {
    if (typeof tag !== 'string' && typeof tag !== 'number') continue
    const text = String(tag).trim()
    if (text && !out.includes(text)) out.push(text)
  }
  return out
}

/**
 * 参数：补默认结构，并把 secret 类型参数的值从 values 里剔除（密钥只进凭据服务）
 * @param {unknown} params
 * @returns {{ schema: any[], values: Record<string, any> }}
 */
function normalizeParams (params) {
  const source = isPlainObject(params) ? params : {}
  const schema = (Array.isArray(source.schema) ? source.schema : []).map(item => {
    const copy = cloneJson(item)
    if (isPlainObject(copy) && typeof copy.key === 'string') copy.key = copy.key.trim()
    return copy
  })
  const secretKeys = new Set(schema.filter(item => isPlainObject(item) && item.type === 'secret').map(item => item.key))
  const values = {}
  const raw = isPlainObject(source.values) ? cloneJson(source.values) : {}
  for (const key of Object.keys(raw)) {
    if (!secretKeys.has(key)) values[key] = raw[key]
  }
  return { schema, values }
}

/**
 * 数据源：补 id / config / schedule；类型不对的字段原样留给校验报错
 * @param {unknown} source
 * @returns {any}
 */
function normalizeSource (source) {
  const copy = cloneJson(source)
  if (!isPlainObject(copy)) return copy
  // 多个数据源都缺 id 时会都叫 main，这里不改名，交给校验报「重复」
  if (typeof copy.id === 'string') copy.id = copy.id.trim() || 'main'
  else copy.id = copy.id ?? 'main'
  copy.config = copy.config ?? {}
  copy.schedule = copy.schedule ?? { mode: 'manual' }
  if (isPlainObject(copy.history) && (copy.history.max === undefined || copy.history.max === null)) {
    copy.history.max = HISTORY_DEFAULT
  }
  return copy
}

/**
 * 规则：补 id / actions / cooldownMin。
 * 缺失的 id 按 r1、r2… 取最小的未占用编号，保证同一份输入多次归一化结果一致
 * （授权记录与规则状态都按规则 id 定位，随机 id 会让它们对不上）。
 * @param {unknown} rules
 * @returns {any[]}
 */
function normalizeRules (rules) {
  const list = (Array.isArray(rules) ? rules : []).map(rule => cloneJson(rule))
  const used = new Set()
  for (const rule of list) {
    if (!isPlainObject(rule)) continue
    if (isNonEmptyString(rule.id)) {
      rule.id = rule.id.trim()
      used.add(rule.id)
    }
  }
  let seq = 1
  for (const rule of list) {
    if (!isPlainObject(rule)) continue
    if (!isNonEmptyString(rule.id)) {
      while (used.has(`r${seq}`)) seq++
      rule.id = `r${seq}`
      used.add(rule.id)
    }
    rule.actions = rule.actions ?? []
    rule.cooldownMin = rule.cooldownMin ?? 60
  }
  return list
}

/**
 * 视图：缺省为空的 stack
 * @param {unknown} view
 * @returns {any}
 */
function normalizeView (view) {
  if (view === undefined || view === null) return { type: 'stack', children: [] }
  const copy = cloneJson(view)
  if (!isPlainObject(copy)) return copy
  copy.type = copy.type ?? 'stack'
  if (copy.type === 'stack') copy.children = copy.children ?? []
  return copy
}

/**
 * 补全默认值并做无损的整理（去空白、布局钳制、剔除密钥值、丢弃未知顶层字段）。
 * 枚举或类型不对的值不在这里纠正，留给 validateCard 报出来，方便 AI 按错误修改。
 * @param {unknown} input
 * @param {{ now?: number }} [options] now 用于缺省的创建 / 更新时间
 * @returns {object} 新的卡片对象
 */
export function normalizeCard (input, { now = Date.now() } = {}) {
  const source = isPlainObject(input) ? input : {}
  const stamp = new Date(now).toISOString()
  const layout = isPlainObject(source.layout) ? source.layout : {}
  const bool = (value, fallback) => (typeof value === 'boolean' ? value : fallback)
  return {
    id: isNonEmptyString(source.id) ? source.id.trim() : createId('c'),
    version: source.version ?? CARD_VERSION,
    title: typeof source.title === 'string' ? source.title.trim() : (source.title ?? ''),
    showTitle: bool(source.showTitle, true),
    icon: isNonEmptyString(source.icon) ? source.icon.trim() : null,
    tags: normalizeTags(source.tags),
    projectId: isNonEmptyString(source.projectId) ? source.projectId.trim() : null,
    skin: source.skin ?? 'plain',
    color: source.color ?? 'c1',
    layout: clampItem({ x: layout.x, y: layout.y, w: layout.w, h: layout.h }, GRID_COLS),
    pinned: bool(source.pinned, false),
    hidden: bool(source.hidden, false),
    params: normalizeParams(source.params),
    sources: (Array.isArray(source.sources) ? source.sources : []).map(normalizeSource),
    view: normalizeView(source.view),
    onClick: source.onClick === undefined || source.onClick === null ? { type: 'detail' } : cloneJson(source.onClick),
    rules: normalizeRules(source.rules),
    createdAt: isNonEmptyString(source.createdAt) ? source.createdAt : stamp,
    updatedAt: isNonEmptyString(source.updatedAt) ? source.updatedAt : stamp,
    createdBy: isNonEmptyString(source.createdBy) ? source.createdBy : 'user'
  }
}

/**
 * 校验一个动作（点击事件与告警规则共用）
 * @param {unknown} action
 * @param {string} path
 * @param {(path: string, message: string) => void} add
 */
function validateAction (action, path, add) {
  if (!isPlainObject(action)) {
    add(path, '动作必须是对象')
    return
  }
  if (!ACTION_TYPES.includes(action.type)) {
    add(`${path}.type`, `动作类型必须是 ${ACTION_TYPES.join('、')} 之一`)
    return
  }
  // 下面这些字段同时是人工授权的对象，缺了就无从授权，必须在保存前拦住
  if ((action.type === 'link' || action.type === 'webhook') && !isNonEmptyString(action.url)) {
    add(`${path}.url`, `${action.type} 动作必须填写 url`)
  }
  if (action.type === 'command') {
    if (!isNonEmptyString(action.command)) add(`${path}.command`, 'command 动作必须填写 command')
    if (action.cwd !== undefined && action.cwd !== null && typeof action.cwd !== 'string') add(`${path}.cwd`, 'cwd 必须是字符串')
  }
  if (action.type === 'email') {
    const ok = isNonEmptyString(action.to) || (Array.isArray(action.to) && action.to.length > 0 && action.to.every(isNonEmptyString))
    if (!ok) add(`${path}.to`, 'email 动作必须填写收件人 to（字符串或字符串数组）')
  }
  // 没有标题的通知执行时才会失败，而规则往往很久才触发一次：在保存时就拦住
  if (action.type === 'notify' && !isNonEmptyString(action.title)) add(`${path}.title`, 'notify 动作必须填写 title')
}

/**
 * 校验布局是否为网格内的整数
 * @param {unknown} layout
 * @param {(path: string, message: string) => void} add
 */
function validateLayout (layout, add) {
  if (!isPlainObject(layout)) {
    add('layout', '布局必须是对象')
    return
  }
  const { x, y, w, h } = layout
  if (![x, y, w, h].every(Number.isInteger)) {
    add('layout', '布局的 x、y、w、h 必须是整数')
    return
  }
  if (w < 1 || w > GRID_COLS) add('layout.w', `宽度必须在 1–${GRID_COLS} 格之间`)
  if (h < 1 || h > CARD_MAX_H) add('layout.h', `高度必须在 1–${CARD_MAX_H} 格之间`)
  if (x < 1 || x + w - 1 > GRID_COLS) add('layout.x', `卡片不能超出 ${GRID_COLS} 列网格`)
  if (y < 1) add('layout.y', '行号必须不小于 1')
}

/**
 * 校验参数定义与取值
 * @param {unknown} params
 * @param {(path: string, message: string) => void} add
 */
function validateParams (params, add) {
  if (!isPlainObject(params)) {
    add('params', '参数必须是 { schema, values } 对象')
    return
  }
  const secretKeys = []
  if (!Array.isArray(params.schema)) {
    add('params.schema', '参数定义必须是数组')
  } else {
    const seen = new Set()
    params.schema.forEach((item, index) => {
      const path = `params.schema.${index}`
      if (!isPlainObject(item)) {
        add(path, '参数定义必须是对象')
        return
      }
      if (!isNonEmptyString(item.key)) add(`${path}.key`, '参数 key 不能为空')
      else if (!PARAM_KEY_RE.test(item.key)) add(`${path}.key`, '参数 key 只能由字母、数字、下划线、连字符组成，且不以数字开头，最长 32 个字符')
      else if (seen.has(item.key)) add(`${path}.key`, `参数 key「${item.key}」重复`)
      else seen.add(item.key)
      if (!PARAM_TYPES.includes(item.type)) add(`${path}.type`, `参数类型必须是 ${PARAM_TYPES.join('、')} 之一`)
      if (item.type === 'select' && !(Array.isArray(item.options) && item.options.length > 0)) {
        add(`${path}.options`, 'select 类型的参数必须提供非空的 options')
      }
      if (item.type === 'secret' && typeof item.key === 'string') secretKeys.push(item.key)
    })
  }
  if (!isPlainObject(params.values)) {
    add('params.values', '参数取值必须是对象')
    return
  }
  for (const key of secretKeys) {
    if (Object.hasOwn(params.values, key)) add(`params.values.${key}`, '密钥参数的值不能写在规格里，请在卡片设置中填写')
  }
}

/**
 * 校验数据源列表
 * @param {unknown} sources
 * @param {(path: string, message: string) => void} add
 * @returns {Set<string>} 合法的数据源 id，供规则交叉检查
 */
function validateSources (sources, add) {
  const ids = new Set()
  if (!Array.isArray(sources)) {
    add('sources', '数据源必须是数组')
    return ids
  }
  sources.forEach((source, index) => {
    const path = `sources.${index}`
    if (!isPlainObject(source)) {
      add(path, '数据源必须是对象')
      return
    }
    if (typeof source.id !== 'string' || !SOURCE_ID_RE.test(source.id)) {
      add(`${path}.id`, '数据源 id 必须以小写字母开头，只含小写字母、数字、下划线，最长 24 个字符')
    } else if (RESERVED_SOURCE_IDS.includes(source.id)) {
      add(`${path}.id`, `数据源 id 不能使用保留字 ${RESERVED_SOURCE_IDS.join('、')}`)
    } else if (ids.has(source.id)) {
      add(`${path}.id`, `数据源 id「${source.id}」重复`)
    } else {
      ids.add(source.id)
    }
    const typeOk = SOURCE_TYPES.includes(source.type)
    if (!typeOk) add(`${path}.type`, `数据源类型必须是 ${SOURCE_TYPES.join('、')} 之一`)
    if (!isPlainObject(source.config)) {
      add(`${path}.config`, '数据源配置必须是对象')
    } else if (source.type === 'command') {
      if (!isNonEmptyString(source.config.command)) add(`${path}.config.command`, 'command 数据源必须填写 command')
      const cwd = source.config.cwd
      if (cwd !== undefined && cwd !== null && typeof cwd !== 'string') add(`${path}.config.cwd`, 'cwd 必须是字符串')
    } else if (source.type === 'file') {
      if (!isNonEmptyString(source.config.path)) add(`${path}.config.path`, 'file 数据源必须填写 path')
    }
    for (const message of validateSchedule(source.schedule, typeOk ? source.type : undefined)) {
      add(`${path}.schedule`, message)
    }
    if (source.history !== undefined && source.history !== null) {
      if (!isPlainObject(source.history)) {
        add(`${path}.history`, '历史配置必须是对象')
      } else {
        const { max, field } = source.history
        if (!Number.isInteger(max) || max < 1 || max > HISTORY_MAX) add(`${path}.history.max`, `历史采样点上限必须是 1–${HISTORY_MAX} 的整数`)
        if (field !== undefined && field !== null && !isNonEmptyString(field)) add(`${path}.history.field`, '历史字段必须是非空字符串')
      }
    }
  })
  return ids
}

/**
 * 校验视图
 * @param {unknown} view
 * @param {(path: string, message: string) => void} add
 */
function validateView (view, add) {
  if (!isPlainObject(view)) {
    add('view', '视图必须是对象')
    return
  }
  if (view.type === 'stack') {
    if (!Array.isArray(view.children)) {
      add('view.children', 'stack 视图的 children 必须是数组')
      return
    }
    if (view.children.length > VIEW_CHILDREN_MAX) add('view.children', `stack 视图最多放 ${VIEW_CHILDREN_MAX} 个组件`)
    view.children.forEach((child, index) => {
      if (!isPlainObject(child)) add(`view.children.${index}`, '组件必须是对象')
      else if (!WIDGET_TYPES.includes(child.type)) add(`view.children.${index}.type`, `组件类型必须是 ${WIDGET_TYPES.join('、')} 之一`)
      // 按钮上的动作与点击事件、规则动作走同一套执行与授权，也要走同一套校验
      else if (child.type === 'button' && child.action !== undefined && child.action !== null) validateAction(child.action, `view.children.${index}.action`, add)
    })
    return
  }
  if (view.type === 'html') {
    if (typeof view.html !== 'string') add('view.html', 'html 视图的 html 必须是字符串')
    else if (view.html.length > HTML_MAX_CHARS) add('view.html', `html 内容不能超过 ${HTML_MAX_CHARS / 1024}KB`)
    return
  }
  add('view.type', '视图类型必须是 stack 或 html')
}

/**
 * 收集条件里 failures 引用的数据源 id（用于检查是否指向不存在的数据源）
 * @param {unknown} cond
 * @param {string[]} out
 * @param {number} depth
 * @returns {string[]}
 */
function failureSources (cond, out = [], depth = 0) {
  if (!isPlainObject(cond) || depth > 8) return out
  if (isPlainObject(cond.failures) && typeof cond.failures.source === 'string') out.push(cond.failures.source)
  for (const key of ['all', 'any']) {
    if (Array.isArray(cond[key])) cond[key].forEach(child => failureSources(child, out, depth + 1))
  }
  if (isPlainObject(cond.sustained)) failureSources(cond.sustained.cond, out, depth + 1)
  return out
}

/**
 * 校验告警规则
 * @param {unknown} rules
 * @param {Set<string>} sourceIds
 * @param {(path: string, message: string) => void} add
 */
function validateRules (rules, sourceIds, add) {
  if (!Array.isArray(rules)) {
    add('rules', '告警规则必须是数组')
    return
  }
  const seen = new Set()
  rules.forEach((rule, index) => {
    const path = `rules.${index}`
    if (!isPlainObject(rule)) {
      add(path, '告警规则必须是对象')
      return
    }
    if (typeof rule.id !== 'string' || !RULE_ID_RE.test(rule.id)) add(`${path}.id`, '规则 id 只能由字母、数字、下划线、连字符组成，最长 32 个字符')
    else if (seen.has(rule.id)) add(`${path}.id`, `规则 id「${rule.id}」重复`)
    else seen.add(rule.id)
    const conditionErrors = validateCondition(rule.when)
    for (const message of conditionErrors) add(`${path}.when`, message)
    if (conditionErrors.length === 0) {
      for (const id of failureSources(rule.when)) {
        if (!sourceIds.has(id)) add(`${path}.when`, `failures 引用的数据源「${id}」不存在`)
      }
    }
    if (!Array.isArray(rule.actions) || rule.actions.length === 0) add(`${path}.actions`, '规则至少要有一个动作')
    else rule.actions.forEach((action, i) => validateAction(action, `${path}.actions.${i}`, add))
    if (typeof rule.cooldownMin !== 'number' || !Number.isFinite(rule.cooldownMin) || rule.cooldownMin < 0) {
      add(`${path}.cooldownMin`, '冷却时间必须是不小于 0 的数字（分钟）')
    }
  })
}

/**
 * 校验卡片规格。建议先 normalizeCard 再校验；对未归一化的输入也保证不抛错。
 * @param {unknown} card
 * @returns {{ ok: boolean, errors: Array<{ path: string, message: string }> }}
 */
export function validateCard (card) {
  const errors = []
  const add = (path, message) => errors.push({ path, message })
  if (!isPlainObject(card)) {
    add('', '卡片必须是对象')
    return { ok: false, errors }
  }
  if (typeof card.id !== 'string' || !CARD_ID_RE.test(card.id)) add('id', '卡片 id 只能由字母、数字、下划线、连字符组成，最长 64 个字符')
  if (card.version !== CARD_VERSION) add('version', `不支持的规格版本，当前只支持 ${CARD_VERSION}`)
  if (typeof card.title !== 'string') add('title', '标题必须是字符串')
  else if (card.title.length > TITLE_MAX) add('title', `标题不能超过 ${TITLE_MAX} 个字符`)
  if (card.icon !== null && card.icon !== undefined && typeof card.icon !== 'string') add('icon', '图标必须是字符串或 null')
  if (!Array.isArray(card.tags) || !card.tags.every(isNonEmptyString)) add('tags', '标签必须是非空字符串组成的数组')
  if (card.projectId !== null && card.projectId !== undefined && typeof card.projectId !== 'string') add('projectId', '关联项目必须是字符串或 null')
  if (!SKINS.includes(card.skin)) add('skin', `皮肤必须是 ${SKINS.join('、')} 之一`)
  if (!COLORS.includes(card.color)) add('color', `颜色必须是 ${COLORS.join('、')} 之一`)
  validateLayout(card.layout, add)
  validateParams(card.params, add)
  const sourceIds = validateSources(card.sources, add)
  validateView(card.view, add)
  validateAction(card.onClick, 'onClick', add)
  validateRules(card.rules, sourceIds, add)
  let size = 0
  try {
    size = JSON.stringify(card).length
  } catch {
    // 环引用、BigInt 等无法序列化的内容也无法落盘
    add('', '卡片无法序列化为 JSON')
  }
  if (size > CARD_MAX_CHARS) add('', `卡片规格不能超过 ${CARD_MAX_CHARS / 1024}KB`)
  return { ok: errors.length === 0, errors }
}

/**
 * 把规格里的值转成授权用的文本：字符串取原文，其余类型用 JSON 表示。
 * 非字符串不直接跳过，是为了防止用数组等形态绕开授权。
 * @param {unknown} value
 * @returns {string}
 */
function rawText (value) {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}

/**
 * 命令的授权文本：命令 + 换行 + 工作目录（若有）。工作目录变了命令的效果也会变，所以一并纳入。
 * @param {unknown} command
 * @param {unknown} cwd
 * @returns {string} 没有命令时返回空串
 */
function commandText (command, cwd) {
  const text = rawText(command)
  if (text.trim() === '') return ''
  const dir = rawText(cwd)
  return dir.trim() === '' ? text : `${text}\n${dir}`
}

/**
 * 提取一个动作里需要授权的内容
 * @param {unknown} action
 * @param {string} where
 * @param {Array<{ kind: string, where: string, value: string }>} out
 */
function collectAction (action, where, out) {
  if (!isPlainObject(action)) return
  if (action.type === 'command') {
    const value = commandText(action.command, action.cwd)
    if (value) out.push({ kind: 'command', where, value })
  } else if (action.type === 'webhook') {
    const value = rawText(action.url)
    if (value.trim()) out.push({ kind: 'webhook', where, value })
  } else if (action.type === 'email') {
    // 收件人数组排序后再连接：顺序调整不算内容变化，不需要重新授权
    const value = Array.isArray(action.to) ? action.to.map(rawText).sort().join(',') : rawText(action.to)
    if (value.trim()) out.push({ kind: 'email', where, value })
  }
}

/**
 * 列出需要人工授权的内容：本机命令、本地文件路径、外发目标（Webhook 地址、邮件收件人）、自定义 HTML 视图。
 * value 取规格里的原文，不展开模板。自定义页面排在最后，定位固定为 view，value 是页面全文。
 * @param {unknown} card
 * @returns {Array<{ kind: 'command' | 'file' | 'webhook' | 'email' | 'html', where: string, value: string }>}
 */
export function sensitiveItems (card) {
  const out = []
  if (!isPlainObject(card)) return out
  const sources = Array.isArray(card.sources) ? card.sources : []
  sources.forEach((source, index) => {
    if (!isPlainObject(source) || !isPlainObject(source.config)) return
    const where = `sources.${isNonEmptyString(source.id) ? source.id : index}`
    if (source.type === 'command') {
      const value = commandText(source.config.command, source.config.cwd)
      if (value) out.push({ kind: 'command', where, value })
    } else if (source.type === 'file') {
      const value = rawText(source.config.path)
      if (value.trim()) out.push({ kind: 'file', where, value })
    }
  })
  collectAction(card.onClick, 'onClick', out)
  const rules = Array.isArray(card.rules) ? card.rules : []
  rules.forEach((rule, index) => {
    if (!isPlainObject(rule) || !Array.isArray(rule.actions)) return
    const base = `rules.${isNonEmptyString(rule.id) ? rule.id : index}`
    rule.actions.forEach((action, i) => collectAction(action, `${base}.actions.${i}`, out))
  })
  // 按钮组件上的动作同样需要授权；定位与顺序和宿主授权模块保持一致（规则之后、自定义页面之前）
  const children = isPlainObject(card.view) && Array.isArray(card.view.children) ? card.view.children : []
  children.forEach((child, index) => {
    if (isPlainObject(child) && child.type === 'button') collectAction(child.action, `view.children.${index}.action`, out)
  })
  // 页面的沙箱挡不住所有的数据外传途径，所以自定义页面本身要用户确认一次才显示
  if (isPlainObject(card.view) && card.view.type === 'html' && typeof card.view.html === 'string' && card.view.html.trim() !== '') {
    out.push({ kind: 'html', where: 'view', value: card.view.html })
  }
  return out
}

/**
 * 可发给页面或导出的卡片副本。目前等同深拷贝；密钥值本来就不在规格里，
 * 保留这个函数是为了以后有宿主私有字段时只改一处。
 * @param {unknown} card
 * @returns {any}
 */
export function publicCard (card) {
  return cloneJson(card)
}
