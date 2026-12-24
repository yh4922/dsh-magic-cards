/*
 * @Description: 说明文字组件：卡片底部的一行小字，或顶部的引导语
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/widgets/Caption.jsx
 */
import { toText } from './calc.js'

const INK_TONES = ['ok', 'warn', 'err']

/**
 * 说明文字
 * @param {{ item: { text?: string, tone?: 'muted' | 'kicker' | 'ok' | 'warn' | 'err' } }} props
 * tone 缺省 muted（底部小字）；kicker 是放在大数字上方的引导语；ok / warn / err 用状态色
 */
export function Caption ({ item }) {
  const text = toText(item.text)
  if (item.tone === 'kicker') return <span className='mc-kicker'>{text}</span>
  const tone = INK_TONES.includes(item.tone) ? ` ${item.tone}` : ''
  // 文字包一层：.mc-cf 是 flex 容器，省略号只能加在它的子元素上
  return <div className={`mc-cf${tone}`}><span className='mc-ell'>{text}</span></div>
}
