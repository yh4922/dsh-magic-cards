/*
 * @Description: static 数据源：原样返回配置里写好的值，用于便签、倒计时目标等不需要抓取的内容
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/static.js
 */
import { cloneJson, isPlainObject } from '../../shared/util.js'

/**
 * 取出静态值。调度器在建卡时会同步调用它，所以必须保持同步且不抛错
 * @param {unknown} config 已展开模板的配置
 * @returns {unknown} 没写 value 时为 null
 */
export function staticValue (config) {
  return isPlainObject(config) ? (cloneJson(config.value) ?? null) : null
}

export default {
  type: 'static',
  describe: {
    summary: '固定内容：把 config.value 原样作为数据，可在其中引用 {{params.x}}',
    config: [
      { key: 'value', type: 'any', required: false, description: '任意 JSON 值；缺省为 null' }
    ],
    output: '与 config.value 相同的值'
  },
  /**
   * @param {unknown} config
   * @returns {Promise<unknown>}
   */
  async run (config) {
    return staticValue(config)
  }
}
