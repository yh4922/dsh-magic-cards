/*
 * @Description: popup 动作：打开卡片自己定义的弹窗。由页面端执行，宿主核对弹窗确实存在后回一条指令
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /src/host/actions/popup.js
 */
import { isPlainObject } from '../../shared/util.js'

export default {
  type: 'popup',
  client: true,
  describe: {
    summary: '打开卡片自己定义的弹窗（popups 里的一项），弹窗内容与卡片拿到同一份数据',
    fields: [
      { key: 'popup', type: 'string', required: true, description: '弹窗 id，必须是这张卡片 popups 里某一项的 id，不参与模板' }
    ]
  },
  /**
   * @param {{ action: any, card: any }} env
   * @returns {{ client: { type: 'popup', popup: string } }}
   */
  run ({ action, card }) {
    // 校验会拦住指向不存在的弹窗；这里再核对一次，是给老数据与绕过校验的调用兜底——页面拿到一个打不开的 id 只会什么都不发生
    const popups = Array.isArray(card?.popups) ? card.popups : []
    if (typeof action.popup !== 'string' || !popups.some(item => isPlainObject(item) && item.id === action.popup)) {
      throw new Error(`弹窗不存在：${String(action.popup ?? '')}`)
    }
    return { client: { type: 'popup', popup: action.popup } }
  }
}
