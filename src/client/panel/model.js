/*
 * @Description: 右侧栏面板的数据模型（纯函数与无界面的小部件）：筛出当前项目的卡片并按窄栏排布、面板该显示哪种状态、会话 → 项目的解析（只采用最后一次请求的结果）、面板里的卡片菜单
 * @Author: Yohann
 * @Date: 2026-12-24 21:10:00
 * @FilePath: /src/client/panel/model.js
 */
import { flowLayout } from '../../shared/layout.js'
import { PANEL_COLS } from '../../shared/limits.js'
import { GRID_GAP, GRID_ROW_HEIGHT } from '../board/geometry.js'
import { refreshItem } from '../overlays/menuModel.js'
import { toErrorState } from '../store.js'

/** 面板网格节点的内联样式：6 列，行高与间距同看板 */
export const PANEL_GRID_STYLE = Object.freeze({
  '--mc-cols': PANEL_COLS,
  '--mc-row': `${GRID_ROW_HEIGHT}px`,
  '--mc-gap': `${GRID_GAP}px`
})

const text = value => (typeof value === 'string' ? value : '')

/**
 * 面板里要显示的卡片及其位置：只要关联到这个项目、且没隐藏的；位置按窄栏规则现排，不读也不写卡片保存的位置
 * @param {Array<{ card: any, runtime: any }>} list 看板仓库里的全部卡片
 * @param {string | null} projectId
 * @returns {Array<{ card: any, runtime: any, layout: { x: number, y: number, w: number, h: number } }>} 顺序与 list 一致
 */
export function panelEntries (list, projectId) {
  if (typeof projectId !== 'string' || projectId === '') return []
  const picked = (Array.isArray(list) ? list : []).filter(({ card }) => card?.projectId === projectId && card.hidden !== true)
  const arranged = flowLayout(picked.map(({ card }) => ({ ...card.layout, id: card.id, pinned: card.pinned === true })), PANEL_COLS)
  return picked.map((entry, index) => {
    const { x, y, w, h } = arranged[index]
    return { ...entry, layout: { x, y, w, h } }
  })
}

/**
 * 项目的显示名
 * @param {string | null} projectId
 * @param {{ list: Array<{ id: string, title: string }> } | undefined} projects 看板仓库里的项目列表
 * @returns {string | null} 项目列表里没有它（列表还没读到、读失败）时为 null，界面改用一个代称
 */
export function projectName (projectId, projects) {
  if (typeof projectId !== 'string' || projectId === '') return null
  const found = (Array.isArray(projects?.list) ? projects.list : []).find(item => item.id === projectId)
  return found ? found.title : null
}

/**
 * 面板该显示哪种状态（纯函数）。判断顺序：先要知道当前会话属于哪个项目，再看卡片读到了没有
 * @param {{ status: 'idle' | 'loading' | 'ready' | 'error', projectId: string | null, error?: any }} resolve 会话 → 项目的解析结果
 * @param {{ status: string, error?: any, list: any[] }} board 看板仓库的状态
 * @param {number} count 这个项目下要显示的卡片数
 * @returns {{ kind: 'loading' } | { kind: 'error', from: 'resolve' | 'cards', error: any } | { kind: 'noProject' } | { kind: 'empty' } | { kind: 'cards' }}
 */
export function panelScene (resolve, board, count) {
  if (resolve.status === 'error') return { kind: 'error', from: 'resolve', error: resolve.error }
  if (resolve.status !== 'ready') return { kind: 'loading' }
  // 不属于任何项目时不必等卡片：反正一张都不会显示
  if (resolve.projectId === null) return { kind: 'noProject' }
  if (board.status === 'error') return { kind: 'error', from: 'cards', error: board.error }
  if (board.status !== 'ready') return { kind: 'loading' }
  return count > 0 ? { kind: 'cards' } : { kind: 'empty' }
}

/**
 * 创建「会话属于哪个项目」的解析器。会话切得快时请求会叠在一起：每次发起都作废上一次（取消请求，晚到的结果也不采用），
 * 界面上只会出现最后一次的结论
 * @param {{ api: { resolveProject: (sessionId: string, options: { signal?: AbortSignal }) => Promise<{ projectId: string | null }> }, onChange: (state: { status: 'loading' | 'ready' | 'error', sessionId: string | null, projectId: string | null, error: any }) => void }} options
 */
export function createProjectResolver ({ api, onChange }) {
  let seq = 0
  let controller = null

  /** 作废进行中的请求 */
  function cancel () {
    seq++
    try { controller?.abort() } catch {}
    controller = null
  }

  /**
   * 解析一个会话
   * @param {unknown} sessionId
   * @returns {Promise<boolean>} 这一次的结果是否被采用
   */
  async function run (sessionId) {
    cancel()
    const mine = seq
    const id = text(sessionId) || null
    // 没有会话（宿主没给会话 id）：不问宿主，直接按不属于任何项目处理
    if (id === null) {
      onChange({ status: 'ready', sessionId: null, projectId: null, error: null })
      return true
    }
    onChange({ status: 'loading', sessionId: id, projectId: null, error: null })
    try { controller = typeof AbortController === 'function' ? new AbortController() : null } catch { controller = null }
    try {
      const data = await api.resolveProject(id, { signal: controller?.signal })
      if (mine !== seq) return false
      onChange({ status: 'ready', sessionId: id, projectId: text(data?.projectId) || null, error: null })
      return true
    } catch (err) {
      if (mine !== seq) return false
      onChange({ status: 'error', sessionId: id, projectId: null, error: toErrorState(err) })
      return false
    }
  }

  return { run, cancel }
}

/**
 * 面板里一张卡片的菜单项。比看板的少：面板不保存位置，也就没有置顶；复制、导出、换一个项目关联都去完整看板做
 * @param {any} card
 * @param {any} [runtime]
 * @param {{ refreshing?: boolean }} [state] refreshing 为真表示这张卡片的「立即刷新」还没结束
 * @returns {Array<{ key: string, icon?: string, label?: string, params?: object, danger?: boolean, disabled?: boolean, separator?: boolean }>} label 是文案键
 */
export function panelMenuItems (card, runtime, { refreshing = false } = {}) {
  const pending = Array.isArray(runtime?.pendingAuth) ? runtime.pendingAuth.length : 0
  return [
    ...(pending > 0 ? [{ key: 'auth', icon: 'lock', label: 'menuAuth', params: { n: pending } }, { key: 'sep0', separator: true }] : []),
    refreshItem(refreshing),
    { key: 'ai', icon: 'spark', label: 'menuAi' },
    { key: 'settings', icon: 'gear', label: 'menuSettings' },
    { key: 'sep1', separator: true },
    { key: 'unlink', icon: 'folder', label: 'menuUnlink' },
    { key: 'hide', icon: 'eyeoff', label: 'menuHide' },
    { key: 'sep2', separator: true },
    { key: 'delete', icon: 'trash', label: 'menuDelete', danger: true }
  ]
}
