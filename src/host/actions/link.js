/*
 * @Description: link 动作：打开链接（系统浏览器或 DSH 右侧栏浏览器）。由页面端执行，宿主展开模板并核对协议后回一条指令
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/actions/link.js
 */
import { checkUrl } from '../fetching.js'

export const LINK_TARGETS = Object.freeze(['browser', 'sidebar'])

export default {
  type: 'link',
  client: true,
  describe: {
    summary: '打开链接，只接受 http / https',
    fields: [
      { key: 'url', type: 'string', required: true, description: '要打开的地址，可引用数据与参数' },
      { key: 'target', type: "'browser' | 'sidebar'", required: false, description: "在哪里打开：系统浏览器（缺省）或 DSH 右侧栏浏览器" }
    ]
  },
  /**
   * @param {{ action: any, full: (value: unknown) => unknown }} env
   * @returns {{ client: { type: 'link', url: string, target: string } }}
   */
  run ({ action, full }) {
    // 页面拿到的地址会直接交给浏览器打开，javascript:、file: 之类的协议必须在这里拦住
    const url = checkUrl(full(action.url))
    return { client: { type: 'link', url: url.href, target: LINK_TARGETS.includes(action.target) ? action.target : 'browser' } }
  }
}
