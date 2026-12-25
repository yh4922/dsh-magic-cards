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
  EXTRACT_KEYS_MAX,
  GRID_COLS,
  HISTORY_DEFAULT,
  HISTORY_MAX,
  HTML_MAX_CHARS,
  MIN_INTERVAL_SEC,
  POPUPS_MAX,
  SELECTOR_MAX,
  TITLE_MAX,
  VIEW_CHILDREN_MAX
} from './limits.js'
import { validateCondition } from './rules.js'
import { validateSchedule } from './schedule.js'
import { collectRefs, expandParams } from './template.js'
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
export const ACTION_TYPES = ['detail', 'link', 'refresh', 'popup', 'openSession', 'session', 'notify', 'webhook', 'email', 'command']
/** 页面端动作：要有人在页面前才有意义。规则在后台触发时没人看得到，所以规则里不提供 */
export const CLIENT_ACTION_TYPES = Object.freeze(['detail', 'link', 'refresh', 'popup', 'openSession'])
/** 告警规则里可用的动作类型 */
export const RULE_ACTION_TYPES = ACTION_TYPES.filter(type => !CLIENT_ACTION_TYPES.includes(type))
/**
 * feed 的行级动作（rowAction）里可用的类型。行数据来自外部，它能决定动作的内容，
 * 所以只放行「在本机界面里跳转」这一种：不发请求、不执行命令、不带出数据
 */
export const ROW_ACTION_TYPES = Object.freeze(['openSession'])
/**
 * DSH 会话 id。常见的是 session-<UUID>、webhook-<UUID>、im-<32 位十六进制>、裸 UUID，启动参数还能指定任意字符串，
 * 类型上只是普通字符串、没有格式约束（dsh-session/src/types.ts）。所以不限定写法，只挡住空白、控制字符与不可见字符，并限长
 */
export const SESSION_ID_RE = /^[^\s\p{C}]{1,200}$/u
/** 自定义弹窗的尺寸，缺省 md */
export const POPUP_SIZES = ['sm', 'md', 'lg']
// 弹窗 id 会出现在授权定位（popups.<id>.view…）与自定义页面的 data-mcx-action="popup:<id>" 里，不能带点号、冒号与空白
export const POPUP_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/
/** 缺省看板的 id。多看板还没做，字段先留着，卡片都落在这一块上 */
export const DEFAULT_BOARD_ID = 'default'
/** ai 数据源没写定时时的缺省：每天 09:00。AI 刷新要花模型额度，缺省成「仅手动」的话摘要卡片建好就再也不更新 */
export const AI_DEFAULT_SCHEDULE = Object.freeze({ mode: 'times', times: Object.freeze([Object.freeze({ days: 'daily', at: '09:00' })]) })

/** 「密钥用在哪里」这一类授权的种类名 */
export const SECRET_KIND = 'secret'
/** 密钥用在本机命令里时的目标 */
export const SECRET_LOCAL_TARGET = 'local-command'
/**
 * 「浏览器抓取会打开哪个站点」这一类授权的种类名。
 * 浏览器抓取用的是用户本机浏览器里的真实登录态：不经确认的话，写规格的一方（AI、导入的卡片）可以借它读任何已登录站点的页面
 */
export const BROWSER_KIND = 'browser'
const REQUEST_FIELDS = Object.freeze(['url', 'headers', 'body'])
/**
 * 允许出现 {{secret.x}} 的位置：数据源按类型列出 config 里的字段，动作按类型列出动作上的字段。
 * 只放行「发请求」与「执行命令」这两类：它们都有明确的目标（发到哪个源 / 本机命令）可以让用户确认；
 * 其余位置（通知正文、邮件、提问会话、AI 提示词、浏览器地址……）的内容会被显示、转发或交给模型，密钥不该出现在那里
 */
export const SECRET_FIELDS = Object.freeze({
  source: Object.freeze({ http: REQUEST_FIELDS, html: REQUEST_FIELDS, rss: REQUEST_FIELDS, command: Object.freeze(['command']) }),
  action: Object.freeze({ webhook: REQUEST_FIELDS, command: Object.freeze(['command']) })
})

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'
// 卡片与规则的 id 会被宿主用作存储键，只放行不会引起路径问题的字符
const CARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const BOARD_ID_RE = /^[A-Za-z0-9_-]{1,40}$/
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
  copy.schedule = copy.schedule ?? (copy.type === 'ai' ? cloneJson(AI_DEFAULT_SCHEDULE) : { mode: 'manual' })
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
 * 自定义弹窗：每项补尺寸与视图，整理 id 与标题。
 * 不是数组的值原样留给校验报错：悄悄丢掉的话，写错了形态的一方会以为弹窗已经建好
 * @param {unknown} popups
 * @returns {any}
 */
function normalizePopups (popups) {
  if (popups === undefined || popups === null) return []
  if (!Array.isArray(popups)) return cloneJson(popups)
  return popups.map(popup => {
    const copy = cloneJson(popup)
    if (!isPlainObject(copy)) return copy
    if (typeof copy.id === 'string') copy.id = copy.id.trim()
    if (typeof copy.title === 'string') copy.title = copy.title.trim()
    copy.size = copy.size ?? 'md'
    copy.view = normalizeView(copy.view)
    return copy
  })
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
    // 预留给多看板：目前所有逻辑都不看它，只保证字段在、取值合法
    boardId: typeof source.boardId === 'string' ? (source.boardId.trim() || DEFAULT_BOARD_ID) : (source.boardId ?? DEFAULT_BOARD_ID),
    skin: source.skin ?? 'plain',
    color: source.color ?? 'c1',
    layout: clampItem({ x: layout.x, y: layout.y, w: layout.w, h: layout.h }, GRID_COLS),
    pinned: bool(source.pinned, false),
    hidden: bool(source.hidden, false),
    params: normalizeParams(source.params),
    sources: (Array.isArray(source.sources) ? source.sources : []).map(normalizeSource),
    view: normalizeView(source.view),
    popups: normalizePopups(source.popups),
    onClick: source.onClick === undefined || source.onClick === null ? { type: 'detail' } : cloneJson(source.onClick),
    rules: normalizeRules(source.rules),
    createdAt: isNonEmptyString(source.createdAt) ? source.createdAt : stamp,
    updatedAt: isNonEmptyString(source.updatedAt) ? source.updatedAt : stamp,
    createdBy: isNonEmptyString(source.createdBy) ? source.createdBy : 'user'
  }
}

/**
 * 校验一个动作（点击事件、组件上的动作与告警规则共用）
 * @param {unknown} action
 * @param {string} path
 * @param {(path: string, message: string) => void} add
 * @param {Set<string>} [popupIds] 卡片里定义了的弹窗 id，popup 动作必须指向其中之一
 */
function validateAction (action, path, add, popupIds = new Set()) {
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
    // 标准输入只在明说要数据时才写：裸的解释器会把标准输入当脚本执行，缺省就把数据递过去等于让数据变成代码
    if (action.stdin !== undefined && action.stdin !== null && action.stdin !== 'data') add(`${path}.stdin`, "stdin 只能是 'data'（把卡片数据以 JSON 写入命令的标准输入）；不需要就不要写这个字段")
  }
  if (action.type === 'email') {
    const ok = isNonEmptyString(action.to) || (Array.isArray(action.to) && action.to.length > 0 && action.to.every(isNonEmptyString))
    if (!ok) add(`${path}.to`, 'email 动作必须填写收件人 to（字符串或字符串数组）')
  }
  // 没有标题的通知执行时才会失败，而规则往往很久才触发一次：在保存时就拦住
  if (action.type === 'notify' && !isNonEmptyString(action.title)) add(`${path}.title`, 'notify 动作必须填写 title')
  // 弹窗 id 必须写死：它不参与模板，指向不存在的弹窗时点了没反应，用的人无从知道是哪里错了
  if (action.type === 'popup') {
    if (!isNonEmptyString(action.popup)) add(`${path}.popup`, 'popup 动作必须填写 popup（要打开的弹窗 id，在卡片的 popups 里定义）')
    else if (!popupIds.has(action.popup)) add(`${path}.popup`, `弹窗「${action.popup}」不存在：popup 必须是卡片 popups 里某一项的 id${popupIds.size > 0 ? `（现有：${[...popupIds].join('、')}）` : '（这张卡片还没有定义弹窗）'}`)
  }
  // 这里只查有没有写：sessionId 通常是模板（{{row.id}}），真正的写法要等执行时展开之后才能核对
  if (action.type === 'openSession' && !isNonEmptyString(action.sessionId)) add(`${path}.sessionId`, 'openSession 动作必须填写 sessionId（要打开的会话 id，可引用数据；在 feed 的 rowAction 里写 {{row.id}}）')
}

/**
 * 校验 feed 的行级动作：点列表里的某一行时执行，{{row.字段}} 指向被点的那一行
 * @param {any} child 组件
 * @param {string} path
 * @param {(path: string, message: string) => void} add
 */
function validateRowAction (child, path, add) {
  const action = child.rowAction
  if (action === undefined || action === null) return
  if (child.type !== 'feed') add(path, `rowAction 只能写在 feed 组件上，${child.type} 组件请用 action`)
  else if (isPlainObject(action) && !ROW_ACTION_TYPES.includes(action.type)) add(`${path}.type`, `rowAction 的动作类型只能是 ${ROW_ACTION_TYPES.join('、')}`)
  else validateAction(action, path, add)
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
  // 参数只展开一次：值里再写 {{params.x}} 的话，授权时看到的是这段字面，用的人却以为它会被换成另一个参数的值
  for (const key of Object.keys(params.values)) {
    let nested = false
    // 无字段的 {{params}} 另有一条规则管（见 validateRefs），这里不重复报
    try { nested = collectRefs(params.values[key]).some(ref => ref.startsWith('params.')) } catch {}
    if (nested) add(`params.values.${key}`, '参数的值里不能再引用参数（{{params.…}}）：参数只展开一次，值里的引用会原样留下。请直接写出最终的值')
  }
}

/**
 * 校验数据源列表
 * @param {unknown} sources
 * @param {(path: string, message: string) => void} add
 * @param {Record<string, unknown> | null} [params] 卡片的 params.values：浏览器抓取的站点要展开参数之后才知道。
 *   为 null 表示参数本身就不合法（另有报错），此时不查站点，免得一处错报成两处
 * @returns {Set<string>} 合法的数据源 id，供规则交叉检查
 */
function validateSources (sources, add, params = null) {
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
    } else if (source.type === 'html' || source.type === 'browser') {
      validateExtract(source.config.extract, `${path}.config.extract`, add)
      // 站点是用户要确认的对象，必须在保存时就能确定；确定不了的话这个数据源永远停在「待确认」，却没有可确认的东西。
      // 地址里写了密钥引用的另有一条更准确的报错（密钥的位置校验），这里不重复
      if (source.type === 'browser' && params !== null && browserTarget(source.config, params) === null && !hasSecretRef(source.config.url)) {
        add(`${path}.config.url`, 'browser 数据源的 url 必须是 http / https 地址，协议、主机与端口要写死或来自有值的参数（{{params.x}}），不能来自数据源的数据：浏览器抓取带着用户的登录态，用户要确认的正是「打开哪个站点」')
      }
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
 * 校验网页提取规则的规模：键数与选择器长度都有上限。
 * 选择器来自规格（可能是 AI 写的），在用户的浏览器或解析器里执行，超长的选择器只会是误用或有意拖慢
 * @param {unknown} extract
 * @param {string} path
 * @param {(path: string, message: string) => void} add
 */
function validateExtract (extract, path, add) {
  if (!isPlainObject(extract)) return
  const keys = Object.keys(extract)
  if (keys.length > EXTRACT_KEYS_MAX) add(path, `extract 最多 ${EXTRACT_KEYS_MAX} 项`)
  for (const key of keys) {
    const rule = extract[key]
    const selector = typeof rule === 'string' ? rule : (isPlainObject(rule) ? rule.selector : undefined)
    if (typeof selector === 'string' && selector.length > SELECTOR_MAX) add(`${path}.${key}`, `选择器不能超过 ${SELECTOR_MAX} 个字符`)
  }
}

/**
 * 校验视图（卡片正文与各弹窗共用）
 * @param {unknown} view
 * @param {(path: string, message: string) => void} add
 * @param {string} [base] 报错路径的前缀：正文为 view，弹窗为 popups.<序号>.view
 * @param {Set<string>} [popupIds] 卡片里定义了的弹窗 id
 */
function validateView (view, add, base = 'view', popupIds = new Set()) {
  if (!isPlainObject(view)) {
    add(base, '视图必须是对象')
    return
  }
  if (view.type === 'stack') {
    if (!Array.isArray(view.children)) {
      add(`${base}.children`, 'stack 视图的 children 必须是数组')
      return
    }
    if (view.children.length > VIEW_CHILDREN_MAX) add(`${base}.children`, `stack 视图最多放 ${VIEW_CHILDREN_MAX} 个组件`)
    view.children.forEach((child, index) => {
      if (!isPlainObject(child)) {
        add(`${base}.children.${index}`, '组件必须是对象')
      } else if (!WIDGET_TYPES.includes(child.type)) {
        add(`${base}.children.${index}.type`, `组件类型必须是 ${WIDGET_TYPES.join('、')} 之一`)
      } else {
        // 任何组件都可以带点击动作（不只是按钮）。它与点击事件、规则动作走同一套执行与授权，也要走同一套校验
        if (child.action !== undefined && child.action !== null) validateAction(child.action, `${base}.children.${index}.action`, add, popupIds)
        validateRowAction(child, `${base}.children.${index}.rowAction`, add)
      }
    })
    return
  }
  if (view.type === 'html') {
    if (typeof view.html !== 'string') add(`${base}.html`, 'html 视图的 html 必须是字符串')
    else if (view.html.length > HTML_MAX_CHARS) add(`${base}.html`, `html 内容不能超过 ${HTML_MAX_CHARS / 1024}KB`)
    return
  }
  add(`${base}.type`, '视图类型必须是 stack 或 html')
}

/**
 * 校验自定义弹窗的 id、标题、尺寸与数量（视图另行校验：要先知道全部弹窗 id，弹窗里的组件才能互相引用）
 * @param {unknown} popups
 * @param {(path: string, message: string) => void} add
 * @returns {Set<string>} 合法的弹窗 id，供 popup 动作交叉检查
 */
function validatePopups (popups, add) {
  const ids = new Set()
  // 归一化会补上空数组；直接拿未归一化的规格来校验时，缺这个字段不算错
  if (popups === undefined || popups === null) return ids
  if (!Array.isArray(popups)) {
    add('popups', '弹窗必须是数组，每项形如 { id, title?, size?, view }')
    return ids
  }
  if (popups.length > POPUPS_MAX) add('popups', `一张卡片最多定义 ${POPUPS_MAX} 个弹窗`)
  popups.forEach((popup, index) => {
    const path = `popups.${index}`
    if (!isPlainObject(popup)) {
      add(path, '弹窗必须是对象')
      return
    }
    if (typeof popup.id !== 'string' || !POPUP_ID_RE.test(popup.id)) add(`${path}.id`, '弹窗 id 必须以小写字母开头，只含小写字母、数字、下划线、连字符，最长 32 个字符')
    else if (ids.has(popup.id)) add(`${path}.id`, `弹窗 id「${popup.id}」重复`)
    else ids.add(popup.id)
    if (popup.title !== undefined && popup.title !== null) {
      if (typeof popup.title !== 'string') add(`${path}.title`, '弹窗标题必须是字符串')
      else if (popup.title.length > TITLE_MAX) add(`${path}.title`, `弹窗标题不能超过 ${TITLE_MAX} 个字符`)
    }
    if (popup.size !== undefined && !POPUP_SIZES.includes(popup.size)) add(`${path}.size`, `弹窗尺寸必须是 ${POPUP_SIZES.join('、')} 之一`)
  })
  return ids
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
    else {
      rule.actions.forEach((action, i) => {
        if (isPlainObject(action) && CLIENT_ACTION_TYPES.includes(action.type)) {
          add(`${path}.actions.${i}.type`, `告警规则的动作不能是 ${action.type}：它要有人在页面前才有意义，规则在后台触发时会被忽略。可用的类型是 ${RULE_ACTION_TYPES.join('、')}`)
        } else {
          validateAction(action, `${path}.actions.${i}`, add)
        }
      })
    }
    if (typeof rule.cooldownMin !== 'number' || !Number.isFinite(rule.cooldownMin) || rule.cooldownMin < 0) {
      add(`${path}.cooldownMin`, '冷却时间必须是不小于 0 的数字（分钟）')
    }
  })
}

// 与 shared/template.js 的引用写法一致，只用来把剩下的引用换成占位符
const REF_RE = /\{\{\s*[^{}\s]+\s*\}\}/g
const SECRET_PREFIX = 'secret.'
// 地址解析器会把制表符与换行符从地址的任何位置剥掉：「{<制表符>{」到了解析器眼里就是「{{」
const URL_IGNORED_RE = /[\t\n\r]/g
// 决定源的那一段：协议、冒号后任意多个斜杠（http / https 里 \ 等同 /，个数与方向都不影响解析），
// 再到第一个 / \ ? # 之前——用户名、密码、主机、端口都在这里
const URL_AUTHORITY_RE = /^[^:]*:[/\\]*[^/\\?#]*/

/**
 * 一段内容里引用了哪些密钥参数（{{secret.键}} 里的键；{{secret.键.x}} 也算引用了这个键）
 * @param {unknown} value
 * @returns {string[]}
 */
function secretKeysIn (value) {
  const keys = []
  for (const ref of collectRefs(value)) {
    if (!ref.startsWith(SECRET_PREFIX)) continue
    const key = ref.slice(SECRET_PREFIX.length).split('.')[0]
    if (key && !keys.includes(key)) keys.push(key)
  }
  return keys
}

/** 是否出现了密钥引用（含无字段的 {{secret}}） */
const hasSecretRef = value => collectRefs(value).some(ref => ref === 'secret' || ref.startsWith(SECRET_PREFIX))

/**
 * 一个地址（已展开参数）会把请求发到哪个源（协议 + 主机 + 端口）。
 * 地址里还留着的引用（密钥、数据源的数据、认不出来的 {{…}}）只允许出现在路径、查询串这些不影响源的位置。
 * 这里给出的源必须就是执行时解析器眼里的源——执行时拿到的是原文（引用要么原样留着、要么被换成真实值），不是占位符：
 * 1. 决定源的那一段（协议到第一个 / \ ? # 之前，含用户名、密码、端口）里出现「{{」就判为无法确定。
 *    只看占位符替换后的结果不够：「https://a{{@内网主机/}}@good.example」替换后主机是 good.example，原文的主机却是那台内网主机
 * 2. 原文不替换直接解析、把引用换成两种不同的占位符各解析一次，三次得到的源必须相同
 * @param {unknown} url
 * @returns {string | null} 形如 https://api.example.com；无法确定时为 null
 */
export function pinnedOrigin (url) {
  if (typeof url !== 'string' || url.trim() === '') return null
  const text = url.trim()
  const head = URL_AUTHORITY_RE.exec(text.replace(URL_IGNORED_RE, ''))
  if (head === null || head[0].includes('{{')) return null
  const originOf = value => {
    try {
      const parsed = new URL(value)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null
    } catch {
      return null
    }
  }
  const literal = originOf(text)
  if (literal === null) return null
  return literal === originOf(text.replace(REF_RE, 'x')) && literal === originOf(text.replace(REF_RE, 'y1')) ? literal : null
}

/**
 * 带着密钥发出去的那次请求的形态：类型、方法、地址、请求头、请求体（都只展开了参数，密钥引用与数据引用保持字面）。
 * 密钥使用的授权指纹就对它计算——同一个源上换一个接口、换一种方法、多带一个请求头，都是用户没看过的另一次请求。
 * 方法的取法与执行时一致：html / rss 只会发 GET；http 缺省 GET、webhook 缺省 POST；写了就取大写
 * @param {string} type http / html / rss / webhook
 * @param {Record<string, unknown>} expanded 已展开参数的数据源配置或动作
 * @returns {{ type: string, method: string, url: string, headers: unknown, body: unknown }}
 */
function requestShape (type, expanded) {
  const fixed = type === 'html' || type === 'rss'
  const written = !fixed && typeof expanded.method === 'string' && expanded.method.trim() !== ''
  return {
    type,
    method: written ? expanded.method.trim().toUpperCase() : (type === 'webhook' ? 'POST' : 'GET'),
    url: typeof expanded.url === 'string' ? expanded.url.trim() : '',
    headers: expanded.headers ?? null,
    body: expanded.body ?? null
  }
}

/**
 * 一处配置（数据源的 config，或一个动作）里密钥的用法：用了哪些密钥、发往哪个目标、这次请求长什么样、有没有用在不允许的位置。
 * 先展开参数再看：参数值也是规格的一部分，展开之后的内容才是真正会被执行的内容。
 * 校验、授权清单、执行前的闸门都调用这一个函数，三处对「密钥用在哪里」的判断不会各说各话。
 * @param {'source' | 'action'} scope
 * @param {unknown} type 数据源或动作的类型
 * @param {unknown} target 数据源的 config，或动作对象
 * @param {Record<string, unknown>} [params] 卡片的 params.values
 * @returns {{ keys: string[], target: string | null, request: ReturnType<typeof requestShape> | null, errors: Array<{ field: string, message: string }> }}
 *   target 为源字符串或 'local-command'；没用到密钥、或目标无法确定时为 null。request 只有发请求的类型（http / html / rss / webhook）
 *   且目标确定时才有。errors 非空时这一处不能带着密钥执行
 */
export function secretUsage (scope, type, target, params) {
  const out = { keys: [], target: null, request: null, errors: [] }
  if (!isPlainObject(target)) return out
  const expanded = expandParams(target, isPlainObject(params) ? params : {})
  if (!isPlainObject(expanded)) return out
  const table = SECRET_FIELDS[scope] ?? {}
  const allowed = typeof type === 'string' && Object.hasOwn(table, type) ? table[type] : null
  const noun = scope === 'source' ? '数据源' : '动作'
  for (const field of Object.keys(expanded)) {
    if (!hasSecretRef(expanded[field])) continue
    if (allowed === null) {
      out.errors.push({ field, message: `${String(type)} ${noun}里不能引用 {{secret.…}}：密钥只能用在 http / html / rss 数据源与 webhook 动作的地址、请求头、请求体，以及 command 的命令里` })
    } else if (!allowed.includes(field)) {
      out.errors.push({ field, message: `${String(type)} ${noun}的 ${field} 里不能引用 {{secret.…}}：密钥只能用在 ${allowed.join('、')} 里` })
    } else {
      for (const key of secretKeysIn(expanded[field])) {
        if (!out.keys.includes(key)) out.keys.push(key)
      }
    }
  }
  if (out.keys.length === 0) return out
  if (type === 'command') {
    out.target = SECRET_LOCAL_TARGET
  } else {
    out.target = pinnedOrigin(expanded.url)
    if (out.target === null) {
      out.errors.push({ field: 'url', message: '这里用到了密钥，地址的协议、主机与端口必须写死或来自参数（{{params.x}}），不能来自密钥或数据源的数据：用户要确认的正是「密钥会被发到哪里」。密钥只能放在路径、查询串、请求头或请求体里' })
    } else {
      out.request = requestShape(type, expanded)
    }
  }
  return out
}

/** 数据源、规则、弹窗的定位：有 id 用 id，没有（未归一化、老数据）退回序号 */
const whereKey = (item, index) => (isNonEmptyString(item?.id) ? item.id : index)

/**
 * 卡片里的全部视图：正文在前，各弹窗按定义的顺序在后
 * @param {any} card
 * @returns {Array<{ view: unknown, where: string, path: string, popup: boolean }>}
 *   where 是授权用的定位（弹窗按 id），path 是校验报错用的路径（按序号）
 */
function viewSites (card) {
  const out = [{ view: card.view, where: 'view', path: 'view', popup: false }]
  const popups = Array.isArray(card.popups) ? card.popups : []
  popups.forEach((popup, index) => {
    if (isPlainObject(popup)) out.push({ view: popup.view, where: `popups.${whereKey(popup, index)}.view`, path: `popups.${index}.view`, popup: true })
  })
  return out
}

/**
 * 卡片里全部动作所在的位置，顺序固定：点击事件、规则动作、正文组件上的动作、各弹窗组件上的动作。
 * 组件上的动作包括它自己的 action 与 feed 的行级动作 rowAction，同一个组件上 action 在前。
 * 校验、授权清单（这里的 sensitiveItems 与宿主的 describeItems）、密钥位置检查都从这一个函数取位置，
 * 新增一处能放动作的地方时只改这里，几处的定位与顺序不会各说各话
 * @param {unknown} card
 * @returns {Array<{ action: any, where: string, path: string, popup: boolean }>}
 *   where 是授权与执行用的定位（按 id），path 是校验报错用的路径（按序号）；popup 表示这个动作在弹窗里。不是对象的动作不列出
 */
export function actionSites (card) {
  const out = []
  if (!isPlainObject(card)) return out
  const push = (action, where, path, popup = false) => {
    if (isPlainObject(action)) out.push({ action, where, path, popup })
  }
  push(card.onClick, 'onClick', 'onClick')
  const rules = Array.isArray(card.rules) ? card.rules : []
  rules.forEach((rule, index) => {
    if (!isPlainObject(rule) || !Array.isArray(rule.actions)) return
    rule.actions.forEach((item, i) => push(item, `rules.${whereKey(rule, index)}.actions.${i}`, `rules.${index}.actions.${i}`))
  })
  for (const site of viewSites(card)) {
    const children = isPlainObject(site.view) && Array.isArray(site.view.children) ? site.view.children : []
    children.forEach((child, index) => {
      if (!isPlainObject(child)) return
      for (const key of ['action', 'rowAction']) push(child[key], `${site.where}.children.${index}.${key}`, `${site.path}.children.${index}.${key}`, site.popup)
    })
  }
  return out
}

/**
 * 卡片里全部自定义页面（html 视图）所在的位置：正文在前，各弹窗在后。空白的页面不列出
 * @param {unknown} card
 * @returns {Array<{ where: string, html: string }>} where 为 view 或 popups.<弹窗 id>.view
 */
export function htmlSites (card) {
  const out = []
  if (!isPlainObject(card)) return out
  for (const site of viewSites(card)) {
    const view = site.view
    if (isPlainObject(view) && view.type === 'html' && typeof view.html === 'string' && view.html.trim() !== '') out.push({ where: site.where, html: view.html })
  }
  return out
}

/**
 * 一个 browser 数据源会用用户的登录态打开哪个站点：地址只展开参数之后的源（协议 + 主机 + 端口）。
 * 校验、授权清单、调度闸门、试跑都调用这一个函数
 * @param {unknown} config browser 数据源的 config
 * @param {unknown} [params] 卡片的 params.values
 * @returns {string | null} 形如 https://tickets.example.com；地址缺失、不是 http / https、或源取决于运行时才知道的值时为 null
 */
export function browserTarget (config, params) {
  if (!isPlainObject(config)) return null
  return pinnedOrigin(expandParams(config.url, isPlainObject(params) ? params : {}))
}

/**
 * 浏览器抓取这一项授权给用户看的文本
 * @param {string} target 源字符串
 * @returns {string}
 */
export function browserUseText (target) {
  return `浏览器抓取 → ${target}`
}

/**
 * 卡片里的浏览器抓取会打开哪些站点。同一个源只列一次（where 取第一个指向它的数据源）：
 * 用户确认的是「可以带着我的登录态读这个站点」，站点上的哪个页面不再逐个确认。
 * 站点无法确定的数据源（校验会拦住；老数据里可能有）不出现在这里，它们也不会被执行
 * @param {unknown} card
 * @returns {Array<{ target: string, where: string }>}
 */
export function browserUses (card) {
  const out = []
  if (!isPlainObject(card)) return out
  const params = isPlainObject(card.params) ? card.params.values : undefined
  const sources = Array.isArray(card.sources) ? card.sources : []
  sources.forEach((source, index) => {
    if (!isPlainObject(source) || source.type !== BROWSER_KIND) return
    const target = browserTarget(source.config, params)
    if (target !== null && !out.some(item => item.target === target)) out.push({ target, where: `sources.${whereKey(source, index)}` })
  })
  return out
}

/**
 * 遍历卡片里所有可能用到密钥的地方（数据源、点击事件、规则动作、正文组件上的动作），顺序与授权清单一致。
 * 弹窗里的动作不在其中：弹窗里任何位置都不允许引用密钥（见 validateRefs）
 * @param {any} card
 * @param {(site: { scope: 'source' | 'action', type: unknown, target: unknown, where: string, path: string }) => void} visit
 *   where 是授权用的定位（按 id），path 是校验报错用的路径（按下标）
 */
function eachSecretSite (card, visit) {
  const sources = Array.isArray(card.sources) ? card.sources : []
  sources.forEach((source, index) => {
    if (!isPlainObject(source)) return
    visit({ scope: 'source', type: source.type, target: source.config, where: `sources.${whereKey(source, index)}`, path: `sources.${index}.config` })
  })
  for (const site of actionSites(card)) {
    if (!site.popup) visit({ scope: 'action', type: site.action.type, target: site.action, where: site.where, path: site.path })
  }
}

/**
 * 密钥使用这一项授权给用户看的文本：发请求的写出方法与（展开参数后的）地址，本机命令只说「本机命令」
 * @param {string} label 参数的名称，没起名称时用键名
 * @param {string} target 源字符串或 'local-command'
 * @param {{ method: string, url: string } | null} [request] 这次请求的形态；没有时退回只写目标
 * @returns {string}
 */
export function secretUseText (label, target, request) {
  if (target === SECRET_LOCAL_TARGET) return `密钥「${label}」 → 本机命令`
  return `密钥「${label}」 → ${isPlainObject(request) ? `${request.method} ${request.url}` : target}`
}

/**
 * 卡片里每个密钥被用在了哪里。
 * 发请求的位置（http / html / rss 数据源、webhook 动作）逐条列出，不跨位置合并：令牌在同一个源上能做的事千差万别，
 * 用户确认的是「这一次请求」，不是「这个源上的任何请求」。本机命令里的用法合并成一项（where 取第一个位置）：
 * 命令的内容本身另有 command 类授权逐条覆盖。
 * 用法不合规的位置（校验会拦住；老数据里可能有）不出现在这里，那些位置执行时也拿不到密钥。
 * @param {unknown} card
 * @returns {Array<{ key: string, target: string, where: string, label: string, request: { type: string, method: string, url: string, headers: unknown, body: unknown } | null }>}
 *   request 为这次请求的形态（指纹与展示文本都从它来）；本机命令的条目为 null
 */
export function secretUses (card) {
  const out = []
  if (!isPlainObject(card)) return out
  const params = isPlainObject(card.params) ? card.params : {}
  const labels = new Map()
  for (const item of Array.isArray(params.schema) ? params.schema : []) {
    if (isPlainObject(item) && typeof item.key === 'string' && isNonEmptyString(item.label)) labels.set(item.key, item.label.trim())
  }
  const local = new Set()
  eachSecretSite(card, site => {
    const usage = secretUsage(site.scope, site.type, site.target, params.values)
    if (usage.errors.length > 0 || usage.target === null) return
    for (const key of usage.keys) {
      if (usage.request === null) {
        if (local.has(key)) continue
        local.add(key)
      }
      out.push({ key, target: usage.target, where: site.where, label: labels.get(key) ?? key, request: usage.request })
    }
  })
  return out
}

/**
 * 校验模板引用：密钥只能出现在允许的位置；无字段的 {{params}} / {{secret}} / {{card}} 一律不接受。
 * @param {any} card
 * @param {Set<string>} sourceIds
 * @param {(path: string, message: string) => void} add
 */
function validateRefs (card, sourceIds, add) {
  const values = isPlainObject(card.params) ? card.params.values : undefined
  eachSecretSite(card, site => {
    for (const error of secretUsage(site.scope, site.type, site.target, values).errors) add(`${site.path}.${error.field}`, error.message)
  })
  // 其余位置：把数据源的 config 与各处动作摘掉之后，剩下的任何地方都不该出现密钥引用。
  // 弹窗整个留在「其余位置」里：弹窗的标题、组件、自定义页面，连同弹窗组件上的动作，都不能引用密钥
  const view = card.view
  const rest = {
    ...card,
    sources: Array.isArray(card.sources) ? card.sources.map(source => (isPlainObject(source) ? { ...source, config: undefined } : source)) : card.sources,
    onClick: undefined,
    rules: Array.isArray(card.rules) ? card.rules.map(rule => (isPlainObject(rule) ? { ...rule, actions: undefined } : rule)) : card.rules,
    view: isPlainObject(view) && Array.isArray(view.children)
      ? { ...view, children: view.children.map(child => (isPlainObject(child) ? { ...child, action: undefined, rowAction: undefined } : child)) }
      : view
  }
  for (const key of Object.keys(rest)) {
    if (hasSecretRef(rest[key])) add(key, '这里不能引用 {{secret.…}}：密钥只在宿主端发请求、执行命令时使用，只能写在 http / html / rss 数据源与 webhook 动作的地址、请求头、请求体，以及 command 的命令里')
  }
  // 无字段的引用会被渲染成整个对象（{{params}} 就是全部参数）：授权时看到的是字面，执行时却成了另一样东西。
  // 自定义页面的正文（卡片的与各弹窗的）不查 params / card：那里是任意的 HTML 与脚本，而且页面自有一道授权
  const bare = ['params', 'secret']
  if (!sourceIds.has('card')) bare.push('card')
  const withoutHtml = item => (isPlainObject(item) && item.type === 'html' ? { ...item, html: undefined } : item)
  for (const key of Object.keys(card)) {
    let value = card[key]
    if (key === 'view') value = withoutHtml(view)
    else if (key === 'popups' && Array.isArray(value)) value = value.map(popup => (isPlainObject(popup) ? { ...popup, view: withoutHtml(popup.view) } : popup))
    const hit = collectRefs(value).find(ref => bare.includes(ref))
    if (hit !== undefined) add(key, `不能写无字段的 {{${hit}}}：引用必须带字段，如 {{${hit}.${hit === 'card' ? 'title' : '键'}}}`)
  }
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
  // 归一化会补上缺省值；直接拿未归一化的规格来校验时，缺这个字段不算错
  if (card.boardId !== undefined && (typeof card.boardId !== 'string' || !BOARD_ID_RE.test(card.boardId))) add('boardId', '看板 id 只能由字母、数字、下划线、连字符组成，最长 40 个字符')
  if (!SKINS.includes(card.skin)) add('skin', `皮肤必须是 ${SKINS.join('、')} 之一`)
  if (!COLORS.includes(card.color)) add('color', `颜色必须是 ${COLORS.join('、')} 之一`)
  validateLayout(card.layout, add)
  validateParams(card.params, add)
  const sourceIds = validateSources(card.sources, add, isPlainObject(card.params) && isPlainObject(card.params.values) ? card.params.values : null)
  const popupIds = validatePopups(card.popups, add)
  validateView(card.view, add, 'view', popupIds)
  if (Array.isArray(card.popups)) {
    card.popups.forEach((popup, index) => {
      if (isPlainObject(popup)) validateView(popup.view, add, `popups.${index}.view`, popupIds)
    })
  }
  validateAction(card.onClick, 'onClick', add, popupIds)
  validateRules(card.rules, sourceIds, add)
  try {
    validateRefs(card, sourceIds, add)
  } catch {
    // 结构太离谱（环引用等）时上面的检查已经报过错，这里不能再抛
  }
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
 * 列出需要人工授权的内容：本机命令、本地文件路径、外发目标（Webhook 地址、邮件收件人）、浏览器抓取的站点、密钥的使用位置、自定义 HTML 视图（卡片正文的与各弹窗的）。
 * value 取规格里的原文，不展开模板（两类例外，都要展开参数才知道：浏览器抓取项的 value 是「浏览器抓取 → 源」，另带 target；
 * 密钥项的 value 是「密钥 → 方法 地址」或「密钥 → 本机命令」的说明文本，另带 key 与 target）。
 * 顺序固定，与宿主授权模块的 describeItems 一致：数据源（命令、文件）、点击事件、规则动作、正文组件上的动作、各弹窗组件上的动作、
 * 浏览器抓取的站点（同源合并为一项）、密钥的使用位置、自定义页面（先正文、后各弹窗）。
 * 密钥项里发请求的位置逐条列出（同一个源上的两个数据源是两项），本机命令合并成一项。
 * 自定义页面的定位为 view 或 popups.<弹窗 id>.view，value 是页面全文，每个页面各是一项。
 * @param {unknown} card
 * @returns {Array<{ kind: 'command' | 'file' | 'webhook' | 'email' | 'browser' | 'secret' | 'html', where: string, value: string, key?: string, target?: string }>}
 */
export function sensitiveItems (card) {
  const out = []
  if (!isPlainObject(card)) return out
  const sources = Array.isArray(card.sources) ? card.sources : []
  sources.forEach((source, index) => {
    if (!isPlainObject(source) || !isPlainObject(source.config)) return
    const where = `sources.${whereKey(source, index)}`
    if (source.type === 'command') {
      const value = commandText(source.config.command, source.config.cwd)
      if (value) out.push({ kind: 'command', where, value })
    } else if (source.type === 'file') {
      const value = rawText(source.config.path)
      if (value.trim()) out.push({ kind: 'file', where, value })
    }
  })
  // 点击事件、规则动作、正文与弹窗里任意组件上的动作：受管的三种（command / webhook / email）同样需要授权
  for (const site of actionSites(card)) collectAction(site.action, site.where, out)
  // 浏览器抓取带着用户的登录态：打开哪个站点要用户确认；AI 改卡后换了站点就是一项新的待授权
  for (const use of browserUses(card)) {
    out.push({ kind: BROWSER_KIND, where: use.where, target: use.target, value: browserUseText(use.target) })
  }
  // 密钥用在哪一次请求里要用户确认：AI 改卡后把已填的密钥指向另一台主机、或在同一个源上换了接口，都是一项新的待授权
  for (const use of secretUses(card)) {
    out.push({ kind: SECRET_KIND, where: use.where, key: use.key, target: use.target, value: secretUseText(use.label, use.target, use.request) })
  }
  // 页面的沙箱挡不住所有的数据外传途径，所以自定义页面本身要用户确认一次才显示；弹窗里的页面各自确认
  for (const site of htmlSites(card)) out.push({ kind: 'html', where: site.where, value: site.html })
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
