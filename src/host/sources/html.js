/*
 * @Description: html 数据源：抓取静态网页，按 CSS 选择器提取文本、属性或列表
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/html.js
 */
import { isPlainObject } from '../../shared/util.js'
import { clampInt, fetchText } from '../fetching.js'

const LIST_DEFAULT = 50
const LIST_MAX = 200
// 这些属性的值是地址，页面里常写成相对路径，统一补成绝对地址，卡片里才能直接用
const URL_ATTRS = ['href', 'src']

const squash = text => String(text ?? '').replace(/\s+/g, ' ').trim()

/**
 * 取一个节点的值
 * @param {any} $ cheerio 实例
 * @param {any} el
 * @param {string} attr 'text'、'html' 或属性名
 * @param {string} baseUrl 页面的最终地址，用来补全相对链接
 * @returns {string | null}
 */
function valueOf ($, el, attr, baseUrl) {
  if (attr === 'text') return squash($(el).text())
  if (attr === 'html') return $(el).html() ?? null
  const raw = $(el).attr(attr)
  if (raw === undefined) return null
  if (URL_ATTRS.includes(attr)) {
    try { return new URL(raw, baseUrl).href } catch {}
  }
  return raw
}

export default {
  type: 'html',
  describe: {
    summary: '抓取静态网页（不执行脚本），按 CSS 选择器提取内容',
    config: [
      { key: 'url', type: 'string', required: true, description: '网页地址，只支持 http / https' },
      { key: 'headers', type: 'object', required: false, description: '请求头' },
      { key: 'timeoutMs', type: 'number', required: false, description: '超时毫秒数，缺省 15000，上限 30000' },
      { key: 'extract', type: 'object', required: true, description: "{ 键: { selector, attr?, all?, limit? } }。attr 缺省 'text'（去掉多余空白的文本），可为 'html' 或属性名（href、src 会补成绝对地址）；all 为 true 时返回数组，limit 缺省 50、上限 200。也可直接写选择器字符串" }
    ],
    output: '{ 键: 字符串 }；all 为 true 时为字符串数组；没匹配到为 null（数组则为空数组）'
  },
  /**
   * @param {any} config
   * @param {{ signal?: AbortSignal }} env
   * @returns {Promise<Record<string, unknown>>}
   */
  async run (config, { signal } = {}) {
    if (!isPlainObject(config)) throw new Error('html 数据源的配置必须是对象')
    if (!isPlainObject(config.extract) || Object.keys(config.extract).length === 0) throw new Error('html 数据源必须填写 extract')
    const res = await fetchText({ url: config.url, headers: config.headers, timeoutMs: config.timeoutMs, signal })
    if (res.status >= 400) throw new Error(`网页返回 HTTP ${res.status}`)
    // 用到时才加载：cheerio 加载失败只影响网页类数据源，不拖累其余功能
    const { load } = await import('cheerio')
    const $ = load(res.text)
    const out = {}
    for (const key of Object.keys(config.extract)) {
      if (key === '__proto__') continue
      const rule = typeof config.extract[key] === 'string' ? { selector: config.extract[key] } : config.extract[key]
      if (!isPlainObject(rule) || typeof rule.selector !== 'string' || rule.selector.trim() === '') {
        throw new Error(`extract.${key} 缺少 selector`)
      }
      const attr = typeof rule.attr === 'string' && rule.attr.trim() !== '' ? rule.attr.trim() : 'text'
      let nodes
      try {
        nodes = $(rule.selector)
      } catch (err) {
        throw new Error(`extract.${key} 的选择器不合法：${err?.message || String(err)}`)
      }
      if (rule.all === true) {
        const limit = clampInt(rule.limit, { min: 1, max: LIST_MAX, fallback: LIST_DEFAULT })
        out[key] = nodes.slice(0, limit).toArray().map(el => valueOf($, el, attr, res.url))
      } else {
        out[key] = nodes.length > 0 ? valueOf($, nodes[0], attr, res.url) : null
      }
    }
    return out
  }
}
