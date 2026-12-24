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
 * @param {{ kind: 'create' | 'modify', prompt?: string, template?: string, cardId?: string, projectId?: string | null }} body
 * @returns {Promise<{ sessionId: string | null, sent: boolean, draft: string, cwd: string, reason?: string, workspaceId?: string, agentPreset?: string }>}
 */
export function createSession (body) {
  return request('/sessions', { body })
}
