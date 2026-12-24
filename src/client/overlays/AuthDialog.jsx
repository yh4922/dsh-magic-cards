/*
 * @Description: 授权确认对话框：逐项列出待授权的本机命令 / 本地文件 / Webhook 地址 / 邮件收件人 / 自定义内容 / 密钥使用及其完整内容，可逐项勾选；只有一个提交按钮，提交的就是勾选的那几项
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/client/overlays/AuthDialog.jsx
 */
import { useEffect, useRef, useState } from 'react'
import { titleOf } from '../board/actions.js'
import { trapTab, useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { authorizeBody, authSubmitPlan, authTitle, authViews, toggleChecked } from './authModel.js'
import { FieldError } from './controls.jsx'

/**
 * 授权确认对话框。内容一律当纯文本显示（等宽字体、可滚动、不截断）：用户授权的就是他在这里看到的原文
 * @param {{ store: any, actions: any, id: string, onClose?: () => void, initial?: { checked?: string[], busy?: boolean, error?: string | null } }} props
 * onClose 缺省为关闭当前浮层；从设置 / 详情抽屉里打开时由抽屉传入，关掉后回到抽屉。
 * initial 是打开时的初始状态（渲染测试里直接摆出某个状态）；checked 缺省为全部勾选
 */
export function AuthDialog ({ store, actions, id, onClose, initial = {} }) {
  const entry = useCardEntry(store, id)
  const ref = useRef(null)
  const views = entry ? authViews(entry.card, entry.runtime) : []
  /** 勾选的项。打开之后才冒出来的内容（卡片在别处被改了）默认不勾，用户看过再决定 */
  const [checked, setChecked] = useState(() => initial.checked ?? views.map(view => view.key))
  const [busy, setBusy] = useState(initial.busy === true)
  const [error, setError] = useState(initial.error ?? null)
  const close = () => {
    if (busy) return
    if (onClose) onClose()
    else store.closeOverlay()
  }
  useOverlayFocus(ref)
  useOverlayKeys(ref, close)
  const empty = !entry || views.length === 0
  useEffect(() => {
    // 都授权完了（或者卡片在别处被删、被改得不再需要授权）：没有可确认的内容，自己收起
    if (empty && !busy) close()
  })
  if (empty) return null

  const title = titleOf(entry.card)
  const many = views.length > 1
  // 按钮上写的和提交出去的是同一份：取消勾选过的内容不会被任何按钮带着授权掉
  const plan = authSubmitPlan(views, checked)

  async function submit () {
    if (busy || plan.disabled) return
    const body = authorizeBody(views, plan.keys)
    if (!body) {
      setError(t(plan.n > 0 ? 'authNoFingerprint' : 'authPickOne'))
      return
    }
    setBusy(true)
    setError(null)
    const result = await actions.authorize(id, body)
    setBusy(false)
    if (!result.ok) setError(t('authFailed', { error: result.message ?? '' }))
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
      <div ref={ref} className='mc-dialog' role='dialog' aria-modal='true' aria-labelledby='mcx-auth-title' aria-busy={busy ? true : undefined} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className='mc-dh'>
          <h2 id='mcx-auth-title'>{authTitle(views, title)}</h2>
          <button className='mc-ibtn sm' type='button' aria-label={t('close')} title={t('close')} disabled={busy} onClick={close}><Icon name='x' /></button>
        </div>
        <div className='mc-db'>
          <p>{t(entry.card.createdBy === 'ai' ? 'authIntroAi' : 'authIntro', { title })}</p>
          {views.map(view => (
            <div key={view.key} className='mc-authi'>
              <label className='mc-row'>
                {many && <input className='mc-ck' type='checkbox' checked={checked.includes(view.key)} disabled={busy} onChange={() => { setChecked(toggleChecked(checked, view.key)); setError(null) }} />}
                <span className={view.danger ? 'mc-tag err' : 'mc-tag warn'}>{view.kindText}</span>
                <span>{view.whereText}</span>
              </label>
              <pre className='mc-code full' tabIndex={0} aria-label={t('authContent', { kind: view.kindText })}>{view.value}</pre>
              {view.details.length > 0 && (
                <dl className='mc-kv'>
                  {view.details.map((row, index) => [<dt key={`t${index}`}>{row.label}</dt>, <dd key={`d${index}`} className={row.mono ? 'mc-mono' : undefined}>{row.text}</dd>])}
                </dl>
              )}
              {view.risk && <div className='mc-note' role='note'><Icon name='warn' /><span>{t(view.risk)}</span></div>}
              {/* 密钥要发到不加密的地址：路上的任何人都看得到，单独用红色说一遍 */}
              {view.insecure && <div className='mc-note err' role='note'><Icon name='warn' /><span>{t('authSecretInsecure')}</span></div>}
            </div>
          ))}
          <FieldError text={error} />
        </div>
        <div className='mc-df'>
          <span className='mc-sp' />
          {/* 焦点默认落在「暂不授权」上：误按回车不会把命令放行 */}
          <button className='mc-btn' type='button' data-autofocus='' disabled={busy} onClick={close}>{t('authLater')}</button>
          {/* 只有这一个提交按钮：多项时它跟着勾选变（全部授权 / 授权所选（n）），不存在「取消了勾选却照样全部放行」的另一个按钮 */}
          <button className='mc-btn pri' type='button' disabled={busy || plan.disabled} onClick={submit}>{busy ? t('authorizing') : t(plan.label, { n: plan.n })}</button>
        </div>
        {busy && <div className='mc-loadbar mc-dlgbar' role='progressbar' aria-label={t('authorizing')} />}
      </div>
    </>
  )
}
