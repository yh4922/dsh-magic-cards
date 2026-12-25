/*
 * @Description: 会话右侧栏的「魔法卡片」面板（注册到宿主 sidebar.right.pane.tab 槽位）：只显示关联到当前会话所在项目的卡片，6 列窄栏现排、不保存位置；卡片、菜单、对话框与抽屉复用看板的实现，全部画在面板内
 * @Author: Yohann
 * @Date: 2026-12-24 21:10:00
 * @FilePath: /src/client/panel/Panel.jsx
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import * as defaultApi from '../api.js'
import { appLive } from '../app.js'
import { createBoardActions, describeError } from '../board/actions.js'
import { Grid } from '../board/Grid.jsx'
import { popupViewIds } from '../board/popupModel.js'
import { createViewTracker } from '../board/viewport.js'
import { ErrorBoundary } from '../ErrorBoundary.jsx'
import { trapTab, useCardBusy, useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { hostBridge } from '../host.js'
import { t, useLocaleTick } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { notifyStore } from '../notify.js'
import { AuthDialog } from '../overlays/AuthDialog.jsx'
import { MenuList } from '../overlays/CardMenu.jsx'
import { CardPopup } from '../overlays/CardPopup.jsx'
import { FieldError } from '../overlays/controls.jsx'
import { DetailDrawer } from '../overlays/DetailDrawer.jsx'
import { DeleteConfirm, ManualSend, ModifyDialog, RefreshConfirm, useSessionLaunch } from '../overlays/Dialogs.jsx'
import { ModelPicker, useModelChoice } from '../overlays/ModelPicker.jsx'
import { SettingsDrawer } from '../overlays/SettingsDrawer.jsx'
import { Toast } from '../overlays/Toast.jsx'
import { boardStore, FILTER_ALL, PROJECT_ALL } from '../store.js'
import { createProjectResolver, PANEL_GRID_STYLE, panelEntries, panelMenuItems, panelScene, projectName } from './model.js'
import { createPanelStore } from './panelStore.js'

/** 面板网格的固定模式：6 列；带上 is-locked 是为了沿用「不显示缩放手柄」的样式 */
const FIXED_GRID = Object.freeze({ className: 'mc-grid g6 is-locked', style: PANEL_GRID_STYLE })

/** 每个面板实例一个编号，用来在实时连接里登记各自视口内的卡片 */
let panelSeq = 0

/**
 * 面板里的卡片菜单：刷新、让 AI 修改、设置、取消关联、隐藏、删除（有内容等着授权时最前面多一项）
 * @param {{ store: any, actions: any, id: string, anchor: object, bounds: object }} props
 */
function PanelCardMenu ({ store, actions, id, anchor, bounds }) {
  const entry = useCardEntry(store, id)
  // 菜单开着的时候刷新结束了，「立即刷新」要跟着恢复可选
  const refreshing = useCardBusy(store, id)
  if (!entry) return null
  const close = () => store.closeOverlay()

  /** 先关菜单再执行：需要打开别的浮层（设置、删除确认）的动作会顶替掉菜单的位置 */
  function run (key) {
    close()
    switch (key) {
      case 'auth': actions.openAuth(id); break
      case 'refresh': actions.refresh(id); break
      case 'ai': actions.requestAiModify(id); break
      case 'settings': store.openOverlay({ kind: 'settings', id }); break
      // 取消关联、隐藏之后这张卡片就从面板里消失了，轻提示会说明去向
      case 'unlink': actions.setProject(id, null); break
      case 'hide': actions.setHidden(id, true); break
      case 'delete': actions.requestDelete(id); break
      default:
    }
  }

  return <MenuList items={panelMenuItems(entry.card, entry.runtime, { refreshing })} anchor={anchor} bounds={bounds} label={t('more')} onPick={run} onClose={close} />
}

/**
 * 面板里的「新建卡片」：只有描述输入、模型选择与开始创建，关联的项目固定为当前项目。
 * 模板、导入 JSON、示例卡片这些在完整看板的新建对话框里，窄栏放不下
 * @param {{ store: any, actions: any, projectId: string, name: string, initial?: { text?: string, busy?: boolean, error?: string | null, manual?: object | null, model?: object } }} props
 */
function PanelCreate ({ store, actions, projectId, name, initial = {} }) {
  const ref = useRef(null)
  const inputRef = useRef(null)
  const [text, setText] = useState(initial.text ?? '')
  const launch = useSessionLaunch(actions, () => store.closeOverlay(), initial)
  const { busy, error, manual } = launch
  const picker = useModelChoice({ initial: initial.model })
  useOverlayFocus(ref)
  // 会话正在创建时不让关：关了之后页面还是会自己跳走，反而莫名其妙
  const close = () => { if (!busy) store.closeOverlay() }
  useOverlayKeys(ref, close)

  function start () {
    if (text.trim() === '') {
      launch.setError(t('createEmpty'))
      try { inputRef.current?.focus() } catch {}
      return
    }
    // 模型列表还没读到、而上次选过模型：这时提交会静默改用默认模型，等列表到了再让提交
    if (picker.waiting) {
      launch.setError(t('modelWait'))
      return
    }
    launch.submit({ kind: 'create', prompt: text, projectId, model: picker.model })
  }

  function onKeyDown (event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    trapTab(event, ref.current)
  }

  return (
    <>
      <div className='mc-scrim' onClick={close} />
      <div ref={ref} className='mc-dialog md' role='dialog' aria-modal='true' aria-label={t('newCard')} aria-busy={busy ? true : undefined} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className='mc-dh'>
          <h2>{t('newCard')}</h2>
          <button className='mc-ibtn sm' type='button' aria-label={t('close')} title={t('close')} disabled={busy} onClick={close}><Icon name='x' /></button>
        </div>
        {manual
          ? <ManualSend actions={actions} manual={manual} onClose={close} />
          : (
            <>
              <div className='mc-db'>
                <div className='mc-f'>
                  <span>{t('createPrompt')}</span>
                  <textarea
                    ref={inputRef}
                    className='mc-in'
                    data-autofocus=''
                    aria-label={t('createPrompt')}
                    aria-invalid={error ? true : undefined}
                    value={text}
                    placeholder={t('createPlaceholder')}
                    readOnly={busy}
                    onChange={event => {
                      setText(event.target.value)
                      launch.setError(null)
                    }}
                    onKeyDown={event => {
                      // Ctrl / ⌘ + 回车直接提交；单按回车是换行
                      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault()
                        start()
                      }
                    }}
                  />
                  <FieldError text={error} />
                </div>
                <ModelPicker picker={picker} disabled={busy} />
                {/* 项目名来自宿主的工作区，当纯文本显示 */}
                <p><Icon name='folder' size={12} className='mc-proj' /> {t('panelCreateLinked', { name })}</p>
              </div>
              <div className='mc-df'>
                <span className='mc-sp' />
                <button className='mc-btn' type='button' disabled={busy} onClick={close}>{t('cancel')}</button>
                <button className='mc-btn pri' type='button' disabled={busy || picker.waiting} title={picker.waiting ? t('modelWait') : undefined} onClick={start}>{busy ? t('sessionStarting') : t('createStart')}</button>
              </div>
              {busy && <div className='mc-loadbar mc-dlgbar' role='progressbar' aria-label={t('sessionStarting')} />}
            </>
            )}
      </div>
    </>
  )
}

/**
 * 面板的浮层出口：菜单、确认框、授权、让 AI 修改、详情与设置抽屉、紧凑版新建，外加轻提示。全部画在面板根节点内部
 * @param {{ store: any, actions: any, overlay: { kind: string, id?: string, anchor?: object, bounds?: object, initial?: object } | null, toast: object | null, projectId: string | null, name: string }} props
 */
function PanelOverlays ({ store, actions, overlay, toast, projectId, name }) {
  let layer = null
  // key 带上卡片 id：从一张卡片的抽屉直接换到另一张时重新挂载，表单和页签不会串
  if (overlay?.kind === 'menu') layer = <PanelCardMenu key={`menu:${overlay.id}`} store={store} actions={actions} id={overlay.id} anchor={overlay.anchor} bounds={overlay.bounds} />
  else if (overlay?.kind === 'confirmRefresh') layer = <RefreshConfirm key={`refresh:${overlay.id}`} store={store} actions={actions} id={overlay.id} />
  else if (overlay?.kind === 'detail') layer = <DetailDrawer key={`detail:${overlay.id}`} store={store} actions={actions} id={overlay.id} initialRuns={overlay.initial?.runs} />
  else if (overlay?.kind === 'settings') layer = <SettingsDrawer key={`settings:${overlay.id}`} store={store} actions={actions} id={overlay.id} initial={overlay.initial} />
  else if (overlay?.kind === 'confirmDelete') layer = <DeleteConfirm key={`delete:${overlay.id}`} store={store} actions={actions} id={overlay.id} />
  else if (overlay?.kind === 'aiModify') layer = <ModifyDialog key={`modify:${overlay.id}`} store={store} actions={actions} id={overlay.id} initial={overlay.initial} />
  else if (overlay?.kind === 'auth') layer = <AuthDialog key={`auth:${overlay.id}`} store={store} actions={actions} id={overlay.id} initial={overlay.initial} />
  // 卡片弹窗挂在面板自己的浮层里：宽度按面板收窄（样式表里是百分比上限），不会盖到主区
  else if (overlay?.kind === 'popup') layer = <CardPopup key={`popup:${overlay.id}:${overlay.popup}`} store={store} actions={actions} id={overlay.id} popup={overlay.popup} auth={overlay.auth === true} />
  else if (overlay?.kind === 'panelCreate' && projectId) layer = <PanelCreate key='create' store={store} actions={actions} projectId={projectId} name={name} initial={overlay.initial} />
  return (
    <>
      {layer && <div className='mc-ov'>{layer}</div>}
      <Toast store={store} toast={toast} />
    </>
  )
}

/**
 * 面板主体。仓库、连接与接口由外部传入，渲染测试可以注入带数据的仓库而不走网络
 * @param {{ store: ReturnType<typeof import('../store.js').createBoardStore>, live?: { start: Function, setScope: Function } | null, sessionId: string | null, visible?: boolean, api?: typeof defaultApi, host?: typeof hostBridge, notify?: typeof notifyStore, initial?: { resolve?: object, overlay?: object } }} props
 * store 是看板仓库（卡片与项目和看板是同一份）；live 是应用级的实时连接；sessionId 是这个面板所在的会话；
 * visible 为假表示页签没被选中或右侧栏收起了；initial 是初始状态（渲染测试里直接摆出某个状态）
 */
export function PanelView ({ store: base, live = null, sessionId, visible = true, api = defaultApi, host = hostBridge, notify = notifyStore, initial }) {
  const lang = useLocaleTick()
  const store = useMemo(() => {
    const scoped = createPanelStore(base)
    if (initial?.overlay) scoped.openOverlay(initial.overlay)
    return scoped
    // initial 只在创建这一份外观时用一次，不作为依赖
  }, [base])
  // 订阅的是看板级快照：某张卡片的数据推送只会让那张卡片重渲染，不会走到这里
  const state = useSyncExternalStore(store.subscribeBoard, store.getBoardState, store.getBoardState)
  const actions = useMemo(() => createBoardActions({ store, api, host, notify, surface: 'panel' }), [store, api, host, notify])
  const tracker = useMemo(() => createViewTracker(), [])
  const scope = useMemo(() => `panel:${++panelSeq}`, [])
  const pageRef = useRef(null)
  const scrollRef = useRef(null)

  /** 当前会话属于哪个项目 */
  const [resolved, setResolved] = useState(() => initial?.resolve ?? { status: 'idle', sessionId: null, projectId: null, error: null })
  const resolver = useMemo(() => createProjectResolver({ api, onChange: setResolved }), [api])
  useEffect(() => {
    // 会话切换时重新解析；上一次的请求随即作废，晚到的结果不会盖掉新的
    resolver.run(sessionId)
    return () => resolver.cancel()
  }, [resolver, sessionId])

  useEffect(() => {
    if (!visible) return
    // 每次显示都拉一次：首次是加载，之后（页签切回来）是静默刷新。项目列表读不到就按没有项目名处理
    Promise.resolve(base.load()).catch(() => {})
    Promise.resolve(base.loadProjects()).catch(() => {})
  }, [base, visible])

  useEffect(() => {
    if (!visible) return undefined
    // 面板显示期间把自己视口内的卡片并进实时连接的上报；隐藏、会话切走或卸载时撤掉，不让宿主白白采样
    tracker.setRoot(scrollRef.current)
    store.setViewing(Date.now())
    try {
      // 入口没能把连接启动起来时在这里补上；已经启动的话这一句什么也不做
      live?.start()
      tracker.setOnChange(ids => live?.setScope(scope, ids))
      live?.setScope(scope, tracker.ids())
    } catch {}
    return () => {
      tracker.setOnChange(null)
      tracker.disconnect()
      try { live?.setScope(scope, null) } catch {}
      store.setViewing(null)
    }
  }, [store, tracker, live, scope, visible])

  // 弹窗开着的期间，它所属的卡片即使滚出了面板的视口也要算作可见：单独登记一个作用域并进上报，关掉后撤掉
  const popupCard = popupViewIds(state.overlay)?.[0] ?? null
  useEffect(() => {
    if (!visible || popupCard === null) return undefined
    try { live?.setScope(`${scope}:popup`, [popupCard]) } catch {}
    return () => { try { live?.setScope(`${scope}:popup`, null) } catch {} }
  }, [live, scope, visible, popupCard])

  const projectId = resolved.status === 'ready' ? resolved.projectId : null
  // 缓存筛选与排布的结果：只有列表或项目变了才重算
  const entries = useMemo(() => panelEntries(state.list, projectId), [state.list, projectId])
  const scene = panelScene(resolved, state, entries.length)
  const name = projectName(projectId, state.projects) ?? t('panelProjectUnnamed')

  /** 切到主区的完整看板。先把看板的筛选摆好再切：它挂载时直接就是要看的那个视图 */
  const openBoard = useCallback(project => {
    try {
      base.setFilter(FILTER_ALL)
      base.setProject(project)
    } catch {}
    let ok = false
    try { ok = host.showBoard() === true } catch {}
    if (!ok) store.showToast({ text: t('panelBoardFailed') })
  }, [base, host, store])
  const openProjectBoard = () => openBoard(projectId ? { kind: 'id', id: projectId } : PROJECT_ALL)
  const onNew = () => store.openOverlay({ kind: 'panelCreate' })

  let body
  if (scene.kind === 'loading') {
    body = (
      <div className='mc-state' role='status' aria-busy='true'>
        <div className='mc-loadbar' />
        <p>{t('loading')}</p>
      </div>
    )
  } else if (scene.kind === 'error') {
    const fromResolve = scene.from === 'resolve'
    body = (
      <div className='mc-state' role='alert'>
        <h2>{t(fromResolve ? 'panelResolveFailed' : 'loadFailedTitle')}</h2>
        <p>{describeError(scene.error)}</p>
        <button className='mc-btn' type='button' onClick={() => (fromResolve ? resolver.run(sessionId) : base.load())}><Icon name='refresh' />{t('retry')}</button>
      </div>
    )
  } else if (scene.kind === 'noProject') {
    body = (
      <div className='mc-state'>
        <h2>{t('panelNoProjectTitle')}</h2>
        <p>{t('panelNoProjectIntro')}</p>
        <button className='mc-btn' type='button' onClick={() => openBoard(PROJECT_ALL)}><Icon name='arrange' />{t('panelOpenBoard')}</button>
      </div>
    )
  } else if (scene.kind === 'empty') {
    body = (
      <div className='mc-state'>
        <h2>{t('panelEmptyTitle', { name })}</h2>
        <p>{t('panelEmptyIntro')}</p>
        <div className='mc-row'>
          <button className='mc-btn pri' type='button' onClick={onNew}><Icon name='plus' />{t('newCard')}</button>
          <button className='mc-btn' type='button' onClick={() => openBoard(PROJECT_ALL)}>{t('panelGoLink')}</button>
        </div>
      </div>
    )
  } else {
    body = (
      <>
        {state.error && (
          <div className='mc-note gap' role='alert'>
            <Icon name='warn' />
            <span>{t('loadFailedTitle')}：{describeError(state.error)}</span>
            <span className='mc-sp' />
            <button className='mc-btn sm' type='button' onClick={() => base.load()}>{t('retry')}</button>
          </div>
        )}
        <Grid
          store={store}
          actions={actions}
          tracker={tracker}
          entries={entries}
          draft={null}
          label={t('panelCards')}
          canDrag={false}
          locked
          menuId={state.overlay?.kind === 'menu' ? state.overlay.id : null}
          lang={lang}
          pageRef={pageRef}
          fixed={FIXED_GRID}
        />
        <p className='mc-foot'>
          {t('panelFoot', { name })}
          <button className='mc-a mc-linkbtn' type='button' onClick={() => openBoard(PROJECT_ALL)}>{t('panelViewAll')}</button>
        </p>
      </>
    )
  }

  return (
    <div className='mc-page side' ref={pageRef}>
      <div className='mc-scroll side' ref={scrollRef}>
        <header className='mc-head'>
          {projectId
            ? (
              <>
                <Icon name='folder' className='mc-proj' />
                {/* 项目名来自宿主的工作区，当纯文本显示，太长就截断 */}
                <h1 className='mc-title sm' title={name}>{name}</h1>
                {state.status === 'ready' && <span className='mc-sub'>{t('panelLinked', { n: entries.length })}</span>}
              </>
              )
            : <h1 className='mc-title sm'>{t('nav')}</h1>}
          <span className='mc-sp' />
          <button className='mc-ibtn' type='button' title={t('panelOpenBoard')} aria-label={t('panelOpenBoard')} onClick={openProjectBoard}><Icon name='arrange' /></button>
          {projectId && <button className='mc-btn pri' type='button' onClick={onNew}><Icon name='plus' />{t('newCard')}</button>}
        </header>
        {body}
      </div>
      <PanelOverlays store={store} actions={actions} overlay={state.overlay} toast={state.toast} projectId={projectId} name={name} />
    </div>
  )
}

/**
 * 这个页签此刻是否显示着。宿主给页签正文一个 useTabInfo Hook，tab.visible 为假表示页签没被选中、右侧栏收起了，或所在的会话不在屏幕上。
 * 宿主没给这个 Hook（版本较旧）时按显示着算：正文默认只在可见时才挂载
 * @param {unknown} useTabInfo
 * @returns {boolean}
 */
function useTabVisible (useTabInfo) {
  if (typeof useTabInfo !== 'function') return true
  try {
    return useTabInfo()?.tab?.visible !== false
  } catch {
    // 页签正在被关掉的那一下宿主会抛「页签不存在」，按不可见处理
    return false
  }
}

/** 接上宿主给的会话 id 与页签可见性 */
function PanelHost ({ sessionId, useTabInfo }) {
  const visible = useTabVisible(useTabInfo)
  return <PanelView store={boardStore} live={appLive} sessionId={sessionId} visible={visible} />
}

/**
 * 右侧栏页签的正文（注册到宿主 sidebar.right.pane.tab 槽位的组件）。宿主按会话各渲染一份，属性里带着这个会话的 id。
 * 画在宿主的右侧栏里，不在看板根节点内，所以自己带上 .mcx 根节点与错误边界
 * @param {{ sessionId?: string, useTabInfo?: Function }} props
 */
export function PanelTab (props) {
  const sessionId = typeof props?.sessionId === 'string' && props.sessionId ? props.sessionId : null
  return (
    <div className='mcx mcx-side'>
      {/* 换了会话就给出过错的面板一次重新渲染的机会 */}
      <ErrorBoundary resetKey={sessionId} fallback={message => <p className='mc-crash' role='alert'>{t('boardCrashed', { error: message })}</p>}>
        <PanelHost sessionId={sessionId} useTabInfo={props?.useTabInfo} />
      </ErrorBoundary>
    </div>
  )
}
