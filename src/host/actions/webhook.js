/*
 * @Description: webhook 动作：向用户授权过的地址发一次 HTTP 请求，响应体只读前 4KB 用于记录
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/actions/webhook.js
 */
import { checkUrl, clampInt, cleanHeaders, SECRET_TARGET_TEXT } from '../fetching.js'
import { maskUntrusted, untrustedRoots } from './util.js'

export const WEBHOOK_TIMEOUT_DEFAULT = 10000
export const WEBHOOK_TIMEOUT_MAX = 30000
/** 响应体最多读这么多字节 */
export const WEBHOOK_RESPONSE_BYTES = 4096

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
const PIN_TEXT = 'Webhook 地址的协议、主机与端口必须写死或来自参数，不能取自数据源、卡片标题或密钥'

export default {
  type: 'webhook',
  describe: {
    summary: '向指定地址发 HTTP 请求。地址需要用户授权',
    fields: [
      { key: 'url', type: 'string', required: true, description: '目标地址，只接受 http / https；路径与查询串里可以引用数据与密钥，协议、主机与端口必须写死或来自参数' },
      { key: 'method', type: 'string', required: false, description: "请求方法，缺省 'POST'" },
      { key: 'headers', type: 'object', required: false, description: '请求头；密钥用 {{secret.参数key}}（发往哪个源需要用户确认）' },
      { key: 'body', type: 'string | object', required: false, description: '请求体；对象按 JSON 发送' },
      { key: 'timeoutMs', type: 'number', required: false, description: '超时毫秒数，缺省 10000，上限 30000' }
    ]
  },
  /**
   * @param {{ action: any, full: (value: unknown) => any, expand: (value: unknown) => any, fillRest: (value: unknown) => any, fillSecrets: (value: unknown) => any, secretTarget?: string | null, signal?: AbortSignal }} env
   *   secretTarget：这个动作用到了密钥时，用户确认过的那个源；没用密钥时为 null
   * @returns {Promise<{ ok: boolean, message: string, status: number, response: string }>}
   */
  async run ({ action, full, expand, fillRest, fillSecrets, secretTarget = null, signal }) {
    if (typeof action.url !== 'string') throw new Error('webhook 动作的 url 必须是字符串')
    // 展开参数之后的地址就是用户授权时看到的那一条，下面的检查都从它出发
    const template = expand(action.url)
    const url = checkUrl(fillRest(template))
    // 带着密钥时，即将交给 fetch 的这个地址的源必须就是用户确认过的那个。
    // 不靠执行器那边的判定：它算目标时地址里还留着引用，这里拿到的才是最终的字符串
    if (secretTarget !== null && url.origin !== secretTarget) throw new Error(SECRET_TARGET_TEXT)
    if (untrustedRoots(template).length > 0) {
      // 用户授权的是「发到哪里」。地址里夹了数据引用时，数据只能影响路径与查询串：
      // 把这些引用换成占位符后算出的源（协议 + 主机 + 端口）必须与最终地址的源相同
      let pinned = null
      try { pinned = new URL(String(fillSecrets(maskUntrusted(String(template))))) } catch {}
      if (!pinned || pinned.origin !== url.origin) throw new Error(PIN_TEXT)
    }
    // 方法也从展开参数之后的内容取：带密钥的请求，用户确认的文本里写的就是这一步之后的方法
    const rawMethod = expand(action.method)
    const method = typeof rawMethod === 'string' && rawMethod.trim() !== '' ? rawMethod.trim().toUpperCase() : 'POST'
    if (!METHODS.includes(method)) throw new Error(`不支持的请求方法：${method}`)
    const timeoutMs = clampInt(action.timeoutMs, { min: 100, max: WEBHOOK_TIMEOUT_MAX, fallback: WEBHOOK_TIMEOUT_DEFAULT })
    const headers = cleanHeaders(full(action.headers))
    let payload
    const body = full(action.body)
    if (method !== 'GET' && method !== 'HEAD' && body !== undefined && body !== null) {
      if (typeof body === 'string') {
        payload = body
      } else {
        payload = JSON.stringify(body)
        if (!headers['content-type']) headers['content-type'] = 'application/json'
      }
    }

    const guard = new AbortController()
    let reason = ''
    const abortWith = why => { reason = reason || why; guard.abort() }
    const timer = setTimeout(() => abortWith(`请求超时（${timeoutMs} 毫秒）`), timeoutMs)
    timer.unref?.()
    const onAbort = () => abortWith('请求已取消')
    if (signal?.aborted) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    try {
      // 不跟随重定向：307 / 308 会把请求体原样转发到另一个主机，那不是用户授权过的地址
      const res = await fetch(url, { method, headers, body: payload, signal: guard.signal, redirect: 'manual' })
      const chunks = []
      let total = 0
      const reader = res.body?.getReader()
      if (reader) {
        while (total < WEBHOOK_RESPONSE_BYTES) {
          const { done, value } = await reader.read()
          if (done) break
          chunks.push(value)
          total += value.byteLength
        }
        try { await reader.cancel() } catch {}
      }
      const response = Buffer.concat(chunks).subarray(0, WEBHOOK_RESPONSE_BYTES).toString('utf8')
      const redirected = res.status >= 300 && res.status < 400
      return {
        ok: res.status >= 200 && res.status < 300,
        message: `HTTP ${res.status}${redirected ? '（未跟随重定向）' : ''}`,
        status: res.status,
        response
      }
    } catch (err) {
      if (reason) throw new Error(reason)
      throw new Error(`请求失败：${err?.cause?.code || err?.cause?.message || err?.message || String(err)}`)
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
}
