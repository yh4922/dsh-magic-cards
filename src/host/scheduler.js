/*
 * @Description: 统一调度器：以「卡片 id + 数据源 id」为任务，单一时钟、并发上限、同配置去重、最小间隔、可见性降频、失败退避、授权闸门、密钥展开
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/scheduler.js
 */
import { MAX_CONCURRENCY } from '../shared/limits.js'
import { clampSchedule, intervalSeconds, nextRunAt } from '../shared/schedule.js'
import { sensitiveItems } from '../shared/spec.js'
import { getPath, renderDeep } from '../shared/template.js'
import { cloneJson, isPlainObject } from '../shared/util.js'
import { GATED_SOURCE_TYPES } from './authz.js'
import { scrubDeep, scrubText, secretRefs } from './secrets.js'
import { isSkip } from './skip.js'
import { staticValue } from './sources/static.js'
import { stableStringify } from './stable.js'

export { stableStringify }

/** 时钟两次唤醒之间的最小间隔（毫秒） */
export const MIN_WAKE_MS = 250
// 定时器偶尔会比约定早一两毫秒触发；不留这点余量的话，早到的那次什么都不做，还得再等一个最小唤醒间隔
const DUE_SLACK_MS = 5
/** 卡片不可见但带告警规则时，system 数据源降到的间隔（毫秒） */
export const INVISIBLE_INTERVAL_MS = 60000
/** 同一任务两次手动刷新之间的最小间隔（毫秒） */
export const MANUAL_THROTTLE_MS = 2000
/** 连续失败时间隔最多放大到的倍数，以及放大后的上限（毫秒） */
export const BACKOFF_MAX_FACTOR = 10
export const BACKOFF_MAX_MS = 3600000
/** 单次执行的兜底超时：数据源自己的超时失效时，由调度器收回并发名额 */
export const RUN_TIMEOUT_MS = 90000
/** 试跑数据源的超时 */
export const TEST_TIMEOUT_MS = 30000
/** 试跑 browser 的超时：它要排自己的串行队列，一次抓取连同前后两轮清理就可能超过一分钟 */
export const TEST_TIMEOUT_BROWSER_MS = 120000
/** 自带队列与超时的类型（browser、ai）的兜底超时：排队 + 执行可能很久，这里只防数据源永远不返回 */
export const SELF_QUEUED_TIMEOUT_MS = 1800000
/** 单个数据源结果序列化后的上限（按字符数计）。结果常驻内存并经实时通道推送，太大说明该用 extract 提取字段 */
export const DATA_MAX_CHARS = 200000

const PENDING_TEXT = '待授权'
const GATED_TEST_TEXT = '该类型需要授权后才能运行'
const AI_TEST_TEXT = 'AI 刷新会消耗模型额度，不能试跑；请建卡后由用户手动刷新一次来验证'
/** system 的 CPU 使用率与网络速率要两次采样求差：试跑时首次采样为空就隔这么久再采一次（毫秒） */
export const SYSTEM_RESAMPLE_MS = 600
/** 授权、填密钥后等相关数据源出结果的最长时间（毫秒） */
export const SETTLE_WAIT_MS = 3000
// 固定时刻的任务失败后的重试起步间隔：不能等到明天同一时刻才再试
const TIMES_RETRY_MS = 60000
const HISTORY_FIELDS_MAX = 8
const ERROR_MAX_CHARS = 500
const VISIBLE_IDS_MAX = 500
// 自己排队的类型：浏览器抓取同一时间只开一页、AI 刷新同一时间只跑一个回合，各有各的串行队列与超时
const SELF_QUEUED_TYPES = new Set(['browser', 'ai'])
// 不占抓取并发名额的类型：system 只是本机采样，被几个慢接口堵住的话「秒级跳动」就没了；
// 自己排队的类型也不占——它们一等就是几十秒，不能把普通抓取的名额耗光，反过来也不该被普通抓取挡住
const UNLIMITED_TYPES = new Set(['system', ...SELF_QUEUED_TYPES])

/**
 * 间隔任务的下一次到期时间，对齐到「间隔的整数倍」时刻。
 * 对齐后，间隔相同的任务总在同一时刻到期，配置相同的就能合并成一次执行；
 * 取「至少半个间隔之后」的最近一格，新任务的第一个间隔落在 0.5–1.5 倍之间，之后恒为一倍。
 * @param {number} from 上一次开始执行的时刻
 * @param {number} step 间隔（毫秒）
 * @returns {number}
 */
export function alignNext (from, step) {
  return Math.ceil((from + step / 2) / step) * step
}

/**
 * 带业务码的错误，接口层按码映射 HTTP 状态
 * @param {number} code
 * @param {string} message
 */
function codedError (code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

const iso = time => new Date(time).toISOString()
const messageOf = err => String(err?.message || err || '未知错误').slice(0, ERROR_MAX_CHARS)

/**
 * 数据源声明的历史字段与上限
 * @param {any} source
 * @returns {{ fields: string[], max: number | undefined }}
 */
function historySpec (source) {
  const history = isPlainObject(source.history) ? source.history : null
  if (!history) return { fields: [], max: undefined }
  const listed = [history.field, ...(Array.isArray(history.fields) ? history.fields : [])]
  const fields = []
  for (const field of listed) {
    if (typeof field !== 'string' || field.trim() === '') continue
    const name = field.trim()
    if (!fields.includes(name) && fields.length < HISTORY_FIELDS_MAX) fields.push(name)
  }
  return { fields, max: history.max }
}

/**
 * 创建调度器
 * @param {{
 *   registry: { has: (type: string) => boolean, run: (type: string, config: unknown, env: object) => Promise<unknown> },
 *   history?: { record: Function, get: Function, prune: Function, dropCard: Function },
 *   authz?: { isAllowed: (card: unknown, item: unknown) => boolean, pending?: (card: unknown) => object[] },
 *   secrets?: { has: (cardId: string, key: string) => boolean, get: (cardId: string, key: string) => string | undefined },
 *   devlog?: { write: Function },
 *   ctx?: any,
 *   paths?: object,
 *   services?: Record<string, unknown>,
 *   now?: () => number,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 *   maxConcurrency?: number
 * }} options now / setTimer / clearTimer 可注入，测试用假时钟驱动；services 原样并入传给数据源的运行环境（浏览器抓取后端 ego、AI 刷新执行器 airun）
 */
export function createScheduler ({
  registry,
  history,
  authz,
  secrets,
  devlog,
  ctx,
  paths,
  services,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  maxConcurrency = MAX_CONCURRENCY
} = {}) {
  if (!registry) throw new Error('createScheduler 需要 registry')
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }

  /** @type {Map<string, { card: any, hidden: boolean, hasRules: boolean, keys: string[] }>} */
  const cardsById = new Map()
  /** @type {Map<string, any>} 「卡片 id/数据源 id」→ 任务 */
  const tasks = new Map()
  /** @type {any[]} 等待并发名额的执行，先进先出 */
  const queue = []
  /** @type {Map<string, any>} 配置键 → 排队中的执行 */
  const queuedByKey = new Map()
  /** @type {Map<string, any>} 配置键 → 进行中的执行 */
  const inflight = new Map()
  /** @type {Set<any>} */
  const running = new Set()
  /** @type {Map<string, { visible: boolean, ids: Set<string> }>} 各页面连接上报的可见卡片 */
  const clients = new Map()
  /** @type {Set<string>} 当前至少有一个可见页面在显示的卡片 */
  let visibleCards = new Set()
  /** @type {Set<(event: object) => void>} */
  const listeners = new Set()
  /** @type {Set<(result: object) => void>} 每次执行（或被跳过）的结果，给规则引擎与运行记录 */
  const resultListeners = new Set()
  /** @type {Set<AbortController>} 试跑中的执行，卸载时一并取消 */
  const testRuns = new Set()
  const counters = { executed: 0, deduped: 0, failed: 0 }
  let limitedRunning = 0
  let timer = null
  let disposed = false

  /** 发出事件。监听方出错不影响调度 */
  function emit (event) {
    for (const listener of listeners) {
      try { listener(event) } catch (err) { log('scheduler.listener.failed', { message: messageOf(err) }) }
    }
  }

  /**
   * 传给数据源的运行环境
   * @param {AbortSignal} signal
   * @param {object} [task] 这次执行归属的任务：{ cardId, sourceId, reason, maxAgeMs }；试跑没有归属
   */
  const envOf = (signal, task) => ({ ...services, signal, secrets: {}, devlog, ctx, paths, task })

  /** 模板作用域：卡片参数。不带密钥，所以 {{secret.x}} 原样保留（算签名、判断配置是否变化时用） */
  const scopeOf = card => ({ params: isPlainObject(card?.params?.values) ? card.params.values : {} })

  /** 把一次执行（或跳过）的结果交给规则引擎与运行记录。监听方出错不影响调度 */
  function report (result) {
    for (const listener of resultListeners) {
      try { listener(result) } catch (err) { log('scheduler.result.failed', { message: messageOf(err) }) }
    }
  }

  /**
   * 敏感数据源是否被授权闸门拦下。找不到对应的敏感条目、或闸门自己出错，都按未授权处理
   * @param {any} task
   * @returns {boolean}
   */
  function isBlocked (task) {
    if (!GATED_SOURCE_TYPES.includes(task.type)) return false
    const card = cardsById.get(task.cardId)?.card
    try {
      const item = sensitiveItems(card).find(entry => entry.kind === task.type && entry.where === `sources.${task.sourceId}`)
      return !item || authz?.isAllowed(card, item) !== true
    } catch {
      return true
    }
  }

  /** 标记为待授权：不执行、不再排期，保留之前的数据 */
  function markPending (task) {
    task.blocked = true
    task.dueAt = null
    task.status = { ok: false, pending: true, error: PENDING_TEXT }
    report({ cardId: task.cardId, sourceId: task.sourceId, ok: false, skipped: PENDING_TEXT, pending: true })
  }

  /**
   * 引用的密钥还没填：不执行、不再排期，保留之前的数据。用户填好后由 recheckSecrets 重新执行。
   * 和待授权是一个口径——等的是用户，不是数据源出了错：不累计连续失败、不退避，结果带 skipped 所以不送规则引擎。
   * 状态里带上 needsSecret（缺的参数键），页面据此显示「待填密钥」并直接带用户去填
   * @param {any} task
   * @param {string} key 缺的那个密钥参数
   */
  function markMissingSecret (task, key) {
    const schema = cardsById.get(task.cardId)?.card?.params?.schema
    const def = (Array.isArray(schema) ? schema : []).find(item => isPlainObject(item) && item.key === key)
    // 用户在设置里看到的是参数的名称，报错里也用它；没起名称的参数才报键名
    const label = typeof def?.label === 'string' && def.label.trim() !== '' ? def.label.trim() : key
    const error = `密钥「${label}」未设置`
    task.dueAt = null
    task.status = { ok: false, needsSecret: key, error }
    emit({ type: 'card.data', id: task.cardId, sourceId: task.sourceId, data: task.data ?? null, status: { ...task.status } })
    report({ cardId: task.cardId, sourceId: task.sourceId, ok: false, skipped: error, needsSecret: key })
  }

  /**
   * 任务当前实际生效的间隔（毫秒）。
   * system 数据源只为看得见的卡片按自身间隔采样；看不见时，有告警规则就降到每分钟（只为规则服务），没有就暂停。
   * @returns {number | null} null 表示不按间隔执行（非间隔模式，或已暂停）
   */
  function effectiveStep (task, entry) {
    if (task.stepMs === null) return null
    if (task.type !== 'system' || visibleCards.has(task.cardId)) return task.stepMs
    return entry.hasRules ? Math.max(task.stepMs, INVISIBLE_INTERVAL_MS) : null
  }

  /**
   * 没有发生执行时重新排期（建卡、隐藏状态或可见性变化后调用）
   * @returns {number | null} 到期时间；null 表示不自动执行
   */
  function plan (task) {
    const entry = cardsById.get(task.cardId)
    if (!entry || entry.hidden || task.blocked) return null
    // 静态内容只随卡片规格变化，建卡时已经取好，按间隔重取只会反复推送同一份数据
    if (task.type === 'static') return null
    const t = now()
    if (task.mode === 'interval') {
      const step = effectiveStep(task, entry)
      if (step === null) return null
      if (task.lastRunAt === null) return t
      // 正在退避的任务保留原来的到期时间，否则来回切换可见性就能绕过退避
      if (task.failures > 0 && task.dueAt !== null) return task.dueAt
      return t - task.lastRunAt >= step ? t : alignNext(task.lastRunAt, step)
    }
    // 固定时刻与仅手动的任务，建好后也先取一次数据，卡片不至于空着
    if (task.lastRunAt === null) return t
    if (task.mode === 'times') return task.dueAt ?? nextRunAt(task.schedule, { lastRunAt: task.lastRunAt, now: t })
    return null
  }

  /**
   * 一次执行结束后的下一次到期时间。
   * 固定时刻模式的结果要缓存在任务上：nextRunAt 返回「严格晚于现在」的时刻，每次轮询重算的话永远不会到期。
   * @param {any} task
   * @param {number} startedAt 本次执行的开始时刻
   * @param {number} at 本次执行的结束时刻
   * @returns {number | null}
   */
  function afterRun (task, startedAt, at) {
    const entry = cardsById.get(task.cardId)
    if (!entry || entry.hidden || task.blocked || task.type === 'static') return null
    if (task.mode === 'interval') {
      const step = effectiveStep(task, entry)
      if (step === null) return null
      if (task.failures === 0) {
        // 正常按开始时刻排下一次，节奏不随执行耗时漂移；执行本身比间隔还慢时改按结束时刻排，免得首尾相接地连续执行
        const next = alignNext(startedAt, step)
        return next > at ? next : alignNext(at, step)
      }
      // 退避从结束时刻算起：超时的执行本身就耗掉了很久，从开始时刻算会立刻重试
      const delay = Math.min(step * Math.min(2 ** task.failures, BACKOFF_MAX_FACTOR), Math.max(step, BACKOFF_MAX_MS))
      return at + delay
    }
    if (task.mode === 'times') {
      const t = now()
      const next = nextRunAt(task.schedule, { lastRunAt: startedAt, now: t })
      if (task.failures === 0) return next
      const retry = t + Math.min(TIMES_RETRY_MS * 2 ** (task.failures - 1), TIMES_RETRY_MS * BACKOFF_MAX_FACTOR)
      return next === null ? retry : Math.min(next, retry)
    }
    return null
  }

  /**
   * 把本次结果里声明要记录的字段写入历史
   * @returns {Record<string, [number, number]> | undefined} 本次新增的点，键为「数据源 id.字段」
   */
  function recordHistory (task, data, at) {
    if (!history || task.historyFields.length === 0) return undefined
    const points = {}
    let any = false
    for (const field of task.historyFields) {
      const key = `${task.sourceId}.${field}`
      const point = history.record(task.cardId, key, getPath(data, field), { max: task.historyMax, at })
      if (point) {
        points[key] = point
        any = true
      }
    }
    return any ? points : undefined
  }

  /**
   * 把一次执行的结果落到任务上并通知监听方
   * @param {any} task
   * @param {string | null} error 失败原因；null 表示成功
   * @param {unknown} data 成功时的数据
   * @param {number} startedAt
   * @param {number} at 结束时刻
   */
  function settle (task, error, data, startedAt, at) {
    task.lastRunAt = startedAt
    let points
    if (error === null) {
      task.data = data
      task.failures = 0
      task.okAt = at
      task.status = { ok: true, at: iso(at), ms: at - startedAt }
      points = recordHistory(task, data, at)
    } else {
      task.failures++
      counters.failed++
      // 保留上一次成功的数据：卡片继续显示旧值，并标出失败原因
      task.status = { ok: false, at: iso(at), error, failures: task.failures }
      if (task.okAt !== null) task.status.okAt = iso(task.okAt)
    }
    task.dueAt = afterRun(task, startedAt, at)
    const event = { type: 'card.data', id: task.cardId, sourceId: task.sourceId, data: task.data ?? null, status: { ...task.status } }
    if (points) event.history = points
    emit(event)
    report({ cardId: task.cardId, sourceId: task.sourceId, ok: error === null, error: error ?? undefined, ms: at - startedAt, failures: task.failures, data: task.data ?? null })
  }

  /**
   * 这一次被数据源主动跳过（浏览器没开、AI 额度用完）或当前环境做不了（没装浏览器、没有模型）。
   * 不是失败：保留上次成功的数据，不累计连续失败、不退避、不送规则引擎，下个周期照常再试
   * @param {any} task
   * @param {string} reason 给用户看的原因
   * @param {boolean} unavailable 是否属于「当前环境做不了」
   * @param {number} startedAt
   * @param {number} at 结束时刻
   */
  function settleSkipped (task, reason, unavailable, startedAt, at) {
    task.lastRunAt = startedAt
    task.status = { ok: false, skipped: true, at: iso(at), error: reason }
    if (unavailable) task.status.unavailable = true
    if (task.okAt !== null) task.status.okAt = iso(task.okAt)
    // 按「没有失败」排下一次：之前真失败留下的退避不该因为这次跳过而延续，也不清零连续失败数（跳过不代表恢复了）
    const failures = task.failures
    task.failures = 0
    task.dueAt = afterRun(task, startedAt, at)
    task.failures = failures
    emit({ type: 'card.data', id: task.cardId, sourceId: task.sourceId, data: task.data ?? null, status: { ...task.status } })
    const result = { cardId: task.cardId, sourceId: task.sourceId, ok: false, skipped: reason, ms: at - startedAt }
    if (unavailable) result.unavailable = true
    report(result)
  }

  /** 结果太大时给出的失败原因；大小合适返回 null */
  function oversize (data) {
    let size = 0
    try { size = JSON.stringify(data)?.length ?? 0 } catch { return '数据无法序列化为 JSON' }
    return size > DATA_MAX_CHARS ? `数据超过 ${Math.round(DATA_MAX_CHARS / 1000)}KB 上限，请用 extract 只提取需要的字段` : null
  }

  /**
   * 按任务加工结果。配置相同的数据源合并成一次执行，可结果里有时要带上任务自己的信息（相册图片的地址里有卡片 id），
   * 所以数据源模块可以提供 localize，在结果分发给各任务时各加工一次。加工出错就用原结果
   */
  function localize (job, task, payload) {
    let hook
    try { hook = registry.get?.(job.type)?.localize } catch {}
    if (typeof hook !== 'function') return payload
    try {
      return hook(payload, { cardId: task.cardId, sourceId: task.sourceId, config: job.config })
    } catch (err) {
      log('scheduler.localize.failed', { type: job.type, message: messageOf(err) })
      return payload
    }
  }

  /** 一次执行结束（成功、失败、超时都走这里），把结果分发给合并进来的所有任务 */
  function finish (job, err, data) {
    if (job.done) return
    job.done = true
    running.delete(job)
    if (inflight.get(job.key) === job) inflight.delete(job.key)
    if (!UNLIMITED_TYPES.has(job.type)) limitedRunning--
    if (!disposed) {
      const at = now()
      let error = err ? messageOf(err) : null
      const skipped = isSkip(err)
      let payload = null
      if (error === null) {
        payload = cloneJson(data) ?? null
        error = oversize(payload)
      }
      if (job.secretValues.size > 0) {
        // 接口把请求原样回显、命令把参数打印出来、报错里带着完整地址……密钥都可能混进结果，推给页面之前抹掉
        if (error !== null) error = scrubText(error, job.secretValues)
        else payload = scrubDeep(payload, job.secretValues)
      }
      for (const task of job.tasks) {
        task.job = null
        // 执行期间卡片被删或数据源被改：结果属于旧配置，丢弃
        if (tasks.get(task.key) !== task) continue
        if (skipped) {
          settleSkipped(task, error, err.unavailable === true, job.startedAt, at)
          continue
        }
        settle(task, error, error === null ? localize(job, task, payload) : undefined, job.startedAt, at)
      }
    }
    job.resolve()
    if (!disposed) {
      drain()
      arm()
    }
  }

  /** 真正开始一次执行 */
  function start (job) {
    job.startedAt = now()
    job.deadline = job.startedAt + (SELF_QUEUED_TYPES.has(job.type) ? SELF_QUEUED_TIMEOUT_MS : RUN_TIMEOUT_MS)
    job.controller = new AbortController()
    running.add(job)
    inflight.set(job.key, job)
    if (!UNLIMITED_TYPES.has(job.type)) limitedRunning++
    counters.executed++
    let promise
    try {
      promise = Promise.resolve(registry.run(job.type, job.config, envOf(job.controller.signal, job.owner)))
    } catch (err) {
      promise = Promise.reject(err)
    }
    promise.then(data => finish(job, null, data), err => finish(job, err || new Error('未知错误')))
  }

  /** 在并发名额允许的范围内启动排队中的执行 */
  function drain () {
    for (let i = 0; i < queue.length;) {
      const job = queue[i]
      if (!UNLIMITED_TYPES.has(job.type) && limitedRunning >= maxConcurrency) {
        i++
        continue
      }
      queue.splice(i, 1)
      queuedByKey.delete(job.key)
      start(job)
    }
  }

  /**
   * 让一个任务进入执行流程。
   * 类型与展开后的配置完全相同的任务合并成一次执行：排队中的直接并入，进行中的也并入，结果分发给各任务。
   * @param {any} task
   * @param {'schedule' | 'manual'} [why] 手动刷新为 manual；其余情况下，任务还没执行过记为 initial，否则为 schedule
   * @returns {any | null} 任务所属的执行；被闸门拦下或已同步完成（static）时返回 null
   */
  function enqueue (task, why = 'schedule') {
    if (task.job) return task.job
    if (isBlocked(task)) {
      markPending(task)
      return null
    }
    task.blocked = false
    const card = cardsById.get(task.cardId)?.card
    const scope = scopeOf(card)
    if (task.type === 'static') {
      // 不需要抓取，当场出结果，不占并发名额。静态内容会原样显示在卡片上，所以不给它展开密钥
      const t = now()
      settle(task, null, staticValue(renderDeep(task.source.config, scope)), t, t)
      return null
    }
    const used = []
    if (task.secretKeys.length > 0) {
      const missing = task.secretKeys.find(name => secrets?.has(task.cardId, name) !== true)
      if (missing !== undefined) {
        markMissingSecret(task, missing)
        return null
      }
      scope.secret = {}
      for (const name of task.secretKeys) {
        scope.secret[name] = secrets.get(task.cardId, name)
        used.push(scope.secret[name])
      }
      // 密钥刚填好：「待填密钥」不再成立，这次执行出结果之前不留着它（执行慢的话，填密钥的接口会先带着运行态返回）
      if (task.status?.needsSecret !== undefined) task.status = undefined
    }
    const config = renderDeep(task.source.config, scope)
    const key = `${task.type}\n${stableStringify(config)}`
    const reason = why === 'manual' ? 'manual' : (task.lastRunAt === null ? 'initial' : 'schedule')
    let job = inflight.get(key) || queuedByKey.get(key)
    if (job) {
      counters.deduped++
      // 手动刷新并入还没开始的执行时，这次执行就按手动的算（AI 刷新据此决定用不用缓存）
      if (reason === 'manual' && job.startedAt === null) job.owner.reason = 'manual'
    } else {
      let resolve
      const promise = new Promise(done => { resolve = done })
      // owner 是这次执行归属的任务（合并进来的其他任务共用它）：浏览器抓取用它给任务空间起名，AI 刷新用它判断能否复用上一次的结果
      const owner = { cardId: task.cardId, sourceId: task.sourceId, reason, maxAgeMs: task.mode === 'interval' ? task.stepMs : (task.mode === 'times' ? 86400000 : null) }
      job = { key, type: task.type, config, owner, tasks: new Set(), secretValues: new Set(), startedAt: null, deadline: Infinity, controller: null, done: false, promise, resolve }
      queue.push(job)
      queuedByKey.set(key, job)
    }
    for (const value of used) job.secretValues.add(value)
    job.tasks.add(task)
    task.job = job
    return job
  }

  /** 把任务从它所在的执行里摘出来（任务被删除或被新配置替换时）。没人等结果的执行直接取消 */
  function detach (task) {
    const job = task.job
    if (!job) return
    task.job = null
    job.tasks.delete(task)
    if (job.tasks.size > 0) return
    if (job.startedAt === null) {
      const index = queue.indexOf(job)
      if (index !== -1) queue.splice(index, 1)
      queuedByKey.delete(job.key)
      job.done = true
      job.resolve()
    } else {
      try { job.controller.abort() } catch {}
    }
  }

  /** 时钟到点：收回超时的执行，把到期的任务送去执行，再定下一次唤醒 */
  function tick () {
    timer = null
    if (disposed) return
    const t = now()
    for (const job of [...running]) {
      if (job.deadline > t) continue
      try { job.controller.abort() } catch {}
      // 报出来的时长要与这个任务实际用的上限一致：浏览器抓取与 AI 刷新的兜底上限远长于普通数据源
      finish(job, new Error(`执行超时（${Math.round((job.deadline - job.startedAt) / 1000)} 秒）`))
    }
    for (const task of [...tasks.values()]) {
      if (task.dueAt === null || task.dueAt > t + DUE_SLACK_MS || task.job) continue
      try {
        enqueue(task)
      } catch (err) {
        settle(task, messageOf(err), undefined, t, t)
      }
    }
    drain()
    arm()
  }

  /** 单一时钟：只为最近的到期时间（或最近的执行超时）设一个定时器 */
  function arm () {
    if (disposed) return
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
    let wake = null
    for (const task of tasks.values()) {
      // 排队或执行中的任务结束后会重新排期，不为它们唤醒，否则会空转
      if (task.dueAt === null || task.job) continue
      if (wake === null || task.dueAt < wake) wake = task.dueAt
    }
    for (const job of running) {
      if (wake === null || job.deadline < wake) wake = job.deadline
    }
    if (wake === null) return
    timer = setTimer(tick, Math.max(MIN_WAKE_MS, wake - now()))
    // 调度不该让宿主进程保持存活
    timer?.unref?.()
  }

  /** 立即检查一遍到期任务（建卡、可见性变化后不必等时钟） */
  function pump () {
    if (disposed) return
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
    tick()
  }

  /** 新任务的初始状态 */
  function init (task) {
    if (isBlocked(task)) {
      markPending(task)
      return
    }
    if (task.type === 'static') {
      // 静态内容建好即有数据，不等调度周期
      const t = now()
      const card = cardsById.get(task.cardId)?.card
      task.data = staticValue(renderDeep(task.source.config, scopeOf(card)))
      task.status = { ok: true, at: iso(t) }
      task.okAt = t
      task.lastRunAt = t
      // 这也是一次结果：规则引擎要据此求值（静态内容只在建卡与改卡时变，不报的话它上面的规则永远不会触发）
      report({ cardId: task.cardId, sourceId: task.sourceId, ok: true, error: undefined, ms: 0, failures: 0, data: task.data ?? null })
    }
    task.dueAt = plan(task)
  }

  /**
   * 登记或更新一张卡片的任务。数据源的类型、展开后的配置、定时与历史声明都没变时沿用原任务（保留数据与排期）
   * @param {any} card 归一化后的卡片
   */
  function applyCard (card) {
    if (!isPlainObject(card) || typeof card.id !== 'string' || card.id === '') return
    const prev = cardsById.get(card.id)
    const entry = {
      card,
      hidden: card.hidden === true,
      hasRules: Array.isArray(card.rules) && card.rules.length > 0,
      keys: []
    }
    cardsById.set(card.id, entry)
    const scope = scopeOf(card)
    const series = []
    for (const source of Array.isArray(card.sources) ? card.sources : []) {
      if (!isPlainObject(source) || typeof source.id !== 'string' || typeof source.type !== 'string') continue
      const key = `${card.id}/${source.id}`
      if (entry.keys.includes(key)) continue
      entry.keys.push(key)
      // 用展开后的配置算签名：改了与这个数据源无关的参数，不该让它重新抓取
      const sig = stableStringify([source.type, renderDeep(source.config, scope), source.schedule, source.history ?? null])
      let task = tasks.get(key)
      if (task && task.sig === sig) {
        task.source = source
        if (!prev || prev.hidden !== entry.hidden || prev.hasRules !== entry.hasRules) {
          if (!task.job) task.dueAt = plan(task)
        }
      } else {
        if (task) detach(task)
        const { schedule } = clampSchedule(source.schedule, source.type)
        const seconds = intervalSeconds(schedule)
        const spec = historySpec(source)
        task = {
          key,
          cardId: card.id,
          sourceId: source.id,
          type: source.type,
          source,
          sig,
          schedule,
          mode: seconds !== null ? 'interval' : (schedule?.mode === 'times' ? 'times' : 'manual'),
          stepMs: seconds !== null ? Math.max(1, Math.round(seconds * 1000)) : null,
          historyFields: spec.fields,
          historyMax: spec.max,
          // 签名里含整份配置，配置不变任务就沿用，所以引用了哪些密钥只需在建任务时算一次
          secretKeys: source.type === 'static' ? [] : secretRefs(source.config),
          dueAt: null,
          lastRunAt: null,
          lastManualAt: null,
          okAt: null,
          failures: 0,
          blocked: false,
          data: undefined,
          status: undefined,
          job: null
        }
        tasks.set(key, task)
        init(task)
      }
      for (const field of task.historyFields) series.push(`${source.id}.${field}`)
    }
    for (const key of prev?.keys ?? []) {
      if (entry.keys.includes(key)) continue
      const old = tasks.get(key)
      if (!old) continue
      detach(old)
      tasks.delete(key)
    }
    try { history?.prune(card.id, series) } catch {}
  }

  /**
   * 删除一张卡片的全部任务与历史
   * @param {string} cardId
   */
  function removeCard (cardId) {
    const entry = cardsById.get(cardId)
    if (!entry) return
    for (const key of entry.keys) {
      const task = tasks.get(key)
      if (!task) continue
      detach(task)
      tasks.delete(key)
    }
    cardsById.delete(cardId)
    try { history?.dropCard(cardId) } catch {}
  }

  /**
   * 用完整的卡片列表对齐任务表（启动时调用）。不立即执行，交给时钟，避免在插件装载过程中突发一批抓取
   * @param {any[]} cards
   */
  function sync (cards) {
    const list = Array.isArray(cards) ? cards.filter(card => isPlainObject(card) && typeof card.id === 'string') : []
    const ids = new Set(list.map(card => card.id))
    for (const id of [...cardsById.keys()]) {
      if (!ids.has(id)) removeCard(id)
    }
    for (const card of list) applyCard(card)
    arm()
  }

  /**
   * 卡片变更通知的处理函数，交给卡片业务层的订阅接口
   * @param {{ reason: string, ids?: string[], cards?: any[] }} event
   */
  function handleChange (event) {
    if (disposed || !isPlainObject(event)) return
    // 只动了位置，任务表不受影响
    if (event.reason === 'layout') return
    if (event.reason === 'remove') {
      for (const id of Array.isArray(event.ids) ? event.ids : []) removeCard(id)
    } else {
      for (const card of Array.isArray(event.cards) ? event.cards : []) applyCard(card)
    }
    pump()
  }

  /** 按各连接的上报重算可见卡片集合，并给受影响的 system 任务重新排期 */
  function refreshVisibility () {
    const next = new Set()
    for (const client of clients.values()) {
      if (!client.visible) continue
      for (const id of client.ids) next.add(id)
    }
    const changed = []
    for (const id of next) if (!visibleCards.has(id)) changed.push(id)
    for (const id of visibleCards) if (!next.has(id)) changed.push(id)
    visibleCards = next
    if (changed.length === 0) return
    for (const id of changed) {
      for (const key of cardsById.get(id)?.keys ?? []) {
        const task = tasks.get(key)
        // 只有 system 受可见性影响；执行中的任务结束时会按新的可见性排期
        if (!task || task.type !== 'system' || task.job) continue
        task.dueAt = plan(task)
      }
    }
    // 刚变为可见且数据过期的任务此时已到期，立即补一次
    pump()
  }

  /**
   * 页面连接上报可见性
   * @param {string} clientId
   * @param {{ visible?: boolean, ids?: string[] }} view visible 为页面是否可见，ids 为视口内的卡片
   */
  function setVisible (clientId, view) {
    if (disposed || typeof clientId !== 'string') return
    const ids = new Set()
    for (const id of Array.isArray(view?.ids) ? view.ids : []) {
      if (typeof id === 'string' && ids.size < VISIBLE_IDS_MAX) ids.add(id)
    }
    clients.set(clientId, { visible: view?.visible === true, ids })
    refreshVisibility()
  }

  /**
   * 页面连接断开
   * @param {string} clientId
   */
  function dropClient (clientId) {
    if (disposed || !clients.delete(clientId)) return
    refreshVisibility()
  }

  /** 一张卡片当前仍待授权的敏感内容 */
  function pendingAuthOf (card) {
    try {
      if (typeof authz?.pending === 'function') return authz.pending(card)
      return sensitiveItems(card).filter(item => authz?.isAllowed(card, item) !== true)
    } catch {
      return []
    }
  }

  /**
   * 一张卡片的运行态
   * @param {string} cardId
   * @returns {{ data: Record<string, unknown>, status: Record<string, object>, history: Record<string, Array<[number, number]>>, pendingAuth: object[] }}
   *   history 的键为「数据源 id.字段」；卡片不在任务表里时各项为空
   */
  function getRuntime (cardId) {
    const entry = cardsById.get(cardId)
    const data = {}
    const status = {}
    if (!entry) return { data, status, history: {}, pendingAuth: [] }
    for (const key of entry.keys) {
      const task = tasks.get(key)
      if (!task) continue
      if (task.data !== undefined) data[task.sourceId] = cloneJson(task.data)
      if (task.status) status[task.sourceId] = { ...task.status }
    }
    let series = {}
    try { series = history?.get(cardId) ?? {} } catch {}
    return { data, status, history: series, pendingAuth: pendingAuthOf(entry.card) }
  }

  /**
   * 手动立即执行。不受最小间隔限制，但仍过授权闸门、仍占并发名额；同一任务 2 秒内最多一次（多出的直接返回当前运行态）。
   * @param {string} cardId
   * @param {string} [sourceId] 不传则刷新这张卡片的全部数据源
   * @returns {Promise<ReturnType<typeof getRuntime>>} 相关执行都结束后的运行态
   */
  async function refresh (cardId, sourceId) {
    const entry = cardsById.get(cardId)
    if (disposed || !entry) throw codedError(1404, `卡片 ${String(cardId)} 不存在`)
    let targets = entry.keys.map(key => tasks.get(key)).filter(Boolean)
    if (sourceId !== undefined && sourceId !== null) {
      targets = targets.filter(task => task.sourceId === sourceId)
      if (targets.length === 0) throw codedError(1400, `数据源 ${String(sourceId)} 不存在`)
    }
    const t = now()
    const jobs = new Set()
    for (const task of targets) {
      if (task.job) {
        jobs.add(task.job)
        continue
      }
      if (task.lastManualAt !== null && t - task.lastManualAt < MANUAL_THROTTLE_MS) continue
      task.lastManualAt = t
      try {
        const job = enqueue(task, 'manual')
        if (job) jobs.add(job)
      } catch (err) {
        settle(task, messageOf(err), undefined, t, t)
      }
    }
    drain()
    arm()
    await Promise.all([...jobs].map(job => job.promise))
    return getRuntime(cardId)
  }

  /**
   * 让一个任务立即执行一次（授权通过、密钥填好之后）。隐藏的卡片不执行，只按常规排期
   * @param {any} task
   */
  function kick (task) {
    const entry = cardsById.get(task.cardId)
    if (!entry || task.job) return
    if (entry.hidden) {
      task.dueAt = plan(task)
      return
    }
    const t = now()
    try {
      enqueue(task)
    } catch (err) {
      settle(task, messageOf(err), undefined, t, t)
    }
  }

  /**
   * 授权状态变化后重新检查一张卡片的敏感数据源：被撤销的回到待授权，刚获授权的立即执行一次
   * @param {string} cardId
   */
  function recheckAuth (cardId) {
    const entry = cardsById.get(cardId)
    if (disposed || !entry) return
    for (const key of entry.keys) {
      const task = tasks.get(key)
      if (!task || !GATED_SOURCE_TYPES.includes(task.type) || task.job) continue
      if (isBlocked(task)) {
        if (!task.blocked) markPending(task)
      } else if (task.blocked) {
        task.blocked = false
        task.status = undefined
        kick(task)
      }
    }
    drain()
    arm()
  }

  /**
   * 密钥被设置或清除后，重新执行引用了它的数据源（清除后会变成「密钥未设置」）
   * @param {string} [cardId] 不给则检查全部卡片（密钥整体重新读入后）
   * @param {string} [secretKey] 不给则检查这张卡片上所有引用了密钥的数据源
   */
  function recheckSecrets (cardId, secretKey) {
    if (disposed) return
    const entries = cardId === undefined || cardId === null ? [...cardsById.values()] : [cardsById.get(cardId)].filter(Boolean)
    for (const entry of entries) {
      for (const key of entry.keys) {
        const task = tasks.get(key)
        if (!task || task.blocked || task.secretKeys.length === 0) continue
        if (secretKey !== undefined && secretKey !== null && !task.secretKeys.includes(secretKey)) continue
        kick(task)
      }
    }
    drain()
    arm()
  }

  /**
   * 等一张卡片上正在排队或执行的数据源结束，最多等 timeoutMs。
   * 授权、填密钥之后用：接口返回的运行态里最好已经是新结果，但不能让一个慢接口把响应拖住
   * @param {string} cardId
   * @param {number} [timeoutMs]
   * @returns {Promise<void>}
   */
  async function wait (cardId, timeoutMs = SETTLE_WAIT_MS) {
    const entry = cardsById.get(cardId)
    if (disposed || !entry) return
    const jobs = entry.keys.map(key => tasks.get(key)?.job).filter(Boolean)
    if (jobs.length === 0) return
    let handle = null
    const timeout = new Promise(resolve => { handle = setTimer(resolve, timeoutMs); handle?.unref?.() })
    await Promise.race([Promise.all(jobs.map(job => job.promise)), timeout])
    if (handle !== null) clearTimer(handle)
  }

  /**
   * 试跑一次数据源，不落任务表、不记历史。command 与 file 没有可核对的授权对象，一律拒绝；ai 会消耗模型额度，也拒绝。
   * browser 可以试跑，同样走它自己的串行队列，浏览器没开时结果带 skipped: true。
   * @param {{ type?: unknown, config?: unknown, params?: unknown }} input
   * @returns {Promise<{ ok: boolean, data?: unknown, error?: string, skipped?: boolean, unavailable?: boolean, ms: number }>}
   */
  async function testRun ({ type, config, params } = {}) {
    const started = now()
    const result = (ok, extra) => ({ ok, ...extra, ms: Math.max(0, now() - started) })
    if (disposed) return result(false, { error: '插件正在卸载' })
    if (typeof type !== 'string' || !registry.has(type)) return result(false, { error: `未知的数据源类型：${String(type)}` })
    if (GATED_SOURCE_TYPES.includes(type)) return result(false, { error: GATED_TEST_TEXT })
    if (type === 'ai') return result(false, { error: AI_TEST_TEXT })
    const expanded = renderDeep(isPlainObject(config) ? config : {}, { params: isPlainObject(params) ? params : {} })
    const controller = new AbortController()
    testRuns.add(controller)
    const limit = type === 'browser' ? TEST_TIMEOUT_BROWSER_MS : TEST_TIMEOUT_MS
    let handle = null
    let pause = null
    const timeout = new Promise((resolve, reject) => {
      handle = setTimer(() => {
        controller.abort()
        reject(new Error(`试跑超时（${limit / 1000} 秒）`))
      }, limit)
      handle?.unref?.()
    })
    try {
      let data = cloneJson(await Promise.race([registry.run(type, expanded, envOf(controller.signal)), timeout])) ?? null
      // CPU 使用率与网络速率靠「和上一次的差值」算：没有卡片在采样时第一次必然是空的，试跑看到空值会以为取不到
      if (type === 'system' && isPlainObject(data) && (data.cpu === null || (isPlainObject(data.net) && data.net.rx === null)) && !controller.signal.aborted) {
        await Promise.race([new Promise(resolve => { pause = setTimer(resolve, SYSTEM_RESAMPLE_MS); pause?.unref?.() }), timeout])
        data = cloneJson(await Promise.race([registry.run(type, expanded, envOf(controller.signal)), timeout])) ?? null
      }
      const tooBig = oversize(data)
      return tooBig ? result(false, { error: tooBig }) : result(true, { data })
    } catch (err) {
      const extra = { error: messageOf(err) }
      if (isSkip(err)) {
        extra.skipped = true
        if (err.unavailable === true) extra.unavailable = true
      }
      return result(false, extra)
    } finally {
      if (handle !== null) clearTimer(handle)
      if (pause !== null) clearTimer(pause)
      testRuns.delete(controller)
    }
  }

  /**
   * 调度统计
   * @returns {{ tasks: number, hidden: number, running: number, queued: number, paused: number, pendingAuth: number, byType: Record<string, number>, visibleCards: number, clients: number, executed: number, deduped: number, failed: number }}
   *   tasks 为参与调度的任务数（不含隐藏卡片的）；paused 为因不可见而暂停的间隔任务数
   */
  function stats () {
    const byType = {}
    let active = 0
    let hidden = 0
    let paused = 0
    let pendingAuth = 0
    for (const task of tasks.values()) {
      const entry = cardsById.get(task.cardId)
      if (!entry || entry.hidden) {
        hidden++
        continue
      }
      active++
      byType[task.type] = (byType[task.type] || 0) + 1
      if (task.blocked) pendingAuth++
      else if (task.mode === 'interval' && effectiveStep(task, entry) === null) paused++
    }
    return {
      tasks: active,
      hidden,
      running: running.size,
      queued: queue.length,
      paused,
      pendingAuth,
      byType,
      visibleCards: visibleCards.size,
      clients: clients.size,
      ...counters
    }
  }

  /**
   * 订阅调度事件。目前只有 card.data：{ type, id, sourceId, data, status, history? }
   * @param {(event: object) => void} listener
   * @returns {() => void} 取消订阅
   */
  function on (listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  /**
   * 订阅每次执行的结果：{ cardId, sourceId, ok, error?, ms?, failures?, data? }；
   * 没执行而被跳过时为 { cardId, sourceId, ok: false, skipped: 原因 }（待授权另带 pending: true，缺密钥另带 needsSecret: 参数键）。给规则引擎与运行记录用
   * @param {(result: object) => void} listener
   * @returns {() => void} 取消订阅
   */
  function onResult (listener) {
    if (typeof listener !== 'function') return () => {}
    resultListeners.add(listener)
    return () => { resultListeners.delete(listener) }
  }

  /** 停止调度：清定时器、取消进行中的执行、放行所有在等结果的调用 */
  function dispose () {
    if (disposed) return
    disposed = true
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
    for (const job of [...running, ...queue]) {
      try { job.controller?.abort() } catch {}
      job.done = true
      job.resolve()
    }
    for (const controller of testRuns) {
      try { controller.abort() } catch {}
    }
    running.clear()
    queue.length = 0
    queuedByKey.clear()
    inflight.clear()
    tasks.clear()
    cardsById.clear()
    clients.clear()
    visibleCards = new Set()
    listeners.clear()
    resultListeners.clear()
    testRuns.clear()
  }

  return {
    sync,
    handleChange,
    applyCard: card => { applyCard(card); pump() },
    removeCard: cardId => { removeCard(cardId); arm() },
    refresh,
    recheckAuth,
    recheckSecrets,
    wait,
    testRun,
    getRuntime,
    cardOf: cardId => cardsById.get(cardId)?.card ?? null,
    setVisible,
    dropClient,
    stats,
    on,
    onResult,
    dispose
  }
}
