/*
 * @Description: http 数据源：请求 JSON / 文本接口，可按路径提取字段
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/http.js
 */
import { getPath } from '../../shared/template.js'
import { isPlainObject } from '../../shared/util.js'
import { fetchText } from '../fetching.js'

// 提取路径的第一段若是这些名字，就从整个响应里取；否则当作 JSON 响应体里的相对路径
const ROOTS = ['json', 'text', 'status', 'headers']

/**
 * 按路径从响应里取值
 * @param {{ json: unknown, text: string, status: number, headers: Record<string, string> }} scope
 * @param {unknown} path
 * @returns {unknown} 取不到时为 null（undefined 无法序列化）
 */
function pick (scope, path) {
  if (typeof path !== 'string' || path.trim() === '') return null
  const clean = path.trim()
  const root = clean.split('.')[0]
  const value = ROOTS.includes(root) ? getPath(scope, clean) : getPath(scope.json, clean)
  return value === undefined ? null : value
}

export default {
  type: 'http',
  describe: {
    summary: '请求 HTTP 接口：响应按 JSON 或文本解析，可用 extract 按路径提取字段',
    config: [
      { key: 'url', type: 'string', required: true, description: '接口地址，只支持 http / https' },
      { key: 'method', type: 'string', required: false, description: 'GET（缺省）、POST、PUT、PATCH、DELETE、HEAD' },
      { key: 'headers', type: 'object', required: false, description: '请求头' },
      { key: 'body', type: 'string | object', required: false, description: '请求体；对象会序列化为 JSON 并补上 content-type' },
      { key: 'timeoutMs', type: 'number', required: false, description: '超时毫秒数，缺省 15000，上限 30000' },
      { key: 'as', type: "'json' | 'text'", required: false, description: '响应体解析方式；缺省先按 JSON 解析，不是 JSON 就当文本' },
      { key: 'extract', type: 'object', required: false, description: '{ 键: 路径 }。路径以 json. 开头取响应体字段（如 json.data.price，可省略 json. 前缀），另可取 status、text、headers.<名称>' },
      { key: 'allowHttpError', type: 'boolean', required: false, description: '为 true 时 4xx / 5xx 不算失败，用于需要展示状态码的监控卡片' }
    ],
    output: '有 extract 时为 { 键: 值 }（取不到为 null）；否则为 { status, body }，body 是解析后的 JSON 或文本'
  },
  /**
   * @param {any} config
   * @param {{ signal?: AbortSignal, secretBound?: boolean, secretTarget?: string }} env secretBound 表示这次请求里用到了密钥，不能跟着重定向跨到别的站点；
   *   secretTarget 是用户确认过的那个源，带着密钥时请求只能发往它
   * @returns {Promise<Record<string, unknown>>}
   */
  async run (config, { signal, secretBound, secretTarget } = {}) {
    if (!isPlainObject(config)) throw new Error('http 数据源的配置必须是对象')
    const res = await fetchText({ url: config.url, method: config.method, headers: config.headers, body: config.body, timeoutMs: config.timeoutMs, signal, secretBound: secretBound === true, secretTarget })
    if (res.status >= 400 && config.allowHttpError !== true) throw new Error(`接口返回 HTTP ${res.status}`)

    let json
    if (config.as !== 'text') {
      try {
        json = JSON.parse(res.text)
      } catch {
        if (config.as === 'json') throw new Error('响应不是合法的 JSON')
      }
    }
    if (isPlainObject(config.extract)) {
      const scope = { json, text: res.text, status: res.status, headers: res.headers }
      const out = {}
      for (const key of Object.keys(config.extract)) {
        if (key === '__proto__') continue
        out[key] = pick(scope, config.extract[key])
      }
      return out
    }
    return { status: res.status, body: json === undefined ? res.text : json }
  }
}
