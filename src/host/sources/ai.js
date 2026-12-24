/*
 * @Description: ai 数据源：在后台让模型按提示词取数或总结，输出按声明的字段给出。执行器经运行环境注入，这里只做转交
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /src/host/sources/ai.js
 */
import { unavailableError } from '../skip.js'

export default {
  type: 'ai',
  describe: {
    summary: 'AI 刷新：后台让模型按提示词取数或总结（只能用只读的网页工具）。每次执行消耗模型额度并计入每日次数上限，只在确定性数据源做不到时使用；不能试跑',
    config: [
      { key: 'prompt', type: 'string', required: true, description: '要模型做什么，最长 4000 个字符' },
      { key: 'fields', type: 'array', required: false, description: "[{ key, type: 'string' | 'number' | 'boolean' | 'list', description? }]，最多 20 项。给了就按这些键输出；不给则输出 { text }" },
      { key: 'urls', type: 'string[]', required: false, description: '让模型先获取的网页地址，最多 10 个，只支持 http / https' },
      { key: 'timeoutMs', type: 'number', required: false, description: '超时毫秒数，缺省 120000，上限 300000' }
    ],
    output: '有 fields 时为 { 键: 值 }（对不上类型的值为 null，list 为字符串数组）；否则为 { text }。结果上限 16KB'
  },
  /**
   * @param {any} config
   * @param {{ signal?: AbortSignal, airun?: { run: Function }, task?: { reason?: string, maxAgeMs?: number }, bypassQuota?: boolean }} env airun 由宿主入口装配
   * @returns {Promise<unknown>}
   */
  async run (config, { signal, airun, task, bypassQuota } = {}) {
    if (!airun || typeof airun.run !== 'function') throw unavailableError('AI 刷新未启用')
    return airun.run(config, { signal, reason: task?.reason, maxAgeMs: task?.maxAgeMs, bypassQuota: bypassQuota === true })
  }
}
