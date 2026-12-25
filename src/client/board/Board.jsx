/*
 * @Description: 看板页面：工具栏（含通知铃铛）、筛选栏、卡片网格与各浮层，以及加载中 / 出错 / 空看板三种状态；挂载期间把应用级的实时连接切成可见
 * @Author: Yohann
 * @Date: 2026-12-24 15:45:00
 * @FilePath: /src/client/board/Board.jsx
 */
import { memo, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { boardHeight } from '../../shared/layout.js'
import { appLive } from '../app.js'
import { ErrorBoundary } from '../ErrorBoundary.jsx'
import { t, useLocaleTick } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { createLiveClient } from '../live.js'
import { badgeText, notifyStore } from '../notify.js'
import { Overlays } from '../overlays/Overlays.jsx'
import { reportBoardMounted, reportCardsLoaded } from '../probe.js'
import { prefsStore } from '../section/store.js'
import { boardStore, filterByProject, isTempView, projectOptions, selectEntries, summarize } from '../store.js'
import { createBoardActions, describeError } from './actions.js'
import { Filters } from './Filters.jsx'
import { Grid } from './Grid.jsx'
import { popupViewIds } from './popupModel.js'
import { createViewTracker } from './viewport.js'

export { describeError }

/** AI 刚建好的卡片高亮多久（毫秒），与样式表里 mcx-spot 动画的时长一致 */
export const SPOTLIGHT_MS = 2000
/** 弹窗所属的卡片在实时连接里登记的作用域名：与看板视口内的卡片取并集上报 */
const POPUP_SCOPE = 'board:popup'

/** 系统是否开了「减少动态效果」；判断不了时按没开 */
function prefersReducedMotion () {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
  } catch {
    return false
  }
}

/**
 * 工具栏：标题、卡片数与隐藏数、锁定布局、通知、导出看板、一键排版、新建卡片
 * @param {{ summary: { visible: number, hidden: number } | null, overLimit: number | null, locked: boolean, canArrange: boolean, arrangeWhy: string | null, ready: boolean, unread: number, notifyOpen: boolean, actions: any, onNew: () => void, lang?: unknown }} props
 * summary 为空表示还没有数据，不显示数量；arrangeWhy 是「一键排版」置灰的原因（文案键），没有可说的原因时为 null；
 * unread 是未读通知数；lang 只用来在切换语言时重渲染
 */
const Toolbar = memo(function Toolbar ({ summary, overLimit, locked, canArrange, arrangeWhy, ready, unread, notifyOpen, actions, onNew }) {
  const hasCards = summary !== null && summary.visible + summary.hidden > 0
  const badge = badgeText(unread)
  // 置灰的按钮要说得出为什么点不了：悬停看得到，读屏也读得到
  const why = !canArrange && arrangeWhy ? t(arrangeWhy) : null
  return (
    <header className='mc-head'>
      <h1 className='mc-title'>{t('title')}</h1>
      {summary && (
        <span className='mc-sub'>{t('countCards', { n: summary.visible })} · {t('countHidden', { n: summary.hidden })}</span>
      )}
      {overLimit !== null && <span className='mc-tag warn' role='status'>{t('softLimit', { n: overLimit })}</span>}
      <span className='mc-sp' />
      <button className={locked ? 'mc-ibtn on' : 'mc-ibtn'} type='button' disabled={!ready} aria-pressed={locked} title={t(locked ? 'unlockLayout' : 'lockLayout')} aria-label={t('lockLayout')} onClick={actions.toggleLock}><Icon name='lock' /></button>
      {/* 通知与卡片列表无关：列表还没读到、甚至读失败时也能打开 */}
      <button className={notifyOpen ? 'mc-ibtn bell on' : 'mc-ibtn bell'} type='button' title={t('notifications')} aria-label={badge ? t('notificationsUnread', { n: badge }) : t('notifications')} aria-haspopup='dialog' aria-expanded={notifyOpen} onClick={actions.openNotifications}>
        <Icon name='bell' />
        {badge && <span className='mc-dot-n' aria-hidden='true'>{badge}</span>}
      </button>
      <button className='mc-ibtn' type='button' disabled={!hasCards} title={t('exportBoard')} aria-label={t('exportBoard')} onClick={() => actions.exportCards()}><Icon name='export' /></button>
      <button className='mc-btn' type='button' disabled={!canArrange} title={why ?? undefined} aria-describedby={why ? 'mcx-arrange-why' : undefined} onClick={actions.arrange}><Icon name='arrange' />{t('autoArrange')}</button>
      {why && <span id='mcx-arrange-why' className='mc-vh'>{why}</span>}
      <button className='mc-btn pri' type='button' disabled={!ready} onClick={onNew}><Icon name='plus' />{t('newCard')}</button>
    </header>
  )
})

/**
 * 空看板：引导语，主按钮是「新建卡片」（看板真正的用法），「填充示例卡片」是次要的
 * @param {{ seed: { status: string, done: number, total: number, error: any }, onSeed: () => void, onNew: () => void }} props
 */
function EmptyState ({ seed, onSeed, onNew }) {
  const running = seed.status === 'running'
  return (
    <div className='mc-state'>
      <h2>{t('emptyTitle')}</h2>
      <p>{t('emptyIntro')}</p>
      {seed.status === 'error' && (
        <p className='mc-err' role='alert'>{t('seedFailed', { done: seed.done, total: seed.total, error: describeError(seed.error) })}</p>
      )}
      <div className='mc-row'>
        <button className='mc-btn pri' type='button' disabled={running} onClick={onNew}><Icon name='plus' />{t('newCard')}</button>
        <button className='mc-btn' type='button' disabled={running} onClick={onSeed}>{t('seedSamples')}</button>
        {running && <span role='status'>{t('seeding', { done: seed.done, total: seed.total })}</span>}
      </div>
    </div>
  )
}

/**
 * 看板主体。store 由外部传入，渲染测试可以注入带示例数据的仓库而不走网络
 * @param {{ store: ReturnType<typeof import('../store.js').createBoardStore>, notify?: ReturnType<typeof import('../notify.js').createNotifyStore>, live?: ReturnType<typeof createLiveClient>, prefs?: { load: Function, toastEnabled: () => boolean } }} props
 * notify 是通知仓库，缺省用页面的单例；live 是应用级的实时连接，没给时看板自己建一条、卸载时断开（单独挂载看板时用）；
 * prefs 是插件设置仓库，看板从它读「页面内轻提示」开关
 */
export function BoardView ({ store, notify = notifyStore, live, prefs = prefsStore }) {
  const lang = useLocaleTick()
  // 订阅的是看板级快照：某张卡片的数据推送只会让那张卡片重渲染，不会走到这里
  const state = useSyncExternalStore(store.subscribeBoard, store.getBoardState, store.getBoardState)
  // 只订阅未读数：通知列表的变化（弹层自己订阅）不会让整个看板重渲染
  const unread = useSyncExternalStore(notify.subscribe, notify.getUnread, notify.getUnread)
  const { status, list, filter, project, projects, seed, error, locked, draft, overlay, toast, spotlight } = state
  const actions = useMemo(() => createBoardActions({ store, notify, prefs }), [store, notify, prefs])
  const tracker = useMemo(() => createViewTracker(), [])
  const pageRef = useRef(null)
  const scrollRef = useRef(null)
  /** 这次挂载用的实时连接（应用级的，或看板自己建的那条），弹窗的可见性登记要用 */
  const liveRef = useRef(null)

  useEffect(() => {
    // 每次挂载都拉一次：首次是加载，之后（切走再切回来）是静默刷新
    Promise.resolve(store.load()).then(() => reportCardsLoaded(store.getState()), () => reportCardsLoaded(store.getState()))
  }, [store])

  useEffect(() => {
    // 项目列表每次挂载都拉一次（工作区可能在别处增删了）；读不到就按没有项目处理
    Promise.resolve(store.loadProjects()).catch(() => {})
    // 插件设置也是：「页面内轻提示」的开关可能在设置面板或别的窗口里改过；读不到就按开着算
    try { Promise.resolve(prefs.load()).catch(() => {}) } catch {}
    // 开发期探测：宿主开了诊断才会把健康信息记进 dev.log
    reportBoardMounted()
  }, [store, prefs])

  useEffect(() => {
    // 实时连接是应用级的，插件加载后就连着；看板挂载期间把它切成可见，并把视口内的卡片交给它上报
    tracker.setRoot(scrollRef.current)
    // 记下这次挂载的时刻：之后才由 AI 建出来的卡片会被滚动到可见并高亮；切走期间建好的不打扰，回来照常刷新即可
    store.setViewing(Date.now())
    const own = live ? null : createLiveClient({ store, notify })
    const client = live ?? own
    liveRef.current = client
    tracker.setOnChange(ids => client.setIds(ids))
    // 入口没能把连接启动起来（比如 apply 中途出错）时在这里补上；已经启动的话这一句什么也不做
    client.start()
    client.setBoardShown(true)
    client.setIds(tracker.ids())
    // 看板显示期间来了新通知：弹一条轻提示。页面在后台时不弹，回来时角标和铃铛上的数字已经说明了
    const offArrival = notify.onArrival(item => {
      let hidden = false
      try { hidden = document.visibilityState === 'hidden' } catch {}
      if (!hidden) actions.notifyArrived(item)
    })
    return () => {
      offArrival()
      tracker.setOnChange(null)
      tracker.disconnect()
      liveRef.current = null
      // 弹窗的可见性登记随看板一起撤掉：应用级的连接留着，不撤的话宿主会一直给那张卡片推数据
      try { client.setScope?.(POPUP_SCOPE, null) } catch {}
      // 自己建的连接随看板断开；应用级的连接留着收通知，只告诉宿主看板不显示了
      if (own) own.stop()
      else client.setBoardShown(false)
      store.setViewing(null)
      // 仓库是单例，页面卸载后状态还在：菜单的位置、提示的定时器都只对这一次挂载有意义，一并收掉
      store.closeOverlay()
      store.dismissToast()
    }
  }, [store, tracker, notify, live, actions])

  // 弹窗开着的期间，它所属的卡片即使滚出视口也要算作可见（并入可见卡片上报），否则宿主不再推数据、弹窗里的内容会停更；关掉后恢复
  const popupCard = popupViewIds(overlay)?.[0] ?? null
  useEffect(() => {
    if (popupCard === null) return undefined
    try { liveRef.current?.setScope?.(POPUP_SCOPE, [popupCard]) } catch {}
    return () => { try { liveRef.current?.setScope?.(POPUP_SCOPE, null) } catch {} }
  }, [popupCard])

  useEffect(() => {
    if (!spotlight) return undefined
    // 标记直接打在节点上（和拖拽时的 data-dragging 一样）：卡片是按 id 订阅、带 memo 的，不值得为两秒的描边多传一个属性
    let node = null
    try {
      node = [...(scrollRef.current?.querySelectorAll('[data-card-id]') ?? [])].find(el => el.getAttribute('data-card-id') === spotlight.id) ?? null
      // 当前筛选下看不到这张卡片时什么都不做，不替用户换筛选
      if (node) {
        node.setAttribute('data-new', '')
        // 居中而不是贴边：贴着视口边缘时描边的光晕会被裁掉一半
        node.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
      }
    } catch {}
    const timer = setTimeout(() => store.clearSpotlight(spotlight.seq), SPOTLIGHT_MS)
    return () => {
      clearTimeout(timer)
      try { node?.removeAttribute('data-new') } catch {}
    }
  }, [store, spotlight])

  useEffect(() => {
    // Ctrl / ⌘ + Z 撤销最近一次操作。监听放在 document 上：隐藏或删除卡片后，原来聚焦的卡片已经不在了，
    // 焦点落回 body，挂在看板节点上的按键处理收不到这次按键
    function onKey (event) {
      if (String(event.key ?? '').toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
      const target = event.target
      // 只管看板自己的地盘：焦点在看板里，或者哪儿都不在；宿主其他区域的按键不碰
      if (target !== document.body && !pageRef.current?.contains(target)) return
      // 输入框有自己的撤销；开着浮层时也不抢
      if (store.getState().overlay !== null || target.closest?.('input, textarea, select, [contenteditable]')) return
      event.preventDefault()
      actions.undoLast()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [store, actions])

  const summary = useMemo(() => summarize(list), [list])
  // 筛选栏上标签的数字是在项目筛选的结果里数的：选了项目之后，标签旁边就是这个项目下的张数
  const scoped = useMemo(() => summarize(filterByProject(list, project)), [list, project])
  const options = useMemo(() => projectOptions(list, projects.list), [list, projects])
  // 缓存筛选结果：只有列表或筛选变了才重算，拖拽时的让位预览不会触发它
  const entries = useMemo(() => selectEntries(list, filter, project), [list, filter, project])
  const onFilter = useCallback(next => store.setFilter(next), [store])
  const onProject = useCallback(anchor => store.openOverlay({ kind: 'projects', ...anchor }), [store])
  const onNew = useCallback(() => store.openOverlay({ kind: 'create' }), [store])
  const ready = status === 'ready'
  const hasCards = ready && list.length > 0
  // 按标签 / 按项目 / 已隐藏是临时排出来的视图，位置不是保存的位置：在里面拖动、排版会把被筛掉的卡片挤乱
  const canDrag = !locked && !isTempView(state)
  // 「一键排版」置灰时的原因：布局锁着，或者正在筛选视图里。没有卡片可排时不必解释
  const arrangeWhy = hasCards && summary.visible > 0 ? (locked ? 'arrangeLocked' : (isTempView(state) ? 'dragFiltered' : null)) : null

  let body
  if (status === 'error') {
    body = (
      <div className='mc-state' role='alert'>
        <h2>{t('loadFailedTitle')}</h2>
        <p>{describeError(error)}</p>
        <button className='mc-btn' type='button' onClick={() => store.load()}><Icon name='refresh' />{t('retry')}</button>
      </div>
    )
  } else if (!ready) {
    body = (
      <div className='mc-state' role='status' aria-busy='true'>
        <div className='mc-loadbar' />
        <p>{t('loading')}</p>
      </div>
    )
  } else if (!hasCards) {
    body = <EmptyState seed={seed} onSeed={() => store.seedSamples()} onNew={onNew} />
  } else {
    const hiddenView = filter.kind === 'hidden'
    body = (
      <>
        {error && (
          <div className='mc-note gap' role='alert'>
            <Icon name='warn' />
            <span>{t('loadFailedTitle')}：{describeError(error)}</span>
            <span className='mc-sp' />
            <button className='mc-btn sm' type='button' onClick={() => store.load()}>{t('retry')}</button>
          </div>
        )}
        {seed.status === 'error' && (
          <div className='mc-note gap' role='alert'>
            <Icon name='warn' />
            <span>{t('seedFailed', { done: seed.done, total: seed.total, error: describeError(seed.error) })}</span>
          </div>
        )}
        <Grid
          store={store}
          actions={actions}
          tracker={tracker}
          entries={entries}
          draft={draft}
          label={hiddenView ? t('hiddenRegion') : t('cardsRegion')}
          canDrag={canDrag}
          locked={locked}
          menuId={overlay?.kind === 'menu' ? overlay.id : null}
          lang={lang}
          pageRef={pageRef}
        >
          {hiddenView && (
            <p className='mc-hint' style={{ '--y': boardHeight(entries.map(entry => entry.layout)) + 1 }}>
              {entries.length > 0 ? t('hiddenHint') : t('emptyHidden')}
            </p>
          )}
          {!hiddenView && entries.length === 0 && <p className='mc-hint' style={{ '--y': 1 }}>{t('emptyFilter')}</p>}
        </Grid>
      </>
    )
  }

  return (
    <div className='mc-page' ref={pageRef}>
      <div className='mc-scroll' ref={scrollRef}>
        <Toolbar
          summary={ready ? summary : null}
          overLimit={ready && list.length > state.softLimit ? state.softLimit : null}
          locked={locked}
          // 一键排版改的是保存的位置；在临时视图里点了看不出变化，所以只在「全部」下可用
          canArrange={hasCards && canDrag && summary.visible > 0}
          arrangeWhy={arrangeWhy}
          ready={ready}
          unread={unread}
          notifyOpen={overlay?.kind === 'notify'}
          actions={actions}
          onNew={onNew}
          lang={lang}
        />
        {hasCards && <Filters summary={scoped} filter={filter} project={project} options={options} projectOpen={overlay?.kind === 'projects'} live={state.live.status} onChange={onFilter} onProject={onProject} lang={lang} />}
        {body}
      </div>
      <Overlays store={store} actions={actions} notify={notify} overlay={overlay} toast={toast} seeding={seed.status === 'running'} />
    </div>
  )
}

/**
 * 主区页面（注册到宿主 main 槽位的组件）。
 * 最外层包错误边界：这个页面跑在用户正在使用的界面里，渲染出错时显示一行提示，而不是让槽位变成空白
 */
export function Board () {
  return (
    <div className='mcx'>
      <ErrorBoundary fallback={message => <p className='mc-crash' role='alert'>{t('boardCrashed', { error: message })}</p>}>
        <BoardView store={boardStore} notify={notifyStore} live={appLive} />
      </ErrorBoundary>
    </div>
  )
}
