/*
 * @Description: 统一调度器：以「卡片 id + 数据源 id」为任务，单一时钟、并发上限、同配置去重、最小间隔、可见性降频、失败退避、授权闸门、密钥展开
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/scheduler.js
 */
import { MAX_CONCURRENCY, MIN_INTERVAL_SEC } from '../shared/limits.js'
import { clampSchedule, intervalSeconds, nextRunAt } from '../shared/schedule.js'
import { BROWSER_KIND, browserTarget, pinnedOrigin, SECRET_KIND, SECRET_LOCAL_TARGET, secretUsage, sensitiveItems } from '../shared/spec.js'
import { expandParams, expandSecrets, getPath, renderDeep } from '../shared/template.js'
import { cloneJson, isPlainObject } from '../shared/util.js'
import { GATED_SOURCE_TYPES } from './authz.js'
import { scrubDeep, scrubText } from './secrets.js'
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
/**
 * 个别类型的手动刷新间隔更长：AI 刷新每次都花模型额度，浏览器抓取要在用户的浏览器里开页面。
 * 定时有最小间隔管着，手动刷新没有——不单独限制的话，连点刷新就能把额度刷光
 */
export const MANUAL_THROTTLE_BY_TYPE = Object.freeze({ ai: 60000, browser: 30000 })
/** 时钟两次唤醒之间最长隔这么久（毫秒）：系统时间被往回拨时，到期时间都落在「很久以后」，不定期醒来就发现不了 */
export const MAX_SLEEP_MS = 60000
/** 当前时间比上一次看到的时间倒退超过这么多（毫秒），就认定系统时钟被回拨了 */
export const CLOCK_BACK_MS = 60000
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
/** 浏览器抓取的站点还没被用户确认时的状态文本 */
export const BROWSER_PENDING_TEXT = '浏览器抓取的站点待确认'
const SECRET_DRIFT_TEXT = '展开密钥后，请求地址的协议、主机或端口与用户确认过的不一致，已拒绝执行'
const GATED_TEST_TEXT = '该类型需要授权后才能运行'
const AI_TEST_TEXT = 'AI 刷新会消耗模型额度，不能试跑；请建卡后由用户手动刷新一次来验证'
const BROWSER_TEST_TEXT = '浏览器抓取带着用户浏览器里的登录态，站点要用户确认后才能抓取：先创建卡片，待用户在看板上确认这个站点后再试跑（试跑时带上那张卡片的 cardId）'
const BROWSER_TEST_URL_TEXT = '无法确定浏览器抓取的站点：url 必须是 http / https 地址，协议、主机与端口要写死或来自 params'
/** system 的 CPU 使用率与网络速率要两次采样求差：试跑时首次采样为空就隔这么久再采一次（毫秒） */
export const SYSTEM_RESAMPLE_MS = 600
/** 授权、填密钥后等相关数据源出结果的最长时间（毫秒） */
export const SETTLE_WAIT_MS = 3000
// 固定时刻的任务失败后的重试起步间隔：不能等到明天同一时刻才再试。实际间隔另受该类型的最小间隔约束（见 afterRun）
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
/** 错误的完整原文。会被显示或记录的地方要先脱敏、再截断（见 finish）：先截断的话，跨在截断处的密钥只剩半截，就认不出来了 */
const fullMessage = err => String(err?.message || err || '未知错误')
const messageOf = err => fullMessage(err).slice(0, ERROR_MAX_CHARS)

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
  // 上一次看到的时间，用来发现系统时钟被回拨
  let lastSeenAt = null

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
   * @param {{ secretBound?: boolean, secretTarget?: string | null, browserTarget?: string | null, permit?: () => boolean }} [pins]
   *   secretBound：配置里是否展开了密钥，抓取类数据源据此拒绝跨源重定向；secretTarget：带密钥的请求经用户确认过的源；
   *   browserTarget：浏览器抓取经用户确认过的站点。后两个是「核对过授权的目标」，数据源在真正发出请求、打开页面之前拿最终地址与它比对，
   *   不自己从配置里再算一个；permit：自己排队的数据源轮到执行时再问一遍授权还在不在
   */
  const envOf = (signal, task, { secretBound = false, secretTarget = null, browserTarget = null, permit } = {}) => (
    { ...services, signal, secrets: {}, devlog, ctx, paths, task, secretBound, secretTarget, browserTarget, permit }
  )

  /** 卡片的参数取值 */
  const paramsOf = card => (isPlainObject(card?.params?.values) ? card.params.values : {})

  /** 模板作用域：卡片参数。只给静态内容用——它不执行、不外发，照旧整体渲染 */
  const scopeOf = card => ({ params: paramsOf(card) })

  /** 密钥参数给用户看的名字：设置里显示的是参数的名称，报错里也用它；没起名称的参数才报键名 */
  function secretLabel (task, key) {
    const schema = cardsById.get(task.cardId)?.card?.params?.schema
    const def = (Array.isArray(schema) ? schema : []).find(item => isPlainObject(item) && item.key === key)
    return typeof def?.label === 'string' && def.label.trim() !== '' ? def.label.trim() : key
  }

  /** 把一次执行（或跳过）的结果交给规则引擎与运行记录。监听方出错不影响调度 */
  function report (result) {
    for (const listener of resultListeners) {
      try { listener(result) } catch (err) { log('scheduler.result.failed', { message: messageOf(err) }) }
    }
  }

  /**
   * 敏感数据源被授权闸门拦下时的原因；放行时为 null。找不到对应的敏感条目、或闸门自己出错，都按未授权处理。
   * 命令、文件按「这个数据源上的内容」核对；浏览器抓取按「站点」核对——它带着用户的登录态，
   * 站点没被用户确认过（或根本确定不了）就不能打开
   * @param {any} task
   * @returns {string | null}
   */
  function blockText (task) {
    const card = cardsById.get(task.cardId)?.card
    if (task.type === BROWSER_KIND) {
      let allowed = false
      try { allowed = task.browserTarget !== null && authz?.isAllowed(card, { kind: BROWSER_KIND, target: task.browserTarget }) === true } catch {}
      return allowed ? null : BROWSER_PENDING_TEXT
    }
    if (!GATED_SOURCE_TYPES.includes(task.type)) return null
    try {
      const item = sensitiveItems(card).find(entry => entry.kind === task.type && entry.where === `sources.${task.sourceId}`)
      return !item || authz?.isAllowed(card, item) !== true ? PENDING_TEXT : null
    } catch {
      return PENDING_TEXT
    }
  }

  /** 敏感数据源是否被授权闸门拦下 */
  const isBlocked = task => blockText(task) !== null

  /**
   * 这个数据源用到的密钥里，第一个「使用位置还没被用户确认」的。
   * 密钥发到哪里是要用户点头的：AI 改卡后把已填的密钥指向另一台主机，在用户确认之前不能带着密钥发请求。
   * 没接授权模块、或闸门自己出错，都按未确认处理
   * @param {any} task
   * @returns {string | null} 密钥参数的键；都确认过（或根本没用密钥）时为 null
   */
  function unconfirmedSecret (task) {
    if (task.secretKeys.length === 0) return null
    const card = cardsById.get(task.cardId)?.card
    for (const key of task.secretKeys) {
      let allowed = false
      // 按位置核对：确认过的是「这个数据源的这一次请求」，同一个源上的别的请求不算
      try { allowed = authz?.isAllowed(card, { kind: SECRET_KIND, key, target: task.secretTarget, where: `sources.${task.sourceId}` }) === true } catch {}
      if (!allowed) return key
    }
    return null
  }

  /**
   * 因密钥的使用位置待确认而该拦下时的原因；不该拦时为 null。
   * 密钥还没填的不算在这里：那种情况先显示「待填密钥」，用户填写时页面把用法逐条列出、随填写一并确认（见 cards.js 的 setSecret）
   * @param {any} task
   * @returns {string | null}
   */
  function secretGate (task) {
    if (task.secretKeys.length === 0 || task.secretError !== null) return null
    if (task.secretKeys.some(name => secrets?.has(task.cardId, name) !== true)) return null
    const key = unconfirmedSecret(task)
    return key === null ? null : `密钥「${secretLabel(task, key)}」的使用位置待确认`
  }

  /**
   * 标记为待授权：不执行、不再排期，保留之前的数据
   * @param {any} task
   * @param {string} [text] 原因；缺省是命令、文件这类能力本身待授权
   * @param {boolean} [quiet] 为 true 时不推送给页面：建任务时用，那一刻卡片的变更通知还没发出去，运行态随它一起到
   */
  function markPending (task, text = PENDING_TEXT, quiet = false) {
    task.blocked = true
    task.dueAt = null
    task.status = { ok: false, pending: true, error: text }
    // 密钥用法待确认可能发生在后台的某一次定时里（卡片刚被 AI 改过），页面要靠这条推送才知道
    if (text !== PENDING_TEXT && !quiet) emit({ type: 'card.data', id: task.cardId, sourceId: task.sourceId, data: task.data ?? null, status: { ...task.status } })
    report({ cardId: task.cardId, sourceId: task.sourceId, ok: false, skipped: text, pending: true })
  }

  /**
   * 引用的密钥还没填：不执行、不再排期，保留之前的数据。用户填好后由 recheckSecrets 重新执行。
   * 和待授权是一个口径——等的是用户，不是数据源出了错：不累计连续失败、不退避，结果带 skipped 所以不送规则引擎。
   * 状态里带上 needsSecret（缺的参数键），页面据此显示「待填密钥」并直接带用户去填
   * @param {any} task
   * @param {string} key 缺的那个密钥参数
   */
  function markMissingSecret (task, key) {
    const error = `密钥「${secretLabel(task, key)}」未设置`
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
      // 失败之后的下一次执行（不论算重试还是恰好排到的下一个时刻）离这一次不得小于该类型的最小间隔：
      // 不然一个必然失败的 AI 数据源会按「1 分钟、2 分钟、4 分钟……」地重试，绕过「AI 刷新最短 30 分钟一次」的下限
      const floor = t + (Object.hasOwn(MIN_INTERVAL_SEC, task.type) ? MIN_INTERVAL_SEC[task.type] * 1000 : 0)
      const retry = Math.max(floor, t + Math.min(TIMES_RETRY_MS * 2 ** (task.failures - 1), TIMES_RETRY_MS * BACKOFF_MAX_FACTOR))
      return next === null ? retry : Math.max(floor, Math.min(next, retry))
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
      let error = err ? fullMessage(err) : null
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
      // 脱敏之后再截断
      if (error !== null) error = error.slice(0, ERROR_MAX_CHARS)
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

  /**
   * 一次执行真正开始之前，把它名下的任务再过一遍授权闸门：入队时是放行的，可排队期间用户可能撤销了授权。
   * 被拦下的任务从这次执行里摘出去、置为待授权；已经开始的执行不归这里管，不打断
   * @param {any} job
   * @returns {boolean} 是否还有任务等着这次执行的结果；一个都不剩时这次执行就不该再跑
   */
  function admit (job) {
    for (const task of [...job.tasks]) {
      let text = PENDING_TEXT
      try { text = blockText(task) ?? secretGate(task) } catch {}
      if (text === null) continue
      job.tasks.delete(task)
      task.job = null
      // 任务已经被删或被新配置替换时不必再标：它的状态没人看了
      if (tasks.get(task.key) === task) markPending(task, text)
    }
    return job.tasks.size > 0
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
      promise = Promise.resolve(registry.run(job.type, job.config, envOf(job.controller.signal, job.owner, {
        secretBound: job.secretValues.size > 0,
        secretTarget: job.secretTarget,
        browserTarget: job.browserTarget,
        // 浏览器抓取在自己的串行队列里可能再等几分钟，轮到时由它回头问一遍
        permit: () => admit(job)
      })))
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
      if (admit(job)) {
        start(job)
      } else {
        // 等结果的任务全被授权闸门拦下了：这次执行作废，不占名额、不计执行次数
        job.done = true
        job.resolve()
      }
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
    const blockedBy = blockText(task)
    if (blockedBy !== null) {
      markPending(task, blockedBy)
      return null
    }
    task.blocked = false
    const card = cardsById.get(task.cardId)?.card
    if (task.type === 'static') {
      // 不需要抓取，当场出结果，不占并发名额。静态内容会原样显示在卡片上，所以不给它展开密钥
      const t = now()
      settle(task, null, staticValue(renderDeep(task.source.config, scopeOf(card))), t, t)
      return null
    }
    // 密钥写在了不允许的位置（校验会拦住，只有老数据才会走到这里）：不展开、不执行
    if (task.secretError !== null) throw new Error(task.secretError)
    const used = []
    const secret = {}
    if (task.secretKeys.length > 0) {
      const missing = task.secretKeys.find(name => secrets?.has(task.cardId, name) !== true)
      if (missing !== undefined) {
        markMissingSecret(task, missing)
        return null
      }
      const waiting = secretGate(task)
      if (waiting !== null) {
        markPending(task, waiting)
        return null
      }
      for (const name of task.secretKeys) {
        secret[name] = secrets.get(task.cardId, name)
        used.push(secret[name])
      }
      // 密钥刚填好：「待填密钥」不再成立，这次执行出结果之前不留着它（执行慢的话，填密钥的接口会先带着运行态返回）
      if (task.status?.needsSecret !== undefined) task.status = undefined
    }
    // 先只展开参数（授权指纹算的就是这一步的结果），再只展开密钥：真正执行的内容与用户确认过的只差密钥的真实值
    const expanded = expandParams(task.source.config, paramsOf(card))
    const config = task.secretKeys.length > 0 ? expandSecrets(expanded, secret) : expanded
    // 最后一道：密钥的真实值若改变了地址的源（比如值里带着 @ 或 /），请求就不是发往用户确认过的地方了
    if (task.secretKeys.length > 0 && task.secretTarget !== SECRET_LOCAL_TARGET && pinnedOrigin(config?.url) !== task.secretTarget) {
      throw new Error(SECRET_DRIFT_TEXT)
    }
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
      // browserTarget / secretTarget 是闸门刚核对过授权的目标。合并进来的任务配置逐字节相同，目标也就相同
      job = { key, type: task.type, config, owner, tasks: new Set(), secretValues: new Set(), secretTarget: null, browserTarget: task.browserTarget, startedAt: null, deadline: Infinity, controller: null, done: false, promise, resolve }
      queue.push(job)
      queuedByKey.set(key, job)
    }
    for (const value of used) job.secretValues.add(value)
    if (task.secretKeys.length > 0) job.secretTarget = task.secretTarget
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
    healClock(t)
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

  /**
   * 任务按间隔执行时「下一次最晚该在多久之内」：正常是一个间隔，退避中是退避的时长
   * @returns {number | null} 毫秒；不按间隔执行时为 null
   */
  function reachOf (task) {
    if (task.mode !== 'interval' || task.stepMs === null) return null
    const entry = cardsById.get(task.cardId)
    const step = Math.max(task.stepMs, (entry && effectiveStep(task, entry)) ?? 0)
    if (task.failures === 0) return step
    return Math.max(step, Math.min(step * Math.min(2 ** task.failures, BACKOFF_MAX_FACTOR), Math.max(step, BACKOFF_MAX_MS)))
  }

  /**
   * 纠正被系统时钟变化弄乱的排期。
   * 时间被往回拨之后，原先排好的到期时间全都落在「很久以后」，任务会长时间不执行；手动刷新的节流也会一直不放行。
   * 两种迹象任一出现就按当前时间重排：当前时间比上次看到的倒退超过一分钟；或某个间隔任务的到期时间比「现在 + 两倍自身间隔」还晚
   * @param {number} t 当前时间
   */
  function healClock (t) {
    const back = lastSeenAt !== null && t < lastSeenAt - CLOCK_BACK_MS
    lastSeenAt = t
    let fixed = 0
    for (const task of tasks.values()) {
      if (back) {
        if (task.lastManualAt !== null && task.lastManualAt > t) task.lastManualAt = null
        if (task.lastRunAt !== null && task.lastRunAt > t) task.lastRunAt = t
      }
      if (task.job || task.dueAt === null) continue
      if (back) {
        // 固定时刻的任务重新找「现在之后」最近的那个时刻；其余的立即执行一次，之后回到正常节奏
        task.dueAt = task.mode === 'times' && task.lastRunAt !== null ? nextRunAt(task.schedule, { lastRunAt: null, now: t }) : t
        fixed++
        continue
      }
      const reach = reachOf(task)
      if (reach !== null && task.dueAt > t + 2 * reach) {
        task.dueAt = t
        fixed++
      }
    }
    if (back) {
      // 进行中的执行按原来的时长重新计超时，否则兜底超时也跟着推到了「很久以后」
      for (const job of running) {
        const span = job.deadline - job.startedAt
        job.startedAt = t
        job.deadline = t + span
      }
    }
    if (back || fixed > 0) log('scheduler.clock.healed', { back, tasks: fixed })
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
    // 睡眠时长设上限：到点才醒的话，时钟被回拨后要等到「原来的那个时刻」才会发现
    timer = setTimer(tick, Math.min(MAX_SLEEP_MS, Math.max(MIN_WAKE_MS, wake - now())))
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
    const blockedBy = blockText(task)
    if (blockedBy !== null) {
      markPending(task, blockedBy, true)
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
    const params = paramsOf(card)
    const series = []
    for (const source of Array.isArray(card.sources) ? card.sources : []) {
      if (!isPlainObject(source) || typeof source.id !== 'string' || typeof source.type !== 'string') continue
      const key = `${card.id}/${source.id}`
      if (entry.keys.includes(key)) continue
      entry.keys.push(key)
      // 用展开参数后的配置算签名：改了与这个数据源无关的参数，不该让它重新抓取
      const sig = stableStringify([source.type, expandParams(source.config, params), source.schedule, source.history ?? null])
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
        // 签名里含整份展开后的配置，配置不变任务就沿用，所以密钥的用法（用了哪些、发往哪里、合不合规）只需在建任务时算一次。
        // 用法有没有被用户确认不在这里算：每次执行前按卡片当时的内容重算指纹（见 unconfirmedSecret）
        const usage = source.type === 'static' ? { keys: [], target: null, request: null, errors: [] } : secretUsage('source', source.type, source.config, params)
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
          secretKeys: usage.keys,
          secretTarget: usage.target,
          secretError: usage.errors.length > 0 ? usage.errors[0].message : null,
          // 浏览器抓取会打开的站点。和密钥的用法一样只在建任务时算一次（签名里含整份展开后的配置）；有没有被用户确认每次执行前再核对
          browserTarget: source.type === BROWSER_KIND ? browserTarget(source.config, params) : null,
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
   * 删除一张卡片的全部任务。历史采样不在这里清：删除后有几秒的撤销机会，
   * 历史与密钥、授权一样，由卡片变更的后续处理在宽限期过后统一清理（见 hooks.js）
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
   * 手动立即执行。不受定时的最小间隔限制，但仍过授权闸门、仍占并发名额；
   * 同一任务两次手动刷新之间有节流：ai 60 秒、browser 30 秒、其余 2 秒。被节流的不执行也不算失败，
   * 返回值里带 throttle 说明哪些数据源被节流、还要等多久。
   * @param {string} cardId
   * @param {string} [sourceId] 不传则刷新这张卡片的全部数据源
   * @returns {Promise<ReturnType<typeof getRuntime> & { throttle?: { retryAfterSec: number, sources: string[] } }>}
   *   相关执行都结束后的运行态；有数据源被节流时另带 throttle（retryAfterSec 取其中最长的等待，向上取整）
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
    const throttled = []
    let waitMs = 0
    for (const task of targets) {
      if (task.job) {
        jobs.add(task.job)
        continue
      }
      const limit = MANUAL_THROTTLE_BY_TYPE[task.type] ?? MANUAL_THROTTLE_MS
      // 时间差为负说明时钟被回拨过，不能据此一直拦着
      const since = task.lastManualAt === null ? Infinity : t - task.lastManualAt
      if (since >= 0 && since < limit) {
        throttled.push(task.sourceId)
        waitMs = Math.max(waitMs, limit - since)
        continue
      }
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
    const runtime = getRuntime(cardId)
    if (throttled.length > 0) runtime.throttle = { retryAfterSec: Math.max(1, Math.ceil(waitMs / 1000)), sources: throttled }
    return runtime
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
   * 授权状态变化后重新检查一张卡片的数据源：被撤销的回到待授权，刚获授权的立即执行一次。
   * 既管命令、文件、浏览器抓取这类能力本身的授权，也管密钥使用位置的确认
   * @param {string} cardId
   */
  function recheckAuth (cardId) {
    const entry = cardsById.get(cardId)
    if (disposed || !entry) return
    for (const key of entry.keys) {
      const task = tasks.get(key)
      if (!task || task.job) continue
      if (!GATED_SOURCE_TYPES.includes(task.type) && task.type !== BROWSER_KIND && task.secretKeys.length === 0) continue
      const text = blockText(task) ?? secretGate(task)
      if (text !== null) {
        if (!task.blocked || task.status?.error !== text) markPending(task, text)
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
        if (!task || task.secretKeys.length === 0) continue
        // 能力本身还没授权的不动；只是卡在「密钥使用位置待确认」上的要重新过一遍（密钥被清除后应当变成「待填密钥」）
        if (task.blocked && isBlocked(task)) continue
        if (secretKey !== undefined && secretKey !== null && !task.secretKeys.includes(secretKey)) continue
        task.blocked = false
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
   * browser 带着用户的登录态，只有指明一张卡片（cardId）、且用户已在那张卡片上确认过同一个站点时才试跑，否则拒绝（结果带 pending: true）；
   * 放行后同样走它自己的串行队列，浏览器没开时结果带 skipped: true。
   * @param {{ type?: unknown, config?: unknown, params?: unknown, cardId?: unknown }} input
   * @returns {Promise<{ ok: boolean, data?: unknown, error?: string, skipped?: boolean, unavailable?: boolean, pending?: boolean, ms: number }>}
   */
  async function testRun ({ type, config, params, cardId } = {}) {
    const started = now()
    const result = (ok, extra) => ({ ok, ...extra, ms: Math.max(0, now() - started) })
    if (disposed) return result(false, { error: '插件正在卸载' })
    if (typeof type !== 'string' || !registry.has(type)) return result(false, { error: `未知的数据源类型：${String(type)}` })
    if (GATED_SOURCE_TYPES.includes(type)) return result(false, { error: GATED_TEST_TEXT })
    if (type === 'ai') return result(false, { error: AI_TEST_TEXT })
    // 试跑不给密钥：{{secret.x}} 原样保留
    const expanded = expandParams(isPlainObject(config) ? config : {}, isPlainObject(params) ? params : {})
    // 核对过授权的目标，随运行环境交给数据源：它在打开页面之前拿最终地址与之比对
    const pins = {}
    if (type === BROWSER_KIND) {
      // 站点按试跑的这份配置算，授权按卡片的当前内容核对：卡片上确认的是别的站点、或卡片后来换了站点，都不放行
      const target = pinnedOrigin(expanded.url)
      if (target === null) return result(false, { error: BROWSER_TEST_URL_TEXT })
      const confirmed = () => {
        try { return typeof cardId === 'string' && authz?.isAllowed(cardsById.get(cardId)?.card, { kind: BROWSER_KIND, target }) === true } catch { return false }
      }
      if (!confirmed()) return result(false, { error: BROWSER_TEST_TEXT, pending: true })
      pins.browserTarget = target
      // 试跑同样要排浏览器的串行队列：轮到时再问一遍，期间被撤销的站点不打开
      pins.permit = confirmed
    }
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
      let data = cloneJson(await Promise.race([registry.run(type, expanded, envOf(controller.signal, undefined, pins)), timeout])) ?? null
      // CPU 使用率与网络速率靠「和上一次的差值」算：没有卡片在采样时第一次必然是空的，试跑看到空值会以为取不到
      if (type === 'system' && isPlainObject(data) && (data.cpu === null || (isPlainObject(data.net) && data.net.rx === null)) && !controller.signal.aborted) {
        await Promise.race([new Promise(resolve => { pause = setTimer(resolve, SYSTEM_RESAMPLE_MS); pause?.unref?.() }), timeout])
        data = cloneJson(await Promise.race([registry.run(type, expanded, envOf(controller.signal, undefined, pins)), timeout])) ?? null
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
