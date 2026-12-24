/*
 * @Description: 菜单的数据与位置计算（纯函数）：卡片菜单项、「关联项目」子菜单与项目筛选下拉的选项、贴近指针或按钮摆放、超出看板边界时翻转、方向键移动
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/menuModel.js
 */

/** 菜单宽度、每项高度、分隔线占高、上下内边距与边框，与样式表里 .mc-menu 的数字一致，用来在挂载前估算菜单大小 */
export const MENU_WIDTH = 188
const ITEM_HEIGHT = 30
const SEPARATOR_HEIGHT = 11
const MENU_CHROME = 12

/**
 * 菜单里的「立即刷新」。这张卡片正在刷新时改成不可选的「正在刷新…」：再点一次不会更快，只会让人以为上一次没点上
 * @param {boolean} refreshing
 * @returns {{ key: 'refresh', icon: string, label: string, disabled?: boolean }}
 */
export function refreshItem (refreshing) {
  return refreshing === true
    ? { key: 'refresh', icon: 'refresh', label: 'menuRefreshing', disabled: true }
    : { key: 'refresh', icon: 'refresh', label: 'menuRefresh' }
}

/**
 * 一张卡片的菜单项。置顶 / 隐藏两项随卡片当前状态换文案；有内容等着授权时最前面多一项「查看并授权（N）」；正在刷新时「立即刷新」不可选
 * @param {any} card
 * @param {any} [runtime]
 * @param {{ refreshing?: boolean }} [state] refreshing 为真表示这张卡片的「立即刷新」还没结束
 * @returns {Array<{ key: string, icon?: string, label?: string, params?: object, danger?: boolean, disabled?: boolean, separator?: boolean, more?: boolean }>} label 是文案键，params 是文案里的占位值；more 表示点了会进子菜单
 */
export function menuItems (card, runtime, { refreshing = false } = {}) {
  const pinned = card?.pinned === true
  const hidden = card?.hidden === true
  const pending = Array.isArray(runtime?.pendingAuth) ? runtime.pendingAuth.length : 0
  return [
    ...(pending > 0 ? [{ key: 'auth', icon: 'lock', label: 'menuAuth', params: { n: pending } }, { key: 'sep0', separator: true }] : []),
    refreshItem(refreshing),
    { key: 'ai', icon: 'spark', label: 'menuAi' },
    { key: 'settings', icon: 'gear', label: 'menuSettings' },
    { key: 'duplicate', icon: 'copy', label: 'menuDuplicate' },
    { key: 'project', icon: 'folder', label: 'menuProject', more: true },
    { key: 'sep1', separator: true },
    { key: 'pin', icon: 'pin', label: pinned ? 'menuUnpin' : 'menuPin' },
    { key: 'hide', icon: 'eyeoff', label: hidden ? 'restore' : 'menuHide' },
    { key: 'export', icon: 'export', label: 'menuExport' },
    { key: 'sep2', separator: true },
    { key: 'delete', icon: 'trash', label: 'menuDelete', danger: true }
  ]
}

/** 项目在菜单里的键：前缀避免和 all / none / back 这些固定的键撞上 */
const projectKey = id => `id:${id}`

/**
 * 「关联项目」子菜单：返回上一级、不关联、各个项目，当前关联的那一项打勾。
 * 卡片关联的项目已经不在列表里时多一项「项目已移除」（只是说明，点了没有动作）
 * @param {Array<{ id: string, title: string, path: string }>} projects
 * @param {unknown} currentId 卡片规格里的 projectId
 * @returns {Array<{ key: string, icon?: string, label?: string, text?: string, title?: string, checked?: boolean, disabled?: boolean, separator?: boolean }>}
 * text 是直接显示的文字（项目标题），title 是悬停时显示的路径
 */
export function projectLinkItems (projects, currentId) {
  const current = typeof currentId === 'string' && currentId ? currentId : null
  const known = projects.some(project => project.id === current)
  return [
    { key: 'back', icon: 'back', label: 'menuProject' },
    { key: 'sep', separator: true },
    { key: 'none', label: 'projectNone', checked: current === null },
    ...projects.map(project => ({ key: projectKey(project.id), text: project.title, title: project.path || undefined, checked: project.id === current })),
    ...(current !== null && !known ? [{ key: 'gone', label: 'projectGone', checked: true, disabled: true }] : [])
  ]
}

/**
 * 筛选栏的项目下拉：全部项目、未关联、各个项目，带各自的卡片数，当前选中的打勾
 * @param {{ all: number, none: number, items: Array<{ id: string, title: string, path: string, count: number }> }} options store.js 的 projectOptions 结果
 * @param {{ kind: string, id: string | null }} project 当前的项目筛选
 * @returns {Array<{ key: string, label?: string, text?: string, title?: string, count?: number, checked?: boolean, separator?: boolean }>}
 */
export function projectFilterItems (options, project) {
  return [
    { key: 'all', label: 'allProjects', count: options.all, checked: project.kind === 'all' },
    { key: 'none', label: 'projectUnlinked', count: options.none, checked: project.kind === 'none' },
    ...(options.items.length > 0 ? [{ key: 'sep', separator: true }] : []),
    ...options.items.map(item => ({ key: projectKey(item.id), text: item.title, title: item.path || undefined, count: item.count, checked: project.kind === 'id' && project.id === item.id }))
  ]
}

/**
 * 菜单里选中的键对应哪个项目
 * @param {string} key
 * @returns {{ kind: 'all' | 'none' | 'id', id: string | null } | null} 不是项目相关的键时返回 null
 */
export function parseProjectKey (key) {
  if (key === 'all' || key === 'none') return { kind: key, id: null }
  return typeof key === 'string' && key.startsWith('id:') && key.length > 3 ? { kind: 'id', id: key.slice(3) } : null
}

/**
 * 估算菜单的像素大小
 * @param {ReturnType<typeof menuItems>} items
 * @returns {{ w: number, h: number }}
 */
export function menuSize (items) {
  const body = items.reduce((sum, item) => sum + (item.separator ? SEPARATOR_HEIGHT : ITEM_HEIGHT), 0)
  return { w: MENU_WIDTH, h: body + MENU_CHROME }
}

/**
 * 菜单摆在哪。默认在锚点的右下方（右键时锚点是指针位置，点「更多」按钮时锚点是按钮的矩形，菜单贴着按钮下沿）；
 * 右边放不下就翻到左边，下边放不下就翻到上边；翻过去仍放不下（看板比菜单还小）就贴边
 * @param {{ anchor: { x: number, y: number, w?: number, h?: number }, size: { w: number, h: number }, bounds: { w: number, h: number }, margin?: number }} input
 * 坐标都相对看板根节点；margin 是菜单与看板边缘至少留出的距离
 * @returns {{ left: number, top: number, flipX: boolean, flipY: boolean }}
 */
export function menuPosition ({ anchor, size, bounds, margin = 8 }) {
  const aw = anchor.w ?? 0
  const ah = anchor.h ?? 0
  let left = anchor.x
  let top = anchor.y + ah
  const flipX = left + size.w > bounds.w - margin
  const flipY = top + size.h > bounds.h - margin
  // 翻到左边时菜单的右沿对齐锚点的右沿（指针没有宽度，即菜单在指针左侧）
  if (flipX) left = anchor.x + aw - size.w
  if (flipY) top = anchor.y - size.h
  const maxLeft = Math.max(margin, bounds.w - size.w - margin)
  const maxTop = Math.max(margin, bounds.h - size.h - margin)
  return {
    left: Math.round(Math.min(maxLeft, Math.max(margin, left))),
    top: Math.round(Math.min(maxTop, Math.max(margin, top))),
    flipX,
    flipY
  }
}

/**
 * 方向键移动后高亮哪一项（跳过分隔线和不可选的项，到头后回绕）
 * @param {ReturnType<typeof menuItems>} items
 * @param {number} current 当前高亮项的下标，-1 表示还没有
 * @param {'ArrowDown' | 'ArrowUp' | 'Home' | 'End'} key
 * @returns {number} 没有可选项时返回 -1
 */
export function nextMenuIndex (items, current, key) {
  const selectable = items.map((item, index) => (item.separator || item.disabled ? -1 : index)).filter(index => index !== -1)
  if (selectable.length === 0) return -1
  if (key === 'Home') return selectable[0]
  if (key === 'End') return selectable[selectable.length - 1]
  const at = selectable.indexOf(current)
  if (key === 'ArrowDown') return selectable[at === -1 ? 0 : (at + 1) % selectable.length]
  if (key === 'ArrowUp') return selectable[at === -1 ? selectable.length - 1 : (at - 1 + selectable.length) % selectable.length]
  return current
}
