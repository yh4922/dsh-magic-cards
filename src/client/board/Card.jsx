/*
 * @Description: 卡片：四种外观、标题栏开关、置顶与项目标记、异常 / 待授权 / 已隐藏状态；视口外只留外壳，按卡片 id 订阅数据
 * @Author: Yohann
 * @Date: 2026-12-24 16:40:00
 * @FilePath: /src/client/board/Card.jsx
 */
import { memo, useCallback } from 'react'
import { ErrorBoundary } from '../ErrorBoundary.jsx'
import { useCardEntry } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { Ago } from '../widgets/Ago.jsx'
import { dateTimeText, toText } from '../widgets/calc.js'
import { CoverCaption, CoverPhoto } from '../widgets/Image.jsx'
import { resolveWidget } from '../widgets/registry.js'
import { cardClassName, cardFlags, cardStyle, latestAt, renderChildren } from './model.js'
import { useInView } from './viewport.js'

/**
 * 标题栏：图标、标题、置顶与项目标记、状态标签，右侧是更新时间（或待授权 / 已暂停）
 * @param {{ card: any, runtime: any, flags: ReturnType<typeof cardFlags> }} props
 */
function CardHead ({ card, runtime, flags }) {
  const at = latestAt(runtime)
  return (
    <div className='mc-ch'>
      {card.icon && <Icon name={card.icon} size={14} />}
      <strong>{toText(card.title)}</strong>
      {card.pinned === true && <Icon name='pin' size={12} className='mc-pin' label={t('pinned')} />}
      {card.projectId && <Icon name='folder' size={12} className='mc-proj' label={t('projectLinked')} />}
      {flags.alerts > 0 && <span className='mc-tag err'>{t('alertCount', { n: flags.alerts })}</span>}
      {flags.ai && <span className='mc-tag acc'>{t('aiRefresh')}</span>}
      <span className='mc-sp' />
      {flags.hidden && <span className='mc-tag'>{t('paused')}</span>}
      {/* 标签本身就是入口：点它打开授权确认（点击由网格统一处理） */}
      {!flags.hidden && flags.pending && <button className='mc-tag warn mc-tagbtn' type='button' data-act='auth' title={t('menuAuthPlain')}>{t('pendingAuth')}</button>}
      {!flags.hidden && !flags.pending && at !== null && <span className='mc-meta swap'><Ago at={at} /></span>}
    </div>
  )
}

/**
 * 卡片本体
 * @param {{ entry: { card: any, runtime: any }, layout: { x: number, y: number, w: number, h: number }, inView: boolean, menuOpen: boolean, observe?: (node: Element | null) => unknown }} props
 */
function CardBody ({ entry, layout, inView, menuOpen, observe }) {
  const { card, runtime } = entry
  // 视口外不展开模板、不渲染组件：外壳的类名、位置、尺寸照旧，滚进视口再补内容
  const children = inView ? renderChildren(card, runtime) : []
  const flags = cardFlags(card, runtime, children)
  const title = toText(card.title)
  let className = cardClassName(flags)
  if (menuOpen) className += ' is-menu'
  if (!inView) {
    return <article className={`${className} is-idle`} style={cardStyle(flags, layout)} aria-label={title || undefined} data-card-id={card.id} tabIndex={0} ref={observe} />
  }
  const ctx = { history: runtime?.history, skin: flags.skin }
  // 图片外观：第一个图片组件升级成铺满卡片的底图，其余组件照常排在内容区
  const coverIndex = flags.skin === 'image' ? children.findIndex(child => child.type === 'image') : -1
  const cover = coverIndex === -1 ? null : children[coverIndex]
  const rest = children.map((item, index) => ({ item, index })).filter(({ index }) => index !== coverIndex)
  const isHtml = card.view?.type === 'html'
  return (
    <article className={className} style={cardStyle(flags, layout)} aria-label={title || undefined} data-card-id={card.id} tabIndex={0} ref={observe}>
      {flags.showTitle && <CardHead card={card} runtime={runtime} flags={flags} />}
      {/* 不显示标题栏的卡片没有地方放「待授权」标签：单独占一行放在内容上面，不盖住内容 */}
      {!flags.showTitle && flags.pending && !flags.hidden && <div className='mc-pend'><button className='mc-tag warn mc-tagbtn' type='button' data-act='auth' title={t('menuAuthPlain')}>{t('pendingAuth')}</button></div>}
      {cover && <CoverPhoto item={cover} />}
      {(rest.length > 0 || isHtml) && (
        <div className='mc-cb'>
          {isHtml && <div className='mc-sand'><Icon name='canvas' />{t('htmlViewSoon')}</div>}
          {rest.map(({ item, index }) => {
            const Widget = resolveWidget(item.type)
            // index 是组件在 view.children 里的位置：按钮组件靠它告诉宿主要执行哪个动作
            return <Widget key={index} item={item} ctx={ctx} index={index} />
          })}
        </div>
      )}
      {cover && <CoverCaption item={cover} />}
      {flags.hidden && (
        <div className='mc-row'>
          <span className='mc-sub mc-tn mc-s12 mc-ell'>{t('pausedAt', { time: dateTimeText(card.updatedAt) })}</span>
          <span className='mc-sp' />
          {/* 点击由网格统一处理（事件委托），卡片自己不带回调，memo 才不会被回调的身份变化打穿 */}
          <button className='mc-btn sm' type='button' data-act='restore'>{t('restore')}</button>
        </div>
      )}
      {!flags.hidden && (
        <>
          <button className='mc-ibtn sm mc-more' type='button' aria-label={t('more')} title={t('more')} aria-haspopup='menu' aria-expanded={menuOpen}><Icon name='more' /></button>
          <Icon name='grip' className='mc-grip' />
        </>
      )}
    </article>
  )
}

/** 布局按四个数字比较：网格每次重算都会给出新的对象，但数字没变就不该重渲染 */
const sameLayout = (a, b) => a === b || (a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)

/**
 * 一张卡片。外面包一层错误边界：这张卡片的规格或数据有问题时只影响它自己，原位显示一行提示
 * @param {{ entry: { card: any, runtime: any }, layout: { x: number, y: number, w: number, h: number }, inView?: boolean, menuOpen?: boolean, observe?: (node: Element | null) => unknown, lang?: unknown }} props
 * inView 缺省为真（单独渲染一张卡片时没有视口跟踪）；lang 只用来在切换语言时让卡片重渲染
 */
export const Card = memo(function Card ({ entry, layout, inView = true, menuOpen = false, observe }) {
  const position = { '--x': layout.x, '--y': layout.y, '--w': layout.w, '--h': layout.h }
  return (
    <ErrorBoundary
      // 列表刷新后 entry 是新对象，出过错的卡片会重新尝试渲染
      resetKey={entry}
      fallback={message => (
        // 出错的卡片照样带 id：还能右键打开菜单把它删掉或导出来排查
        <article className='mc-card is-alert' style={position} data-card-id={entry?.card?.id} tabIndex={0} ref={observe}>
          <p className='mc-crash' role='alert'>{t('cardCrashed', { error: message })}</p>
        </article>
      )}
    >
      <CardBody entry={entry} layout={layout} inView={inView} menuOpen={menuOpen} observe={observe} />
    </ErrorBoundary>
  )
}, (prev, next) => (
  prev.entry === next.entry && sameLayout(prev.layout, next.layout) && prev.inView === next.inView &&
  prev.menuOpen === next.menuOpen && prev.observe === next.observe && prev.lang === next.lang
))

/**
 * 看板上的一个卡片位：按 id 订阅仓库里的这张卡片，并接上视口跟踪。
 * 推送的数据只会让对应的这一个组件重渲染，看板和其他卡片不动
 * @param {{ store: any, tracker?: ReturnType<typeof import('./viewport.js').createViewTracker>, id: string, layout: { x: number, y: number, w: number, h: number }, menuOpen?: boolean, lang?: unknown }} props
 */
export const CardSlot = memo(function CardSlot ({ store, tracker, id, layout, menuOpen = false, lang }) {
  const entry = useCardEntry(store, id)
  const inView = useInView(tracker, id)
  // 节点挂载时登记到视口跟踪器，返回的函数由 React 在节点卸载时调用
  const observe = useCallback(node => (tracker && node ? tracker.observe(id, node) : undefined), [tracker, id])
  // 卡片刚被删除、看板还没来得及重渲染的那一下
  if (!entry) return null
  return <Card entry={entry} layout={layout} inView={inView} menuOpen={menuOpen} observe={observe} lang={lang} />
}, (prev, next) => (
  prev.store === next.store && prev.tracker === next.tracker && prev.id === next.id &&
  sameLayout(prev.layout, next.layout) && prev.menuOpen === next.menuOpen && prev.lang === next.lang
))
