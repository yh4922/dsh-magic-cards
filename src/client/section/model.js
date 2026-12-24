/*
 * @Description: 插件设置分区的数据模型（纯函数）：设置的整理、各输入项的校验与提交体、浏览器抓取的状态说明、发信密码与测试收件人的检查、已授权能力按卡片分组
 * @Author: Yohann
 * @Date: 2026-12-24 21:10:00
 * @FilePath: /src/client/section/model.js
 */
import { AI_DAILY_DEFAULT } from '../../shared/limits.js'
import { AUTH_KINDS, describeWhere } from '../overlays/authModel.js'
import { toText, toTime } from '../widgets/calc.js'

/** AI 每日次数上限可设置的最大值，与宿主 settings.js 的 AI_DAILY_MAX 一致（宿主还会再校验一遍） */
export const AI_DAILY_MAX = 1000

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' ? value : '')
const flag = (value, fallback) => (typeof value === 'boolean' ? value : fallback)
const int = (value, fallback) => (Number.isInteger(value) && value >= 0 ? value : fallback)

/**
 * 把 GET / PUT /settings 的结果整理成固定形状，界面就不用到处判空。
 * 这里面没有任何密钥：发信密码只有「是否已设置」
 * @param {unknown} data
 * @returns {{ notify: { desktop: boolean, toast: boolean }, ai: { dailyLimit: number, usedToday: number }, smtp: { host: string, port: number, secure: boolean, user: string, from: string }, smtpPasswordSet: boolean, browser: { egoPath: string, path: string, found: boolean, running: boolean | null, version: string }, dev: { diagnostics: boolean, forced: boolean }, platform: string }}
 */
export function normalizeSettings (data) {
  const source = isObject(data) ? data : {}
  const notify = isObject(source.notify) ? source.notify : {}
  const ai = isObject(source.ai) ? source.ai : {}
  const smtp = isObject(source.smtp) ? source.smtp : {}
  const browser = isObject(source.browser) ? source.browser : {}
  const dev = isObject(source.dev) ? source.dev : {}
  return {
    // 两个通知开关缺省都是开：读不到设置时不该让通知悄悄消失
    notify: { desktop: flag(notify.desktop, true), toast: flag(notify.toast, true) },
    ai: { dailyLimit: int(ai.dailyLimit, AI_DAILY_DEFAULT), usedToday: int(ai.usedToday, 0) },
    smtp: {
      host: text(smtp.host),
      port: Number.isInteger(smtp.port) && smtp.port >= 1 && smtp.port <= 65535 ? smtp.port : 465,
      secure: flag(smtp.secure, true),
      user: text(smtp.user),
      from: text(smtp.from)
    },
    smtpPasswordSet: source.smtpPasswordSet === true,
    browser: {
      egoPath: text(browser.egoPath),
      path: text(browser.path),
      found: browser.found === true,
      // null 表示宿主也不知道它在不在运行（没装配抓取后端、查询失败）
      running: typeof browser.running === 'boolean' ? browser.running : null,
      version: text(browser.version)
    },
    dev: { diagnostics: dev.diagnostics === true, forced: dev.forced === true },
    platform: text(source.platform)
  }
}

/**
 * 文本类设置项：在设置里的位置、类型与范围。校验规则与宿主 mergeSettings 一致，
 * 页面先挡一遍是为了就地给出提示；真正算数的仍是宿主那一遍
 */
export const FIELDS = Object.freeze({
  'ai.dailyLimit': { section: 'ai', key: 'dailyLimit', type: 'int', min: 0, max: AI_DAILY_MAX },
  'smtp.host': { section: 'smtp', key: 'host', type: 'text', max: 255 },
  'smtp.port': { section: 'smtp', key: 'port', type: 'int', min: 1, max: 65535 },
  'smtp.user': { section: 'smtp', key: 'user', type: 'text', max: 255 },
  'smtp.from': { section: 'smtp', key: 'from', type: 'text', max: 255 },
  'browser.egoPath': { section: 'browser', key: 'egoPath', type: 'path', max: 1024 }
})

/** 开关类设置项在设置里的位置 */
export const TOGGLES = Object.freeze({
  'notify.desktop': { section: 'notify', key: 'desktop' },
  'notify.toast': { section: 'notify', key: 'toast' },
  'smtp.secure': { section: 'smtp', key: 'secure' },
  'dev.diagnostics': { section: 'dev', key: 'diagnostics' }
})

/**
 * 一个文本类设置项当前保存的值（显示在输入框里的样子）
 * @param {string} name FIELDS 里的名字
 * @param {ReturnType<typeof normalizeSettings>} settings
 * @returns {string}
 */
export function fieldValue (name, settings) {
  const field = FIELDS[name]
  if (!field) return ''
  const value = settings?.[field.section]?.[field.key]
  return typeof value === 'number' ? String(value) : text(value)
}

/**
 * 输入框失焦（或按回车）时该怎么办：没改就什么都不做，不合法就提示，合法就给出提交体
 * @param {string} name FIELDS 里的名字
 * @param {unknown} raw 输入框里的内容
 * @param {ReturnType<typeof normalizeSettings>} settings 当前保存的设置
 * @returns {{ action: 'none' } | { action: 'invalid', error: string, params?: object } | { action: 'save', patch: object, value: string | number }}
 * error 是文案键，params 是文案里的占位值
 */
export function fieldSubmit (name, raw, settings) {
  const field = FIELDS[name]
  if (!field) return { action: 'none' }
  const input = text(raw).trim()
  let value
  if (field.type === 'int') {
    // 只收纯数字：'1e2'、'12.0'、'0x10' 这类 Number() 认但用户多半不是这个意思的写法一律不收
    if (!/^\d+$/.test(input)) return { action: 'invalid', error: 'setErrInt', params: { min: field.min, max: field.max } }
    value = Number(input)
    if (!Number.isSafeInteger(value) || value < field.min || value > field.max) return { action: 'invalid', error: 'setErrInt', params: { min: field.min, max: field.max } }
  } else {
    if (input.length > field.max) return { action: 'invalid', error: 'setErrLong', params: { max: field.max } }
    // 输入框本身打不出换行，粘贴进来的要挡住：换行会被当成邮件头或命令行的分隔
    if (/[\r\n]/.test(text(raw))) return { action: 'invalid', error: 'setErrNewline' }
    // 这个路径之后会被当作可执行文件运行：只收绝对路径，留空表示按默认位置找
    if (field.type === 'path' && input !== '' && !/^([a-zA-Z]:[\\/]|[\\/])/.test(input)) return { action: 'invalid', error: 'setErrPath' }
    value = input
  }
  if (settings?.[field.section]?.[field.key] === value) return { action: 'none' }
  return { action: 'save', patch: { [field.section]: { [field.key]: value } }, value }
}

/**
 * 开关拨动后的提交体
 * @param {string} name TOGGLES 里的名字
 * @param {boolean} checked
 * @returns {object | null} 不认识的名字返回 null
 */
export function togglePatch (name, checked) {
  const toggle = TOGGLES[name]
  return toggle ? { [toggle.section]: { [toggle.key]: checked === true } } : null
}

/**
 * 把一份提交体先在本地生效（乐观更新）。只合并认识的段，不改入参
 * @param {ReturnType<typeof normalizeSettings>} settings
 * @param {object} patch
 * @returns {ReturnType<typeof normalizeSettings>}
 */
export function applyPatch (settings, patch) {
  const next = { ...settings }
  for (const section of ['notify', 'ai', 'smtp', 'browser', 'dev']) {
    if (isObject(patch?.[section])) next[section] = { ...settings[section], ...patch[section] }
  }
  return next
}

/**
 * 浏览器抓取（EGO lite）现状的说明
 * @param {ReturnType<typeof normalizeSettings>['browser']} browser
 * @returns {{ tone: 'ok' | 'warn' | 'idle', tag: string, text: string, params: object }} tag / text 是文案键
 */
export function browserView (browser) {
  const version = text(browser?.version)
  const params = { version }
  if (browser?.found !== true) {
    // 用户自己填了路径却没找到，和默认位置没找到，该怎么办不一样
    return { tone: 'idle', tag: 'egoTagMissing', text: text(browser?.egoPath) ? 'egoMissingCustom' : 'egoMissing', params }
  }
  if (browser.running === true) return { tone: 'ok', tag: 'egoTagReady', text: version ? 'egoReadyV' : 'egoReady', params }
  if (browser.running === false) return { tone: 'warn', tag: 'egoTagStopped', text: version ? 'egoStoppedV' : 'egoStopped', params }
  return { tone: 'idle', tag: 'egoTagFound', text: version ? 'egoFoundV' : 'egoFound', params }
}

/**
 * 发信密码的提交体。密码原样提交（首尾空格也可能是密码的一部分），只挡住空的
 * @param {unknown} value
 * @returns {{ ok: true, body: { value: string } } | { ok: false, error: string }} error 是文案键
 */
export function passwordSubmit (value) {
  const raw = text(value)
  if (raw === '') return { ok: false, error: 'setErrPasswordEmpty' }
  return { ok: true, body: { value: raw } }
}

/**
 * 测试邮件的收件人：可以用逗号或分号写几个，逐个粗查形状（宿主还会细查）
 * @param {unknown} value
 * @returns {{ ok: true, to: string } | { ok: false, error: string }} error 是文案键
 */
export function recipientSubmit (value) {
  const list = text(value).split(/[,;]/).map(item => item.trim()).filter(Boolean)
  if (list.length === 0) return { ok: false, error: 'setErrRecipientEmpty' }
  if (list.some(item => !/^[^\s@]+@[^\s@]+$/.test(item))) return { ok: false, error: 'setErrRecipient' }
  return { ok: true, to: list.join(', ') }
}

/**
 * 已授权的能力按卡片分组（GET /authz 的结果）。组的顺序按卡片首次出现的先后，组内保持宿主给的顺序
 * @param {unknown} data
 * @param {(cardId: string) => any} [cardOf] 取卡片规格，用来把位置说得更具体（第几条规则、哪个按钮）；取不到就只按位置本身说明
 * @returns {Array<{ cardId: string, cardTitle: string, items: Array<{ key: string, kind: string, where: string, whereText: string, value: string, grantedAt: number | null, fingerprint: string }> }>}
 */
export function groupGrants (data, cardOf) {
  const groups = new Map()
  for (const raw of Array.isArray(data?.list) ? data.list : []) {
    if (!isObject(raw) || typeof raw.cardId !== 'string' || raw.cardId === '') continue
    const where = text(raw.where)
    const fingerprint = text(raw.fingerprint)
    // 没有位置也没有指纹的项撤销不了，列出来只会留一个点不动的按钮
    if (where === '' && fingerprint === '') continue
    let group = groups.get(raw.cardId)
    if (!group) {
      let card = null
      try { card = cardOf?.(raw.cardId) ?? null } catch {}
      group = { cardId: raw.cardId, cardTitle: toText(raw.cardTitle) || toText(card?.title), card, items: [] }
      groups.set(raw.cardId, group)
    }
    group.items.push({
      key: fingerprint || `${where}:${group.items.length}`,
      kind: AUTH_KINDS.includes(raw.kind) ? raw.kind : 'command',
      where,
      whereText: describeWhere(where, group.card),
      value: toText(raw.value),
      grantedAt: toTime(raw.grantedAt),
      fingerprint
    })
  }
  return [...groups.values()].map(({ cardId, cardTitle, items }) => ({ cardId, cardTitle, items }))
}

/**
 * 撤销一项授权的提交体：有指纹用指纹，没有就按位置
 * @param {{ where: string, fingerprint: string }} item
 * @returns {{ fingerprint: string } | { where: string }}
 */
export function revokeTarget (item) {
  return item.fingerprint ? { fingerprint: item.fingerprint } : { where: item.where }
}
