/*
 * @Description: rss 数据源：解析 RSS 2.0 / Atom 订阅源，输出统一结构的条目列表
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/rss.js
 */
import { isPlainObject } from '../../shared/util.js'
import { clampInt, fetchText } from '../fetching.js'

const LIMIT_DEFAULT = 10
const LIMIT_MAX = 50
const SUMMARY_MAX = 300

const squash = text => String(text ?? '').replace(/\s+/g, ' ').trim()

/**
 * 把各种写法的时间归一成 ISO 串
 * @param {string} text
 * @returns {string | null} 解析不了时为 null
 */
function toIso (text) {
  const raw = squash(text)
  if (!raw) return null
  const time = Date.parse(raw)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

/**
 * 解析订阅源文本
 * @param {string} xml
 * @param {{ limit?: number, baseUrl?: string, load: Function }} options load 为 cheerio 的 load
 * @returns {{ title: string, items: Array<{ title: string, link: string | null, time: string | null, summary: string }> }}
 */
export function parseFeed (xml, { limit = LIMIT_DEFAULT, baseUrl, load }) {
  const $ = load(xml, { xml: true })
  // 按标签名找直接子节点，不走选择器：dc:date 这类带命名空间的名字在选择器里要转义，容易出错
  const child = (node, ...names) => {
    for (const name of names) {
      const hit = $(node).children().filter((_, el) => el.name === name).first()
      if (hit.length > 0) return hit
    }
    return $([])
  }
  /** 摘要里常带 HTML，去掉标签只留文字并截短 */
  const plain = html => {
    const raw = String(html ?? '')
    const text = raw.includes('<') ? squash(load(raw).text()) : squash(raw)
    return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX)}…` : text
  }
  const absolute = href => {
    const raw = squash(href)
    if (!raw) return null
    try { return new URL(raw, baseUrl).href } catch { return raw }
  }

  // 同样不用选择器找根节点：rdf:RDF 带命名空间
  const root = $.root().children().filter((_, el) => el.type === 'tag').first()
  const rootName = root[0]?.name
  // url 与 link 是同一个地址：条目列表组件认的是 url，多给一份就能把 items 原样交给它
  const entry = (title, link, time, summary) => ({ title, link, url: link, time, summary })
  const rssChannel = rootName === 'rss' || rootName === 'rdf:RDF' ? child(root, 'channel') : $([])
  if (rssChannel.length > 0) {
    // RSS 1.0（RDF）的 item 与 channel 平级，2.0 的在 channel 里面
    const nodes = rssChannel.children().filter((_, el) => el.name === 'item')
    const list = nodes.length > 0 ? nodes : root.children().filter((_, el) => el.name === 'item')
    const items = list.slice(0, limit).toArray().map(el => entry(
      squash(child(el, 'title').text()),
      absolute(child(el, 'link').text() || child(el, 'guid').text()),
      toIso(child(el, 'pubDate', 'dc:date', 'date').text()),
      plain(child(el, 'description', 'content:encoded').text())
    ))
    return { title: squash(child(rssChannel, 'title').text()), items }
  }

  const feed = rootName === 'feed' ? root : $([])
  if (feed.length > 0) {
    const items = feed.children().filter((_, el) => el.name === 'entry').slice(0, limit).toArray().map(el => {
      const links = $(el).children().filter((_, node) => node.name === 'link')
      // 一篇文章可能带多个 link（评论、附件等），正文链接是 rel=alternate 或没写 rel 的那个
      const main = links.filter((_, node) => !node.attribs?.rel || node.attribs.rel === 'alternate').first()
      const link = (main.length > 0 ? main : links.first()).attr('href')
      return entry(
        squash(child(el, 'title').text()),
        absolute(link),
        toIso(child(el, 'updated', 'published').text()),
        plain(child(el, 'summary', 'content').text())
      )
    })
    return { title: squash(child(feed, 'title').text()), items }
  }
  throw new Error('不是可识别的 RSS / Atom 订阅源')
}

export default {
  type: 'rss',
  describe: {
    summary: '解析 RSS 2.0 / Atom 订阅源，输出条目列表',
    config: [
      { key: 'url', type: 'string', required: true, description: '订阅源地址，只支持 http / https' },
      { key: 'limit', type: 'number', required: false, description: '最多返回的条目数，缺省 10，上限 50' },
      { key: 'headers', type: 'object', required: false, description: '请求头' },
      { key: 'timeoutMs', type: 'number', required: false, description: '超时毫秒数，缺省 15000，上限 30000' }
    ],
    output: '{ title, items: [{ title, link, url, time, summary }] }。url 与 link 相同，time 为 ISO 时间串（解析不了为 null），summary 为去掉标签的纯文本（最长 300 字）'
  },
  /**
   * @param {any} config
   * @param {{ signal?: AbortSignal, secretBound?: boolean, secretTarget?: string }} env secretBound 表示这次请求里用到了密钥，不能跟着重定向跨到别的站点；
   *   secretTarget 是用户确认过的那个源，带着密钥时请求只能发往它
   * @returns {Promise<{ title: string, items: object[] }>}
   */
  async run (config, { signal, secretBound, secretTarget } = {}) {
    if (!isPlainObject(config)) throw new Error('rss 数据源的配置必须是对象')
    const res = await fetchText({ url: config.url, headers: config.headers, timeoutMs: config.timeoutMs, signal, secretBound: secretBound === true, secretTarget })
    if (res.status >= 400) throw new Error(`订阅源返回 HTTP ${res.status}`)
    const { load } = await import('cheerio')
    const limit = clampInt(config.limit, { min: 1, max: LIMIT_MAX, fallback: LIMIT_DEFAULT })
    return parseFeed(res.text, { limit, baseUrl: res.url, load })
  }
}
