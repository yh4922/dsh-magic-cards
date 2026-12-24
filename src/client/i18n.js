/*
 * @Description: 客户端文案：向宿主 locale 服务注册中英文字典，并提供 t() 与跟随语言切换的 Hook
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/i18n.js
 */
import { useSyncExternalStore } from 'react'

export const NS = 'dsh-magic-cards'

export const zh = {
  nav: '魔法卡片',
  title: '魔法卡片',
  intro: '插件骨架已加载，卡片功能开发中。下面是宿主端的运行信息。',
  loading: '正在读取运行信息…',
  loadFailed: '读取运行信息失败：{error}',
  retry: '重试',
  version: '版本',
  dataDir: '数据目录',
  node: 'Node 版本',
  cheerio: 'cheerio 依赖',
  depOk: '可用（{version}）',
  depFail: '不可用：{error}',
  unknown: '未知'
}

export const en = {
  nav: 'Magic cards',
  title: 'Magic cards',
  intro: 'The plugin skeleton is loaded; card features are under development. Host runtime details are shown below.',
  loading: 'Reading runtime details…',
  loadFailed: 'Failed to read runtime details: {error}',
  retry: 'Retry',
  version: 'Version',
  dataDir: 'Data directory',
  node: 'Node version',
  cheerio: 'cheerio dependency',
  depOk: 'Available ({version})',
  depFail: 'Unavailable: {error}',
  unknown: 'unknown'
}

let service = null
let translate = null

const noopSubscribe = () => () => {}
const noopSnapshot = () => null

/** 没有 locale 服务时按浏览器语言选择兜底字典 */
function fallbackDict () {
  try {
    return String(navigator.language || '').toLowerCase().startsWith('zh') ? zh : en
  } catch {
    return zh
  }
}

/**
 * 绑定宿主 locale 服务并注册字典
 * @param {any} locale ctx.locale，可能为空
 * @returns {() => void} 注销字典并解除绑定
 */
export function bindLocale (locale) {
  if (!locale || typeof locale.register !== 'function' || typeof locale.bind !== 'function') return () => {}
  const offZh = locale.register(NS, 'zh', zh)
  const offEn = locale.register(NS, 'en', en)
  service = locale
  translate = locale.bind(NS)
  return () => {
    service = null
    translate = null
    try { offZh?.() } catch {}
    try { offEn?.() } catch {}
  }
}

/**
 * 取文案并替换 {name} 占位符；locale 服务不可用或缺词条时退回内置字典
 * @param {keyof typeof zh} key
 * @param {Record<string, unknown>} [params]
 * @returns {string}
 */
export function t (key, params) {
  let text
  try { text = translate ? translate(key) : undefined } catch {}
  if (typeof text !== 'string' || !text || text === key) text = fallbackDict()[key] ?? zh[key] ?? key
  if (!params) return text
  return text.replace(/\{(\w+)\}/g, (raw, name) => (name in params ? String(params[name]) : raw))
}

/** 订阅语言切换：组件调用后会在宿主切换语言时重新渲染 */
export function useLocaleTick () {
  const locale = service
  const subscribe = locale && typeof locale.subscribe === 'function' ? locale.subscribe.bind(locale) : noopSubscribe
  const getSnapshot = locale && typeof locale.getSnapshot === 'function' ? locale.getSnapshot.bind(locale) : noopSnapshot
  return useSyncExternalStore(subscribe, getSnapshot)
}
