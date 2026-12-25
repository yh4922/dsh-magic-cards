/*
 * @Description: refresh 动作：立即刷新这张卡片的全部数据源。由页面端执行（走现有的手动刷新接口与节流），宿主只回一条指令
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /src/host/actions/refresh.js
 */

export default {
  type: 'refresh',
  client: true,
  describe: { summary: '立即刷新这张卡片的全部数据源，与手动刷新相同（同样受节流限制）', fields: [] },
  /** @returns {{ client: { type: 'refresh' } }} */
  run () {
    return { client: { type: 'refresh' } }
  }
}
