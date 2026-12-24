/*
 * @Description: 动作注册表与统一执行入口：模板展开、授权闸门、密钥检查、规则触发的防风暴、结果脱敏与运行记录。点击事件、告警规则、手动试跑共用
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/actions/index.js
 */
import { renderDeep } from '../../shared/template.js'
import { deepEqual, isPlainObject } from '../../shared/util.js'
import { GATED_ACTION_TYPES, locate } from '../authz.js'
import { scrubDeep, scrubText, secretRefs, SMTP_PASSWORD } from '../secrets.js'
import command from './command.js'
import detail from './detail.js'
import email from './email.js'
import link from './link.js'
import notify from './notify.js'
import session from './session.js'
import { untrustedRoots } from './util.js'
import webhook from './webhook.js'

/** 内置动作，顺序即能力清单里的顺序。新增类型只需加一个模块并在这里登记 */
export const BUILTIN_ACTIONS = [detail, link, session, notify, webhook, email, command]
export const ACTION_TRIGGERS = Object.freeze(['click', 'rule', 'test'])
/** 规则触发的动作每分钟最多执行这么多次，超出的丢弃 */
export const STORM_LIMIT = 30
export const STORM_WINDOW_MS = 60000

const PENDING_TEXT = '这项能力还没有授权，请先在看板上确认'
const STORM_TITLE = '触发过于频繁，已暂停一分钟'
const ERROR_MAX = 500

/**
 * 创建动作执行器
 * @param {{
 *   authz?: { isAllowed: (card: unknown, item: { kind: string, where: string }) => boolean },
 *   secrets?: { has: Function, get: Function, values: Function },
 *   notify?: { push: Function },
 *   settings?: { get: Function, consumeAi: () => boolean },
 *   mailer?: { send: Function },
 *   sessions?: () => { launchCardSession: Function } | null,
 *   runs?: { recordAction: Function },
 *   exec?: Function,
 *   devlog?: { write: Function },
 *   now?: () => number,
 *   modules?: Array<{ type: string, run: Function, client?: boolean, describe?: object }>
 * }} [deps] sessions 是取值函数：会话发起器装配得比执行器晚；modules 缺省为内置动作，测试可传入桩
 */
export function createActionRunner ({ authz, secrets, notify, settings, mailer, sessions, runs, exec, devlog, now = Date.now, modules = BUILTIN_ACTIONS } = {}) {
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  /** @type {Map<string, { type: string, run: Function, client?: boolean, describe?: object }>} */
  const byType = new Map()
  for (const mod of modules) {
    if (!mod || typeof mod.type !== 'string' || typeof mod.run !== 'function') throw new Error('动作模块必须有 type 与 run')
    if (byType.has(mod.type)) throw new Error(`动作类型 ${mod.type} 重复注册`)
    byType.set(mod.type, mod)
  }
  const deps = { notify, settings, mailer, sessions, exec }
  /** @type {Set<AbortController>} 进行中的执行，卸载时一并取消 */
  const inflight = new Set()
  let stamps = []
  let pausedUntil = 0
  let disposed = false

  /**
   * 防风暴：规则触发的动作一分钟内最多执行 STORM_LIMIT 次。
   * 一旦超出就整整暂停一分钟并只发一条通知——否则一条写错的规则（冷却为 0、条件恒真）会刷屏、打爆 Webhook
   * @returns {boolean} 这一次是否要丢弃
   */
  function stormBlocked () {
    const t = now()
    if (t < pausedUntil) return true
    stamps = stamps.filter(at => t - at < STORM_WINDOW_MS)
    if (stamps.length >= STORM_LIMIT) {
      pausedUntil = t + STORM_WINDOW_MS
      stamps = []
      log('actions.storm', { limit: STORM_LIMIT })
      try {
        notify?.push({ title: STORM_TITLE, body: `一分钟内由告警规则触发的动作超过 ${STORM_LIMIT} 次，超出的已丢弃。请检查规则的条件与冷却时间。`, level: 'warn' })
      } catch {}
      return true
    }
    stamps.push(t)
    return false
  }

  /**
   * 执行一个动作。永不抛错：失败原因就是结果的一部分。
   * @param {any} card 动作所属的卡片
   * @param {any} action 规格里的动作对象（未展开模板）
   * @param {{ trigger?: 'click' | 'rule' | 'test', ruleId?: string, where?: string, data?: Record<string, unknown>, bypassAuth?: boolean }} [options]
   *   where 为动作在卡片里的定位，授权按它核对；data 为各数据源的当前数据；bypassAuth 只给开发期自检用
   * @returns {Promise<{ client: object } | { ok: boolean, message: string, pending?: boolean, skipped?: boolean }>}
   *   页面端动作（detail、link）返回 { client }；宿主端动作返回 { ok, message }，各类型另带自己的附加字段
   */
  async function run (card, action, { trigger = 'click', ruleId, where = '', data, bypassAuth = false } = {}) {
    const type = isPlainObject(action) ? action.type : undefined
    const base = { cardId: isPlainObject(card) ? card.id : '', trigger, ruleId, where, type: String(type ?? '') }
    /** 记入运行记录并返回。附加字段（响应体、命令输出）只返回给调用方，不进记录 */
    const finish = result => {
      try { runs?.recordAction({ ...base, ok: result.ok === true, pending: result.pending, skipped: result.skipped, message: result.message }) } catch {}
      return result
    }
    if (disposed) return { ok: false, message: '插件正在卸载' }
    if (!isPlainObject(card) || typeof card.id !== 'string') return { ok: false, message: '卡片不存在' }
    const mod = byType.get(type)
    if (!mod) return finish({ ok: false, message: `未知的动作类型：${String(type)}` })

    const params = isPlainObject(card.params?.values) ? card.params.values : {}
    const sourceData = isPlainObject(data) ? data : {}
    const keys = secretRefs(action)
    const secret = {}
    for (const key of keys) secret[key] = secrets?.get(card.id, key)
    // 抹掉结果里的密钥值：这张卡片的全部密钥，加上 SMTP 密码
    const hidden = [...(secrets?.values(card.id) ?? []), secrets?.get(null, SMTP_PASSWORD)].filter(Boolean)
    // card 放在最前：万一有数据源也叫 card，以数据为准，与页面端渲染视图时一致
    const fullScope = { card: { id: card.id, title: card.title ?? '' }, ...sourceData, params, secret }
    const trustedScope = { params, secret }
    const env = {
      action,
      card,
      trigger,
      ruleId,
      data: sourceData,
      deps,
      full: value => renderDeep(value, fullScope),
      trusted: value => renderDeep(value, trustedScope),
      requireTrusted: (value, label) => {
        const texts = Array.isArray(value) ? value : [value]
        const bad = texts.flatMap(untrustedRoots)[0]
        if (bad !== undefined) throw new Error(`${label}只能写死或引用参数（{{params.x}}），不能引用 {{${bad}.…}}：它决定了执行什么、发给谁，必须与授权时看到的内容一致`)
        return renderDeep(value, trustedScope)
      }
    }

    if (mod.client) {
      // 页面端动作没人在场就没有意义：规则触发时直接忽略，不记录，也不占防风暴的名额
      if (trigger === 'rule') return { ok: true, skipped: true, message: '页面端动作由规则触发时忽略' }
      try {
        return await mod.run(env)
      } catch (err) {
        return { ok: false, message: String(err?.message || err).slice(0, ERROR_MAX) }
      }
    }

    if (GATED_ACTION_TYPES.includes(type) && !bypassAuth) {
      let allowed = false
      try {
        // 授权是按「卡片在 where 这个位置上的内容」核对的，所以要执行的必须就是那个位置上的动作：
        // 不然调用方拿着一处已授权的定位、递进来另一个动作，就绕过去了
        const located = locate(card, where)
        const same = located?.scope === 'action' && deepEqual(located.action, action)
        allowed = same && authz?.isAllowed(card, { kind: type, where }) === true
      } catch {}
      if (!allowed) return finish({ ok: false, pending: true, message: PENDING_TEXT })
    }
    const missing = keys.find(key => typeof secret[key] !== 'string' || secret[key] === '')
    if (missing !== undefined) return finish({ ok: false, message: `密钥「${missing}」未设置` })
    // 防风暴放在两道检查之后：只有真的要执行的才占名额，待授权的动作被反复触发不该引发「已暂停」
    if (trigger === 'rule' && stormBlocked()) return finish({ ok: false, skipped: true, message: '触发过于频繁，本次已丢弃' })

    const controller = new AbortController()
    inflight.add(controller)
    try {
      const result = await mod.run({ ...env, signal: controller.signal })
      const clean = scrubDeep(isPlainObject(result) ? result : { ok: false, message: '动作没有返回结果' }, hidden)
      return finish({ ...clean, ok: clean.ok === true, message: String(clean.message ?? '') })
    } catch (err) {
      return finish({ ok: false, message: scrubText(String(err?.message || err).slice(0, ERROR_MAX), hidden) })
    } finally {
      inflight.delete(controller)
    }
  }

  /** 取消进行中的执行（插件卸载时调用） */
  function dispose () {
    disposed = true
    for (const controller of inflight) { try { controller.abort() } catch {} }
    inflight.clear()
  }

  return {
    run,
    has: type => byType.has(type),
    list: () => [...byType.values()].map(mod => ({ type: mod.type, client: mod.client === true, describe: mod.describe ?? {} })),
    dispose
  }
}
