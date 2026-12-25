/*
 * @Description: 开发期自检：由数据目录里的 dev-selftest.json 触发，在真实宿主里直接跑数据源、调用 AI 工具、发起建卡会话或执行一次动作，并把结果的形状记入 dev.log
 * @Author: Yohann
 * @Date: 2026-12-24 18:30:00
 * @FilePath: /src/host/selftest.js
 */
import fs from 'node:fs'
import path from 'node:path'
import { pinnedOrigin } from '../shared/spec.js'

const TIMEOUT_MS = 20000
// 自带队列与超时的数据源要等得久一些：浏览器抓取连同前后两轮清理、AI 刷新的一个完整回合
const TIMEOUT_BY_TYPE = { browser: 120000, ai: 320000 }

/**
 * 把任意数据压成「形状」：只留键名、类型与数组长度，不把用户的真实内容写进日志
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
export function shapeOf (value, depth = 0) {
  if (value === null) return 'null'
  if (Array.isArray(value)) {
    if (depth >= 3 || value.length === 0) return `array(${value.length})`
    return { [`array(${value.length})`]: shapeOf(value[0], depth + 1) }
  }
  if (typeof value === 'object') {
    if (depth >= 3) return 'object'
    const out = {}
    for (const key of Object.keys(value).slice(0, 24)) out[key] = shapeOf(value[key], depth + 1)
    return out
  }
  if (typeof value === 'number') return Number.isFinite(value) ? `number(${Math.round(value * 100) / 100})` : 'number(NaN)'
  if (typeof value === 'string') return `string(${value.length})`
  return typeof value
}

/**
 * 读取触发文件。格式：{ "nonce": "任意串", "cases": [...] }，用例有这几种：
 *   数据源 { "type": "system", "config": {...}, "repeat": 2, "gapMs": 1500 }
 *     browser 与 ai 也走这里：经注册表直接执行，不过授权闸门、不计 AI 每日次数（任务空间名用固定的 test:probe）
 *     browser 的站点取触发文件里写的那个地址的源（自检没有卡片可核对授权，写触发文件的人就是确认的人）；
 *     抓取后端照常拿它核对「打开前的地址」与「打开后的落点」，地址的源确定不了就不执行
 *   AI 工具 { "op": "tool", "name": "magic_cards_list", "args": {} }
 *   建卡会话 { "op": "session", "input": { "kind": "create", "prompt": "…" } }
 *     input 里可以带 model: { provider, id, effort? }，结果里会多记 modelApplied 与 modelNote
 *   模型列表 { "op": "models" }
 *     把当前可选的模型原样记下来（供应商、模型 id、显示名、强度档位都不是用户内容），用来在真实宿主里确认目录读得到
 *   动作 { "op": "action", "action": { "type": "notify", "title": "…" }, "data": { "main": {...} } }
 *     绕过授权直接执行一次，只用来在真实宿主里验证系统通知、Webhook 等。触发文件在用户自己的数据目录里，写得了它的人本来就能执行任意命令
 * 同一个 nonce 只跑一次：跑完把 nonce 记到同目录的 dev-selftest.done，热加载不会反复执行
 * @param {string} dataDir
 * @returns {{ nonce: string, cases: any[] } | null}
 */
function readPlan (dataDir) {
  try {
    const plan = JSON.parse(fs.readFileSync(path.join(dataDir, 'dev-selftest.json'), 'utf8'))
    if (!plan || typeof plan.nonce !== 'string' || !Array.isArray(plan.cases)) return null
    let done = ''
    try { done = fs.readFileSync(path.join(dataDir, 'dev-selftest.done'), 'utf8').trim() } catch {}
    if (done === plan.nonce) return null
    return plan
  } catch {
    return null
  }
}

/**
 * 有新的触发文件就跑一遍自检，没有就什么都不做
 * @param {{ registry: { run: Function }, devlog: { write: Function }, ctx: any, paths: { dataDir: string }, services?: Record<string, unknown>, tools?: () => Array<{ name: string, execute: Function }>, sessions?: () => { launchCardSession: Function } | null, actions?: () => { run: Function } | null, models?: () => { listModels: Function } | null }} deps
 *   tools、sessions、actions、models 是取值函数：这几样装配得比自检晚，用到时才取；services 原样并入数据源的运行环境（浏览器抓取后端、AI 刷新执行器）
 * @returns {() => void} 清理函数：中止还没跑完的用例
 */
export function startSelfTest ({ registry, devlog, ctx, paths, services, tools, sessions, actions, secrets, models }) {
  const plan = readPlan(paths.dataDir)
  if (!plan) return () => {}
  const controller = new AbortController()
  const sleep = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.() })
  const errorText = err => String(err?.message ?? err).slice(0, 300)

  /** 调用一个 AI 工具的执行体。结果只记形状；ok 是布尔值，不含用户内容，原样记下方便一眼看出成败 */
  async function runTool (item, signal) {
    const startedAt = Date.now()
    const base = { op: 'tool', name: item.name ?? null, label: item.label ?? null }
    try {
      const tool = (tools?.() ?? []).find(def => def.name === item.name)
      if (!tool) throw new Error(`没有这个工具：${String(item.name)}`)
      const result = await tool.execute(item.args ?? {}, { signal })
      devlog.write('selftest.case', { ...base, ok: result?.ok === true, ms: Date.now() - startedAt, shape: shapeOf(result) })
    } catch (err) {
      devlog.write('selftest.case', { ...base, ok: false, ms: Date.now() - startedAt, error: errorText(err) })
    }
  }

  /**
   * 密钥存取走一个来回：写入一个随机探测值、读回比对、删除。
   * 真实宿主的凭据服务能不能写只有这样才能确认；探测值是随机串，不涉及用户的任何密钥
   */
  async function runSecret (item) {
    const startedAt = Date.now()
    const base = { op: 'secret', label: item.label ?? null }
    try {
      const store = secrets?.()
      if (!store) throw new Error('密钥功能未启用')
      const probe = `selftest-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
      await store.set('selftest', 'probe', probe)
      const afterSet = store.has('selftest', 'probe') === true && store.get('selftest', 'probe') === probe
      await store.removeCard('selftest')
      const afterRemove = store.has('selftest', 'probe') === false
      devlog.write('selftest.case', { ...base, ok: afterSet && afterRemove, ms: Date.now() - startedAt, backend: store.backend(), afterSet, afterRemove })
    } catch (err) {
      devlog.write('selftest.case', { ...base, ok: false, ms: Date.now() - startedAt, error: errorText(err) })
    }
  }

  /** 发起一次建卡 / 改卡会话。会话 id、是否发出、失败原因都不是用户内容，原样记录；草稿只记长度 */
  async function runSession (item) {
    const startedAt = Date.now()
    const base = { op: 'session', label: item.label ?? null }
    try {
      const launcher = sessions?.()
      if (!launcher) throw new Error('会话功能未启用')
      const result = await launcher.launchCardSession(item.input ?? {})
      const entry = {
        ...base,
        ok: result.sent === true,
        ms: Date.now() - startedAt,
        sessionId: result.sessionId,
        sent: result.sent,
        reason: result.reason ?? null,
        workspaceId: result.workspaceId ?? null,
        cwd: result.cwd,
        draftChars: typeof result.draft === 'string' ? result.draft.length : 0
      }
      // 带了模型的用例：有没有指定上、没指定上的原因，正是自检要看的东西
      if (typeof result.modelApplied === 'boolean') {
        entry.modelApplied = result.modelApplied
        entry.modelNote = result.modelNote ?? null
      }
      devlog.write('selftest.case', entry)
    } catch (err) {
      devlog.write('selftest.case', { ...base, ok: false, ms: Date.now() - startedAt, error: errorText(err) })
    }
  }

  /** 读一次模型列表（不走缓存）。列表原样记录，最多 80 条：它们是 DSH 里配置的模型，不是用户内容 */
  async function runModels (item) {
    const startedAt = Date.now()
    const base = { op: 'models', label: item.label ?? null }
    try {
      const catalog = models?.()
      if (!catalog) throw new Error('模型列表功能未启用')
      const result = await catalog.listModels({ fresh: true })
      const list = Array.isArray(result.list) ? result.list : []
      devlog.write('selftest.case', {
        ...base,
        ok: result.available === true,
        ms: Date.now() - startedAt,
        available: result.available === true,
        reason: result.reason ?? null,
        current: result.current ?? null,
        count: list.length,
        list: list.slice(0, 80).map(model => ({
          provider: model.provider,
          providerLabel: model.providerLabel,
          id: model.id,
          label: model.label,
          efforts: model.efforts.map(effort => `${effort.id}:${effort.label}`),
          defaultEffort: model.defaultEffort
        }))
      })
    } catch (err) {
      devlog.write('selftest.case', { ...base, ok: false, ms: Date.now() - startedAt, error: errorText(err) })
    }
  }

  /**
   * 绕过授权执行一次动作。结果只记形状；ok、是否待授权不含用户内容，原样记下。
   * notify 动作另外原样记下系统通知的发送结果：它只有成败与系统给的报错，正是自检要看的东西
   */
  async function runAction (item) {
    const startedAt = Date.now()
    const type = item.action?.type ?? null
    const base = { op: 'action', type, label: item.label ?? null }
    try {
      const runner = actions?.()
      if (!runner) throw new Error('动作功能未启用')
      const card = { id: 'selftest', title: '开发期自检', params: { schema: [], values: {} } }
      const result = await runner.run(card, item.action, { trigger: 'test', where: 'selftest', data: item.data ?? {}, bypassAuth: true })
      // 页面端动作（detail、link）没有 ok，拿到指令就算成功
      const entry = { ...base, ok: result?.ok === true || Boolean(result?.client), ms: Date.now() - startedAt, shape: shapeOf(result) }
      if (type === 'notify' && result?.desktop !== undefined) entry.desktop = result.desktop
      // 失败原因与数据源用例一样原样记下（截短）：没有它就看不出是哪里没通
      if (result?.ok !== true && !result?.client) entry.error = errorText(result?.message)
      devlog.write('selftest.case', entry)
    } catch (err) {
      devlog.write('selftest.case', { ...base, ok: false, ms: Date.now() - startedAt, error: errorText(err) })
    }
  }

  ;(async () => {
    try { fs.writeFileSync(path.join(paths.dataDir, 'dev-selftest.done'), plan.nonce, 'utf8') } catch {}
    // 让出一轮：入口里靠可选服务挂载的部分（工具注册等）可能比自检晚一拍就绪
    await sleep(10)
    if (controller.signal.aborted) return
    devlog.write('selftest.start', { nonce: plan.nonce, cases: plan.cases.length })
    for (const item of plan.cases.slice(0, 30)) {
      if (controller.signal.aborted) return
      if (item?.op === 'tool') {
        await runTool(item, AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_MS)]))
        continue
      }
      if (item?.op === 'session') {
        await runSession(item)
        continue
      }
      if (item?.op === 'models') {
        await runModels(item)
        continue
      }
      if (item?.op === 'action') {
        await runAction(item)
        continue
      }
      if (item?.op === 'secret') {
        await runSecret(item)
        continue
      }
      const repeat = Math.min(Math.max(Number(item?.repeat) || 1, 1), 5)
      for (let round = 1; round <= repeat; round++) {
        if (controller.signal.aborted) return
        const startedAt = Date.now()
        const timeout = AbortSignal.timeout(TIMEOUT_BY_TYPE[item?.type] ?? TIMEOUT_MS)
        const signal = AbortSignal.any([controller.signal, timeout])
        try {
          const env = { ...services, signal, devlog, ctx, paths }
          // 抓取后端要求调用方显式交代站点，不会自己从地址里推
          if (item.type === 'browser') env.browserTarget = pinnedOrigin(item.config?.url)
          const data = await registry.run(item.type, item.config ?? {}, env)
          devlog.write('selftest.case', { type: item.type, label: item.label ?? null, round, ok: true, ms: Date.now() - startedAt, shape: shapeOf(data) })
        } catch (err) {
          const entry = { type: item.type, label: item.label ?? null, round, ok: false, ms: Date.now() - startedAt, error: String(err?.message ?? err).slice(0, 300) }
          // 被跳过（浏览器没开、排队已满）与不可用（没装浏览器、没有模型）单独标出，和真正的失败区分开
          if (err?.skipped === true) entry.skipped = true
          if (err?.unavailable === true) entry.unavailable = true
          devlog.write('selftest.case', entry)
        }
        if (round < repeat) await sleep(Math.min(Number(item?.gapMs) || 1000, 5000))
      }
    }
    devlog.write('selftest.done', { nonce: plan.nonce })
  })().catch(err => { try { devlog.write('selftest.failed', { message: String(err?.message ?? err) }) } catch {} })
  return () => controller.abort()
}
