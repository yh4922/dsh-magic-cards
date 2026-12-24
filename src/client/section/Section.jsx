/*
 * @Description: 插件设置分区（注册到宿主 settings.section 槽位）：通知、AI 刷新、浏览器抓取、邮件、已授权的能力、数据、高级。开关即时保存，文本项失焦或回车时保存，不依赖看板是否挂载
 * @Author: Yohann
 * @Date: 2026-12-24 21:10:00
 * @FilePath: /src/client/section/Section.jsx
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import * as defaultApi from '../api.js'
import { describeError } from '../board/actions.js'
import { downloadJson, exportFileName, importSummary, readJsonFile } from '../download.js'
import { ErrorBoundary } from '../ErrorBoundary.jsx'
import { t, useLocaleTick } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { FieldError, Select, Switch } from '../overlays/controls.jsx'
import { boardStore, toErrorState } from '../store.js'
import { dateTimeText } from '../widgets/calc.js'
import { browserView, fieldSubmit, fieldValue, groupGrants, passwordSubmit, recipientSubmit, revokeTarget, togglePatch } from './model.js'
import { prefsStore } from './store.js'

/** 「已保存」的标记显示多久（毫秒） */
const SAVED_MS = 2400

const errorText = err => describeError(toErrorState(err))

/**
 * 各组设置的保存反馈：保存中 / 已保存（过一会儿自己消失）/ 保存失败（留着，直到下一次保存）
 * @returns {[Record<string, { status: 'busy' | 'ok' | 'err', text: string }>, (group: string, mark: { status: 'busy' | 'ok' | 'err', text: string } | null) => void]}
 */
function useMarks () {
  const [marks, setMarks] = useState({})
  const timers = useRef(new Map())
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    const pending = timers.current
    return () => {
      alive.current = false
      for (const id of pending.values()) clearTimeout(id)
      pending.clear()
    }
  }, [])
  const mark = useCallback((group, next) => {
    // 请求回来时分区可能已经关了
    if (!alive.current) return
    const old = timers.current.get(group)
    if (old !== undefined) {
      clearTimeout(old)
      timers.current.delete(group)
    }
    setMarks(current => ({ ...current, [group]: next }))
    if (next?.status === 'ok') {
      timers.current.set(group, setTimeout(() => {
        timers.current.delete(group)
        if (alive.current) setMarks(current => ({ ...current, [group]: null }))
      }, SAVED_MS))
    }
  }, [])
  return [marks, mark]
}

/**
 * 小标题旁的反馈文字
 * @param {{ mark?: { status: 'busy' | 'ok' | 'err', text: string } | null }} props
 */
function Mark ({ mark }) {
  if (!mark) return null
  // 失败用 alert 立刻念出来，其余用 status 等读屏空下来再念
  return <span className={`mc-sv ${mark.status}`} role={mark.status === 'err' ? 'alert' : 'status'}>{mark.status === 'ok' && <Icon name='check' size={12} />}{mark.text}</span>
}

/**
 * 文本类设置项的输入状态：输入期间只改本地草稿，失焦或回车时校验并保存
 * @param {string} name model.js 里 FIELDS 的名字
 * @param {object} settings 当前保存的设置
 * @param {(patch: object) => void} onSave
 * @returns {{ input: object, error: string | null }} input 展开到 <input> 上
 */
function useField (name, settings, onSave) {
  /** null 表示没在编辑，显示保存的值 */
  const [draft, setDraft] = useState(null)
  const [error, setError] = useState(null)

  function commit () {
    if (draft === null) return
    const outcome = fieldSubmit(name, draft, settings)
    if (outcome.action === 'invalid') {
      setError(t(outcome.error, outcome.params))
      return
    }
    setError(null)
    setDraft(null)
    if (outcome.action === 'save') onSave(outcome.patch)
  }

  return {
    error,
    input: {
      value: draft ?? fieldValue(name, settings),
      'aria-invalid': error ? true : undefined,
      onChange: event => {
        setDraft(event.target.value)
        setError(null)
      },
      onBlur: commit,
      onKeyDown: event => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        commit()
      }
    }
  }
}

/**
 * 需要再点一次才执行的按钮（撤销授权、清除密码）。不弹对话框：设置分区很长，居中的对话框可能落在看不见的地方
 * @param {{ label: string, confirmLabel: string, disabled?: boolean, onConfirm: () => void }} props
 */
function ConfirmButton ({ label, confirmLabel, disabled, onConfirm }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <button className='mc-btn sm' type='button' disabled={disabled} onClick={() => setAsking(true)}>{label}</button>
  return (
    <span className='mc-row mc-ask'>
      <button className='mc-btn sm danger' type='button' onClick={() => { setAsking(false); onConfirm() }}>{confirmLabel}</button>
      {/* 焦点落在「取消」上：误按回车不会执行不可逆的操作 */}
      <button className='mc-btn sm' type='button' autoFocus onClick={() => setAsking(false)}>{t('cancel')}</button>
    </span>
  )
}

/**
 * 通知：两个开关与「发送测试通知」
 * @param {{ settings: any, api: any, mark: any, onToggle: (name: string, checked: boolean) => void }} props
 */
function NotifySection ({ settings, api, mark, onToggle }) {
  const [test, setTest] = useState({ busy: false, result: null })
  async function send () {
    if (test.busy) return
    setTest({ busy: true, result: null })
    let result
    try {
      const data = await api.testNotify()
      // 通知中心一定写进去了；系统通知发没发出去看 desktop
      result = { ok: data?.desktop?.ok !== false, text: typeof data?.message === 'string' && data.message ? data.message : t('setNotifyTestDone') }
    } catch (err) {
      result = { ok: false, text: errorText(err) }
    }
    setTest({ busy: false, result })
  }
  return (
    <section className='mc-sec'>
      <h3>{t('setNotify')}<Mark mark={mark} /></h3>
      <div className='mc-box'>
        <div className='mc-opt'><div>{t('setNotifyDesktop')}<small>{t('setNotifyDesktopHint')}</small></div><Switch label={t('setNotifyDesktop')} checked={settings.notify.desktop} onChange={checked => onToggle('notify.desktop', checked)} /></div>
        <div className='mc-opt'><div>{t('setNotifyToast')}<small>{t('setNotifyToastHint')}</small></div><Switch label={t('setNotifyToast')} checked={settings.notify.toast} onChange={checked => onToggle('notify.toast', checked)} /></div>
        <div className='mc-opt'>
          <div>{t('setNotifyTest')}<small className={test.result && !test.result.ok ? 'mc-warnt' : undefined} role={test.result ? 'status' : undefined}>{test.result ? test.result.text : t('setNotifyTestHint')}</small></div>
          <button className='mc-btn sm' type='button' disabled={test.busy} onClick={send}>{test.busy ? t('setTesting') : t('setSend')}</button>
        </div>
      </div>
    </section>
  )
}

/**
 * AI 刷新：每日次数上限与今天的用量
 * @param {{ settings: any, mark: any, onSave: (patch: object) => void }} props
 */
function AiSection ({ settings, mark, onSave }) {
  const limit = useField('ai.dailyLimit', settings, onSave)
  return (
    <section className='mc-sec'>
      <h3>{t('setAi')}<Mark mark={mark} /></h3>
      <div className='mc-box'>
        <div className='mc-opt'>
          <div>{t('setAiLimit')}<small>{t('setAiUsed', { n: settings.ai.usedToday })}</small><FieldError text={limit.error} /></div>
          <input className='mc-in w80 mc-tn' type='text' inputMode='numeric' aria-label={t('setAiLimit')} {...limit.input} />
        </div>
      </div>
    </section>
  )
}

/**
 * 浏览器抓取：EGO lite 的检测状态与可执行文件路径
 * @param {{ settings: any, mark: any, onSave: (patch: object) => void }} props
 */
function BrowserSection ({ settings, mark, onSave }) {
  const path = useField('browser.egoPath', settings, onSave)
  const view = browserView(settings.browser)
  const found = settings.browser.found && settings.browser.path
  return (
    <section className='mc-sec'>
      <h3>{t('setBrowser')}<Mark mark={mark} /></h3>
      <div className='mc-box'>
        <div className='mc-opt'>
          <div>EGO lite<small>{t(view.text, view.params)}</small></div>
          <span className={view.tone === 'idle' ? 'mc-tag' : `mc-tag ${view.tone}`}>{view.tone === 'ok' && <Icon name='check' size={12} />}{t(view.tag)}</span>
        </div>
        <div className='mc-opt col'>
          <label className='mc-f'>
            <span>{t('setEgoPath')}</span>
            <input className='mc-in mono' type='text' spellCheck={false} placeholder={t('setEgoPathPlaceholder')} {...path.input} />
          </label>
          <FieldError text={path.error} />
          {/* 路径来自本机文件系统，当纯文本显示 */}
          {!path.error && found && <small className='mc-mono' title={settings.browser.path}>{t('setEgoPathNow', { path: settings.browser.path })}</small>}
        </div>
      </div>
    </section>
  )
}

/**
 * 发信密码：只显示是否已设置；输入的值只放在这个组件的局部状态里，提交后立刻清空
 * @param {{ prefs: any, isSet: boolean, setMark: (mark: object | null) => void }} props
 */
function PasswordRow ({ prefs, isSet, setMark }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  async function submit (next) {
    if (busy) return
    setBusy(true)
    setError(null)
    setMark({ status: 'busy', text: t('setSaving') })
    const result = await prefs.setPassword(next)
    // 不管成不成功，输入过的值都不留在页面上
    setValue('')
    setBusy(false)
    if (result.ok) {
      setEditing(false)
      setMark({ status: 'ok', text: t(next === '' ? 'setPasswordCleared' : 'setPasswordSaved') })
    } else {
      const text = describeError(result.error)
      setError(text)
      setMark({ status: 'err', text: t('setSaveFailed', { error: text }) })
    }
  }

  function save () {
    const check = passwordSubmit(value)
    if (!check.ok) {
      setError(t(check.error))
      return
    }
    submit(check.body.value)
  }

  function cancel () {
    setValue('')
    setError(null)
    setEditing(false)
  }

  return (
    <div className='mc-f full'>
      <span>{t('setPassword')}</span>
      {/* 两种状态各带 key：不带的话 React 会把输入框和按钮原地复用，焦点就留在变成了「取消」的那个按钮上 */}
      {editing
        ? (
          <div key='edit' className='mc-secret'>
            <input
              className='mc-in'
              type='password'
              autoComplete='new-password'
              autoFocus
              aria-label={t('setPasswordNew')}
              aria-invalid={error ? true : undefined}
              placeholder={t('setPasswordNew')}
              value={value}
              readOnly={busy}
              onChange={event => { setValue(event.target.value); setError(null) }}
              onKeyDown={event => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                save()
              }}
            />
            <button className='mc-btn sm pri' type='button' disabled={busy} onClick={save}>{t('save')}</button>
            <button className='mc-btn sm' type='button' disabled={busy} onClick={cancel}>{t('cancel')}</button>
          </div>
          )
        : (
          <div key='view' className='mc-secret'>
            {/* 占位的圆点只是示意：页面拿不到密码，这里什么值都没有 */}
            <input className='mc-in' type='password' readOnly tabIndex={-1} aria-label={t('setPassword')} value='' placeholder={isSet ? '••••••••' : ''} />
            <span className={isSet ? 'mc-tag ok' : 'mc-tag'}>{isSet && <Icon name='check' size={12} />}{t(isSet ? 'secretSet' : 'secretUnset')}</span>
            <button className='mc-btn sm' type='button' disabled={busy} onClick={() => setEditing(true)}>{t(isSet ? 'setPasswordChange' : 'setPasswordAdd')}</button>
            {isSet && <ConfirmButton label={t('setPasswordClear')} confirmLabel={t('setPasswordClearConfirm')} disabled={busy} onConfirm={() => submit('')} />}
          </div>
          )}
      <FieldError text={error} />
    </div>
  )
}

/**
 * 邮件：发信服务器、端口、加密方式、账号、发件人、密码，以及发送测试邮件
 * @param {{ settings: any, prefs: any, api: any, mark: any, setMark: (mark: object | null) => void, onSave: (patch: object) => void, onToggle: (name: string, checked: boolean) => void }} props
 */
function MailSection ({ settings, prefs, api, mark, setMark, onSave, onToggle }) {
  const host = useField('smtp.host', settings, onSave)
  const port = useField('smtp.port', settings, onSave)
  const user = useField('smtp.user', settings, onSave)
  const from = useField('smtp.from', settings, onSave)
  const [to, setTo] = useState('')
  const [test, setTest] = useState({ busy: false, error: null, result: null })

  async function send () {
    if (test.busy) return
    const check = recipientSubmit(to)
    if (!check.ok) {
      setTest({ busy: false, error: t(check.error), result: null })
      return
    }
    setTest({ busy: true, error: null, result: null })
    let result
    try {
      const data = await api.testSmtp(check.to)
      result = { ok: data?.ok === true, text: typeof data?.message === 'string' && data.message ? data.message : t(data?.ok === true ? 'setMailTestDone' : 'runFailed') }
    } catch (err) {
      result = { ok: false, text: errorText(err) }
    }
    setTest({ busy: false, error: null, result })
  }

  return (
    <section className='mc-sec'>
      <h3>{t('setMail')}<Mark mark={mark} /></h3>
      <div className='mc-box'>
        <div className='mc-form'>
          <label className='mc-f'><span>{t('setSmtpHost')}</span><input className='mc-in' type='text' spellCheck={false} placeholder='smtp.example.com' {...host.input} /><FieldError text={host.error} /></label>
          <label className='mc-f'><span>{t('setSmtpPort')}</span><input className='mc-in mc-tn' type='text' inputMode='numeric' {...port.input} /><FieldError text={port.error} /></label>
          <div className='mc-f full'>
            <span>{t('setSmtpSecure')}</span>
            <Select label={t('setSmtpSecure')} value={settings.smtp.secure ? 'on' : 'off'} options={[{ value: 'on', label: t('setSmtpSecureOn') }, { value: 'off', label: t('setSmtpSecureOff') }]} onChange={value => onToggle('smtp.secure', value === 'on')} />
          </div>
          <label className='mc-f full'><span>{t('setSmtpUser')}</span><input className='mc-in' type='text' spellCheck={false} autoComplete='off' {...user.input} /><FieldError text={user.error} /></label>
          <label className='mc-f full'><span>{t('setSmtpFrom')}</span><input className='mc-in' type='text' spellCheck={false} placeholder={t('setSmtpFromPlaceholder')} {...from.input} /><FieldError text={from.error} /></label>
          <PasswordRow prefs={prefs} isSet={settings.smtpPasswordSet} setMark={setMark} />
          <div className='mc-f full'>
            <span>{t('setMailTest')}</span>
            <div className='mc-row'>
              <input
                className='mc-in'
                type='text'
                spellCheck={false}
                aria-label={t('setMailTo')}
                aria-invalid={test.error ? true : undefined}
                placeholder={t('setMailTo')}
                value={to}
                onChange={event => { setTo(event.target.value); if (test.error) setTest({ ...test, error: null }) }}
                onKeyDown={event => {
                  if (event.key !== 'Enter') return
                  event.preventDefault()
                  send()
                }}
              />
              <button className='mc-btn sm' type='button' disabled={test.busy} onClick={send}>{test.busy ? t('setTesting') : t('setSend')}</button>
            </div>
            <FieldError text={test.error} />
            {/* 发不出去的原因来自发信服务器，当纯文本显示 */}
            {test.result && <small className={test.result.ok ? 'mc-okt' : 'mc-warnt'} role='status'>{test.result.text}</small>}
          </div>
        </div>
      </div>
    </section>
  )
}

/**
 * 已授权的能力：按卡片分组列出，逐项可撤销
 * @param {{ api: any, board: any, initial?: { status: string, groups?: any[], error?: string } }} props
 * initial 是初始状态（渲染测试里直接摆出某个状态）
 */
function GrantsSection ({ api, board, initial }) {
  const [state, setState] = useState(() => initial ?? { status: 'loading', groups: [], error: null })
  const [busy, setBusy] = useState(null)
  const [mark, setMark] = useMarks()
  // 只认最后一次发起的读取
  const seq = useRef(0)
  const alive = useRef(true)

  const load = useCallback(async () => {
    const mine = ++seq.current
    try {
      const data = await api.listGrants()
      if (mine !== seq.current || !alive.current) return
      setState({ status: 'ready', groups: groupGrants(data, id => board?.getEntry(id)?.card), error: null })
    } catch (err) {
      if (mine !== seq.current || !alive.current) return
      // 已经列出来的留着：一次失败的刷新不该让列表消失
      setState(current => (current.status === 'ready' ? { ...current, error: errorText(err) } : { status: 'error', groups: [], error: errorText(err) }))
    }
  }, [api, board])

  useEffect(() => {
    alive.current = true
    load()
    return () => { alive.current = false }
  }, [load])

  async function revoke (group, item) {
    if (busy !== null) return
    setBusy(item.key)
    setMark('grants', { status: 'busy', text: t('setSaving') })
    try {
      const data = await api.revokeCard(group.cardId, revokeTarget(item))
      // 看板开着的话，那张卡片随即回到「待授权」
      try { if (data?.runtime && board?.getEntry(group.cardId)) board.setRuntime(group.cardId, data.runtime) } catch {}
      if (alive.current) setMark('grants', { status: 'ok', text: t('revokedToast') })
    } catch (err) {
      if (alive.current) setMark('grants', { status: 'err', text: t('opFailed', { action: t('revokeAuth'), error: errorText(err) }) })
    }
    if (!alive.current) return
    setBusy(null)
    await load()
  }

  let body
  if (state.status === 'loading') {
    body = <div className='mc-opt'><div><small role='status'>{t('setReading')}</small></div></div>
  } else if (state.status === 'error') {
    body = (
      <div className='mc-opt' role='alert'>
        <div>{t('setGrantsFailed')}<small>{state.error}</small></div>
        <button className='mc-btn sm' type='button' onClick={load}>{t('retry')}</button>
      </div>
    )
  } else if (state.groups.length === 0) {
    body = <div className='mc-opt'><div><small className='wrap'>{t('setGrantsEmpty')}</small></div></div>
  } else {
    body = state.groups.map(group => (
      <div key={group.cardId} className='mc-grp' role='group' aria-label={group.cardTitle || t('setGrantCardGone')}>
        {/* 卡片标题、位置、内容都来自卡片规格：一律当纯文本显示 */}
        <div className='mc-grph'><Icon name='note' size={14} /><span className='mc-ell'>{group.cardTitle || t('setGrantCardGone')}</span></div>
        {group.items.map(item => (
          <div key={item.key} className='mc-opt'>
            <div>
              {t(`authKind_${item.kind}`)} · {item.whereText}
              <small className='mc-mono' title={item.value}>{item.value}</small>
              {item.grantedAt !== null && <small>{t('setGrantAt', { time: dateTimeText(item.grantedAt) })}</small>}
            </div>
            <ConfirmButton label={t('setGrantRevoke')} confirmLabel={t('setGrantRevokeConfirm')} disabled={busy !== null} onConfirm={() => revoke(group, item)} />
          </div>
        ))}
      </div>
    ))
  }
  return (
    <section className='mc-sec'>
      <h3>{t('setGrants')}<Mark mark={mark.grants} /></h3>
      {state.status === 'ready' && state.error && <div className='mc-note' role='alert'><Icon name='warn' /><span>{t('setGrantsFailed')}：{state.error}</span></div>}
      <div className='mc-box'>{body}</div>
    </section>
  )
}

/**
 * 数据：导出整个看板、导入 JSON
 * @param {{ api: any, board: any, env?: { download?: Function, now?: () => number } }} props
 */
function DataSection ({ api, board, env = {} }) {
  const fileRef = useRef(null)
  const [state, setState] = useState({ busy: false, result: null })
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const done = result => { if (alive.current) setState({ busy: false, result }) }

  async function exportAll () {
    if (state.busy) return
    setState({ busy: true, result: null })
    try {
      const data = await api.exportCards()
      const count = Array.isArray(data?.cards) ? data.cards.length : 0
      if (count === 0) return done({ ok: false, text: t('exportEmpty') })
      ;(env.download ?? downloadJson)(exportFileName(null, (env.now ?? Date.now)()), data)
      done({ ok: true, text: t('exportedToast', { n: count }) })
    } catch (err) {
      done({ ok: false, text: t('opFailed', { action: t('menuExport'), error: errorText(err) }) })
    }
  }

  async function onPick (event) {
    const input = event.target
    const file = input.files?.[0]
    // 清空选择：下次选同一个文件也能触发 change
    input.value = ''
    if (!file || state.busy) return
    setState({ busy: true, result: null })
    let payload
    try {
      payload = await readJsonFile(file)
    } catch (err) {
      return done({ ok: false, text: t(err?.reason === 'tooLarge' ? 'importTooLarge' : 'importBadJson') })
    }
    try {
      const { imported, skipped } = importSummary(await api.importCards(payload))
      // 看板读过列表的话顺手刷新；没打开过看板就不必，它挂载时会自己读
      try { if (board?.getState().status === 'ready') Promise.resolve(board.load()).catch(() => {}) } catch {}
      if (imported === 0) done({ ok: false, text: t(skipped > 0 ? 'importNoneSkipped' : 'importNone', { skipped }) })
      else done({ ok: true, text: t(skipped > 0 ? 'importDoneSkipped' : 'importDone', { imported, skipped }) })
    } catch (err) {
      done({ ok: false, text: t('opFailed', { action: t('importJson'), error: errorText(err) }) })
    }
  }

  return (
    <section className='mc-sec'>
      <h3>{t('setData')}</h3>
      <div className='mc-row wrap'>
        <button className='mc-btn' type='button' disabled={state.busy} onClick={exportAll}><Icon name='export' />{t('setExport')}</button>
        {/* 文件选择框藏着，由「导入 JSON」按钮代为点开 */}
        <input ref={fileRef} type='file' accept='.json,application/json' hidden aria-hidden='true' tabIndex={-1} onChange={onPick} />
        <button className='mc-btn' type='button' disabled={state.busy} onClick={() => fileRef.current?.click()}><Icon name='import' />{t('importJson')}</button>
        <span className='mc-sub mc-s12'>{t('setDataHint')}</span>
      </div>
      {state.result && <small className={state.result.ok ? 'mc-okt' : 'mc-warnt'} role='status'>{state.result.text}</small>}
    </section>
  )
}

/**
 * 设置分区的主体。仓库与接口由外部传入，渲染测试可以注入带数据的仓库而不走网络
 * @param {{ prefs: ReturnType<typeof import('./store.js').createPrefsStore>, board?: any, api?: typeof defaultApi, env?: object, initial?: { grants?: object } }} props
 * board 是看板仓库（只用来在撤销授权、导入之后顺手刷新，以及把授权位置说得更具体），可以不给
 */
export function SectionView ({ prefs, board, api = defaultApi, env, initial }) {
  useLocaleTick()
  const state = useSyncExternalStore(prefs.subscribe, prefs.getState, prefs.getState)
  const [marks, mark] = useMarks()

  useEffect(() => {
    // 每次打开都读一次：设置可能在别处改过，AI 用量、浏览器是否在运行也都是当下的
    Promise.resolve(prefs.load()).catch(() => {})
  }, [prefs])

  /** 保存一份改动，并在所属的小标题旁给出反馈 */
  const save = useCallback(async (group, patch) => {
    mark(group, { status: 'busy', text: t('setSaving') })
    const result = await prefs.save(patch)
    mark(group, result.ok ? { status: 'ok', text: t('setSaved') } : { status: 'err', text: t('setSaveFailed', { error: describeError(result.error) }) })
  }, [prefs, mark])
  const toggle = useCallback((name, checked) => {
    const patch = togglePatch(name, checked)
    if (patch) save(name.split('.')[0], patch)
  }, [save])

  if (state.status === 'error') {
    return (
      <div className='mc-set'>
        <h1>{t('nav')}</h1>
        <div className='mc-state' role='alert'>
          <h2>{t('setLoadFailed')}</h2>
          <p>{describeError(state.error)}</p>
          <button className='mc-btn' type='button' onClick={() => prefs.load()}><Icon name='refresh' />{t('retry')}</button>
        </div>
      </div>
    )
  }
  if (state.status !== 'ready') {
    return (
      <div className='mc-set'>
        <h1>{t('nav')}</h1>
        <div className='mc-state' role='status' aria-busy='true'>
          <div className='mc-loadbar' />
          <p>{t('setReading')}</p>
        </div>
      </div>
    )
  }

  const settings = state.data
  return (
    <div className='mc-set'>
      <h1>{t('nav')}</h1>
      {state.error && <div className='mc-note' role='alert'><Icon name='warn' /><span>{t('setLoadFailed')}：{describeError(state.error)}</span></div>}
      <NotifySection settings={settings} api={api} mark={marks.notify} onToggle={toggle} />
      <AiSection settings={settings} mark={marks.ai} onSave={patch => save('ai', patch)} />
      <BrowserSection settings={settings} mark={marks.browser} onSave={patch => save('browser', patch)} />
      <MailSection settings={settings} prefs={prefs} api={api} mark={marks.smtp} setMark={next => mark('smtp', next)} onSave={patch => save('smtp', patch)} onToggle={toggle} />
      <GrantsSection api={api} board={board} initial={initial?.grants} />
      <DataSection api={api} board={board} env={env} />
      <section className='mc-sec'>
        <h3>{t('setAdvanced')}<Mark mark={marks.dev} /></h3>
        <div className='mc-box'>
          <div className='mc-opt'>
            <div>{t('setDiagnostics')}<small className='wrap'>{t(settings.dev.forced ? 'setDiagnosticsForced' : 'setDiagnosticsHint')}</small></div>
            <Switch label={t('setDiagnostics')} checked={settings.dev.diagnostics} onChange={checked => toggle('dev.diagnostics', checked)} />
          </div>
        </div>
      </section>
    </div>
  )
}

/**
 * 设置分区（注册到宿主 settings.section 槽位的组件）。
 * 画在宿主的设置面板里，不在看板根节点内，所以自己带上 .mcx 根节点与错误边界
 */
export function SettingsSection () {
  return (
    <div className='mcx mcx-flow'>
      <ErrorBoundary fallback={message => <p className='mc-crash' role='alert'>{t('boardCrashed', { error: message })}</p>}>
        <SectionView prefs={prefsStore} board={boardStore} />
      </ErrorBoundary>
    </div>
  )
}
