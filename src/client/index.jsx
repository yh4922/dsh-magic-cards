/*
 * @Description: DSH 魔法卡片客户端入口：注入样式，注册侧栏入口（sidebar.panellist）及其未读角标、主区页面（main）、会话顶栏按钮与右侧栏页签、插件设置分区，并启动应用级的实时连接
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/index.jsx
 */
import { startApp } from './app.js'
import { Board } from './board/Board.jsx'
import { bindHost, PANEL_ID, safeGet, TAB_ID, TAB_KIND } from './host.js'
import { bindLocale, NS, t } from './i18n.js'
import { WandIcon } from './icons.jsx'
import { NavBadge } from './NavBadge.jsx'
import { HeaderButton } from './panel/HeaderButton.jsx'
import { PanelTab } from './panel/Panel.jsx'
import { reportClientApply, watchM6, watchM8 } from './probe.js'
import { SettingsSection } from './section/Section.jsx'
import css from './styles.css'

export { PANEL_ID }
const SIDEBAR_SLOT = 'sidebar.panellist'
/** 侧栏条目行尾的非交互内容（计数等），用与条目相同的 id 注册 */
const BADGE_SLOT = 'sidebar.panellist.trailing'
const MAIN_SLOT = 'main'
/** 会话顶栏右侧的工具按钮 */
const HEADER_SLOT = 'conversation.session.header.utilities'
/** 右侧栏页签的正文：按页签类型的 id 注册，宿主按会话各渲染一份 */
const TAB_SLOT = 'sidebar.right.pane.tab'
/** 设置面板里的一页，以及它在导航里的图标（图标用与分区相同的 id 注册） */
const SETTINGS_SLOT = 'settings.section'
const SETTINGS_ICON_SLOT = 'settings.section.icon'
/** 设置分区的 id：在宿主的设置面板里与别的插件并列，所以带上包名 */
const SETTINGS_ID = NS

export const inject = ['slots', 'locale']

/**
 * 把样式文本注入 <head>
 * @returns {() => void} 移除样式节点
 */
function mountStyle () {
  const el = document.createElement('style')
  el.setAttribute('data-mcx', PANEL_ID)
  el.textContent = css
  document.head.appendChild(el)
  return () => el.remove()
}

const noop = () => {}

/**
 * 等一个可选的宿主服务就绪后做一次注册。
 * 服务可能晚于本插件激活：有 ctx.inject 时交给它（服务到位才回调，服务撤走时连同注册一起收回）；
 * 没有就看此刻在不在，不在就不注册
 * @param {any} ctx
 * @param {string} name 服务名
 * @param {(service: any) => () => void} run 返回撤销注册的函数
 * @param {string} label
 */
function whenService (ctx, name, run, label) {
  if (typeof ctx.inject === 'function') {
    ctx.inject([name], scope => {
      const service = safeGet(scope, name) ?? safeGet(ctx, name)
      if (!service) return undefined
      // 注册挂在这个子作用域自己的 effect 上：服务撤走、插件卸载，哪一个先来都会把它收回。
      // 挂上去之后就不再把撤销函数交还给 inject，免得同一个注册被收两次
      if (typeof scope?.effect === 'function') {
        scope.effect(() => run(service), label)
        return undefined
      }
      return run(service)
    })
    return
  }
  const service = safeGet(ctx, name)
  if (service) ctx.effect(() => run(service), label)
}

/**
 * 客户端入口。整体包在 try/catch 里：出错时撤销已注册的内容并降级为不注册，绝不把异常抛给宿主
 * @param {any} ctx 已注入 slots、locale 的客户端上下文
 */
export function apply (ctx) {
  const disposers = []
  try {
    disposers.push(ctx.effect(() => bindLocale(ctx.locale), 'magic-cards: locale'))
    disposers.push(ctx.effect(() => mountStyle(), 'magic-cards: styles'))
    // 会话导航用到的宿主服务（uiWorkspace、layout 等）都是可选的：这里只把上下文交给服务桥，用到时才现取，
    // 所以不必把它们写进 inject，缺了也只是少一项能力
    disposers.push(ctx.effect(() => bindHost(ctx), 'magic-cards: host bridge'))

    // 先注册主区页面，再注册侧栏入口：避免出现「入口可点但对应页面缺失」的状态
    disposers.push(ctx.slots.inject(MAIN_SLOT, () => ctx.slots.register({
      name: MAIN_SLOT,
      key: PANEL_ID
    }, Board)))
    disposers.push(ctx.slots.inject(SIDEBAR_SLOT, () => ctx.slots.register({
      name: SIDEBAR_SLOT,
      id: PANEL_ID,
      order: -10,
      label: () => t('nav')
    }, WandIcon)))

    reportClientApply(ctx, [SIDEBAR_SLOT, MAIN_SLOT])
  } catch (err) {
    for (const dispose of disposers.reverse()) {
      try { if (typeof dispose === 'function') dispose() } catch {}
    }
    try { console.error('[magic-cards] client apply failed, plugin stays inactive:', err) } catch {}
    return
  }

  // 角标与应用级连接是锦上添花：各自单独兜住，失败了入口和看板照常可用
  const m6 = { badge: 'pending', live: 'pending' }
  try {
    ctx.slots.inject(BADGE_SLOT, () => {
      // 宿主没有这个槽位时回调不会被调用，角标就一直不出现
      const off = ctx.slots.register({ name: BADGE_SLOT, id: PANEL_ID }, NavBadge)
      m6.badge = 'registered'
      return off
    })
  } catch (err) {
    m6.badge = 'failed'
    try { console.warn('[magic-cards] sidebar badge unavailable:', err) } catch {}
  }
  try {
    // 看板没显示时这条连接只收通知；看板挂载后复用它并切成可见
    ctx.effect(() => startApp(), 'magic-cards: live')
    m6.live = 'started'
  } catch (err) {
    m6.live = 'failed'
    try { console.warn('[magic-cards] app-level live connection unavailable:', err) } catch {}
  }
  try {
    ctx.effect(() => watchM6(m6), 'magic-cards: probe')
  } catch {}

  /*
   * 会话顶栏按钮、右侧栏页签、设置分区：每一项单独兜住。哪一项注册不上（宿主没有那个槽位或服务、注册时抛错）
   * 只是少了那一个入口，其余的和上面的看板入口都不受影响。
   * 记下的状态：pending 还没轮到（槽位或服务没出现）/ registered / failed
   */
  const m8 = { header: 'pending', tabType: 'pending', tabBody: 'pending', settings: 'pending', settingsIcon: 'pending' }
  /** 往一个槽位里注册一项，并把结果记到 m8[flag] */
  const contribute = (flag, slot, options, component) => {
    try {
      ctx.slots.inject(slot, () => {
        try {
          const off = ctx.slots.register({ name: slot, ...options }, component)
          m8[flag] = 'registered'
          return off
        } catch (err) {
          m8[flag] = 'failed'
          try { console.warn(`[magic-cards] ${slot} registration failed:`, err) } catch {}
          return noop
        }
      })
    } catch (err) {
      m8[flag] = 'failed'
      try { console.warn(`[magic-cards] ${slot} unavailable:`, err) } catch {}
    }
  }

  try {
    // 页签类型：登记之后 sidebarRight.openTab(TAB_KIND) 才认识它，右侧栏的「开始」页上也会多一个入口
    whenService(ctx, 'sidebarRightTabs', tabs => {
      try {
        if (typeof tabs.register !== 'function') throw new Error('sidebarRightTabs.register is missing')
        const off = tabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          title: () => t('nav'),
          guide: [{ id: 'open', order: 40, title: () => t('nav'), description: () => t('panelGuide'), icon: WandIcon }]
        })
        m8.tabType = 'registered'
        return off
      } catch (err) {
        m8.tabType = 'failed'
        try { console.warn('[magic-cards] right sidebar tab type unavailable:', err) } catch {}
        return noop
      }
    }, 'magic-cards: tab type')
  } catch (err) {
    m8.tabType = 'failed'
    try { console.warn('[magic-cards] right sidebar tab type unavailable:', err) } catch {}
  }
  contribute('tabBody', TAB_SLOT, { key: TAB_ID }, PanelTab)
  contribute('header', HEADER_SLOT, { id: PANEL_ID, order: -8, label: () => t('nav') }, HeaderButton)
  contribute('settings', SETTINGS_SLOT, { id: SETTINGS_ID, order: 62, label: () => t('nav') }, SettingsSection)
  contribute('settingsIcon', SETTINGS_ICON_SLOT, { id: SETTINGS_ID }, WandIcon)
  try {
    ctx.effect(() => watchM8(m8), 'magic-cards: probe m8')
  } catch {}
}
