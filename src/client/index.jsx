/*
 * @Description: DSH 魔法卡片客户端入口：注入样式、注册侧栏入口（sidebar.panellist）与主区页面（main）
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/index.jsx
 */
import { Board } from './board/Board.jsx'
import { bindHost, PANEL_ID } from './host.js'
import { bindLocale, t } from './i18n.js'
import { WandIcon } from './icons.jsx'
import { reportClientApply } from './probe.js'
import css from './styles.css'

export { PANEL_ID }
const SIDEBAR_SLOT = 'sidebar.panellist'
const MAIN_SLOT = 'main'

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
  }
}
