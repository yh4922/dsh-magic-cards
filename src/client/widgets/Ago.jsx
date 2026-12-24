/*
 * @Description: 「多久之前」文案：随时间自动更新，卡片标题栏的更新时间与条目列表的时间共用
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/widgets/Ago.jsx
 */
import { t } from '../i18n.js'
import { useClock } from '../time.js'
import { agoParts } from './calc.js'

/**
 * 把「多久之前」的结构化结果拼成当前语言的文案
 * @param {ReturnType<typeof agoParts>} parts
 * @returns {string}
 */
export function agoText (parts) {
  if (!parts) return ''
  if (parts.kind === 'sec') return t('agoSec', { n: parts.n })
  if (parts.kind === 'min') return t('agoMin', { n: parts.n })
  if (parts.kind === 'today') return t('agoToday', { time: parts.time })
  return t('agoDate', { date: parts.date, time: parts.time })
}

/**
 * 相对时间。单独做成组件并且订阅的是文案本身：只有这几个字变了才重渲染，而且只重渲染这几个字
 * @param {{ at: unknown }} props
 */
export function Ago ({ at }) {
  return useClock(now => agoText(agoParts(at, now)))
}
