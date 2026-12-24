/*
 * @Description: 开发期探测：宿主打开诊断开关时，把客户端运行环境信息上报到宿主 dev.log；开关没开（或读不到）时什么都不做。任何失败都不影响页面
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/probe.js
 */
import { version as reactVersion } from 'react'
import { getHealth, request } from './api.js'
import { hostBridge, safeGet } from './host.js'
import { hostStreamBaseUrl, liveUrl } from './live.js'
import { notifyStore } from './notify.js'
import { boardStore } from './store.js'

export { safeGet }

/** 应用级连接最多等这么久出结果，到点还没连上就按当时的状态上报 */
const M6_PROBE_TIMEOUT_MS = 5000
/** 槽位是异步注入的：宿主的界面还没搭好时回调会晚一些才来，最多等这么久再按当时的状态上报 */
const M8_PROBE_DELAY_MS = 3000

/** 这次页面加载里问到的诊断开关：Promise<宿主的健康信息 | null>，null 表示没开 */
let gate = null

/**
 * 宿主有没有打开诊断。只有 GET /health 明确返回 diagnostics: true 才算开；字段缺失、读取失败都按没开。
 * 没开的时候，页面除了这一次读取之外不发任何探测请求、不上报任何东西
 * @param {{ fresh?: boolean }} [options] fresh 为真时重新问一次（插件每次加载时），否则沿用这次加载里问到的结果
 * @returns {Promise<object | null>} 开着时是宿主的健康信息，没开是 null；不会拒绝
 */
export function diagnostics ({ fresh = false } = {}) {
  if (gate === null || fresh) {
    try {
      gate = getHealth().then(health => (health !== null && typeof health === 'object' && health.diagnostics === true ? health : null), () => null)
    } catch {
      gate = Promise.resolve(null)
    }
  }
  return gate
}

/**
 * 诊断开着才执行
 * @param {(health: object) => void} run
 * @param {{ fresh?: boolean }} [options]
 */
function whenOn (run, options) {
  diagnostics(options).then(health => {
    if (!health) return
    try { run(health) } catch {}
  })
}

/**
 * 尽力枚举 ctx 上能看到的服务名（最多 80 个）
 * @param {any} ctx
 * @returns {string[]}
 */
function listCtxKeys (ctx) {
  const keys = new Set()
  try { for (const key in ctx) keys.add(key) } catch {}
  try { for (const key of Object.keys(ctx)) keys.add(key) } catch {}
  try {
    const props = ctx?.reflect?.props
    if (props && typeof props === 'object') for (const key of Object.keys(props)) keys.add(key)
  } catch {}
  return [...keys].filter(key => typeof key === 'string').slice(0, 80)
}

/**
 * 发送一条探测记录（不等待、不抛错）
 * @param {Record<string, unknown>} payload
 */
function hello (payload) {
  try {
    request('/dev/client-hello', { body: payload }).catch(() => {})
  } catch {}
}

/**
 * 客户端 apply 成功注册槽位后上报一次（诊断开着才报）
 * @param {any} ctx
 * @param {string[]} slots 已注册的槽位名
 */
export function reportClientApply (ctx, slots) {
  whenOn(() => {
    hello({
      event: 'client.apply',
      slots,
      clientVersion: typeof __MCX_VERSION__ === 'string' ? __MCX_VERSION__ : null,
      reactVersion: reactVersion ?? null,
      ctxKeys: listCtxKeys(ctx),
      hasUiWorkspace: !!safeGet(ctx, 'uiWorkspace'),
      hasLayout: !!safeGet(ctx, 'layout'),
      hasSidebarRight: !!safeGet(ctx, 'sidebarRight'),
      hasSidebarRightTabs: !!safeGet(ctx, 'sidebarRightTabs'),
      hasSessions: !!safeGet(ctx, 'sessions')
    })
    // 会话导航依赖的宿主服务与方法是否齐全：只读属性做判断，不创建会话、不切换面板
    hello({ event: 'probe.host', ...hostBridge.describe() })
    // 页面端每次（热）加载都探测一次卡片接口：不必等用户打开看板，就能从 dev.log 确认真实宿主里路由是否可用
    request('/cards').then(
      data => hello({ event: 'probe.cards', ok: true, count: Array.isArray(data?.list) ? data.list.length : null }),
      err => hello({ event: 'probe.cards', ok: false, status: err?.status ?? null, code: err?.code ?? null, message: String(err?.message ?? err).slice(0, 200) })
    )
    request('/stats').then(
      data => hello({ event: 'probe.stats', ok: true, stats: data }),
      err => hello({ event: 'probe.stats', ok: false, status: err?.status ?? null, code: err?.code ?? null, message: String(err?.message ?? err).slice(0, 200) })
    )
    // 顺带让宿主检查一次开发期自检文件；接口不存在或失败都无所谓
    request('/dev/selftest', { body: {} }).catch(() => {})
  }, { fresh: true })
}

/**
 * 上报角标槽位是否注册成功、应用级的实时连接是否建立（事件名 probe.m6）。
 * 宿主对 WebSocket 升级的鉴权只有在真实环境里才能确认：等连接连上（或确定连不上、或超时）后报一次，
 * 用的就是页面真正在用的那条连接，不再另开一条探测连接
 * @param {{ badge: string, live: string }} flags 入口记下的结果；角标槽位是异步注入的，上报时读到的是当时的值
 * @param {{ store?: { getState: Function, subscribe: Function }, notify?: { getState: Function }, timeoutMs?: number, enabled?: boolean }} [parts] 测试时替换；
 * enabled 给了布尔值就不去问宿主（true 立即开始观察，false 什么都不做），缺省按宿主的诊断开关
 * @returns {() => void} 取消还没发出的上报
 */
export function watchM6 (flags, { enabled, ...parts } = {}) {
  if (enabled === true) return observeM6(flags, parts)
  if (enabled === false) return () => {}
  let cancelled = false
  let cancel = () => {}
  whenOn(() => { if (!cancelled) cancel = observeM6(flags, parts) })
  return () => {
    cancelled = true
    cancel()
  }
}

/** watchM6 的本体：诊断开着之后才会走到这里 */
function observeM6 (flags, { store = boardStore, notify = notifyStore, timeoutMs = M6_PROBE_TIMEOUT_MS } = {}) {
  let done = false
  let timer = null
  let off = () => {}
  const finish = () => {
    if (done) return
    done = true
    if (timer !== null) clearTimeout(timer)
    try { off() } catch {}
    try {
      const live = store.getState().live
      const state = notify.getState()
      hello({
        event: 'probe.m6',
        badgeSlot: flags?.badge ?? null,
        appLive: flags?.live ?? null,
        liveStatus: live?.status ?? null,
        connected: live?.status === 'connected',
        clientId: live?.clientId ?? null,
        via: hostStreamBaseUrl() ? 'streamBaseUrl' : 'location',
        url: liveUrl(),
        // 只报数量与状态，不报通知的内容
        notify: { status: state?.status ?? null, unread: state?.unread ?? null, count: Array.isArray(state?.list) ? state.list.length : null }
      })
    } catch {}
  }
  /** 有结论了：确定连不上，或者已经连上并收到了宿主的 hello 帧（带来 clientId） */
  const settled = () => {
    const live = store.getState().live
    return live?.status === 'offline' || (live?.status === 'connected' && typeof live.clientId === 'string')
  }
  try {
    if (settled()) {
      finish()
    } else {
      off = store.subscribe(() => { if (settled()) finish() })
      timer = setTimeout(finish, timeoutMs)
    }
  } catch {
    finish()
  }
  return () => {
    done = true
    if (timer !== null) clearTimeout(timer)
    try { off() } catch {}
  }
}

/**
 * 上报会话顶栏按钮、右侧栏页签（类型与正文）、设置分区（及其导航图标）是否注册成功（事件名 probe.m8）。
 * 这几个槽位和服务的契约只有在真实宿主里才能确认，dev.log 里的这条记录就是依据
 * @param {{ header: string, tabType: string, tabBody: string, settings: string, settingsIcon: string }} flags 入口记下的结果：pending / registered / failed。
 * 槽位是异步注入的，上报时读到的是当时的值
 * @param {{ enabled?: boolean, delayMs?: number }} [options] enabled 给了布尔值就不去问宿主（true 立即开始，false 什么都不做），缺省按宿主的诊断开关
 * @returns {() => void} 取消还没发出的上报
 */
export function watchM8 (flags, { enabled, delayMs = M8_PROBE_DELAY_MS } = {}) {
  let cancelled = false
  let timer = null
  const report = () => {
    timer = null
    if (cancelled) return
    const read = key => (typeof flags?.[key] === 'string' ? flags[key] : null)
    const state = { headerSlot: read('header'), tabType: read('tabType'), tabSlot: read('tabBody'), settingsSlot: read('settings'), settingsIconSlot: read('settingsIcon') }
    let sidebarRight = null
    try { sidebarRight = hostBridge.describe().sidebarRight } catch {}
    hello({
      event: 'probe.m8',
      ...state,
      // 图标是锦上添花，不算在「三者是否注册成功」里
      ok: state.headerSlot === 'registered' && state.tabType === 'registered' && state.tabSlot === 'registered' && state.settingsSlot === 'registered',
      // 顶栏按钮靠它打开页签：只报方法在不在，不调用
      sidebarRight
    })
  }
  const begin = () => {
    if (cancelled) return
    let settled = false
    try { settled = Object.values(flags ?? {}).every(value => value !== 'pending') } catch {}
    // 都有结论了就不必等
    if (settled) report()
    else timer = setTimeout(report, delayMs)
  }
  if (enabled === true) begin()
  else if (enabled !== false) whenOn(begin)
  return () => {
    cancelled = true
    if (timer !== null) clearTimeout(timer)
  }
}

/**
 * 看板挂载后上报一次宿主的健康信息（诊断开着才报）
 */
export function reportBoardMounted () {
  whenOn(health => hello({ event: 'board.mounted', health }))
}

/**
 * 卡片列表加载结束后上报一次（诊断开着才报）：真实宿主里的接口是否可用只能靠这条记录确认
 * @param {{ status?: string, list?: unknown[], error?: any }} state 看板仓库的当前状态
 */
export function reportCardsLoaded (state) {
  whenOn(() => {
    const error = state?.error
    hello({
      event: 'cards.loaded',
      status: state?.status ?? null,
      count: Array.isArray(state?.list) ? state.list.length : null,
      error: error ? { code: error.code ?? null, status: error.status ?? null, message: String(error.message ?? error).slice(0, 200) } : null
    })
  })
}
