/*
 * @Description: 抓取类数据源共用的 HTTP 请求：只放行 http / https、手动跟随重定向（跨源时不带自定义请求头与请求体，带密钥的请求不跨源）、超时、响应体上限、按声明的字符集解码
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/fetching.js
 */
import { isPlainObject } from '../shared/util.js'

export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
export const DEFAULT_TIMEOUT_MS = 15000
export const MAX_TIMEOUT_MS = 30000
/** 最多跟随的重定向次数 */
export const MAX_REDIRECTS = 5
/** 带着密钥的请求，最终地址不在用户确认过的源上（抓取类数据源与 webhook 动作共用） */
export const SECRET_TARGET_TEXT = '最终的请求地址的协议、主机或端口与用户确认过的不一致，已拒绝带着密钥发出'

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
const REDIRECT_STATUS = [301, 302, 303, 307, 308]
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

/** 不需要再包一层「请求失败：」的错误：原因本身已经是说给用户听的话 */
function plainError (message) {
  const err = new Error(message)
  err.plain = true
  return err
}

/**
 * 发起请求并把响应体读成文本。超时、取消、超限都抛带中文原因的 Error。
 * 重定向由这里自己跟（最多 MAX_REDIRECTS 次，只跳 http / https）：交给 fetch 自动跟的话，卡片里配置的请求头（往往带着令牌）
 * 会被原样带到跳转后的另一个站点。跳到不同的源时，自定义请求头与请求体一律不带、方法降为 GET；
 * 请求里用到了密钥（secretBound）时干脆不跨源——密钥只发往用户确认过的那个源。
 * 带着密钥时还要在发出之前核对一次：这里解析出来、即将交给 fetch 的那个地址，它的源必须等于 secretTarget（用户确认密钥用法时看到的那个源）。
 * 不靠上游的判定结果：上游算目标时地址里还留着引用，这里拿到的才是最终的字符串。没给 secretTarget 一样不发
 * @param {{ url: unknown, method?: unknown, headers?: unknown, body?: unknown, timeoutMs?: unknown, signal?: AbortSignal, maxBytes?: number, secretBound?: boolean, secretTarget?: string }} options
 * @returns {Promise<{ status: number, headers: Record<string, string>, contentType: string, text: string, url: string }>}
 */
export async function fetchText ({ url, method, headers, body, timeoutMs, signal, maxBytes = MAX_RESPONSE_BYTES, secretBound = false, secretTarget }) {
  const target = checkUrl(url)
  if (secretBound && target.origin !== secretTarget) throw new Error(SECRET_TARGET_TEXT)
  let verb = typeof method === 'string' && method.trim() !== '' ? method.trim().toUpperCase() : 'GET'
  if (!METHODS.includes(verb)) throw new Error(`不支持的请求方法：${verb}`)
  const limit = clampInt(timeoutMs, { min: 100, max: MAX_TIMEOUT_MS, fallback: DEFAULT_TIMEOUT_MS })
  let requestHeaders = cleanHeaders(headers)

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
    let current = target
    let res
    for (let hops = 0; ; hops++) {
      res = await fetch(current, { method: verb, headers: requestHeaders, body: payload, signal: guard.signal, redirect: 'manual' })
      const location = REDIRECT_STATUS.includes(res.status) ? res.headers.get('location') : null
      if (!location) break
      // 这个响应不要了：不读完也得放掉，连接才能回收
      try { await res.body?.cancel() } catch {}
      if (hops >= MAX_REDIRECTS) throw plainError(`重定向超过 ${MAX_REDIRECTS} 次`)
      let next
      try { next = new URL(location, current) } catch { throw plainError('重定向的目标地址不合法') }
      if (next.protocol !== 'http:' && next.protocol !== 'https:') throw plainError('重定向到了 http / https 以外的地址，已停止')
      if (next.origin !== current.origin) {
        if (secretBound) throw plainError(`这个请求带着密钥，对方却要跳转到另一个站点（${next.origin}），已停止：密钥只发往用户确认过的地址`)
        // 换了站点：卡片里配置的请求头与请求体是给原站点的，一样都不带过去
        requestHeaders = cleanHeaders(undefined)
        payload = undefined
        if (verb !== 'HEAD') verb = 'GET'
      } else if (verb !== 'GET' && verb !== 'HEAD' && (res.status === 303 || ((res.status === 301 || res.status === 302) && verb === 'POST'))) {
        // 同源也按规范降级：303 一律改 GET，301 / 302 把 POST 改成 GET，请求体不再发
        verb = 'GET'
        payload = undefined
        delete requestHeaders['content-type']
      }
      current = next
    }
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
    return { status: res.status, headers: outHeaders, contentType, text: decodeBody(bytes, detectCharset(contentType, bytes)), url: current.href }
  } catch (err) {
    // 中止时 fetch 抛的是 AbortError，真正的原因记在 reason 里
    if (reason) throw new Error(reason)
    if (err?.plain === true) throw new Error(err.message)
    const detail = err?.cause?.code || err?.cause?.message || err?.message || String(err)
    throw new Error(`请求失败：${detail}`)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
