/*
 * @Description: 自定义 HTML 视图：把卡片的 html 放进两层沙箱 iframe，数据由父页面用 postMessage 送进去；安全模型见 htmlModel.js 顶部
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /src/client/widgets/HtmlView.jsx
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from '../i18n.js'
import { buildMessage, buildSrcdoc, frameMessage, makeTheme, pushDelay, SANDBOX } from './htmlModel.js'

/** 主题跟着宿主变：宿主切换深浅色时改的是 body / html 上的这些属性 */
const THEME_ATTRS = ['data-ds-dark-theme', 'class', 'style']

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
 * 自定义 HTML 视图。只在卡片进入视口时才会被渲染（卡片在视口外不渲染内容），离开视口随卡片内容一起卸载
 * @param {{ card: any, runtime: any }} props
 */
export function HtmlView ({ card, runtime }) {
  const frameRef = useRef(null)
  const html = card?.view?.html
  // 文档里先带上挂载那一刻的主题，首帧就是对的颜色；之后主题再变走消息，不重建 iframe
  const [theme] = useState(() => (typeof document === 'undefined' ? makeTheme(null) : readTheme(null)))
  const srcdoc = useMemo(() => buildSrcdoc(html, theme), [html, theme])
  const latest = useRef({ card, runtime })
  latest.current = { card, runtime }
  /** 当前这个 iframe 的「有新数据，找机会发」 */
  const push = useRef(null)

  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return undefined
    let last = 0
    let timer = null
    let greeted = false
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
      // 沙箱里的内容不可信：只认这个 iframe 发来的、白名单里的两种通知，其余一律忽略
      const message = frameMessage(event, frame.contentWindow)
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
