/*
 * @Description: 人工授权：本机命令、本地文件、Webhook 地址、邮件收件人按「展开参数后的实际内容」计算指纹，密钥按使用位置逐条计算指纹（键 + 这次请求的方法、地址、请求头、请求体；本机命令为键 + 目标），自定义 HTML 视图按全文计算指纹，用户确认过的指纹记在 authz.json，内容一变即回到待授权
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/authz.js
 */
import { createHash } from 'node:crypto'
import { SECRET_KIND, SECRET_LOCAL_TARGET, secretUses, secretUseText } from '../shared/spec.js'
import { expandParams } from '../shared/template.js'
import { isPlainObject } from '../shared/util.js'
import { createJsonFile } from './jsonfile.js'
import { stableStringify } from './stable.js'

// 展开参数的实现在 shared/template.js：指纹计算与真正的执行（调度器、动作执行器）调用的是同一个函数。
// 这里原样转出，保持授权模块对外的接口不变
export { expandParams, SECRET_KIND }

export const AUTHZ_VERSION = 1
/** 需要授权后才能执行的数据源类型 */
export const GATED_SOURCE_TYPES = Object.freeze(['command', 'file'])
/** 需要授权后才能执行的动作类型（类型名同时就是授权的种类） */
export const GATED_ACTION_TYPES = Object.freeze(['command', 'webhook', 'email'])
/**
 * 自定义 HTML 视图的授权种类与定位。
 * 页面的沙箱挡不住所有的数据外传途径（WebRTC、preconnect 这类底层旁路），所以自定义页面本身要用户看过、确认一次才显示；
 * 宿主不因此拦截任何执行——渲染在页面端，页面只在已授权时才创建 iframe
 */
export const HTML_KIND = 'html'
export const HTML_WHERE = 'view'

const isNonEmptyString = value => typeof value === 'string' && value.trim() !== ''

/**
 * 按定位取出卡片里的数据源或动作。定位的写法：
 * `sources.<数据源 id>`、`onClick`、`rules.<规则 id>.actions.<序号>`、`view.children.<序号>.action`（按钮组件上的动作）
 * @param {unknown} card
 * @param {unknown} where
 * @returns {{ scope: 'source', source: any } | { scope: 'action', action: any, ruleId?: string } | null}
 */
export function locate (card, where) {
  if (!isPlainObject(card) || typeof where !== 'string') return null
  const parts = where.split('.')
  if (where === 'onClick') return isPlainObject(card.onClick) ? { scope: 'action', action: card.onClick } : null
  if (parts[0] === 'sources' && parts.length === 2) {
    const sources = Array.isArray(card.sources) ? card.sources : []
    const source = sources.find(item => isPlainObject(item) && item.id === parts[1]) ?? (/^\d+$/.test(parts[1]) ? sources[Number(parts[1])] : undefined)
    return isPlainObject(source) ? { scope: 'source', source } : null
  }
  if (parts[0] === 'rules' && parts.length === 4 && parts[2] === 'actions' && /^\d+$/.test(parts[3])) {
    const rules = Array.isArray(card.rules) ? card.rules : []
    const rule = rules.find(item => isPlainObject(item) && item.id === parts[1]) ?? (/^\d+$/.test(parts[1]) ? rules[Number(parts[1])] : undefined)
    const action = isPlainObject(rule) && Array.isArray(rule.actions) ? rule.actions[Number(parts[3])] : undefined
    return isPlainObject(action) ? { scope: 'action', action, ruleId: typeof rule.id === 'string' ? rule.id : undefined } : null
  }
  if (parts[0] === 'view' && parts[1] === 'children' && parts.length === 4 && parts[3] === 'action' && /^\d+$/.test(parts[2])) {
    const child = Array.isArray(card.view?.children) ? card.view.children[Number(parts[2])] : undefined
    return isPlainObject(child) && isPlainObject(child.action) ? { scope: 'action', action: child.action } : null
  }
  return null
}

/** 把值转成授权用的文本：字符串取原文，其余类型用 JSON 表示（防止用数组等形态绕开授权） */
function rawText (value) {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try { return JSON.stringify(value) ?? '' } catch { return String(value) }
}

/** 去掉值为空的顶层键：cwd 写成空串与不写是一回事，不该因此重新授权 */
function compact (object) {
  const out = {}
  for (const key of Object.keys(object)) {
    const value = object[key]
    if (value === undefined || value === null || value === '') continue
    out[key] = value
  }
  return out
}

/** 收件人列表：排序后比较，调整顺序不算内容变化 */
const recipients = to => (Array.isArray(to) ? to : [to]).map(item => rawText(item).trim()).filter(Boolean).sort()

/**
 * 指纹：种类 + 实际内容的稳定序列化，取 SHA-256 的前 32 个十六进制字符
 * @param {string} kind
 * @param {unknown} content
 * @returns {string}
 */
export function fingerprintOf (kind, content) {
  return createHash('sha256').update(`${kind}\n${stableStringify(content)}`).digest('hex').slice(0, 32)
}

/**
 * 一处敏感内容里「进指纹的那部分」。
 * 命令：整个配置（命令、工作目录、超时等一切字段）都进指纹；文件只认路径；Webhook 只认地址；邮件只认收件人；自定义页面认全文。
 * 单独导出是为了让测试能直接拿它和执行时的内容逐字节比对。
 * @param {'command' | 'file' | 'webhook' | 'email' | 'html'} kind
 * @param {any} expanded 已展开参数（expandParams）的数据源配置或动作
 * @returns {object}
 */
export function fingerprintContent (kind, expanded) {
  if (kind === HTML_KIND) return { html: rawText(expanded.html) }
  if (kind === 'command') {
    const { type, ...rest } = expanded
    return compact(rest)
  }
  if (kind === 'file') return { path: rawText(expanded.path).trim() }
  if (kind === 'webhook') return { url: rawText(expanded.url).trim() }
  return { to: recipients(expanded.to) }
}

/**
 * 一处敏感内容的展示文本与指纹
 * @param {'command' | 'file' | 'webhook' | 'email' | 'html'} kind
 * @param {any} expanded 已展开参数的数据源配置或动作
 * @returns {{ value: string, fingerprint: string }}
 */
function describe (kind, expanded) {
  const content = fingerprintContent(kind, expanded)
  const fingerprint = fingerprintOf(kind, content)
  if (kind === 'command') {
    const command = rawText(content.command)
    const cwd = rawText(content.cwd)
    return { value: cwd.trim() === '' ? command : `${command}\n${cwd}`, fingerprint }
  }
  if (kind === 'email') return { value: content.to.join(','), fingerprint }
  return { value: content.html ?? content.path ?? content.url, fingerprint }
}

/**
 * 列出一张卡片里需要人工授权的内容。value 是展开参数后的实际内容（密钥引用与数据引用保持字面）。
 * 定位与顺序和 shared/spec.js 的 sensitiveItems 一致：数据源、点击事件、规则动作、按钮动作、密钥的使用位置、自定义页面。
 * 密钥项按使用位置逐条列出：发请求的位置对「键 + 这次请求在只展开参数之后的完整形态」（类型、方法、地址、请求头、请求体）算指纹，
 * 带密钥的请求内容一变就要重新确认；用在本机命令里的仍按「键 + 目标」算，合并成一项（命令内容由 command 类授权覆盖）。
 * @param {unknown} card
 * @returns {Array<{ kind: 'command' | 'file' | 'webhook' | 'email' | 'secret' | 'html', where: string, value: string, fingerprint: string, key?: string, target?: string }>}
 */
export function describeItems (card) {
  const out = []
  if (!isPlainObject(card)) return out
  const params = isPlainObject(card.params?.values) ? card.params.values : {}
  const add = (kind, where, target, required) => {
    // 规格里这一项本身就是空的（校验会拦住），没有可授权的内容
    if (rawText(target[required]).trim() === '') return
    out.push({ kind, where, ...describe(kind, expandParams(target, params)) })
  }
  const addAction = (action, where) => {
    if (!isPlainObject(action) || !GATED_ACTION_TYPES.includes(action.type)) return
    add(action.type, where, action, action.type === 'command' ? 'command' : (action.type === 'webhook' ? 'url' : 'to'))
  }
  const sources = Array.isArray(card.sources) ? card.sources : []
  sources.forEach((source, index) => {
    if (!isPlainObject(source) || !isPlainObject(source.config) || !GATED_SOURCE_TYPES.includes(source.type)) return
    add(source.type, `sources.${isNonEmptyString(source.id) ? source.id : index}`, source.config, source.type === 'command' ? 'command' : 'path')
  })
  addAction(card.onClick, 'onClick')
  const rules = Array.isArray(card.rules) ? card.rules : []
  rules.forEach((rule, index) => {
    if (!isPlainObject(rule) || !Array.isArray(rule.actions)) return
    const base = `rules.${isNonEmptyString(rule.id) ? rule.id : index}`
    rule.actions.forEach((action, i) => addAction(action, `${base}.actions.${i}`))
  })
  const children = Array.isArray(card.view?.children) ? card.view.children : []
  children.forEach((child, index) => {
    if (isPlainObject(child) && child.type === 'button') addAction(child.action, `view.children.${index}.action`)
  })
  for (const use of secretUses(card)) {
    const content = use.request === null ? { key: use.key, target: use.target } : { key: use.key, ...use.request }
    out.push({ kind: SECRET_KIND, where: use.where, key: use.key, target: use.target, value: secretUseText(use.label, use.target, use.request), fingerprint: fingerprintOf(SECRET_KIND, content) })
  }
  // 自定义页面不做模板展开：页面里的 {{…}} 由页面端在渲染时处理，授权的对象就是规格里的原文
  if (isPlainObject(card.view) && card.view.type === 'html' && typeof card.view.html === 'string' && card.view.html.trim() !== '') {
    out.push({ kind: HTML_KIND, where: HTML_WHERE, ...describe(HTML_KIND, { html: card.view.html }) })
  }
  return out
}

/**
 * 创建授权模块
 * @param {{ file?: string, devlog?: { write: Function }, now?: () => number }} [options]
 *   file 为 authz.json 的绝对路径；不给时只在内存里记（单元测试用），此时没有任何授权记录，敏感能力一律待授权
 */
export function createAuthz ({ file, devlog, now = Date.now } = {}) {
  /** @type {Map<string, { grants: Map<string, { fingerprint: string, kind: string, where: string, value: string, grantedAt: string }>, noticed: Set<string> }>} */
  const cards = new Map()
  const store = file
    ? createJsonFile({
      file,
      devlog,
      label: 'authz',
      snapshot: () => {
        const out = {}
        for (const [cardId, entry] of cards) {
          if (entry.grants.size === 0 && entry.noticed.size === 0) continue
          out[cardId] = { grants: [...entry.grants.values()], noticed: [...entry.noticed] }
        }
        return { version: AUTHZ_VERSION, cards: out }
      }
    })
    : null
  // 授权是安全相关的状态，每次改动立即落盘，不做节流
  const save = () => { store?.touch() }

  const entryOf = cardId => {
    let entry = cards.get(cardId)
    if (!entry) cards.set(cardId, entry = { grants: new Map(), noticed: new Set() })
    return entry
  }

  /**
   * 从磁盘读入（同步，只在启动时调用）。文件损坏时从空开始：结果是全部回到待授权，偏安全的一侧
   * @returns {{ cards: number, grants: number }}
   */
  function load () {
    cards.clear()
    const json = store?.read()
    let grants = 0
    if (isPlainObject(json) && json.version === AUTHZ_VERSION && isPlainObject(json.cards)) {
      for (const cardId of Object.keys(json.cards)) {
        const raw = json.cards[cardId]
        if (!isPlainObject(raw)) continue
        const entry = entryOf(cardId)
        for (const grant of Array.isArray(raw.grants) ? raw.grants : []) {
          if (!isPlainObject(grant) || !isNonEmptyString(grant.fingerprint)) continue
          entry.grants.set(grant.fingerprint, {
            fingerprint: grant.fingerprint,
            kind: String(grant.kind ?? ''),
            where: String(grant.where ?? ''),
            value: String(grant.value ?? ''),
            grantedAt: String(grant.grantedAt ?? '')
          })
          grants++
        }
        for (const fingerprint of Array.isArray(raw.noticed) ? raw.noticed : []) {
          if (isNonEmptyString(fingerprint)) entry.noticed.add(fingerprint)
        }
      }
    }
    return { cards: cards.size, grants }
  }

  const granted = (cardId, fingerprint) => cards.get(cardId)?.grants.has(fingerprint) === true

  /**
   * 某项敏感内容是否已获用户授权。
   * 只用 item 的种类与定位：指纹当场按卡片的当前内容重算，调用方传进来的 value / fingerprint 不作数。
   * 密钥项：发请求的位置按「键 + 定位 + 目标」找（同一个源上的另一个位置不算）；用在本机命令里的按「键 + 目标」找
   * （那一项是合并的，定位只是「第一个用到它的地方」）。
   * @param {unknown} card 所属卡片
   * @param {{ kind: string, where?: string, key?: string, target?: string } | null} item
   * @returns {boolean}
   */
  function isAllowed (card, item) {
    if (!isPlainObject(card) || typeof card.id !== 'string' || !isPlainObject(item)) return false
    const current = describeItems(card).find(entry => {
      if (entry.kind !== item.kind) return false
      if (item.kind !== SECRET_KIND) return entry.where === item.where
      if (entry.key !== item.key || entry.target !== item.target) return false
      return item.target === SECRET_LOCAL_TARGET || entry.where === item.where
    })
    return Boolean(current) && granted(card.id, current.fingerprint)
  }

  /**
   * 仍待授权的内容（给 runtime.pendingAuth）
   * @param {unknown} card
   * @returns {Array<{ kind: string, where: string, value: string, fingerprint: string }>}
   */
  function pending (card) {
    const cardId = isPlainObject(card) ? card.id : undefined
    return describeItems(card).filter(item => !granted(cardId, item.fingerprint))
  }

  /**
   * 当前规格里已获授权的内容（给 runtime.authorized）
   * @param {unknown} card
   * @returns {Array<{ kind: string, where: string, value: string, fingerprint: string, grantedAt: string }>}
   */
  function authorized (card) {
    const cardId = isPlainObject(card) ? card.id : undefined
    const grants = cards.get(cardId)?.grants
    if (!grants) return []
    return describeItems(card).filter(item => grants.has(item.fingerprint)).map(item => ({ ...item, grantedAt: grants.get(item.fingerprint).grantedAt }))
  }

  /**
   * 授权。只接受这张卡片当前确实待授权的指纹：授权的对象是用户此刻在界面上看到的内容，对不上的一律忽略
   * @param {any} card 卡片（不是 id：要按它的当前内容核对指纹并留下原文快照）
   * @param {string[] | 'all'} fingerprints
   * @returns {{ granted: number }}
   */
  function grant (card, fingerprints) {
    if (!isPlainObject(card) || typeof card.id !== 'string') return { granted: 0 }
    const wanted = fingerprints === 'all' ? null : new Set(Array.isArray(fingerprints) ? fingerprints.filter(isNonEmptyString) : [])
    const at = new Date(now()).toISOString()
    let count = 0
    for (const item of pending(card)) {
      if (wanted && !wanted.has(item.fingerprint)) continue
      entryOf(card.id).grants.set(item.fingerprint, { fingerprint: item.fingerprint, kind: item.kind, where: item.where, value: item.value, grantedAt: at })
      count++
    }
    if (count > 0) save()
    return { granted: count }
  }

  /**
   * 撤销授权
   * @param {string} cardId
   * @param {string} [fingerprint] 不给则撤销这张卡片的全部授权
   * @returns {{ revoked: number }}
   */
  function revoke (cardId, fingerprint) {
    const entry = cards.get(cardId)
    if (!entry) return { revoked: 0 }
    let count = 0
    if (fingerprint === undefined || fingerprint === null) {
      count = entry.grants.size
      entry.grants.clear()
    } else if (entry.grants.delete(fingerprint)) {
      count = 1
    }
    if (count > 0) save()
    return { revoked: count }
  }

  /**
   * 丢掉与卡片当前内容对不上的授权记录（卡片被修改后调用）。
   * 这样「改掉再改回来」也要重新授权，授权记录里也不会留着已经不存在的内容。
   * @param {any} card
   * @returns {number} 清掉的条数
   */
  function prune (card) {
    const entry = isPlainObject(card) ? cards.get(card.id) : undefined
    if (!entry) return 0
    const live = new Set(describeItems(card).map(item => item.fingerprint))
    let count = 0
    for (const fingerprint of [...entry.grants.keys()]) {
      if (!live.has(fingerprint)) { entry.grants.delete(fingerprint); count++ }
    }
    for (const fingerprint of [...entry.noticed]) {
      if (!live.has(fingerprint)) { entry.noticed.delete(fingerprint); count++ }
    }
    if (count > 0) save()
    return count
  }

  /**
   * 全部授权记录（给插件设置页的「已授权的能力」）
   * @returns {Array<{ cardId: string, kind: string, where: string, value: string, grantedAt: string, fingerprint: string }>}
   */
  function listGrants () {
    const out = []
    for (const [cardId, entry] of cards) {
      for (const grant of entry.grants.values()) out.push({ cardId, ...grant })
    }
    return out
  }

  /**
   * 清掉一张卡片的授权记录（卡片被删除后调用）
   * @param {string} cardId
   * @returns {boolean}
   */
  function removeCard (cardId) {
    const had = cards.delete(cardId)
    if (had) save()
    return had
  }

  /**
   * 这张卡片上有没有「还没提醒过用户」的待授权项。有则记下并返回当前待授权的条数，没有返回 0。
   * 同一批指纹只提醒一次：AI 反复修改与授权无关的字段时不会重复打扰。
   * @param {any} card
   * @param {(item: { kind: string, key?: string }) => boolean} [relevant] 只统计它返回 true 的项（缺省全部）
   * @returns {number}
   */
  function takeNotice (card, relevant) {
    if (!isPlainObject(card) || typeof card.id !== 'string') return 0
    const items = typeof relevant === 'function' ? pending(card).filter(item => relevant(item)) : pending(card)
    if (items.length === 0) return 0
    const entry = entryOf(card.id)
    const fresh = items.filter(item => !entry.noticed.has(item.fingerprint))
    if (fresh.length === 0) return 0
    for (const item of fresh) entry.noticed.add(item.fingerprint)
    save()
    return items.length
  }

  return {
    load,
    isAllowed,
    pending,
    authorized,
    grant,
    revoke,
    prune,
    listGrants,
    removeCard,
    takeNotice,
    cardIds: () => [...cards.keys()],
    flushSync: () => store?.flushSync() ?? true,
    /** 最后一次落盘并关闭：之后的改动不再写文件（卸载时调用，见 jsonfile.js） */
    close: () => store?.close() ?? true
  }
}
