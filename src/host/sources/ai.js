/*
 * @Description: ai 数据源占位：AI 刷新留到后续里程碑，先注册类型，让规格校验与能力清单保持完整
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/ai.js
 */

export default {
  type: 'ai',
  describe: {
    summary: 'AI 刷新（需要理解或总结的内容）。尚未提供，将在后续版本加入',
    config: [],
    output: '暂无',
    available: false
  },
  /** @returns {Promise<never>} */
  async run () {
    throw new Error('该数据源将在后续版本提供')
  }
}
