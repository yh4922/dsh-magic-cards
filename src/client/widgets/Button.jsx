/*
 * @Description: 操作按钮组件：本里程碑只画样子，点击动作在动作系统接入后生效
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/widgets/Button.jsx
 */
import { toText } from './calc.js'

/**
 * 操作按钮：按钮靠右，左侧可放一句说明
 * @param {{ item: { label?: string, aside?: string } }} props
 */
export function Button ({ item }) {
  const aside = toText(item.aside)
  return (
    <div className='mc-row'>
      {aside && <span className='mc-sub mc-tn mc-s12 mc-ell'>{aside}</span>}
      <span className='mc-sp' />
      <button className='mc-btn sm' type='button'>{toText(item.label)}</button>
    </div>
  )
}
