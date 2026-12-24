/*
 * @Description: 客户端请求封装：访问宿主 /api/dsh-magic-cards 接口并解包统一响应
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/api.js
 */
export const API_BASE = '/api/dsh-magic-cards'

/**
 * 调用宿主接口。传 body 时为 POST(JSON)，否则为 GET；code 非 0 时抛出带 msg 的错误
 * @param {string} pathname 以 / 开头的接口路径
 * @param {{ body?: unknown, signal?: AbortSignal }} [options]
 * @returns {Promise<any>} 响应中的 data
 */
export async function request (pathname, options = {}) {
  const { body, signal } = options
  const init = body === undefined
    ? { method: 'GET', credentials: 'same-origin', signal }
    : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }
  const res = await fetch(API_BASE + pathname, init)
  let json
  try { json = await res.json() } catch { throw new Error(`HTTP ${res.status}`) }
  if (!json || json.code !== 0) throw new Error(json?.msg || `HTTP ${res.status}`)
  return json.data
}
