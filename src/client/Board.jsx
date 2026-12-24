/*
 * @Description: 魔法卡片主区占位页：展示标题与宿主健康检查结果（加载中 / 失败 / 成功）
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/Board.jsx
 */
import { useEffect, useState } from 'react'
import { request } from './api.js'
import { t, useLocaleTick } from './i18n.js'
import { reportBoardMounted } from './probe.js'

/**
 * 一行「名称 - 值」
 * @param {{ label: string, children: any }} props
 */
function Fact ({ label, children }) {
  return (
    <div className='mcx-fact'>
      <dt className='mcx-fact-label'>{label}</dt>
      <dd className='mcx-fact-value'>{children}</dd>
    </div>
  )
}

/**
 * 健康检查结果列表
 * @param {{ health: any }} props
 */
function HealthFacts ({ health }) {
  const cheerio = health?.deps?.cheerio
  return (
    <dl className='mcx-facts'>
      <Fact label={t('version')}>{health?.version || t('unknown')}</Fact>
      <Fact label={t('dataDir')}><code className='mcx-code'>{health?.dataDir || t('unknown')}</code></Fact>
      <Fact label={t('node')}>{health?.node || t('unknown')}</Fact>
      <Fact label={t('cheerio')}>
        <span className='mcx-dep' data-ok={cheerio?.ok ? 'true' : 'false'}>
          <span className='mcx-dot' aria-hidden='true' />
          {cheerio?.ok
            ? t('depOk', { version: cheerio.version || t('unknown') })
            : t('depFail', { error: cheerio?.error || t('unknown') })}
        </span>
      </Fact>
    </dl>
  )
}

/** 主区页面：挂载后请求 /health 并渲染结果 */
export function Board () {
  useLocaleTick()
  const [state, setState] = useState({ status: 'loading', health: null, error: '' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading', health: null, error: '' })
    request('/health', { signal: controller.signal }).then(
      health => {
        if (controller.signal.aborted) return
        setState({ status: 'ready', health, error: '' })
        reportBoardMounted(health)
      },
      err => {
        if (controller.signal.aborted) return
        setState({ status: 'error', health: null, error: err?.message || String(err) })
      }
    )
    return () => controller.abort()
  }, [attempt])

  return (
    <div className='mcx'>
      <div className='mcx-inner'>
        <header className='mcx-head'>
          <h1 className='mcx-title'>{t('title')}</h1>
          <p className='mcx-intro'>{t('intro')}</p>
        </header>
        <section className='mcx-panel' aria-live='polite' aria-busy={state.status === 'loading'}>
          {state.status === 'loading' && (
            <div className='mcx-loading'>
              <div className='mcx-progress' role='progressbar' aria-label={t('loading')} />
              <p className='mcx-hint'>{t('loading')}</p>
            </div>
          )}
          {state.status === 'error' && (
            <div className='mcx-error' role='alert'>
              <p className='mcx-error-text'>{t('loadFailed', { error: state.error })}</p>
              <button type='button' className='mcx-btn' onClick={() => setAttempt(n => n + 1)}>{t('retry')}</button>
            </div>
          )}
          {state.status === 'ready' && <HealthFacts health={state.health} />}
        </section>
      </div>
    </div>
  )
}
