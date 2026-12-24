/*
 * @Description: 侧栏入口上的未读角标（注册到宿主 sidebar.panellist.trailing 槽位）：展开时显示数字，收起的窄栏只显示一个小圆点
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/client/NavBadge.jsx
 */
import { Component, useSyncExternalStore } from 'react'
import { t, useLocaleTick } from './i18n.js'
import { badgeText, notifyStore } from './notify.js'

/** 角标画在宿主的侧栏里，不在看板根节点（.mcx）内，样式只能内联；颜色取宿主的主题变量并带回退值 */
const BASE_STYLE = {
  display: 'inline-block',
  flex: 'none',
  boxSizing: 'border-box',
  background: 'var(--dsw-alias-state-error-primary, #e5484d)',
  color: '#fff',
  fontVariantNumeric: 'tabular-nums',
  textAlign: 'center',
  pointerEvents: 'none'
}
const WIDE_STYLE = { ...BASE_STYLE, minWidth: 16, height: 16, padding: '0 4px', borderRadius: 8, fontSize: 11, fontWeight: 600, lineHeight: '16px' }
const DOT_STYLE = { ...BASE_STYLE, width: 6, height: 6, borderRadius: 3 }
/** 只给读屏听的文字：角标所在的那一行本身是个按钮，这段文字会并进按钮的名称里 */
const SR_ONLY_STYLE = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 }

/**
 * 角标的样子（不含仓库订阅）
 * @param {{ unread: number, wide?: boolean }} props wide 为假表示侧栏收成了窄栏，只留得下几个像素
 */
export function BadgeMark ({ unread, wide = true }) {
  const text = badgeText(unread)
  // 没有未读时什么都不渲染：这一行的标题要保住完整的宽度
  if (text === '') return null
  return (
    <span data-mcx-badge=''>
      <span aria-hidden='true' style={wide ? WIDE_STYLE : DOT_STYLE}>{wide ? text : null}</span>
      <span style={SR_ONLY_STYLE}>{t('navUnread', { n: text })}</span>
    </span>
  )
}

/** 订阅通知仓库的角标。未读数不变就不重渲染 */
function LiveBadge ({ wide }) {
  useLocaleTick()
  const unread = useSyncExternalStore(notifyStore.subscribe, notifyStore.getUnread, notifyStore.getUnread)
  return <BadgeMark unread={unread} wide={wide} />
}

/** 小部件自己的错误边界：角标、顶栏按钮都跑在宿主的界面里，出了错就不显示，不能连累宿主 */
export class Quiet extends Component {
  constructor (props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError () {
    return { failed: true }
  }

  render () {
    return this.state.failed ? null : this.props.children
  }
}

/**
 * 侧栏「魔法卡片」入口上的未读角标（宿主传入这一行的状态）
 * @param {{ wide?: boolean, active?: boolean }} props
 */
export function NavBadge ({ wide }) {
  return <Quiet><LiveBadge wide={wide !== false} /></Quiet>
}
