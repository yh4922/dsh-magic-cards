/*
 * @Description: 图片 / 相册组件：单张或多张轮播（交叉淡入、上一张 / 下一张）；普通外观里占满剩余空间，图片外观的卡片里铺满整张卡片，文字压在底部渐变上；在弹窗里撑满内容区，可以用左右方向键翻页
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/widgets/Image.jsx
 */
import { useEffect, useRef, useState } from 'react'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { albumIntervalMs, carouselDots, slideIndex, toNumber, toText } from './calc.js'
import { vettedSlides } from './imageModel.js'

/**
 * 相册的轮播状态：多于一张时按间隔自动换下一张；页面不可见时停表（卡片离开视口时整个组件都卸载了，不用另管）
 * @param {Record<string, any>} item 展开模板后的图片组件属性。要显示哪些图片在展开模板时就按规格原文定好了（item.slides），这里不再看 src / items
 * @returns {{ slides: Array<{ src: string, name: string }>, index: number, go: (step: number) => void }}
 */
function useAlbum (item) {
  const slides = vettedSlides(item)
  const count = slides.length
  const [at, setAt] = useState(0)
  const ms = albumIntervalMs(item.interval)
  useEffect(() => {
    if (count < 2) return undefined
    let timer = null
    const sync = () => {
      if (timer !== null) clearInterval(timer)
      timer = document.visibilityState === 'hidden' ? null : setInterval(() => setAt(value => value + 1), ms)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      if (timer !== null) clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [count, ms])
  return { slides, index: slideIndex(at, count), go: step => setAt(value => slideIndex(value, count, step)) }
}

/** 焦点在这些元素里时方向键归它们自己（移动光标、换选项），不翻页 */
const TYPING = 'input, textarea, select, [contenteditable]'

/**
 * 按下的键要不要翻页、往哪边翻（纯函数）
 * @param {{ key?: string, defaultPrevented?: boolean, altKey?: boolean, ctrlKey?: boolean, metaKey?: boolean, shiftKey?: boolean } | null | undefined} event
 * @returns {-1 | 0 | 1} 0 表示不翻
 */
export function arrowStep (event) {
  if (!event || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0
  return event.key === 'ArrowLeft' ? -1 : (event.key === 'ArrowRight' ? 1 : 0)
}

/**
 * 弹窗里的相册用左右方向键翻页。监听挂在 document 上：弹窗打开后焦点多半在关闭按钮上，不在图片上。
 * 只在焦点位于这个弹窗里（或哪儿都不在）时才算数：弹窗上面叠着授权对话框时，方向键不该在底下翻页
 * @param {boolean} enabled 在弹窗里且多于一张时才启用
 * @param {{ current: Element | null }} ref 图片所在的节点
 * @param {(step: number) => void} go
 */
function useArrowKeys (enabled, ref, go) {
  const latest = useRef(go)
  latest.current = go
  useEffect(() => {
    if (!enabled) return undefined
    const onKey = event => {
      const step = arrowStep(event)
      if (step === 0) return
      const scope = ref.current?.closest?.('.mc-popup')
      const target = event.target
      if (!scope || (target !== document.body && !scope.contains(target)) || target?.closest?.(TYPING)) return
      event.preventDefault()
      latest.current(step)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [enabled, ref])
}

/**
 * 当前这张图，底下垫着上一张：新图加载完才淡入，中间不会露出空白。加载失败显示占位，而不是破图标记
 * @param {{ slide?: { src: string, name: string }, className?: string, fit?: unknown, alt?: string, empty: string, tip?: string }} props
 * empty 是没有可显示的图片时的说明文字，tip 是这时悬停在占位上的补充说明（为什么没有图）
 */
function Slides ({ slide, className, fit, alt, empty, tip }) {
  const src = slide?.src ?? null
  /** 换图时记下上一张，垫在下面 */
  const trail = useRef({ now: src, under: null })
  if (trail.current.now !== src) trail.current = { now: src, under: trail.current.now }
  const [loaded, setLoaded] = useState(null)
  const [failed, setFailed] = useState(null)
  const style = fit === 'contain' ? { objectFit: 'contain' } : undefined
  const under = trail.current.under
  const cls = name => (className ? `${className} ${name}` : name)
  if (!src || failed === src) return <span className={cls('mc-ph')} title={src ? undefined : tip}>{src ? t('imageFailed') : empty}</span>
  return (
    <>
      {under && under !== failed && <img key={under} className={className} style={style} src={under} alt='' referrerPolicy='no-referrer' decoding='async' draggable={false} />}
      <img
        key={src}
        className={cls(loaded === src ? 'mc-fade in' : 'mc-fade')}
        style={style}
        src={src}
        alt={alt ?? slide.name}
        // 不带来源页地址；相册图片走宿主的同源接口，外链图片也不该知道看板的地址
        referrerPolicy='no-referrer'
        decoding='async'
        loading='lazy'
        draggable={false}
        onLoad={() => setLoaded(src)}
        onError={() => setFailed(src)}
      />
    </>
  )
}

/**
 * 上一张 / 下一张：悬停卡片时出现。是按钮，不会触发卡片的拖拽和点击
 * @param {{ go: (step: number) => void }} props
 */
function Nav ({ go }) {
  return (
    <>
      <button className='mc-ibtn sm mc-nav prev' type='button' aria-label={t('photoPrev')} title={t('photoPrev')} onClick={() => go(-1)}><Icon name='chev' /></button>
      <button className='mc-ibtn sm mc-nav next' type='button' aria-label={t('photoNext')} title={t('photoNext')} onClick={() => go(1)}><Icon name='chev' /></button>
    </>
  )
}

/**
 * 「第几张，共几张」。相册按轮播位置算；单张图片沿用规格里写的 index / total
 * @param {Record<string, any>} item
 * @param {number} index 轮播位置（从 0 开始）
 * @param {number} count 相册张数
 * @returns {{ index: number | null, total: number | null }}
 */
function position (item, index, count) {
  if (count > 1) return { index: index + 1, total: count }
  return { index: toNumber(item.index), total: toNumber(item.total) }
}

/** 说明文字：副标题缺省用「第 N 张，共 M 张」 */
function subText (item, at) {
  const sub = toText(item.sub)
  if (sub) return sub
  return at.index !== null && at.total !== null ? t('photoIndex', at) : ''
}

/**
 * 没有图片可显示时的说明：数据源等着授权时引导去授权，否则说明原因
 * @param {Record<string, any>} item
 * @param {{ pending?: boolean } | undefined} ctx
 * @returns {string}
 */
function emptyText (item, ctx) {
  if (ctx?.pending) return t('albumNeedsAuth')
  if (Array.isArray(item.items)) return t('albumEmpty')
  return toText(item.alt) || t('imageBlocked')
}

/**
 * 没有图片可显示时悬停在占位上的说明：地址里拼入了卡片数据而被拦下的，要说清楚不是地址写错了
 * @param {Record<string, any>} item
 * @returns {string | undefined}
 */
function emptyTip (item) {
  return item.blocked > 0 ? t('imageMixedBlocked') : undefined
}

/** 「查看并授权」按钮：点击由网格统一处理（data-act） */
const authButton = () => <button className='mc-btn sm' type='button' data-act='auth'>{t('menuAuthPlain')}</button>

/**
 * 图片外观的卡片里铺满整张卡片的图片：底图、其余组件、压在渐变上的说明依次是卡片的直接子节点
 * @param {{ item: Record<string, any>, ctx?: { pending?: boolean }, children?: any }} props
 * children 是卡片里其余的组件，要插在底图和说明之间
 */
export function Cover ({ item, ctx, children }) {
  const { slides, index, go } = useAlbum(item)
  const at = position(item, index, slides.length)
  const caption = toText(item.caption)
  const sub = subText(item, at)
  const dots = carouselDots(at.index, at.total)
  const needAuth = slides.length === 0 && ctx?.pending === true
  return (
    <>
      <Slides slide={slides[index]} className='mc-photo' fit={item.fit} alt={slides.length > 1 ? undefined : toText(item.alt)} empty={emptyText(item, ctx)} tip={emptyTip(item)} />
      {children}
      {(caption || sub || dots.count > 0 || needAuth) && (
        <div className='mc-cap'>
          {caption && <b>{caption}</b>}
          {sub && <span className='mc-tn'>{sub}</span>}
          {needAuth && <div className='mc-row'>{authButton()}</div>}
          {dots.count > 0 && (
            <div className='mc-dots' aria-hidden='true'>
              {Array.from({ length: dots.count }, (_, i) => <i key={i} className={i === dots.active ? 'on' : undefined} />)}
            </div>
          )}
        </div>
      )}
      {slides.length > 1 && <Nav go={go} />}
    </>
  )
}

/**
 * 图片（普通外观）
 * @param {{ item: Record<string, any>, ctx?: { pending?: boolean, popup?: boolean } }} props
 * item：src 或 items（数组，每项 { url, name }）、interval（秒）、fit（cover | contain）、alt、caption、sub、index、total。
 * ctx.popup 为真表示它在卡片弹窗里：撑满内容区可用的高度（样式表按 .mc-popup 处理），多于一张时可以用左右方向键翻页；其余行为不变
 */
export function Image ({ item, ctx }) {
  const { slides, index, go } = useAlbum(item)
  const ref = useRef(null)
  useArrowKeys(ctx?.popup === true && slides.length > 1, ref, go)
  const text = [toText(item.caption), subText(item, position(item, index, slides.length))].filter(Boolean).join(' · ')
  const needAuth = slides.length === 0 && ctx?.pending === true
  return (
    <>
      <figure className='mc-fig' ref={ref}>
        <Slides slide={slides[index]} fit={item.fit} alt={slides.length > 1 ? undefined : toText(item.alt)} empty={emptyText(item, ctx)} tip={emptyTip(item)} />
        {slides.length > 1 && <Nav go={go} />}
      </figure>
      {(text || needAuth) && <div className='mc-cf'><span className='mc-ell'>{text}</span>{needAuth && <><span className='mc-sp' />{authButton()}</>}</div>}
    </>
  )
}
