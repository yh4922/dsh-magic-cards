/*
 * @Description: 卡片网格：12 列 CSS 网格；指针拖拽与右下角缩放、目标格占位框、其余卡片让位的过渡动画，以及卡片上的点击 / 右键 / 键盘入口、组件级点击与沙箱动作请求的统一出口。右侧栏面板用它的固定模式（6 列、不可拖拽缩放）
 * @Author: Yohann
 * @Date: 2026-12-24 16:40:00
 * @FilePath: /src/client/board/Grid.jsx
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { t } from '../i18n.js'
import { SandboxActContext } from '../widgets/HtmlView.jsx'
import { widgetHit } from '../widgets/Slot.jsx'
import { CardSlot } from './Card.jsx'
import { dragCancel, dragEnd, dragMove, dragPreview, startDrag } from './drag.js'
import { GRID_STYLE, gridMetrics } from './geometry.js'
import { rowWhere, VIEW_BASE } from './popupModel.js'

/** 在这些元素上按下不触发拖拽，交给它们自己处理点击 */
const INTERACTIVE = 'button, a, input, textarea, select, label, summary, [role="button"], [contenteditable=""], [contenteditable="true"], [data-no-drag]'
/** 「更多」按钮与菜单之间留的缝 */
const MENU_GAP = 4
/** 卡片右下角这么大的一块（像素）都算缩放手柄：手柄图标只有两道斜线，照着线条点太难 */
const GRIP_ZONE = 20

/**
 * 动作交给宿主执行期间，在卡片上打一个忙碌标记（样式表据此给出轻微的反馈）。
 * 直接改节点属性而不走状态：卡片是按 id 订阅、带 memo 的，不值得为一次点击多传一个属性
 * @param {Element | null} el 卡片根节点
 * @param {unknown} pending 动作收尾后结束的 Promise
 * @param {() => boolean} [stillBusy] 动作收尾时这张卡片是不是还在「立即刷新」：那个标记由卡片自己渲染，还在刷新就不能替它摘掉
 */
function markBusy (el, pending, stillBusy) {
  if (!el) return
  try { el.setAttribute('data-busy', '') } catch {}
  const done = () => { try { if (stillBusy?.() !== true) el.removeAttribute('data-busy') } catch {} }
  Promise.resolve(pending).then(done, done)
}

/**
 * 这次按下是不是落在缩放手柄上
 * @param {{ target: Element, clientX: number, clientY: number }} event
 * @param {Element} el 卡片根节点
 * @returns {boolean}
 */
function hitsGrip (event, el) {
  // 已隐藏的卡片不渲染手柄，也就不能缩放
  if (!el.querySelector(':scope > .mc-grip')) return false
  if (event.target.closest('.mc-grip')) return true
  const rect = el.getBoundingClientRect()
  return event.clientX >= rect.right - GRIP_ZONE && event.clientY >= rect.bottom - GRIP_ZONE
}

/**
 * 这次按下是不是落在卡片内滚动区的滚动条上：那是在滚动，不能当成拖卡片
 * @param {{ target: Element, clientX: number }} event
 * @returns {boolean}
 */
function hitsScrollbar (event) {
  const el = event.target
  // 滚动条不是独立的节点，按在上面时事件目标就是滚动容器本身；没有滚动条时 offsetWidth 与 clientWidth 只差边框
  if (!(el.offsetWidth - el.clientWidth - el.clientLeft * 2 > 0)) return false
  return event.clientX >= el.getBoundingClientRect().left + el.clientLeft + el.clientWidth
}

/**
 * 卡片网格
 * @param {{ store: any, actions: any, tracker: any, entries: Array<{ card: any, layout: { x: number, y: number, w: number, h: number } }>, draft: { id: string, kind: string, items: Record<string, { x: number, y: number, w: number, h: number }> } | null, label: string, canDrag: boolean, locked: boolean, menuId: string | null, lang?: unknown, pageRef: { current: HTMLElement | null }, fixed?: { className: string, style: object }, children?: any }} props
 * canDrag 为假时（布局已锁定，或处于按标签 / 已隐藏的临时视图）卡片只能点击；children 用于在网格里追加说明文字；
 * fixed 给了表示这是位置现排、不保存的网格（右侧栏面板）：完全不接指针拖拽，点击走普通的 click，类名与网格变量用它给的
 */
export function Grid ({ store, actions, tracker, entries, draft, label, canDrag, locked, menuId, lang, pageRef, fixed, children }) {
  const gridRef = useRef(null)
  /** 进行中的拖拽：{ session, el, pointerId, scrollEl, point, cleanup }。放在 ref 里，指针每动一下都不触发重渲染 */
  const drag = useRef(null)
  /** 上一次各卡片在网格里的位置，让位动画用它算「从哪儿来」 */
  const flip = useRef({ width: 0, at: new Map(), drop: null })
  // 事件处理函数里要用最新的值，但不想因为它们变化而重建处理函数
  const latest = useRef({ entries, canDrag, locked })
  latest.current = { entries, canDrag, locked }
  /** 动作执行期间给卡片打忙碌标记；收尾时卡片若还在刷新，标记留给刷新那边去摘 */
  const busyWhile = (el, id, pending) => markBusy(el, pending, () => store.isBusy?.(id) === true)
  /** 卡片正文里的沙箱发来的动作请求（已过白名单与限流）：交给操作集按执行规则办，它最多刷新、开详情、开这张卡片的弹窗 */
  const onSandboxAct = useCallback((id, act, origin) => actions.sandboxAct?.(id, act, origin), [actions])

  /**
   * 让位动画（FLIP）：布局变了之后，先用 transform 把卡片放回原来看上去的位置，再放开让它滑到新位置。
   * 过渡时长由样式表里 .mc-card 的 transform 过渡决定；系统开了「减少动态效果」时样式表会关掉过渡，这里无需另行判断
   */
  function playFlip () {
    const grid = gridRef.current
    if (!grid) return
    const memo = flip.current
    const width = grid.clientWidth
    // 窗口宽度变了，记录的位置已经不可比：只更新记录，不做动画
    const comparable = memo.width === width
    const gridRect = grid.getBoundingClientRect()
    const next = new Map()
    const moves = []
    for (const el of grid.querySelectorAll('[data-card-id]')) {
      const id = el.getAttribute('data-card-id')
      const now = { left: el.offsetLeft, top: el.offsetTop }
      next.set(id, now)
      if (!comparable || el.hasAttribute('data-dragging')) continue
      const prev = memo.at.get(id)
      let from = null
      if (memo.drop && memo.drop.id === id) {
        // 刚松手的卡片：从松手时看上去的位置滑到落点
        from = memo.drop
      } else if (prev && (prev.left !== now.left || prev.top !== now.top)) {
        // 上一段动画可能还没走完，把还没走完的那段位移算进来，连续让位时不会跳一下
        const rect = el.getBoundingClientRect()
        from = { left: prev.left + (rect.left - gridRect.left - now.left), top: prev.top + (rect.top - gridRect.top - now.top) }
      }
      if (!from) continue
      const dx = from.left - now.left
      const dy = from.top - now.top
      if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) moves.push({ el, dx, dy })
    }
    memo.width = width
    memo.at = next
    memo.drop = null
    if (moves.length === 0) return
    // 读写分开：先统一写入起点，强制布局一次，再统一放开
    for (const { el, dx, dy } of moves) {
      el.style.transition = 'none'
      el.style.transform = `translate(${dx}px, ${dy}px)`
    }
    void grid.offsetWidth
    for (const { el } of moves) {
      el.style.transition = ''
      el.style.transform = ''
    }
  }

  useLayoutEffect(playFlip)

  /** 结束一次拖拽的善后：解除事件、清掉跟手用的内联样式 */
  function finish (animateBack) {
    const current = drag.current
    if (!current) return
    drag.current = null
    current.cleanup()
    const { el, session } = current
    const grid = gridRef.current
    if (el.hasAttribute('data-dragging')) {
      if (session.kind === 'move' && animateBack && grid) {
        // 记下松手时看上去的位置，交给让位动画从这里滑到落点（或滑回原位）
        const rect = el.getBoundingClientRect()
        const gridRect = grid.getBoundingClientRect()
        flip.current.drop = { id: session.id, left: rect.left - gridRect.left, top: rect.top - gridRect.top }
      }
      el.removeAttribute('data-dragging')
      el.style.transform = ''
      el.style.width = ''
      el.style.height = ''
    }
    grid?.removeAttribute('data-dragging')
  }

  /** 让仓库的变更触发重渲染（动画随之播放）；仓库没有变化时不会重渲染，就手动播一次 */
  function settle (change) {
    const before = store.getBoardState()
    change()
    if (store.getBoardState() === before) playFlip()
  }

  /** 取消拖拽：卡片滑回原位，让位预览作废 */
  function cancelDrag () {
    const current = drag.current
    if (!current) return
    current.session = dragCancel(current.session)
    finish(true)
    settle(() => store.setDraft(null))
  }

  // 看板卸载时如果正拖着，按取消处理，不留全局事件监听
  useEffect(() => () => {
    if (!drag.current) return
    drag.current.cleanup()
    drag.current = null
    store.setDraft(null)
  }, [store])

  /** 指针位置加上滚动容器当前的滚动量 */
  const pointOf = (event, scrollEl) => ({ x: event.clientX, y: event.clientY, scrollX: scrollEl?.scrollLeft ?? 0, scrollY: scrollEl?.scrollTop ?? 0 })

  /** 把会话的最新状态反映到界面：被拖的卡片直接改样式跟手，目标格变了才更新仓库里的让位预览 */
  function reflect (previous) {
    const current = drag.current
    const { session, el } = current
    if (session.phase !== 'active') return
    if (!el.hasAttribute('data-dragging')) {
      el.setAttribute('data-dragging', session.kind)
      gridRef.current?.setAttribute('data-dragging', session.kind)
    }
    if (session.kind === 'move') {
      el.style.transform = `translate(${session.dx}px, ${session.dy}px)`
    } else {
      const { metrics } = session
      el.style.width = `${Math.max(metrics.colWidth, current.size.width + session.dx)}px`
      el.style.height = `${Math.max(metrics.rowHeight, current.size.height + session.dy)}px`
    }
    if (previous.phase !== 'active' || previous.revision !== session.revision) store.setDraft(dragPreview(session))
  }

  function onPointerDown (event) {
    // 固定模式下不建拖拽会话：没有会话就不会捕获指针，文字照常可以选中，点击由 onClick 处理
    if (fixed || event.button !== 0 || drag.current) return
    const grid = gridRef.current
    const el = event.target.closest?.('[data-card-id]')
    if (!grid || !el || !grid.contains(el)) return
    if (event.target.closest(INTERACTIVE)) return
    if (hitsScrollbar(event)) return
    const grip = hitsGrip(event, el)
    const { entries: list, canDrag: enabled } = latest.current
    // 不能调整布局时缩放手柄不起作用，也不当成点击卡片
    if (grip && !enabled) return
    const id = el.getAttribute('data-card-id')
    const scrollEl = grid.closest('.mc-scroll')
    const session = startDrag({
      kind: grip ? 'resize' : 'move',
      id,
      items: list.map(entry => ({ id: entry.card.id, ...entry.layout })),
      metrics: gridMetrics(grid.clientWidth),
      point: pointOf(event, scrollEl),
      enabled
    })
    if (!session) return
    const pointerId = event.pointerId
    // 捕获指针：拖到网格外、甚至窗口外，移动和松手事件仍然送到这张卡片（再冒泡到网格）。
    // 捕获在卡片而不是网格上：捕获期间悬停状态跟着捕获目标走，卡片才不会在按下的瞬间丢掉悬停样式
    try { el.setPointerCapture(pointerId) } catch {}
    const onScroll = () => {
      const current = drag.current
      if (!current) return
      const previous = current.session
      current.session = dragMove(previous, { ...current.point, scrollX: scrollEl.scrollLeft, scrollY: scrollEl.scrollTop })
      reflect(previous)
    }
    const onKey = keyEvent => {
      if (keyEvent.key !== 'Escape') return
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      cancelDrag()
    }
    // 兜底：卡片在拖拽途中被移除（别处删除了它）时捕获会失效，松手事件到不了网格。
    // 这个监听排在 React 的处理之后，正常松手时拖拽已经结束，它什么也不做
    const onStray = strayEvent => {
      if (drag.current && strayEvent.pointerId === pointerId) cancelDrag()
    }
    scrollEl?.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerup', onStray)
    window.addEventListener('pointercancel', onStray)
    drag.current = {
      session,
      el,
      pointerId,
      scrollEl,
      point: { x: event.clientX, y: event.clientY },
      size: { width: el.offsetWidth, height: el.offsetHeight },
      cleanup () {
        scrollEl?.removeEventListener('scroll', onScroll)
        window.removeEventListener('keydown', onKey, true)
        window.removeEventListener('pointerup', onStray)
        window.removeEventListener('pointercancel', onStray)
        try { el.releasePointerCapture(pointerId) } catch {}
      }
    }
  }

  function onPointerMove (event) {
    const current = drag.current
    if (!current || event.pointerId !== current.pointerId) return
    current.point = { x: event.clientX, y: event.clientY }
    const previous = current.session
    current.session = dragMove(previous, pointOf(event, current.scrollEl))
    reflect(previous)
  }

  function onPointerUp (event) {
    const current = drag.current
    if (!current || event.pointerId !== current.pointerId) return
    const { session, outcome } = dragEnd(current.session)
    current.session = session
    const moved = current.session.phase === 'moved'
    const el = current.el
    finish(true)
    if (outcome.type === 'click') {
      busyWhile(el, session.id, actions.activate(session.id))
    } else if (outcome.type === 'commit') {
      settle(() => { actions.commitLayout(outcome.changes) })
    } else {
      settle(() => store.setDraft(null))
      // 拖了但不允许拖：说一声原因，免得以为是卡住了
      if (moved) actions.notify(t(latest.current.locked ? 'dragLocked' : 'dragFiltered'))
    }
  }

  function onPointerCancel (event) {
    const current = drag.current
    if (current && event.pointerId === current.pointerId) cancelDrag()
  }

  /** 打开卡片菜单。锚点与看板大小都换算成相对看板根节点的坐标，菜单自己据此决定往哪边展开 */
  function openMenu (id, anchorOf) {
    const page = pageRef.current
    if (!page) return
    const pageRect = page.getBoundingClientRect()
    store.openOverlay({ kind: 'menu', id, anchor: anchorOf(pageRect), bounds: { w: page.clientWidth, h: page.clientHeight } })
  }

  function onContextMenu (event) {
    const el = event.target.closest?.('[data-card-id]')
    if (!el) return
    // 链接和输入框保留浏览器自己的右键菜单（复制链接、粘贴）
    if (event.target.closest('a[href], input, textarea')) return
    event.preventDefault()
    if (drag.current) cancelDrag()
    const id = el.getAttribute('data-card-id')
    // 键盘上的菜单键触发时没有指针位置，改为贴着卡片左上角
    const byKeyboard = event.clientX === 0 && event.clientY === 0
    openMenu(id, pageRect => {
      if (!byKeyboard) return { x: event.clientX - pageRect.left, y: event.clientY - pageRect.top }
      const rect = el.getBoundingClientRect()
      return { x: rect.left - pageRect.left + 12, y: rect.top - pageRect.top + 12 }
    })
  }

  function onClick (event) {
    const el = event.target.closest?.('[data-card-id]')
    if (!el) return
    const id = el.getAttribute('data-card-id')
    const more = event.target.closest('.mc-more')
    if (more) {
      openMenu(id, pageRect => {
        const rect = more.getBoundingClientRect()
        return { x: rect.left - pageRect.left, y: rect.top - pageRect.top, w: rect.width, h: rect.height + MENU_GAP }
      })
      return
    }
    // 卡片里带 data-act 的按钮：恢复显示、查看并授权、去填密钥、内容里的操作按钮。它们都不算点击卡片
    const act = event.target.closest('[data-act]')
    const kind = act?.getAttribute('data-act')
    if (kind === 'restore') actions.setHidden(id, false)
    else if (kind === 'auth') actions.openAuth(id)
    else if (kind === 'secret') actions.openSecret(id, act.getAttribute('data-key') ?? undefined)
    else if (kind === 'widget' || kind === 'row') {
      // 按钮组件、任何带动作的组件包成的可点击区域，或列表里可点的一行；点在区域里的链接、翻页按钮上时由它们自己处理，不算点了这个组件
      const hit = widgetHit(event.target)
      if (hit) busyWhile(el, id, hit.row === undefined ? actions.pressButton(id, hit.index) : actions.pressRow(id, rowWhere(VIEW_BASE, hit.index), hit.row))
    }
    // 可拖拽的网格里「点击卡片」是在指针松开时判定的（没拖动才算）；固定模式没有那条路，在这里接
    else if (fixed && !kind && !event.target.closest(INTERACTIVE)) {
      // 刚拖选完一段文字时松手也会来一次 click，这不是想打开卡片
      let selecting = false
      try { selecting = String(window.getSelection?.() ?? '') !== '' } catch {}
      if (!selecting) busyWhile(el, id, actions.activate(id))
    }
  }

  function onKeyDown (event) {
    // 只处理焦点在卡片本身时的回车 / 空格；焦点在卡片里的按钮、链接上时由它们自己处理
    if (event.key !== 'Enter' && event.key !== ' ') return
    if (!event.target.matches?.('[data-card-id]')) return
    event.preventDefault()
    const id = event.target.getAttribute('data-card-id')
    busyWhile(event.target, id, actions.activate(id))
  }

  const ghost = draft ? draft.items[draft.id] : null
  return (
    <section
      ref={gridRef}
      className={fixed ? fixed.className : (locked ? 'mc-grid is-locked' : 'mc-grid')}
      style={fixed ? fixed.style : GRID_STYLE}
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onContextMenu={onContextMenu}
      onClick={onClick}
      onKeyDown={onKeyDown}
      // 拦掉浏览器自带的拖放（选中的文字、图片），不然它会抢走指针事件
      onDragStart={event => event.preventDefault()}
    >
      {ghost && <div className='mc-ghost' aria-hidden='true' style={{ '--x': ghost.x, '--y': ghost.y, '--w': ghost.w, '--h': ghost.h }} />}
      <SandboxActContext.Provider value={onSandboxAct}>
        {entries.map(entry => {
          const id = entry.card.id
          // 被拖的卡片留在原格，靠内联样式跟手；其余卡片按让位预览摆放
          const layout = draft && draft.id !== id && draft.items[id] ? draft.items[id] : entry.layout
          return <CardSlot key={id} store={store} tracker={tracker} id={id} layout={layout} menuOpen={menuId === id} lang={lang} />
        })}
      </SandboxActContext.Provider>
      {children}
    </section>
  )
}
