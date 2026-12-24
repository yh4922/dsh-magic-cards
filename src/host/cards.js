/*
 * @Description: 卡片业务层：增删改查、复制、批量布局、导入导出、手动刷新与变更通知。HTTP 接口与 AI 工具共用这一套操作
 * @Author: Yohann
 * @Date: 2026-12-24 15:45:00
 * @FilePath: /src/host/cards.js
 */
import { clampItem, collides, placeNew } from '../shared/layout.js'
import { CARD_SOFT_LIMIT, GRID_COLS, TITLE_MAX } from '../shared/limits.js'
import { createId, normalizeCard, publicCard, sensitiveItems, validateCard } from '../shared/spec.js'
import { cloneJson, isPlainObject } from '../shared/util.js'

/** 业务错误码 */
export const ERR = Object.freeze({
  VALIDATION: 1001,
  LAYOUT_CONFLICT: 1002,
  BAD_REQUEST: 1400,
  NOT_FOUND: 1404,
  ID_EXISTS: 1409
})

export const EXPORT_VERSION = 1
const COPY_SUFFIX = ' 副本'
const CREATORS = ['user', 'ai']
const LAYOUT_KEYS = ['x', 'y', 'w', 'h']

/**
 * 是否给出了可用的坐标值。口径与布局钳制一致：数字或数字字符串才算，null、空串、布尔值都不算
 * @param {unknown} value
 * @returns {boolean}
 */
function isCoord (value) {
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))
}

/**
 * 带业务码的错误
 * @param {number} code 见 ERR
 * @param {string} message 中文原因
 * @param {object} [extra] 附加字段，如 { errors }
 * @returns {Error & { code: number }}
 */
export function cardError (code, message, extra) {
  const err = new Error(message)
  err.code = code
  if (extra) Object.assign(err, extra)
  return err
}

/**
 * 校验失败的错误：msg 带上第一条原因，完整列表放在 errors 里
 * @param {Array<{ path: string, message: string }>} errors
 */
function validationError (errors) {
  const first = errors[0]
  const head = first ? `：${first.path ? `${first.path} ` : ''}${first.message}` : ''
  return cardError(ERR.VALIDATION, `卡片校验失败${head}`, { errors })
}

/**
 * 创建卡片业务服务
 * @param {{ store: ReturnType<typeof import('./store.js').createCardStore>, devlog?: { write: Function }, now?: () => number, scheduler?: ReturnType<typeof import('./scheduler.js').createScheduler> }} options
 *   now 仅供测试注入时间；scheduler 给了之后运行态由它提供，并自动把现有卡片与后续变更同步给它
 */
export function createCardService ({ store, devlog, now = Date.now, scheduler } = {}) {
  if (!store) throw new Error('createCardService 需要 store')
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  const stamp = () => new Date(now()).toISOString()

  /** @type {Set<(event: { reason: string, ids: string[], cards: object[] }) => void>} */
  const listeners = new Set()

  /**
   * 订阅卡片变更。reason 为 create / update / remove / duplicate / import / layout；
   * cards 是变更后的卡片（remove 与 layout 时为空数组）。监听方在变更落到内存后、接口返回前被同步调用。
   * @param {(event: { reason: string, ids: string[], cards: object[] }) => void} listener
   * @returns {() => void} 取消订阅
   */
  function subscribe (listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  /**
   * 通知订阅方。必须在计算返回值里的运行态之前调用：调度器要先登记任务，运行态才取得到
   * @param {string} reason
   * @param {{ ids?: string[], cards?: any[] }} payload
   */
  function notify (reason, { ids, cards = [] }) {
    const event = { reason, ids: ids ?? cards.map(card => card.id), cards }
    for (const listener of listeners) {
      try { listener(event) } catch (err) { log('cards.listener.failed', { reason, message: err?.message || String(err) }) }
    }
  }

  if (scheduler) {
    // 调度器排在第一个订阅：后面的订阅方（如实时通道）收到通知时任务表已经是新的
    scheduler.sync(store.list())
    subscribe(scheduler.handleChange)
  }

  /**
   * 占着网格的布局：隐藏的卡片已移出主视图，不占位，否则看板上会留下看不见的「空洞」挡住别的卡片
   * @param {string} [exceptId] 排除的卡片
   * @returns {Array<{ id: string, x: number, y: number, w: number, h: number }>}
   */
  function occupied (exceptId) {
    return store.list()
      .filter(card => !card.hidden && card.id !== exceptId)
      .map(card => ({ id: card.id, ...card.layout }))
  }

  /** 生成一个没被占用的卡片 id */
  function freshId () {
    for (;;) {
      const id = createId('c')
      if (!store.has(id)) return id
    }
  }

  /**
   * 一张卡片的运行时信息，由调度器提供。
   * 没接调度器时（降级或单元测试）退回最小形态：只有 static 数据源有数据，敏感内容全部算待授权。
   * @param {any} card
   * @returns {{ data: Record<string, unknown>, status: Record<string, object>, history: object, pendingAuth: object[] }}
   *   history 的键为「数据源 id.字段」
   */
  function runtimeOf (card) {
    if (scheduler) {
      const { data, status, history, pendingAuth } = scheduler.getRuntime(card.id)
      return { data, status, history, pendingAuth }
    }
    const at = stamp()
    const data = {}
    const status = {}
    for (const source of card.sources) {
      if (!isPlainObject(source) || source.type !== 'static') continue
      data[source.id] = cloneJson(source.config?.value) ?? null
      status[source.id] = { ok: true, at }
    }
    return { data, status, history: {}, pendingAuth: sensitiveItems(card) }
  }

  /**
   * 各密钥参数是否已经填写，页面据此显示「未设置 / 已设置」。
   * 密钥存储在后续里程碑接入，在那之前一律是 false；真实值永远不出现在这里。
   * @param {any} card
   * @returns {Record<string, boolean>}
   */
  function secretsOf (card) {
    const out = {}
    const schema = Array.isArray(card?.params?.schema) ? card.params.schema : []
    for (const item of schema) {
      if (isPlainObject(item) && item.type === 'secret' && typeof item.key === 'string') out[item.key] = false
    }
    return out
  }

  const present = card => ({ card: publicCard(card), runtime: { ...runtimeOf(card), secrets: secretsOf(card) } })

  /**
   * 归一化并校验，失败抛 1001
   * @param {object} input
   * @returns {any} 归一化后的卡片
   */
  function prepare (input) {
    const card = normalizeCard(input, { now: now() })
    const { ok, errors } = validateCard(card)
    if (!ok) throw validationError(errors)
    return card
  }

  /**
   * 取已存在的卡片，不存在抛 1404
   * @param {string} id
   */
  function mustGet (id) {
    const card = typeof id === 'string' ? store.get(id) : null
    if (!card) throw cardError(ERR.NOT_FOUND, `卡片 ${String(id)} 不存在`)
    return card
  }

  /**
   * 列出全部卡片及运行时信息
   * @returns {Array<{ card: object, runtime: object }>}
   */
  function list () {
    return store.list().map(present)
  }

  /**
   * 取一张卡片
   * @param {string} id
   * @returns {{ card: object, runtime: object }}
   */
  function get (id) {
    return present(mustGet(id))
  }

  /**
   * 新建卡片。可指定 id（撤销删除时原样重建），已存在则报 1409。
   * 没给位置或位置与现有卡片重叠时自动找空位。
   * @param {object} input 卡片规格（可不完整，缺省值由归一化补齐）
   * @param {{ createdBy?: 'user' | 'ai' }} [options] 指定后覆盖 input.createdBy
   * @returns {{ card: object, runtime: object }}
   */
  function create (input, { createdBy } = {}) {
    if (!isPlainObject(input)) throw cardError(ERR.BAD_REQUEST, '卡片必须是对象')
    const given = typeof input.id === 'string' ? input.id.trim() : ''
    if (given && store.has(given)) throw cardError(ERR.ID_EXISTS, `卡片 ${given} 已存在`)
    const time = stamp()
    const creator = createdBy ?? input.createdBy
    const card = prepare({
      ...input,
      id: given || freshId(),
      // 撤销删除会带着原来的创建时间回来，是合法时间就保留
      createdAt: typeof input.createdAt === 'string' && Number.isFinite(Date.parse(input.createdAt)) ? input.createdAt : time,
      updatedAt: time,
      createdBy: CREATORS.includes(creator) ? creator : 'user'
    })
    if (!card.hidden) {
      const others = occupied()
      const layout = isPlainObject(input.layout) ? input.layout : {}
      const hasPosition = isCoord(layout.x) && isCoord(layout.y)
      if (!hasPosition || others.some(other => collides(other, card.layout))) {
        card.layout = { ...card.layout, ...placeNew(others, card.layout, GRID_COLS) }
      }
    }
    const saved = store.insert(card)
    notify('create', { cards: [saved] })
    return present(saved)
  }

  /**
   * 修改卡片：顶层字段浅合并后重新归一化与校验。id、createdAt 不可改。
   * layout 例外地多合并一层，只改尺寸时不必把位置也带上。
   * @param {string} id
   * @param {object} patch
   * @returns {{ card: object, runtime: object }}
   */
  function update (id, patch) {
    const current = mustGet(id)
    if (!isPlainObject(patch)) throw cardError(ERR.BAD_REQUEST, '修改内容必须是对象')
    const merged = { ...current, ...patch, id: current.id, createdAt: current.createdAt, updatedAt: stamp() }
    const layoutPatched = isPlainObject(patch.layout)
    if (layoutPatched) merged.layout = { ...current.layout, ...patch.layout }
    else merged.layout = current.layout
    const card = prepare(merged)
    if (!card.hidden) {
      const others = occupied(card.id)
      if (others.some(other => collides(other, card.layout))) {
        // 明确要求的位置放不下就拒绝，让调用方自己决定怎么让位；
        // 没动布局却撞上了（典型情况是取消隐藏，原位置已被别的卡片占用），就另找空位
        if (layoutPatched) throw cardError(ERR.LAYOUT_CONFLICT, '卡片位置与其他卡片重叠')
        card.layout = { ...card.layout, ...placeNew(others, card.layout, GRID_COLS) }
      }
    }
    const saved = store.replace(card.id, card)
    notify('update', { cards: [saved] })
    return present(saved)
  }

  /**
   * 删除卡片
   * @param {string} id
   * @returns {{ id: string }}
   */
  function remove (id) {
    const card = mustGet(id)
    store.remove(card.id)
    notify('remove', { ids: [card.id] })
    return { id: card.id }
  }

  /**
   * 复制卡片：新 id、标题加「 副本」、不置顶、自动找空位
   * @param {string} id
   * @returns {{ card: object, runtime: object }}
   */
  function duplicate (id) {
    const source = mustGet(id)
    const time = stamp()
    const card = prepare({
      ...source,
      id: freshId(),
      // 原标题已到上限时截短，保证加了后缀仍能通过校验
      title: source.title.slice(0, TITLE_MAX - COPY_SUFFIX.length) + COPY_SUFFIX,
      pinned: false,
      createdAt: time,
      updatedAt: time
    })
    if (!card.hidden) card.layout = { ...card.layout, ...placeNew(occupied(), card.layout, GRID_COLS) }
    const saved = store.insert(card)
    notify('duplicate', { cards: [saved] })
    return present(saved)
  }

  /**
   * 批量改布局。不存在的 id 忽略；改完若有卡片重叠则整体拒绝（1002），一张都不改。
   * 只检查与本次改动有关的重叠：历史数据里已有的重叠不该让所有拖拽都失败。
   * @param {Array<{ id: string, x?: number, y?: number, w?: number, h?: number }>} items
   * @returns {{ updated: number, ids: string[] }} ids 为实际改动的卡片
   */
  function updateLayouts (items) {
    if (!Array.isArray(items)) throw cardError(ERR.BAD_REQUEST, 'items 必须是数组')
    const cards = store.list()
    const byId = new Map(cards.map(card => [card.id, card]))
    /** @type {Map<string, { id: string, x: number, y: number, w: number, h: number }>} */
    const next = new Map()
    items.forEach((item, index) => {
      if (!isPlainObject(item) || typeof item.id !== 'string') throw cardError(ERR.BAD_REQUEST, `items.${index} 必须是带 id 的对象`)
      const card = byId.get(item.id)
      if (!card) return
      const layout = { ...card.layout }
      for (const key of LAYOUT_KEYS) {
        if (item[key] === undefined || item[key] === null) continue
        if (typeof item[key] !== 'number' || !Number.isFinite(item[key])) throw cardError(ERR.BAD_REQUEST, `items.${index}.${key} 必须是数字`)
        layout[key] = item[key]
      }
      next.set(card.id, { id: card.id, ...clampItem(layout, GRID_COLS) })
    })
    const visible = cards.filter(card => !card.hidden).map(card => next.get(card.id) ?? { id: card.id, ...card.layout })
    for (const moved of next.values()) {
      if (byId.get(moved.id).hidden) continue
      const hit = visible.find(other => other.id !== moved.id && collides(other, moved))
      if (hit) throw cardError(ERR.LAYOUT_CONFLICT, `布局冲突：卡片 ${moved.id} 与 ${hit.id} 重叠`)
    }
    const ids = store.updateLayouts([...next.values()])
    if (ids.length > 0) notify('layout', { ids })
    return { updated: ids.length, ids }
  }

  /**
   * 导出卡片。密钥值本来就不在规格里，不会随导出带走
   * @param {string[]} [ids] 不传导出全部；不存在的 id 忽略
   * @returns {{ version: number, exportedAt: string, cards: object[] }}
   */
  function exportCards (ids) {
    if (ids !== undefined && ids !== null && !Array.isArray(ids)) throw cardError(ERR.BAD_REQUEST, 'ids 必须是数组')
    const wanted = Array.isArray(ids) ? new Set(ids.map(String)) : null
    const cards = store.list().filter(card => !wanted || wanted.has(card.id)).map(publicCard)
    return { version: EXPORT_VERSION, exportedAt: stamp(), cards }
  }

  /**
   * 导入卡片：逐张换新 id、自动找空位、创建者记为 user。单张不合格只跳过这一张。
   * @param {{ version?: number, cards: object[] } | object[]} payload 导出内容，或直接给卡片数组
   * @returns {{ imported: number, cards: Array<{ card: object, runtime: object }>, skipped: Array<{ index: number, errors: Array<{ path: string, message: string }> }> }}
   */
  function importCards (payload) {
    const raw = Array.isArray(payload) ? payload : (isPlainObject(payload) ? payload.cards : null)
    if (!Array.isArray(raw)) throw cardError(ERR.BAD_REQUEST, '导入内容必须包含 cards 数组')
    if (isPlainObject(payload) && payload.version !== undefined && payload.version !== EXPORT_VERSION) {
      throw cardError(ERR.BAD_REQUEST, `不支持的导出版本：${String(payload.version)}`)
    }
    const time = stamp()
    const saved = []
    const skipped = []
    raw.forEach((item, index) => {
      if (!isPlainObject(item)) {
        skipped.push({ index, errors: [{ path: '', message: '卡片必须是对象' }] })
        return
      }
      const card = normalizeCard({ ...item, id: freshId(), createdAt: time, updatedAt: time, createdBy: 'user' }, { now: now() })
      const { ok, errors } = validateCard(card)
      if (!ok) {
        skipped.push({ index, errors })
        return
      }
      if (!card.hidden) card.layout = { ...card.layout, ...placeNew(occupied(), card.layout, GRID_COLS) }
      saved.push(store.insert(card))
    })
    if (saved.length > 0) notify('import', { cards: saved })
    const done = saved.map(present)
    log('cards.import', { imported: done.length, skipped: skipped.length })
    return { imported: done.length, cards: done, skipped }
  }

  /**
   * 手动刷新一张卡片的数据源，等执行结束后返回最新运行态
   * @param {string} id
   * @param {string} [sourceId] 不传则刷新全部数据源
   * @returns {Promise<{ runtime: object }>}
   */
  async function refresh (id, sourceId) {
    const card = mustGet(id)
    if (sourceId !== undefined && sourceId !== null && typeof sourceId !== 'string') throw cardError(ERR.BAD_REQUEST, 'sourceId 必须是字符串')
    const secrets = secretsOf(card)
    if (!scheduler) return { runtime: { ...runtimeOf(card), secrets } }
    return { runtime: { ...await scheduler.refresh(card.id, sourceId ?? undefined), secrets } }
  }

  return {
    softLimit: CARD_SOFT_LIMIT,
    count: () => store.count(),
    subscribe,
    list,
    get,
    create,
    update,
    remove,
    duplicate,
    updateLayouts,
    exportCards,
    importCards,
    refresh
  }
}
