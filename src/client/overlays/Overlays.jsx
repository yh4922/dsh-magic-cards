/*
 * @Description: 浮层的出口：按仓库里的 overlay 渲染对应的菜单 / 对话框 / 抽屉，外加底部的轻提示。全部画在看板根节点内部
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/Overlays.jsx
 */
import { CardMenu } from './CardMenu.jsx'
import { DetailDrawer } from './DetailDrawer.jsx'
import { CreateDialog, DeleteConfirm, ModifyDialog } from './Dialogs.jsx'
import { SettingsDrawer } from './SettingsDrawer.jsx'
import { Toast } from './Toast.jsx'

/**
 * 当前浮层与轻提示
 * @param {{ store: any, actions: any, overlay: { kind: string, id?: string, anchor?: object, bounds?: object, initial?: object } | null, toast: object | null, seeding: boolean }} props
 */
export function Overlays ({ store, actions, overlay, toast, seeding }) {
  let layer = null
  // key 带上卡片 id：从一张卡片的抽屉直接换到另一张时重新挂载，表单和页签不会串
  if (overlay?.kind === 'menu') layer = <CardMenu key={`menu:${overlay.id}`} store={store} actions={actions} id={overlay.id} anchor={overlay.anchor} bounds={overlay.bounds} />
  else if (overlay?.kind === 'detail') layer = <DetailDrawer key={`detail:${overlay.id}`} store={store} actions={actions} id={overlay.id} />
  else if (overlay?.kind === 'settings') layer = <SettingsDrawer key={`settings:${overlay.id}`} store={store} actions={actions} id={overlay.id} />
  else if (overlay?.kind === 'confirmDelete') layer = <DeleteConfirm key={`delete:${overlay.id}`} store={store} actions={actions} id={overlay.id} />
  else if (overlay?.kind === 'create') layer = <CreateDialog key='create' store={store} actions={actions} seeding={seeding} initial={overlay.initial} />
  else if (overlay?.kind === 'aiModify') layer = <ModifyDialog key={`modify:${overlay.id}`} store={store} actions={actions} id={overlay.id} initial={overlay.initial} />
  return (
    <>
      {layer && <div className='mc-ov'>{layer}</div>}
      <Toast store={store} toast={toast} />
    </>
  )
}
