/*
 * @Description: 自定义 HTML 视图：把卡片（或它的弹窗）的 html 放进两层沙箱 iframe，数据由父页面用 postMessage 送进去，沙箱里的点击经白名单、用户手势与限流后交给所在的网格 / 弹窗；安全模型见 htmlModel.js 顶部
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /src/client/widgets/HtmlView.jsx
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { popupIds } from '../board/popupModel.js'
import { t } from '../i18n.js'
import { actGate, buildMessage, buildSrcdoc, frameAct, frameMessage, gestureActive, makeTheme, pushDelay, SANDBOX } from './htmlModel.js'

/** 主题跟着宿主变：宿主切换深浅色时改的是 body / html 上的这些属性 */
const THEME_ATTRS = ['data-ds-dark-theme', 'class', 'style']

/**
 * 沙箱的动作请求交给谁：所在的网格或弹窗提供一个 (卡片id, 动作, 来源) => void。
 * 走上下文而不是属性：卡片是带 memo 的、自己不带回调；单独渲染一张卡片（没有网格）时就是 null，沙箱的请求无人理会
 * @type {import('react').Context<((id: string, act: { verb: string, id?: string }, origin: 'card' | 'popup') => unknown) | null>}
 */
export const SandboxActContext = createContext(null)

/** 页面此刻是不是不可见；判断不了时按不可见（宁可不执行） */
function pageHidden () {
  try {
    return document.hidden === true || document.visibilityState === 'hidden'
  } catch {
    return true
  }
}

/** 父页面的 navigator；取不到（不在浏览器里）时是 null，手势判断按没有手势处理 */
function pageNavigator () {
  try {
    return typeof navigator === 'undefined' ? null : navigator
  } catch {
    return null
  }
}

/** 单调时钟：限流不该受本机时间被调整的影响 */
function monotonicNow () {
  try {
    return performance.now()
  } catch {
    return Date.now()
  }
}

/**
 * 读看板当前的主题：前景、背景取计算后的颜色，其余取自定义属性代入之后的值
 * @param {Element | null | undefined} node 卡片里的节点（外观不同的卡片颜色不同）；没有就读看板根节点
 * @returns {ReturnType<typeof makeTheme>} 读不到时是空主题，沙箱里用各自的回退值
 */
export function readTheme (node) {
  try {
    const el = node ?? document.querySelector('.mcx')
    if (!el) return makeTheme(null)
    const style = getComputedStyle(el)
    const card = el.closest?.('.mc-card')
    const prop = name => style.getPropertyValue(name)
    const vars = { fg: style.color, bg: card ? getComputedStyle(card).backgroundColor : prop('--dsh-card'), sub: prop('--mc-sub'), line: prop('--dsh-line'), accent: prop('--dsh-accent'), k: prop('--k') }
    for (let i = 1; i <= 6; i++) vars[`c${i}`] = prop(`--mc-c${i}`)
    return makeTheme({ dark: document.body.hasAttribute('data-ds-dark-theme'), vars })
  } catch {
    return makeTheme(null)
  }
}

/**
 * 自定义 HTML 视图。只在卡片进入视口时才会被渲染（卡片在视口外不渲染内容），离开视口随卡片内容一起卸载；弹窗里的随弹窗挂载与卸载
 * @param {{ card: any, runtime: any, html?: unknown, origin?: 'card' | 'popup' }} props
 * html 缺省取卡片正文的 view.html，弹窗把自己的 html 传进来；origin 标明这个沙箱在卡片正文里还是弹窗里——
 * 它由父页面在挂载时定下，沙箱发来的消息改不了它，执行规则按它区分（见 board/model.js 的 sandboxPlan）
 */
export function HtmlView ({ card, runtime, html: override, origin = 'card' }) {
  const frameRef = useRef(null)
  const html = override === undefined ? card?.view?.html : override
  const onAct = useContext(SandboxActContext)
  // 文档里先带上挂载那一刻的主题，首帧就是对的颜色；之后主题再变走消息，不重建 iframe
  const [theme] = useState(() => (typeof document === 'undefined' ? makeTheme(null) : readTheme(null)))
  const srcdoc = useMemo(() => buildSrcdoc(html, theme), [html, theme])
  const latest = useRef({ card, runtime, onAct, origin })
  latest.current = { card, runtime, onAct, origin }
  /** 当前这个 iframe 的「有新数据，找机会发」 */
  const push = useRef(null)

  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return undefined
    let last = 0
    let timer = null
    let greeted = false
    /** 上一个被接受的动作请求的时刻（单调时钟），没有过是 0 */
    let acted = 0
    const send = () => {
      timer = null
      // 页面不可见时不发；回到前台时由 visibilitychange 补一次
      if (document.visibilityState === 'hidden') return
      last = Date.now()
      try {
        // 沙箱是不透明来源，目标来源只能写 *；消息里只有这张卡片自己的数据
        frame.contentWindow?.postMessage(buildMessage(latest.current.card, latest.current.runtime, readTheme(frame)), '*')
      } catch {}
    }
    const request = () => {
      if (timer !== null) return
      const wait = pushDelay(last, Date.now())
      if (wait === 0) send()
      else timer = setTimeout(send, wait)
    }
    const onMessage = event => {
      // 沙箱里的内容不可信：只认这个 iframe 发来的、白名单里的消息（就绪 / 尺寸通知与动作请求），其余一律忽略
      const message = frameMessage(event, frame.contentWindow)
      if (message === null) {
        // 动作请求：白名单（动词、弹窗 id）→ 用户手势 → 限流（页面不可见时全丢，两次之间至少 400 毫秒）→ 交给所在的网格 / 弹窗按执行规则办。
        // 这里从不直接执行任何东西，也不读消息里白名单之外的字段
        const act = frameAct(event, frame.contentWindow, popupIds(latest.current.card))
        if (act === null) return
        // 用户手势这一关在父页面只是纵深防御：用户点在父页面任何地方都会让它为真，精确的判断在外层中转脚本里（见 htmlModel.js）。
        // 放在限流前面：没有手势的请求不该占掉限流窗口，把紧随其后的真实点击挡掉
        if (!gestureActive(pageNavigator())) return
        const now = monotonicNow()
        if (!actGate(acted, now, pageHidden())) return
        acted = Math.max(now, 1)
        try { latest.current.onAct?.(latest.current.card?.id, act, latest.current.origin === 'popup' ? 'popup' : 'card') } catch {}
        return
      }
      if (message?.type !== 'ready') return
      // 第一次就绪马上发，首屏不等节流；之后再喊「就绪」和普通更新一样排队，沙箱没法靠它让父页面空转
      if (greeted) request()
      else {
        greeted = true
        if (timer !== null) clearTimeout(timer)
        send()
      }
    }
    push.current = request
    window.addEventListener('message', onMessage)
    frame.addEventListener('load', request)
    document.addEventListener('visibilitychange', request)
    let observer = null
    try {
      observer = new MutationObserver(request)
      observer.observe(document.body, { attributes: true, attributeFilter: THEME_ATTRS })
      observer.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRS })
    } catch {}
    return () => {
      push.current = null
      if (timer !== null) clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      frame.removeEventListener('load', request)
      document.removeEventListener('visibilitychange', request)
      try { observer?.disconnect() } catch {}
    }
  }, [srcdoc])

  useEffect(() => { push.current?.() }, [card, runtime])

  return (
    <iframe
      ref={frameRef}
      className='mc-frame'
      // 只有 allow-scripts：加上 allow-same-origin 就等于没有沙箱
      sandbox={SANDBOX}
      srcDoc={srcdoc}
      loading='lazy'
      referrerPolicy='no-referrer'
      title={t('htmlFrameTitle')}
    />
  )
}
