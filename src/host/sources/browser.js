/*
 * @Description: browser 数据源：用本机的 EGO lite 浏览器打开网页（带用户的登录态、会执行脚本），按 CSS 选择器提取。抓取后端经运行环境注入，这里只做转交；站点要用户确认过才会走到这里（调度器的授权闸门）
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /src/host/sources/browser.js
 */
import { unavailableError } from '../skip.js'

export default {
  type: 'browser',
  describe: {
    summary: '浏览器抓取：用本机的 EGO lite 浏览器打开网页（带用户的登录态、会执行脚本），按 CSS 选择器提取。站点（地址的协议 + 主机 + 端口）要用户在看板上确认后才会抓取；页面最终跳到别的站点时丢弃数据并报错。同一时间只开一个标签页、排队执行；浏览器没开时跳过本次，不会擅自启动它',
    config: [
      { key: 'url', type: 'string', required: true, description: '网页地址，只支持 http / https；协议、主机与端口必须写死或来自参数' },
      { key: 'extract', type: 'object', required: true, description: '{ 键: { selector, attr?, all?, limit? } }，也可直接写选择器字符串。attr 缺省 text，可为 html 或属性名；all 为 true 时返回全部匹配项（limit 缺省 50，上限 200）' },
      { key: 'waitFor', type: 'string', required: false, description: '等这个 CSS 选择器对应的元素出现后再提取（内容由脚本渲染时用）' },
      { key: 'gotoTimeoutMs', type: 'number', required: false, description: '打开页面的超时毫秒数，缺省 20000，上限 30000' },
      { key: 'waitTimeoutMs', type: 'number', required: false, description: '等待 waitFor 的超时毫秒数，缺省 10000，上限 20000' }
    ],
    output: '{ 键: 字符串 }；all 时为字符串数组；没匹配到为 null（数组则为 []）。一次抓取整体超时 45 秒'
  },
  /**
   * @param {any} config
   * @param {{ signal?: AbortSignal, ego?: { scrape: Function }, task?: { cardId?: string, sourceId?: string }, browserTarget?: string, permit?: () => boolean }} env
   *   ego 由宿主入口装配；没有它说明当前环境没启用浏览器抓取。browserTarget 是调用方核对过授权的站点，原样交给后端：
   *   后端据此在打开页面之前、之后各核对一次，没有它就不执行。permit 是轮到执行时再问一遍授权的回调
   * @returns {Promise<unknown>}
   */
  async run (config, { signal, ego, task, browserTarget, permit } = {}) {
    if (!ego || typeof ego.scrape !== 'function') throw unavailableError('浏览器抓取未启用')
    return ego.scrape(config, { signal, task, target: browserTarget, permit })
  }
}
