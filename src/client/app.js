/*
 * @Description: 应用级的运行部件：插件加载后就建立的那条实时连接（看板没显示时只收通知），以及它的启动与停止
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/client/app.js
 */
import { createLiveClient } from './live.js'
import { notifyStore } from './notify.js'
import { boardStore } from './store.js'

/**
 * 应用级的实时连接：与看板仓库、通知仓库的单例绑在一起。
 * 以「看板没显示」的状态创建：连着但上报不可见、不订阅任何卡片；看板挂载后由它自己切成可见
 */
export const appLive = createLiveClient({ store: boardStore, notify: notifyStore, boardShown: false })

/**
 * 启动应用级的部件（在入口的 ctx.effect 里调用）：建立实时连接，并拉一次通知拿到未读数
 * @param {{ live?: ReturnType<typeof createLiveClient>, notify?: { load: Function } }} [parts] 测试时替换
 * @returns {() => void} 停止：断开连接。插件卸载或热重载时调用
 */
export function startApp ({ live = appLive, notify = notifyStore } = {}) {
  live.start()
  // 角标要的未读数不等看板打开就得有；接口不可用时角标只是不显示
  Promise.resolve(notify.load()).catch(() => {})
  return () => live.stop()
}
