/*
 * @Description: 开发期探测：把客户端运行环境信息上报到宿主 dev.log，任何失败都不影响页面
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/probe.js
 */
import { version as reactVersion } from 'react'
import { request } from './api.js'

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
  } catch {}
}

/**
 * 看板挂载并拿到健康检查结果后上报一次
 * @param {unknown} health
 */
export function reportBoardMounted (health) {
  hello({ event: 'board.mounted', health })
}
