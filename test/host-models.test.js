/*
 * @Description: 模型目录测试：宿主目录的整理、列表的读取与缓存与降级、页面所选模型的校验、把模型记到会话上的各种情况（只动这一个会话，不碰全局默认）、GET /models 接口与自检用例
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /test/host-models.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test } from 'node:test'
import { API_BASE } from '../src/host/meta.js'
import { createModelCatalog, MODELS_MAX, MODELS_TTL_MS, normalizeCatalog, parseModelInput, TEXT_CATALOG_DOWN, TEXT_NO_CATALOG, TEXT_NO_MODELS, TEXT_UNSUPPORTED } from '../src/host/models.js'
import { createApiDispatcher } from '../src/host/routes.js'
import { startSelfTest } from '../src/host/selftest.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-models-'))
after(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })

/** 与真实宿主 modelController.catalog() 同形的目录 */
const CATALOG = Object.freeze({
  default: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' },
  routableProviders: ['deepseek', 'openai'],
  groups: [
    {
      id: 'deepseek',
      name: 'DeepSeek',
      models: [
        { id: 'deepseek-chat', name: 'DeepSeek V4', reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高', description: '想得久一些' }], defaultEffort: 'high' } },
        { id: 'deepseek-lite', name: 'DeepSeek Lite' }
      ]
    },
    { id: 'openai', name: 'OpenAI 兼容', models: [{ id: 'gpt/x:1', name: 'GPT X', reasoning: { efforts: [{ id: 'minimal', name: 'Minimal' }, { id: 'medium', name: 'Medium' }] } }] }
  ],
  failures: [{ id: 'broken', name: '坏掉的供应商', message: '密钥无效' }]
})

const LIST = [
  { provider: 'deepseek', providerLabel: 'DeepSeek', id: 'deepseek-chat', label: 'DeepSeek V4', efforts: [{ id: 'low', label: '低' }, { id: 'high', label: '高' }], defaultEffort: 'high' },
  { provider: 'deepseek', providerLabel: 'DeepSeek', id: 'deepseek-lite', label: 'DeepSeek Lite', efforts: [], defaultEffort: null },
  { provider: 'openai', providerLabel: 'OpenAI 兼容', id: 'gpt/x:1', label: 'GPT X', efforts: [{ id: 'minimal', label: 'Minimal' }, { id: 'medium', label: 'Medium' }], defaultEffort: null }
]

/** 记录事件的 devlog */
function fakeLog () {
  const events = []
  return { events, write: (event, data) => { events.push({ event, data }); return true } }
}

/** 只提供指定服务的上下文 */
const ctxOf = services => ({ get: name => services[name] })

/**
 * 伪造会话相关的宿主服务，calls 记下每一次调用。
 * agent 为 null 表示会话没有 Agent；selectModel 与 saveSelection 只是为了证明它们没被调用
 */
function fakeSessionServices ({ agent, resolveError, resolveCallConfig, withResolveAgent = true } = {}) {
  const calls = []
  const selected = []
  const live = agent === undefined
    ? {
        id: 's_1',
        model: {
          select: selection => { calls.push(['model.select', selection]); selected.push(selection) },
          current: () => { calls.push(['model.current']); return selected.at(-1) }
        }
      }
    : agent
  const services = {
    sessionController: {
      selectModel: async request => { calls.push(['selectModel', request]); return { selected: request } },
      ...(withResolveAgent
        ? { resolveAgent: async id => { calls.push(['resolveAgent', id]); return resolveError ? { error: resolveError } : { agent: live } } }
        : {})
    },
    agents: { get: id => { calls.push(['agents.get', id]); return live ?? undefined } },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }), saveSelection: async next => { calls.push(['saveSelection', next]) } },
    llm: { resolveCallConfig: async config => { calls.push(['resolveCallConfig', config]); if (resolveCallConfig) return resolveCallConfig(config); return config } },
    modelController: { catalog: async () => CATALOG }
  }
  return { calls, services, ctx: ctxOf(services), selected }
}

test('normalizeCatalog：按供应商展开成一张表，带上强度档位与默认档位；形状不对的条目丢掉', () => {
  const { current, list } = normalizeCatalog(CATALOG)
  assert.deepEqual(current, { provider: 'deepseek', model: 'deepseek-chat', effort: 'high' })
  assert.deepEqual(list, LIST)

  // 名称缺失或按语言分时的兜底；默认档位不在档位表里就不算
  const odd = normalizeCatalog({
    default: { provider: 'p', model: 'm' },
    groups: [
      { id: 'p', name: { en: 'Provider', 'zh-CN': '供应商' }, models: [{ id: 'm' }, { id: 'm', name: '重复的' }, { id: 'n', name: '  ', reasoning: { efforts: [{ id: 'a' }, { id: 'a', name: '重复' }, { name: '没有 id' }, null], defaultEffort: 'zzz' } }, { name: '没有 id' }, null, 7] },
      { id: '', name: '没有 id 的供应商', models: [{ id: 'x' }] },
      { id: 'q', models: 'not a list' },
      null
    ]
  })
  assert.deepEqual(odd.current, { provider: 'p', model: 'm', effort: null })
  assert.deepEqual(odd.list, [
    { provider: 'p', providerLabel: 'Provider', id: 'm', label: 'm', efforts: [], defaultEffort: null },
    { provider: 'p', providerLabel: 'Provider', id: 'n', label: 'n', efforts: [{ id: 'a', label: 'a' }], defaultEffort: null }
  ])

  for (const bad of [null, undefined, 'x', 3, {}, { groups: 'x' }, { default: { provider: 'p' } }]) assert.deepEqual(normalizeCatalog(bad), { current: null, list: [] })
  // 条数有上限：只是防御
  const many = normalizeCatalog({ groups: [{ id: 'p', name: 'P', models: Array.from({ length: MODELS_MAX + 20 }, (_, i) => ({ id: `m${i}` })) }] })
  assert.equal(many.list.length, MODELS_MAX)
})

test('listModels：优先用 modelController.catalog()，结果缓存 30 秒；fresh 与 invalidate 跳过缓存；同时来的请求共用一次读取', async () => {
  let reads = 0
  let clock = 1000
  const catalog = createModelCatalog({ ctx: ctxOf({ modelController: { catalog: async () => { reads++; return CATALOG } } }), now: () => clock })
  const first = await catalog.listModels()
  assert.deepEqual(first, { available: true, current: { provider: 'deepseek', model: 'deepseek-chat', effort: 'high' }, list: LIST })
  assert.equal(Object.hasOwn(first, 'reason'), false, '可用时不带 reason')
  clock += MODELS_TTL_MS - 1
  assert.equal(await catalog.listModels(), first)
  assert.equal(reads, 1, '缓存期内不再问宿主')
  clock += 1
  await catalog.listModels()
  assert.equal(reads, 2, '过期后重新读')
  await catalog.listModels({ fresh: true })
  assert.equal(reads, 3)
  catalog.invalidate()
  const [a, b] = await Promise.all([catalog.listModels(), catalog.listModels()])
  assert.equal(reads, 4, '同时来的两次请求只读一次')
  assert.equal(a, b)
  assert.equal(MODELS_TTL_MS, 30000)
})

test('listModels：没有 modelController 时用 llm 注册表现拼，一家供应商出错不影响其余几家', async () => {
  const llm = {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }, { id: 'broken', name: '坏的' }, { id: 'empty', name: '空的' }],
    listModels: async provider => {
      if (provider === 'broken') throw new Error('密钥无效')
      if (provider === 'empty') return []
      return [{ id: 'deepseek-chat', name: 'DeepSeek V4' }, { id: 'deepseek-lite', name: 'DeepSeek Lite' }]
    },
    resolveModelInfo: async (provider, model) => {
      if (model === 'deepseek-lite') throw new Error('查不到')
      return { reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }], defaultEffort: 'high' } }
    }
  }
  const result = await createModelCatalog({ ctx: ctxOf({ llm, agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-lite', reasoningEffort: undefined }) } }) }).listModels()
  assert.deepEqual(result, { available: true, current: { provider: 'deepseek', model: 'deepseek-lite', effort: null }, list: LIST.slice(0, 2) })

  // 默认模型服务不在：current 为 null，列表照常
  const bare = await createModelCatalog({ ctx: ctxOf({ llm }) }).listModels()
  assert.deepEqual([bare.available, bare.current, bare.list.length], [true, null, 2])
})

test('listModels：服务缺失、抛错、超时、一个模型都没有时不抛错，available 为 false 并说明原因；失败不进缓存', async () => {
  for (const ctx of [undefined, {}, { get: () => undefined }, { get: () => { throw new Error('x') } }, ctxOf({ modelController: {} }), ctxOf({ llm: { listProviders: () => [] } })]) {
    assert.deepEqual(await createModelCatalog({ ctx }).listModels(), { available: false, reason: TEXT_NO_CATALOG, current: null, list: [] })
  }

  const log = fakeLog()
  let fail = true
  const flaky = createModelCatalog({ ctx: ctxOf({ modelController: { catalog: async () => { if (fail) throw new Error('供应商接口不通'); return CATALOG } } }), devlog: log })
  const down = await flaky.listModels()
  assert.deepEqual(down, { available: false, reason: '读取模型列表失败：供应商接口不通', current: null, list: [] })
  assert.deepEqual(log.events, [{ event: 'models.list.failed', data: { message: '供应商接口不通' } }])
  fail = false
  assert.equal((await flaky.listModels()).available, true, '失败的结果不缓存，下一次直接重试')

  const empty = await createModelCatalog({ ctx: ctxOf({ modelController: { catalog: async () => ({ default: { provider: 'p', model: 'm' }, groups: [] }) } }) }).listModels()
  assert.deepEqual(empty, { available: false, reason: TEXT_NO_MODELS, current: { provider: 'p', model: 'm', effort: null }, list: [] })

  const stuck = createModelCatalog({ ctx: ctxOf({ modelController: { catalog: () => new Promise(() => {}) } }), timeoutMs: 20 })
  const started = Date.now()
  const timedOut = await stuck.listModels()
  assert.deepEqual([timedOut.available, timedOut.reason], [false, '读取模型列表失败：读取超时'])
  assert.ok(Date.now() - started < 2000, '宿主卡住时不会一直等')

  // devlog 自己抛错也不影响结果
  const noisy = createModelCatalog({ ctx: ctxOf({ modelController: { catalog: async () => { throw new Error('x') } } }), devlog: { write: () => { throw new Error('日志坏了') } } })
  assert.equal((await noisy.listModels()).available, false)
})

test('parseModelInput：没给时为 null，形状不对抛 1400', () => {
  assert.equal(parseModelInput(undefined), null)
  assert.equal(parseModelInput(null), null)
  assert.deepEqual(parseModelInput({ provider: 'p', id: 'm' }), { provider: 'p', id: 'm', effort: null })
  assert.deepEqual(parseModelInput({ provider: 'p', id: 'm', effort: null }), { provider: 'p', id: 'm', effort: null })
  assert.deepEqual(parseModelInput({ provider: 'p', id: 'm', effort: 'high', extra: 1 }), { provider: 'p', id: 'm', effort: 'high' })
  for (const bad of ['deepseek-chat', 3, [], { provider: 'p' }, { id: 'm' }, { provider: '', id: 'm' }, { provider: 'p', id: 7 }, { provider: 'p', id: 'm', effort: '' }, { provider: 'p', id: 'm', effort: 3 }, { provider: 'p', id: 'x'.repeat(300) }]) {
    assert.throws(() => parseModelInput(bad), err => err.code === 1400 && /model/.test(err.message), JSON.stringify(bad))
  }
})

test('resolveSelection：模型与强度档位都要在当前列表里；缓存里找不到先重读一次；目录读不到时不拦着', async () => {
  let reads = 0
  let current = CATALOG
  const catalog = createModelCatalog({ ctx: ctxOf({ modelController: { catalog: async () => { reads++; return current } } }) })
  assert.deepEqual(await catalog.resolveSelection({ provider: 'deepseek', id: 'deepseek-chat', effort: 'low' }), { ok: true, selection: { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' } })
  assert.deepEqual(await catalog.resolveSelection({ provider: 'deepseek', id: 'deepseek-lite', effort: null }), { ok: true, selection: { provider: 'deepseek', model: 'deepseek-lite' } }, '没给强度就不带，由宿主按模型的默认档位处理')
  assert.equal(reads, 1)

  await assert.rejects(catalog.resolveSelection({ provider: 'deepseek', id: 'gone', effort: null }), err => err.code === 1400 && /不在 DSH 当前可用的模型里：deepseek \/ gone/.test(err.message))
  assert.equal(reads, 2, '缓存里找不到时重读了一次才下结论')
  await assert.rejects(catalog.resolveSelection({ provider: 'openai', id: 'deepseek-chat', effort: null }), err => err.code === 1400, '供应商也要对得上')
  await assert.rejects(catalog.resolveSelection({ provider: 'deepseek', id: 'deepseek-chat', effort: 'max' }), err => err.code === 1400 && /没有这个思考强度档位：max/.test(err.message))
  await assert.rejects(catalog.resolveSelection({ provider: 'deepseek', id: 'deepseek-lite', effort: 'low' }), err => err.code === 1400, '不能调强度的模型带了强度也是入参错误')

  // 用户刚在 DSH 里加了模型：缓存还是旧的，重读之后就认了
  current = { ...CATALOG, groups: [...CATALOG.groups, { id: 'local', name: '本地', models: [{ id: 'qwen', name: 'Qwen' }] }] }
  assert.deepEqual(await catalog.resolveSelection({ provider: 'local', id: 'qwen', effort: null }), { ok: true, selection: { provider: 'local', model: 'qwen' } })

  const down = createModelCatalog({ ctx: ctxOf({}) })
  assert.deepEqual(await down.resolveSelection({ provider: 'deepseek', id: 'deepseek-chat', effort: null }), { ok: false, note: `${TEXT_CATALOG_DOWN}（${TEXT_NO_CATALOG}）` })
})

test('applyToSession：取到会话的 Agent 后调用 agent.model.select()，不走会顺手改全局默认的 selectModel', async () => {
  const fake = fakeSessionServices()
  const log = fakeLog()
  const catalog = createModelCatalog({ ctx: fake.ctx, devlog: log })
  const selection = { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' }
  assert.deepEqual(await catalog.applyToSession('s_1', selection), { applied: true })
  assert.deepEqual(fake.calls, [
    ['resolveAgent', 's_1'],
    ['resolveCallConfig', selection],
    ['model.select', selection],
    ['model.current']
  ])
  assert.notEqual(fake.selected[0], selection, '交给宿主的是副本，宿主改它不会影响这边')
  assert.equal(fake.calls.some(call => call[0] === 'selectModel' || call[0] === 'saveSelection'), false, '用户的全局默认模型没有被动过')
  // 读回来的当前模型只进日志，供在真实宿主里核对
  assert.deepEqual(log.events, [{ event: 'session.model', data: { sessionId: 's_1', provider: 'deepseek', model: 'deepseek-chat', effort: 'low', applied: true, note: null, readBack: { provider: 'deepseek', model: 'deepseek-chat', effort: 'low' } } }])

  // 没有强度档位的模型：选择里不带 reasoningEffort
  const plain = fakeSessionServices()
  await createModelCatalog({ ctx: plain.ctx }).applyToSession('s_1', { provider: 'deepseek', model: 'deepseek-lite' })
  assert.deepEqual(plain.selected, [{ provider: 'deepseek', model: 'deepseek-lite' }])

  // 老一些的宿主没有 resolveAgent：从 Agent 登记表里取；没有 llm 校验这一步也照常
  const legacy = fakeSessionServices({ withResolveAgent: false })
  delete legacy.services.llm
  assert.deepEqual(await createModelCatalog({ ctx: legacy.ctx }).applyToSession('s_1', selection), { applied: true })
  assert.deepEqual(legacy.calls.map(call => call[0]), ['agents.get', 'model.select', 'model.current'])

  // Agent 只有 select、没有 current：读不回来不影响结论
  const selectOnly = []
  const blind = fakeSessionServices({ agent: { id: 's_1', model: { select: value => selectOnly.push(value) } } })
  assert.deepEqual(await createModelCatalog({ ctx: blind.ctx }).applyToSession('s_1', selection), { applied: true })
  assert.deepEqual(selectOnly, [selection])

  // select 是异步的：等它落定之后才算选上，读回来的是落定之后的值
  const order = []
  const slowLog = fakeLog()
  const slow = fakeSessionServices({ agent: { id: 's_1', model: { select: async () => { await delay(5); order.push('selected') }, current: () => { order.push('current'); return { provider: 'deepseek', model: 'deepseek-chat' } } } } })
  assert.deepEqual(await createModelCatalog({ ctx: slow.ctx, devlog: slowLog }).applyToSession('s_1', selection), { applied: true })
  assert.deepEqual(order, ['selected', 'current'])

  // 读回来的还是旧值（宿主稍后才折算）或读取抛错：select 没抛就算选上了，读到的值如实记进日志
  for (const current of [() => ({ provider: 'deepseek', model: 'deepseek-lite' }), () => { throw new Error('x') }, () => undefined]) {
    const lagLog = fakeLog()
    const lag = fakeSessionServices({ agent: { id: 's_1', model: { select: () => {}, current } } })
    assert.deepEqual(await createModelCatalog({ ctx: lag.ctx, devlog: lagLog }).applyToSession('s_1', selection), { applied: true })
    assert.equal(lagLog.events[0].data.applied, true)
  }
})

test('applyToSession：任何一步做不到都不抛，返回 applied: false 与原因', async () => {
  const selection = { provider: 'deepseek', model: 'deepseek-chat' }
  const run = async (options, extra) => {
    const fake = fakeSessionServices(options)
    const log = fakeLog()
    const outcome = await createModelCatalog({ ctx: fake.ctx, devlog: log, ...extra }).applyToSession('s_1', selection)
    assert.equal(log.events.at(-1).event, 'session.model')
    assert.equal(log.events.at(-1).data.applied, false)
    return { outcome, calls: fake.calls }
  }

  // 这一版宿主的 Agent 上没有模型接口
  for (const agent of [null, { id: 's_1' }, { id: 's_1', model: {} }, { id: 's_1', model: { select: 'nope' } }]) {
    const { outcome, calls } = await run({ agent })
    assert.deepEqual(outcome, { applied: false, note: TEXT_UNSUPPORTED })
    assert.equal(calls.some(call => call[0] === 'model.select' || call[0] === 'selectModel'), false)
  }
  assert.match(TEXT_UNSUPPORTED, /当前 DSH 版本不支持为插件发起的会话指定模型，将使用默认模型/)

  // 宿主说这个会话的 Agent 取不到
  let { outcome, calls } = await run({ resolveError: { code: 'session/agent-busy', message: 'session is busy' } })
  assert.deepEqual(outcome, { applied: false, note: '取不到会话的 Agent：session is busy' })
  assert.equal(calls.some(call => call[0] === 'agents.get'), false, '宿主明确报错时不绕过去')

  // 适配器不认这条路由或这个档位：不选
  ;({ outcome, calls } = await run({ resolveCallConfig: () => { throw new Error('reasoning effort "max" is not supported') } }))
  assert.deepEqual(outcome, { applied: false, note: '指定模型失败：reasoning effort "max" is not supported' })
  assert.equal(calls.some(call => call[0] === 'model.select'), false)

  // select 本身抛错
  ;({ outcome } = await run({ agent: { id: 's_1', model: { select: () => { throw new Error('session closed') } } } }))
  assert.deepEqual(outcome, { applied: false, note: '指定模型失败：session closed' })

  // select 是异步的、稍后才拒绝（复核 P6）：同样算没指定上，而且这个拒绝有人接，不会变成未处理的异常
  const unhandled = []
  const onUnhandled = reason => { unhandled.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  try {
    for (const select of [() => Promise.reject(new Error('async boom')), async () => { await delay(5); throw new Error('async boom') }]) {
      ;({ outcome } = await run({ agent: { id: 's_1', model: { select, current: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } } }))
      assert.deepEqual(outcome, { applied: false, note: '指定模型失败：async boom' })
    }
    await delay(20)
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
  // select 一直不落定：和别的步骤卡住一样，到时限就放弃
  ;({ outcome } = await run({ agent: { id: 's_1', model: { select: () => new Promise(() => {}) } } }, { applyTimeoutMs: 20 }))
  assert.deepEqual(outcome, { applied: false, note: '指定模型失败：宿主没有在时限内响应' })

  // 宿主卡住：到时限就放弃
  const started = Date.now()
  ;({ outcome } = await run({ resolveCallConfig: () => new Promise(() => {}) }, { applyTimeoutMs: 20 }))
  assert.deepEqual(outcome, { applied: false, note: '指定模型失败：宿主没有在时限内响应' })
  assert.ok(Date.now() - started < 2000)

  // 什么服务都没有
  const none = await createModelCatalog({ ctx: ctxOf({}) }).applyToSession('s_1', selection)
  assert.deepEqual(none, { applied: false, note: TEXT_UNSUPPORTED })
  assert.deepEqual(await createModelCatalog({}).applyToSession('s_1', selection), { applied: false, note: TEXT_UNSUPPORTED })
})

/** 伪造请求与响应，直接调用分发函数 */
function httpCall (dispatch) {
  return async (method, pathname, body) => {
    const text = body === undefined ? '' : JSON.stringify(body)
    const req = Readable.from(text ? [Buffer.from(text)] : [])
    req.method = method
    req.url = `${API_BASE}${pathname}`
    req.headers = body === undefined ? {} : { 'content-type': 'application/json' }
    const res = { status: 0, text: '', headersSent: false }
    res.writeHead = status => { res.status = status; res.headersSent = true }
    res.end = (chunk = '') => { res.text = chunk }
    await dispatch(req, res)
    return { status: res.status, json: JSON.parse(res.text) }
  }
}

test('routes：GET /models 返回统一结构；读不到或没装配时是 available: false，不是接口错误', async () => {
  const cards = { list: () => [] }
  const ok = httpCall(createApiDispatcher({ cards, models: createModelCatalog({ ctx: ctxOf({ modelController: { catalog: async () => CATALOG } }) }) }))
  let r = await ok('GET', '/models')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json, { code: 0, msg: 'success', data: { available: true, current: { provider: 'deepseek', model: 'deepseek-chat', effort: 'high' }, list: LIST } })
  r = await ok('POST', '/models', {})
  assert.deepEqual([r.status, r.json.code, r.json.data], [405, 1400, null])
  assert.equal((await ok('GET', '/models/extra')).status, 404)

  const down = httpCall(createApiDispatcher({ cards, models: createModelCatalog({ ctx: ctxOf({}) }) }))
  r = await down('GET', '/models')
  assert.deepEqual([r.status, r.json.code], [200, 0])
  assert.deepEqual(r.json.data, { available: false, reason: TEXT_NO_CATALOG, current: null, list: [] })

  const bare = httpCall(createApiDispatcher({ cards }))
  r = await bare('GET', '/models')
  assert.deepEqual([r.status, r.json.data.available, r.json.data.list, typeof r.json.data.reason], [200, false, [], 'string'])
})

test('selftest：models 用例把模型列表原样记进日志（不走缓存），没装配或读不到时如实记为失败', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'selftest-'))
  const log = fakeLog()
  let reads = 0
  const models = createModelCatalog({ ctx: ctxOf({ modelController: { catalog: async () => { reads++; return CATALOG } } }) })
  await models.listModels()
  fs.writeFileSync(path.join(dir, 'dev-selftest.json'), JSON.stringify({ nonce: 'models-1', cases: [{ op: 'models', label: '模型目录' }] }))
  startSelfTest({ registry: { run: async () => ({}) }, devlog: log, ctx: {}, paths: { dataDir: dir }, models: () => models })
  await delay(120)
  const [entry] = log.events.filter(item => item.event === 'selftest.case').map(item => item.data)
  assert.equal(reads, 2, '自检要看的是宿主此刻的回答')
  assert.deepEqual(Object.keys(entry), ['op', 'label', 'ok', 'ms', 'available', 'reason', 'current', 'count', 'list'])
  assert.deepEqual([entry.op, entry.label, entry.ok, entry.available, entry.reason, entry.count], ['models', '模型目录', true, true, null, 3])
  assert.deepEqual(entry.current, { provider: 'deepseek', model: 'deepseek-chat', effort: 'high' })
  assert.deepEqual(entry.list[0], { provider: 'deepseek', providerLabel: 'DeepSeek', id: 'deepseek-chat', label: 'DeepSeek V4', efforts: ['low:低', 'high:高'], defaultEffort: 'high' })
  assert.deepEqual(entry.list[2].efforts, ['minimal:Minimal', 'medium:Medium'])
  assert.equal(log.events.at(-1).event, 'selftest.done')

  fs.writeFileSync(path.join(dir, 'dev-selftest.json'), JSON.stringify({ nonce: 'models-2', cases: [{ op: 'models' }, { op: 'models' }] }))
  log.events.length = 0
  let turn = 0
  startSelfTest({ registry: { run: async () => ({}) }, devlog: log, ctx: {}, paths: { dataDir: dir }, models: () => (turn++ === 0 ? null : createModelCatalog({ ctx: ctxOf({}) })) })
  await delay(120)
  const cases = log.events.filter(item => item.event === 'selftest.case').map(item => item.data)
  assert.deepEqual(cases.map(item => item.ok), [false, false])
  assert.match(cases[0].error, /模型列表功能未启用/)
  assert.deepEqual([cases[1].available, cases[1].reason, cases[1].count], [false, TEXT_NO_CATALOG, 0])
})
