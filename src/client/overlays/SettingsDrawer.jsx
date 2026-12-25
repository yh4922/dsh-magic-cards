/*
 * @Description: 卡片设置抽屉：通用项（含关联项目）与点击动作、外观与刷新（AI 刷新的用量提示）、自定义内容的说明与源码、只读的弹窗列表与预览、按参数定义动态生成的表单（含密钥的设置 / 更换 / 清除、宿主列出的使用位置及其确认状态、填写时一并确认展示过的用法）、告警规则编辑、授权状态；保存时只提交改动过的字段
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/SettingsDrawer.jsx
 */
import { useEffect, useRef, useState } from 'react'
import { MIN_INTERVAL_SEC } from '../../shared/limits.js'
import { COLORS, SKINS } from '../../shared/spec.js'
import { deepEqual } from '../../shared/util.js'
import { describeError, titleOf } from '../board/actions.js'
import { hasAiSource } from '../board/model.js'
import { popupBase } from '../board/popupModel.js'
import { trapTab, useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { toText } from '../widgets/calc.js'
import { AuthDialog } from './AuthDialog.jsx'
import { authByWhere, HTML_WHERE } from './authModel.js'
import { FieldError, Segmented, Select, Swatches, Switch } from './controls.jsx'
import { durationText } from './detailModel.js'
import { ConfirmDialog, useProjects } from './Dialogs.jsx'
import { ActionFields, AuthMark, RuleEditor } from './RuleEditor.jsx'
import { fieldOptions, sourceOptions } from './ruleModel.js'
import { secretConfirm, secretPlaces } from './secretModel.js'
import { projectSelectOptions } from './sessionModel.js'
import { addTag, checkPatch, formToPatch, isDirty, isSecretSet, mapServerErrors, popupRows, popupSelectOptions, selectOptions, SIZE_PRESETS, specToForm, validateForm } from './settingsModel.js'

const NO_ERRORS = Object.freeze({ fields: {}, rest: [], message: null })
const UNITS = ['s', 'm', 'h']
const UNIT_KEYS = { s: 'unitSecLong', m: 'unitMinLong', h: 'unitHourLong' }
/** 新增一条固定时刻时的默认值 */
const NEW_TIME = Object.freeze({ day: 'daily', at: '09:00' })

/** 时间单位下拉的选项 */
const unitOptions = () => UNITS.map(unit => ({ value: unit, label: t(UNIT_KEYS[unit]) }))

/** 「每天 / 周一 … 周日」下拉的选项（规格里 1 是周一，7 是周日） */
function dayOptions () {
  const names = t('weekdays').split(',')
  return [{ value: 'daily', label: t('everyDay') }, ...[1, 2, 3, 4, 5, 6, 7].map(day => ({ value: String(day), label: names[day % 7] }))]
}

/**
 * 一个数据源的定时设置：按间隔（数值 + 单位）/ 固定时刻（可增删多条）/ 仅手动
 * @param {{ source: any, showName: boolean, error?: string, mark?: any, onChange: (change: object) => void }} props
 * mark 是这个数据源的授权状态标记（本机命令、本地文件才有）；有它的时候即使只有一个数据源也把名称那一行显示出来
 */
function ScheduleField ({ source, showName, error, mark, onChange }) {
  const modes = [
    { value: 'interval', label: t('modeInterval') },
    { value: 'times', label: t('modeTimes') },
    { value: 'manual', label: t('modeManual') }
  ]
  const setTime = (index, change) => onChange({ times: source.times.map((row, i) => (i === index ? { ...row, ...change } : row)) })
  const name = t(`srcType_${source.type}`) === `srcType_${source.type}` ? source.type : t(`srcType_${source.type}`)
  return (
    <div className='mc-f'>
      {(showName || mark) && <span className='mc-row'><span><span className='mc-mono'>{source.id}</span> · {name}</span>{mark}</span>}
      <div className='mc-row wrap'>
        <Segmented
          label={t('fieldRefresh')}
          options={modes}
          value={source.mode}
          // 切到「固定时刻」时先给一条，省得对着空列表再点一次「添加」
          onChange={mode => onChange(mode === 'times' && source.times.length === 0 ? { mode, times: [{ ...NEW_TIME }] } : { mode })}
        />
        {source.mode === 'interval' && (
          <>
            <span className='mc-sub mc-s12'>{t('every')}</span>
            <input className='mc-in w48 mc-tn' type='text' inputMode='decimal' value={source.every} aria-label={t('intervalValue')} aria-invalid={error ? true : undefined} onChange={event => onChange({ every: event.target.value })} />
            <Select label={t('intervalUnit')} className='w72' value={source.unit} options={unitOptions()} onChange={unit => onChange({ unit })} />
          </>
        )}
      </div>
      {source.mode === 'times' && (
        <div className='mc-times'>
          {source.times.map((row, index) => (
            <div key={index} className='mc-row'>
              <Select label={t('timeDay')} className='w96' value={row.day} options={dayOptions()} onChange={day => setTime(index, { day })} />
              <input className='mc-in w96 mc-tn' type='time' value={row.at} aria-label={t('timeAt')} onChange={event => setTime(index, { at: event.target.value })} />
              <button className='mc-ibtn sm' type='button' aria-label={t('removeTime')} title={t('removeTime')} onClick={() => onChange({ times: source.times.filter((_, i) => i !== index) })}><Icon name='x' size={14} /></button>
            </div>
          ))}
          <div className='mc-row'>
            <button className='mc-btn sm' type='button' onClick={() => onChange({ times: [...source.times, { ...NEW_TIME }] })}><Icon name='plus' size={12} />{t('addTime')}</button>
          </div>
        </div>
      )}
      <FieldError text={error} />
    </div>
  )
}

/**
 * 密钥参数：只显示「已设置 / 未设置」；设置或更换时展开一个密码输入框。
 * 输入的值只在这个组件的局部状态里，提交的那一刻就清空，不进表单、不进仓库
 * @param {{ label: string, isSet: boolean, places: ReturnType<typeof secretPlaces>, onAuth?: () => void, onSave: (value: string, confirm: string[]) => Promise<{ ok: boolean, message?: string }>, onAskClear: () => void, focus?: boolean }} props
 * places.rows 是宿主列出的这个密钥的使用位置（逐条带着确认状态）：填写之前先让用户看清它会被用在哪里，
 * 保存时把其中待确认的那几项的指纹一并交给宿主——宿主只确认这些，不会顺带放行用户没见过的用法；
 * places.hints 是页面自己推算的提示（不允许的位置、还没保存的修改），不参与确认；
 * 密钥已经设置而仍有待确认的用法（填好之后规格又变了）时给出提示，onAuth 打开授权确认对话框；
 * focus 为真表示抽屉就是为了填它才打开的（从卡片上的「待填密钥」点进来）：滚到它这儿，还没设置的话直接展开输入框并把焦点放进去
 */
function SecretField ({ label, isSet, places, onAuth, onSave, onAskClear, focus = false }) {
  const ref = useRef(null)
  const { rows, hints } = places
  const [editing, setEditing] = useState(focus && !isSet)
  /**
   * 展开输入框那一刻清单上待确认项的指纹。保存时只确认其中仍在清单上的：
   * 用户低头输入的工夫里才冒出来的用法（卡片在别处被改了），他未必留意到，不能跟着这次保存一起放行
   */
  const [seen, setSeen] = useState(() => secretConfirm(rows))
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => {
    // 抽屉的焦点移入不滚动页面，这里单独把这一项滚到看得见的地方：密钥参数常常排在一长串设置的后面
    if (!focus) return
    try { ref.current?.scrollIntoView({ block: 'center' }) } catch {}
  }, [focus])

  function cancel () {
    setValue('')
    setError(null)
    setEditing(false)
  }

  async function submit () {
    if (busy || value === '') return
    const secret = value
    const confirm = secretConfirm(rows, seen)
    // 先清空再提交：值交给请求之后，界面上就不再留着它
    setValue('')
    setBusy(true)
    setError(null)
    const result = await onSave(secret, confirm)
    setBusy(false)
    if (result.ok) setEditing(false)
    else setError(result.message || t('runFailed'))
  }

  /** 展开输入框：记下此刻摆在用户眼前的待确认项 */
  function startEditing () {
    setSeen(secretConfirm(rows))
    setEditing(true)
  }

  const pending = rows.filter(row => row.state === 'pending').length
  return (
    <div className='mc-f' ref={ref}>
      <span>{label}</span>
      <div className='mc-use'>
        {rows.length === 0 && hints.length === 0 && <span>{t('secretUnused')}</span>}
        {rows.length > 0 && (
          <>
            <span>{t('secretUsedAt')}</span>
            <ul>
              {rows.map(row => (
                <li key={row.fingerprint || `${row.where}:${row.value}`}>
                  {/* 位置与内容都是宿主按已保存的规格给的（内容源自卡片规格），只当纯文本显示 */}
                  <span>{row.whereText}</span>
                  <b className='mc-mono'>{row.value}</b>
                  <span className={row.state === 'granted' ? 'mc-tag ok' : 'mc-tag warn'}>{t(row.state === 'granted' ? 'secretUseGranted' : 'secretUseWaiting')}</span>
                  {/* 输入框展开之后才出现的用法：这次保存不会确认它 */}
                  {editing && row.state === 'pending' && !seen.includes(row.fingerprint) && <span className='mc-tag err'><Icon name='warn' size={12} />{t('secretUseFresh')}</span>}
                  {row.insecure && <span className='mc-tag err'><Icon name='warn' size={12} />{t('usageInsecure')}</span>}
                </li>
              ))}
            </ul>
            <span>{t('secretTrustHint')}</span>
          </>
        )}
        {hints.length > 0 && (
          <>
            <span>{t('secretHintsTitle')}</span>
            <ul>
              {hints.map((hint, index) => (
                <li key={`${index}:${hint.where}`}>
                  <span>{hint.whereText}</span>
                  {hint.text && <b className={hint.mono ? 'mc-mono' : undefined}>{hint.text}</b>}
                  {hint.insecure && <span className='mc-tag err'><Icon name='warn' size={12} />{t('usageInsecure')}</span>}
                  {/* 旧数据里可能留着的写法：宿主不会在这些位置带上密钥，下次保存也会被拒绝，标出来让用户知道要改 */}
                  {hint.forbidden && <span className='mc-tag err'><Icon name='warn' size={12} />{t('usageForbidden')}</span>}
                  {hint.unpinned && <span className='mc-tag err'><Icon name='warn' size={12} />{t('usageUnpinned')}</span>}
                  {/* 表单里还没保存的修改：宿主还不知道，保存之后才会列进上面的清单等用户确认 */}
                  {hint.unsaved && <span className='mc-tag'>{t('usageUnsaved')}</span>}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {/* 密钥已经填过，但还有用法没确认（填好之后规格变了，或者保存的那一刻清单上多出了没看过的项）：确认之前宿主不会把密钥用到那里 */}
      {isSet && pending > 0 && (
        <div className='mc-row'>
          <span className='mc-tag warn'>{t('secretUsePending')}</span>
          <button className='mc-btn sm' type='button' onClick={onAuth}>{t('menuAuthPlain')}</button>
        </div>
      )}
      {editing
        ? (
          // 两种状态各带 key：结构相近，不带 key 时 React 会复用同一个输入框节点，autoFocus 不生效，焦点也会留在被复用的按钮上
          <div key='edit' className='mc-secret'>
            <input
              className='mc-in'
              type='password'
              autoComplete='new-password'
              autoFocus
              // 为了填它才打开抽屉时，抽屉的初始焦点落在这里而不是标题上
              data-autofocus={focus ? '' : undefined}
              value={value}
              placeholder={t('secretPlaceholder')}
              aria-label={label}
              readOnly={busy}
              onChange={event => setValue(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  submit()
                } else if (event.key === 'Escape') {
                  // 只收起这个输入框，不要把整个抽屉关掉
                  event.preventDefault()
                  event.stopPropagation()
                  if (!busy) cancel()
                }
              }}
            />
            <button className='mc-btn sm pri' type='button' disabled={busy || value === ''} onClick={submit}>{busy ? t('saving') : t('save')}</button>
            <button className='mc-btn sm' type='button' disabled={busy} onClick={cancel}>{t('cancel')}</button>
          </div>
          )
        : (
          <div key='view' className='mc-secret'>
            <input className='mc-in' type='password' value='' readOnly tabIndex={-1} placeholder={isSet ? '••••••••' : undefined} aria-label={label} />
            <span className={isSet ? 'mc-tag ok' : 'mc-tag'}>{isSet && <Icon name='check' size={12} />}{t(isSet ? 'secretSet' : 'secretUnset')}</span>
            <button className='mc-btn sm' type='button' data-autofocus={focus ? '' : undefined} onClick={startEditing}>{t(isSet ? 'secretChange' : 'secretSetup')}</button>
            {isSet && <button className='mc-btn sm' type='button' onClick={onAskClear}>{t('secretClear')}</button>}
          </div>
          )}
      <FieldError text={error} />
    </div>
  )
}

/**
 * 按参数定义渲染一个表单项
 * @param {{ def: any, value: any, error?: string, secretSet?: boolean, secretPlaces?: ReturnType<typeof secretPlaces>, secretFocus?: boolean, onChange: (value: any) => void, onSecretSave?: (value: string, confirm: string[]) => Promise<object>, onSecretClear?: () => void, onSecretAuth?: () => void }} props
 * secretSet、secretPlaces、secretFocus 只对密钥参数有意义：宿主说这个密钥是否已经设置、它被用在哪里及各处的确认状态
 * （onSecretAuth 打开授权确认）、抽屉是不是为了填它才打开的；
 * 密钥的保存与清除不经过表单，直接走各自的接口；保存时带上清单里待确认项的指纹
 */
function ParamField ({ def, value, error, secretSet, secretPlaces: places, secretFocus, onChange, onSecretSave, onSecretClear, onSecretAuth }) {
  const label = toText(def.label) || def.key
  const invalid = error ? true : undefined
  if (def.type === 'switch') {
    return <div className='mc-row'><span className='mc-lbl'>{label}</span><span className='mc-sp' /><Switch label={label} checked={value === true} onChange={onChange} /></div>
  }
  if (def.type === 'secret') {
    // 密钥的值不在规格里，页面也拿不到，只显示宿主告知的「已设置 / 未设置」
    return <SecretField label={label} isSet={secretSet === true} places={places ?? { rows: [], hints: [] }} onAuth={onSecretAuth} focus={secretFocus === true} onSave={onSecretSave} onAskClear={onSecretClear} />
  }
  if (def.type === 'select') {
    const options = selectOptions(def).map(option => ({ value: option.key, label: option.label }))
    // 当前值不在选项里（规格写错或还没选）时补一个空项，免得界面上显示成第一项、保存时却不是
    const list = options.some(option => option.value === value) ? options : [{ value: String(value ?? ''), label: value ? String(value) : t('selectNone') }, ...options]
    return <div className='mc-f'><span>{label}</span><Select label={label} value={String(value ?? '')} options={list} onChange={onChange} /><FieldError text={error} /></div>
  }
  if (def.type === 'duration') {
    const current = value && typeof value === 'object' ? value : { n: '', unit: 'm' }
    return (
      <div className='mc-f'>
        <span>{label}</span>
        <div className='mc-row'>
          <input className='mc-in w48 mc-tn' type='text' inputMode='decimal' value={current.n} aria-label={label} aria-invalid={invalid} onChange={event => onChange({ ...current, n: event.target.value })} />
          <Select label={t('intervalUnit')} className='w72' value={current.unit} options={unitOptions()} onChange={unit => onChange({ ...current, unit })} />
        </div>
        <FieldError text={error} />
      </div>
    )
  }
  const mono = def.type === 'url' || def.type === 'number'
  return (
    <label className='mc-f'>
      <span>{label}</span>
      <input
        className={mono ? 'mc-in mono' : 'mc-in'}
        type='text'
        inputMode={def.type === 'number' ? 'decimal' : (def.type === 'url' ? 'url' : undefined)}
        value={typeof value === 'string' ? value : ''}
        aria-invalid={invalid}
        onChange={event => onChange(event.target.value)}
      />
      <FieldError text={error} />
    </label>
  )
}

/**
 * 卡片设置抽屉
 * @param {{ store: any, actions: any, id: string, initial?: { aiUsage?: { usedToday: number, dailyLimit: number } | null, focusSecret?: string } }} props
 * initial 是打开时的初始状态：aiUsage 给渲染测试直接摆出 AI 刷新的用量；focusSecret 是要直接去填的密钥参数键（从「待填密钥」点进来）
 */
export function SettingsDrawer ({ store, actions, id, initial }) {
  const { aiUsage: initialUsage = null, focusSecret = null } = initial ?? {}
  const entry = useCardEntry(store, id)
  const ref = useRef(null)
  const projects = useProjects(store)
  /** AI 刷新今天的用量；读不到就是 null，提示里不带用量 */
  const [aiUsage, setAiUsage] = useState(initialUsage)
  const usesAi = hasAiSource(entry?.card)
  useEffect(() => {
    if (!usesAi) return undefined
    let alive = true
    Promise.resolve(actions.loadAiUsage?.()).then(usage => { if (alive && usage) setAiUsage(usage) }, () => {})
    return () => { alive = false }
  }, [actions, usesAi])
  /** 表单是相对哪一版规格填的：保存时只提交与它不同的字段 */
  const [base, setBase] = useState(() => entry?.card ?? null)
  const [form, setForm] = useState(() => specToForm(entry?.card))
  const [server, setServer] = useState(NO_ERRORS)
  const [saving, setSaving] = useState(false)
  /**
   * 正在等用户确认的事；null 表示没在确认。
   * { kind: 'close' | 'ai' } 有未保存的改动时关闭抽屉 / 转去「让 AI 修改」；
   * { kind: 'preview', popup } 有未保存的改动时去预览一个弹窗（弹窗会换掉这个抽屉）；
   * { kind: 'test', resolve } 有未保存的改动时「测试」的动作要换掉这个抽屉（打开详情 / 弹窗 / 会话、AI 刷新前的确认框），resolve 把用户的选择交回操作集；
   * { kind: 'secret', key, label } 清除一个密钥；{ kind: 'revoke', item } 撤销一项授权；
   * { kind: 'auth' } 授权确认对话框（叠在抽屉上面，关掉后回到抽屉，没保存的改动还在）
   */
  const [confirming, setConfirming] = useState(null)
  /** 正在输入的新标签；null 表示没在输入 */
  const [tagDraft, setTagDraft] = useState(null)
  const addTagRef = useRef(null)
  /** 用键盘收起标签输入框后，要把焦点还给「添加」按钮 */
  const refocusAdd = useRef(false)
  /** 关闭抽屉的函数定义在下面（要用到表单状态），这里先留个位置给按键兜底用 */
  const closeRef = useRef(() => {})
  /** 此刻有没有未保存的改动：「测试」的结果是异步回来的，那时要看的是最新的表单而不是点按钮那一刻的 */
  const dirtyRef = useRef(false)
  useOverlayFocus(ref)
  useOverlayKeys(ref, () => closeRef.current())
  useEffect(() => {
    if (tagDraft !== null || !refocusAdd.current) return
    refocusAdd.current = false
    try { addTagRef.current?.focus() } catch {}
  }, [tagDraft])
  if (!entry || !base) return null

  const card = entry.card
  // 抽屉开着的时候卡片在别处被改了（AI 修改、另一个窗口）：没有未保存的改动就直接跟上，有改动则保留用户正在填的内容
  if (card !== base && !saving && !isDirty(base, form)) {
    setBase(card)
    setForm(specToForm(card))
  }

  const dirty = isDirty(base, form)
  dirtyRef.current = dirty
  const local = validateForm(base, form)
  // 套上未保存改动的规格，只用来提示「这些修改保存后会多出哪些密钥用法」；表单填到一半转换不出来时就按已保存的算
  let draft = card
  if (dirty) {
    try { draft = { ...card, ...formToPatch(base, form).patch } } catch {}
  }
  const errors = { ...server.fields, ...local }
  const blocked = Object.keys(local).length > 0
  const schema = (Array.isArray(base.params?.schema) ? base.params.schema : []).filter(def => def && typeof def === 'object' && typeof def.key === 'string' && def.key)
  // 要去填的那个密钥参数确实在表单里时，初始焦点交给它；不在（规格刚被改过）就照常落在标题上
  const secretTarget = schema.some(def => def.type === 'secret' && def.key === focusSecret) ? focusSecret : null
  const baseForm = specToForm(base)
  // 授权状态说的是宿主手里已保存的规格：只有表单上对应的那一项没改过，才把标记显示在它旁边
  const auth = authByWhere(entry.runtime)
  const openAuth = () => setConfirming({ kind: 'auth' })
  const askRevoke = item => setConfirming({ kind: 'revoke', item })
  const clickSaved = deepEqual(form.click, baseForm.click)

  /** 改表单的同时清掉宿主上次返回的错误：它说的是上一次提交的内容 */
  const change = update => {
    setForm(update)
    if (server !== NO_ERRORS) setServer(NO_ERRORS)
  }
  const set = patch => change(prev => ({ ...prev, ...patch }))
  const setSource = (index, patch) => change(prev => ({ ...prev, sources: prev.sources.map((source, i) => (i === index ? { ...source, ...patch } : source)) }))
  const setParam = (key, value) => change(prev => ({ ...prev, params: { ...prev.params, [key]: value } }))

  const requestClose = () => {
    if (saving) return
    if (dirty) setConfirming({ kind: 'close' })
    else store.closeOverlay()
  }
  closeRef.current = requestClose

  /** 「让 AI 修改」会换掉这个抽屉：有没保存的改动时同样先问一句 */
  const requestAi = () => {
    if (saving) return
    if (dirty) setConfirming({ kind: 'ai' })
    else actions.requestAiModify(id)
  }

  /** 「预览」打开的就是真的弹窗，它同样会换掉这个抽屉：有没保存的改动时先问一句 */
  const requestPreview = popup => {
    if (saving) return
    if (dirty) setConfirming({ kind: 'preview', popup })
    else actions.openPopup(id, popup)
  }

  /**
   * 「测试」一个动作，结果是会换掉这个抽屉的页面端动作时由操作集来问这一句：没有未保存的改动就直接放行，
   * 有就弹出与「预览」同一个放弃确认，用户选了再继续
   * @returns {boolean | Promise<boolean>} 是否可以离开抽屉
   */
  const leaveForTest = () => {
    if (!dirtyRef.current) return true
    return new Promise(resolve => setConfirming({ kind: 'test', resolve }))
  }

  async function save () {
    if (saving || blocked || !dirty) return
    const change = formToPatch(base, form)
    // 先在页面上用同一套规格校验查一遍，不合格就不发请求，把问题标到对应的字段上
    const problems = checkPatch(base, change.patch)
    if (problems.length > 0) {
      setServer({ ...mapServerErrors(problems, base), message: null })
      return
    }
    setSaving(true)
    const result = await actions.saveSettings(id, change)
    if (result.ok) {
      // 改了告警规则时留在抽屉里：新保存的动作可能要授权，也只有保存之后才能测试
      const latest = store.getEntry(id)?.card
      if (change.patch.rules === undefined || !latest) {
        store.closeOverlay()
        return
      }
      setBase(latest)
      setForm(specToForm(latest))
      setServer(NO_ERRORS)
      setSaving(false)
      return
    }
    const mapped = mapServerErrors(result.errors, base)
    // 宿主没给逐项原因（网络不通、接口不存在等）时，把这次失败的原因整句显示在顶部
    setServer({ ...mapped, message: result.errors.length === 0 ? describeError(result.error) : null })
    // 可能只保存了一部分（规格已保存、改尺寸失败）：以宿主现在的规格为准重新比较，下次只提交还没生效的部分
    const latest = store.getEntry(id)?.card
    if (latest) setBase(latest)
    setSaving(false)
  }

  /** 把正在输入的标签加进去。keepOpen 为真时输入框留着，方便连续加几个 */
  function commitTag (keepOpen) {
    if (tagDraft !== null && addTag(form.tags, tagDraft) !== form.tags) set({ tags: addTag(form.tags, tagDraft) })
    setTagDraft(keepOpen ? '' : null)
  }

  function onKeyDown (event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      requestClose()
      return
    }
    trapTab(event, ref.current)
  }

  const sizeValue = `${form.w}x${form.h}`
  const sizeOptions = SIZE_PRESETS.map(preset => ({ value: `${preset.w}x${preset.h}`, label: t('sizeLabel', { name: t(`size_${preset.key}`), w: preset.w, h: preset.h }) }))
  // 当前尺寸不是任何一个快捷档（拖手柄缩放出来的）时，多显示一项「自定义」
  if (!sizeOptions.some(option => option.value === sizeValue)) sizeOptions.push({ value: sizeValue, label: t('sizeLabel', { name: t('size_custom'), w: form.w, h: form.h }) })

  let confirm = null
  if (confirming?.kind === 'close' || confirming?.kind === 'ai' || confirming?.kind === 'preview' || confirming?.kind === 'test') {
    confirm = (
      <ConfirmDialog
        title={t('discardTitle')}
        body={t('discardBody')}
        confirmLabel={t('discardConfirm')}
        cancelLabel={t('discardCancel')}
        danger
        onConfirm={() => {
          if (confirming.kind === 'ai') actions.requestAiModify(id)
          else if (confirming.kind === 'preview') actions.openPopup(id, confirming.popup)
          else if (confirming.kind === 'test') {
            // 动作不一定真的换掉抽屉（比如它指向的弹窗已经不在了）：先把确认框收掉，再让操作集继续
            setConfirming(null)
            confirming.resolve(true)
          } else store.closeOverlay()
        }}
        onCancel={() => {
          setConfirming(null)
          if (confirming.kind === 'test') confirming.resolve(false)
        }}
      />
    )
  } else if (confirming?.kind === 'secret') {
    confirm = (
      <ConfirmDialog
        title={t('secretClearTitle', { name: confirming.label })}
        body={t('secretClearBody')}
        confirmLabel={t('secretClear')}
        danger
        onConfirm={() => {
          setConfirming(null)
          actions.clearSecret(id, confirming.key).then(result => { if (!result.ok) actions.notify(t('opFailed', { action: t('secretClear'), error: result.message ?? '' }), { error: true }) })
        }}
        onCancel={() => setConfirming(null)}
      />
    )
  } else if (confirming?.kind === 'revoke') {
    confirm = (
      <ConfirmDialog
        title={t('revokeTitle')}
        body={t('revokeBody')}
        confirmLabel={t('revokeAuth')}
        danger
        onConfirm={() => {
          setConfirming(null)
          actions.revokeAuth(id, confirming.item)
        }}
        onCancel={() => setConfirming(null)}
      />
    )
  } else if (confirming?.kind === 'auth') {
    confirm = <AuthDialog store={store} actions={actions} id={id} onClose={() => setConfirming(null)} />
  }

  // 弹窗说的是已保存的规格（和授权状态一样）：列表、「打开弹窗」的可选项都按宿主手里的那一版
  const popups = popupRows(card)

  return (
    <>
      <div className='mc-scrim light' onClick={requestClose} />
      <aside ref={ref} className='mc-drawer' role='dialog' aria-modal='true' aria-label={t('settingsTitle')} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className='mc-wh'>
          <Icon name='gear' />
          <h2>{t('settingsTitle')} · {titleOf(base)}</h2>
          <span className='mc-sp' />
          <button className='mc-ibtn' type='button' aria-label={t('close')} title={t('close')} onClick={requestClose}><Icon name='x' /></button>
        </div>
        <div className='mc-wb'>
          {(server.message || server.rest.length > 0) && (
            <div className='mc-note' role='alert'>
              <Icon name='warn' />
              <div>
                {server.message && <div>{t('saveFailed', { error: server.message })}</div>}
                {server.rest.map((line, index) => <div key={index}>{line}</div>)}
              </div>
            </div>
          )}
          <div className='mc-sec'>
            <h3>{t('secGeneral')}</h3>
            <div className='mc-g2'>
              <div className='mc-f'>
                <span className='mc-row'>{t('fieldTitle')}<span className='mc-sp' />{t('fieldShowTitle')}<Switch small label={t('fieldShowTitleLong')} checked={form.showTitle} onChange={showTitle => set({ showTitle })} /></span>
                <input className='mc-in' type='text' data-autofocus={secretTarget === null ? '' : undefined} value={form.title} aria-label={t('fieldTitle')} aria-invalid={errors.title ? true : undefined} onChange={event => set({ title: event.target.value })} />
                <FieldError text={errors.title} />
              </div>
              <div className='mc-f'>
                <span>{t('fieldProject')}</span>
                {/* 项目列表读不到时只有「不关联」（已关联的会多一项「项目已移除」），其余设置照常可改 */}
                <Select label={t('fieldProject')} value={form.projectId} options={projectSelectOptions(projects, form.projectId)} onChange={projectId => set({ projectId })} />
              </div>
            </div>
            <ActionFields form={form.click} onChange={click => set({ click })} errors={errors} prefix='click' label={t('fieldOnClick')} granted={clickSaved && auth.get('onClick')?.state === 'granted'} popups={popupSelectOptions(card, form.click.popup)} hasPopups={popups.length > 0} />
            {clickSaved && auth.has('onClick') && <div className='mc-row'><AuthMark auth={auth.get('onClick')} onAuth={openAuth} onRevoke={askRevoke} /></div>}
            <div className='mc-g2'>
              <div className='mc-f'>
                <span>{t('fieldTags')}</span>
                <div className='mc-row wrap'>
                  {form.tags.map(tag => (
                    <span key={tag} className='mc-pill'>
                      {tag}
                      <button className='mc-pillx' type='button' aria-label={t('removeTag', { tag })} title={t('removeTag', { tag })} onClick={() => set({ tags: form.tags.filter(item => item !== tag) })}><Icon name='x' size={12} /></button>
                    </span>
                  ))}
                  {tagDraft === null
                    ? <button ref={addTagRef} className='mc-btn sm' type='button' onClick={() => setTagDraft('')}><Icon name='plus' size={12} />{t('addTag')}</button>
                    : (
                      <input
                        className='mc-in tag'
                        type='text'
                        autoFocus
                        value={tagDraft}
                        aria-label={t('addTag')}
                        onChange={event => setTagDraft(event.target.value)}
                        // 按 Esc 取消时输入框被移除也可能触发失焦，这时不能把取消的内容加进去
                        onBlur={() => { if (!refocusAdd.current) commitTag(false) }}
                        onKeyDown={event => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            commitTag(true)
                          } else if (event.key === 'Escape') {
                            // 只取消这次输入，不要把整个抽屉关掉
                            event.preventDefault()
                            event.stopPropagation()
                            refocusAdd.current = true
                            setTagDraft(null)
                          }
                        }}
                      />
                      )}
                </div>
                <FieldError text={errors.tags} />
              </div>
            </div>
          </div>
          <div className='mc-sec'>
            <h3>{t('secLook')}</h3>
            <div className='mc-row'>
              <Segmented label={t('fieldSkin')} options={SKINS.map(skin => ({ value: skin, label: t(`skin_${skin}`) }))} value={form.skin} onChange={skin => set({ skin })} />
              <span className='mc-sp' />
              <Swatches label={t('fieldColor')} colors={COLORS} value={form.color} onChange={color => set({ color })} names={color => t(`color_${color}`)} />
            </div>
            <div className='mc-row'>
              <Segmented
                label={t('fieldSize')}
                options={sizeOptions}
                value={sizeValue}
                onChange={value => {
                  const [w, h] = value.split('x').map(Number)
                  set({ w, h })
                }}
              />
            </div>
            <FieldError text={errors.size} />
            {form.sources.length === 0
              ? <p className='mc-sub mc-s12 mc-p0'>{t('noSourcesRefresh')}</p>
              : form.sources.map((source, index) => (
                <ScheduleField
                  key={source.id || index}
                  source={source}
                  showName={form.sources.length > 1}
                  error={errors[`source:${source.id}`]}
                  mark={auth.has(`sources.${source.id}`) ? <AuthMark auth={auth.get(`sources.${source.id}`)} onAuth={openAuth} onRevoke={askRevoke} /> : null}
                  onChange={patch => setSource(index, patch)}
                />
              ))}
            {usesAi && (
              <p className='mc-sub mc-s12 mc-p0'>
                {t('aiRefreshHint', { min: durationText(MIN_INTERVAL_SEC.ai) })}
                {aiUsage && t('aiRefreshUsage', { used: aiUsage.usedToday, limit: aiUsage.dailyLimit })}
              </p>
            )}
          </div>
          {base.view?.type === 'html' && (
            <div className='mc-sec'>
              <h3>{t('secHtml')}</h3>
              <p className='mc-sub mc-s12 mc-p0'>{t('htmlNote')}</p>
              {auth.has(HTML_WHERE) && <div className='mc-row'><AuthMark auth={auth.get(HTML_WHERE)} onAuth={openAuth} onRevoke={askRevoke} /></div>}
              {/* 只读的源码：当纯文本显示，改内容走「让 AI 修改」 */}
              <pre className='mc-raw' tabIndex={0} aria-label={t('htmlSource')}>{typeof base.view.html === 'string' ? base.view.html : ''}</pre>
            </div>
          )}
          {popups.length > 0 && (
            <div className='mc-sec'>
              <h3>{t('secPopups')}</h3>
              {/* 弹窗没有表单编辑：只读列出，改内容走「让 AI 修改」 */}
              <p className='mc-sub mc-s12 mc-p0'>{t('popupsNote')}</p>
              {popups.map(row => {
                const where = popupBase(row.id)
                return (
                  <div key={row.id} className='mc-row'>
                    {/* 标题来自卡片规格，只当纯文本显示 */}
                    <span className='mc-ell' title={row.id}>{row.name}</span>
                    <span className='mc-tag'>{t(`popupSize_${row.size}`)}</span>
                    <span className='mc-tag'>{t(`popupKind_${row.kind}`)}</span>
                    {/* 弹窗的自定义内容单独授权：状态标在它自己这一行 */}
                    {auth.has(where) && <AuthMark auth={auth.get(where)} onAuth={openAuth} onRevoke={askRevoke} />}
                    <span className='mc-sp' />
                    <button className='mc-btn sm' type='button' disabled={saving} onClick={() => requestPreview(row.id)}>{t('popupPreview')}</button>
                  </div>
                )
              })}
            </div>
          )}
          {schema.length > 0 && (
            <div className='mc-sec'>
              <h3>{t('secParams')}{base.createdBy === 'ai' && <span className='mc-tag acc'>{t('paramsByAi')}</span>}</h3>
              {schema.map(def => (
                <ParamField
                  key={def.key}
                  def={def}
                  value={form.params[def.key]}
                  error={errors[`param:${def.key}`]}
                  secretSet={isSecretSet(entry.runtime, def.key)}
                  // 清单以宿主按已保存的规格给出的密钥使用项为准；表单里没保存的改动只出现在提示里
                  secretPlaces={def.type === 'secret' ? secretPlaces(card, entry.runtime, def.key, draft) : undefined}
                  secretFocus={def.key === secretTarget}
                  onChange={value => setParam(def.key, value)}
                  onSecretSave={(value, confirm) => actions.setSecret(id, def.key, value, confirm)}
                  onSecretClear={() => setConfirming({ kind: 'secret', key: def.key, label: toText(def.label) || def.key })}
                  onSecretAuth={openAuth}
                />
              ))}
            </div>
          )}
          <RuleEditor
            card={base}
            rules={form.rules}
            baseRules={baseForm.rules}
            onChange={rules => set({ rules })}
            errors={errors}
            fields={fieldOptions(entry.runtime)}
            sources={sourceOptions(base)}
            auth={auth}
            onAuth={openAuth}
            onRevoke={askRevoke}
            onTest={where => actions.testAction(id, where, leaveForTest)}
          />
        </div>
        <div className='mc-wf'>
          <button className='mc-btn' type='button' disabled={saving} onClick={requestAi}><Icon name='spark' />{t('menuAi')}</button>
          <span className='mc-sp' />
          <button className='mc-btn' type='button' disabled={saving} onClick={requestClose}>{t('cancel')}</button>
          <button className='mc-btn pri' type='button' disabled={saving || blocked || !dirty} onClick={save}>{saving ? t('saving') : t('save')}</button>
        </div>
      </aside>
      {confirm}
    </>
  )
}
