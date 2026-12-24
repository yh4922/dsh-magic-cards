/*
 * @Description: command 数据源：经系统 shell 执行本机命令，把输出作为数据。属于敏感能力，是否允许执行由调度器的授权闸门决定
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/command.js
 */
import { isPlainObject } from '../../shared/util.js'
import { decodeOutput, execCapture, MAX_OUTPUT_BYTES } from '../exec.js'
import { clampInt } from '../fetching.js'

const TIMEOUT_DEFAULT = 10000
const TIMEOUT_MAX = 60000
const MODES = ['text', 'json', 'lines']
const ERROR_TAIL = 300

export default {
  type: 'command',
  describe: {
    summary: '执行本机命令或脚本（经系统 shell），把标准输出作为数据。需要用户授权后才会执行',
    config: [
      { key: 'command', type: 'string', required: true, description: '完整的命令行，交给系统 shell 解释（Windows 为 cmd，其他系统为 sh）' },
      { key: 'cwd', type: 'string', required: false, description: '工作目录' },
      { key: 'timeoutMs', type: 'number', required: false, description: '超时毫秒数，缺省 10000，上限 60000；超时会杀掉整个进程树' },
      { key: 'as', type: "'text' | 'json' | 'lines'", required: false, description: "输出的解析方式，缺省 'text'" }
    ],
    output: 'text：{ text, code, ms, truncated }；lines：{ lines, code, ms, truncated }；json：解析后的 JSON 值本身。输出上限 256KB，退出码非 0 视为失败'
  },
  /**
   * @param {any} config
   * @param {{ signal?: AbortSignal }} env
   * @returns {Promise<unknown>}
   */
  async run (config, { signal } = {}) {
    if (!isPlainObject(config)) throw new Error('command 数据源的配置必须是对象')
    if (typeof config.command !== 'string' || config.command.trim() === '') throw new Error('缺少 command')
    const mode = config.as === undefined || config.as === null ? 'text' : config.as
    if (!MODES.includes(mode)) throw new Error(`as 必须是 ${MODES.join('、')} 之一`)
    const timeoutMs = clampInt(config.timeoutMs, { min: 100, max: TIMEOUT_MAX, fallback: TIMEOUT_DEFAULT })
    const cwd = typeof config.cwd === 'string' && config.cwd.trim() !== '' ? config.cwd.trim() : undefined

    const result = await execCapture({ file: config.command, shell: true, cwd, timeoutMs, maxBytes: MAX_OUTPUT_BYTES, signal })
    if (result.aborted) throw new Error('命令已取消')
    if (result.timedOut) throw new Error(`命令执行超时（${timeoutMs} 毫秒）`)
    // 超限时进程是被我们杀掉的，退出码没有意义，不按失败算
    if (!result.truncated && result.code !== 0) {
      const detail = decodeOutput(result.stderr).trim().slice(-ERROR_TAIL)
      throw new Error(`命令退出码 ${result.code ?? '未知'}${detail ? `：${detail}` : ''}`)
    }
    const text = decodeOutput(result.stdout).replace(/\r\n/g, '\n')
    if (mode === 'json') {
      if (result.truncated) throw new Error('命令输出超过 256KB 上限，无法按 JSON 解析')
      try {
        return JSON.parse(text)
      } catch {
        throw new Error('命令输出不是合法的 JSON')
      }
    }
    if (mode === 'lines') {
      const lines = text.split('\n')
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
      return { lines, code: result.code, ms: result.ms, truncated: result.truncated }
    }
    return { text: text.replace(/\n+$/, ''), code: result.code, ms: result.ms, truncated: result.truncated }
  }
}
