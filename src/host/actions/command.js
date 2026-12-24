/*
 * @Description: command 动作：经系统 shell 执行用户授权过的本机命令。卡片数据不拼进命令行、也不放进环境变量；只有动作写了 stdin: 'data' 时才以 JSON 写入命令的标准输入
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
/** 页面与文档里说明「命令怎么拿到卡片数据」用的文字 */
export const COMMAND_STDIN_HINT = "缺省不向命令传任何数据。写了 stdin: 'data' 时，数据以 JSON 形式从标准输入传入：{ card: { id, title }, data, trigger, ruleId }，data 为各数据源的当前数据"

/**
 * 写进命令标准输入的内容。
 * 不用环境变量：Windows 的 cmd 会先把命令行里的 %VAR% 替换成变量的值再解析，
 * 来自网页、接口或卡片标题的内容一旦进了环境变量，就能借一条写着 %VAR% 的已授权命令拼出别的命令来。
 * 标准输入只是数据，shell 不会去解释它——但命令自己可能会：裸的解释器（python、node、sh……）把标准输入当脚本执行。
 * 所以只在动作明说要数据（stdin: 'data'）时才写，这个开关属于命令配置，和命令一起由用户授权
 * @param {{ card: any, data: unknown, trigger: string, ruleId?: string }} input
 * @returns {string} 一行 JSON
 */
export function buildStdin ({ card, data, trigger, ruleId }) {
  const base = { card: { id: String(card?.id ?? ''), title: String(card?.title ?? '') }, data: data ?? {}, trigger, ruleId: ruleId ?? null }
  try {
    return JSON.stringify(base)
  } catch {
    // 数据序列化不了（理论上不会：数据都来自 JSON）时照样把其余信息交给命令
    return JSON.stringify({ ...base, data: {} })
  }
}

export default {
  type: 'command',
  describe: {
    summary: '执行本机命令或脚本（经系统 shell）。命令与工作目录需要用户授权',
    fields: [
      { key: 'command', type: 'string', required: true, description: '完整的命令行；只能写死或引用参数，不能引用数据源的数据' },
      { key: 'cwd', type: 'string', required: false, description: '工作目录' },
      { key: 'timeoutMs', type: 'number', required: false, description: '超时毫秒数，缺省 10000，上限 60000' },
      { key: 'stdin', type: "'data'", required: false, description: "写 'data' 时把卡片数据以 JSON 写入命令的标准输入；缺省不传。只在命令确实会按数据去读标准输入时才写——裸的解释器（python、node、sh）会把标准输入当脚本执行" }
    ],
    stdin: COMMAND_STDIN_HINT
  },
  /**
   * @param {{ action: any, card: any, trigger: string, ruleId?: string, data: object, requireTrusted: (value: unknown, label: string) => any, scrub?: (text: string) => string, deps: { exec?: typeof execCapture }, signal?: AbortSignal }} env
   * @returns {Promise<{ ok: boolean, message: string, output: string }>}
   */
  async run ({ action, card, trigger, ruleId, data, requireTrusted, scrub = text => text, deps, signal }) {
    // 执行的必须就是用户授权时看到的那条命令：数据源的数据可能来自网页或接口，拼进命令行等于让远端内容在本机执行
    const command = requireTrusted(action.command, '命令')
    if (typeof command !== 'string' || command.trim() === '') throw new Error('command 动作缺少 command')
    const cwdRaw = action.cwd === undefined || action.cwd === null ? '' : requireTrusted(action.cwd, '工作目录')
    const cwd = typeof cwdRaw === 'string' && cwdRaw.trim() !== '' ? cwdRaw.trim() : undefined
    const timeoutMs = clampInt(action.timeoutMs, { min: 100, max: COMMAND_TIMEOUT_MAX, fallback: COMMAND_TIMEOUT_DEFAULT })
    // 只认规格里写死的 'data'：别的取值（老数据）一律按没写处理，标准输入保持关闭
    const input = action.stdin === 'data' ? buildStdin({ card, data, trigger, ruleId }) : undefined

    const exec = deps.exec ?? execCapture
    const result = await exec({ file: command, shell: true, cwd, input, timeoutMs, signal })
    // 输出先脱敏再截短：命令把密钥打印出来、又正好跨在截断处时，截短后的半截密钥认不出来
    const output = clip(scrub(decodeOutput(result.stdout).replace(/\r\n/g, '\n').trim()), COMMAND_OUTPUT_MAX)
    if (result.aborted) return { ok: false, message: '命令已取消', output }
    if (result.timedOut) return { ok: false, message: `命令执行超时（${timeoutMs} 毫秒）`, output }
    if (result.code !== 0 && !result.truncated) {
      const detail = scrub(decodeOutput(result.stderr).trim()).slice(-300)
      return { ok: false, message: `命令退出码 ${result.code ?? '未知'}${detail ? `：${detail}` : ''}`, output }
    }
    return { ok: true, message: `命令已执行（${result.ms} 毫秒）`, output }
  }
}
