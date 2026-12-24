/*
 * @Description: 看板页面：工具栏、筛选栏、卡片网格，以及加载中 / 出错 / 空看板三种状态
 * @Author: Yohann
 * @Date: 2026-12-24 15:45:00
 * @FilePath: /src/client/board/Board.jsx
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { boardHeight } from '../../shared/layout.js'
import { request } from '../api.js'
import { ErrorBoundary } from '../ErrorBoundary.jsx'
import { t, useLocaleTick } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { reportBoardMounted, reportCardsLoaded } from '../probe.js'
import { boardStore, selectEntries, summarize } from '../store.js'
import { Filters } from './Filters.jsx'
import { Grid } from './Grid.jsx'

/**
 * 把加载错误说成人话：接口不存在（宿主还没重载插件）和连不上宿主各有明确的提示
 * @param {{ message: string, kind: string, status: number } | null} error
 * @returns {string}
 */
export function describeError (error) {
  if (!error) return ''
  if (error.status === 404) return t('errNotFound')
  if (error.kind === 'network') return t('errNetwork', { error: error.message })
  return t('errGeneric', { error: error.message })
}

/**
 * 工具栏：标题、卡片数与隐藏数、锁定布局 / 通知 / 一键排版（禁用占位）、新建卡片（占位）
 * @param {{ summary: { visible: number, hidden: number } | null, overLimit: number | null }} props
 * summary 为空表示还没有数据，不显示数量
 */
function Toolbar ({ summary, overLimit }) {
  const soon = name => t('comingSoon', { name })
  return (
    <header className='mc-head'>
      <h1 className='mc-title'>{t('title')}</h1>
      {summary && (
        <span className='mc-sub'>{t('countCards', { n: summary.visible })} · {t('countHidden', { n: summary.hidden })}</span>
      )}
      {overLimit !== null && <span className='mc-tag warn'>{t('softLimit', { n: overLimit })}</span>}
      <span className='mc-sp' />
      <button className='mc-ibtn' type='button' disabled title={soon(t('lockLayout'))} aria-label={t('lockLayout')}><Icon name='lock' /></button>
      <button className='mc-ibtn bell' type='button' disabled title={soon(t('notifications'))} aria-label={t('notifications')}><Icon name='bell' /></button>
      <button className='mc-btn' type='button' disabled title={soon(t('autoArrange'))}><Icon name='arrange' />{t('autoArrange')}</button>
      {/* 新建卡片的对话框在 AI 建卡里程碑接入；按钮先保持设计稿的样子，点击暂无动作 */}
      <button className='mc-btn pri' type='button' title={soon(t('newCard'))}><Icon name='plus' />{t('newCard')}</button>
    </header>
  )
}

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
  useLocaleTick()
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState)
  const { status, list, filter, seed, error } = state

  useEffect(() => {
    // 每次挂载都拉一次：首次是加载，之后（切走再切回来）是静默刷新
    Promise.resolve(store.load()).then(() => reportCardsLoaded(store.getState()), () => reportCardsLoaded(store.getState()))
  }, [store])

  useEffect(() => {
    // 开发期探测：看板挂载后把宿主健康信息记进 dev.log，失败不影响页面
    request('/health').then(reportBoardMounted, () => {})
  }, [])

  const summary = useMemo(() => summarize(list), [list])
  // 缓存筛选结果：每一项的对象身份保持稳定，卡片的错误边界靠它判断数据有没有换过
  const entries = useMemo(() => selectEntries(list, filter), [list, filter])
  const ready = status === 'ready'
  const hasCards = ready && list.length > 0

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
        <Grid entries={entries} label={hiddenView ? t('hiddenRegion') : t('cardsRegion')}>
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
    <div className='mc-page'>
      <div className='mc-scroll'>
        <Toolbar summary={ready ? summary : null} overLimit={ready && list.length > state.softLimit ? state.softLimit : null} />
        {hasCards && <Filters summary={summary} filter={filter} onChange={next => store.setFilter(next)} />}
        {body}
      </div>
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
