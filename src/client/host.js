/*
 * @Description: 宿主服务桥：把页面端 ctx 上的 uiWorkspace / layout / sessions / workspaces / sidebarRight 包成带降级的函数交给看板与右侧栏面板；「拿到会话接口的结果后怎么导航」「链接在哪儿打开」是纯函数
 * @Author: Yohann
 * @Date: 2026-12-24 18:40:00
 * @FilePath: /src/client/host.js
 */

/** 侧栏条目 id 与主区页面 key 必须一致：宿主按条目 id 选中同名的主区页面 */
export const PANEL_ID = 'magic-cards'

/** 右侧栏页签类型的标识：页签正文按它注册到 sidebar.right.pane.tab，全局唯一，所以带上包名 */
export const TAB_ID = 'dsh-magic-cards'
/** 右侧栏页签的种类：sidebarRight.openTab 认的是它 */
export const TAB_KIND = 'magic-cards'

/** 刷新会话列表最多等这么久：它只是为了让刚建好的会话尽快出现在页面端，等不到也照常往下走 */
export const SYNC_TIMEOUT_MS = 1500

const text = value => (typeof value === 'string' ? value : '')

/**
 * 「打开链接」在哪儿打开（纯函数）。
 * 主区的看板里一律用系统浏览器 / 新窗口：右侧栏是跟着会话走的，为了用它的浏览器得先把看板切走，用户点一下链接看板就没了；
 * 右侧栏面板本来就在会话旁边，动作写明 target: 'sidebar' 时才交给宿主的右侧栏浏览器（打不开再退回新窗口）
 * @param {{ surface?: 'board' | 'panel', target?: unknown }} input surface 是点击发生在哪个界面，target 是动作里写的打开位置
 * @returns {'window' | 'sidebar'}
 */
export function linkOpenMode ({ surface, target } = {}) {
  return surface === 'panel' && target === 'sidebar' ? 'sidebar' : 'window'
}

/**
 * 安全读取服务：优先 ctx.get（可选依赖的正规读法），任何异常都视为不存在
 * @param {any} ctx
 * @param {string} name
 * @returns {any}
 */
export function safeGet (ctx, name) {
  try {
    if (typeof ctx?.get === 'function') return ctx.get(name) ?? undefined
  } catch {}
  return undefined
}

/**
 * 一个会话此刻能不能打开（纯函数）。判断口径与 DSH 自带的定时任务页一致（dsh-client-ui-schedule 的 sessionLinkState）：
 * 归档名单在工作区快照里；「在不在」只看会话快照的 ids——byId 里还留着本地的后备条目，不能拿来判断。
 * 冷会话（没有加载到内存里的）同样在 ids 里，照常能打开
 * @param {string} sessionId
 * @param {any} sessions sessions.list 的快照：{ ids, byId, phase }
 * @param {any} workspaces workspaces.list 的快照：{ archivedSessionIds, phase, state }
 * @returns {'available' | 'archived' | 'missing' | 'unknown'} unknown 表示快照读不到或还没加载完，判断不了
 */
export function sessionLinkState (sessionId, sessions, workspaces) {
  const loaded = (snapshot, key) => snapshot?.phase !== 'pending' && Array.isArray(snapshot?.[key])
  if (loaded(workspaces, 'archivedSessionIds') && workspaces.archivedSessionIds.includes(sessionId)) return 'archived'
  if (!loaded(sessions, 'ids')) return 'unknown'
  return sessions.ids.includes(sessionId) ? 'available' : 'missing'
}

/**
 * 往输入框填草稿时的选项。
 * 知道魔法卡片自己的工作区时直接替换（那里留下的草稿只会是上一次没发出去的建卡消息）；
 * 不知道时会落到用户当前的工作区，那里的草稿是用户自己写的，只能接在后面，不能冲掉
 * @param {string} draft
 * @param {{ workspaceId?: string | null, agentPreset?: string | null }} [target]
 * @returns {{ prompt: string, whenDraftExists: 'replace' | 'append', agentPreset?: string }}
 */
export function draftOptions (draft, { workspaceId, agentPreset } = {}) {
  const options = { prompt: draft, whenDraftExists: workspaceId ? 'replace' : 'append' }
  if (agentPreset) options.agentPreset = agentPreset
  return options
}

/**
 * 导航决策（纯函数）：会话接口返回之后，页面该按什么顺序做哪几件事。
 * 每一步标着它依赖的能力（needs）；soft 的步骤失败了不影响后面，其余步骤失败时由执行方关掉这项能力再重新决策
 * @param {{ sessionId?: string | null, sent?: boolean, draft?: string, cwd?: string, workspaceId?: string | null, agentPreset?: string | null }} result POST /sessions 的结果
 * @param {{ openSession?: boolean, startSession?: boolean, selectPanel?: boolean, workspaces?: boolean, refreshSessions?: boolean, clipboard?: boolean }} caps 各项能力当前是否可用
 * @returns {{ status: 'navigated' | 'stay' | 'manual' | 'failed', notice: string | null, steps: Array<{ do: 'sync' | 'open' | 'workspace' | 'draft' | 'conversation' | 'copy', needs: string, soft?: boolean, [key: string]: any }>, sessionId: string | null, draft: string, canOpen: boolean }}
 * status：navigated 已切到会话；stay 会话已在跑但跳不过去；manual 需要用户自己复制首条消息；failed 没有可发送的内容。
 * notice 是文案键
 */
export function planNavigation (result, caps = {}) {
  const sessionId = text(result?.sessionId) || null
  const draft = text(result?.draft)
  const canOpen = sessionId !== null && caps.openSession === true
  const base = { sessionId, draft, canOpen }
  const conversation = caps.selectPanel === true ? [{ do: 'conversation', needs: 'selectPanel', soft: true }] : []
  /** 先让页面端认识这个刚建好的会话，再打开它 */
  const open = () => [
    ...(caps.refreshSessions === true ? [{ do: 'sync', needs: 'refreshSessions', soft: true }] : []),
    { do: 'open', needs: 'openSession', sessionId }
  ]

  if (result?.sent === true) {
    if (canOpen) return { ...base, status: 'navigated', notice: null, steps: [...open(), ...conversation] }
    // 首条消息已经发出，只是跳不过去：没有需要用户补发的内容
    return { ...base, status: 'stay', notice: 'navSentNoOpen', steps: [] }
  }

  if (draft.trim() === '') return { ...base, status: 'failed', notice: 'navNoDraft', steps: [] }

  if (caps.startSession === true) {
    const workspaceId = text(result?.workspaceId) || null
    const cwd = text(result?.cwd)
    const steps = []
    // 宿主建好了会话但没发出去：先切到它所在的工作区，接下来填草稿才会落在同一个工作区的空白会话上
    if (canOpen) steps.push(...open())
    if (workspaceId === null && cwd !== '' && caps.workspaces === true) steps.push({ do: 'workspace', needs: 'workspaces', soft: true, path: cwd })
    steps.push({ do: 'draft', needs: 'startSession', text: draft, workspaceId, agentPreset: text(result?.agentPreset) || null })
    return { ...base, status: 'navigated', notice: 'navDraftFilled', steps: [...steps, ...conversation] }
  }

  if (canOpen && caps.clipboard === true) {
    // 填不了草稿：把首条消息放进剪贴板，再打开会话。先复制后跳转，复制失败时人还在看板上，能看到兜底的文本
    return { ...base, status: 'navigated', notice: 'navDraftCopied', steps: [{ do: 'copy', needs: 'clipboard', text: draft }, ...open(), ...conversation] }
  }

  return { ...base, status: 'manual', notice: canOpen ? 'navManual' : 'navManualNoSession', steps: [] }
}

/** 浏览器的剪贴板；不在浏览器里或被禁用时为 null */
function browserClipboard () {
  try {
    return typeof navigator !== 'undefined' && navigator.clipboard ? navigator.clipboard : null
  } catch {
    return null
  }
}

/**
 * 列出一个对象上的方法名（含原型链，最多 60 个），开发期探测用
 * @param {any} target
 * @returns {string[] | null} 对象不存在时为 null
 */
export function methodNames (target) {
  if (target === null || (typeof target !== 'object' && typeof target !== 'function')) return null
  const names = new Set()
  try {
    for (let node = target, depth = 0; node && node !== Object.prototype && depth < 6; node = Object.getPrototypeOf(node), depth++) {
      for (const key of Object.getOwnPropertyNames(node)) {
        if (key === 'constructor') continue
        // 逐个读：某个属性是会抛错的 getter 时只跳过它自己
        try { if (typeof target[key] === 'function') names.add(key) } catch {}
      }
    }
  } catch {}
  return [...names].sort().slice(0, 60)
}

/**
 * 创建宿主服务桥。每次调用都现取服务（ctx.get）：服务晚于本插件就绪、或中途被替换，都以调用那一刻为准。
 * 所有函数都自己消化异常并返回是否成功，宿主服务缺失或抛错时页面只是少一项能力
 * @param {{ getCtx: () => any, env?: { clipboard?: { writeText: (text: string) => Promise<unknown> } | null, syncTimeoutMs?: number } }} options
 * env.clipboard 缺省用浏览器的剪贴板，传 null 表示没有
 */
export function createHostBridge ({ getCtx, env = {} }) {
  const clipboard = () => (env.clipboard !== undefined ? env.clipboard : browserClipboard())
  const syncTimeoutMs = env.syncTimeoutMs ?? SYNC_TIMEOUT_MS

  /** 取一个带指定方法的服务；没有就返回 null */
  function serviceWith (name, method) {
    let ctx = null
    try { ctx = getCtx() } catch {}
    const service = safeGet(ctx, name)
    try {
      return service && typeof service[method] === 'function' ? service : null
    } catch {
      return null
    }
  }

  const report = (what, err) => {
    try { console.warn(`[magic-cards] host ${what} failed:`, err) } catch {}
  }

  /**
   * 各项能力此刻是否可用
   * @returns {{ openSession: boolean, startSession: boolean, selectPanel: boolean, workspaces: boolean, refreshSessions: boolean, clipboard: boolean }}
   */
  function capabilities () {
    let canCopy = false
    try { canCopy = typeof clipboard()?.writeText === 'function' } catch {}
    return {
      openSession: serviceWith('uiWorkspace', 'openSession') !== null,
      startSession: serviceWith('uiWorkspace', 'startSession') !== null,
      selectPanel: serviceWith('layout', 'selectPanel') !== null,
      workspaces: serviceWith('workspaces', 'create') !== null,
      refreshSessions: serviceWith('sessions', 'refresh') !== null,
      clipboard: canCopy
    }
  }

  /**
   * 打开并显示一个已有的会话
   * @param {string} sessionId
   * @returns {boolean}
   */
  function openSession (sessionId) {
    const service = serviceWith('uiWorkspace', 'openSession')
    if (!service || typeof sessionId !== 'string' || sessionId === '') return false
    try {
      service.openSession(sessionId)
      return true
    } catch (err) {
      report('openSession', err)
      return false
    }
  }

  /**
   * 打开一个空白会话并把内容填进输入框（不发送）
   * @param {string} draft
   * @param {{ workspaceId?: string | null, agentPreset?: string | null }} [target] workspaceId 缺省由宿主沿用当前或最近的工作区
   * @returns {boolean}
   */
  function startDraftSession (draft, target = {}) {
    const service = serviceWith('uiWorkspace', 'startSession')
    if (!service || typeof draft !== 'string' || draft === '') return false
    try {
      service.startSession(target.workspaceId || undefined, draftOptions(draft, target))
      return true
    } catch (err) {
      report('startSession', err)
      return false
    }
  }

  /** 主区切到某个面板；null 表示回到会话 */
  function selectPanel (panelId) {
    const service = serviceWith('layout', 'selectPanel')
    if (!service) return false
    try {
      service.selectPanel(panelId)
      return true
    } catch (err) {
      report('selectPanel', err)
      return false
    }
  }

  /**
   * 把一个目录解析成工作区 id（宿主对已登记的目录原样返回，不会重复创建）
   * @param {string} path
   * @returns {Promise<string | null>}
   */
  async function resolveWorkspace (path) {
    const service = serviceWith('workspaces', 'create')
    if (!service || typeof path !== 'string' || path === '') return null
    try {
      const view = await service.create({ path })
      return text(view?.workspaceId) || null
    } catch (err) {
      report('workspaces.create', err)
      return null
    }
  }

  /**
   * 让页面端的会话列表跟上宿主（宿主刚建的会话可能还没同步过来）。等不到就放弃，不拖住导航
   * @returns {Promise<boolean>}
   */
  async function syncSessions () {
    const service = serviceWith('sessions', 'refresh')
    if (!service) return false
    let timer = null
    try {
      const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(false), syncTimeoutMs) })
      return await Promise.race([Promise.resolve(service.refresh()).then(() => true), timeout])
    } catch (err) {
      report('sessions.refresh', err)
      return false
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }

  /**
   * 读一个服务的 list 快照。只读，不会激活或恢复任何会话
   * @param {'sessions' | 'workspaces'} name
   * @returns {any} 服务不存在、没有快照或抛错时为 null
   */
  function listSnapshot (name) {
    try { return safeGet(getCtx(), name)?.list?.getSnapshot?.() ?? null } catch { return null }
  }

  /**
   * 打开会话之前看它还在不在。列表里没有时先同步一次再判断：宿主刚建的会话可能还没推到页面上
   * @param {string} sessionId
   * @returns {Promise<ReturnType<typeof sessionLinkState>>}
   */
  async function sessionState (sessionId) {
    const read = () => sessionLinkState(sessionId, listSnapshot('sessions'), listSnapshot('workspaces'))
    const state = read()
    if (state !== 'missing') return state
    await syncSessions()
    return read()
  }

  /**
   * 复制一段文字到剪贴板
   * @param {string} value
   * @returns {Promise<boolean>}
   */
  async function copyText (value) {
    try {
      const target = clipboard()
      if (typeof target?.writeText !== 'function' || typeof value !== 'string' || value === '') return false
      await target.writeText(value)
      return true
    } catch {
      return false
    }
  }

  /**
   * 在宿主右侧栏的浏览器页签里打开一个地址（sidebarRight.openTab('browser', { params: { url } })）。
   * 只从右侧栏面板里调用（那里一定有会话在屏幕上）。宿主没有这个服务、没有浏览器页签或抛错时返回 false，由调用方退回新窗口打开
   * @param {string} url 已确认是 http / https 的地址
   * @returns {boolean} 是否交给了右侧栏
   */
  function openInSidebar (url) {
    if (typeof url !== 'string' || url === '') return false
    const service = serviceWith('sidebarRight', 'openTab')
    if (!service) return false
    try {
      service.openTab('browser', { params: { url } })
      return true
    } catch (err) {
      report('sidebarRight.openTab', err)
      return false
    }
  }

  /**
   * 打开（或聚焦）右侧栏里的「魔法卡片」页签。会话顶栏的按钮点的就是它
   * @returns {boolean} 宿主没有右侧栏服务、页签类型没注册上或抛错时为 false
   */
  function openPanelTab () {
    const service = serviceWith('sidebarRight', 'openTab')
    if (!service) return false
    try {
      service.openTab(TAB_KIND)
      return true
    } catch (err) {
      report('sidebarRight.openTab', err)
      return false
    }
  }

  /**
   * 依次执行一组导航步骤
   * @param {ReturnType<typeof planNavigation>['steps']} steps
   * @returns {Promise<string | null>} 全部完成返回 null；否则返回失败的那一步所依赖的能力名
   */
  async function runSteps (steps) {
    let workspaceId = null
    for (const step of steps) {
      let ok = false
      if (step.do === 'sync') ok = await syncSessions()
      else if (step.do === 'open') ok = openSession(step.sessionId)
      else if (step.do === 'workspace') ok = (workspaceId = await resolveWorkspace(step.path)) !== null
      else if (step.do === 'draft') ok = startDraftSession(step.text, { workspaceId: step.workspaceId ?? workspaceId, agentPreset: step.agentPreset })
      else if (step.do === 'conversation') ok = selectPanel(null)
      else if (step.do === 'copy') ok = await copyText(step.text)
      if (!ok && step.soft !== true) return step.needs
    }
    return null
  }

  /**
   * 按会话接口的结果导航。某一步失败时关掉对应的能力重新决策，直到走通或退到「请手动复制」
   * @param {Parameters<typeof planNavigation>[0]} result
   * @returns {Promise<ReturnType<typeof planNavigation>>} 最终生效的那次决策
   */
  async function navigate (result) {
    let caps = capabilities()
    // 每失败一次就少一项能力，最多 6 轮必然收敛；多留两轮只是保险
    for (let round = 0; round < 8; round++) {
      const plan = planNavigation(result, caps)
      const failed = await runSteps(plan.steps)
      if (failed === null) return plan
      caps = { ...caps, [failed]: false }
    }
    return planNavigation(result, {})
  }

  /**
   * 开发期探测：依赖的宿主服务在不在、方法在不在。只读属性，不调用任何方法
   * @returns {Record<string, unknown>}
   */
  function describe () {
    let ctx = null
    try { ctx = getCtx() } catch {}
    const typeOf = (name, method) => {
      try {
        const service = safeGet(ctx, name)
        return service ? typeof service[method] : null
      } catch {
        return null
      }
    }
    const pick = (name, methods) => (safeGet(ctx, name) ? Object.fromEntries(methods.map(method => [method, typeOf(name, method)])) : null)
    return {
      bound: ctx !== null && ctx !== undefined,
      uiWorkspace: pick('uiWorkspace', ['openSession', 'startSession', 'openWorkspace', 'connectWorkspace']),
      layout: pick('layout', ['selectPanel', 'beginNavigation']),
      workspaces: pick('workspaces', ['create']),
      sessions: methodNames(safeGet(ctx, 'sessions')),
      sidebarRight: pick('sidebarRight', ['openTab', 'openResource']),
      sidebarRightTabs: pick('sidebarRightTabs', ['register', 'get']),
      capabilities: capabilities()
    }
  }

  return {
    capabilities,
    openSession,
    startDraftSession,
    /** 主区切回魔法卡片看板 */
    showBoard: () => selectPanel(PANEL_ID),
    /** 主区切回会话 */
    showConversation: () => selectPanel(null),
    resolveWorkspace,
    syncSessions,
    sessionState,
    copyText,
    openInSidebar,
    openPanelTab,
    navigate,
    describe
  }
}

/** 入口 apply(ctx) 绑定进来的上下文；插件卸载时清空 */
let boundCtx = null

/**
 * 把页面端上下文交给服务桥（在入口的 ctx.effect 里调用）。
 * 主区槽位只给组件一组标准 Hook，拿不到 ctx，所以和文案服务（bindLocale）一样放在模块级：
 * 看板本来就是单例页面，绑定随插件卸载一起解除
 * @param {any} ctx
 * @returns {() => void} 解除绑定
 */
export function bindHost (ctx) {
  boundCtx = ctx ?? null
  return () => {
    if (boundCtx === ctx) boundCtx = null
  }
}

/** 页面使用的服务桥单例 */
export const hostBridge = createHostBridge({ getCtx: () => boundCtx })

export const { openSession, startDraftSession, showBoard, showConversation } = hostBridge
