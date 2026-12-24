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
  countCards: '{n} 张卡片',
  countHidden: '{n} 张已隐藏',
  lockLayout: '锁定布局',
  notifications: '通知',
  autoArrange: '一键排版',
  newCard: '新建卡片',
  comingSoon: '{name}（后续版本提供）',
  filters: '筛选',
  filterAll: '全部',
  filterHidden: '已隐藏',
  allProjects: '全部项目',
  cardsRegion: '卡片',
  hiddenRegion: '已隐藏的卡片',
  loading: '正在读取卡片…',
  loadFailedTitle: '卡片读取失败',
  errNetwork: '无法连接到 DSH 宿主：{error}',
  errNotFound: '卡片接口不存在（404）。宿主端可能还没有加载新版本的插件，重载插件后再试。',
  errGeneric: '{error}',
  retry: '重试',
  emptyTitle: '还没有卡片',
  emptyIntro: '卡片由 AI 在会话中创建。可以先填充一组示例卡片，看看看板的样子；示例只含静态内容，不会抓取数据或执行任何命令。',
  seedSamples: '填充示例卡片',
  seeding: '正在写入示例卡片 {done} / {total}…',
  seedFailed: '示例卡片写入中断（已写入 {done} / {total}）：{error}',
  emptyFilter: '这个筛选下没有卡片。',
  emptyHidden: '没有已隐藏的卡片。',
  hiddenHint: '隐藏的卡片不会刷新，也不会触发告警规则；恢复显示后按原计划继续。',
  softLimit: '卡片超过 {n} 张，可能影响性能',
  more: '更多操作',
  pinned: '已置顶',
  projectLinked: '已关联项目',
  pendingAuth: '待授权',
  paused: '已暂停',
  pausedAt: '停在 {time}',
  restore: '恢复显示',
  alertCount: '{n} 项异常',
  aiRefresh: 'AI 刷新',
  agoSec: '{n} 秒前',
  agoMin: '{n} 分钟前',
  agoToday: '今天 {time}',
  agoDate: '{date} {time}',
  unitDay: '天',
  unitHour: '小时',
  unitMin: '分',
  unitSec: '秒',
  weekdays: '周日,周一,周二,周三,周四,周五,周六',
  clockDate: '{month} 月 {day} 日 {weekday}',
  photoIndex: '第 {index} 张，共 {total} 张',
  imageBlocked: '图片地址不可用',
  unsupportedWidget: '不支持的组件：{type}',
  htmlViewSoon: '自定义 HTML 将在后续版本支持',
  cardCrashed: '这张卡片渲染出错：{error}',
  boardCrashed: '魔法卡片渲染出错：{error}'
}

export const en = {
  nav: 'Magic cards',
  title: 'Magic cards',
  countCards: '{n} cards',
  countHidden: '{n} hidden',
  lockLayout: 'Lock layout',
  notifications: 'Notifications',
  autoArrange: 'Auto arrange',
  newCard: 'New card',
  comingSoon: '{name} (available in a later version)',
  filters: 'Filters',
  filterAll: 'All',
  filterHidden: 'Hidden',
  allProjects: 'All projects',
  cardsRegion: 'Cards',
  hiddenRegion: 'Hidden cards',
  loading: 'Loading cards…',
  loadFailedTitle: 'Failed to load cards',
  errNetwork: 'Cannot reach the DSH host: {error}',
  errNotFound: 'The cards API was not found (404). The host may not have loaded the new plugin version yet; reload the plugin and try again.',
  errGeneric: '{error}',
  retry: 'Retry',
  emptyTitle: 'No cards yet',
  emptyIntro: 'Cards are created by AI in a session. You can add a set of sample cards first to see what the board looks like; samples hold static content only and never fetch data or run commands.',
  seedSamples: 'Add sample cards',
  seeding: 'Writing sample cards {done} / {total}…',
  seedFailed: 'Writing sample cards stopped ({done} / {total} written): {error}',
  emptyFilter: 'No cards match this filter.',
  emptyHidden: 'No hidden cards.',
  hiddenHint: 'Hidden cards are not refreshed and do not trigger alert rules; they resume their schedule once restored.',
  softLimit: 'More than {n} cards may affect performance',
  more: 'More actions',
  pinned: 'Pinned',
  projectLinked: 'Linked to a project',
  pendingAuth: 'Needs approval',
  paused: 'Paused',
  pausedAt: 'Stopped at {time}',
  restore: 'Restore',
  alertCount: '{n} failing',
  aiRefresh: 'AI refresh',
  agoSec: '{n}s ago',
  agoMin: '{n} min ago',
  agoToday: 'Today {time}',
  agoDate: '{date} {time}',
  unitDay: 'd',
  unitHour: 'h',
  unitMin: 'min',
  unitSec: 's',
  weekdays: 'Sun,Mon,Tue,Wed,Thu,Fri,Sat',
  clockDate: '{weekday}, {month}/{day}',
  photoIndex: '{index} of {total}',
  imageBlocked: 'Image address is not allowed',
  unsupportedWidget: 'Unsupported widget: {type}',
  htmlViewSoon: 'Custom HTML will be supported in a later version',
  cardCrashed: 'This card failed to render: {error}',
  boardCrashed: 'Magic cards failed to render: {error}'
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
  // 第三个参数是服务端渲染用的快照；测试里用 react-dom/server 渲染看板，缺了它 React 会直接抛错
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
