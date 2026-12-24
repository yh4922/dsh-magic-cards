/*
 * @Description: 对话框：通用的小确认框（删除卡片、放弃未保存的改动）与「新建卡片」对话框
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/Dialogs.jsx
 */
import { useRef, useState } from 'react'
import { titleOf } from '../board/actions.js'
import { trapTab, useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { Select } from './controls.jsx'

/** 「新建卡片」里的 8 个模板：图标与文案键。AI 建卡接入后，点模板等于替用户写好一句描述 */
export const TEMPLATES = Object.freeze([
  { key: 'tplSystem', icon: 'cpu' },
  { key: 'tplWeb', icon: 'globe' },
  { key: 'tplApi', icon: 'api' },
  { key: 'tplFeed', icon: 'rss' },
  { key: 'tplCountdown', icon: 'timer' },
  { key: 'tplAi', icon: 'spark' },
  { key: 'tplCommand', icon: 'term' },
  { key: 'tplNote', icon: 'note' }
])

/**
 * 看板内的小确认框（不用 window.confirm：那会把整个宿主窗口卡住，样式也对不上）
 * @param {{ title: string, body?: string, confirmLabel: string, cancelLabel?: string, danger?: boolean, onConfirm: () => void, onCancel: () => void }} props
 */
export function ConfirmDialog ({ title, body, confirmLabel, cancelLabel, danger, onConfirm, onCancel }) {
  const ref = useRef(null)
  useOverlayFocus(ref)
  useOverlayKeys(ref, onCancel)
  function onKeyDown (event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
      return
    }
    trapTab(event, ref.current)
  }
  return (
    <>
      <div className='mc-scrim' onClick={onCancel} />
      <div ref={ref} className='mc-dialog sm' role='alertdialog' aria-modal='true' aria-labelledby='mcx-confirm-title' aria-describedby={body ? 'mcx-confirm-body' : undefined} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className='mc-dh'><h2 id='mcx-confirm-title'>{title}</h2></div>
        <div className='mc-db'>{body && <p id='mcx-confirm-body'>{body}</p>}</div>
        <div className='mc-df'>
          <span className='mc-sp' />
          {/* 焦点默认落在「取消」上：误按回车不会执行不可逆的操作 */}
          <button className='mc-btn' type='button' data-autofocus='' onClick={onCancel}>{cancelLabel ?? t('cancel')}</button>
          <button className={danger ? 'mc-btn danger' : 'mc-btn pri'} type='button' onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </>
  )
}

/**
 * 删除卡片的确认框
 * @param {{ store: any, actions: any, id: string }} props
 */
export function DeleteConfirm ({ store, actions, id }) {
  const entry = useCardEntry(store, id)
  if (!entry) return null
  return (
    <ConfirmDialog
      title={t('deleteTitle', { title: titleOf(entry.card) })}
      body={t('deleteBody')}
      confirmLabel={t('menuDelete')}
      danger
      onConfirm={() => actions.confirmDelete(id)}
      onCancel={() => store.closeOverlay()}
    />
  )
}

/**
 * 新建卡片对话框。本里程碑里「导入 JSON」与「填充示例卡片」可用，AI 建卡的入口先提示即将提供
 * @param {{ store: any, actions: any, seeding: boolean }} props seeding 为真表示示例卡片正在写入
 */
export function CreateDialog ({ store, actions, seeding }) {
  const ref = useRef(null)
  const fileRef = useRef(null)
  const [text, setText] = useState('')
  useOverlayFocus(ref)
  const close = () => store.closeOverlay()
  useOverlayKeys(ref, close)
  const soon = () => actions.unsupported('aiCreate')

  function onKeyDown (event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    trapTab(event, ref.current)
  }

  async function onPick (event) {
    const input = event.target
    const file = input.files?.[0]
    // 清空选择：下次选同一个文件也能触发 change
    input.value = ''
    if (!file) return
    if (await actions.importFile(file)) close()
  }

  return (
    <>
      <div className='mc-scrim' onClick={close} />
      <div ref={ref} className='mc-dialog' role='dialog' aria-modal='true' aria-label={t('newCard')} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className='mc-dh'>
          <h2>{t('newCard')}</h2>
          <button className='mc-ibtn sm' type='button' aria-label={t('close')} title={t('close')} onClick={close}><Icon name='x' /></button>
        </div>
        <div className='mc-db'>
          <label className='mc-f'>
            <span>{t('createPrompt')}</span>
            <textarea className='mc-in' data-autofocus='' value={text} placeholder={t('createPlaceholder')} onChange={event => setText(event.target.value)} />
          </label>
          <div className='mc-row'>
            <span className='mc-lbl'>{t('fieldProject')}</span>
            <Select label={t('fieldProject')} className='w160' value='' options={[{ value: '', label: t('projectNone') }]} onChange={() => {}} disabled title={t('comingSoon', { name: t('fieldProject') })} />
            <span className='mc-sub mc-s12'>{t('createProjectHint')}</span>
          </div>
          <div className='mc-f'>
            <span>{t('createTemplates')}</span>
            <div className='mc-tpls'>
              {TEMPLATES.map(item => (
                <button key={item.key} className='mc-tpl' type='button' onClick={soon}><Icon name={item.icon} />{t(item.key)}</button>
              ))}
            </div>
          </div>
          <p>
            {t('createSeedHint')}
            <button className='mc-a mc-linkbtn' type='button' disabled={seeding} onClick={() => { close(); store.seedSamples() }}>{t('seedSamples')}</button>
          </p>
        </div>
        <div className='mc-df'>
          <Icon name='spark' size={14} />{t('createFootnote')}
          <span className='mc-sp' />
          {/* 文件选择框藏在对话框里，由「导入 JSON」按钮代为点开 */}
          <input ref={fileRef} type='file' accept='.json,application/json' hidden aria-hidden='true' tabIndex={-1} onChange={onPick} />
          <button className='mc-btn' type='button' onClick={() => fileRef.current?.click()}>{t('importJson')}</button>
          <button className='mc-btn pri' type='button' onClick={soon}>{t('createStart')}</button>
        </div>
      </div>
    </>
  )
}
