/*
 * @Description: 看板页面：工具栏、筛选栏、卡片网格与各浮层，以及加载中 / 出错 / 空看板三种状态；挂载期间维持实时连接
 * @Author: Yohann
 * @Date: 2026-12-24 15:45:00
 * @FilePath: /src/client/board/Board.jsx
 */
import { memo, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { boardHeight } from '../../shared/layout.js'
import { request } from '../api.js'
import { ErrorBoundary } from '../ErrorBoundary.jsx'
import { t, useLocaleTick } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { createLiveClient } from '../live.js'
import { Overlays } from '../overlays/Overlays.jsx'
import { reportBoardMounted, reportCardsLoaded } from '../probe.js'
import { boardStore, selectEntries, summarize } from '../store.js'
import { createBoardActions, describeError } from './actions.js'
import { Filters } from './Filters.jsx'
import { Grid } from './Grid.jsx'
import { createViewTracker } from './viewport.js'

export { describeError }

/** AI 刚建好的卡片高亮多久（毫秒），与样式表里 mcx-spot 动画的时长一致 */
export const SPOTLIGHT_MS = 2000

/** 系统是否开了「减少动态效果」；判断不了时按没开 */
function prefersReducedMotion () {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
  } catch {
    return false
  }
}

/**
 * 工具栏：标题、卡片数与隐藏数、锁定布局、通知（占位）、导出看板、一键排版、新建卡片
 * @param {{ summary: { visible: number, hidden: number } | null, overLimit: number | null, locked: boolean, canArrange: boolean, ready: boolean, actions: any, onNew: () => void, lang?: unknown }} props
 * summary 为空表示还没有数据，不显示数量；lang 只用来在切换语言时重渲染
 */
const Toolbar = memo(function Toolbar ({ summary, overLimit, locked, canArrange, ready, actions, onNew }) {
  const soon = name => t('comingSoon', { name })
  const hasCards = summary !== null && summary.visible + summary.hidden > 0
  return (
    <header className='mc-head'>
      <h1 className='mc-title'>{t('title')}</h1>
      {summary && (
        <span className='mc-sub'>{t('countCards', { n: summary.visible })} · {t('countHidden', { n: summary.hidden })}</span>
      )}
      {overLimit !== null && <span className='mc-tag warn' role='status'>{t('softLimit', { n: overLimit })}</span>}
      <span className='mc-sp' />
      <button className={locked ? 'mc-ibtn on' : 'mc-ibtn'} type='button' disabled={!ready} aria-pressed={locked} title={t(locked ? 'unlockLayout' : 'lockLayout')} aria-label={t('lockLayout')} onClick={actions.toggleLock}><Icon name='lock' /></button>
      {/* 通知中心随动作与告警一起接入，先禁用占位 */}
      <button className='mc-ibtn bell' type='button' disabled title={soon(t('notifications'))} aria-label={t('notifications')}><Icon name='bell' /></button>
      <button className='mc-ibtn' type='button' disabled={!hasCards} title={t('exportBoard')} aria-label={t('exportBoard')} onClick={() => actions.exportCards()}><Icon name='export' /></button>
      <button className='mc-btn' type='button' disabled={!canArrange} title={locked ? t('arrangeLocked') : undefined} onClick={actions.arrange}><Icon name='arrange' />{t('autoArrange')}</button>
      <button className='mc-btn pri' type='button' disabled={!ready} onClick={onNew}><Icon name='plus' />{t('newCard')}</button>
    </header>
  )
})

/**
 * 空看板：引导语与「填充示例卡片」
 * @param {{ seed: { status: string, done: number, total: number, error: any }, onSeed: () => void }} props
 */
function EmptyState ({ seed, onSeed }) {
  const running = seed.status === 'running'
  return (
    <div className='mc-state'>
      <h2>{t('emptyTitle')}</h2>
      <p>{t('emptyIntro')}</p>
      {seed.status === 'error' && (
        <p className='mc-err' role='alert'>{t('seedFailed', { done: seed.done, total: seed.total, error: describeError(seed.error) })}</p>
      )}
      <div className='mc-row'>
        <button className='mc-btn pri' type='button' disabled={running} onClick={onSeed}><Icon name='plus' />{t('seedSamples')}</button>
        {running && <span role='status'>{t('seeding', { done: seed.done, total: seed.total })}</span>}
      </div>
    </div>
  )
}

/**
 * 看板主体。store 由外部传入，渲染测试可以注入带示例数据的仓库而不走网络
 * @param {{ store: ReturnType<typeof import('../store.js').createBoardStore> }} props
 */
export function BoardView ({ store }) {
  const lang = useLocaleTick()
  // 订阅的是看板级快照：某张卡片的数据推送只会让那张卡片重渲染，不会走到这里
  const state = useSyncExternalStore(store.subscribeBoard, store.getBoardState, store.getBoardState)
  const { status, list, filter, seed, error, locked, draft, overlay, toast, spotlight } = state
  const actions = useMemo(() => createBoardActions({ store }), [store])
  const tracker = useMemo(() => createViewTracker(), [])
  const pageRef = useRef(null)
  const scrollRef = useRef(null)

  useEffect(() => {
    // 每次挂载都拉一次：首次是加载，之后（切走再切回来）是静默刷新
    Promise.resolve(store.load()).then(() => reportCardsLoaded(store.getState()), () => reportCardsLoaded(store.getState()))
  }, [store])

  useEffect(() => {
    // 开发期探测：看板挂载后把宿主健康信息记进 dev.log，失败不影响页面
    request('/health').then(reportBoardMounted, () => {})
  }, [])

  useEffect(() => {
    // 实时连接只在看板挂载期间保持：视口内的卡片交给它上报，卸载时它会告诉宿主页面已不可见再断开
    tracker.setRoot(scrollRef.current)
    // 记下这次挂载的时刻：之后才由 AI 建出来的卡片会被滚动到可见并高亮；切走期间建好的不打扰，回来照常刷新即可
    store.setViewing(Date.now())
    const live = createLiveClient({ store })
    tracker.setOnChange(ids => live.setIds(ids))
    live.setIds(tracker.ids())
    live.start()
    return () => {
      tracker.setOnChange(null)
      tracker.disconnect()
      live.stop()
      store.setViewing(null)
      // 仓库是单例，页面卸载后状态还在：菜单的位置、提示的定时器都只对这一次挂载有意义，一并收掉
      store.closeOverlay()
      store.dismissToast()
    }
  }, [store, tracker])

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
  // 缓存筛选结果：只有列表或筛选变了才重算，拖拽时的让位预览不会触发它
  const entries = useMemo(() => selectEntries(list, filter), [list, filter])
  const onFilter = useCallback(next => store.setFilter(next), [store])
  const onNew = useCallback(() => store.openOverlay({ kind: 'create' }), [store])
  const ready = status === 'ready'
  const hasCards = ready && list.length > 0
  // 按标签 / 已隐藏是临时排出来的视图，位置不是保存的位置，在里面拖动没有意义
  const canDrag = !locked && filter.kind === 'all'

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
    body = <EmptyState seed={seed} onSeed={() => store.seedSamples()} />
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
          ready={ready}
          actions={actions}
          onNew={onNew}
          lang={lang}
        />
        {hasCards && <Filters summary={summary} filter={filter} live={state.live.status} onChange={onFilter} lang={lang} />}
        {body}
      </div>
      <Overlays store={store} actions={actions} overlay={overlay} toast={toast} seeding={seed.status === 'running'} />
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
        <BoardView store={boardStore} />
      </ErrorBoundary>
    </div>
  )
}
