/*
 * @Description: 对话框：通用的小确认框（删除卡片、AI 刷新前确认、放弃未保存的改动、覆盖已写的描述）、「新建卡片」与「让 AI 修改」对话框
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/Dialogs.jsx
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { titleOf } from '../board/actions.js'
import { trapTab, useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { FieldError, Select } from './controls.jsx'
import { ModelPicker, useModelChoice } from './ModelPicker.jsx'
import { applyTemplate, pickTemplate, projectSelectOptions, TEMPLATES, viewTemplates } from './sessionModel.js'

export { TEMPLATES }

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
 * 手动刷新含 AI 数据源的卡片前的确认：每次刷新都消耗模型额度，也占今天的次数
 * @param {{ store: any, actions: any, id: string }} props
 */
export function RefreshConfirm ({ store, actions, id }) {
  const entry = useCardEntry(store, id)
  if (!entry) return null
  return (
    <ConfirmDialog
      title={t('aiRefreshTitle', { title: titleOf(entry.card) })}
      body={t('aiRefreshBody')}
      confirmLabel={t('menuRefresh')}
      onConfirm={() => {
        store.closeOverlay()
        actions.refresh(id, { confirmed: true })
      }}
      onCancel={() => store.closeOverlay()}
    />
  )
}

/**
 * 订阅仓库里的项目列表
 * @param {any} store
 * @returns {Array<{ id: string, title: string, path: string }>}
 */
export function useProjects (store) {
  const get = useCallback(() => store.getBoardState().projects, [store])
  return useSyncExternalStore(store.subscribeBoard, get, get).list
}

/**
 * 发起 AI 会话的提交状态（新建卡片与让 AI 修改共用）：加载态、防重复提交、失败原因，以及「需要手动发送」时要显示的首条消息
 * @param {any} actions
 * @param {() => void} onDone 会话已经打开，对话框可以关了
 * @param {{ busy?: boolean, error?: string | null, manual?: object | null }} [initial] 初始状态
 * @returns {{ busy: boolean, error: string | null, manual: { notice: string, reason: string, draft: string, sessionId: string | null, canOpen: boolean } | null, setError: (text: string | null) => void, submit: (input: object) => Promise<void> }}
 */
export function useSessionLaunch (actions, onDone, initial = {}) {
  const [busy, setBusy] = useState(initial.busy === true)
  const [error, setError] = useState(initial.error ?? null)
  const [manual, setManual] = useState(initial.manual ?? null)
  // 状态要等重渲染才生效，连点两下时第二下看到的还是旧值；用 ref 当场挡住
  const running = useRef(false)

  async function submit (input) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError(null)
    let result
    try {
      result = await actions.startAiSession(input)
    } catch (err) {
      result = { ok: false, message: String(err?.message ?? err) }
    }
    if (result.ok) {
      onDone()
      return
    }
    running.current = false
    setBusy(false)
    if (result.manual) setManual(result.manual)
    else setError(t('sessionFailed', { error: result.message ?? '' }))
  }

  return { busy, error, manual, setError, submit }
}

/**
 * 首条消息没能自动发出时的兜底：说明原因，把原文放在可以选中的文本框里，提供「复制首条消息」和（有会话时）「打开会话」
 * @param {{ actions: any, manual: { notice: string, reason: string, draft: string, sessionId: string | null, canOpen: boolean }, onClose: () => void }} props
 */
export function ManualSend ({ actions, manual, onClose }) {
  const textRef = useRef(null)
  const [copied, setCopied] = useState(false)

  /** 把文本框里的内容全选：剪贴板用不了时，按 Ctrl+C 就能带走 */
  function selectAll () {
    try {
      textRef.current?.focus()
      textRef.current?.select()
    } catch {}
  }

  // 对话框是从输入状态原地换成这一屏的，浮层自己的「打开时聚焦」不会再跑一次
  useEffect(selectAll, [])

  async function copy () {
    const ok = await actions.copyFirstMessage(manual.draft)
    setCopied(ok)
    if (!ok) selectAll()
  }

  return (
    <>
      <div className='mc-db'>
        <div className='mc-note' role='alert'>
          <Icon name='warn' />
          <div>
            <div>{t(manual.notice)}</div>
            {manual.reason && <div>{t('manualReason', { reason: manual.reason })}</div>}
          </div>
        </div>
        <label className='mc-f'>
          <span>{t('firstMessage')}</span>
          <textarea ref={textRef} className='mc-in mc-draft' readOnly value={manual.draft} />
        </label>
      </div>
      <div className='mc-df'>
        <span className='mc-sp' />
        <button className='mc-btn' type='button' onClick={onClose}>{t('close')}</button>
        {manual.canOpen && <button className='mc-btn' type='button' onClick={() => { if (actions.openSession(manual.sessionId)) onClose() }}>{t('openSession')}</button>}
        <button className='mc-btn pri' type='button' onClick={copy}><Icon name={copied ? 'check' : 'copy'} />{t(copied ? 'copiedShort' : 'copyFirstMessage')}</button>
      </div>
    </>
  )
}

/**
 * 新建卡片对话框：写一句描述（或点一个模板）后开一个 AI 会话；也可以导入 JSON、填充示例卡片
 * @param {{ store: any, actions: any, seeding: boolean, initial?: { text?: string, template?: string | null, projectId?: string, busy?: boolean, error?: string | null, manual?: object | null, model?: object } }} props
 * seeding 为真表示示例卡片正在写入；initial 是打开时的初始状态（带着描述或项目打开，或渲染测试里直接摆出某个状态；model 是模型选择的初始状态）
 */
export function CreateDialog ({ store, actions, seeding, initial = {} }) {
  const ref = useRef(null)
  const fileRef = useRef(null)
  const inputRef = useRef(null)
  /** 描述框的内容、选中的模板，以及模板填进去的原文（用来判断用户有没有改过） */
  const [draft, setDraft] = useState(() => ({ text: initial.text ?? '', template: initial.template ?? null, filled: null }))
  /** 宿主给的模板；拿到之前（或接口不可用时）用内置的 */
  const [remote, setRemote] = useState(null)
  /** 等用户确认是否覆盖描述的那个模板 */
  const [asking, setAsking] = useState(null)
  const projects = useProjects(store)
  /** 关联的项目，空串表示不关联。正按某个项目筛选时默认就关联它：在这个项目下新建的卡片多半属于它 */
  const [projectId, setProjectId] = useState(() => {
    const project = store.getBoardState().project
    return initial.projectId ?? (project?.kind === 'id' ? project.id : '')
  })
  const launch = useSessionLaunch(actions, () => store.closeOverlay(), initial)
  const { busy, error, manual } = launch
  const picker = useModelChoice({ initial: initial.model })
  useOverlayFocus(ref)
  // 会话正在创建时不让关：关了之后页面还是会自己跳走，反而莫名其妙
  const close = () => { if (!busy) store.closeOverlay() }
  useOverlayKeys(ref, close)

  useEffect(() => {
    let alive = true
    Promise.resolve(actions.loadTemplates()).then(list => { if (alive && list) setRemote(list) }, () => {})
    return () => { alive = false }
  }, [actions])

  const templates = viewTemplates(remote)

  function onKeyDown (event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    trapTab(event, ref.current)
  }

  function onTemplate (template) {
    if (busy) return
    const outcome = pickTemplate(draft, template)
    if (outcome.type === 'confirm') {
      setAsking(template)
      return
    }
    setDraft(outcome.state)
    launch.setError(null)
  }

  function start () {
    if (draft.text.trim() === '') {
      launch.setError(t('createEmpty'))
      try { inputRef.current?.focus() } catch {}
      return
    }
    // 模型列表还没读到、而上次选过模型：这时提交会静默改用默认模型，等列表到了再让提交
    if (picker.waiting) {
      launch.setError(t('modelWait'))
      return
    }
    launch.submit({ kind: 'create', prompt: draft.text, template: draft.template, projectId, model: picker.model })
  }

  async function onPick (event) {
    const input = event.target
    const file = input.files?.[0]
    // 清空选择：下次选同一个文件也能触发 change
    input.value = ''
    if (!file) return
    if (await actions.importFile(file)) close()
  }

  if (manual) {
    return (
      <>
        <div className='mc-scrim' onClick={close} />
        <div ref={ref} className='mc-dialog' role='dialog' aria-modal='true' aria-label={t('newCard')} tabIndex={-1} onKeyDown={onKeyDown}>
          <div className='mc-dh'>
            <h2>{t('newCard')}</h2>
            <button className='mc-ibtn sm' type='button' aria-label={t('close')} title={t('close')} onClick={close}><Icon name='x' /></button>
          </div>
          <ManualSend actions={actions} manual={manual} onClose={close} />
        </div>
      </>
    )
  }

  return (
    <>
      <div className='mc-scrim' onClick={close} />
      <div ref={ref} className='mc-dialog' role='dialog' aria-modal='true' aria-label={t('newCard')} aria-busy={busy ? true : undefined} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className='mc-dh'>
          <h2>{t('newCard')}</h2>
          <button className='mc-ibtn sm' type='button' aria-label={t('close')} title={t('close')} disabled={busy} onClick={close}><Icon name='x' /></button>
        </div>
        <div className='mc-db'>
          <div className='mc-f'>
            <span>{t('createPrompt')}</span>
            <textarea
              ref={inputRef}
              className='mc-in'
              data-autofocus=''
              aria-label={t('createPrompt')}
              aria-invalid={error ? true : undefined}
              value={draft.text}
              placeholder={t('createPlaceholder')}
              readOnly={busy}
              onChange={event => {
                setDraft({ ...draft, text: event.target.value })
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
          <div className='mc-row'>
            <span className='mc-lbl'>{t('fieldProject')}</span>
            {/* 项目列表读不到时只有「不关联」，照样能建卡 */}
            <Select label={t('fieldProject')} className='w160' value={projectId} options={projectSelectOptions(projects, projectId)} onChange={setProjectId} disabled={busy} />
            <span className='mc-sub mc-s12'>{t('createProjectHint')}</span>
          </div>
          <ModelPicker picker={picker} disabled={busy} />
          <div className='mc-f'>
            <span>{t('createTemplates')}</span>
            <div className='mc-tpls'>
              {templates.map(item => (
                <button key={item.id} className={draft.template === item.id ? 'mc-tpl on' : 'mc-tpl'} type='button' aria-pressed={draft.template === item.id} title={item.hint || undefined} onClick={() => onTemplate(item)}><Icon name={item.icon} />{item.label}</button>
              ))}
            </div>
          </div>
          <p>
            {t('createSeedHint')}
            <button className='mc-a mc-linkbtn' type='button' disabled={seeding || busy} onClick={() => { close(); store.seedSamples() }}>{t('seedSamples')}</button>
          </p>
        </div>
        <div className='mc-df'>
          <Icon name='spark' size={14} />{t('createFootnote')}
          <span className='mc-sp' />
          {/* 文件选择框藏在对话框里，由「导入 JSON」按钮代为点开 */}
          <input ref={fileRef} type='file' accept='.json,application/json' hidden aria-hidden='true' tabIndex={-1} onChange={onPick} />
          <button className='mc-btn' type='button' disabled={busy} onClick={() => fileRef.current?.click()}>{t('importJson')}</button>
          <button className='mc-btn pri' type='button' disabled={busy || picker.waiting} title={picker.waiting ? t('modelWait') : undefined} onClick={start}>{busy ? t('sessionStarting') : t('createStart')}</button>
        </div>
        {busy && <div className='mc-loadbar mc-dlgbar' role='progressbar' aria-label={t('sessionStarting')} />}
      </div>
      {asking && (
        <ConfirmDialog
          title={t('tplOverwriteTitle')}
          body={t('tplOverwriteBody', { name: asking.label })}
          confirmLabel={t('tplOverwriteConfirm')}
          onConfirm={() => {
            setDraft(applyTemplate(draft, asking))
            launch.setError(null)
            setAsking(null)
          }}
          onCancel={() => setAsking(null)}
        />
      )}
    </>
  )
}

/**
 * 「让 AI 修改」的小输入框：说一句想怎么改（可以不写），然后带着这张卡片开一个 AI 会话
 * @param {{ store: any, actions: any, id: string, initial?: { text?: string, busy?: boolean, error?: string | null, manual?: object | null, model?: object } }} props
 * initial 是打开时的初始状态，含义同新建卡片对话框
 */
export function ModifyDialog ({ store, actions, id, initial = {} }) {
  const entry = useCardEntry(store, id)
  const ref = useRef(null)
  const [text, setText] = useState(initial.text ?? '')
  const launch = useSessionLaunch(actions, () => store.closeOverlay(), initial)
  const { busy, error, manual } = launch
  const picker = useModelChoice({ initial: initial.model })
  useOverlayFocus(ref)
  const close = () => { if (!busy) store.closeOverlay() }
  useOverlayKeys(ref, close)
  if (!entry) return null
  const title = t('aiModifyTitle', { title: titleOf(entry.card) })
  const start = () => {
    // 模型列表还没读到、而上次选过模型：等列表到了再让提交，免得静默改用默认模型
    if (picker.waiting) launch.setError(t('modelWait'))
    else launch.submit({ kind: 'modify', cardId: id, prompt: text, model: picker.model })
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
      <div ref={ref} className='mc-dialog md' role='dialog' aria-modal='true' aria-label={title} aria-busy={busy ? true : undefined} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className='mc-dh'>
          <h2>{title}</h2>
          <button className='mc-ibtn sm' type='button' aria-label={t('close')} title={t('close')} disabled={busy} onClick={close}><Icon name='x' /></button>
        </div>
        {manual
          ? <ManualSend actions={actions} manual={manual} onClose={close} />
          : (
            <>
              <div className='mc-db'>
                <div className='mc-f'>
                  <span>{t('aiModifyPrompt')}</span>
                  <textarea
                    className='mc-in'
                    data-autofocus=''
                    aria-label={t('aiModifyPrompt')}
                    value={text}
                    placeholder={t('aiModifyPlaceholder')}
                    readOnly={busy}
                    onChange={event => {
                      setText(event.target.value)
                      launch.setError(null)
                    }}
                    onKeyDown={event => {
                      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault()
                        start()
                      }
                    }}
                  />
                  <FieldError text={error} />
                </div>
                <ModelPicker picker={picker} disabled={busy} />
              </div>
              <div className='mc-df'>
                <Icon name='spark' size={14} />{t('aiModifyFootnote')}
                <span className='mc-sp' />
                <button className='mc-btn' type='button' disabled={busy} onClick={close}>{t('cancel')}</button>
                <button className='mc-btn pri' type='button' disabled={busy || picker.waiting} title={picker.waiting ? t('modelWait') : undefined} onClick={start}>{busy ? t('sessionStarting') : t('aiModifyStart')}</button>
              </div>
              {busy && <div className='mc-loadbar mc-dlgbar' role='progressbar' aria-label={t('sessionStarting')} />}
            </>
            )}
      </div>
    </>
  )
}
