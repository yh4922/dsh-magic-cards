/*
 * @Description: 卡片菜单（右键或「更多」按钮）：贴近指针 / 按钮摆放并在边界翻转，方向键与回车可操作，Esc 或点击外部关闭
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/CardMenu.jsx
 */
import { useRef, useState } from 'react'
import { useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { menuItems, menuPosition, menuSize, nextMenuIndex } from './menuModel.js'

/**
 * 卡片菜单
 * @param {{ store: any, actions: any, id: string, anchor: { x: number, y: number, w?: number, h?: number }, bounds: { w: number, h: number } }} props
 * anchor 与 bounds 都相对看板根节点，在打开菜单时量好，这里只做计算
 */
export function CardMenu ({ store, actions, id, anchor, bounds }) {
  const entry = useCardEntry(store, id)
  const ref = useRef(null)
  const [active, setActive] = useState(-1)
  useOverlayFocus(ref)
  useOverlayKeys(ref, () => store.closeOverlay())
  if (!entry) return null
  const { card, runtime } = entry
  const items = menuItems(card, runtime)
  const { left, top } = menuPosition({ anchor, size: menuSize(items), bounds })
  const close = () => store.closeOverlay()

  /** 先关菜单再执行：需要打开别的浮层（设置、删除确认）的动作会顶替掉菜单的位置 */
  function run (key) {
    close()
    switch (key) {
      case 'auth': actions.openAuth(id); break
      case 'refresh': actions.refresh(id); break
      case 'ai': actions.requestAiModify(id); break
      case 'settings': store.openOverlay({ kind: 'settings', id }); break
      case 'duplicate': actions.duplicate(id); break
      case 'project': actions.unsupported('menuProject'); break
      case 'pin': actions.togglePin(id); break
      case 'hide': actions.setHidden(id, card.hidden !== true); break
      case 'export': actions.exportCards(id); break
      case 'delete': actions.requestDelete(id); break
      default:
    }
  }

  function onKeyDown (event) {
    const { key } = event
    if (key === 'Escape' || key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault()
      setActive(nextMenuIndex(items, active, key))
    } else if (key === 'Enter' || key === ' ') {
      event.preventDefault()
      if (active >= 0 && items[active] && !items[active].separator) run(items[active].key)
    }
  }

  const itemId = index => `mcx-menu-${index}`
  return (
    <>
      {/* 透明的垫层：点到菜单外面（包括右键）就关闭，同时挡住下面的卡片不被误点 */}
      <div className='mc-catch' onPointerDown={close} onContextMenu={event => { event.preventDefault(); close() }} />
      <div
        ref={ref}
        className='mc-menu'
        role='menu'
        aria-label={t('more')}
        aria-activedescendant={active >= 0 ? itemId(active) : undefined}
        tabIndex={-1}
        style={{ left, top }}
        onKeyDown={onKeyDown}
        onContextMenu={event => event.preventDefault()}
      >
        {items.map((item, index) => {
          if (item.separator) return <div key={item.key} className='mc-msep' role='separator' />
          const classes = ['mc-mi']
          if (item.danger) classes.push('danger')
          if (index === active) classes.push('on')
          return (
            <div
              key={item.key}
              id={itemId(index)}
              className={classes.join(' ')}
              role='menuitem'
              onPointerEnter={() => setActive(index)}
              onClick={() => run(item.key)}
            >
              <Icon name={item.icon} />{t(item.label, item.params)}
            </div>
          )
        })}
      </div>
    </>
  )
}
