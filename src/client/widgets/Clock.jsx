/*
 * @Description: 时钟 / 倒计时组件：每秒更新，页面不可见时由全局秒表停表
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/widgets/Clock.jsx
 */
import { Fragment } from 'react'
import { t } from '../i18n.js'
import { useNow } from '../time.js'
import { clockParts, countdownParts, toText } from './calc.js'

const UNIT_KEYS = { d: 'unitDay', h: 'unitHour', m: 'unitMin', s: 'unitSec' }

/**
 * 时钟 / 倒计时
 * @param {{ item: { mode?: 'clock' | 'countdown', target?: string | number, caption?: string } }} props
 * 倒计时：caption 显示在数字上方作引导语；时钟：caption 替换数字下方的日期
 */
export function Clock ({ item }) {
  const now = useNow()
  const caption = toText(item.caption)
  if (item.mode === 'countdown') {
    const { valid, parts } = countdownParts(item.target, now)
    return (
      <>
        {caption && <span className='mc-kicker'>{caption}</span>}
        <div className='mc-big' role='timer'>
          {valid
            ? parts.map((part, index) => (
              <Fragment key={part.unit}>
                {/* 两段之间留一个不换行空格，与设计稿「7天 10小时」的间距一致 */}
                {index > 0 && '\u00a0'}
                {part.value}
                <small>{t(UNIT_KEYS[part.unit])}</small>
              </Fragment>
            ))
            : '--'}
        </div>
      </>
    )
  }
  const { time, month, day, weekday } = clockParts(now)
  const date = t('clockDate', { month, day, weekday: t('weekdays').split(',')[weekday] ?? '' })
  return (
    <div className='mc-clockw'>
      <div className='mc-clock' role='timer'>{time}</div>
      <div className='mc-center'>{caption || date}</div>
    </div>
  )
}
