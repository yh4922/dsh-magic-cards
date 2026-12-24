/*
 * @Description: 会话顶栏的「魔法卡片」按钮（注册到宿主 conversation.session.header.utilities 槽位）：点击打开 / 聚焦右侧栏的魔法卡片页签
 * @Author: Yohann
 * @Date: 2026-12-24 21:10:00
 * @FilePath: /src/client/panel/HeaderButton.jsx
 */
import { hostBridge } from '../host.js'
import { t, useLocaleTick } from '../i18n.js'
import { WandIcon } from '../icons.jsx'
import { Quiet } from '../NavBadge.jsx'

/**
 * 点击按钮时做什么：打开右侧栏的页签；打不开（宿主没有右侧栏服务、页签类型没注册上）就退到主区的完整看板，
 * 按钮不至于点了没反应
 * @param {{ openPanelTab: () => boolean, showBoard: () => boolean }} [host]
 * @returns {'tab' | 'board' | 'none'} 实际走了哪条路
 */
export function openFromHeader (host = hostBridge) {
  try { if (host.openPanelTab() === true) return 'tab' } catch {}
  try { if (host.showBoard() === true) return 'board' } catch {}
  return 'none'
}

/** 订阅语言切换的按钮本体 */
function WandButton () {
  useLocaleTick()
  // 按钮画在宿主的会话顶栏里，不在看板根节点（.mcx）内：样式类 mcx-hbtn 是单独写的，尺寸与配色照宿主顶栏上的图标按钮
  return (
    <button className='mcx-hbtn' type='button' title={t('nav')} aria-label={t('panelOpen')} onClick={() => openFromHeader()}>
      <WandIcon size={16} />
    </button>
  )
}

/**
 * 会话顶栏的按钮。外面包着自己的错误边界：它跑在宿主的顶栏里，出了错就不显示，不能连累顶栏
 */
export function HeaderButton () {
  return <Quiet><WandButton /></Quiet>
}
