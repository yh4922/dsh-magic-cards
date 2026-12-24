/*
 * @Description: 卡片详情抽屉：主数值与更新时间、历史趋势图与统计、运行记录 / 原始数据 / 数据源三个页签、只读的告警规则
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/DetailDrawer.jsx
 */
import { useRef, useState } from 'react'
import { titleOf } from '../board/actions.js'
import { cardLink, latestAt, renderChildren } from '../board/model.js'
import { trapTab, useCardEntry, useOverlayFocus, useOverlayKeys } from '../hooks.js'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { Ago } from '../widgets/Ago.jsx'
import { areaPath, colorVar, linePath, toText } from '../widgets/calc.js'
import { CHART_BOX, describeRule, formatNumber, historyChart, historyStats, mainMetric, pickHistory, rawJson, sourceRows } from './detailModel.js'

const TABS = ['runs', 'raw', 'sources']
const TONES = ['ok', 'warn', 'err']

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
 * 只读的告警规则列表（详情与设置两个抽屉共用）
 * @param {{ rules: unknown[] }} props
 */
export function RuleList ({ rules }) {
  return rules.map((rule, index) => {
    const view = describeRule(rule)
    return (
      <div key={view.id || index} className='mc-rule'>
        <div className='mc-row'>
          {t('ruleWhen')}
          {view.when.map((part, i) => (part.pill ? <span key={i} className='mc-pill'>{part.text}</span> : <span key={i}>{part.text}</span>))}
          {t('ruleThen')}
          {view.actions.map((name, i) => <span key={`a${i}`} className='mc-pill'>{name}</span>)}
        </div>
        <div className='mc-sub mc-tn mc-s12'>{view.cooldown}</div>
      </div>
    )
  })
}

/**
 * 卡片详情抽屉。按卡片 id 订阅，开着的时候数据照常跟着推送更新
 * @param {{ store: any, actions: any, id: string, initialTab?: 'runs' | 'raw' | 'sources' }} props
 */
export function DetailDrawer ({ store, actions, id, initialTab = 'runs' }) {
  const entry = useCardEntry(store, id)
  const ref = useRef(null)
  const [tab, setTab] = useState(initialTab)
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
              {tab === 'runs' && (
                sources.length === 0
                  ? <p className='mc-sub mc-s12'>{t('noSources')}</p>
                  : (
                    <div className='mc-list'>
                      {sources.map(row => (
                        <div key={row.id} className='mc-li'>
                          <i className={row.state === 'ok' ? 'mc-st' : `mc-st ${row.state}`} />
                          <span className='nm mc-tn'>{row.at !== null ? <Ago at={row.at} /> : t('runNever')}</span>
                          <span className={row.state === 'err' ? 'v mc-err mc-ell' : 'v mc-ell'} title={row.ran ? row.text : undefined}>{row.ran ? `${row.id} · ${row.text}` : row.id}</span>
                        </div>
                      ))}
                    </div>
                    )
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
                      <dd className={row.state === 'err' ? 'mc-err' : undefined}>{row.text}{row.at !== null && <> · <Ago at={row.at} /></>}</dd>
                    </dl>
                  ))
              )}
            </div>
          </div>
          {rules.length > 0 && (
            <div className='mc-sec'>
              <h3>{t('rulesTitle')}</h3>
              <RuleList rules={rules} />
            </div>
          )}
        </div>
        <div className='mc-wf'>
          {link && <button className='mc-btn' type='button' onClick={() => actions.openLink(link)}><Icon name='link' />{t('openLink')}</button>}
          <span className='mc-sp' />
          <button className='mc-btn' type='button' onClick={() => actions.unsupported('menuAi')}><Icon name='spark' />{t('menuAi')}</button>
          <button className='mc-btn' type='button' onClick={() => store.openOverlay({ kind: 'settings', id })}><Icon name='gear' />{t('menuSettings')}</button>
        </div>
      </aside>
    </>
  )
}
