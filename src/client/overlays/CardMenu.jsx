/*
 * @Description: 菜单：卡片菜单（右键或「更多」按钮，含「关联项目」子菜单）与筛选栏的项目下拉。贴近指针 / 按钮摆放并在边界翻转，方向键与回车可操作，Esc 或点击外部关闭
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/CardMenu.jsx
 */
import { useRef, useState, useSyncExternalStore } from 'react'
import { useCardBusy, useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { projectOptions } from '../store.js'
import { menuItems, menuPosition, menuSize, nextMenuIndex, parseProjectKey, projectFilterItems, projectLinkItems } from './menuModel.js'

/**
 * 一列菜单项。带 checked 的项是单选项（当前项打勾），带 count 的项在行尾显示数字
 * @param {{ items: Array<Record<string, any>>, anchor: { x: number, y: number, w?: number, h?: number }, bounds: { w: number, h: number }, label: string, onPick: (key: string) => void, onClose: () => void, onBack?: () => void }} props
 * anchor 与 bounds 都相对看板根节点，在打开菜单时量好，这里只做计算；onBack 给了表示这是子菜单，Esc 与左方向键回上一级
 */
export function MenuList ({ items, anchor, bounds, label, onPick, onClose, onBack }) {
  const ref = useRef(null)
  const [active, setActive] = useState(-1)
  useOverlayFocus(ref)
  useOverlayKeys(ref, onBack ?? onClose)
  const { left, top } = menuPosition({ anchor, size: menuSize(items), bounds })
  const usable = item => item && !item.separator && !item.disabled

  function onKeyDown (event) {
    const { key } = event
    if (key === 'Escape' || key === 'Tab' || (key === 'ArrowLeft' && onBack)) {
      event.preventDefault()
      event.stopPropagation()
      if (key !== 'Tab' && onBack) onBack()
      else onClose()
    } else if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault()
      setActive(nextMenuIndex(items, active, key))
    } else if (key === 'Enter' || key === ' ' || key === 'ArrowRight') {
      event.preventDefault()
      // 右方向键只用来进子菜单，不当成「执行」
      if (usable(items[active]) && (key !== 'ArrowRight' || items[active].more)) onPick(items[active].key)
    }
  }

  const itemId = index => `mcx-menu-${index}`
  return (
    <>
      {/* 透明的垫层：点到菜单外面（包括右键）就关闭，同时挡住下面的卡片不被误点 */}
      <div className='mc-catch' onPointerDown={onClose} onContextMenu={event => { event.preventDefault(); onClose() }} />
      <div
        ref={ref}
        className='mc-menu'
        role='menu'
        aria-label={label}
        aria-activedescendant={active >= 0 ? itemId(active) : undefined}
        tabIndex={-1}
        style={{ left, top }}
        onKeyDown={onKeyDown}
        onContextMenu={event => event.preventDefault()}
      >
        {items.map((item, index) => {
          if (item.separator) return <div key={item.key} className='mc-msep' role='separator' />
          const radio = item.checked !== undefined
          const classes = ['mc-mi']
          if (item.danger) classes.push('danger')
          if (item.disabled) classes.push('off')
          if (index === active) classes.push('on')
          return (
            <div
              key={item.key}
              id={itemId(index)}
              className={classes.join(' ')}
              role={radio ? 'menuitemradio' : 'menuitem'}
              aria-checked={radio ? item.checked : undefined}
              aria-disabled={item.disabled ? true : undefined}
              aria-haspopup={item.more ? 'menu' : undefined}
              title={item.title}
              onPointerEnter={() => { if (usable(item)) setActive(index) }}
              onClick={() => { if (usable(item)) onPick(item.key) }}
            >
              {/* 单选项的图标位用来打勾，没选中的留空占位，文字才对得齐 */}
              {radio ? (item.checked ? <Icon name='check' /> : <span className='mc-i' />) : <Icon name={item.icon} />}
              {/* 项目标题来自宿主：当纯文本显示，太长就截断 */}
              {item.text !== undefined ? <span className='mc-ell'>{item.text}</span> : t(item.label, item.params)}
              {item.count !== undefined && <kbd>{item.count}</kbd>}
              {item.more && <Icon name='chev' size={12} className='mc-arrow' />}
            </div>
          )
        })}
      </div>
    </>
  )
}

/**
 * 卡片菜单
 * @param {{ store: any, actions: any, id: string, anchor: { x: number, y: number, w?: number, h?: number }, bounds: { w: number, h: number }, initialSub?: boolean }} props
 * initialSub 为真时直接停在「关联项目」子菜单（渲染测试用）
 */
export function CardMenu ({ store, actions, id, anchor, bounds, initialSub = false }) {
  const entry = useCardEntry(store, id)
  // 菜单开着的时候刷新结束了，「立即刷新」要跟着恢复可选
  const refreshing = useCardBusy(store, id)
  /** 是否停在「关联项目」子菜单 */
  const [sub, setSub] = useState(initialSub)
  if (!entry) return null
  const { card, runtime } = entry
  const close = () => store.closeOverlay()

  /** 先关菜单再执行：需要打开别的浮层（设置、删除确认）的动作会顶替掉菜单的位置 */
  function run (key) {
    if (key === 'project') {
      setSub(true)
      return
    }
    close()
    switch (key) {
      case 'auth': actions.openAuth(id); break
      case 'refresh': actions.refresh(id); break
      case 'ai': actions.requestAiModify(id); break
      case 'settings': store.openOverlay({ kind: 'settings', id }); break
      case 'duplicate': actions.duplicate(id); break
      case 'pin': actions.togglePin(id); break
      case 'hide': actions.setHidden(id, card.hidden !== true); break
      case 'export': actions.exportCards(id); break
      case 'delete': actions.requestDelete(id); break
      default:
    }
  }

  function link (key) {
    if (key === 'back') {
      setSub(false)
      return
    }
    const picked = parseProjectKey(key)
    if (!picked) return
    close()
    actions.setProject(id, picked.id)
  }

  if (sub) {
    // 项目列表读不到时这里只有「不关联」，不报错
    const items = projectLinkItems(store.getBoardState().projects.list, card.projectId)
    return <MenuList key='project' items={items} anchor={anchor} bounds={bounds} label={t('menuProject')} onPick={link} onClose={close} onBack={() => setSub(false)} />
  }
  return <MenuList key='main' items={menuItems(card, runtime, { refreshing })} anchor={anchor} bounds={bounds} label={t('more')} onPick={run} onClose={close} />
}

/**
 * 筛选栏的项目下拉：全部项目 / 未关联 / 各项目，带卡片数
 * @param {{ store: any, anchor: { x: number, y: number, w?: number, h?: number }, bounds: { w: number, h: number } }} props
 */
export function ProjectMenu ({ store, anchor, bounds }) {
  const state = useSyncExternalStore(store.subscribeBoard, store.getBoardState, store.getBoardState)
  const items = projectFilterItems(projectOptions(state.list, state.projects.list), state.project)
  const close = () => store.closeOverlay()
  return (
    <MenuList
      items={items}
      anchor={anchor}
      bounds={bounds}
      label={t('projectFilter')}
      onClose={close}
      onPick={key => {
        const picked = parseProjectKey(key)
        close()
        if (picked) store.setProject(picked)
      }}
    />
  )
}
