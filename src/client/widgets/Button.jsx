/*
 * @Description: 操作按钮组件：点击后由网格统一处理（事件委托），按按钮在规格里的位置请宿主执行它的动作
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/widgets/Button.jsx
 */
import { toText } from './calc.js'

/**
 * 操作按钮：按钮靠右，左侧可放一句说明。规格：{ label, aside?, action?: 动作对象 }。
 * 按钮自己不带回调，只标出它是 view.children 里的第几个：动作由宿主按位置找到并执行，页面不执行规格里写的任何内容
 * @param {{ item: { label?: string, aside?: string }, index?: number }} props
 */
export function Button ({ item, index }) {
  const aside = toText(item.aside)
  return (
    <div className='mc-row'>
      {aside && <span className='mc-sub mc-tn mc-s12 mc-ell'>{aside}</span>}
      <span className='mc-sp' />
      <button className='mc-btn sm' type='button' data-act='widget' data-index={index}>{toText(item.label)}</button>
    </div>
  )
}
