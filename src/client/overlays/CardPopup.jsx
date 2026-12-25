/*
 * @Description: 卡片自定义弹窗：居中的对话框，内容由卡片自己的规格决定（内置组件与卡片正文走同一套展开与渲染；自定义内容授权后才进沙箱），数据跟着卡片更新；授权对话框叠在它上面
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /src/client/overlays/CardPopup.jsx
 */
import { useCallback, useEffect, useRef } from 'react'
import { popupTitle, renderViewChildren } from '../board/model.js'
import { findPopup, popupAlive, popupBase, popupFill, rowWhere, widgetWhere } from '../board/popupModel.js'
import { ErrorBoundary } from '../ErrorBoundary.jsx'
import { trapTab, useCardBusy, useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { HtmlView, SandboxActContext } from '../widgets/HtmlView.jsx'
import { isClickable, isRowClickable, widgetHit, WidgetSlot } from '../widgets/Slot.jsx'
import { AuthDialog } from './AuthDialog.jsx'
import { isHtmlGrantedAt, pendingItems } from './authModel.js'

/**
 * 弹窗里的自定义内容：和卡片正文一样，用户授权过才放进沙箱；弹窗的 html 按自己的位置（popups.<id>.view）单独授权，
 * 卡片正文的授权不能代替它。没授权时不渲染任何自定义内容，只有占位和授权入口
 * @param {{ card: any, runtime: any, popup: { id: string, view: any } }} props
 */
function PopupHtml ({ card, runtime, popup }) {
  const html = popup.view.html
  const where = popupBase(popup.id)
  // 内容是空的时候没有东西可授权，也没有东西可运行
  if (typeof html !== 'string' || html.trim() === '') return <div className='mc-sand'><Icon name='canvas' />{t('popupEmpty')}</div>
  if (isHtmlGrantedAt(runtime, where, html)) return <HtmlView card={card} runtime={runtime} html={html} origin='popup' />
  const canAuth = pendingItems(runtime).some(item => item.where === where)
  return (
    <div className='mc-sand'>
      <Icon name='lock' />{t('htmlNeedsAuth')}
      {canAuth && <button className='mc-btn sm' type='button' data-act='auth'>{t('menuAuthPlain')}</button>}
    </div>
  )
}

/**
 * 弹窗里的内置组件：与卡片正文同一个展开函数、同一个组件库。组件拿到的 index 是它在弹窗 view.children 里的位置
 * @param {{ card: any, runtime: any, popup: { id: string, view: any } }} props
 */
function PopupStack ({ card, runtime, popup }) {
  const children = renderViewChildren(popup.view, card, runtime)
  if (children.length === 0) return <p className='mc-sub mc-s12 mc-p0'>{t('popupEmpty')}</p>
  // popup: true 告诉图片组件它在弹窗里（撑满内容区、方向键翻页）；弹窗没有卡片的外观，一律按默认外观渲染
  const ctx = { history: runtime?.history, skin: 'plain', pending: Array.isArray(runtime?.pendingAuth) && runtime.pendingAuth.length > 0, popup: true }
  return children.map((item, index) => <WidgetSlot key={index} item={item} index={index} ctx={ctx} clickable={isClickable(popup.view.children[index])} rowClickable={isRowClickable(popup.view.children[index])} />)
}

/**
 * 卡片弹窗。按卡片 id 订阅：开着的时候数据照常跟着推送更新（所在的看板 / 面板会把这张卡片并入可见卡片上报）。
 * 卡片被删除、被隐藏，或它的 popups 里不再有这个 id 时自己关掉
 * @param {{ store: any, actions: any, id: string, popup: string, auth?: boolean }} props
 * popup 是弹窗 id；auth 为真时授权确认对话框叠在弹窗上面（弹窗里点了「查看并授权」，或点了还没授权的动作），关掉后回到弹窗
 */
export function CardPopup ({ store, actions, id, popup: popupId, auth = false }) {
  const entry = useCardEntry(store, id)
  const busy = useCardBusy(store, id)
  const ref = useRef(null)
  const close = () => store.closeOverlay()
  useOverlayFocus(ref)
  useOverlayKeys(ref, close)
  const alive = popupAlive(entry, popupId)
  useEffect(() => {
    if (!alive) store.closeOverlay()
  }, [alive, store])
  /** 弹窗里的沙箱发来的动作请求（已过白名单与限流）：来源固定记为 popup，执行规则由操作集按它区分 */
  const onSandboxAct = useCallback((cardId, act) => actions.sandboxAct?.(cardId, act, 'popup'), [actions])
  if (!alive) return null

  const { card, runtime } = entry
  const popup = findPopup(card, popupId)
  const title = popupTitle(popup, card, runtime)
  const isHtml = popup.view.type === 'html'
  const classes = ['mc-popup', popup.size]
  if (popupFill(popup)) classes.push('fill')
  if (!title) classes.push('bare')

  /** 动作交给宿主执行期间给弹窗打忙碌标记（与卡片上的是同一个样式），防连点 */
  function busyWhile (pending) {
    const node = ref.current
    if (!node) return
    try { node.setAttribute('data-busy', '') } catch {}
    const done = () => { try { if (store.isBusy?.(id) !== true) node.removeAttribute('data-busy') } catch {} }
    Promise.resolve(pending).then(done, done)
  }

  /** 弹窗内容里的点击统一在这里接（事件委托）：授权入口、按钮组件、带动作的组件、列表里可点的行。组件自己不带回调 */
  function onClick (event) {
    const kind = event.target.closest?.('[data-act]')?.getAttribute('data-act')
    if (kind === 'auth') actions.openAuth(id)
    else if (kind === 'widget' || kind === 'row') {
      const hit = widgetHit(event.target)
      if (!hit) return
      // 位置带着弹窗的前缀：宿主按它在 popups.<id>.view.children 里找到动作
      const base = popupBase(popup.id)
      busyWhile(hit.row === undefined ? actions.pressWidget(id, widgetWhere(base, hit.index)) : actions.pressRow(id, rowWhere(base, hit.index), hit.row))
    }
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

  const busyMark = busy ? { 'data-busy': '', 'aria-busy': true } : null
  return (
    <>
      <div className='mc-scrim' onClick={close} />
      <div ref={ref} className={classes.join(' ')} role='dialog' aria-modal='true' aria-label={title || t('popupLabel')} data-popup-id={popup.id} tabIndex={-1} onKeyDown={onKeyDown} onClick={onClick} {...busyMark}>
        {title && <div className='mc-dh'><h2>{title}</h2></div>}
        {/* 关闭按钮始终在右上角：没有标题栏时它浮在内容上面 */}
        <button className='mc-ibtn sm mc-px' type='button' data-autofocus='' aria-label={t('close')} title={t('close')} onClick={close}><Icon name='x' /></button>
        <div className='mc-pb'>
          {/* 弹窗的规格同样是 AI 写的：渲染出错只影响弹窗自己，原位显示一行提示 */}
          <ErrorBoundary resetKey={entry} fallback={message => <p className='mc-crash' role='alert'>{t('cardCrashed', { error: message })}</p>}>
            <SandboxActContext.Provider value={onSandboxAct}>
              {isHtml ? <PopupHtml card={card} runtime={runtime} popup={popup} /> : <PopupStack card={card} runtime={runtime} popup={popup} />}
            </SandboxActContext.Provider>
          </ErrorBoundary>
        </div>
      </div>
      {auth && <AuthDialog store={store} actions={actions} id={id} onClose={() => store.openOverlay({ kind: 'popup', id, popup: popup.id })} />}
    </>
  )
}
