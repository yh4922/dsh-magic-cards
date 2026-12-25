/*
 * @Description: 动作与告警规则的编辑器（设置抽屉里用）：动作的类型与字段表单、条件编辑（比较 / 变化 / 连续失败 / 持续满足 / 一层且或组合）、动作的增删排序与测试、授权状态标记
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/client/overlays/RuleEditor.jsx
 */
import { useState } from 'react'
import { deepEqual } from '../../shared/util.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { AUTH_ACTION_TYPES } from './authModel.js'
import { FieldError, Segmented, Select, Switch } from './controls.jsx'
import { describeRule } from './detailModel.js'
import {
  ACTION_TYPES, CLICK_ONLY_ACTION_TYPES, COMPARE_OPS, CONDITION_KINDS, emptyActionForm, emptyConditionForm, formToRule, GROUP_ITEM_KINDS, LINK_TARGETS,
  moveItem, newRuleForm, NOTIFY_LEVELS, RULE_ACTION_TYPES, switchConditionKind, WEBHOOK_METHODS
} from './ruleModel.js'

/** 字段输入框共用的候选列表 id（同一时间只开着一个设置抽屉） */
const FIELD_LIST_ID = 'mcx-rule-fields'

/**
 * 授权状态标记：待授权时是一个能点开授权对话框的标签，已授权时给出「撤销授权」
 * @param {{ auth?: { state: 'pending' | 'granted', item: object } | null, onAuth: () => void, onRevoke: (item: object) => void, name?: string }} props
 * name 是这一项的称呼（如「Webhook」），待授权标签上会带着它
 */
export function AuthMark ({ auth, onAuth, onRevoke, name }) {
  if (!auth) return null
  if (auth.state === 'pending') {
    return <button className='mc-tag warn mc-tagbtn' type='button' title={t('menuAuthPlain')} onClick={onAuth}>{name ? t('pendingAuthOf', { name }) : t('pendingAuth')}</button>
  }
  return (
    <>
      <span className='mc-tag ok'><Icon name='check' size={12} />{t('authGranted')}</span>
      <button className='mc-a mc-linkbtn' type='button' onClick={() => onRevoke(auth.item)}>{t('revokeAuth')}</button>
    </>
  )
}

/** 动作类型的名称；不认识的类型原样显示 */
function actionName (type) {
  const key = `act_${type}`
  return t(key) === key ? String(type) : t(key)
}

/**
 * 一个动作的表单：类型下拉 + 该类型的字段
 * @param {{ form: ReturnType<typeof emptyActionForm>, onChange: (form: object) => void, errors: Record<string, string>, prefix: string, label: string, granted?: boolean, rule?: boolean, popups?: Array<{ value: string, label: string }>, hasPopups?: boolean }} props
 * errors 的键是「prefix.字段名」；label 是类型下拉的名称；granted 为真表示这个动作（已保存的内容）已经授权过，不必再提示「保存后需要授权」。
 * rule 为真表示这是告警规则里的动作：规则由宿主在后台触发，页面端动作（打开详情、打开链接、刷新卡片、打开弹窗、打开会话）不会执行，所以类型下拉里不提供；
 * 已有规格里带着的照原样只读显示并说明原因，用户可以换成别的类型或删掉它。
 * popups 是「打开弹窗」可选的弹窗（settingsModel.js 的 popupSelectOptions），hasPopups 表示这张卡片有没有弹窗：
 * 一个都没有时「打开弹窗」列在下拉里但不能选，选项上直接写明用「让 AI 修改」添加。只有「点击卡片时」的表单会给这两个属性。
 * 字段下方的提示按宿主实际的规则分开写：命令与工作目录、邮件收件人、Webhook 的主机是用户授权的对象，不能由数据源的数据决定；
 * 笼统地说「可以引用数据」会让人照着写、保存后却执行不了
 */
export function ActionFields ({ form, onChange, errors, prefix, label, granted = false, rule = false, popups = [], hasPopups = false }) {
  const set = patch => onChange({ ...form, ...patch })
  const err = name => errors[`${prefix}.${name}`]
  const invalid = name => (err(name) ? true : undefined)
  /** 字段下方的说明（extra.hint 是文案键）。放在 label 里，读屏读到这个输入框时会一并读出 */
  const hint = extra => (extra.hint ? <small className='mc-hintline'>{t(extra.hint)}</small> : null)
  const input = (name, labelKey, extra = {}) => (
    <label className='mc-f'>
      <span>{t(labelKey)}</span>
      <input className={extra.mono ? 'mc-in mono' : 'mc-in'} type='text' inputMode={extra.inputMode} value={form[name]} placeholder={extra.placeholder} aria-invalid={invalid(name)} onChange={event => set({ [name]: event.target.value })} />
      {hint(extra)}
      <FieldError text={err(name)} />
    </label>
  )
  const area = (name, labelKey, extra = {}) => (
    <label className='mc-f'>
      <span>{t(labelKey)}</span>
      <textarea className={extra.mono ? 'mc-in mono mc-ta' : 'mc-in mc-ta'} value={form[name]} placeholder={extra.placeholder} aria-invalid={invalid(name)} onChange={event => set({ [name]: event.target.value })} />
      {hint(extra)}
      <FieldError text={err(name)} />
    </label>
  )
  const offered = rule ? RULE_ACTION_TYPES : ACTION_TYPES
  // 不在可选项里的类型（页面不认识的，或规则里留着的页面端动作）照样列出来：不能因为打开了表单就悄悄换成别的
  const types = offered.includes(form.type) ? offered : [...offered, form.type]
  const clickOnly = rule && CLICK_ONLY_ACTION_TYPES.includes(form.type)
  // 表单最下面那句「可以引用卡片的数据」：有字段另有限制的类型说「其余字段」，全部字段都有限制的命令动作不说这句
  const tail = clickOnly ? undefined : { link: 'templateHint', session: 'templateHint', notify: 'templateHint', webhook: 'templateHintRest', email: 'templateHintRest' }[form.type]
  // 卡片没有弹窗时「打开弹窗」不能选；已经选着它的（旧数据）照样列出来，由校验报错
  const noPopups = !rule && !hasPopups
  return (
    <>
      <div className='mc-f'>
        <span>{label}</span>
        {/* 弹窗没有表单可建：不能选的那一项上直接说清楚去哪儿加，不然它灰着却不知道为什么 */}
        <Select label={label} value={form.type} options={types.map(type => (type === 'popup' && noPopups ? { value: type, label: t('actPopupNone'), disabled: form.type !== 'popup' } : { value: type, label: actionName(type) }))} onChange={type => set({ type })} />
        <FieldError text={err('type')} />
      </div>
      {clickOnly && (
        <>
          <p className='mc-err mc-s12 mc-p0' role='note'>{t('actionClickOnly')}</p>
          {/* 内容只读：这个动作在规则里不会执行，改它没有意义 */}
          {form.type === 'link' && <dl className='mc-kv'><dt>{t('fieldLinkUrl')}</dt><dd className='mc-mono'>{form.url}</dd></dl>}
        </>
      )}
      {form.type === 'popup' && !clickOnly && (
        <div className='mc-f'>
          <span>{t('fieldPopup')}</span>
          <Select label={t('fieldPopup')} value={form.popup} options={popups} disabled={!hasPopups} onChange={popup => set({ popup })} />
          {!hasPopups && <small className='mc-hintline'>{t('popupNoneHint')}</small>}
          <FieldError text={err('popup')} />
        </div>
      )}
      {!granted && AUTH_ACTION_TYPES.includes(form.type) && <p className='mc-sub mc-s12 mc-p0 mc-row'><Icon name='lock' size={12} />{t('authAfterSave')}</p>}
      {form.type === 'openSession' && !clickOnly && input('sessionId', 'fieldSessionId', { mono: true, placeholder: 'session-…', hint: 'sessionIdHint' })}
      {form.type === 'link' && !clickOnly && (
        <>
          {input('url', 'fieldLinkUrl', { mono: true, inputMode: 'url', placeholder: 'https://' })}
          <div className='mc-row'>
            <span className='mc-lbl'>{t('fieldLinkTarget')}</span>
            <Segmented label={t('fieldLinkTarget')} options={LINK_TARGETS.map(target => ({ value: target, label: t(`linkTarget_${target}`) }))} value={form.target} onChange={target => set({ target })} />
          </div>
        </>
      )}
      {form.type === 'session' && area('prompt', 'fieldPrompt', { placeholder: t('fieldPromptHint') })}
      {form.type === 'notify' && (
        <>
          {input('title', 'fieldNotifyTitle')}
          {area('body', 'fieldNotifyBody')}
          <div className='mc-row wrap'>
            <span className='mc-lbl'>{t('fieldLevel')}</span>
            <Select label={t('fieldLevel')} className='w96' value={form.level} options={NOTIFY_LEVELS.map(level => ({ value: level, label: t(`level_${level}`) }))} onChange={level => set({ level })} />
            <span className='mc-sp' />
            <span className='mc-lbl'>{t('fieldDesktop')}</span>
            <Switch small label={t('fieldDesktop')} checked={form.desktop} onChange={desktop => set({ desktop })} />
          </div>
        </>
      )}
      {form.type === 'webhook' && (
        <>
          <div className='mc-row top'>
            <div className='mc-f'>
              <span>{t('fieldMethod')}</span>
              <Select label={t('fieldMethod')} className='w96' value={form.method} options={(WEBHOOK_METHODS.includes(form.method) ? WEBHOOK_METHODS : [...WEBHOOK_METHODS, form.method]).map(method => ({ value: method, label: method }))} onChange={method => set({ method })} />
            </div>
            <div className='mc-grow'>{input('url', 'fieldWebhookUrl', { mono: true, inputMode: 'url', placeholder: 'https://', hint: 'hintWebhookUrl' })}</div>
          </div>
          {area('headers', 'fieldHeaders', { mono: true, placeholder: 'Content-Type: application/json' })}
          {area('payload', 'fieldPayload', { mono: true })}
        </>
      )}
      {form.type === 'email' && (
        <>
          {input('to', 'fieldEmailTo', { placeholder: t('fieldEmailToHint'), hint: 'hintTrustedOnly' })}
          {input('subject', 'fieldSubject')}
          {area('text', 'fieldEmailText')}
        </>
      )}
      {form.type === 'command' && (
        <>
          {area('command', 'fieldCommand', { mono: true, hint: 'hintTrustedOnly' })}
          <div className='mc-row top'>
            <div className='mc-grow'>{input('cwd', 'fieldCwd', { mono: true, hint: 'hintTrustedOnly' })}</div>
            <div className='mc-f'>
              <span>{t('fieldTimeout')}</span>
              <input className='mc-in w72 mc-tn' type='text' inputMode='decimal' value={form.timeoutSec} aria-label={t('fieldTimeout')} aria-invalid={invalid('timeoutSec')} onChange={event => set({ timeoutSec: event.target.value })} />
            </div>
          </div>
          <FieldError text={err('timeoutSec')} />
          {/* 卡片数据怎么交给命令以宿主 command 动作的实现为准（src/host/actions/command.js）：缺省不传；开了这个开关（规格里的 stdin: 'data'）才走标准输入，不进命令行也不进环境变量 */}
          <div className='mc-row'>
            <span className='mc-lbl'>{t('fieldCommandStdin')}</span>
            <span className='mc-sp' />
            <Switch small label={t('fieldCommandStdin')} checked={form.stdin === true} onChange={stdin => set({ stdin })} />
          </div>
          <p className='mc-sub mc-s12 mc-p0'>{t('hintCommandStdin')}</p>
        </>
      )}
      {tail && <p className='mc-sub mc-s12 mc-p0'>{t(tail)}</p>}
    </>
  )
}

/**
 * 一个（非组合的）条件：比较 / 发生变化 / 连续失败 / 持续满足
 * @param {{ form: any, onChange: (form: object) => void, sources: string[], error?: string }} props
 */
function ConditionLeaf ({ form, onChange, sources, error }) {
  const set = patch => onChange({ ...form, ...patch })
  const fieldInput = (value, onField) => (
    <input className='mc-in mono mc-fld' type='text' list={FIELD_LIST_ID} value={value} placeholder={t('fieldPathHint')} aria-label={t('condField')} aria-invalid={error ? true : undefined} onChange={event => onField(event.target.value)} />
  )
  const compare = (cond, onCond) => (
    <>
      {fieldInput(cond.field, field => onCond({ ...cond, field }))}
      <Select label={t('condOp')} className='w96' value={cond.op} options={COMPARE_OPS.map(op => ({ value: op, label: t(`cmp_${op}`) }))} onChange={op => onCond({ ...cond, op })} />
      {cond.op !== 'exists' && cond.op !== 'missing' && (
        <input className='mc-in w96 mc-tn' type='text' value={cond.value} aria-label={t('condValue')} placeholder={t('condValue')} aria-invalid={error ? true : undefined} onChange={event => onCond({ ...cond, value: event.target.value })} />
      )}
    </>
  )
  let body = null
  if (form.kind === 'compare') body = compare(form, onChange)
  else if (form.kind === 'changed') body = <>{fieldInput(form.field, field => set({ field }))}<span className='mc-sub mc-s12'>{t('ruleChanged')}</span></>
  else if (form.kind === 'failures') {
    // 规格里引用的数据源已经不在了：照样列出来，由校验报错，而不是悄悄换成第一个
    const list = sources.includes(form.source) || form.source === '' ? sources : [form.source, ...sources]
    body = (
      <>
        <Select label={t('condSource')} className='w120' value={form.source} options={[...(form.source === '' ? [{ value: '', label: t('selectNone') }] : []), ...list.map(id => ({ value: id, label: id }))]} onChange={source => set({ source })} />
        <span className='mc-sub mc-s12'>{t('condFailuresPre')}</span>
        <input className='mc-in w48 mc-tn' type='text' inputMode='numeric' value={form.count} aria-label={t('condCount')} aria-invalid={error ? true : undefined} onChange={event => set({ count: event.target.value })} />
        <span className='mc-sub mc-s12'>{t('condFailuresPost')}</span>
      </>
    )
  } else if (form.kind === 'sustained') {
    body = (
      <>
        {compare(form.cond, cond => set({ cond }))}
        <span className='mc-sub mc-s12'>{t('condSustainedPre')}</span>
        <input className='mc-in w48 mc-tn' type='text' inputMode='decimal' value={form.minutes} aria-label={t('condMinutes')} aria-invalid={error ? true : undefined} onChange={event => set({ minutes: event.target.value })} />
        <span className='mc-sub mc-s12'>{t('unitMinLong')}</span>
      </>
    )
  }
  return body
}

/**
 * 条件编辑器
 * @param {{ form: any, onChange: (form: object) => void, fields: string[], sources: string[], errors: Record<string, string>, prefix: string }} props
 */
function ConditionEditor ({ form, onChange, fields, sources, errors, prefix }) {
  const defaults = { field: fields[0] ?? '', source: sources[0] ?? '' }
  if (form.kind === 'raw') {
    // 嵌套超过一层、或写法表单不认识：只读展示，保存时原样带回
    return (
      <div className='mc-f'>
        <span>{t('ruleCondition')}</span>
        <div className='mc-row wrap'>{describeRule({ when: form.raw }).when.map((part, i) => (part.pill ? <span key={i} className='mc-pill'>{part.text}</span> : <span key={i}>{part.text}</span>))}</div>
        <p className='mc-sub mc-s12 mc-p0'>{t('ruleRawHint')}</p>
      </div>
    )
  }
  const kindOptions = kinds => kinds.map(kind => ({ value: kind, label: t(`cond_${kind}`) }))
  return (
    <div className='mc-f'>
      <span>{t('ruleCondition')}</span>
      <div className='mc-row wrap'>
        <Select label={t('condKind')} className='w120' value={form.kind} options={kindOptions(CONDITION_KINDS)} onChange={kind => onChange(switchConditionKind(form, kind, defaults))} />
        {form.kind === 'group'
          ? <Segmented label={t('condMode')} options={[{ value: 'all', label: t('condAll') }, { value: 'any', label: t('condAny') }]} value={form.mode} onChange={mode => onChange({ ...form, mode })} />
          : <ConditionLeaf form={form} onChange={onChange} sources={sources} error={errors[`${prefix}.when`]} />}
      </div>
      {form.kind === 'group' && (
        <div className='mc-conds'>
          {form.items.map((item, index) => {
            const setItem = next => onChange({ ...form, items: form.items.map((old, i) => (i === index ? next : old)) })
            const error = errors[`${prefix}.when.${index}`]
            return (
              <div key={index}>
                <div className='mc-row wrap'>
                  <Select label={t('condKind')} className='w120' value={item.kind} options={kindOptions(GROUP_ITEM_KINDS)} onChange={kind => setItem(switchConditionKind(item, kind, defaults))} />
                  <ConditionLeaf form={item} onChange={setItem} sources={sources} error={error} />
                  <span className='mc-sp' />
                  <button className='mc-ibtn sm' type='button' aria-label={t('removeCondition')} title={t('removeCondition')} disabled={form.items.length <= 1} onClick={() => onChange({ ...form, items: form.items.filter((_, i) => i !== index) })}><Icon name='x' size={14} /></button>
                </div>
                <FieldError text={error} />
              </div>
            )
          })}
          <div className='mc-row'>
            <button className='mc-btn sm' type='button' onClick={() => onChange({ ...form, items: [...form.items, emptyConditionForm('compare', defaults)] })}><Icon name='plus' size={12} />{t('addCondition')}</button>
          </div>
        </div>
      )}
      <FieldError text={errors[`${prefix}.when`]} />
    </div>
  )
}

/**
 * 告警规则编辑器（设置抽屉里的一整个分区）：规则列表（可增删改），展开其中一条编辑条件、动作与冷却时间
 * @param {{ card: any, rules: any[], baseRules: any[], onChange: (rules: any[]) => void, errors: Record<string, string>, fields: string[], sources: string[], auth: Map<string, any>, onAuth: () => void, onRevoke: (item: object) => void, onTest: (where: string) => Promise<{ ok: boolean, pending?: boolean, message: string }>, initialOpen?: number | null }} props
 * rules 是表单值，baseRules 是按已保存规格算出的表单值（用来判断哪条规则还没保存）；
 * auth 是按位置查授权状态的表；onTest 试跑一个已保存的动作；initialOpen 是一开始就展开的规则下标
 */
export function RuleEditor ({ card, rules, baseRules, onChange, errors, fields, sources, auth, onAuth, onRevoke, onTest, initialOpen = null }) {
  /** 展开编辑的那条规则在列表里的下标 */
  const [open, setOpen] = useState(initialOpen)
  /** 各个动作的试跑结果：位置 → { busy, ok, message } */
  const [tests, setTests] = useState({})
  const originals = Array.isArray(card?.rules) ? card.rules : []
  const setRule = (index, patch) => onChange(rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)))
  /** 这条规则与已保存的一致：只有这样，按位置执行的才是界面上看到的那个动作 */
  const isSaved = rule => rule.origin !== -1 && deepEqual(rule, baseRules[rule.origin])

  function add () {
    onChange([...rules, newRuleForm(rules, { field: fields[0] ?? '', title: typeof card?.title === 'string' ? card.title : '' })])
    setOpen(rules.length)
  }

  function remove (index) {
    onChange(rules.filter((_, i) => i !== index))
    setOpen(open === index ? null : (open !== null && open > index ? open - 1 : open))
  }

  async function test (where) {
    if (tests[where]?.busy) return
    setTests(prev => ({ ...prev, [where]: { busy: true } }))
    const result = await onTest(where)
    if (result.cancelled === true) {
      // 用户在「放弃未保存的改动？」里选了继续编辑：动作没有执行，不算通过也不算失败，结果那一行不显示
      setTests(prev => {
        const next = { ...prev }
        delete next[where]
        return next
      })
      return
    }
    setTests(prev => ({ ...prev, [where]: { busy: false, ok: result.ok, pending: result.pending === true, message: result.message } }))
  }

  return (
    <div className='mc-sec'>
      <h3>{t('rulesTitle')}<span className='mc-sp' /><button className='mc-btn sm' type='button' onClick={add}><Icon name='plus' size={12} />{t('addRule')}</button></h3>
      <datalist id={FIELD_LIST_ID}>{fields.map(field => <option key={field} value={field} />)}</datalist>
      {rules.length === 0 && <p className='mc-sub mc-s12 mc-p0'>{t('noRules')}</p>}
      {rules.map((rule, index) => {
        const prefix = `rules.${index}`
        const saved = isSaved(rule)
        const where = i => `rules.${rule.id}.actions.${i}`
        const failed = Object.keys(errors).some(key => key.startsWith(`${prefix}.`))
        if (open !== index) {
          const view = describeRule(formToRule(rule, originals[rule.origin]))
          return (
            <div key={`${rule.origin}:${rule.id}`} className={failed ? 'mc-rule bad' : 'mc-rule'}>
              <div className='mc-row'>
                {t('ruleWhen')}
                {view.when.map((part, i) => (part.pill ? <span key={i} className='mc-pill'>{part.text}</span> : <span key={i}>{part.text}</span>))}
                {t('ruleThen')}
              </div>
              <div className='mc-row'>
                {rule.actions.map((action, i) => [
                  <span key={`a${i}`} className='mc-pill'>{actionName(action.type)}</span>,
                  // 规格里原来就带着的页面端动作：收起时也标出来，不用展开才知道它不会执行
                  CLICK_ONLY_ACTION_TYPES.includes(action.type) ? <span key={`c${i}`} className='mc-tag err'>{t('actionClickOnlyTag')}</span> : null,
                  saved ? <AuthMark key={`m${i}`} auth={auth.get(where(i))} name={actionName(action.type)} onAuth={onAuth} onRevoke={onRevoke} /> : null
                ])}
                <span className='mc-sp' />
                <span className='mc-sub mc-s12'>{view.cooldown}</span>
              </div>
              <div className='mc-row'>
                {!saved && <span className='mc-tag'>{t('ruleUnsaved')}</span>}
                {failed && <span className='mc-tag err'>{t('ruleHasErrors')}</span>}
                <span className='mc-sp' />
                <button className='mc-btn sm' type='button' onClick={() => setOpen(index)}>{t('editRule')}</button>
                <button className='mc-btn sm' type='button' onClick={() => remove(index)}>{t('removeRule')}</button>
              </div>
            </div>
          )
        }
        return (
          <div key={`${rule.origin}:${rule.id}`} className='mc-rule edit'>
            <ConditionEditor form={rule.when} onChange={when => setRule(index, { when })} fields={fields} sources={sources} errors={errors} prefix={prefix} />
            {rule.actions.map((action, i) => {
              const result = tests[where(i)]
              const setActions = actions => setRule(index, { actions })
              return (
                <div key={i} className='mc-act'>
                  <div className='mc-row'>
                    <b className='mc-s12'>{t('actionN', { n: i + 1 })}</b>
                    {saved && <AuthMark auth={auth.get(where(i))} onAuth={onAuth} onRevoke={onRevoke} />}
                    <span className='mc-sp' />
                    <button className='mc-btn sm' type='button' disabled={!saved || result?.busy === true} title={saved ? undefined : t('testAfterSave')} onClick={() => test(where(i))}>{result?.busy ? t('testing') : t('testAction')}</button>
                    <button className='mc-ibtn sm up' type='button' aria-label={t('moveUp')} title={t('moveUp')} disabled={i === 0} onClick={() => setActions(moveItem(rule.actions, i, -1))}><Icon name='chev' size={14} /></button>
                    <button className='mc-ibtn sm' type='button' aria-label={t('moveDown')} title={t('moveDown')} disabled={i === rule.actions.length - 1} onClick={() => setActions(moveItem(rule.actions, i, 1))}><Icon name='chev' size={14} /></button>
                    <button className='mc-ibtn sm' type='button' aria-label={t('removeAction')} title={t('removeAction')} onClick={() => setActions(rule.actions.filter((_, n) => n !== i))}><Icon name='x' size={14} /></button>
                  </div>
                  {result && !result.busy && saved && <p className={result.ok ? 'mc-sub mc-s12 mc-p0' : 'mc-err mc-s12 mc-p0'} role='status'>{t(result.ok ? 'testOk' : (result.pending ? 'testPending' : 'testFailed'), { message: result.message })}</p>}
                  <ActionFields form={action} onChange={next => setActions(rule.actions.map((old, n) => (n === i ? next : old)))} errors={errors} prefix={`${prefix}.actions.${i}`} label={t('actionType')} granted={saved && auth.get(where(i))?.state === 'granted'} rule />
                </div>
              )
            })}
            <FieldError text={errors[`${prefix}.actions`]} />
            <div className='mc-row wrap'>
              <button className='mc-btn sm' type='button' onClick={() => setRule(index, { actions: [...rule.actions, emptyActionForm('notify')] })}><Icon name='plus' size={12} />{t('addAction')}</button>
              <span className='mc-sp' />
              <span className='mc-lbl'>{t('fieldCooldown')}</span>
              <input className='mc-in w72 mc-tn' type='text' inputMode='decimal' value={rule.cooldown} aria-label={t('fieldCooldown')} aria-invalid={errors[`${prefix}.cooldown`] ? true : undefined} onChange={event => setRule(index, { cooldown: event.target.value })} />
              <span className='mc-sub mc-s12'>{t('unitMinLong')}</span>
            </div>
            <FieldError text={errors[`${prefix}.cooldown`]} />
            <div className='mc-row'>
              {!saved && <span className='mc-sub mc-s12'>{t('testAfterSave')}</span>}
              <span className='mc-sp' />
              <button className='mc-btn sm' type='button' onClick={() => remove(index)}>{t('removeRule')}</button>
              <button className='mc-btn sm' type='button' onClick={() => setOpen(null)}>{t('collapseRule')}</button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
