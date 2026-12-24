/*
 * @Description: 抓取类数据源共用的 HTTP 请求：只放行 http / https、超时、响应体上限、按声明的字符集解码
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/fetching.js
 */
import { isPlainObject } from '../shared/util.js'

export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
export const DEFAULT_TIMEOUT_MS = 15000
export const MAX_TIMEOUT_MS = 30000

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
// 不少站点会拒绝没有浏览器特征的请求，给一个通用的默认值，卡片里可以覆盖
const DEFAULT_HEADERS = {
  'user-agent': 'Mozilla/5.0 (compatible; DSH-Magic-Cards/1.0)',
  accept: '*/*'
}

/**
 * 把配置里的数字钳到范围内，不是有限数字时用缺省值
 * @param {unknown} value
 * @param {{ min: number, max: number, fallback: number }} range
 * @returns {number}
 */
export function clampInt (value, { min, max, fallback }) {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof num !== 'number' || !Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.round(num)))
}

/**
 * 校验并解析地址，只允许 http / https
 * @param {unknown} raw
 * @returns {URL}
 */
export function checkUrl (raw) {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error('缺少 url')
  let url
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error(`url 不合法：${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('只支持 http / https 地址')
  return url
}

/**
 * 整理请求头：键转小写，值转字符串，丢弃空值与带换行的值（防止头注入）
 * @param {unknown} headers
 * @returns {Record<string, string>}
 */
export function cleanHeaders (headers) {
  const out = { ...DEFAULT_HEADERS }
  if (!isPlainObject(headers)) return out
  for (const key of Object.keys(headers)) {
    const value = headers[key]
    if (value === undefined || value === null || typeof value === 'object') continue
    const text = String(value)
    if (/[\r\n]/.test(text) || !/^[\w!#$%&'*+.^`|~-]+$/.test(key)) continue
    out[key.toLowerCase()] = text
  }
  return out
}

/**
 * 从 content-type 或 HTML 的 meta 里找字符集；国内不少老站点仍是 GBK，按 UTF-8 解会整页乱码
 * @param {string} contentType
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function detectCharset (contentType, bytes) {
  const fromHeader = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)
  if (fromHeader) return fromHeader[1]
  const head = Buffer.from(bytes.subarray(0, 2048)).toString('latin1')
  const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head) || /<\?xml[^>]+encoding\s*=\s*["']([\w-]+)/i.exec(head)
  return fromMeta ? fromMeta[1] : 'utf-8'
}

/**
 * 按字符集解码，字符集名不认识时退回 UTF-8
 * @param {Uint8Array} bytes
 * @param {string} charset
 * @returns {string}
 */
function decodeBody (bytes, charset) {
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

/**
 * 发起请求并把响应体读成文本。超时、取消、超限都抛带中文原因的 Error。
 * @param {{ url: unknown, method?: unknown, headers?: unknown, body?: unknown, timeoutMs?: unknown, signal?: AbortSignal, maxBytes?: number }} options
 * @returns {Promise<{ status: number, headers: Record<string, string>, contentType: string, text: string, url: string }>}
 */
export async function fetchText ({ url, method, headers, body, timeoutMs, signal, maxBytes = MAX_RESPONSE_BYTES }) {
  const target = checkUrl(url)
  const verb = typeof method === 'string' && method.trim() !== '' ? method.trim().toUpperCase() : 'GET'
  if (!METHODS.includes(verb)) throw new Error(`不支持的请求方法：${verb}`)
  const limit = clampInt(timeoutMs, { min: 100, max: MAX_TIMEOUT_MS, fallback: DEFAULT_TIMEOUT_MS })
  const requestHeaders = cleanHeaders(headers)

  let payload
  if (verb !== 'GET' && verb !== 'HEAD' && body !== undefined && body !== null) {
    if (typeof body === 'string') {
      payload = body
    } else {
      payload = JSON.stringify(body)
      if (!requestHeaders['content-type']) requestHeaders['content-type'] = 'application/json'
    }
  }

  const guard = new AbortController()
  let reason = ''
  const abortWith = why => { reason = reason || why; guard.abort() }
  const timer = setTimeout(() => abortWith(`请求超时（${limit} 毫秒）`), limit)
  timer.unref?.()
  const onAbort = () => abortWith('请求已取消')
  if (signal?.aborted) onAbort()
  else signal?.addEventListener('abort', onAbort, { once: true })

  try {
    const res = await fetch(target, { method: verb, headers: requestHeaders, body: payload, signal: guard.signal, redirect: 'follow' })
    if (Number(res.headers.get('content-length')) > maxBytes) abortWith(`响应体超过 ${Math.round(maxBytes / 1024)}KB 上限`)
    const chunks = []
    let total = 0
    if (res.body && !guard.signal.aborted) {
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
          abortWith(`响应体超过 ${Math.round(maxBytes / 1024)}KB 上限`)
          break
        }
        chunks.push(value)
      }
    }
    if (reason) throw new Error(reason)
    const bytes = Buffer.concat(chunks)
    const contentType = res.headers.get('content-type') || ''
    const outHeaders = {}
    res.headers.forEach((value, key) => { outHeaders[key] = value })
    return { status: res.status, headers: outHeaders, contentType, text: decodeBody(bytes, detectCharset(contentType, bytes)), url: res.url || target.href }
  } catch (err) {
    // 中止时 fetch 抛的是 AbortError，真正的原因记在 reason 里
    if (reason) throw new Error(reason)
    const detail = err?.cause?.code || err?.cause?.message || err?.message || String(err)
    throw new Error(`请求失败：${detail}`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
