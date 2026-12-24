/*
 * @Description: detail 动作：打开详情抽屉。由页面端执行，宿主只回一条指令
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/actions/detail.js
 */

export default {
  type: 'detail',
  client: true,
  describe: { summary: '打开详情抽屉：完整数据、历史趋势、运行记录', fields: [] },
  /** @returns {{ client: { type: 'detail' } }} */
  run () {
    return { client: { type: 'detail' } }
  }
}
