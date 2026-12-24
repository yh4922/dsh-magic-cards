/*
 * @Description: 浮层的出口：按仓库里的 overlay 渲染对应的菜单 / 对话框 / 抽屉 / 通知弹层，外加底部的轻提示。全部画在看板根节点内部
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/Overlays.jsx
 */
import { notifyStore } from '../notify.js'
import { AuthDialog } from './AuthDialog.jsx'
import { CardMenu, ProjectMenu } from './CardMenu.jsx'
import { DetailDrawer } from './DetailDrawer.jsx'
import { CreateDialog, DeleteConfirm, ModifyDialog, RefreshConfirm } from './Dialogs.jsx'
import { NotifyPopover } from './NotifyPopover.jsx'
import { SettingsDrawer } from './SettingsDrawer.jsx'
import { Toast } from './Toast.jsx'

/**
 * 当前浮层与轻提示
 * @param {{ store: any, actions: any, notify?: any, overlay: { kind: string, id?: string, anchor?: object, bounds?: object, initial?: object } | null, toast: object | null, seeding: boolean }} props
 * notify 是通知仓库，缺省用页面的单例
 */
export function Overlays ({ store, actions, notify = notifyStore, overlay, toast, seeding }) {
  let layer = null
  // key 带上卡片 id：从一张卡片的抽屉直接换到另一张时重新挂载，表单和页签不会串
  if (overlay?.kind === 'menu') layer = <CardMenu key={`menu:${overlay.id}`} store={store} actions={actions} id={overlay.id} anchor={overlay.anchor} bounds={overlay.bounds} initialSub={overlay.initial?.sub === true} />
  else if (overlay?.kind === 'projects') layer = <ProjectMenu key='projects' store={store} anchor={overlay.anchor} bounds={overlay.bounds} />
  else if (overlay?.kind === 'confirmRefresh') layer = <RefreshConfirm key={`refresh:${overlay.id}`} store={store} actions={actions} id={overlay.id} />
  else if (overlay?.kind === 'detail') layer = <DetailDrawer key={`detail:${overlay.id}`} store={store} actions={actions} id={overlay.id} initialRuns={overlay.initial?.runs} />
  else if (overlay?.kind === 'settings') layer = <SettingsDrawer key={`settings:${overlay.id}`} store={store} actions={actions} id={overlay.id} initial={overlay.initial} />
  else if (overlay?.kind === 'confirmDelete') layer = <DeleteConfirm key={`delete:${overlay.id}`} store={store} actions={actions} id={overlay.id} />
  else if (overlay?.kind === 'create') layer = <CreateDialog key='create' store={store} actions={actions} seeding={seeding} initial={overlay.initial} />
  else if (overlay?.kind === 'aiModify') layer = <ModifyDialog key={`modify:${overlay.id}`} store={store} actions={actions} id={overlay.id} initial={overlay.initial} />
  else if (overlay?.kind === 'auth') layer = <AuthDialog key={`auth:${overlay.id}`} store={store} actions={actions} id={overlay.id} initial={overlay.initial} />
  else if (overlay?.kind === 'notify') layer = <NotifyPopover key='notify' store={store} actions={actions} notify={notify} />
  return (
    <>
      {layer && <div className='mc-ov'>{layer}</div>}
      <Toast store={store} toast={toast} />
    </>
  )
}
