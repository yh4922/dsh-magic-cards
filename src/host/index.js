/*
 * @Description: DSH 魔法卡片宿主入口：准备数据目录与开发日志，装配存储、数据源注册表、历史、调度器、实时通道与 HTTP 接口
 * @Author: Yohann
 * @Date: 2026-12-24 15:00:00
 * @FilePath: /src/host/index.js
 */
import { createAuthz } from './authz.js'
import { createCardService } from './cards.js'
import { createDevLog } from './devlog.js'
import { killAllChildren } from './exec.js'
import { createHistory } from './history.js'
import { ENTRY_ID, PKG_NAME, readPackageVersion } from './meta.js'
import { ensureDataDirs, resolvePaths } from './paths.js'
import { registerRealtime } from './realtime.js'
import { startSelfTest } from './selftest.js'
import { createRegistry } from './registry.js'
import { registerRoutes } from './routes.js'
import { createScheduler } from './scheduler.js'
import { resetSystemState } from './sources/system.js'
import { createCardStore } from './store.js'

export const name = ENTRY_ID
// 硬依赖只有 webServer：看板的全部数据都经由宿主 HTTP 接口提供
export const inject = ['webServer']

/**
 * 启动实时通道。ws 包用动态加载：加载不到时只是没有实时推送（页面退回轮询），其余功能照常。
 * @param {any} ctx
 * @param {{ scheduler: object, cards: object, devlog: { write: Function } }} deps
 * @returns {() => void} 清理函数；加载还没完成就被调用时，加载完成后不再启动
 */
function startRealtime (ctx, { scheduler, cards, devlog }) {
  let disposed = false
  let stop = null
  import('ws').then(mod => {
    if (disposed) return
    const WebSocketServer = mod.WebSocketServer ?? mod.default?.WebSocketServer ?? mod.default?.Server
    stop = registerRealtime(ctx, { WebSocketServer, scheduler, cards, devlog }).dispose
  }).catch(err => {
    if (disposed) return
    devlog.write('realtime.unavailable', { message: err?.message || String(err) })
  })
  return () => {
    disposed = true
    try { stop?.() } catch {}
    stop = null
  }
}

/**
 * 插件入口。整体包在 try/catch 里：出错只记录并降级为不注册，绝不把异常抛给宿主。
 * 宿主端文件变动会触发热加载，apply 可能被反复调用，所以每个带定时器、子进程、套接字的模块都经 ctx.effect 清理。
 * @param {any} ctx 已注入 webServer 的上下文
 * @param {Record<string, unknown>} [config] cordis.patch.yml 中的 config
 */
export function apply (ctx, config) {
  let devlog
  let scheduler
  try {
    const paths = resolvePaths()
    let dataDirError = null
    try { ensureDataDirs() } catch (err) { dataDirError = err?.message || String(err) }
    devlog = createDevLog(paths.devLogFile)

    const version = readPackageVersion()
    const store = createCardStore({ file: paths.cardsFile, devlog })
    const loaded = store.load()

    const registry = createRegistry()
    const history = createHistory({ file: paths.historyFile, devlog })
    const historyLoaded = history.load()
    scheduler = createScheduler({ registry, history, authz: createAuthz(), devlog, ctx, paths })
    // 业务层创建时会把现有卡片同步给调度器，并订阅后续变更
    const cards = createCardService({ store, devlog, scheduler })
    const rt = { version, paths, devlog, dataDirError, config: config ?? {}, store, cards, registry, history, scheduler }

    ctx.effect(() => registerRoutes(ctx, rt), 'magic-cards: routes')
    // 宿主没有升级路由时不启动：同步判断，结果记在 host.apply 里
    const upgradable = typeof ctx.webServer?.registerUpgrade === 'function'
    if (upgradable) ctx.effect(() => startRealtime(ctx, { scheduler, cards, devlog }), 'magic-cards: realtime')
    ctx.effect(() => () => {
      scheduler.dispose()
      // 数据源起的子进程与进程级采样状态不随模块实例消失，要显式清掉
      killAllChildren()
      resetSystemState()
    }, 'magic-cards: scheduler')
    ctx.effect(() => history.start(), 'magic-cards: history')
    // 开发期自检：数据目录里有新的触发文件才会跑，平时什么都不做
    ctx.effect(() => startSelfTest({ registry, devlog, ctx, paths }), 'magic-cards: selftest')
    // 卸载时同步把还在合并窗口里的改动写完：热加载的新实例紧接着就会读文件，异步落盘来不及。
    // flushSync 不抛错，失败原因已由存储层记入 dev.log
    ctx.effect(() => () => { store.flushSync() }, 'magic-cards: store')
    ctx.effect(() => () => { devlog.write('host.dispose', { pid: process.pid }) }, 'magic-cards: lifecycle')

    devlog.write('host.apply', {
      name: PKG_NAME,
      version,
      node: process.version,
      pid: process.pid,
      dataDir: paths.dataDir,
      dataDirError,
      cards: loaded.count,
      corruptBackup: loaded.corrupt,
      history: historyLoaded,
      tasks: scheduler.stats().tasks,
      realtime: upgradable ? 'starting' : 'unsupported'
    })
  } catch (err) {
    const message = err?.stack || err?.message || String(err)
    // 装配到一半失败时，已经建好的调度器没人清理，定时器会一直留着
    try { scheduler?.dispose() } catch {}
    try { devlog?.write('host.apply.failed', { message }) } catch {}
    try { console.error(`[${ENTRY_ID}] host apply failed, plugin stays inactive:`, message) } catch {}
  }
}
