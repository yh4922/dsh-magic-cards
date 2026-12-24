/*
 * @Description: 看板的外部状态仓库（配合 useSyncExternalStore）：卡片列表、标签与项目筛选、项目列表、实时连接状态、拖拽预览、浮层与提示；按卡片 id 细粒度订阅
 * @Author: Yohann
 * @Date: 2026-12-24 16:10:00
 * @FilePath: /src/client/store.js
 */
import { autoArrange } from '../shared/layout.js'
import { CARD_SOFT_LIMIT } from '../shared/limits.js'
import { sampleCards } from '../shared/samples.js'
import { deepEqual } from '../shared/util.js'
import * as defaultApi from './api.js'
import { applyCardData as mergeCardData } from './live.js'

/** 筛选：全部（未隐藏的）/ 某个标签 / 已隐藏 */
export const FILTER_ALL = Object.freeze({ kind: 'all', tag: null })
export const FILTER_HIDDEN = Object.freeze({ kind: 'hidden', tag: null })

/** 「锁定布局」开关在 localStorage 里的键名 */
export const LOCK_KEY = 'mcx:layout-locked'
/** 按项目筛选的选择在 localStorage 里的键名 */
export const PROJECT_KEY = 'mcx:project-filter'

/** 项目筛选：全部项目 / 未关联 / 某个项目。与标签、已隐藏筛选叠加 */
export const PROJECT_ALL = Object.freeze({ kind: 'all', id: null })
export const PROJECT_NONE = Object.freeze({ kind: 'none', id: null })

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const cardProject = card => (typeof card?.projectId === 'string' && card.projectId ? card.projectId : null)

/** 轻提示停留多久（毫秒）：一般的 4 秒；带错误原因的要读得完，给 8 秒 */
export const TOAST_MS = 4000
export const TOAST_ERROR_MS = 8000

/**
 * 把宿主返回的运行时信息整理成固定形状
 * @param {unknown} runtime
 * @returns {{ data: object, status: object, history: object, pendingAuth: any[], authorized: any[] | null, secrets: Record<string, boolean>, rules: Record<string, { lastFiredAt?: number | null, matched?: boolean }> }}
 * secrets 记录各个密钥参数是否已经设置（只有是否，没有值）；宿主没给时是空对象，即都按未设置。
 * authorized 是宿主列出的已授权项，没给时为 null（页面改用规格里的敏感内容减去待授权的来推算）。
 * rules 是各条告警规则的状态（上次触发时间、当前是否满足）
 */
export function normalizeRuntime (runtime) {
  const source = isObject(runtime) ? runtime : {}
  return {
    data: isObject(source.data) ? source.data : {},
    status: isObject(source.status) ? source.status : {},
    history: isObject(source.history) ? source.history : {},
    pendingAuth: Array.isArray(source.pendingAuth) ? source.pendingAuth : [],
    authorized: Array.isArray(source.authorized) ? source.authorized : null,
    secrets: isObject(source.secrets) ? source.secrets : {},
    rules: isObject(source.rules) ? source.rules : {}
  }
}

/**
 * 把宿主返回的一项整理成固定形状，后面的渲染代码就不用到处判空
 * @param {unknown} entry
 * @returns {{ card: any, runtime: ReturnType<typeof normalizeRuntime> } | null} 不是合法卡片时返回 null
 */
export function normalizeEntry (entry) {
  if (!isObject(entry) || !isObject(entry.card) || typeof entry.card.id !== 'string') return null
  return { card: entry.card, runtime: normalizeRuntime(entry.runtime) }
}

/**
 * 整理 GET /cards 的结果
 * @param {unknown} data
 * @returns {{ list: Array<{ card: any, runtime: any }>, softLimit: number }}
 */
export function normalizeListData (data) {
  const source = isObject(data) ? data : {}
  const list = (Array.isArray(source.list) ? source.list : []).map(normalizeEntry).filter(Boolean)
  const softLimit = Number.isInteger(source.softLimit) && source.softLimit > 0 ? source.softLimit : CARD_SOFT_LIMIT
  return { list, softLimit }
}

/**
 * 筛选栏上的数字。标签只统计未隐藏的卡片，与「全部」的口径一致
 * @param {Array<{ card: any }>} list
 * @returns {{ visible: number, hidden: number, tags: Array<{ tag: string, count: number }> }} tags 按首次出现的顺序
 */
export function summarize (list) {
  const tags = new Map()
  let visible = 0
  let hidden = 0
  for (const { card } of list) {
    if (card.hidden === true) {
      hidden++
      continue
    }
    visible++
    for (const tag of Array.isArray(card.tags) ? card.tags : []) {
      if (typeof tag === 'string' && tag) tags.set(tag, (tags.get(tag) ?? 0) + 1)
    }
  }
  return { visible, hidden, tags: [...tags].map(([tag, count]) => ({ tag, count })) }
}

/**
 * 筛选指向的标签已经不存在时（比如刷新后那张卡片被删了）退回「全部」
 * @param {{ kind: string, tag: string | null }} filter
 * @param {Array<{ card: any }>} list
 * @returns {{ kind: 'all' | 'tag' | 'hidden', tag: string | null }}
 */
export function resolveFilter (filter, list) {
  if (filter?.kind === 'hidden') return FILTER_HIDDEN
  if (filter?.kind === 'tag' && summarize(list).tags.some(item => item.tag === filter.tag)) return { kind: 'tag', tag: filter.tag }
  return FILTER_ALL
}

/**
 * 整理 GET /projects 的结果
 * @param {unknown} data
 * @returns {Array<{ id: string, title: string, path: string }>} 没有标题的用路径的最后一段，再没有就用 id
 */
export function normalizeProjects (data) {
  const seen = new Set()
  const list = []
  for (const item of Array.isArray(data?.list) ? data.list : []) {
    if (!isObject(item) || typeof item.id !== 'string' || item.id === '' || seen.has(item.id)) continue
    seen.add(item.id)
    const path = typeof item.path === 'string' ? item.path : ''
    const title = (typeof item.title === 'string' && item.title.trim()) || path.split(/[\\/]/).filter(Boolean).pop() || item.id
    list.push({ id: item.id, title, path })
  }
  return list
}

/**
 * 整理项目筛选的取值（来自界面或 localStorage）
 * @param {unknown} project
 * @returns {{ kind: 'all' | 'none' | 'id', id: string | null }}
 */
export function normalizeProjectFilter (project) {
  if (project?.kind === 'none') return PROJECT_NONE
  if (project?.kind === 'id' && typeof project.id === 'string' && project.id) return { kind: 'id', id: project.id }
  return PROJECT_ALL
}

/**
 * 按项目筛选卡片
 * @param {Array<{ card: any }>} list
 * @param {{ kind: string, id: string | null }} project
 * @returns {Array<{ card: any }>} 「全部项目」时原样返回入参
 */
export function filterByProject (list, project) {
  if (project?.kind === 'none') return list.filter(({ card }) => cardProject(card) === null)
  if (project?.kind === 'id') return list.filter(({ card }) => cardProject(card) === project.id)
  return list
}

/**
 * 项目下拉里的数字与顺序。只统计未隐藏的卡片（与「全部」的口径一致）；有卡片关联的项目排前面，其余保持宿主给的顺序
 * @param {Array<{ card: any }>} list
 * @param {Array<{ id: string, title: string, path: string }>} projects
 * @returns {{ all: number, none: number, items: Array<{ id: string, title: string, path: string, count: number }> }}
 */
export function projectOptions (list, projects) {
  const counts = new Map()
  let all = 0
  let none = 0
  for (const { card } of list) {
    if (card.hidden === true) continue
    all++
    const id = cardProject(card)
    if (id === null) none++
    else counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  const items = projects.map(project => ({ ...project, count: counts.get(project.id) ?? 0 }))
  return { all, none, items: [...items.filter(item => item.count > 0), ...items.filter(item => item.count === 0)] }
}

/**
 * 筛选指向的项目已经不存在（项目被移除，也没有卡片还关联着它）时退回「全部项目」。
 * 项目列表或卡片列表还没读到时不下结论，保留用户上次的选择
 * @param {{ kind: string, id: string | null }} project
 * @param {Array<{ card: any }>} list
 * @param {{ status: string, list: Array<{ id: string }> }} projects
 * @param {boolean} listReady 卡片列表是否已经读到
 * @returns {{ kind: 'all' | 'none' | 'id', id: string | null }}
 */
export function resolveProject (project, list, projects, listReady) {
  const next = normalizeProjectFilter(project)
  if (next.kind !== 'id' || !listReady || projects?.status !== 'ready') return next
  if (projects.list.some(item => item.id === next.id) || list.some(({ card }) => cardProject(card) === next.id)) return next
  return PROJECT_ALL
}

/**
 * 卡片标题旁的项目标记显示什么
 * @param {unknown} projectId 卡片规格里的 projectId
 * @param {{ status: string, list: Array<{ id: string, title: string }> } | undefined} projects
 * @returns {{ name: string | null, gone: boolean }} name 是项目标题（没关联、或项目列表里找不到时为 null）；gone 表示项目列表已经读到、但里面没有这个项目
 */
export function projectMark (projectId, projects) {
  if (typeof projectId !== 'string' || projectId === '') return { name: null, gone: false }
  const found = (Array.isArray(projects?.list) ? projects.list : []).find(item => item.id === projectId)
  if (found) return { name: found.title, gone: false }
  return { name: null, gone: projects?.status === 'ready' }
}

/**
 * 当前是不是临时排出来的视图（按标签、已隐藏、按项目）。临时视图里卡片的位置不是保存的位置，不能拖动、缩放和一键排版，
 * 否则被筛掉的卡片会被看不见的改动挤乱
 * @param {{ filter: { kind: string }, project?: { kind: string } }} state
 * @returns {boolean}
 */
export function isTempView (state) {
  return state?.filter?.kind !== 'all' || (state?.project?.kind ?? 'all') !== 'all'
}

/**
 * 当前筛选下要显示的卡片及其位置。
 * 「全部」按卡片保存的位置原样摆放；按标签、按项目或「已隐藏」只是临时视图，
 * 把选中的卡片重新紧凑排一遍（不保存），否则会留下被筛掉的卡片的空洞。
 * @param {Array<{ card: any, runtime: any }>} list
 * @param {{ kind: string, tag: string | null }} filter
 * @param {{ kind: string, id: string | null }} [project] 项目筛选，缺省为全部项目
 * @returns {Array<{ card: any, runtime: any, layout: { x: number, y: number, w: number, h: number } }>}
 */
export function selectEntries (list, filter, project = PROJECT_ALL) {
  const scoped = filterByProject(list, project)
  const active = resolveFilter(filter, scoped)
  const picked = scoped.filter(({ card }) => {
    if (active.kind === 'hidden') return card.hidden === true
    if (card.hidden === true) return false
    return active.kind === 'all' || (Array.isArray(card.tags) && card.tags.includes(active.tag))
  })
  if (!isTempView({ filter: active, project })) return picked.map(entry => ({ ...entry, layout: { ...entry.card.layout } }))
  const arranged = autoArrange(picked.map(({ card }) => ({ ...card.layout, id: card.id, pinned: card.pinned === true })))
  return picked.map((entry, index) => {
    const { x, y, w, h } = arranged[index]
    return { ...entry, layout: { x, y, w, h } }
  })
}

/**
 * 占着网格的卡片布局：隐藏的卡片不占位（与宿主的口径一致）
 * @param {Array<{ card: any }>} list
 * @returns {Array<{ id: string, x: number, y: number, w: number, h: number, pinned: boolean }>}
 */
export function visibleLayouts (list) {
  return list
    .filter(({ card }) => card.hidden !== true)
    .map(({ card }) => ({ id: card.id, x: card.layout?.x, y: card.layout?.y, w: card.layout?.w, h: card.layout?.h, pinned: card.pinned === true }))
}

/**
 * 把重新拉到的列表与本地列表合并：
 * - protectedIds 里的卡片（正在拖拽、或布局已乐观应用但宿主还没确认）保留本地的位置，
 *   否则拖到一半、或刚松手时来一次列表刷新，卡片会跳回旧位置；
 * - 内容没变的卡片沿用本地对象，这样没变化的卡片不会跟着重渲染。
 * @param {Array<{ card: any, runtime: any }>} incoming 宿主返回的列表（已整理）
 * @param {Array<{ card: any, runtime: any }>} local 本地当前的列表
 * @param {Set<string>} [protectedIds]
 * @returns {Array<{ card: any, runtime: any }>} 顺序与 incoming 一致
 */
export function mergeLoaded (incoming, local, protectedIds = new Set()) {
  const mine = new Map(local.map(entry => [entry.card.id, entry]))
  return incoming.map(entry => {
    const current = mine.get(entry.card.id)
    if (!current) return entry
    const next = protectedIds.has(entry.card.id)
      ? { ...entry, card: { ...entry.card, layout: current.card.layout } }
      : entry
    return deepEqual(next.card, current.card) && deepEqual(next.runtime, current.runtime) ? current : next
  })
}

/**
 * 看板显示期间新出现的、由 AI 创建的卡片：界面把它滚动到可见并短暂高亮，用户不用自己去找「刚才让 AI 建的那张在哪」
 * @param {Array<{ card: any }>} before 这次刷新之前本地的列表
 * @param {Array<{ card: any }>} after 刷新之后的列表
 * @param {number} since 只认这个时刻（宿主时钟，毫秒）之后创建的：切走期间建好的、导入进来的旧卡片都不算
 * @returns {string | null} 卡片 id；同时冒出来好几张时取最新创建的那张
 */
export function pickSpotlight (before, after, since) {
  const known = new Set(before.map(entry => entry.card.id))
  let best = null
  let bestAt = -Infinity
  for (const { card } of after) {
    if (known.has(card.id) || card.createdBy !== 'ai' || card.hidden === true) continue
    const at = Date.parse(card.createdAt)
    if (!Number.isFinite(at) || at <= since || at <= bestAt) continue
    best = card.id
    bestAt = at
  }
  return best
}

/**
 * 把抛出的错误整理成可以放进状态里的普通对象
 * @param {unknown} err
 * @returns {{ message: string, kind: string, status: number, code: number | null }}
 */
export function toErrorState (err) {
  return {
    message: typeof err?.message === 'string' && err.message ? err.message : String(err),
    kind: typeof err?.kind === 'string' ? err.kind : 'unknown',
    status: typeof err?.status === 'number' ? err.status : 0,
    code: typeof err?.code === 'number' ? err.code : null
  }
}

/**
 * 浏览器的 localStorage；隐私模式、被禁用或不在浏览器里时返回 null。
 * 只在有 window 时才碰它：Node 里直接访问全局的 localStorage 会打印警告
 * @returns {{ getItem: Function, setItem: Function } | null}
 */
function browserStorage () {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

/** 读「锁定布局」开关，任何失败都当作未锁定 */
function readLocked (storage) {
  try {
    return storage?.getItem(LOCK_KEY) === '1'
  } catch {
    return false
  }
}

/** 写「锁定布局」开关，写不进去不影响本次会话内的开关状态 */
function writeLocked (storage, locked) {
  try {
    storage?.setItem(LOCK_KEY, locked ? '1' : '0')
  } catch {}
}

/** 读上次的项目筛选，任何失败都当作「全部项目」 */
function readProject (storage) {
  try {
    return normalizeProjectFilter(JSON.parse(storage?.getItem(PROJECT_KEY) ?? 'null'))
  } catch {
    return PROJECT_ALL
  }
}

/** 记住项目筛选，写不进去不影响本次会话 */
function writeProject (storage, project) {
  try {
    storage?.setItem(PROJECT_KEY, JSON.stringify(project))
  } catch {}
}

/**
 * 创建看板状态仓库
 * @param {{ api?: { listCards: Function, createCard: Function, listProjects?: Function }, initial?: object, samples?: () => object[], storage?: { getItem: Function, setItem: Function } | null }} [options]
 * api 与 samples 可替换，便于测试；initial 用于注入初始状态（渲染测试不走网络）；storage 缺省用浏览器的 localStorage
 */
export function createBoardStore ({ api = defaultApi, initial, samples = sampleCards, storage = browserStorage() } = {}) {
  let state = {
    /** idle 尚未加载 / loading 首次加载中 / ready 已有数据 / error 加载失败 */
    status: 'idle',
    error: null,
    list: [],
    softLimit: CARD_SOFT_LIMIT,
    filter: FILTER_ALL,
    /** 项目筛选，与 filter 叠加 */
    project: readProject(storage),
    /** DSH 的工作区列表：idle 还没读 / ready / error 读取失败（按没有项目处理，不报错） */
    projects: { status: 'idle', list: [] },
    seed: { status: 'idle', done: 0, total: 0, error: null },
    /** 实时连接：idle 未启动 / connecting 首次连接中 / connected / reconnecting 断线重连中 / offline 运行环境不支持 */
    live: { status: 'idle', clientId: null, clockOffset: 0 },
    locked: readLocked(storage),
    /** 拖拽或缩放中的让位预览：{ id, kind, items: { [卡片id]: { x, y, w, h } } }，不在拖拽时为 null */
    draft: null,
    /** 当前打开的浮层：{ kind: 'menu' | 'detail' | 'settings' | 'create' | 'aiModify' | 'confirmDelete', id?, anchor? }，同一时间只有一个 */
    overlay: null,
    /** 底部的轻提示：{ id, text, actionLabel?, onAction?, duration, error?, undo? }，同一时间只有一条 */
    toast: null,
    /** 要滚动到可见并高亮的卡片（AI 刚建好的）：{ id, seq }，高亮结束后清空 */
    spotlight: null,
    ...initial
  }
  /*
   * 订阅分三档，卡片数据每秒都在变，不能每次都让整个看板重渲染：
   * - listeners：任何变化都通知（非界面代码与测试用）
   * - boardListeners：只在看板级的东西变了才通知（列表结构、卡片规格、筛选、浮层……）；
   *   board 是上一次看板级变化时的快照，推送只改某张卡片的运行时数据时它保持不变
   * - cardListeners：某张卡片自己的条目（规格或运行时数据）变了才通知
   */
  let board = state
  const listeners = new Set()
  const boardListeners = new Set()
  /** @type {Map<string, Set<() => void>>} */
  const cardListeners = new Map()
  let index = new Map(state.list.map(entry => [entry.card.id, entry]))
  /** 已乐观应用、宿主还没确认的布局改动涉及的卡片：id → 进行中的提交次数 */
  const pendingLayout = new Map()
  /** 正在「立即刷新」的卡片。不放进状态快照：它只影响这一张卡片的忙碌标记，不该让看板重渲染 */
  const busyCards = new Set()
  // 只认最后一次发起的加载：连点「重试」时，慢的旧响应不能覆盖新的结果
  let loadSeq = 0
  let toastSeq = 0
  let spotSeq = 0
  /** 看板这一次是什么时候挂载的（本机时钟，毫秒）；没在显示时为 null */
  let viewingSince = null

  const notify = set => { for (const listener of [...set]) listener() }
  /** 标签筛选是在项目筛选的结果里做的：某个标签在当前项目下一张卡片都没有时也要退回「全部」 */
  const resolveTag = (list, project = state.project, filter = state.filter) => resolveFilter(filter, filterByProject(list, project))

  /** 列表换过之后，找出条目对象变了（或被删了）的卡片并通知它们的订阅者 */
  function syncIndex (list) {
    const next = new Map(list.map(entry => [entry.card.id, entry]))
    const changed = []
    for (const [id, entry] of next) if (index.get(id) !== entry) changed.push(id)
    for (const id of index.keys()) if (!next.has(id)) changed.push(id)
    index = next
    return changed
  }

  /** 看板级的状态变更 */
  const setState = patch => {
    const listChanged = Object.hasOwn(patch, 'list') && patch.list !== state.list
    state = { ...state, ...patch }
    const changed = listChanged ? syncIndex(state.list) : []
    board = state
    for (const id of changed) {
      const set = cardListeners.get(id)
      if (set) notify(set)
    }
    notify(boardListeners)
    notify(listeners)
  }

  /** 只换一张卡片的运行时数据：看板快照不动，只通知这张卡片的订阅者 */
  function swapRuntime (id, next) {
    const current = index.get(id)
    if (!current || next === current) return false
    state = { ...state, list: state.list.map(entry => (entry === current ? next : entry)) }
    index.set(id, next)
    const set = cardListeners.get(id)
    if (set) notify(set)
    notify(listeners)
    return true
  }

  /**
   * 拉取全部卡片。已有数据时是静默刷新：失败只记录错误，不清空看板
   * @returns {Promise<boolean>} 是否成功
   */
  async function load () {
    const seq = ++loadSeq
    const hadData = state.status === 'ready'
    if (!hadData) setState({ status: 'loading', error: null })
    try {
      const data = normalizeListData(await api.listCards())
      if (seq !== loadSeq) return false
      const protectedIds = new Set([...pendingLayout.keys(), ...Object.keys(state.draft?.items ?? {})])
      const list = mergeLoaded(data.list, state.list, protectedIds)
      const project = resolveProject(state.project, list, state.projects, true)
      const patch = { status: 'ready', error: null, list, softLimit: data.softLimit, project, filter: resolveTag(list, project) }
      // 只在看板显示着、且不是首次加载时找：首次加载时所有卡片都是「新出现」的
      if (hadData && viewingSince !== null) {
        // 卡片的创建时间是宿主的时钟，挂载时间是本机的，用握手时算出的时钟差对齐
        const id = pickSpotlight(state.list, list, viewingSince + state.live.clockOffset)
        if (id !== null) patch.spotlight = { id, seq: ++spotSeq }
      }
      setState(patch)
      return true
    } catch (err) {
      if (seq !== loadSeq || err?.kind === 'aborted') return false
      setState(hadData ? { error: toErrorState(err) } : { status: 'error', error: toErrorState(err) })
      return false
    }
  }

  /**
   * 切换筛选
   * @param {{ kind: 'all' | 'tag' | 'hidden', tag?: string | null }} filter
   */
  function setFilter (filter) {
    setState({ filter: resolveTag(state.list, state.project, filter) })
  }

  /**
   * 切换项目筛选并记住。与标签、已隐藏筛选叠加
   * @param {{ kind: 'all' | 'none' | 'id', id?: string | null }} project
   */
  function setProject (project) {
    const next = resolveProject(project, state.list, state.projects, state.status === 'ready')
    writeProject(storage, next)
    setState({ project: next, filter: resolveTag(state.list, next) })
  }

  /**
   * 拉取项目列表（DSH 的工作区）。失败按没有项目处理：相关入口只剩「不关联」，不报错
   * @returns {Promise<boolean>} 是否成功
   */
  async function loadProjects () {
    if (typeof api.listProjects !== 'function') return false
    try {
      const projects = { status: 'ready', list: normalizeProjects(await api.listProjects()) }
      const project = resolveProject(state.project, state.list, projects, state.status === 'ready')
      setState({ projects, project, filter: resolveTag(state.list, project) })
      return true
    } catch {
      // 已经读到过的列表留着：一次失败的静默刷新不该让卡片上的项目名全变成「已移除」
      if (state.projects.status !== 'ready') setState({ projects: { status: 'error', list: [] } })
      return false
    }
  }

  /**
   * 逐张写入示例卡片，完成（或中断）后刷新列表。
   * 一张一张写而不是并发：宿主为新卡片落位时依赖已有卡片，顺序写入结果才稳定；中途失败也能说清写到了第几张。
   * @returns {Promise<boolean>} 是否全部写入成功
   */
  async function seedSamples () {
    if (state.seed.status === 'running') return false
    const cards = samples()
    let done = 0
    setState({ seed: { status: 'running', done, total: cards.length, error: null } })
    let failure = null
    for (const card of cards) {
      try {
        await api.createCard(card)
        done++
        setState({ seed: { status: 'running', done, total: cards.length, error: null } })
      } catch (err) {
        failure = toErrorState(err)
        break
      }
    }
    setState({ seed: { status: failure ? 'error' : 'done', done, total: cards.length, error: failure } })
    await load()
    return failure === null
  }

  /**
   * 放入或替换一张卡片（新建、修改、复制、撤销删除之后用宿主返回的条目更新本地）
   * @param {unknown} raw 宿主返回的 { card, runtime }
   * @returns {{ card: any, runtime: any } | null} 整理后的条目；不是合法卡片时返回 null
   */
  function upsertEntry (raw) {
    const entry = normalizeEntry(raw)
    if (!entry) return null
    const exists = index.has(entry.card.id)
    const list = exists
      ? state.list.map(item => (item.card.id === entry.card.id ? entry : item))
      : [...state.list, entry]
    setState({ list, filter: resolveTag(list) })
    return entry
  }

  /**
   * 只在本地改一张卡片的规格字段（乐观更新：先让界面生效，请求失败再改回来）
   * @param {string} id
   * @param {object} patch 顶层字段
   * @returns {any | null} 修改前的卡片规格，卡片不存在时返回 null
   */
  function patchCard (id, patch) {
    const current = index.get(id)
    if (!current) return null
    const list = state.list.map(item => (item === current ? { ...current, card: { ...current.card, ...patch } } : item))
    setState({ list, filter: resolveTag(list) })
    return current.card
  }

  /**
   * 从本地移除一张卡片
   * @param {string} id
   * @returns {{ card: any, runtime: any } | null} 被移除的条目
   */
  function removeEntry (id) {
    const current = index.get(id)
    if (!current) return null
    const list = state.list.filter(item => item !== current)
    const patch = { list, filter: resolveTag(list) }
    // 这张卡片的浮层（详情、设置、菜单）跟着关掉，不留一个指向不存在的卡片的抽屉
    if (state.overlay?.id === id) patch.overlay = null
    setState(patch)
    return current
  }

  /**
   * 替换一张卡片的运行时数据（「立即刷新」的结果）。只通知这张卡片的订阅者
   * @param {string} id
   * @param {unknown} runtime
   * @returns {boolean} 卡片是否存在
   */
  function setRuntime (id, runtime) {
    const current = index.get(id)
    if (!current) return false
    const next = normalizeRuntime(runtime)
    // 刷新接口返回的运行时信息不一定带「密钥是否已设置」，没带就沿用已知的，不能因为点了一次刷新就显示成未设置
    if (!isObject(runtime?.secrets)) next.secrets = current.runtime.secrets
    if (!isObject(runtime?.rules)) next.rules = current.runtime.rules
    return swapRuntime(id, { ...current, runtime: next })
  }

  /**
   * 只改一个密钥参数「是否已设置」的标记（宿主的密钥接口没有带回运行时信息时用）。仓库里从来不放密钥的值
   * @param {string} id
   * @param {string} key 参数键
   * @param {boolean} isSet
   * @returns {boolean} 卡片是否存在
   */
  function setSecretFlag (id, key, isSet) {
    const current = index.get(id)
    if (!current || typeof key !== 'string' || key === '') return false
    return swapRuntime(id, { ...current, runtime: { ...current.runtime, secrets: { ...current.runtime.secrets, [key]: isSet === true } } })
  }

  /**
   * 标记 / 取消标记一张卡片「正在刷新」。只通知这张卡片的订阅者（卡片上的忙碌标记、菜单里的「立即刷新」）
   * @param {string} id
   * @param {boolean} busy
   */
  function setBusy (id, busy) {
    if (typeof id !== 'string' || busyCards.has(id) === (busy === true)) return
    if (busy === true) busyCards.add(id)
    else busyCards.delete(id)
    const set = cardListeners.get(id)
    if (set) notify(set)
    notify(listeners)
  }

  /**
   * 合并一条 card.data 推送。只通知对应卡片的订阅者，看板不重渲染
   * @param {{ id: string, sourceId?: string, data?: unknown, status?: unknown, history?: unknown }} frame
   * @returns {boolean} 是否有变化（卡片不存在时为 false）
   */
  function applyCardData (frame) {
    const current = index.get(frame?.id)
    if (!current) return false
    return swapRuntime(frame.id, mergeCardData(current, frame))
  }

  /**
   * 在本地应用一批布局改动，并清掉拖拽预览
   * @param {Array<{ id: string, x?: number, y?: number, w?: number, h?: number }>} items
   * @returns {Array<{ id: string, x: number, y: number, w: number, h: number }>} 这些卡片改动前的布局，用于失败回滚与撤销
   */
  function applyLayouts (items) {
    const byId = new Map(items.map(item => [item.id, item]))
    const before = []
    const list = state.list.map(entry => {
      const item = byId.get(entry.card.id)
      if (!item) return entry
      const old = entry.card.layout ?? {}
      const layout = { x: item.x ?? old.x, y: item.y ?? old.y, w: item.w ?? old.w, h: item.h ?? old.h }
      before.push({ id: entry.card.id, x: old.x, y: old.y, w: old.w, h: old.h })
      if (layout.x === old.x && layout.y === old.y && layout.w === old.w && layout.h === old.h) return entry
      return { ...entry, card: { ...entry.card, layout } }
    })
    setState({ list, draft: null })
    return before
  }

  /**
   * 标记 / 取消标记「布局正在提交」。标记期间重新拉列表不会覆盖这些卡片的本地位置
   * @param {string[]} ids
   * @param {boolean} pending
   */
  function markLayoutPending (ids, pending) {
    for (const id of ids) {
      const count = (pendingLayout.get(id) ?? 0) + (pending ? 1 : -1)
      if (count > 0) pendingLayout.set(id, count)
      else pendingLayout.delete(id)
    }
  }

  /**
   * 设置或清除拖拽预览
   * @param {{ id: string, kind: 'move' | 'resize', items: Record<string, { x: number, y: number, w: number, h: number }> } | null} draft
   */
  function setDraft (draft) {
    if (draft === state.draft) return
    setState({ draft: draft ?? null })
  }

  /**
   * 切换「锁定布局」并记住
   * @param {boolean} locked
   */
  function setLocked (locked) {
    const next = locked === true
    if (next === state.locked) return
    writeLocked(storage, next)
    setState({ locked: next })
  }

  /**
   * 更新实时连接状态
   * @param {{ status?: string, clientId?: string | null, clockOffset?: number }} patch
   */
  function setLive (patch) {
    const next = { ...state.live, ...patch }
    if (deepEqual(next, state.live)) return
    setState({ live: next })
  }

  /**
   * 打开一个浮层（替换当前的）
   * @param {{ kind: string, id?: string, anchor?: object } | null} overlay
   */
  function openOverlay (overlay) {
    setState({ overlay: overlay ?? null })
  }

  /** 关闭当前浮层 */
  function closeOverlay () {
    if (state.overlay !== null) setState({ overlay: null })
  }

  /**
   * 显示一条轻提示，替换正在显示的那条
   * @param {{ text: string, actionLabel?: string, onAction?: () => unknown, duration?: number, error?: boolean, undo?: boolean }} toast
   * error 为真表示这是带原因的失败提示，没指定 duration 时停留得久一些；undo 为真表示它带着「撤销」按钮
   * @returns {number} 提示的 id
   */
  function showToast (toast) {
    const id = ++toastSeq
    setState({ toast: { duration: toast?.error === true ? TOAST_ERROR_MS : TOAST_MS, ...toast, id } })
    return id
  }

  /**
   * 收起轻提示
   * @param {number} [id] 给了就只收起这一条：旧提示的定时器到点时，不会误收掉后来的新提示
   */
  function dismissToast (id) {
    if (state.toast === null) return
    if (id !== undefined && state.toast.id !== id) return
    setState({ toast: null })
  }

  /**
   * 看板挂载 / 卸载时登记。挂载期间新出现的 AI 卡片才会被高亮；卸载时把还没播完的高亮一并收掉
   * @param {number | null} since 挂载时刻（本机时钟，毫秒）；null 表示看板不再显示
   */
  function setViewing (since) {
    viewingSince = typeof since === 'number' && Number.isFinite(since) ? since : null
    if (viewingSince === null && state.spotlight !== null) setState({ spotlight: null })
  }

  /**
   * 高亮播完后清掉
   * @param {number} [seq] 给了就只清这一次：前一张的定时器到点时，不会把后来的高亮清掉
   */
  function clearSpotlight (seq) {
    if (state.spotlight === null) return
    if (seq !== undefined && state.spotlight.seq !== seq) return
    setState({ spotlight: null })
  }

  /**
   * 定位到一张卡片：必要时换筛选让它出现在看板上，再滚动到可见并短暂高亮（点通知时用）
   * @param {string} id
   * @returns {'shown' | 'hidden' | null} 卡片在「已隐藏」里时为 hidden；卡片不存在时为 null
   */
  function locateCard (id) {
    const entry = index.get(id)
    if (!entry) return null
    const hidden = entry.card.hidden === true
    let filter = state.filter
    // 当前的项目筛选下看不到它时回到「全部项目」
    const project = filterByProject([entry], state.project).length > 0 ? state.project : PROJECT_ALL
    if (project !== state.project) writeProject(storage, project)
    if (hidden) filter = FILTER_HIDDEN
    // 当前筛选（已隐藏、或某个它没有的标签）下看不到它时回到「全部」
    else if (filter.kind === 'hidden' || (filter.kind === 'tag' && !(Array.isArray(entry.card.tags) && entry.card.tags.includes(filter.tag)))) filter = FILTER_ALL
    setState({ filter, project, spotlight: { id, seq: ++spotSeq } })
    return hidden ? 'hidden' : 'shown'
  }

  return {
    getState: () => state,
    subscribe (listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    /** 看板级快照：卡片的运行时数据变化不会让它换对象 */
    getBoardState: () => board,
    subscribeBoard (listener) {
      boardListeners.add(listener)
      return () => boardListeners.delete(listener)
    },
    /**
     * 取一张卡片的最新条目
     * @param {string} id
     * @returns {{ card: any, runtime: any } | undefined}
     */
    getEntry: id => index.get(id),
    /**
     * 订阅一张卡片的变化
     * @param {string} id
     * @param {() => void} listener
     * @returns {() => void} 取消订阅
     */
    subscribeCard (id, listener) {
      let set = cardListeners.get(id)
      if (!set) cardListeners.set(id, (set = new Set()))
      set.add(listener)
      return () => {
        set.delete(listener)
        if (set.size === 0 && cardListeners.get(id) === set) cardListeners.delete(id)
      }
    },
    load,
    setFilter,
    setProject,
    loadProjects,
    seedSamples,
    upsertEntry,
    patchCard,
    removeEntry,
    setRuntime,
    setSecretFlag,
    setBusy,
    /** 这张卡片是不是正在「立即刷新」 */
    isBusy: id => busyCards.has(id),
    applyCardData,
    applyLayouts,
    markLayoutPending,
    setDraft,
    setLocked,
    setLive,
    openOverlay,
    closeOverlay,
    showToast,
    dismissToast,
    setViewing,
    clearSpotlight,
    locateCard,
    /** 看板此刻是否正显示着 */
    isViewing: () => viewingSince !== null
  }
}

/** 页面使用的仓库单例：主区页面被宿主卸载再挂载时，卡片列表和筛选不丢 */
export const boardStore = createBoardStore()
