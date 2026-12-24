/*
 * @Description: 卡片设置抽屉：通用项、外观与刷新、按参数定义动态生成的表单、只读的告警规则；保存时只提交改动过的字段
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/SettingsDrawer.jsx
 */
import { useEffect, useRef, useState } from 'react'
import { COLORS, SKINS } from '../../shared/spec.js'
import { describeError, titleOf } from '../board/actions.js'
import { trapTab, useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { toText } from '../widgets/calc.js'
import { FieldError, Segmented, Select, Swatches, Switch } from './controls.jsx'
import { RuleList } from './DetailDrawer.jsx'
import { ConfirmDialog } from './Dialogs.jsx'
import { addTag, formToPatch, isDirty, isSecretSet, mapServerErrors, selectOptions, SIZE_PRESETS, specToForm, validateForm } from './settingsModel.js'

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
 * @param {{ source: any, showName: boolean, error?: string, onChange: (change: object) => void }} props
 */
function ScheduleField ({ source, showName, error, onChange }) {
  const modes = [
    { value: 'interval', label: t('modeInterval') },
    { value: 'times', label: t('modeTimes') },
    { value: 'manual', label: t('modeManual') }
  ]
  const setTime = (index, change) => onChange({ times: source.times.map((row, i) => (i === index ? { ...row, ...change } : row)) })
  const name = t(`srcType_${source.type}`) === `srcType_${source.type}` ? source.type : t(`srcType_${source.type}`)
  return (
    <div className='mc-f'>
      {showName && <span><span className='mc-mono'>{source.id}</span> · {name}</span>}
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
 * 按参数定义渲染一个表单项
 * @param {{ def: any, value: any, error?: string, secretSet?: boolean, onChange: (value: any) => void }} props
 * secretSet 只对密钥参数有意义：宿主说这个密钥是否已经设置
 */
function ParamField ({ def, value, error, secretSet, onChange }) {
  const label = toText(def.label) || def.key
  const invalid = error ? true : undefined
  if (def.type === 'switch') {
    return <div className='mc-row'><span className='mc-lbl'>{label}</span><span className='mc-sp' /><Switch label={label} checked={value === true} onChange={onChange} /></div>
  }
  if (def.type === 'secret') {
    // 密钥的值不在规格里，页面也拿不到，只显示宿主告知的「已设置 / 未设置」；填写与更换随凭据服务接入（动作与告警里程碑）
    return (
      <div className='mc-f'>
        <span>{label}</span>
        <div className='mc-secret'>
          <input className='mc-in' type='password' value='' readOnly placeholder='••••••••' aria-label={label} />
          <span className={secretSet ? 'mc-tag ok' : 'mc-tag'}>{t(secretSet ? 'secretSet' : 'secretUnset')}</span>
          <button className='mc-btn sm' type='button' disabled title={t('comingSoon', { name: t('secretChange') })}>{t('secretChange')}</button>
        </div>
      </div>
    )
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
 * @param {{ store: any, actions: any, id: string }} props
 */
export function SettingsDrawer ({ store, actions, id }) {
  const entry = useCardEntry(store, id)
  const ref = useRef(null)
  /** 表单是相对哪一版规格填的：保存时只提交与它不同的字段 */
  const [base, setBase] = useState(() => entry?.card ?? null)
  const [form, setForm] = useState(() => specToForm(entry?.card))
  const [server, setServer] = useState(NO_ERRORS)
  const [saving, setSaving] = useState(false)
  /** 有未保存的改动时要先确认的去向：'close' 关闭抽屉，'ai' 转去「让 AI 修改」；null 表示没在确认 */
  const [confirming, setConfirming] = useState(null)
  /** 正在输入的新标签；null 表示没在输入 */
  const [tagDraft, setTagDraft] = useState(null)
  const addTagRef = useRef(null)
  /** 用键盘收起标签输入框后，要把焦点还给「添加」按钮 */
  const refocusAdd = useRef(false)
  /** 关闭抽屉的函数定义在下面（要用到表单状态），这里先留个位置给按键兜底用 */
  const closeRef = useRef(() => {})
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
  const errors = { ...server.fields, ...validateForm(base, form) }
  const blocked = Object.keys(validateForm(base, form)).length > 0
  const schema = (Array.isArray(base.params?.schema) ? base.params.schema : []).filter(def => def && typeof def === 'object' && typeof def.key === 'string' && def.key)
  const rules = Array.isArray(base.rules) ? base.rules : []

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
    if (dirty) setConfirming('close')
    else store.closeOverlay()
  }
  closeRef.current = requestClose

  /** 「让 AI 修改」会换掉这个抽屉：有没保存的改动时同样先问一句 */
  const requestAi = () => {
    if (saving) return
    if (dirty) setConfirming('ai')
    else actions.requestAiModify(id)
  }

  async function save () {
    if (saving || blocked || !dirty) return
    setSaving(true)
    const result = await actions.saveSettings(id, formToPatch(base, form))
    if (result.ok) {
      store.closeOverlay()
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
  const clickOptions = [{ value: 'detail', label: t('clickDetail') }, { value: 'link', label: t('clickLink') }]
  // 规格里是本里程碑还不能编辑的动作（发起会话、执行命令等）：原样保留，除非用户主动改成别的
  if (form.clickType === 'keep') clickOptions.push({ value: 'keep', label: t('clickKeep', { name: toText(base.onClick?.type) }) })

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
                <input className='mc-in' type='text' data-autofocus='' value={form.title} aria-label={t('fieldTitle')} aria-invalid={errors.title ? true : undefined} onChange={event => set({ title: event.target.value })} />
                <FieldError text={errors.title} />
              </div>
              <div className='mc-f'>
                <span>{t('fieldOnClick')}</span>
                <Select label={t('fieldOnClick')} value={form.clickType} options={clickOptions} onChange={clickType => set({ clickType })} />
              </div>
            </div>
            {form.clickType === 'link' && (
              <label className='mc-f'>
                <span>{t('fieldLinkUrl')}</span>
                <input className='mc-in mono' type='text' inputMode='url' value={form.clickUrl} placeholder='https://' aria-invalid={errors.clickUrl ? true : undefined} onChange={event => set({ clickUrl: event.target.value })} />
                <FieldError text={errors.clickUrl} />
              </label>
            )}
            <div className='mc-g2'>
              <div className='mc-f'>
                <span>{t('fieldProject')}</span>
                {/* 项目关联在会话内入口的里程碑接入，先只有「不关联」 */}
                <Select label={t('fieldProject')} value='' options={[{ value: '', label: t('projectNone') }]} onChange={() => {}} disabled title={t('comingSoon', { name: t('fieldProject') })} />
              </div>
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
                <ScheduleField key={source.id || index} source={source} showName={form.sources.length > 1} error={errors[`source:${source.id}`]} onChange={patch => setSource(index, patch)} />
              ))}
          </div>
          {schema.length > 0 && (
            <div className='mc-sec'>
              <h3>{t('secParams')}{base.createdBy === 'ai' && <span className='mc-tag acc'>{t('paramsByAi')}</span>}</h3>
              {schema.map(def => (
                <ParamField key={def.key} def={def} value={form.params[def.key]} error={errors[`param:${def.key}`]} secretSet={isSecretSet(entry.runtime, def.key)} onChange={value => setParam(def.key, value)} />
              ))}
            </div>
          )}
          <div className='mc-sec'>
            <h3>{t('rulesTitle')}<span className='mc-sp' /><span className='mc-sub mc-s12 mc-w400'>{t('rulesReadonly')}</span></h3>
            {rules.length === 0 ? <p className='mc-sub mc-s12 mc-p0'>{t('noRules')}</p> : <RuleList rules={rules} />}
          </div>
        </div>
        <div className='mc-wf'>
          <button className='mc-btn' type='button' disabled={saving} onClick={requestAi}><Icon name='spark' />{t('menuAi')}</button>
          <span className='mc-sp' />
          <button className='mc-btn' type='button' disabled={saving} onClick={requestClose}>{t('cancel')}</button>
          <button className='mc-btn pri' type='button' disabled={saving || blocked || !dirty} onClick={save}>{saving ? t('saving') : t('save')}</button>
        </div>
      </aside>
      {confirming && (
        <ConfirmDialog
          title={t('discardTitle')}
          body={t('discardBody')}
          confirmLabel={t('discardConfirm')}
          cancelLabel={t('discardCancel')}
          danger
          onConfirm={() => (confirming === 'ai' ? actions.requestAiModify(id) : store.closeOverlay())}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  )
}
