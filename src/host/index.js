/*
 * @Description: DSH 魔法卡片宿主入口：准备数据目录与开发日志，装配存储、数据源注册表、历史、浏览器抓取后端、AI 刷新执行器、调度器、授权、密钥、动作、规则引擎、通知中心、实时通道、HTTP 接口，以及 AI 建卡用的 skill、工具与会话发起
 * @Author: Yohann
 * @Date: 2026-12-24 15:00:00
 * @FilePath: /src/host/index.js
 */
import { createActionRunner } from './actions/index.js'
import { createAiRunner } from './airun.js'
import { createAuthz } from './authz.js'
import { createCardService } from './cards.js'
import { createDesktopNotifier } from './desktop.js'
import { createDevLog } from './devlog.js'
import { createEgo } from './ego.js'
import { createEngine } from './engine.js'
import { killAllChildren } from './exec.js'
import { createHistory } from './history.js'
import { createCardHooks } from './hooks.js'
import { createMailer } from './mailer.js'
import { ENTRY_ID, PKG_NAME, readPackageVersion } from './meta.js'
import { createModelCatalog } from './models.js'
import { createNotifyCenter } from './notify.js'
import { ensureDataDirs, resolvePaths } from './paths.js'
import { createProjects } from './projects.js'
import { registerRealtime } from './realtime.js'
import { startSelfTest } from './selftest.js'
import { createRegistry } from './registry.js'
import { registerRoutes } from './routes.js'
import { createRuns } from './runs.js'
import { createScheduler } from './scheduler.js'
import { createSecrets } from './secrets.js'
import { createSessionProjects } from './sessionmap.js'
import { createSessionLauncher } from './sessions.js'
import { createSettings, diagnosticsState } from './settings.js'
import { registerSkill } from './skill.js'
import { resetSystemState } from './sources/system.js'
import { createCardStore } from './store.js'
import { createTools, registerTools } from './tools.js'

export const name = ENTRY_ID
// 硬依赖只有 webServer：看板的全部数据都经由宿主 HTTP 接口提供
export const inject = ['webServer']

/** 用到的宿主服务，全部可选：缺哪个就少哪项功能（没有 credentials 时密钥退回存本地文件），插件照常启动。host.apply 里记下各自在不在 */
const OPTIONAL_SERVICES = ['skills', 'tools', 'sessionController', 'workspaceRegistry', 'agents', 'agentPresets', 'agentDefaultModel', 'modelController', 'llm', 'workingDirectory', 'systemPrompt', 'credentials']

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
 * @param {{ scheduler: object, cards: object, notify?: object, devlog: { write: Function } }} deps
 * @returns {() => void} 清理函数；加载还没完成就被调用时，加载完成后不再启动
 */
function startRealtime (ctx, { scheduler, cards, notify, devlog }) {
  let disposed = false
  let stop = null
  import('ws').then(mod => {
    if (disposed) return
    const WebSocketServer = mod.WebSocketServer ?? mod.default?.WebSocketServer ?? mod.default?.Server
    stop = registerRealtime(ctx, { WebSocketServer, scheduler, cards, notify, devlog }).dispose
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
  let actions
  let ego
  let airun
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

    // 这几个模块各管一个小状态文件：启动时同步读入，卸载时同步落盘（见下面的 state effect）
    const settings = createSettings({ file: paths.settingsFile, devlog })
    settings.load()
    const secrets = createSecrets({ file: paths.secretsFile, devlog })
    const secretsLoaded = secrets.load()
    const authz = createAuthz({ file: paths.authzFile, devlog })
    const authzLoaded = authz.load()
    const runs = createRuns({ file: paths.runsFile, devlog })
    runs.load()
    // 单元测试会真的装配这个入口：测试进程里（node --test 会设 NODE_TEST_CONTEXT）绝不能弹系统通知
    const desktopOff = Boolean(process.env.NODE_TEST_CONTEXT) || process.env.MCX_DISABLE_DESKTOP === '1'
    const notify = createNotifyCenter({ file: paths.notificationsFile, devlog, settings, desktop: desktopOff ? undefined : createDesktopNotifier({ devlog }) })
    const notifyLoaded = notify.load()

    // 开发期诊断（页面加载探测、自检）是否开启：设置里打开，或数据目录下放一个 dev-diagnostics.on 文件
    const diagnostics = () => diagnosticsState(settings, paths.diagnosticsFlagFile)
    // 工具注册与 skill 的现状：对应的服务就绪后才填上。AI 刷新要靠它把后台会话排除在卡片工具之外，所以先建好
    const m5 = { skill: null, toolScope: null }
    // 单元测试会真的装配这个入口：测试进程里绝不能去查进程表、更不能碰用户的浏览器
    const egoOff = Boolean(process.env.NODE_TEST_CONTEXT) || process.env.MCX_DISABLE_EGO === '1'
    ego = createEgo({ settings, devlog, disabled: egoOff })
    airun = createAiRunner({
      ctx,
      settings,
      devlog,
      cwd: paths.aiRunDir,
      cacheFile: paths.aiCacheFile,
      // 配置里写 aiPreset: none 时后台 Agent 不挂任何预设，只用模型本身（只读限制照常生效）
      usePreset: config?.aiPreset !== 'none',
      // 后台会话带着抓取来的外部内容，绝不能拿到卡片工具。工具若是全局注册的，就靠执行器自己的只读限制挡住
      onSession: sessionId => m5.toolScope?.excludeSession(sessionId)
    })
    scheduler = createScheduler({ registry, history, authz, secrets, devlog, ctx, paths, services: { ego, airun } })
    // 动作执行器要用会话发起器，而后者装配得更晚，所以这里只给取值函数
    const late = { sessions: null }
    const mailer = createMailer({ settings, secrets })
    actions = createActionRunner({ authz, secrets, notify, settings, mailer, sessions: () => late.sessions, runs, devlog })
    const engine = createEngine({ file: paths.rulesStateFile, devlog, getCard: id => scheduler.cardOf(id), run: actions.run })
    engine.load()
    // 数据源每出一次结果：先记运行记录，被跳过的（待授权、缺密钥）不算结果，不送规则引擎
    scheduler.onResult(result => {
      runs.recordSource(result)
      if (result.skipped === undefined) engine.handleResult(result)
    })
    // 业务层创建时会把现有卡片同步给调度器，并订阅后续变更
    const cards = createCardService({ store, devlog, scheduler, authz, secrets, engine })
    const hooks = createCardHooks({ exists: id => store.has(id), authz, secrets, engine, runs, history, notify, devlog })
    cards.subscribe(hooks.handleChange)
    // 卡片文件损坏时这一轮是从空列表启动的，用户还可能把备份恢复回来：此时不能把密钥与授权当成孤儿清掉
    const sweepable = loaded.corrupt === null
    if (sweepable) hooks.sweep()

    // AI 建卡：工具定义与会话发起器现在就建好（HTTP 接口与自检都要用），向宿主注册则等对应的服务就绪
    // 在某个项目里发起的建卡会话记在这张表里，创建工具据此给新卡片关联项目
    const sessionProjects = createSessionProjects({ file: paths.sessionProjectsFile, devlog })
    sessionProjects.load()
    const tools = createTools({ cards, scheduler, sessionProjects })
    // 模型目录：给「新建卡片」「让 AI 修改」里的模型选择用，也负责把选中的模型记到新会话上。服务都是用到时现取
    const models = createModelCatalog({ ctx, devlog })
    const sessions = createSessionLauncher({
      ctx,
      paths,
      cards,
      devlog,
      models,
      // 会话一建好就登记：它的 Agent 出现时按会话 id 就能认出来并挂上工具
      onSession: sessionId => m5.toolScope?.markSession(sessionId),
      onProjectSession: (sessionId, projectId) => { sessionProjects.set(sessionId, projectId) },
      // 提问会话必须拿不到卡片工具。工具若是全局注册的就没法对单个会话关闭，此时抛错让它不自动发送
      onAskSession: sessionId => {
        if (m5.toolScope?.mode() === 'global') throw new Error('卡片工具为全局注册，无法对单个会话关闭')
        m5.toolScope?.excludeSession(sessionId)
      }
    })
    late.sessions = sessions
    const projects = createProjects({ ctx, workspaceDir: paths.workspaceDir, devlog })
    const rt = { version, paths, devlog, dataDirError, config: config ?? {}, store, cards, registry, history, scheduler, sessions, actions, authz, secrets, notify, settings, mailer, runs, ego, projects, models, diagnostics }

    ctx.effect(() => registerRoutes(ctx, rt), 'magic-cards: routes')
    // 宿主没有升级路由时不启动：同步判断，结果记在 host.apply 里
    const upgradable = typeof ctx.webServer?.registerUpgrade === 'function'
    if (upgradable) ctx.effect(() => startRealtime(ctx, { scheduler, cards, notify, devlog }), 'magic-cards: realtime')
    ctx.effect(() => () => {
      scheduler.dispose()
      // 放行还在排队的浏览器抓取与 AI 刷新，中止正在跑的后台 Agent；浏览器那边正在跑的进程由下面的 killAllChildren 收尾
      ego.dispose()
      airun.dispose()
      // 先停动作与规则，再清子进程：动作起的命令也在 killAllChildren 管的那张表里
      actions.dispose()
      engine.dispose()
      hooks.dispose()
      // 数据源起的子进程与进程级采样状态不随模块实例消失，要显式清掉
      killAllChildren()
      resetSystemState()
    }, 'magic-cards: scheduler')
    ctx.effect(() => history.start(), 'magic-cards: history')
    // 卸载时把节流中的状态同步写完：热加载的新实例紧接着就会读这些文件
    ctx.effect(() => () => {
      // 落盘之后随即关闭：旧实例里迟到的回调（还没结束的动作、定时器）不能再写这些文件，否则会盖掉新实例的改动
      for (const item of [settings, authz, runs, notify, engine, airun, secrets, sessionProjects]) { try { item.close() } catch {} }
    }, 'magic-cards: state')
    // 密钥优先存进 DSH 的 credentials 服务；服务就绪前（或宿主没有它）用数据目录下的 secrets.json
    mountOptional(ctx, 'credentials', 'magic-cards: secrets', sub => {
      let service
      try { service = sub.get?.('credentials') } catch {}
      return secrets.attachCredentials(service)
    })
    ctx.effect(() => secrets.on(change => {
      if (!change.reload) return
      // 密钥整体重新读入（刚接上 credentials 服务）：之前因「密钥未设置」停下的数据源重新执行，顺便清一遍孤儿数据
      scheduler.recheckSecrets()
      if (sweepable) hooks.sweep()
    }), 'magic-cards: secrets reload')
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
    // 用户在 DSH 里增删了模型或供应商：丢掉缓存的模型列表，下次打开对话框拿到的就是新的。监听挂不上只是多等一个缓存周期
    ctx.effect(() => {
      const offs = []
      for (const event of ['llm/models-updated', 'llm/adapters-updated']) {
        try {
          const off = ctx.on?.(event, () => { models.invalidate() })
          if (typeof off === 'function') offs.push(off)
        } catch {}
      }
      return () => {
        for (const off of offs.splice(0)) { try { off() } catch {} }
      }
    }, 'magic-cards: models')
    // 开发期自检：诊断开启、且数据目录里有新的触发文件才会跑，平时什么都不做
    // 除了加载时检查一次，页面端每次加载也会经接口再触发一次：宿主只在文件内容变化时才重载，不能指望靠重载来触发
    ctx.effect(() => {
      const offs = []
      const run = () => {
        if (!diagnostics().on) return false
        // 自检直接经注册表执行数据源，绕过授权与 AI 每日次数：触发文件在用户自己的数据目录里，写得了它的人本来就能做这些事
        offs.push(startSelfTest({ registry, devlog, ctx, paths, services: { ego, airun, bypassQuota: true }, tools: () => tools, sessions: () => sessions, actions: () => actions, secrets: () => secrets, models: () => models }))
        return true
      }
      rt.runSelfTest = run
      run()
      return () => {
        rt.runSelfTest = null
        for (const off of offs.splice(0)) { try { off() } catch {} }
      }
    }, 'magic-cards: selftest')
    // 卸载时同步把还在合并窗口里的改动写完：热加载的新实例紧接着就会读文件，异步落盘来不及。
    // close 先做一次不抛错的同步落盘（失败原因已由存储层记入 dev.log），之后旧实例不再写这个文件
    ctx.effect(() => () => { store.close() }, 'magic-cards: store')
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
      diagnostics: diagnostics(),
      history: historyLoaded,
      tasks: scheduler.stats().tasks,
      // 密钥后端此刻的状态：credentials 服务稍后接上时另有一条 secrets.backend 日志
      secrets: secretsLoaded,
      authz: authzLoaded,
      notifications: notifyLoaded,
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
    try { actions?.dispose() } catch {}
    try { ego?.dispose() } catch {}
    try { airun?.dispose() } catch {}
    try { devlog?.write('host.apply.failed', { message }) } catch {}
    try { console.error(`[${ENTRY_ID}] host apply failed, plugin stays inactive:`, message) } catch {}
  }
}
