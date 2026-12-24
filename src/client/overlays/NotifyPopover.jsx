/*
 * @Description: 通知弹层：按时间倒序列出通知（未读标记、按级别区分的图标底色、「多久之前」），全部已读，点某条定位到对应卡片；含加载中 / 失败 / 空三种状态
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/client/overlays/NotifyPopover.jsx
 */
import { useRef, useSyncExternalStore } from 'react'
import { trapTab, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { Ago } from '../widgets/Ago.jsx'

/** 各级别用的图标：一般消息是铃铛，好消息是对勾，提醒是三角，异常是心跳线 */
const LEVEL_ICONS = { info: 'bell', ok: 'check', warn: 'warn', err: 'pulse' }

/**
 * 通知弹层的内容（不含仓库订阅，渲染测试可以直接给状态）
 * @param {{ state: { status: string, error: { message: string } | null, list: any[], unread: number }, onPick: (item: any) => void, onReadAll: () => void, onRetry: () => void, onClose: () => void }} props
 */
export function NotifyPanel ({ state, onPick, onReadAll, onRetry, onClose }) {
  const ref = useRef(null)
  useOverlayFocus(ref)
  useOverlayKeys(ref, onClose)
  const { status, error, list, unread } = state

  function onKeyDown (event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    trapTab(event, ref.current)
  }

  let body
  if (list.length > 0) {
    body = (
      <div className='mc-pl'>
        {list.map(item => (
          <div
            key={item.id}
            className={item.read ? 'mc-ni' : 'mc-ni new'}
            role='button'
            tabIndex={0}
            onClick={() => onPick(item)}
            onKeyDown={event => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              onPick(item)
            }}
          >
            <span className={item.level === 'info' ? 'ic' : `ic ${item.level}`}><Icon name={LEVEL_ICONS[item.level] ?? 'bell'} /></span>
            <div>
              {/* 标题与正文来自卡片规格和抓取到的数据，只当纯文本显示 */}
              <p>{item.title || item.cardTitle || t('notifications')}{!item.read && <span className='mc-vh'>{t('notifyUnreadMark')}</span>}</p>
              {item.body && <p className='bd'>{item.body}</p>}
              <small>{item.cardTitle && item.title ? <>{item.cardTitle} · </> : null}{item.at !== null && <Ago at={item.at} />}</small>
            </div>
          </div>
        ))}
      </div>
    )
  } else if (status === 'error') {
    body = (
      <div className='mc-pe' role='alert'>
        <p>{t('notifyLoadFailed', { error: error?.message ?? '' })}</p>
        <button className='mc-btn sm' type='button' onClick={onRetry}><Icon name='refresh' size={14} />{t('retry')}</button>
      </div>
    )
  } else if (status === 'ready') {
    body = <div className='mc-pe'><p>{t('notifyEmpty')}</p></div>
  } else {
    body = <div className='mc-pe' role='status' aria-busy='true'><p>{t('notifyLoading')}</p></div>
  }

  return (
    <>
      {/* 透明的垫层：点到弹层外面就关闭 */}
      <div className='mc-catch' onPointerDown={onClose} />
      <div ref={ref} className='mc-pop' role='dialog' aria-label={t('notifications')} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className='mc-ph'>
          {t('notifications')}
          {unread > 0 && <span className='mc-sub mc-s12 mc-w400'>{t('notifyUnread', { n: unread })}</span>}
          <button className='mc-btn sm' type='button' disabled={unread === 0} onClick={onReadAll}>{t('notifyReadAll')}</button>
        </div>
        {list.length > 0 && error && <div className='mc-pw' role='alert'>{t('notifyLoadFailed', { error: error.message })}</div>}
        {body}
      </div>
    </>
  )
}

/**
 * 通知弹层：订阅通知仓库，把点击交给看板操作
 * @param {{ store: any, actions: any, notify: ReturnType<typeof import('../notify.js').createNotifyStore> }} props
 */
export function NotifyPopover ({ store, actions, notify }) {
  const state = useSyncExternalStore(notify.subscribe, notify.getState, notify.getState)
  return (
    <NotifyPanel
      state={state}
      onPick={item => actions.openNotification(item)}
      onReadAll={() => actions.markAllNotificationsRead()}
      onRetry={() => actions.reloadNotifications()}
      onClose={() => store.closeOverlay()}
    />
  )
}
