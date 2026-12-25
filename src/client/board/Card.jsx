/*
 * @Description: 卡片：四种外观、标题栏开关、置顶与项目标记、异常 / 待授权 / 待填密钥 / 已跳过 / 不可用 / 已隐藏状态、刷新中的忙碌标记、带动作的组件包成可点击区域、自定义 HTML 视图（授权后才进沙箱）；视口外只留外壳，按卡片 id 订阅数据
 * @Author: Yohann
 * @Date: 2026-12-24 16:40:00
 * @FilePath: /src/client/board/Card.jsx
 */
import { memo, useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { ErrorBoundary } from '../ErrorBoundary.jsx'
import { useCardBusy, useCardEntry } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { HTML_WHERE, isHtmlGranted, pendingItems } from '../overlays/authModel.js'
import { projectMark } from '../store.js'
import { Ago } from '../widgets/Ago.jsx'
import { dateTimeText, toText } from '../widgets/calc.js'
import { HtmlView } from '../widgets/HtmlView.jsx'
import { Cover } from '../widgets/Image.jsx'
import { vettedSlides } from '../widgets/imageModel.js'
import { isClickable, isRowClickable, LIST_TYPES, WidgetSlot } from '../widgets/Slot.jsx'
import { cardClassName, cardFlags, cardStyle, latestAt, renderChildren } from './model.js'
import { useInView } from './viewport.js'

/**
 * 「待填密钥」标签：样式与「待授权」同级，点它直接打开这张卡片的设置并停在要填的那个密钥上（点击由网格统一处理）
 * @param {{ flags: ReturnType<typeof cardFlags> }} props
 */
function SecretTag ({ flags }) {
  return <button className='mc-tag warn mc-tagbtn' type='button' data-act='secret' data-key={flags.needsSecret} title={flags.secretReason || t('needsSecretTip')}>{t('needsSecret')}</button>
}

/**
 * 标题栏：图标、标题、置顶与项目标记、状态标签，右侧是更新时间（或待授权 / 待填密钥 / 已跳过 / 已暂停）
 * @param {{ card: any, runtime: any, flags: ReturnType<typeof cardFlags>, projectName?: string | null, projectGone?: boolean }} props
 * projectName 是关联项目的标题（项目列表还没读到时为空）；projectGone 表示关联的项目已经不存在
 */
function CardHead ({ card, runtime, flags, projectName, projectGone }) {
  const at = latestAt(runtime)
  const projectText = projectGone ? t('projectGone') : (projectName ? t('projectLinkedTo', { name: projectName }) : t('projectLinked'))
  // 等着用户处理的事（授权、填密钥）占着右侧的位置，更新时间与「已跳过」让给它
  const waiting = flags.pending || flags.needsSecret !== null
  return (
    <div className='mc-ch'>
      {card.icon && <Icon name={card.icon} size={14} />}
      <strong>{toText(card.title)}</strong>
      {card.pinned === true && <Icon name='pin' size={12} className='mc-pin' label={t('pinned')} />}
      {card.projectId && <Icon name='folder' size={12} className={projectGone ? 'mc-proj gone' : 'mc-proj'} label={projectText} tip />}
      {flags.alerts > 0 && <span className='mc-tag err'>{t('alertCount', { n: flags.alerts })}</span>}
      {flags.ai && <span className='mc-tag acc'>{t('aiRefresh')}</span>}
      <span className='mc-sp' />
      {flags.hidden && <span className='mc-tag'>{t('paused')}</span>}
      {/* 状态标记，同时也能点：打开授权确认（点击由网格统一处理）。更显眼的入口是内容区底部的「查看并授权」按钮 */}
      {!flags.hidden && flags.pending && <button className='mc-tag warn mc-tagbtn' type='button' data-act='auth' title={t('menuAuthPlain')}>{t('pendingAuth')}</button>}
      {flags.needsSecret !== null && <SecretTag flags={flags} />}
      {/* 被跳过不是异常：占着更新时间的位置说一声，原因悬停可见，上次成功的数据照常显示 */}
      {!flags.hidden && !waiting && flags.skipped !== null && <span className='mc-meta swap' title={flags.skipped || undefined}>{t('runSkipped')}</span>}
      {!flags.hidden && !waiting && flags.skipped === null && at !== null && <span className='mc-meta swap'><Ago at={at} /></span>}
    </div>
  )
}

/**
 * 卡片内容里是不是已经带着「查看并授权」按钮：等着授权的自定义内容的占位、还读不到图片的相册各有一个。
 * 带着就不在卡片底部再放一个一样的
 * @param {any} card
 * @param {any} runtime
 * @param {Array<Record<string, any>>} children renderChildren 的结果
 * @returns {boolean}
 */
function contentAsksAuth (card, runtime, children) {
  if (card.view?.type === 'html') {
    if (typeof card.view.html !== 'string' || card.view.html.trim() === '') return false
    return !isHtmlGranted(card, runtime) && pendingItems(runtime).some(item => item.where === HTML_WHERE)
  }
  // 与图片组件自己的判断一致：待授权且一张图都没有时，它在图片的位置上给出授权引导
  return children.some(child => child.type === 'image' && vettedSlides(child).length === 0)
}

/**
 * 自定义 HTML 视图的位置：用户授权过才把内容放进沙箱；没授权时不渲染任何自定义内容，只有一个占位和授权入口
 * @param {{ card: any, runtime: any, hidden: boolean }} props
 */
function HtmlSlot ({ card, runtime, hidden }) {
  // 已隐藏的卡片不刷新也不告警，沙箱同样不跑；内容是空的时候没有东西可授权，也没有东西可运行
  if (hidden || typeof card.view.html !== 'string' || card.view.html.trim() === '') return <div className='mc-sand'><Icon name='canvas' />{t('htmlView')}</div>
  if (isHtmlGranted(card, runtime)) return <HtmlView card={card} runtime={runtime} />
  const canAuth = pendingItems(runtime).some(item => item.where === HTML_WHERE)
  return (
    <div className='mc-sand'>
      <Icon name='lock' />{t('htmlNeedsAuth')}
      {canAuth && <button className='mc-btn sm' type='button' data-act='auth'>{t('menuAuthPlain')}</button>}
    </div>
  )
}

/**
 * 内容比正文区高出这么多像素才开始滚动。小卡片里数字的行高、可点击区域的外扩常会多出几个像素，
 * 那点高度本来就看不出被裁，为它冒出一条滚动条反而难看
 */
const SCROLL_SLACK = 8

/**
 * 正文里的组件比正文区高出多少像素。不直接用 scrollHeight 的差：大号数字的行高比字形矮，
 * 字形上下溢出的那几像素也会算进去，一行高的小卡片就会平白冒出滚动条。所以按每个组件自己的盒子量，
 * 只有组件被压缩、里面的内容明显超出它的盒子时才把超出的部分加上
 * @param {HTMLElement} node 正文区，此刻处于不滚动的排版
 * @returns {number}
 */
function overflowOf (node) {
  // 绝大多数卡片在这里就结束了，不用逐个量
  if (node.scrollHeight - node.clientHeight <= SCROLL_SLACK) return 0
  let bottom = 0
  for (const child of node.children) {
    const inner = child.scrollHeight - child.clientHeight
    bottom = Math.max(bottom, child.getBoundingClientRect().bottom + (inner > SCROLL_SLACK && !/auto|scroll/.test(getComputedStyle(child).overflowY) ? inner : 0))
  }
  return bottom - node.getBoundingClientRect().bottom
}

/**
 * 卡片正文。谁来滚动分两种情况：
 * 只有一个列表类组件时，由列表自己滚动（样式表按 .one 处理），上面的数值、说明留在原处；
 * 其余情况、或列表被别的组件挤得只剩一条缝时，由正文区滚动，列表按内容撑开——任何时候都只有一条滚动条。
 * 正文区要不要滚动得量过才知道：没超出时不设标记，排版、光晕、图表撑满都与不能滚动时完全一样，滚轮也照常滚看板
 * @param {{ lists: number, measure: boolean, children: any }} props lists 是列表类组件的个数；measure 为假时不滚动（自定义内容的 iframe 自己会滚）
 */
function CardContent ({ lists, measure, children }) {
  const ref = useRef(null)
  const check = useCallback(() => {
    const node = ref.current
    if (!node) return
    // 先回到不滚动的排版再量，不然量到的是上一次的结果；量完之前不会绘制，用户看不到中间状态
    const top = node.scrollTop
    node.removeAttribute('data-scroll')
    if (overflowOf(node) <= SCROLL_SLACK) return
    node.setAttribute('data-scroll', '')
    if (top > 0) node.scrollTop = top
  }, [])
  // 数据更新后内容高度可能变了：每次渲染都重新量
  useLayoutEffect(() => { if (measure) check() })
  useLayoutEffect(() => {
    if (!measure || typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver(check)
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [measure, check])
  return <div ref={ref} className={lists === 1 ? 'mc-cb one' : 'mc-cb'}>{children}</div>
}

/**
 * 卡片本体
 * @param {{ entry: { card: any, runtime: any }, layout: { x: number, y: number, w: number, h: number }, inView: boolean, menuOpen: boolean, busy?: boolean, observe?: (node: Element | null) => unknown, projectName?: string | null, projectGone?: boolean }} props
 * busy 为真表示这张卡片正在「立即刷新」：打上 data-busy（和动作执行期间的忙碌标记是同一个样式），请求结束后摘掉
 */
function CardBody ({ entry, layout, inView, menuOpen, busy, observe, projectName, projectGone }) {
  const { card, runtime } = entry
  // 视口外不展开模板、不渲染组件：外壳的类名、位置、尺寸照旧，滚进视口再补内容
  const children = inView ? renderChildren(card, runtime) : []
  const flags = cardFlags(card, runtime, children)
  const title = toText(card.title)
  let className = cardClassName(flags)
  if (menuOpen) className += ' is-menu'
  // 属性不存在与存在两种取值：没在刷新时不输出这个属性，样式表按属性在不在来判断
  const busyMark = busy ? { 'data-busy': '', 'aria-busy': true } : null
  if (!inView) {
    return <article className={`${className} is-idle`} style={cardStyle(flags, layout)} aria-label={title || undefined} data-card-id={card.id} tabIndex={0} ref={observe} {...busyMark} />
  }
  const ctx = { history: runtime?.history, skin: flags.skin, pending: flags.pending }
  // 图片外观：第一个图片组件升级成铺满卡片的底图，其余组件照常排在内容区
  const coverIndex = flags.skin === 'image' ? children.findIndex(child => child.type === 'image') : -1
  const cover = coverIndex === -1 ? null : children[coverIndex]
  const rest = children.map((item, index) => ({ item, index })).filter(({ index }) => index !== coverIndex)
  const isHtml = card.view?.type === 'html'
  // 待授权的卡片在底部给一个明确的按钮（设计稿如此）：标题栏上的标签只是状态标记，不像能点的东西
  const askAuth = flags.pending && !flags.hidden && !contentAsksAuth(card, runtime, children)
  const body = (rest.length > 0 || isHtml) && (
    <CardContent lists={rest.filter(({ item }) => LIST_TYPES.includes(item.type)).length} measure={!isHtml}>
      {isHtml && <HtmlSlot card={card} runtime={runtime} hidden={flags.hidden} />}
      {/*
        index 是组件在 view.children 里的位置：带动作的组件（和按钮）靠它告诉宿主要执行哪个动作。
        铺满卡片的底图不在这里（它不包成可点击区域：整张卡片都是它，点它就是点卡片，用卡片的点击动作）
      */}
      {rest.map(({ item, index }) => <WidgetSlot key={index} item={item} index={index} ctx={ctx} clickable={!flags.hidden && isClickable(card.view.children[index])} rowClickable={!flags.hidden && isRowClickable(card.view.children[index])} />)}
    </CardContent>
  )
  return (
    <article className={className} style={cardStyle(flags, layout)} aria-label={title || undefined} data-card-id={card.id} tabIndex={0} ref={observe} {...busyMark}>
      {flags.showTitle && <CardHead card={card} runtime={runtime} flags={flags} projectName={projectName} projectGone={projectGone} />}
      {/* 不显示标题栏的卡片没有地方放「待授权」「待填密钥」标签：单独占一行放在内容上面，不盖住内容 */}
      {!flags.showTitle && !flags.hidden && (flags.pending || flags.needsSecret !== null) && (
        <div className='mc-pend'>
          {flags.pending && <button className='mc-tag warn mc-tagbtn' type='button' data-act='auth' title={t('menuAuthPlain')}>{t('pendingAuth')}</button>}
          {flags.needsSecret !== null && <SecretTag flags={flags} />}
        </div>
      )}
      {/* 数据源用不了（缺浏览器、模型不可用）：弱化的一行说明，不变红；上次成功的数据照常显示 */}
      {flags.unavailable !== null && <div className='mc-una' title={flags.unavailable || undefined}><Icon name='warn' size={12} /><span className='mc-ell'>{flags.unavailable || t('unavailable')}</span></div>}
      {/*
        iframe 会吃掉指针事件，指针在它上面时页面连悬停状态都收不到。没有标题栏的自定义内容卡片在内容上方留一条把手：
        它不被 iframe 盖住，按住能拖、松开算点击、右键出菜单，指针经过它时「更多」按钮也才会出现
      */}
      {isHtml && !flags.showTitle && !flags.hidden && <div className='mc-hold' title={t('htmlHandle')} />}
      {/* 铺满卡片的图片：底图、其余组件、压在渐变上的说明都是卡片的直接子节点，其余组件夹在中间 */}
      {cover ? <Cover item={cover} ctx={ctx}>{body}</Cover> : body}
      {askAuth && (
        <div className='mc-row mc-ask-auth'>
          <span className='mc-sp' />
          <button className='mc-btn sm' type='button' data-act='auth'>{t('menuAuthPlain')}</button>
        </div>
      )}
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
 * @param {{ entry: { card: any, runtime: any }, layout: { x: number, y: number, w: number, h: number }, inView?: boolean, menuOpen?: boolean, busy?: boolean, observe?: (node: Element | null) => unknown, lang?: unknown, projectName?: string | null, projectGone?: boolean }} props
 * inView 缺省为真（单独渲染一张卡片时没有视口跟踪）；busy 表示正在「立即刷新」；lang 只用来在切换语言时让卡片重渲染；projectName / projectGone 见标题栏
 */
export const Card = memo(function Card ({ entry, layout, inView = true, menuOpen = false, busy = false, observe, projectName = null, projectGone = false }) {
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
      <CardBody entry={entry} layout={layout} inView={inView} menuOpen={menuOpen} busy={busy} observe={observe} projectName={projectName} projectGone={projectGone} />
    </ErrorBoundary>
  )
}, (prev, next) => (
  prev.entry === next.entry && sameLayout(prev.layout, next.layout) && prev.inView === next.inView &&
  prev.menuOpen === next.menuOpen && prev.busy === next.busy && prev.observe === next.observe && prev.lang === next.lang &&
  prev.projectName === next.projectName && prev.projectGone === next.projectGone
))

/**
 * 看板上的一个卡片位：按 id 订阅仓库里的这张卡片，并接上视口跟踪。
 * 推送的数据只会让对应的这一个组件重渲染，看板和其他卡片不动
 * @param {{ store: any, tracker?: ReturnType<typeof import('./viewport.js').createViewTracker>, id: string, layout: { x: number, y: number, w: number, h: number }, menuOpen?: boolean, lang?: unknown }} props
 */
export const CardSlot = memo(function CardSlot ({ store, tracker, id, layout, menuOpen = false, lang }) {
  const entry = useCardEntry(store, id)
  const inView = useInView(tracker, id)
  // 「立即刷新」进行中的标记同样按卡片 id 订阅：只有这一张卡片跟着重渲染
  const busy = useCardBusy(store, id)
  // 项目列表是看板级的状态；快照对象没换就不会重渲染，卡片数据推送也不会走到这里
  const getProjects = useCallback(() => store.getBoardState().projects, [store])
  const projects = useSyncExternalStore(store.subscribeBoard, getProjects, getProjects)
  // 节点挂载时登记到视口跟踪器，返回的函数由 React 在节点卸载时调用
  const observe = useCallback(node => (tracker && node ? tracker.observe(id, node) : undefined), [tracker, id])
  // 卡片刚被删除、看板还没来得及重渲染的那一下
  if (!entry) return null
  const mark = projectMark(entry.card.projectId, projects)
  return <Card entry={entry} layout={layout} inView={inView} menuOpen={menuOpen} busy={busy} observe={observe} lang={lang} projectName={mark.name} projectGone={mark.gone} />
}, (prev, next) => (
  prev.store === next.store && prev.tracker === next.tracker && prev.id === next.id &&
  sameLayout(prev.layout, next.layout) && prev.menuOpen === next.menuOpen && prev.lang === next.lang
))
