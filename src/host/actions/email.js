/*
 * @Description: email 动作：用插件设置里的 SMTP 账号给用户授权过的收件人发一封纯文本邮件
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/actions/email.js
 */

export default {
  type: 'email',
  describe: {
    summary: '发送邮件，发件账号在插件设置里统一配置。收件人需要用户授权',
    fields: [
      { key: 'to', type: 'string | string[]', required: true, description: '收件人；只能写死或引用参数，不能取自数据源' },
      { key: 'subject', type: 'string', required: false, description: '主题' },
      { key: 'text', type: 'string', required: false, description: '正文（纯文本）' }
    ]
  },
  /**
   * @param {{ action: any, full: (value: unknown) => any, requireTrusted: (value: unknown, label: string) => any, deps: { mailer?: { send: Function } } }} env
   * @returns {Promise<{ ok: boolean, message: string }>}
   */
  async run ({ action, full, requireTrusted, deps }) {
    if (!deps.mailer) throw new Error('邮件功能不可用')
    // 收件人就是授权的对象，必须与用户确认过的内容一致，不能被数据源的数据改写
    const to = requireTrusted(action.to, '收件人')
    const rendered = full({ subject: action.subject, text: action.text ?? action.body })
    const asText = value => (value === undefined || value === null ? '' : (typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)))
    const sent = await deps.mailer.send({ to, subject: asText(rendered.subject), text: asText(rendered.text) })
    return { ok: true, message: `已发送给 ${sent.to.join('、')}` }
  }
}
