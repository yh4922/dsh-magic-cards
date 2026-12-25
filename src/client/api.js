/*
 * @Description: 客户端请求封装：访问宿主 /api/dsh-magic-cards 接口，解包统一响应并把各种失败归一成 ApiError
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/api.js
 */
export const API_BASE = '/api/dsh-magic-cards'

/** 卡片规格校验失败时宿主返回的业务码 */
export const CODE_INVALID_CARD = 1001
/** 布局提交后有卡片重叠时宿主返回的业务码 */
export const CODE_LAYOUT_CONFLICT = 1002

/**
 * 统一的接口错误。
 * kind 区分失败发生在哪一层，界面据此给出不同的提示：
 * - network：请求没发出去或连接中断
 * - http：拿到了响应但不是约定的 { code, msg, data }（典型是宿主接口尚未加载时的 404）
 * - api：宿主明确返回了非 0 的业务码
 * - aborted：调用方主动取消
 */
export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {{ kind: 'network' | 'http' | 'api' | 'aborted', status?: number, code?: number | null, errors?: Array<{ path: string, message: string }> }} detail
   */
  constructor (message, { kind, status = 0, code = null, errors = [] }) {
    super(message)
    this.name = 'ApiError'
    this.kind = kind
    this.status = status
    this.code = code
    this.errors = Array.isArray(errors) ? errors : []
  }
}

/**
 * 调用宿主接口。传 body 时默认 POST(JSON)，否则 GET；任何失败都抛 ApiError
 * @param {string} pathname 以 / 开头的接口路径
 * @param {{ body?: unknown, method?: string, signal?: AbortSignal }} [options]
 * @returns {Promise<any>} 响应中的 data
 */
export async function request (pathname, options = {}) {
  const { body, signal } = options
  const method = options.method ?? (body === undefined ? 'GET' : 'POST')
  const init = body === undefined
    ? { method, credentials: 'same-origin', signal }
    : { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }
  let res
  try {
    res = await fetch(API_BASE + pathname, init)
  } catch (err) {
    if (err?.name === 'AbortError') throw new ApiError('aborted', { kind: 'aborted' })
    throw new ApiError(err?.message || 'network error', { kind: 'network' })
  }
  const status = typeof res?.status === 'number' ? res.status : 0
  let json = null
  try { json = await res.json() } catch {}
  // 宿主接口还没加载时（插件未重载）走到的是别的处理器，返回的不是约定结构，按 HTTP 层失败处理
  if (json === null || typeof json !== 'object' || typeof json.code !== 'number') {
    throw new ApiError(`HTTP ${status}`, { kind: 'http', status })
  }
  if (json.code !== 0) {
    throw new ApiError(json.msg || `HTTP ${status}`, { kind: 'api', status, code: json.code, errors: json.data?.errors })
  }
  return json.data
}

/**
 * 读取全部卡片及其运行时数据
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ list: Array<{ card: any, runtime: any }>, softLimit?: number }>}
 */
export function listCards (options = {}) {
  return request('/cards', { signal: options.signal })
}

/**
 * 新建一张卡片。规格校验失败时抛出 code 为 1001 的 ApiError，errors 里是逐项原因
 * @param {object} spec 卡片规格
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ card: any, runtime: any }>}
 */
export function createCard (spec, options = {}) {
  return request('/cards', { body: spec, signal: options.signal })
}

/** 卡片 id 放进路径前转义：id 来自宿主，但这里不假设它一定不含特殊字符 */
const cardPath = (id, tail = '') => `/cards/${encodeURIComponent(id)}${tail}`

/**
 * 修改一张卡片的部分字段（layout 可以只给部分键）。校验失败抛 code 1001，位置冲突抛 code 1002
 * @param {string} id
 * @param {object} patch
 * @returns {Promise<{ card: any, runtime: any }>}
 */
export function updateCard (id, patch) {
  return request(cardPath(id), { method: 'PUT', body: patch })
}

/**
 * 删除一张卡片
 * @param {string} id
 * @returns {Promise<{ id: string }>}
 */
export function deleteCard (id) {
  return request(cardPath(id), { method: 'DELETE' })
}

/**
 * 复制一张卡片
 * @param {string} id
 * @returns {Promise<{ card: any, runtime: any }>}
 */
export function duplicateCard (id) {
  // 带一个空对象作请求体：宿主要求有请求体的接口必须声明 JSON，统一带上最省事
  return request(cardPath(id, '/duplicate'), { body: {} })
}

/**
 * 批量提交布局。结果有重叠时整体拒绝（409 / code 1002）
 * @param {Array<{ id: string, x?: number, y?: number, w?: number, h?: number }>} items
 * @returns {Promise<{ updated: number, ids: string[] }>}
 */
export function saveLayout (items) {
  return request('/cards/layout', { body: { items } })
}

/**
 * 立即刷新一张卡片
 * @param {string} id
 * @param {string} [sourceId] 只刷新某个数据源；不给则刷新全部
 * @returns {Promise<{ runtime: any }>}
 */
export function refreshCard (id, sourceId) {
  return request(cardPath(id, '/refresh'), { body: sourceId ? { sourceId } : {} })
}

/**
 * 导出卡片
 * @param {string[]} [ids] 不给则导出整个看板
 * @returns {Promise<{ version: number, exportedAt: string, cards: object[] }>}
 */
export function exportCards (ids) {
  const query = Array.isArray(ids) && ids.length > 0 ? `?ids=${ids.map(encodeURIComponent).join(',')}` : ''
  return request(`/export${query}`)
}

/**
 * 导入卡片
 * @param {object | object[]} payload 导出文件的内容，或直接给卡片数组
 * @returns {Promise<{ imported: number, cards: Array<{ card: any, runtime: any }>, skipped: Array<{ index: number, errors: any[] }> }>}
 */
export function importCards (payload) {
  return request('/import', { body: payload })
}

/**
 * 读取「新建卡片」里的模板
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ list: Array<{ id: string, label: string, icon: string, hint: string }> }>}
 */
export function listTemplates (options = {}) {
  return request('/templates', { signal: options.signal })
}

/**
 * 让宿主为建卡 / 改卡开一个会话并发出首条消息。
 * sent 为真表示首条消息已发出，页面只需跳到 sessionId；为假时 draft 是没发出去的那条消息，由页面想办法交到用户手里
 * @param {{ kind: 'create' | 'modify', prompt?: string, template?: string, cardId?: string, projectId?: string | null, model?: { provider: string, id: string, effort?: string } }} body
 *   model 是这个会话要用的模型，不带就用 DSH 的默认模型
 * @returns {Promise<{ sessionId: string | null, sent: boolean, draft: string, cwd: string, reason?: string, workspaceId?: string, agentPreset?: string, modelApplied?: boolean, modelNote?: string }>}
 *   modelApplied 只在带了 model 时出现：为假表示会话照常发起了，但用的是默认模型，modelNote 是原因
 */
export function createSession (body) {
  return request('/sessions', { body })
}

/**
 * 读取可以给建卡 / 改卡会话指定的模型。available 为假表示宿主读不到模型列表，界面不显示模型选择
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ available: boolean, reason?: string, current: { provider: string, model: string, effort: string | null } | null, list: Array<{ provider: string, providerLabel: string, id: string, label: string, efforts: Array<{ id: string, label: string }>, defaultEffort: string | null }> }>}
 */
export function listModels (options = {}) {
  return request('/models', { signal: options.signal })
}

/**
 * 读取通知列表（新的在前）与未读数
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ list: Array<{ id: string, at: number, cardId?: string, cardTitle?: string, title: string, body?: string, level: string, read: boolean }>, unread: number }>}
 */
export function listNotifications (options = {}) {
  return request('/notifications', { signal: options.signal })
}

/**
 * 把通知标为已读
 * @param {{ ids?: string[], all?: boolean }} body 给 ids 标其中几条，all 为真标全部
 * @returns {Promise<{ unread: number }>}
 */
export function markNotificationsRead (body) {
  return request('/notifications/read', { body })
}

/**
 * 点击卡片：由宿主决定做什么。返回 client 时由页面执行（打开详情 / 链接），否则是宿主已执行的结果，或待授权
 * @param {string} id
 * @returns {Promise<{ client?: { type: string, url?: string, target?: string }, ok?: boolean, pending?: boolean, message?: string }>}
 */
export function clickCard (id) {
  return request(cardPath(id, '/click'), { body: {} })
}

/**
 * 执行（试跑）规格里某个位置上的动作
 * @param {string} id
 * @param {string} where 动作的位置，如 onClick、rules.r1.actions.0、view.children.2.action、view.children.2.rowAction
 * @param {string} [row] 行级动作（rowAction）被点的那一行的 id。只传 id 不传序号：列表随时会重新排序，按序号找会点到别的行
 * @returns {Promise<{ client?: object, ok?: boolean, pending?: boolean, message?: string }>}
 */
export function runAction (id, where, row) {
  return request(cardPath(id, '/actions/run'), { body: row === undefined ? { where } : { where, row } })
}

/**
 * 授权卡片里需要人工确认的内容
 * @param {string} id
 * @param {string[]} fingerprints 逐项的内容指纹：页面只提交用户看到并选中的那几项
 * @returns {Promise<{ runtime: any }>}
 */
export function authorizeCard (id, fingerprints) {
  return request(cardPath(id, '/authorize'), { body: { fingerprints } })
}

/**
 * 撤销授权
 * @param {string} id
 * @param {{ fingerprint?: string, where?: string }} [target] 不给则撤销这张卡片的全部授权
 * @returns {Promise<{ runtime: any }>}
 */
export function revokeCard (id, target = {}) {
  return request(cardPath(id, '/revoke'), { body: target })
}

/** 密钥参数的路径 */
const secretPath = (id, key) => cardPath(id, `/secrets/${encodeURIComponent(key)}`)

/**
 * 设置或更换一个密钥参数。值只放在这一次请求体里。
 * confirm 是页面展示给用户的那些待确认的密钥使用项的指纹：宿主只为它们授权，不带则只保存密钥
 * @param {string} id
 * @param {string} key 参数键
 * @param {string} value
 * @param {string[]} [confirm]
 * @returns {Promise<{ runtime?: any }>}
 */
export function setSecret (id, key, value, confirm = []) {
  return request(secretPath(id, key), { method: 'PUT', body: { value, confirm } })
}

/**
 * 清除一个密钥参数
 * @param {string} id
 * @param {string} key
 * @returns {Promise<{ runtime?: any }>}
 */
export function clearSecret (id, key) {
  return request(secretPath(id, key), { method: 'DELETE' })
}

/**
 * 读取一张卡片最近的运行记录（数据源执行与动作执行，新的在前）
 * @param {string} id
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ list: Array<{ at: number, kind: 'source' | 'action', sourceId?: string, action?: string, trigger?: string, ok: boolean, ms?: number, message?: string }> }>}
 */
export function listRuns (id, options = {}) {
  return request(cardPath(id, '/runs'), { signal: options.signal })
}

/**
 * 读取可以关联的项目（DSH 的工作区，不含插件自己的那个）
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ list: Array<{ id: string, title: string, path: string }> }>}
 */
export function listProjects (options = {}) {
  return request('/projects', { signal: options.signal })
}

/**
 * 查一个会话属于哪个项目（右侧栏面板用）
 * @param {string} sessionId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ projectId: string | null }>} 不属于任何项目、或属于插件自己的工作区时为 null
 */
export function resolveProject (sessionId, options = {}) {
  return request(`/projects/resolve?sessionId=${encodeURIComponent(sessionId)}`, { signal: options.signal })
}

/**
 * 读取插件设置
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ notify: { desktop: boolean, toast: boolean, desktopAppId: string | null }, ai: { dailyLimit: number, usedToday: number }, smtp: { host: string, port: number, secure: boolean, user: string, from: string }, smtpPasswordSet: boolean, browser: { egoPath: string, path?: string, found: boolean, running: boolean | null, version?: string }, dev: { diagnostics: boolean, forced: boolean }, platform: string }>}
 */
export function getSettings (options = {}) {
  return request('/settings', { signal: options.signal })
}

/**
 * 部分更新插件设置。任何一项不合法时宿主整体拒绝（400），一项都不改
 * @param {object} patch 只带要改的段与字段，如 { notify: { toast: false } }
 * @returns {Promise<object>} 更新后的完整设置，结构同 getSettings
 */
export function updateSettings (patch) {
  return request('/settings', { method: 'PUT', body: patch })
}

/**
 * 设置、更换或清除发信密码。值只放在这一次请求体里
 * @param {string} value 空串表示清除
 * @returns {Promise<{ smtpPasswordSet: boolean }>}
 */
export function setSmtpPassword (value) {
  return request('/settings/smtp-password', { method: 'PUT', body: { value } })
}

/**
 * 发一封测试邮件。发不出去是正常结果（ok 为 false，message 是原因）
 * @param {string} to 收件人
 * @returns {Promise<{ ok: boolean, message: string }>}
 */
export function testSmtp (to) {
  return request('/settings/smtp-test', { body: { to } })
}

/**
 * 发一条测试通知（写进通知中心，并按设置发系统通知）
 * @returns {Promise<{ ok: boolean, message: string, desktop?: { ok: boolean, skipped?: string, error?: string } }>}
 */
export function testNotify () {
  return request('/settings/notify-test', { body: {} })
}

/**
 * 读取全部已授权的能力（各张卡片的合在一起）
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ list: Array<{ cardId: string, cardTitle: string, kind: string, where: string, value: string, grantedAt: number | string, fingerprint: string }> }>}
 */
export function listGrants (options = {}) {
  return request('/authz', { signal: options.signal })
}

/**
 * 宿主的健康检查。diagnostics 为真才允许页面做开发期的探测与上报
 * @returns {Promise<{ diagnostics?: boolean }>}
 */
export function getHealth () {
  return request('/health')
}
