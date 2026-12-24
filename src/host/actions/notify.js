/*
 * @Description: notify 动作：写入通知中心，并按设置发系统桌面通知
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/actions/notify.js
 */

export default {
  type: 'notify',
  describe: {
    summary: '应用内通知（通知中心 + 页面轻提示）与系统桌面通知',
    fields: [
      { key: 'title', type: 'string', required: true, description: '通知标题' },
      { key: 'body', type: 'string', required: false, description: '正文' },
      { key: 'level', type: "'info' | 'ok' | 'warn' | 'err'", required: false, description: "级别，缺省 'info'" },
      { key: 'desktop', type: 'boolean', required: false, description: '是否同时发系统桌面通知，缺省跟随插件设置；false 表示这一条不发' }
    ]
  },
  /**
   * @param {{ action: any, card: any, full: (value: unknown) => any, deps: { notify?: { push: Function } } }} env
   * @returns {Promise<{ ok: boolean, message: string, desktop: object }>}
   */
  async run ({ action, card, full, deps }) {
    if (!deps.notify) throw new Error('通知中心未启用')
    const rendered = full({ title: action.title, body: action.body })
    const title = rendered.title === undefined || rendered.title === null ? '' : String(rendered.title).trim()
    if (title === '') throw new Error('notify 动作缺少 title')
    const body = rendered.body === undefined || rendered.body === null ? '' : (typeof rendered.body === 'object' ? JSON.stringify(rendered.body) : String(rendered.body))
    const { sent } = deps.notify.push({ title, body, level: action.level, cardId: card.id, cardTitle: card.title, desktop: action.desktop })
    // 等系统通知的结果：它很快（约 0.2 秒），而且试跑时用户想知道桌面通知到底发没发出去
    return { ok: true, message: '已发送通知', desktop: await sent }
  }
}
