/*
 * @Description: DSH 魔法卡片宿主入口：准备数据目录与开发日志，装配存储、数据源注册表、历史、调度器、实时通道、HTTP 接口，以及 AI 建卡用的 skill、工具与会话发起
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
import { createSessionLauncher } from './sessions.js'
import { registerSkill } from './skill.js'
import { resetSystemState } from './sources/system.js'
import { createCardStore } from './store.js'
import { createTools, registerTools } from './tools.js'

export const name = ENTRY_ID
// 硬依赖只有 webServer：看板的全部数据都经由宿主 HTTP 接口提供
export const inject = ['webServer']

/** AI 建卡用到的宿主服务，全部可选：缺哪个就少哪项功能，插件照常启动。host.apply 里记下各自在不在 */
const OPTIONAL_SERVICES = ['skills', 'tools', 'sessionController', 'workspaceRegistry', 'agents', 'workingDirectory', 'systemPrompt']

/**
 * 某个可选服务就绪时挂载一项功能，服务消失或插件卸载时自动撤掉。
 * 优先用 ctx.inject：它不依赖插件之间的加载顺序，服务晚于本插件出现、或中途重载，都会重新挂载。
 * 没有 ctx.inject 的环境退回「现在有就挂」。服务不存在时什么都不做，由调用方在 host.apply 里如实记录。
 * @param {any} ctx
 * @param {string} service 服务名
 * @param {string} label 清理标签
 * @param {(sub: any) => (() => void)} setup 返回清理函数
 */
function mountOptional (ctx, service, label, setup) {
  if (typeof ctx.inject === 'function') {
    ctx.inject([service], sub => { sub.effect(() => setup(sub), label) })
    return
  }
  let present = false
  try { present = Boolean(ctx.get?.(service)) } catch {}
  if (present) ctx.effect(() => setup(ctx), label)
}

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

    // AI 建卡：工具定义与会话发起器现在就建好（HTTP 接口与自检都要用），向宿主注册则等对应的服务就绪
    const tools = createTools({ cards, scheduler })
    const m5 = { skill: null, toolScope: null }
    const sessions = createSessionLauncher({
      ctx,
      paths,
      cards,
      devlog,
      // 会话一建好就登记：它的 Agent 出现时按会话 id 就能认出来并挂上工具
      onSession: sessionId => m5.toolScope?.markSession(sessionId)
    })
    const rt = { version, paths, devlog, dataDirError, config: config ?? {}, store, cards, registry, history, scheduler, sessions }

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
    mountOptional(ctx, 'skills', 'magic-cards: skill', sub => {
      const skill = registerSkill(sub, { devlog })
      m5.skill = skill.ok ? { ok: true } : { ok: false, reason: skill.reason }
      return () => {
        skill.dispose()
        m5.skill = { ok: false, reason: '已卸载' }
      }
    })
    mountOptional(ctx, 'tools', 'magic-cards: tools', sub => {
      const scope = registerTools(sub, { tools, devlog, workspaceDir: paths.workspaceDir, scope: config?.toolScope === 'global' ? 'global' : 'session' })
      m5.toolScope = scope
      return () => {
        scope.dispose()
        if (m5.toolScope === scope) m5.toolScope = null
      }
    })
    // 开发期自检：数据目录里有新的触发文件才会跑，平时什么都不做
    // 除了加载时检查一次，页面端每次加载也会经接口再触发一次：宿主只在文件内容变化时才重载，不能指望靠重载来触发
    ctx.effect(() => {
      const offs = []
      const run = () => { offs.push(startSelfTest({ registry, devlog, ctx, paths, tools: () => tools, sessions: () => sessions })); return true }
      rt.runSelfTest = run
      run()
      return () => {
        rt.runSelfTest = null
        for (const off of offs.splice(0)) { try { off() } catch {} }
      }
    }, 'magic-cards: selftest')
    // 卸载时同步把还在合并窗口里的改动写完：热加载的新实例紧接着就会读文件，异步落盘来不及。
    // flushSync 不抛错，失败原因已由存储层记入 dev.log
    ctx.effect(() => () => { store.flushSync() }, 'magic-cards: store')
    ctx.effect(() => () => { devlog.write('host.dispose', { pid: process.pid }) }, 'magic-cards: lifecycle')

    const services = {}
    for (const service of OPTIONAL_SERVICES) {
      try { services[service] = Boolean(ctx.get?.(service)) } catch { services[service] = false }
    }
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
      realtime: upgradable ? 'starting' : 'unsupported',
      // 下面三项是这一刻的快照：服务在、但挂载晚于这条日志时记为 pending，结果另见 skill.registered / tools.registered
      skill: m5.skill ?? { ok: false, reason: services.skills ? 'pending' : '宿主未提供 skills 服务' },
      tools: m5.toolScope
        ? { count: m5.toolScope.count, scope: m5.toolScope.mode() }
        : { count: 0, scope: services.tools ? 'pending' : 'none' },
      services
    })
  } catch (err) {
    const message = err?.stack || err?.message || String(err)
    // 装配到一半失败时，已经建好的调度器没人清理，定时器会一直留着
    try { scheduler?.dispose() } catch {}
    try { devlog?.write('host.apply.failed', { message }) } catch {}
    try { console.error(`[${ENTRY_ID}] host apply failed, plugin stays inactive:`, message) } catch {}
  }
}
