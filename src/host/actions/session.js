/*
 * @Description: session 动作：带着卡片当前数据与预设提示词发起一个 AI 会话。由规则触发时计入 AI 每日次数上限
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/actions/session.js
 */

export default {
  type: 'session',
  describe: {
    summary: '发起 AI 会话：首条消息为预设提示词加卡片标题与当前数据。由告警规则触发时计入 AI 每日次数上限',
    fields: [
      { key: 'prompt', type: 'string', required: false, description: '预设提示词，可引用数据与参数' }
    ]
  },
  /**
   * @param {{ action: any, card: any, trigger: string, data: object, full: (value: unknown) => any, deps: { sessions?: () => any, settings?: { consumeAi: () => boolean, get: Function } } }} env
   * @returns {Promise<{ ok: boolean, message: string, skipped?: boolean, sessionId?: string | null, session?: object }>}
   */
  async run ({ action, card, trigger, data, full, deps }) {
    const launcher = deps.sessions?.()
    if (!launcher || typeof launcher.launchCardSession !== 'function') throw new Error('会话功能未启用')
    // 用户亲手点的不限次数；规则是无人值守触发的，必须有上限，否则一条写错的规则能把模型额度耗光
    if (trigger === 'rule' && deps.settings && !deps.settings.consumeAi()) {
      return { ok: false, skipped: true, message: `已达到 AI 每日次数上限（${deps.settings.get().ai.dailyLimit} 次），今天不再由规则发起会话` }
    }
    const prompt = full(action.prompt)
    const result = await launcher.launchCardSession({
      kind: 'ask',
      cardId: card.id,
      title: card.title,
      prompt: prompt === undefined || prompt === null ? '' : (typeof prompt === 'object' ? JSON.stringify(prompt) : String(prompt)),
      data
    })
    return {
      ok: result.sent === true,
      message: result.sent === true ? '已发起会话' : `会话没有自动发出：${result.reason ?? '未知原因'}`,
      sessionId: result.sessionId ?? null,
      session: result
    }
  }
}
