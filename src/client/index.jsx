/*
 * @Description: DSH 魔法卡片客户端入口：注入样式、注册侧栏入口（sidebar.panellist）与主区页面（main）
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/index.jsx
 */
import { Board } from './board/Board.jsx'
import { bindLocale, t } from './i18n.js'
import { WandIcon } from './icons.jsx'
import { reportClientApply } from './probe.js'
import css from './styles.css'

/** 侧栏条目 id 与主区页面 key 必须一致：宿主按条目 id 选中同名的主区页面 */
export const PANEL_ID = 'magic-cards'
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
