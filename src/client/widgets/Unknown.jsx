/*
 * @Description: 兜底组件：规格里出现不认识的组件类型时显示一行提示，不抛错
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/widgets/Unknown.jsx
 */
import { t } from '../i18n.js'
import { toText } from './calc.js'

/**
 * 不支持的组件。新版本宿主保存的卡片可能带着旧页面不认识的组件，这时其余内容要照常显示
 * @param {{ item: { type?: unknown } }} props
 */
export function Unknown ({ item }) {
  return <div className='mc-cf'><span className='mc-ell'>{t('unsupportedWidget', { type: toText(item?.type) || '?' })}</span></div>
}
