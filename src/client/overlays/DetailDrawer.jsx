/*
 * @Description: 卡片详情抽屉：主数值与更新时间、历史趋势图与统计、运行记录 / 原始数据 / 数据源三个页签、告警规则及其触发状态、授权状态
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/DetailDrawer.jsx
 */
import { useEffect, useRef, useState } from 'react'
import { titleOf } from '../board/actions.js'
import { cardLink, latestAt, renderChildren } from '../board/model.js'
import { trapTab, useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { Ago } from '../widgets/Ago.jsx'
import { areaPath, colorVar, linePath, toText } from '../widgets/calc.js'
import { AuthDialog } from './AuthDialog.jsx'
import { authByWhere, describeWhere, parseWhere } from './authModel.js'
import { CHART_BOX, describeRule, formatNumber, historyChart, historyStats, mainMetric, pickHistory, rawJson, runRows, RUNS_REFRESH_MS, sourceRows } from './detailModel.js'
import { ConfirmDialog } from './Dialogs.jsx'
import { AuthMark } from './RuleEditor.jsx'

const TABS = ['runs', 'raw', 'sources']
const TONES = ['ok', 'warn', 'err']
/** 数据源上次状态的标签颜色：成功绿、失败红、待授权与待填密钥橙（等用户处理），已跳过 / 不可用 / 尚未运行用中性色（它们不是异常） */
const KIND_TONE = { ok: ' ok', err: ' err', pending: ' warn', secret: ' warn' }

/**
 * 历史趋势图：纵轴刻度、网格线、折线与填充、最新一个点，底下是起止时间
 * @param {{ points: Array<[number, number]>, step: boolean }} props
 */
function HistoryChart ({ points, step }) {
  const chart = historyChart(points)
  if (!chart) return null
  const last = chart.line[chart.line.length - 1]
  return (
    <div className='mc-chart'>
      {chart.ticks.map((tick, index) => <span key={index} className='y' style={{ top: tick.y }}>{tick.text}</span>)}
      <svg className='mc-spark' viewBox={`0 0 ${CHART_BOX.width} ${CHART_BOX.height}`} preserveAspectRatio='none' aria-hidden='true'>
        <path className='gd' d={chart.ticks.map(tick => `M0 ${tick.y}H${CHART_BOX.width}`).join('')} />
        <path className='ar' d={areaPath(chart.line, CHART_BOX.height, step)} />
        <path className='ln' d={linePath(chart.line, step)} />
        <circle className='pt' cx={last[0]} cy={last[1]} r='3.5' />
      </svg>
      <div className='x'>{chart.labels.map((label, index) => <span key={index}>{label}</span>)}</div>
    </div>
  )
}

/**
 * 只读的告警规则列表：条件、动作、冷却时间，以及宿主给的上次触发时间与当前是否满足
 * @param {{ rules: unknown[], states?: Record<string, object>, auth?: Map<string, any>, onAuth?: () => void, onRevoke?: (item: object) => void }} props
 * states 是 runtime.rules；auth 是按位置查授权状态的表，给了就在需要授权的动作旁边标出来
 */
export function RuleList ({ rules, states, auth, onAuth, onRevoke }) {
  return rules.map((rule, index) => {
    const view = describeRule(rule, states)
    return (
      <div key={view.id || index} className='mc-rule'>
        <div className='mc-row'>
          {t('ruleWhen')}
          {view.when.map((part, i) => (part.pill ? <span key={i} className='mc-pill'>{part.text}</span> : <span key={i}>{part.text}</span>))}
          {t('ruleThen')}
          {view.actions.map((name, i) => {
            const mark = auth?.get(`rules.${view.id}.actions.${i}`)
            return [
              <span key={`a${i}`} className='mc-pill'>{name}</span>,
              mark ? <AuthMark key={`m${i}`} auth={mark} name={name} onAuth={onAuth} onRevoke={onRevoke} /> : null
            ]
          })}
          {view.matched === true && <span className='mc-tag warn'>{t('ruleMatched')}</span>}
        </div>
        <div className='mc-sub mc-tn mc-s12'>
          {view.cooldown} · {view.firedAt !== null ? <>{t('ruleLastFired')}<Ago at={view.firedAt} /></> : t('ruleNeverFired')}
          {view.matched === false && <> · {t('ruleNotMatched')}</>}
        </div>
      </div>
    )
  })
}

/**
 * 运行记录：打开时拉取，抽屉开着期间这张卡片有新数据到达时节流刷新
 * @param {any} actions
 * @param {string} id
 * @param {unknown} signal 每次有新数据到达就会变的值（运行时状态对象）
 * @param {{ status: string, list: unknown[], message: string }} [initial] 渲染测试里直接给出某个状态
 * @returns {{ status: 'loading' | 'ready' | 'error', list: unknown[], message: string, reload: () => void }}
 */
function useRuns (actions, id, signal, initial) {
  const [state, setState] = useState(() => initial ?? { status: 'loading', list: [], message: '' })
  /** 上次发起拉取的时刻、排着队的那次刷新、组件是否还在 */
  const meta = useRef({ at: 0, timer: null, alive: true, seq: 0 })

  function load () {
    const info = meta.current
    info.at = Date.now()
    const seq = ++info.seq
    Promise.resolve(actions.loadRuns(id)).then(result => {
      if (!info.alive || seq !== info.seq) return
      // 静默刷新失败时留着上一次的列表，只有一条都没拿到过才显示失败
      setState(prev => (result.ok ? { status: 'ready', list: result.list, message: '' } : (prev.status === 'ready' ? prev : { status: 'error', list: [], message: result.message })))
    }, () => {})
  }

  useEffect(() => {
    const info = meta.current
    info.alive = true
    return () => {
      info.alive = false
      if (info.timer !== null) clearTimeout(info.timer)
      info.timer = null
    }
  }, [])

  useEffect(() => {
    const info = meta.current
    if (info.timer !== null) return
    const wait = info.at === 0 ? 0 : Math.max(0, info.at + RUNS_REFRESH_MS - Date.now())
    if (wait === 0) {
      load()
      return
    }
    // 秒级刷新的卡片每秒都有新数据，运行记录没必要跟这么紧
    info.timer = setTimeout(() => {
      info.timer = null
      if (info.alive) load()
    }, wait)
  // load 只读 ref 与稳定的入参，不必列进依赖
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actions, id, signal])

  return { ...state, reload: load }
}

/**
 * 卡片详情抽屉。按卡片 id 订阅，开着的时候数据照常跟着推送更新
 * @param {{ store: any, actions: any, id: string, initialTab?: 'runs' | 'raw' | 'sources', initialRuns?: { status: string, list: unknown[], message: string } }} props
 */
export function DetailDrawer ({ store, actions, id, initialTab = 'runs', initialRuns }) {
  const entry = useCardEntry(store, id)
  const ref = useRef(null)
  const [tab, setTab] = useState(initialTab)
  /** 叠在抽屉上面的对话框：{ kind: 'auth' } 授权确认，{ kind: 'revoke', item } 撤销授权的二次确认 */
  const [asking, setAsking] = useState(null)
  const runs = useRuns(actions, id, entry?.runtime.status, initialRuns)
  useOverlayFocus(ref)
  useOverlayKeys(ref, () => store.closeOverlay())
  if (!entry) return null
  const { card, runtime } = entry
  const close = () => store.closeOverlay()
  const children = renderChildren(card, runtime)
  const metric = mainMetric(children)
  const history = pickHistory(card, runtime)
  const stats = history ? historyStats(history.points) : null
  const sources = sourceRows(card, runtime)
  const rules = Array.isArray(card.rules) ? card.rules : []
  const auth = authByWhere(runtime)
  const openAuth = () => setAsking({ kind: 'auth' })
  const askRevoke = item => setAsking({ kind: 'revoke', item })
  const records = runRows(runs.list)
  // 点击事件、组件（卡片正文与弹窗里的）上需要授权的动作，以及卡片与弹窗的自定义内容：数据源和规则各有地方标注，这几种单独列出来
  const extraAuth = [...auth.values()].filter(mark => ['click', 'button', 'view', 'popupView', 'popupWidget'].includes(parseWhere(mark.item.where).scope))
  const link = cardLink(card, runtime)
  const at = latestAt(runtime)
  const raw = rawJson(runtime.data)
  // 卡片上的折线图用了阶梯线（价格这类离散变化的数据）时，详情里的趋势图保持一致
  const step = children.some(child => child.type === 'line' && child.step === true)
  const delta = metric && metric.delta !== null && typeof metric.delta === 'object' ? metric.delta : null

  function onKeyDown (event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    trapTab(event, ref.current)
  }

  /** 页签的键盘操作：左右方向键切换并把焦点带过去 */
  function onTabKey (event) {
    const dir = event.key === 'ArrowRight' ? 1 : (event.key === 'ArrowLeft' ? -1 : 0)
    if (dir === 0) return
    event.preventDefault()
    const next = TABS[(TABS.indexOf(tab) + dir + TABS.length) % TABS.length]
    setTab(next)
    try { event.currentTarget.parentElement.querySelector(`[data-tab="${next}"]`)?.focus() } catch {}
  }

  return (
    <>
      <div className='mc-scrim light' onClick={close} />
      <aside ref={ref} className='mc-drawer' role='dialog' aria-modal='true' aria-label={t('detailTitle')} tabIndex={-1} onKeyDown={onKeyDown}>
        <div className='mc-wh'>
          <Icon name={card.icon || 'note'} />
          <h2>{titleOf(card)}</h2>
          {(Array.isArray(card.tags) ? card.tags : []).map(tag => <span key={tag} className='mc-tag'>{toText(tag)}</span>)}
          <span className='mc-sp' />
          <button className='mc-ibtn' type='button' aria-label={t('close')} title={t('close')} onClick={close}><Icon name='x' /></button>
        </div>
        <div className='mc-wb' style={{ '--k': colorVar(card.color) }}>
          {metric
            ? (
              <div className='mc-big'>
                {toText(metric.prefix) && <small>{toText(metric.prefix)}</small>}
                {toText(metric.value)}
                {toText(metric.unit) && <small>{toText(metric.unit)}</small>}
                {delta && toText(delta.text) && <span className={TONES.includes(delta.tone) ? `mc-tag ${delta.tone}` : 'mc-tag'}>{toText(delta.text)}</span>}
                {at !== null && <span className='mc-aside'>{t('updatedAgo')}<Ago at={at} /></span>}
              </div>
              )
            : <div className='mc-sub mc-s12 mc-tn'>{at !== null ? <>{t('updatedAgo')}<Ago at={at} /></> : t('neverUpdated')}</div>}
          {history && <HistoryChart points={history.points} step={step} />}
          {stats && (
            <div className='mc-stats'>
              <div><span>{t('statCurrent')}</span><b>{formatNumber(stats.current)}</b></div>
              <div><span>{t('statMax')}</span><b>{formatNumber(stats.max)}</b></div>
              <div><span>{t('statMin')}</span><b>{formatNumber(stats.min)}</b></div>
            </div>
          )}
          <div className='mc-sec'>
            <div className='mc-tabs' role='tablist' aria-label={t('detailTabs')}>
              {TABS.map(key => (
                <span
                  key={key}
                  className={tab === key ? 'on' : undefined}
                  role='tab'
                  id={`mcx-tab-${key}`}
                  data-tab={key}
                  aria-selected={tab === key}
                  aria-controls='mcx-tabpanel'
                  tabIndex={tab === key ? 0 : -1}
                  onClick={() => setTab(key)}
                  onKeyDown={onTabKey}
                >
                  {t(`tab_${key}`)}
                </span>
              ))}
            </div>
            <div id='mcx-tabpanel' role='tabpanel' aria-labelledby={`mcx-tab-${tab}`}>
              {tab === 'runs' && runs.status === 'loading' && <p className='mc-sub mc-s12' role='status'>{t('runsLoading')}</p>}
              {tab === 'runs' && runs.status === 'error' && (
                <div className='mc-row' role='alert'>
                  <span className='mc-err mc-s12'>{t('runsFailed', { error: runs.message })}</span>
                  <span className='mc-sp' />
                  <button className='mc-btn sm' type='button' onClick={runs.reload}>{t('retry')}</button>
                </div>
              )}
              {tab === 'runs' && runs.status === 'ready' && records.length === 0 && <p className='mc-sub mc-s12'>{t('runsEmpty')}</p>}
              {tab === 'runs' && runs.status === 'ready' && records.length > 0 && (
                <div className='mc-list'>
                  {records.map(row => (
                    <div key={row.key} className='mc-li'>
                      <i className={row.state === 'ok' ? 'mc-st' : `mc-st ${row.state}`} />
                      <span className='nm mc-tn'>{row.at !== null ? <Ago at={row.at} /> : '—'}</span>
                      <span className={row.state === 'err' ? 'v mc-err mc-ell' : 'v mc-ell'} title={`${row.label} · ${row.text}`}>{row.label} · {row.text}{row.count > 1 && ` ×${row.count}`}</span>
                      {row.elapsed && <span className='v'>{row.elapsed}</span>}
                    </div>
                  ))}
                </div>
              )}
              {tab === 'raw' && (
                <>
                  <pre className='mc-raw' tabIndex={0} aria-label={t('tab_raw')}>{raw.text}</pre>
                  {raw.truncated && <p className='mc-sub mc-s12'>{t('rawTruncated')}</p>}
                </>
              )}
              {tab === 'sources' && (
                sources.length === 0
                  ? <p className='mc-sub mc-s12'>{t('noSources')}</p>
                  : sources.map(row => (
                    <dl key={row.id} className='mc-kv mc-srckv'>
                      <dt>{t('srcId')}</dt><dd className='mc-mono'>{row.id}</dd>
                      <dt>{t('srcType')}</dt><dd>{row.typeText}</dd>
                      <dt>{t('srcSchedule')}</dt><dd>{row.schedule}</dd>
                      <dt>{t('srcLast')}</dt>
                      <dd className='mc-row wrap'>
                        <span className={`mc-tag${KIND_TONE[row.kind] ?? ''}`}>{row.label}</span>
                        {row.reason && <span className={row.state === 'err' ? 'mc-err' : undefined}>{row.reason}</span>}
                        {/* 缺密钥：直接带去设置里那个参数，不用自己找 */}
                        {row.secretKey !== null && <button className='mc-a mc-linkbtn' type='button' onClick={() => actions.openSecret(id, row.secretKey)}>{t('goFill')}</button>}
                        {row.at !== null && <span className='mc-sub mc-tn'><Ago at={row.at} /></span>}
                      </dd>
                      {auth.has(`sources.${row.id}`) && (
                        <>
                          <dt>{t('srcAuth')}</dt>
                          <dd className='mc-row'><AuthMark auth={auth.get(`sources.${row.id}`)} onAuth={openAuth} onRevoke={askRevoke} /></dd>
                        </>
                      )}
                    </dl>
                  ))
              )}
            </div>
          </div>
          {extraAuth.length > 0 && (
            <div className='mc-sec'>
              <h3>{t('authSection')}</h3>
              {extraAuth.map(mark => (
                <div key={mark.item.where} className='mc-row'>
                  <span className='mc-s12'>{describeWhere(mark.item.where, card)}</span>
                  <AuthMark auth={mark} onAuth={openAuth} onRevoke={askRevoke} />
                </div>
              ))}
            </div>
          )}
          {rules.length > 0 && (
            <div className='mc-sec'>
              <h3>{t('rulesTitle')}</h3>
              <RuleList rules={rules} states={runtime.rules} auth={auth} onAuth={openAuth} onRevoke={askRevoke} />
            </div>
          )}
        </div>
        <div className='mc-wf'>
          {link && <button className='mc-btn' type='button' onClick={() => actions.openLink(link)}><Icon name='link' />{t('openLink')}</button>}
          <span className='mc-sp' />
          <button className='mc-btn' type='button' onClick={() => actions.requestAiModify(id)}><Icon name='spark' />{t('menuAi')}</button>
          <button className='mc-btn' type='button' onClick={() => store.openOverlay({ kind: 'settings', id })}><Icon name='gear' />{t('menuSettings')}</button>
        </div>
      </aside>
      {asking?.kind === 'auth' && <AuthDialog store={store} actions={actions} id={id} onClose={() => setAsking(null)} />}
      {asking?.kind === 'revoke' && (
        <ConfirmDialog
          title={t('revokeTitle')}
          body={t('revokeBody')}
          confirmLabel={t('revokeAuth')}
          danger
          onConfirm={() => {
            setAsking(null)
            actions.revokeAuth(id, asking.item)
          }}
          onCancel={() => setAsking(null)}
        />
      )}
    </>
  )
}
