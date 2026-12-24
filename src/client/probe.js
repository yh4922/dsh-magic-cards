/*
 * @Description: 开发期探测：把客户端运行环境信息上报到宿主 dev.log，任何失败都不影响页面
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/probe.js
 */
import { version as reactVersion } from 'react'
import { request } from './api.js'
import { hostBridge, safeGet } from './host.js'
import { hostStreamBaseUrl, liveUrl } from './live.js'

export { safeGet }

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
 * 客户端 apply 成功注册槽位后上报一次
 * @param {any} ctx
 * @param {string[]} slots 已注册的槽位名
 */
export function reportClientApply (ctx, slots) {
  try {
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
    probeRealtime()
  } catch {}
}

/**
 * 探测实时通道：连上并收到 hello 帧即算可用，随后立刻断开。
 * 宿主对 WebSocket 升级的鉴权只有在真实环境里才能确认，所以放在加载时自动做一次。
 */
function probeRealtime () {
  try {
    if (typeof WebSocket !== 'function') return
    const url = liveUrl()
    if (!url) return
    const via = hostStreamBaseUrl() ? 'streamBaseUrl' : 'location'
    const socket = new WebSocket(url)
    let done = false
    const finish = payload => {
      if (done) return
      done = true
      clearTimeout(timer)
      hello({ event: 'probe.ws', via, ...payload })
      try { socket.close() } catch {}
    }
    const timer = setTimeout(() => finish({ ok: false, message: '5 秒内没有收到 hello 帧' }), 5000)
    socket.onmessage = event => {
      let frame = null
      try { frame = JSON.parse(String(event.data)) } catch {}
      if (frame?.type === 'hello') finish({ ok: true, clientId: frame.clientId ?? null })
    }
    socket.onerror = () => finish({ ok: false, message: '连接出错' })
    socket.onclose = event => finish({ ok: false, message: `连接被关闭 code=${event?.code ?? ''}` })
  } catch {}
}

/**
 * 看板挂载并拿到健康检查结果后上报一次
 * @param {unknown} health
 */
export function reportBoardMounted (health) {
  hello({ event: 'board.mounted', health })
}

/**
 * 卡片列表加载结束后上报一次：真实宿主里的接口是否可用只能靠这条记录确认
 * @param {{ status?: string, list?: unknown[], error?: any }} state 看板仓库的当前状态
 */
export function reportCardsLoaded (state) {
  try {
    const error = state?.error
    hello({
      event: 'cards.loaded',
      status: state?.status ?? null,
      count: Array.isArray(state?.list) ? state.list.length : null,
      error: error ? { code: error.code ?? null, status: error.status ?? null, message: String(error.message ?? error).slice(0, 200) } : null
    })
  } catch {}
}
