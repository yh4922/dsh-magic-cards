/*
 * @Description: 卡片业务层：增删改查、复制、批量布局、导入导出、手动刷新、授权与密钥操作、变更通知。HTTP 接口与 AI 工具共用这一套操作
 * @Author: Yohann
 * @Date: 2026-12-24 15:45:00
 * @FilePath: /src/host/cards.js
 */
import { clampItem, collides, placeNew } from '../shared/layout.js'
import { CARD_SOFT_LIMIT, GRID_COLS, ROW_ID_MAX, TITLE_MAX } from '../shared/limits.js'
import { BROWSER_KIND, browserTarget, createId, normalizeCard, publicCard, validateCard } from '../shared/spec.js'
import { renderDeep } from '../shared/template.js'
import { cloneJson, isPlainObject } from '../shared/util.js'
import { describeItems, locate, SECRET_KIND } from './authz.js'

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
 * @param {{
 *   store: ReturnType<typeof import('./store.js').createCardStore>,
 *   devlog?: { write: Function },
 *   now?: () => number,
 *   scheduler?: ReturnType<typeof import('./scheduler.js').createScheduler>,
 *   authz?: ReturnType<typeof import('./authz.js').createAuthz>,
 *   secrets?: ReturnType<typeof import('./secrets.js').createSecrets>,
 *   engine?: { statesOf: (card: any) => object }
 * }} options now 仅供测试注入时间；scheduler 给了之后运行态由它提供，并自动把现有卡片与后续变更同步给它；
 *   authz、secrets、engine 缺省时对应的运行态退回「全部待授权、密钥都未设置、规则都没触发过」
 */
export function createCardService ({ store, devlog, now = Date.now, scheduler, authz, secrets, engine } = {}) {
  if (!store) throw new Error('createCardService 需要 store')
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  const stamp = () => new Date(now()).toISOString()

  /** @type {Set<(event: { reason: string, ids: string[], cards: object[], by: string }) => void>} */
  const listeners = new Set()

  /**
   * 订阅卡片变更。reason 为 create / update / remove / duplicate / import / layout，以及只影响运行态的 auth / secret；
   * cards 是变更后的卡片（remove、layout、auth、secret 时为空数组）；by 为 'ai' 或 'user'，表示是谁动的手。
   * 监听方在变更落到内存后、接口返回前被同步调用。
   * @param {(event: { reason: string, ids: string[], cards: object[], by: string }) => void} listener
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
   * @param {{ ids?: string[], cards?: any[], by?: string }} payload
   */
  function notify (reason, { ids, cards = [], by }) {
    const event = { reason, ids: ids ?? cards.map(card => card.id), cards, by: by === 'ai' ? 'ai' : 'user' }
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
   * 没接调度器时（降级或单元测试）退回最小形态：只有 static 数据源有数据。
   * @param {any} card
   * @returns {{ data: Record<string, unknown>, status: Record<string, object>, history: object }}
   *   history 的键为「数据源 id.字段」
   */
  function baseRuntime (card) {
    if (scheduler) {
      const { data, status, history } = scheduler.getRuntime(card.id)
      return { data, status, history }
    }
    const at = stamp()
    const data = {}
    const status = {}
    for (const source of card.sources) {
      if (!isPlainObject(source) || source.type !== 'static') continue
      data[source.id] = cloneJson(source.config?.value) ?? null
      status[source.id] = { ok: true, at }
    }
    return { data, status, history: {} }
  }

  /**
   * 各密钥参数是否已经填写，页面据此显示「未设置 / 已设置」。
   * 只给布尔值：真实值永远不出现在运行态里。
   * @param {any} card
   * @returns {Record<string, boolean>}
   */
  function secretsOf (card) {
    const out = {}
    const schema = Array.isArray(card?.params?.schema) ? card.params.schema : []
    for (const item of schema) {
      if (isPlainObject(item) && item.type === 'secret' && typeof item.key === 'string') out[item.key] = secrets?.has(card.id, item.key) === true
    }
    return out
  }

  /**
   * 各条规则的状态。没接规则引擎时每条规则都是「没触发过、不成立」
   * @param {any} card
   * @returns {Record<string, { lastFiredAt: string | null, matched: boolean }>}
   */
  function rulesOf (card) {
    if (engine) return engine.statesOf(card)
    const out = {}
    for (const rule of Array.isArray(card?.rules) ? card.rules : []) {
      if (isPlainObject(rule) && typeof rule.id === 'string') out[rule.id] = { lastFiredAt: null, matched: false }
    }
    return out
  }

  /**
   * 完整的运行态。键的顺序固定：data、status、history、pendingAuth、authorized、secrets、rules
   * @param {any} card
   * @param {{ data: object, status: object, history: object }} [base] 已经取好的数据部分（手动刷新后直接用调度器返回的）
   */
  function runtimeOf (card, base = baseRuntime(card)) {
    return {
      data: base.data,
      status: base.status,
      history: base.history,
      // 没接授权模块时一律算待授权：宁可多显示一个标记，也不能让人以为已经放行
      pendingAuth: authz ? authz.pending(card) : describeItems(card),
      authorized: authz ? authz.authorized(card) : [],
      secrets: secretsOf(card),
      rules: rulesOf(card)
    }
  }

  const present = card => ({ card: publicCard(card), runtime: runtimeOf(card) })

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
    // by 是「这一次是谁动的手」，不是卡片的创建者：撤销删除时用户带着 createdBy: 'ai' 的原卡片重建，动手的仍是用户
    notify('create', { cards: [saved], by: createdBy })
    return present(saved)
  }

  /**
   * 修改卡片：顶层字段浅合并后重新归一化与校验。id、createdAt 不可改。
   * layout 例外地多合并一层，只改尺寸时不必把位置也带上。
   * @param {string} id
   * @param {object} patch
   * @param {{ by?: 'user' | 'ai' }} [options] 是谁改的（AI 引入新的待授权项时要提醒用户）
   * @returns {{ card: object, runtime: object }}
   */
  function update (id, patch, { by } = {}) {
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
    notify('update', { cards: [saved], by })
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
   * 手动刷新一张卡片的数据源，等执行结束后返回最新运行态。
   * 刷新得太频繁而被节流的数据源不执行，这不算失败：返回值里另带 throttled、还要等的秒数、被节流的数据源与一句说明
   * @param {string} id
   * @param {string} [sourceId] 不传则刷新全部数据源
   * @returns {Promise<{ runtime: object, throttled?: true, retryAfterSec?: number, throttledSources?: string[], message?: string }>}
   */
  async function refresh (id, sourceId) {
    const card = mustGet(id)
    if (sourceId !== undefined && sourceId !== null && typeof sourceId !== 'string') throw cardError(ERR.BAD_REQUEST, 'sourceId 必须是字符串')
    if (!scheduler) return { runtime: runtimeOf(card) }
    const base = await scheduler.refresh(card.id, sourceId ?? undefined)
    const out = { runtime: runtimeOf(card, base) }
    if (isPlainObject(base.throttle)) {
      out.throttled = true
      out.retryAfterSec = base.throttle.retryAfterSec
      out.throttledSources = base.throttle.sources
      out.message = `刷新得太频繁，请 ${base.throttle.retryAfterSec} 秒后再试`
    }
    return out
  }

  /**
   * 取已存在的卡片的规格（内部副本，不经 publicCard）。给动作执行、授权这些要读原始规格的地方用
   * @param {string} id
   * @returns {any}
   */
  function spec (id) {
    return mustGet(id)
  }

  /**
   * 授权：用户确认这张卡片上待授权的内容。获得授权的数据源立即执行一次
   * @param {string} id
   * @param {string[] | 'all'} fingerprints 页面上展示的待授权项的指纹；'all' 表示当前全部
   * @returns {Promise<{ runtime: object, granted: number }>}
   */
  async function authorize (id, fingerprints) {
    const card = mustGet(id)
    if (!authz) throw cardError(ERR.BAD_REQUEST, '授权功能未启用')
    if (fingerprints !== 'all' && !(Array.isArray(fingerprints) && fingerprints.every(item => typeof item === 'string'))) {
      throw cardError(ERR.BAD_REQUEST, "fingerprints 必须是字符串数组或 'all'")
    }
    const { granted } = authz.grant(card, fingerprints)
    if (granted > 0) {
      log('authz.grant', { cardId: card.id, granted })
      scheduler?.recheckAuth?.(card.id)
      notify('auth', { ids: [card.id] })
      await scheduler?.wait?.(card.id)
    }
    return { runtime: runtimeOf(card), granted }
  }

  /**
   * 撤销授权。可以按指纹，也可以按定位（页面只知道某项内容在卡片里的位置时）；都不给则撤销这张卡片的全部授权
   * @param {string} id
   * @param {{ fingerprint?: unknown, where?: unknown }} [target]
   * @returns {Promise<{ runtime: object, revoked: number }>}
   */
  async function revoke (id, { fingerprint, where } = {}) {
    const card = mustGet(id)
    if (!authz) throw cardError(ERR.BAD_REQUEST, '授权功能未启用')
    for (const [name, value] of [['fingerprint', fingerprint], ['where', where]]) {
      if (value !== undefined && value !== null && typeof value !== 'string') throw cardError(ERR.BAD_REQUEST, `${name} 必须是字符串`)
    }
    let target = fingerprint ?? undefined
    if (target === undefined && typeof where === 'string') {
      const items = describeItems(card)
      target = items.find(item => item.where === where)?.fingerprint
      if (target === undefined) {
        // 浏览器抓取按站点授权，同一站点的几个数据源合并成一项，条目的定位只记了第一个：
        // 定位指向其余任何一个抓取该站点的数据源时，撤销的也是这个站点
        const source = card.sources.find(item => item.type === BROWSER_KIND && `sources.${item.id}` === where)
        const site = source ? browserTarget(source.config, card.params?.values) : null
        if (site !== null) target = items.find(item => item.kind === BROWSER_KIND && item.target === site)?.fingerprint
      }
      if (target === undefined) throw cardError(ERR.BAD_REQUEST, `卡片上没有这项内容：${where}`)
    }
    const { revoked } = authz.revoke(card.id, target)
    if (revoked > 0) {
      log('authz.revoke', { cardId: card.id, revoked })
      scheduler?.recheckAuth?.(card.id)
      notify('auth', { ids: [card.id] })
    }
    return { runtime: runtimeOf(card), revoked }
  }

  /**
   * 核对键是不是这张卡片声明过的密钥参数
   * @param {any} card
   * @param {unknown} key
   */
  function mustSecretKey (card, key) {
    const declared = card.params.schema.some(item => isPlainObject(item) && item.type === 'secret' && item.key === key)
    if (typeof key !== 'string' || !declared) throw cardError(ERR.BAD_REQUEST, `卡片没有名为 ${String(key)} 的密钥参数`)
  }

  /**
   * 填写密钥参数。引用了它、且使用位置已确认的数据源立即重跑。
   * 页面在输入框上方列着这个密钥会被用在哪里，用户看着这份清单填写就等于确认了清单上的用法——但只限清单上的：
   * confirm 是页面实际展示给用户的那些密钥使用项的指纹，只授权其中此刻仍是这张卡片、这个键的待授权密钥项的那几个。
   * 不按「保存那一刻规格里的全部用法」授权：用户看完清单到点下保存之间，AI 可能已经改了卡片、加了新的目标。
   * 不带 confirm（或为空）只保存密钥，一项都不授权
   * @param {string} id
   * @param {string} key params.schema 里类型为 secret 的参数
   * @param {unknown} value 非空字符串
   * @param {unknown} [confirm] 指纹数组
   * @returns {Promise<{ runtime: object }>}
   */
  async function setSecret (id, key, value, confirm) {
    const card = mustGet(id)
    if (!secrets) throw cardError(ERR.BAD_REQUEST, '密钥功能未启用')
    mustSecretKey(card, key)
    if (typeof value !== 'string' || value === '') throw cardError(ERR.BAD_REQUEST, 'value 必须是非空字符串；清除密钥请用 DELETE')
    if (confirm !== undefined && confirm !== null && !(Array.isArray(confirm) && confirm.every(item => typeof item === 'string'))) {
      throw cardError(ERR.BAD_REQUEST, 'confirm 必须是字符串数组：页面上展示给用户的那些密钥使用项的指纹')
    }
    const wanted = new Set(Array.isArray(confirm) ? confirm.filter(item => item !== '') : [])
    try {
      await secrets.set(card.id, key, value)
    } catch (err) {
      // 原因都是说得清的（超长、后端写入失败），按入参错误报给页面，不带值
      throw cardError(ERR.BAD_REQUEST, err?.message || '密钥保存失败')
    }
    // 保存是异步的，期间卡片可能又被改过：按此刻的规格核对。卡片已被删掉时沿用入口处取到的那一份（下面的各步对不存在的卡片都是空操作）
    const latest = store.get(card.id) ?? card
    if (authz && wanted.size > 0) {
      // 三个条件都要满足：指纹是页面展示过的、此刻仍是这张卡片这个键的待授权项、种类确为密钥使用
      const mine = authz.pending(latest).filter(item => item.kind === SECRET_KIND && item.key === key && wanted.has(item.fingerprint)).map(item => item.fingerprint)
      if (mine.length > 0) {
        const { granted } = authz.grant(latest, mine)
        if (granted > 0) log('authz.grant', { cardId: card.id, granted, by: 'secret' })
      }
    }
    // 先放行「使用位置待确认」，再让引用了这个密钥的数据源重跑
    scheduler?.recheckAuth?.(card.id)
    scheduler?.recheckSecrets?.(card.id, key)
    notify('secret', { ids: [card.id] })
    await scheduler?.wait?.(card.id)
    return { runtime: runtimeOf(latest) }
  }

  /**
   * 清除密钥参数
   * @param {string} id
   * @param {string} key
   * @returns {Promise<{ runtime: object }>}
   */
  async function removeSecret (id, key) {
    const card = mustGet(id)
    if (!secrets) throw cardError(ERR.BAD_REQUEST, '密钥功能未启用')
    mustSecretKey(card, key)
    try {
      await secrets.remove(card.id, key)
    } catch (err) {
      throw cardError(ERR.BAD_REQUEST, err?.message || '密钥清除失败')
    }
    scheduler?.recheckSecrets?.(card.id, key)
    notify('secret', { ids: [card.id] })
    return { runtime: runtimeOf(card) }
  }

  /**
   * 从列表组件的当前数据里按 id 找到一行。items 的展开与页面渲染它时同一套规则（数据源数据 + 参数，只展开一遍）：
   * 行数据里若写着 {{…}}，它是数据、不是模板，原样留着
   * @param {any} card
   * @param {any} widget 列表组件（feed）
   * @param {Record<string, unknown>} data
   * @param {string} rowId
   * @returns {Record<string, unknown> | null}
   */
  function rowAt (card, widget, data, rowId) {
    const params = isPlainObject(card.params?.values) ? card.params.values : {}
    const items = renderDeep(widget.items, { ...data, params })
    const hit = (Array.isArray(items) ? items : []).find(item => isPlainObject(item) && item.id !== undefined && item.id !== null && String(item.id) === rowId)
    return hit ?? null
  }

  /**
   * 取出卡片里某一处的动作，连同各数据源的当前数据（执行动作时展开模板用）
   * @param {string} id
   * @param {unknown} where 'onClick'、'rules.<规则 id>.actions.<序号>'、'view.children.<序号>.action'（正文里任意组件上的动作）
   *   或 'popups.<弹窗 id>.view.children.<序号>.action'（弹窗里组件上的动作）
   *   或以 '.rowAction' 结尾的同类写法（feed 的行级动作）
   * @param {unknown} [rowId] 被点的那一行的 id，行级动作必须带、其他动作不能带。页面只给 id，行的内容由宿主从当前数据里取：
   *   列表随时会重新排序，按序号找会跳到别的行；而页面传来的内容不可信
   * @returns {{ card: any, action: any, ruleId?: string, where: string, data: Record<string, unknown>, row?: Record<string, unknown> | null }}
   *   row 只有行级动作才有；为 null 表示当前数据里已经没有这一行
   */
  function actionAt (id, where, rowId) {
    const card = mustGet(id)
    if (typeof where !== 'string' || where === '') throw cardError(ERR.BAD_REQUEST, 'where 必须是字符串')
    const hit = locate(card, where)
    if (!hit || hit.scope !== 'action') throw cardError(ERR.BAD_REQUEST, `卡片上没有这个动作：${where}`)
    const target = { card, action: hit.action, ruleId: hit.ruleId, where, data: baseRuntime(card).data }
    const given = rowId !== undefined && rowId !== null
    if (!hit.rowOf) {
      if (given) throw cardError(ERR.BAD_REQUEST, `row 只能用于行级动作（rowAction）：${where}`)
      return target
    }
    // 校验只放行 feed；绕过校验的老数据在这里再拦一次
    if (hit.rowOf.type !== 'feed') throw cardError(ERR.BAD_REQUEST, `只有 feed 组件支持行级动作：${where}`)
    if (typeof rowId !== 'string' || rowId === '' || rowId.length > ROW_ID_MAX) throw cardError(ERR.BAD_REQUEST, `行级动作必须带 row（被点那一行的 id，不超过 ${ROW_ID_MAX} 个字符的非空字符串）`)
    return { ...target, row: rowAt(card, hit.rowOf, target.data, rowId) }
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
    refresh,
    spec,
    authorize,
    revoke,
    setSecret,
    removeSecret,
    actionAt
  }
}
