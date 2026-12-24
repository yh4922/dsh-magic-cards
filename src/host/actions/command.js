/*
 * @Description: command 动作：经系统 shell 执行用户授权过的本机命令。卡片数据不拼进命令行，而是经环境变量交给命令
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/actions/command.js
 */
import { decodeOutput, execCapture } from '../exec.js'
import { clampInt } from '../fetching.js'
import { clip } from './util.js'

export const COMMAND_TIMEOUT_DEFAULT = 10000
export const COMMAND_TIMEOUT_MAX = 60000
/** 返回给页面的输出上限（字符） */
export const COMMAND_OUTPUT_MAX = 4096
// Windows 上单个环境变量最长 32767 个字符，留足余量
const ENV_DATA_MAX = 16000

export default {
  type: 'command',
  describe: {
    summary: '执行本机命令或脚本（经系统 shell）。命令与工作目录需要用户授权',
    fields: [
      { key: 'command', type: 'string', required: true, description: '完整的命令行；只能写死或引用参数，不能引用数据源的数据' },
      { key: 'cwd', type: 'string', required: false, description: '工作目录' },
      { key: 'timeoutMs', type: 'number', required: false, description: '超时毫秒数，缺省 10000，上限 60000' }
    ],
    env: 'MCX_CARD_ID、MCX_CARD_TITLE、MCX_TRIGGER、MCX_RULE_ID、MCX_DATA（各数据源当前数据的 JSON，过大时不提供并设 MCX_DATA_TRUNCATED=1）'
  },
  /**
   * @param {{ action: any, card: any, trigger: string, ruleId?: string, data: object, requireTrusted: (value: unknown, label: string) => any, deps: { exec?: typeof execCapture }, signal?: AbortSignal }} env
   * @returns {Promise<{ ok: boolean, message: string, output: string }>}
   */
  async run ({ action, card, trigger, ruleId, data, requireTrusted, deps, signal }) {
    // 执行的必须就是用户授权时看到的那条命令：数据源的数据可能来自网页或接口，拼进命令行等于让远端内容在本机执行
    const command = requireTrusted(action.command, '命令')
    if (typeof command !== 'string' || command.trim() === '') throw new Error('command 动作缺少 command')
    const cwdRaw = action.cwd === undefined || action.cwd === null ? '' : requireTrusted(action.cwd, '工作目录')
    const cwd = typeof cwdRaw === 'string' && cwdRaw.trim() !== '' ? cwdRaw.trim() : undefined
    const timeoutMs = clampInt(action.timeoutMs, { min: 100, max: COMMAND_TIMEOUT_MAX, fallback: COMMAND_TIMEOUT_DEFAULT })

    const env = { MCX_CARD_ID: String(card.id ?? ''), MCX_CARD_TITLE: String(card.title ?? ''), MCX_TRIGGER: trigger, MCX_RULE_ID: ruleId ?? '' }
    let json = ''
    try { json = JSON.stringify(data ?? {}) } catch {}
    if (json.length <= ENV_DATA_MAX) env.MCX_DATA = json
    else env.MCX_DATA_TRUNCATED = '1'

    const exec = deps.exec ?? execCapture
    const result = await exec({ file: command, shell: true, cwd, env, timeoutMs, signal })
    const output = clip(decodeOutput(result.stdout).replace(/\r\n/g, '\n').trim(), COMMAND_OUTPUT_MAX)
    if (result.aborted) return { ok: false, message: '命令已取消', output }
    if (result.timedOut) return { ok: false, message: `命令执行超时（${timeoutMs} 毫秒）`, output }
    if (result.code !== 0 && !result.truncated) {
      const detail = decodeOutput(result.stderr).trim().slice(-300)
      return { ok: false, message: `命令退出码 ${result.code ?? '未知'}${detail ? `：${detail}` : ''}`, output }
    }
    return { ok: true, message: `命令已执行（${result.ms} 毫秒）`, output }
  }
}
