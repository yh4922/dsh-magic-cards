/*
 * @Description: dsh 数据源：读取 DSH 内部的自动化任务、工作区、会话、插件列表。宿主服务的形状未实测，全部防御式读取
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/dsh.js
 */
import { isPlainObject } from '../../shared/util.js'
import { clampInt } from '../fetching.js'

export const KINDS = ['schedules', 'workspaces', 'sessions', 'plugins']
const LIMIT_DEFAULT = 20
const LIMIT_MAX = 100
// 向宿主要数据时的上限：只为统计计数，不需要更多
const FETCH_LIMIT = 500
const MISSING = '当前 DSH 未提供该数据'

/**
 * 取宿主服务。ctx.get 对没注册的服务可能返回 undefined，也可能抛错，两种都当作没有
 * @param {any} ctx
 * @param {string} name
 * @returns {any}
 */
function service (ctx, name) {
  let svc
  try {
    svc = typeof ctx?.get === 'function' ? ctx.get(name) : undefined
  } catch {
    svc = undefined
  }
  if (svc === undefined || svc === null) throw new Error(MISSING)
  return svc
}

/**
 * 调用服务方法，失败时统一成中文错误
 * @param {any} svc
 * @param {string} method
 * @param {unknown[]} args
 * @returns {Promise<unknown>}
 */
async function call (svc, method, args = []) {
  if (typeof svc?.[method] !== 'function') throw new Error(MISSING)
  try {
    return await svc[method](...args)
  } catch (err) {
    throw new Error(`读取 DSH 数据失败：${err?.message || String(err)}`)
  }
}

/**
 * 把返回值统一成数组：可能直接是数组，也可能包在 { items } 里
 * @param {unknown} value
 * @returns {any[]}
 */
function itemsOf (value) {
  if (Array.isArray(value)) return value.filter(isPlainObject)
  if (isPlainObject(value)) {
    for (const key of ['items', 'list', 'data']) {
      if (Array.isArray(value[key])) return value[key].filter(isPlainObject)
    }
  }
  return []
}

/** 时间可能是毫秒数、ISO 串或 Date，统一成 ISO 串 */
function toIso (value) {
  if (value === undefined || value === null || value === '') return null
  const time = value instanceof Date ? value.getTime() : (typeof value === 'number' ? value : Date.parse(String(value)))
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

const text = value => (typeof value === 'string' || typeof value === 'number' ? String(value) : null)
const sortTime = value => { const time = Date.parse(value ?? ''); return Number.isFinite(time) ? time : 0 }

/** 自动化任务 */
async function schedules (ctx, limit) {
  const svc = service(ctx, 'schedule')
  const raw = typeof svc.list === 'function'
    ? await call(svc, 'list', [{ limit: FETCH_LIMIT, offset: 0 }])
    : await call(svc, 'catalog')
  const all = itemsOf(raw).map(task => ({
    id: text(task.id),
    title: text(task.title) ?? '',
    kind: text(task.kind),
    status: text(task.status),
    scheduledAt: toIso(task.scheduledAt),
    lastDeliveredAt: toIso(task.lastDelivery?.deliveredAt),
    running: task.executionActive === true
  }))
  const count = status => all.filter(item => item.status === status).length
  // 快要执行的排前面；没有下次执行时间的（已暂停、已结束）排最后
  const items = [...all].sort((a, b) => (sortTime(a.scheduledAt) || Infinity) - (sortTime(b.scheduledAt) || Infinity)).slice(0, limit)
  const total = isPlainObject(raw) && Number.isFinite(raw.total) ? raw.total : all.length
  return { items, total, active: count('active'), paused: count('paused'), ended: count('ended'), running: all.filter(item => item.running).length }
}

/** 工作区 */
async function workspaces (ctx, limit) {
  const all = itemsOf(await call(service(ctx, 'workspaceRegistry'), 'list')).map(item => ({
    id: text(item.id),
    title: text(item.title) ?? '',
    path: text(item.path),
    createdAt: toIso(item.createdAt),
    updatedAt: toIso(item.updatedAt),
    sessions: Array.isArray(item.sessionIds) ? item.sessionIds.length : 0
  }))
  const items = [...all].sort((a, b) => sortTime(b.updatedAt) - sortTime(a.updatedAt)).slice(0, limit)
  return { items, total: all.length }
}

/** origin 可能是字符串，也可能是带 kind / type 的对象 */
const originOf = origin => (isPlainObject(origin) ? (text(origin.kind) ?? text(origin.type)) : text(origin))

/** 会话（不含子代理的会话） */
async function sessions (ctx, limit, signal) {
  const all = itemsOf(await call(service(ctx, 'sessionController'), 'list', [{}, signal]))
    .map(item => ({
      id: text(item.sessionId) ?? text(item.id),
      title: text(item.title) ?? '',
      cwd: text(item.cwd),
      updatedAt: toIso(item.updatedAt),
      running: item.running === true,
      blank: item.blank === true,
      origin: originOf(item.origin)
    }))
    .filter(item => item.origin !== 'subagent')
  const items = [...all].sort((a, b) => sortTime(b.updatedAt) - sortTime(a.updatedAt)).slice(0, limit)
  return { items, total: all.length, running: all.filter(item => item.running).length, blank: all.filter(item => item.blank).length }
}

/** 插件与插件包 */
async function plugins (ctx, limit) {
  const svc = service(ctx, 'pluginManager')
  // 真实宿主里插件条目用 entryId / moduleName，插件包才用 name / version（实测确认）
  const slim = item => ({
    id: text(item.entryId) ?? text(item.id) ?? text(item.name),
    name: text(item.moduleName) ?? text(item.name) ?? text(item.title) ?? text(item.entryId) ?? text(item.id) ?? '',
    version: text(item.version),
    enabled: typeof item.enabled === 'boolean' ? item.enabled : (typeof item.active === 'boolean' ? item.active : null)
  })
  const pluginList = itemsOf(await call(svc, 'listPlugins')).map(slim)
  // 插件包列表拿不到不影响插件列表
  let bundleList = []
  try { bundleList = itemsOf(await call(svc, 'listBundles')).map(slim) } catch {}
  return {
    plugins: pluginList.slice(0, limit),
    bundles: bundleList.slice(0, limit),
    pluginCount: pluginList.length,
    bundleCount: bundleList.length,
    enabled: pluginList.filter(item => item.enabled === true).length
  }
}

export default {
  type: 'dsh',
  describe: {
    summary: '读取 DSH 内部数据：自动化任务、工作区、会话、插件。当前 DSH 版本不提供某类数据时会报错',
    config: [
      { key: 'kind', type: "'schedules' | 'workspaces' | 'sessions' | 'plugins'", required: true, description: '要读取的数据种类' },
      { key: 'limit', type: 'number', required: false, description: '列表最多返回几项，缺省 20，上限 100；计数字段不受影响' }
    ],
    output: 'schedules：{ items: [{ id, title, kind, status, scheduledAt, lastDeliveredAt, running }], total, active, paused, ended, running }；workspaces：{ items: [{ id, title, path, createdAt, updatedAt, sessions }], total }；sessions：{ items: [{ id, title, cwd, updatedAt, running, blank, origin }], total, running, blank }；plugins：{ plugins: [{ id, name, version, enabled }], bundles: [...], pluginCount, bundleCount, enabled }。时间均为 ISO 串'
  },
  /**
   * @param {any} config
   * @param {{ ctx?: any, signal?: AbortSignal }} env
   * @returns {Promise<Record<string, unknown>>}
   */
  async run (config, { ctx, signal } = {}) {
    const kind = isPlainObject(config) ? config.kind : undefined
    if (!KINDS.includes(kind)) throw new Error(`kind 必须是 ${KINDS.join('、')} 之一`)
    const limit = clampInt(config.limit, { min: 1, max: LIMIT_MAX, fallback: LIMIT_DEFAULT })
    if (kind === 'schedules') return schedules(ctx, limit)
    if (kind === 'workspaces') return workspaces(ctx, limit)
    if (kind === 'sessions') return sessions(ctx, limit, signal)
    return plugins(ctx, limit)
  }
}
