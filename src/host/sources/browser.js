/*
 * @Description: browser 数据源占位：浏览器抓取留到后续里程碑，先注册类型，让规格校验与能力清单保持完整
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/browser.js
 */

export default {
  type: 'browser',
  describe: {
    summary: '浏览器抓取（需要执行脚本才有内容的网页）。尚未提供，将在后续版本加入',
    config: [],
    output: '暂无',
    available: false
  },
  /** @returns {Promise<never>} */
  async run () {
    throw new Error('该数据源将在后续版本提供')
  }
}
