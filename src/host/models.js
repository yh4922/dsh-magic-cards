/*
 * @Description: 模型目录与按会话指定模型：列出 DSH 里当前可用于对话的模型及各自的思考强度档位（短时缓存），校验页面选中的模型，并把它记到刚建好的会话上（只动这一个会话，不改用户的全局默认模型）
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /src/host/models.js
 */
import { isPlainObject } from '../shared/util.js'
import { cardError, ERR } from './cards.js'

/** 模型列表的缓存时长：对话框一开一关会连着请求好几次，没必要每次都让宿主把各家供应商问一遍 */
export const MODELS_TTL_MS = 30000
/** 读取模型列表最多等这么久：某个供应商的接口卡住时，对话框不能一直转圈 */
export const MODELS_TIMEOUT_MS = 8000
/** 给会话指定模型最多等这么久：等不到就按默认模型发起，不拖住建卡 */
export const APPLY_TIMEOUT_MS = 8000
/** 列表条数与文字长度的上限：只是防御，正常的目录远到不了 */
export const MODELS_MAX = 500
const EFFORTS_MAX = 20
const TEXT_MAX = 200
const ERROR_MAX = 300

export const TEXT_NO_CATALOG = '当前 DSH 未提供模型目录服务'
export const TEXT_NO_MODELS = 'DSH 里还没有可用的模型，请先配置模型'
export const TEXT_UNSUPPORTED = '当前 DSH 版本不支持为插件发起的会话指定模型，将使用默认模型'
export const TEXT_CATALOG_DOWN = '读不到 DSH 的模型列表，无法确认所选模型，将使用默认模型'

const messageOf = err => String(err?.message ?? err).slice(0, ERROR_MAX)

/** 宿主给的名称可能是字符串，也可能是按语言分的对象（至少有 en）；取不到时用兜底值 */
function labelOf (value, fallback) {
  if (typeof value === 'string' && value.trim() !== '') return value.trim().slice(0, TEXT_MAX)
  if (isPlainObject(value)) {
    for (const key of ['en', ...Object.keys(value)]) {
      if (typeof value[key] === 'string' && value[key].trim() !== '') return value[key].trim().slice(0, TEXT_MAX)
    }
  }
  return fallback
}

const idOf = value => (typeof value === 'string' && value !== '' && value.length <= TEXT_MAX ? value : '')

/** 一个模型的思考强度档位；没有档位（模型不支持调节）时为空 */
function effortsOf (reasoning) {
  const seen = new Set()
  const efforts = []
  for (const item of Array.isArray(reasoning?.efforts) ? reasoning.efforts : []) {
    const id = idOf(item?.id)
    if (!id || seen.has(id) || efforts.length >= EFFORTS_MAX) continue
    seen.add(id)
    efforts.push({ id, label: labelOf(item?.name, id) })
  }
  const preferred = idOf(reasoning?.defaultEffort)
  return { efforts, defaultEffort: preferred && seen.has(preferred) ? preferred : null }
}

/**
 * 把宿主的模型目录整理成给页面的结构（纯函数）。形状不对的条目直接丢掉，不让一条坏数据拖垮整个列表
 * @param {unknown} catalog modelController.catalog() 的结果：{ default: { provider, model, reasoningEffort? }, groups: [{ id, name, models: [{ id, name, reasoning?: { efforts: [{ id, name }], defaultEffort? } }] }] }
 * @returns {{ current: { provider: string, model: string, effort: string | null } | null, list: Array<{ provider: string, providerLabel: string, id: string, label: string, efforts: Array<{ id: string, label: string }>, defaultEffort: string | null }> }}
 */
export function normalizeCatalog (catalog) {
  const list = []
  const seen = new Set()
  for (const group of Array.isArray(catalog?.groups) ? catalog.groups : []) {
    const provider = idOf(group?.id)
    if (!provider) continue
    const providerLabel = labelOf(group.name, provider)
    for (const model of Array.isArray(group.models) ? group.models : []) {
      const id = idOf(model?.id)
      // 同一个供应商下 id 相同的只留第一条：页面按「供应商 + id」认模型
      const key = JSON.stringify([provider, id])
      if (!id || seen.has(key) || list.length >= MODELS_MAX) continue
      seen.add(key)
      list.push({ provider, providerLabel, id, label: labelOf(model.name, id), ...effortsOf(model.reasoning) })
    }
  }
  const provider = idOf(catalog?.default?.provider)
  const model = idOf(catalog?.default?.model)
  const current = provider && model ? { provider, model, effort: idOf(catalog.default.reasoningEffort) || null } : null
  return { current, list }
}

/**
 * 校验页面交来的模型选择的形状（不查目录）
 * @param {unknown} value { provider, id, effort? }
 * @returns {{ provider: string, id: string, effort: string | null } | null} 没给（undefined / null）时为 null
 * @throws 形状不对抛 1400
 */
export function parseModelInput (value) {
  if (value === undefined || value === null) return null
  if (!isPlainObject(value)) throw cardError(ERR.BAD_REQUEST, 'model 必须是 { provider, id, effort? } 对象')
  if (!idOf(value.provider)) throw cardError(ERR.BAD_REQUEST, 'model.provider 必须是非空字符串')
  if (!idOf(value.id)) throw cardError(ERR.BAD_REQUEST, 'model.id 必须是非空字符串')
  if (value.effort !== undefined && value.effort !== null && !idOf(value.effort)) throw cardError(ERR.BAD_REQUEST, 'model.effort 必须是非空字符串')
  return { provider: value.provider, id: value.id, effort: value.effort ?? null }
}

/**
 * 给一个可能不返回的操作加上时限
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} message 超时时的报错
 * @returns {Promise<T>}
 */
function withTimeout (promise, ms, message) {
  let timer = null
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
    timer.unref?.()
  })
  return Promise.race([promise, timeout]).finally(() => { if (timer !== null) clearTimeout(timer) })
}

/**
 * 创建模型目录
 * @param {{ ctx?: any, devlog?: { write: Function }, now?: () => number, ttlMs?: number, timeoutMs?: number, applyTimeoutMs?: number }} [options]
 *   ctx 用来按需取宿主的可选服务（modelController、llm、agentDefaultModel、sessionController、agents），哪个都可以没有
 */
export function createModelCatalog ({ ctx, devlog, now = Date.now, ttlMs = MODELS_TTL_MS, timeoutMs = MODELS_TIMEOUT_MS, applyTimeoutMs = APPLY_TIMEOUT_MS } = {}) {
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  const service = name => { try { return ctx?.get?.(name) ?? undefined } catch { return undefined } }
  /** @type {{ at: number, value: object } | null} 上一次成功读到的列表 */
  let cache = null
  /** @type {Promise<object> | null} 正在进行的那次读取：同时来的请求共用它 */
  let pending = null

  /**
   * 向宿主要一份原始目录。优先用 modelController.catalog()（宿主自己的模型选择器用的就是它）；
   * 没有这个服务的版本退回用 llm 注册表现拼一份，结构相同
   * @returns {Promise<object | null>} 两条路都没有时为 null
   */
  async function readCatalog () {
    const controller = service('modelController')
    if (controller && typeof controller.catalog === 'function') return controller.catalog()
    const llm = service('llm')
    if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return null
    let fallback
    try { fallback = service('agentDefaultModel')?.currentSelection?.() } catch {}
    const groups = []
    for (const provider of await llm.listProviders()) {
      // 一家供应商读不出来（没填密钥、接口不通）不影响其余几家
      try {
        const models = []
        for (const model of await llm.listModels(provider.id)) {
          let reasoning
          try { reasoning = (await llm.resolveModelInfo?.(provider.id, model.id))?.reasoning } catch {}
          models.push({ id: model.id, name: model.name, reasoning })
        }
        if (models.length > 0) groups.push({ id: provider.id, name: provider.name, models })
      } catch {}
    }
    return { default: fallback, groups }
  }

  /**
   * 当前可选的模型。任何失败都不抛：available 为 false，reason 说明原因
   * @param {{ fresh?: boolean }} [options] fresh 为真时不用缓存
   * @returns {Promise<{ available: boolean, reason?: string, current: { provider: string, model: string, effort: string | null } | null, list: Array<{ provider: string, providerLabel: string, id: string, label: string, efforts: Array<{ id: string, label: string }>, defaultEffort: string | null }> }>}
   */
  async function listModels ({ fresh = false } = {}) {
    if (!fresh && cache && now() - cache.at < ttlMs) return cache.value
    if (pending) return pending
    const reading = (async () => {
      try {
        const catalog = await withTimeout(Promise.resolve().then(readCatalog), timeoutMs, '读取超时')
        if (catalog === null) return { available: false, reason: TEXT_NO_CATALOG, current: null, list: [] }
        const { current, list } = normalizeCatalog(catalog)
        if (list.length === 0) return { available: false, reason: TEXT_NO_MODELS, current, list }
        const value = { available: true, current, list }
        // 只缓存读到了模型的结果：失败多半是暂时的，下次打开对话框应该再试
        cache = { at: now(), value }
        return value
      } catch (err) {
        log('models.list.failed', { message: messageOf(err) })
        return { available: false, reason: `读取模型列表失败：${messageOf(err)}`, current: null, list: [] }
      }
    })()
    pending = reading
    try {
      return await reading
    } finally {
      if (pending === reading) pending = null
    }
  }

  /**
   * 确认页面选的模型确实在当前的列表里，并把它换成要交给宿主的选择。
   * 缓存里找不到时重新读一次再下结论：用户可能刚在 DSH 里加了这个模型
   * @param {{ provider: string, id: string, effort: string | null }} model parseModelInput 的结果
   * @returns {Promise<{ ok: true, selection: { provider: string, model: string, reasoningEffort?: string } } | { ok: false, note: string }>}
   *   ok 为 false 表示目录读不到、没法确认（此时照常建卡，只是不指定模型）
   * @throws 目录读到了但里面没有这个模型，或强度档位不属于这个模型，抛 1400
   */
  async function resolveSelection (model) {
    const find = result => result.list.find(item => item.provider === model.provider && item.id === model.id)
    let result = await listModels()
    if (result.available && !find(result)) result = await listModels({ fresh: true })
    if (!result.available) return { ok: false, note: result.reason ? `${TEXT_CATALOG_DOWN}（${result.reason}）` : TEXT_CATALOG_DOWN }
    const entry = find(result)
    if (!entry) throw cardError(ERR.BAD_REQUEST, `所选模型不在 DSH 当前可用的模型里：${model.provider} / ${model.id}`)
    if (model.effort !== null && !entry.efforts.some(item => item.id === model.effort)) {
      throw cardError(ERR.BAD_REQUEST, `模型 ${entry.label} 没有这个思考强度档位：${model.effort}`)
    }
    const selection = { provider: entry.provider, model: entry.id }
    if (model.effort !== null) selection.reasoningEffort = model.effort
    return { ok: true, selection }
  }

  /**
   * 把模型记到一个刚建好的会话上：取到这个会话的 Agent，调用 agent.model.select()。
   * 这只往这一个会话里写一条模型选择，下一步模型请求开始生效；不走 sessionController.selectModel——
   * 那个接口会顺手把这次选择存成用户的全局默认模型，那是用户在自己的输入框旁切换模型时才该有的效果。
   * 任何一步做不到都不抛：返回 applied: false 与原因，由调用方照常发起会话
   * @param {string} sessionId
   * @param {{ provider: string, model: string, reasoningEffort?: string }} selection resolveSelection 给出的选择
   * @returns {Promise<{ applied: boolean, note?: string }>}
   */
  async function applyToSession (sessionId, selection) {
    const outcome = await withTimeout((async () => {
      let agent
      const controller = service('sessionController')
      if (controller && typeof controller.resolveAgent === 'function') {
        const resolved = await controller.resolveAgent(sessionId)
        if (resolved?.error) return { applied: false, note: `取不到会话的 Agent：${messageOf(resolved.error)}` }
        agent = resolved?.agent
      }
      // 老一些的宿主没有 resolveAgent：会话刚建好，它的 Agent 还活着，直接从登记表里取
      agent ??= service('agents')?.get?.(sessionId)
      const model = agent?.model
      if (!model || typeof model.select !== 'function') return { applied: false, note: TEXT_UNSUPPORTED }
      // 宿主自己切换模型前也做这一步：让适配器确认这条路由与强度档位它认，不认的在这里报错，而不是等到第一次请求才失败
      const llm = service('llm')
      if (llm && typeof llm.resolveCallConfig === 'function') await llm.resolveCallConfig({ ...selection })
      // select 可能是异步的：等它落定再下结论。不等的话，它稍后拒绝时这里已经报了「已指定」，那个拒绝还成了没人接的异常；
      // 同步返回（含返回 undefined）的宿主照常，await 对普通值没有影响
      await model.select({ ...selection })
      // select 不抛、不拒绝就是写进会话了。读回来的值只记进日志供排查，不拿它改结论：
      // 宿主若是稍后才把这次选择折算进「当前模型」，这里读到旧值并不代表没选上
      let readBack = null
      try {
        const current = typeof model.current === 'function' ? model.current() : null
        if (current) readBack = { provider: current.provider ?? null, model: current.model ?? null, effort: current.reasoningEffort ?? null }
      } catch {}
      return { applied: true, readBack }
    })(), applyTimeoutMs, '宿主没有在时限内响应').catch(err => ({ applied: false, note: `指定模型失败：${messageOf(err)}` }))
    const { readBack = null, ...result } = outcome
    log('session.model', { sessionId, provider: selection.provider, model: selection.model, effort: selection.reasoningEffort ?? null, applied: result.applied, note: result.note ?? null, readBack })
    return result
  }

  return { listModels, resolveSelection, applyToSession, invalidate: () => { cache = null } }
}
