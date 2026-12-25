/*
 * @Description: openSession 动作：在 DSH 里打开一个已有的会话。由页面端执行，宿主展开模板并核对会话 id 的写法后回一条指令
 * @Author: Yohann
 * @Date: 2026-12-25 14:10:00
 * @FilePath: /src/host/actions/openSession.js
 */
import { SESSION_ID_RE } from '../../shared/spec.js'

export default {
  type: 'openSession',
  client: true,
  describe: {
    summary: '在 DSH 里打开一个已有的会话（切到会话界面）。常用在 feed 的 rowAction 上：点会话列表里的一行打开它',
    fields: [
      { key: 'sessionId', type: 'string', required: true, description: '会话 id，可引用数据与参数；在 feed 的 rowAction 里写 {{row.id}}' }
    ]
  },
  /**
   * @param {{ action: any, full: (value: unknown) => unknown }} env
   * @returns {{ client: { type: 'openSession', sessionId: string } } | { ok: false, message: string }}
   */
  run ({ action, full }) {
    // 展开之后才知道真正的 id：引用的字段可能不存在，也可能是别的东西。写法不对的不交给页面，免得它拿去切换主区
    const sessionId = full(action.sessionId)
    if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) return { ok: false, message: '会话 id 不正确，无法打开' }
    return { client: { type: 'openSession', sessionId } }
  }
}
