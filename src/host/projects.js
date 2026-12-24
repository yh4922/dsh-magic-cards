/*
 * @Description: 项目（DSH 工作区）：列出可关联的工作区、查某个会话属于哪个工作区。本插件自己的「魔法卡片」工作区不算项目
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /src/host/projects.js
 */
import { isInsideDir } from './tools.js'

/**
 * 创建项目查询
 * @param {{ ctx?: any, workspaceDir?: string, devlog?: { write: Function } }} [options]
 *   ctx 用来按需取宿主的可选服务；workspaceDir 是建卡会话的专用目录，登记在它上面的工作区要排除
 */
export function createProjects ({ ctx, workspaceDir, devlog } = {}) {
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  const service = name => { try { return ctx?.get?.(name) ?? undefined } catch { return undefined } }

  /** 是不是本插件自己的工作区：路径与专用目录是同一个 */
  const isOwn = dir => Boolean(workspaceDir) && isInsideDir(dir, workspaceDir) && isInsideDir(workspaceDir, dir)

  /** 工作区注册表里的全部工作区；服务缺失或出错时为空 */
  function workspaces () {
    try {
      const all = service('workspaceRegistry')?.list?.()
      return Array.isArray(all) ? all.filter(item => item && typeof item.id === 'string' && item.id !== '' && typeof item.path === 'string') : []
    } catch (err) {
      log('projects.list.failed', { message: String(err?.message ?? err).slice(0, 300) })
      return []
    }
  }

  /**
   * 可关联的项目
   * @returns {Array<{ id: string, title: string, path: string }>} 顺序与宿主的工作区列表一致
   */
  function list () {
    return workspaces()
      .filter(item => !isOwn(item.path))
      .map(item => ({ id: item.id, title: typeof item.title === 'string' && item.title ? item.title : item.path, path: item.path }))
  }

  /** 会话的工作目录：优先问宿主的工作目录服务，退回会话头里记的初始目录。会话不在运行时取不到 */
  function cwdOf (sessionId) {
    try {
      const agent = service('agents')?.get?.(sessionId)
      if (!agent) return null
      const dir = service('workingDirectory')?.get?.(agent.session)
      if (typeof dir === 'string' && dir) return dir
      const initial = agent.session?.header?.cwd
      return typeof initial === 'string' && initial ? initial : null
    } catch {
      return null
    }
  }

  /**
   * 某个会话属于哪个项目。先看各工作区名下登记的会话；没登记的再按会话的工作目录落在哪个工作区里判断，取路径最长的那个。
   * 属于本插件自己的工作区、或哪个都不属于时为 null
   * @param {unknown} sessionId
   * @returns {string | null}
   */
  function resolve (sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return null
    const all = workspaces()
    let hit = null
    for (const item of all) {
      let ids = []
      try { ids = Array.isArray(item.sessionIds) ? item.sessionIds : [] } catch {}
      if (ids.includes(sessionId)) { hit = item; break }
    }
    if (!hit) {
      const cwd = cwdOf(sessionId)
      if (cwd) {
        for (const item of all) {
          if (isInsideDir(cwd, item.path) && (!hit || item.path.length > hit.path.length)) hit = item
        }
      }
    }
    return hit && !isOwn(hit.path) ? hit.id : null
  }

  return { list, resolve }
}
