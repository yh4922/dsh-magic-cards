/*
 * @Description: DSH 魔法卡片宿主入口：准备数据目录与开发日志，装配卡片存储与业务层，注册 HTTP 接口
 * @Author: Yohann
 * @Date: 2026-12-24 15:00:00
 * @FilePath: /src/host/index.js
 */
import { createCardService } from './cards.js'
import { createDevLog } from './devlog.js'
import { ENTRY_ID, PKG_NAME, readPackageVersion } from './meta.js'
import { ensureDataDirs, resolvePaths } from './paths.js'
import { registerRoutes } from './routes.js'
import { createCardStore } from './store.js'

export const name = ENTRY_ID
// 硬依赖只有 webServer：看板的全部数据都经由宿主 HTTP 接口提供
export const inject = ['webServer']

/**
 * 插件入口。整体包在 try/catch 里：出错只记录并降级为不注册，绝不把异常抛给宿主
 * @param {any} ctx 已注入 webServer 的上下文
 * @param {Record<string, unknown>} [config] cordis.patch.yml 中的 config
 */
export function apply (ctx, config) {
  let devlog
  try {
    const paths = resolvePaths()
    let dataDirError = null
    try { ensureDataDirs() } catch (err) { dataDirError = err?.message || String(err) }
    devlog = createDevLog(paths.devLogFile)

    const version = readPackageVersion()
    const store = createCardStore({ file: paths.cardsFile, devlog })
    const loaded = store.load()
    const cards = createCardService({ store, devlog })
    const rt = { version, paths, devlog, dataDirError, config: config ?? {}, store, cards }

    ctx.effect(() => registerRoutes(ctx, rt), 'magic-cards: routes')
    // 卸载时把还在合并窗口里的改动写完。flush 不抛错，失败原因已由存储层记入 dev.log
    ctx.effect(() => () => { store.flush().catch(() => {}) }, 'magic-cards: store')
    ctx.effect(() => () => { devlog.write('host.dispose', { pid: process.pid }) }, 'magic-cards: lifecycle')

    devlog.write('host.apply', { name: PKG_NAME, version, node: process.version, pid: process.pid, dataDir: paths.dataDir, dataDirError, cards: loaded.count, corruptBackup: loaded.corrupt })
  } catch (err) {
    const message = err?.stack || err?.message || String(err)
    try { devlog?.write('host.apply.failed', { message }) } catch {}
    try { console.error(`[${ENTRY_ID}] host apply failed, plugin stays inactive:`, message) } catch {}
  }
}
