/*
 * @Description: 建卡会话测试：模板清单与预设、首条消息的组装、宿主服务齐全 / 缺失 / 中途失败三种情况下的返回、带模型发起（指定成功、模型不在列表、指定不上仍然建卡）、对应的 HTTP 接口、自检的新用例，以及入口对可选服务的挂载与降级
 * @Author: Yohann
 * @Date: 2026-12-24 18:40:00
 * @FilePath: /test/host-sessions.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test } from 'node:test'
import { createCardService } from '../src/host/cards.js'
import * as host from '../src/host/index.js'
import { API_BASE } from '../src/host/meta.js'
import { createModelCatalog, TEXT_NO_CATALOG, TEXT_UNSUPPORTED } from '../src/host/models.js'
import { resolvePaths } from '../src/host/paths.js'
import { createApiDispatcher } from '../src/host/routes.js'
import { startSelfTest } from '../src/host/selftest.js'
import { PROMPT_MAX, SPEC_INLINE_MAX, TEMPLATES, WORKSPACE_TITLE, buildDraft, createSessionLauncher, listTemplates } from '../src/host/sessions.js'
import { createCardStore } from '../src/host/store.js'
import { createTools, isInsideDir } from '../src/host/tools.js'

// 这个文件会真的装配宿主入口：明确关掉系统通知，测试进程里绝不能弹出来
process.env.MCX_DISABLE_DESKTOP = '1'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-sessions-'))
const stores = []
after(async () => {
  await Promise.all(stores.map(store => store.flush()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

let seq = 0
const tmpDir = () => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

const sample = (over = {}) => ({
  title: '显示器到手价',
  sources: [{ id: 'main', type: 'static', config: { value: { price: 12 } } }],
  view: { type: 'stack', children: [{ type: 'metric', value: '{{main.price}}' }] },
  ...over
})

/** 一套独立的存储与业务层，外加记录事件的 devlog */
function setupCards () {
  const dir = tmpDir()
  const events = []
  const devlog = { write: (event, data) => { events.push({ event, data }); return true } }
  const store = createCardStore({ file: path.join(dir, 'cards.json'), devlog, debounceMs: 60000 })
  store.load()
  stores.push(store)
  const cards = createCardService({ store, devlog })
  return { dir, cards, devlog, events }
}

/**
 * 伪造宿主的会话相关服务，记录每次调用。fail 指定哪一步抛错：
 * workspace / createByWorkspace / create / prompt；reject 让 prompt 返回未接受
 */
function fakeServices ({ fail = [], reject = false, without = [] } = {}) {
  const calls = []
  const boom = step => { if (fail.includes(step)) throw new Error(`${step} 出错了`) }
  const services = {
    workspaceRegistry: {
      create: async (dir, title) => { calls.push(['workspace.create', dir, title]); boom('workspace'); return { id: 'ws_cards', path: dir, title } },
      get: id => (id === 'ws_demo' ? { id, title: '演示项目' } : undefined)
    },
    sessionController: {
      create: async request => {
        calls.push(['session.create', request])
        if (request.workspaceId) boom('createByWorkspace')
        boom('create')
        return { sessionId: 's_new' }
      },
      prompt: async (request, signal) => {
        calls.push(['session.prompt', request, signal])
        boom('prompt')
        return { accepted: !reject }
      }
    }
  }
  for (const name of without) delete services[name]
  return { calls, ctx: { get: name => services[name] } }
}

test('templates：八个模板，id 与图标固定，给页面的清单不带预设描述', () => {
  const list = listTemplates()
  assert.deepEqual(list.map(item => [item.id, item.icon]), [
    ['system', 'cpu'], ['web', 'globe'], ['api', 'api'], ['feed', 'rss'],
    ['countdown', 'timer'], ['ai', 'spark'], ['command', 'term'], ['note', 'note']
  ])
  for (const item of list) {
    assert.deepEqual(Object.keys(item), ['id', 'label', 'icon', 'hint'])
    assert.ok(item.label.length >= 2 && item.label.length <= 6)
    assert.ok(item.hint.length >= 4 && item.hint.length <= 30)
  }
  assert.deepEqual(list.map(item => item.label), ['系统监控', '网页监控', '接口数据', '订阅源', '倒计时', 'AI 摘要', '本机命令', '便签'])
  // 每个预设都要引导 Agent 先追问
  for (const template of TEMPLATES) {
    assert.match(template.prompt, /请先问我/, `模板 ${template.id} 的预设没有引导追问`)
    assert.ok(template.prompt.length >= 20 && template.prompt.length <= 300)
  }
  assert.match(TEMPLATES.find(item => item.id === 'api').prompt, /密钥/)
  assert.match(TEMPLATES.find(item => item.id === 'command').prompt, /授权/)
  assert.match(TEMPLATES.find(item => item.id === 'ai').prompt, /如实告诉我/)
})

test('buildDraft：新建时以 /magic-cards 开头，带上用户描述、模板预设与关联项目', () => {
  const plain = buildDraft({ kind: 'create', prompt: '  盯一下显示器价格，降价提醒我  ' })
  assert.ok(plain.startsWith('/magic-cards 新建一张魔法卡片。'))
  assert.ok(plain.includes('我的需求：盯一下显示器价格，降价提醒我'))

  const templated = buildDraft({ kind: 'create', template: 'feed' })
  assert.ok(templated.startsWith('/magic-cards '))
  assert.ok(templated.includes(TEMPLATES.find(item => item.id === 'feed').prompt))

  const both = buildDraft({ kind: 'create', template: 'web', prompt: '京东上的那个' })
  assert.ok(both.includes(TEMPLATES.find(item => item.id === 'web').prompt))
  assert.ok(both.includes('补充说明：京东上的那个'))

  assert.match(buildDraft({ kind: 'create' }), /请先问我想在卡片上看到什么/)
  assert.match(buildDraft({ kind: 'create', prompt: '   ', template: null }), /请先问我/)

  const linked = buildDraft({ kind: 'create', prompt: 'x', projectId: 'ws_demo' }, { projectTitle: id => (id === 'ws_demo' ? '演示项目' : null) })
  assert.ok(linked.includes('关联到项目「演示项目」'))
  assert.ok(linked.includes('projectId 填 "ws_demo"'))
  const unnamed = buildDraft({ kind: 'create', prompt: 'x', projectId: 'ws_x' }, { projectTitle: () => { throw new Error('x') } })
  assert.ok(unnamed.includes('projectId 填 "ws_x"'))
  assert.equal(buildDraft({ kind: 'create', prompt: 'x' }).includes('projectId'), false)
})

test('buildDraft：修改时附上卡片 id、标题与当前规格；没说改什么就让 Agent 先问', () => {
  const { cards } = setupCards()
  const { card } = cards.create(sample())
  const draft = buildDraft({ kind: 'modify', cardId: card.id, prompt: '改成每小时刷新' }, { cards })
  assert.ok(draft.startsWith('/magic-cards 修改一张已有的魔法卡片。'))
  assert.ok(draft.includes(`卡片 id：${card.id}`))
  assert.ok(draft.includes('标题：显示器到手价'))
  assert.ok(draft.includes('修改要求：改成每小时刷新'))
  const json = /```json\n([\s\S]*?)\n```/.exec(draft)
  assert.deepEqual(JSON.parse(json[1]), card, '附带的是完整的当前规格')

  assert.match(buildDraft({ kind: 'modify', cardId: card.id }, { cards }), /我还没说要改什么，请先问我/)

  // 规格太大就不附，改为让 Agent 用工具取
  const big = cards.create(sample({ title: '大卡片', sources: [{ id: 'main', type: 'static', config: { value: 'x'.repeat(SPEC_INLINE_MAX) } }] })).card
  const bigDraft = buildDraft({ kind: 'modify', cardId: big.id }, { cards })
  assert.ok(bigDraft.length < 1000)
  assert.match(bigDraft, /magic_cards_get/)
})

test('launchCardSession：提问会话先关掉卡片工具再发消息，关不掉就不发', async () => {
  const { dir, cards, devlog } = setupCards()
  const workspaceDir = path.join(dir, 'workspace')
  const askDir = path.join(dir, 'ask')
  const input = { kind: 'ask', prompt: '分析一下这次异常', title: '服务可用性', data: { main: { status: 'down' } } }

  // 正常：排除发生在建会话之后、发消息之前；不会被登记成建卡会话
  const ok = fakeServices()
  const order = []
  const marked = []
  const launcher = createSessionLauncher({
    ctx: ok.ctx,
    paths: { workspaceDir, askDir },
    cards,
    devlog,
    onSession: id => marked.push(id),
    onAskSession: id => order.push(`exclude:${id}:${ok.calls.map(call => call[0]).join(',')}`)
  })
  const sent = await launcher.launchCardSession(input)
  assert.equal(sent.sent, true)
  assert.equal(sent.draft.startsWith('/magic-cards'), false, '提问会话不加载建卡 skill')
  assert.deepEqual(order, ['exclude:s_new:session.create'], '此时消息还没发出；提问会话不登记工作区')
  // 提问会话建在专用目录之外：卡片工具是按「工作目录在专用目录里」挂载的，重载后内存里的排除名单没了，目录这条规则还在
  assert.deepEqual(ok.calls.find(call => call[0] === 'session.create')[1], { cwd: askDir })
  assert.deepEqual([sent.cwd, sent.workspaceId, fs.existsSync(askDir)], [askDir, null, true])
  assert.equal(isInsideDir(askDir, workspaceDir), false)
  assert.deepEqual(marked, [])
  assert.equal(ok.calls.at(-1)[0], 'session.prompt')

  // 关不掉（比如卡片工具是全局注册的）：不发消息，交回给调用方
  const bad = fakeServices()
  const refused = await createSessionLauncher({
    ctx: bad.ctx,
    paths: { workspaceDir },
    cards,
    devlog,
    onAskSession: () => { throw new Error('全局注册') }
  }).launchCardSession(input)
  assert.equal(refused.sent, false)
  assert.match(refused.reason, /无法为提问会话关闭卡片工具/)
  assert.equal(bad.calls.some(call => call[0] === 'session.prompt'), false, '外部内容没有被送进带卡片工具的会话')
})

test('buildDraft：入参不合法抛带业务码的错误', () => {
  const { cards } = setupCards()
  const code = expected => err => { assert.equal(err.code, expected, err.message); return true }
  assert.throws(() => buildDraft(null), code(1400))
  assert.throws(() => buildDraft({}), code(1400))
  assert.throws(() => buildDraft({ kind: 'delete' }), code(1400))
  assert.throws(() => buildDraft({ kind: 'create', prompt: 5 }), code(1400))
  assert.throws(() => buildDraft({ kind: 'create', prompt: 'x'.repeat(PROMPT_MAX + 1) }), code(1400))
  assert.throws(() => buildDraft({ kind: 'create', template: 'nope' }), code(1400))
  assert.throws(() => buildDraft({ kind: 'modify' }, { cards }), code(1400))
  assert.throws(() => buildDraft({ kind: 'modify', cardId: 'c_missing' }, { cards }), code(1404))
  assert.throws(() => buildDraft({ kind: 'modify', cardId: 'c_x' }), code(1400))
})

test('launchCardSession：服务齐全时在专用工作区建会话并投递首条消息', async () => {
  const { dir, cards, devlog, events } = setupCards()
  const workspaceDir = path.join(dir, 'workspace')
  const { calls, ctx } = fakeServices()
  const marked = []
  const launcher = createSessionLauncher({ ctx, paths: { workspaceDir }, cards, devlog, onSession: id => marked.push(id) })
  assert.equal(launcher.workspaceDir, workspaceDir)
  assert.equal(fs.existsSync(workspaceDir), false, '发起会话之前不创建目录')

  const result = await launcher.launchCardSession({ kind: 'create', prompt: '看一下 CPU', projectId: 'ws_demo' })
  assert.deepEqual(Object.keys(result), ['sessionId', 'sent', 'draft', 'cwd', 'workspaceId'])
  assert.equal(result.sessionId, 's_new')
  assert.equal(result.sent, true)
  assert.equal(result.cwd, workspaceDir)
  assert.equal(result.workspaceId, 'ws_cards')
  assert.ok(result.draft.startsWith('/magic-cards '))
  assert.ok(result.draft.includes('关联到项目「演示项目」'), '项目标题取自工作区注册表')
  assert.equal(fs.statSync(workspaceDir).isDirectory(), true, '专用工作目录自动创建')

  assert.deepEqual(calls.map(call => call[0]), ['workspace.create', 'session.create', 'session.prompt'])
  assert.deepEqual(calls[0], ['workspace.create', workspaceDir, WORKSPACE_TITLE])
  assert.deepEqual(calls[1][1], { workspaceId: 'ws_cards' })
  const [, request, signal] = calls[2]
  assert.deepEqual(Object.keys(request), ['requestId', 'sessionId', 'mode', 'content'])
  assert.match(request.requestId, /^mcx-[0-9a-f-]{36}$/)
  assert.equal(request.sessionId, 's_new')
  assert.equal(request.mode, 'queue')
  assert.deepEqual(request.content, [{ type: 'text', text: result.draft }])
  assert.ok(signal instanceof AbortSignal)
  assert.deepEqual(marked, ['s_new'], '会话建好后、发消息之前登记，Agent 一出现就能挂上工具')
  assert.deepEqual(events.at(-1), { event: 'session.launch', data: { kind: 'create', sessionId: 's_new', sent: true } })

  // 修改：带着卡片规格
  const { card } = cards.create(sample())
  const modify = await launcher.launchCardSession({ kind: 'modify', cardId: card.id, prompt: '换成橙色' })
  assert.equal(modify.sent, true)
  assert.ok(modify.draft.includes(card.id))
  assert.ok(calls.at(-1)[1].content[0].text.includes('换成橙色'))
})

test('launchCardSession：服务缺失时不抛错，交还草稿与原因', async () => {
  const { dir, cards, devlog } = setupCards()
  const paths = { workspaceDir: path.join(dir, 'workspace') }
  const expectDraftOnly = (result, reasonPattern) => {
    assert.equal(result.sessionId, null)
    assert.equal(result.sent, false)
    assert.ok(result.draft.startsWith('/magic-cards '))
    assert.equal(result.cwd, paths.workspaceDir)
    assert.match(result.reason, reasonPattern)
  }
  for (const ctx of [{}, { get: () => undefined }, { get: () => { throw new Error('x') } }, undefined]) {
    const launcher = createSessionLauncher({ ctx, paths, cards, devlog })
    expectDraftOnly(await launcher.launchCardSession({ kind: 'create', template: 'note' }), /未提供会话服务/)
  }
  // 会话服务不完整（没有 prompt）同样算缺失
  const partial = createSessionLauncher({ ctx: { get: name => (name === 'sessionController' ? { create: async () => ({ sessionId: 's' }) } : undefined) }, paths, cards, devlog })
  expectDraftOnly(await partial.launchCardSession({ kind: 'create' }), /未提供会话服务/)

  // 没有工作区注册表：按目录建会话，workspaceId 为 null
  const { calls, ctx } = fakeServices({ without: ['workspaceRegistry'] })
  const result = await createSessionLauncher({ ctx, paths, cards, devlog }).launchCardSession({ kind: 'create', prompt: 'x' })
  assert.equal(result.sent, true)
  assert.equal(result.workspaceId, null)
  assert.deepEqual(calls[0], ['session.create', { cwd: paths.workspaceDir }])

  // 工作目录建不出来（路径被一个文件占着）
  const blocked = path.join(dir, 'blocked')
  fs.writeFileSync(blocked, 'x')
  const stuck = await createSessionLauncher({ ctx: fakeServices().ctx, paths: { workspaceDir: path.join(blocked, 'workspace') }, cards, devlog }).launchCardSession({ kind: 'create' })
  assert.equal(stuck.sent, false)
  assert.match(stuck.reason, /工作目录创建失败/)

  // 入参不合法仍然是抛错：此时什么都还没做
  await assert.rejects(createSessionLauncher({ ctx: {}, paths, cards, devlog }).launchCardSession({ kind: 'nope' }), err => err.code === 1400)
  await assert.rejects(createSessionLauncher({ ctx: {}, paths, cards, devlog }).launchCardSession({ kind: 'modify', cardId: 'c_missing' }), err => err.code === 1404)
})

test('launchCardSession：中途失败时带回已经得到的会话 id 与原因', async () => {
  const { dir, cards, devlog, events } = setupCards()
  const paths = { workspaceDir: path.join(dir, 'workspace') }
  const launch = (options, hooks = {}) => {
    const fake = fakeServices(options)
    const launcher = createSessionLauncher({ ctx: fake.ctx, paths, cards, devlog, ...hooks })
    return launcher.launchCardSession({ kind: 'create', prompt: 'x' }).then(result => ({ result, calls: fake.calls }))
  }

  // 登记工作区失败：不影响建会话，退回按目录建
  let { result, calls } = await launch({ fail: ['workspace'] })
  assert.equal(result.sent, true)
  assert.equal(result.workspaceId, null)
  assert.deepEqual(calls[1], ['session.create', { cwd: paths.workspaceDir }])

  // 按工作区建不成：再按目录试一次
  ;({ result, calls } = await launch({ fail: ['createByWorkspace'] }))
  assert.equal(result.sent, true)
  assert.deepEqual(calls.filter(call => call[0] === 'session.create').map(call => call[1]), [{ workspaceId: 'ws_cards' }, { cwd: paths.workspaceDir }])

  // 建会话失败：没有会话 id
  ;({ result, calls } = await launch({ fail: ['create'] }))
  assert.equal(result.sent, false)
  assert.equal(result.sessionId, null)
  assert.match(result.reason, /创建会话失败：create 出错了/)
  assert.equal(calls.some(call => call[0] === 'session.prompt'), false)

  // 发消息失败：会话已经建好，id 带回去，页面可以直接把草稿填进这个会话
  ;({ result } = await launch({ fail: ['prompt'] }))
  assert.equal(result.sent, false)
  assert.equal(result.sessionId, 's_new')
  assert.equal(result.workspaceId, 'ws_cards')
  assert.match(result.reason, /首条消息发送失败：prompt 出错了/)
  assert.ok(result.draft.startsWith('/magic-cards '))

  // 宿主没有接受消息
  ;({ result } = await launch({ reject: true }))
  assert.equal(result.sent, false)
  assert.equal(result.sessionId, 's_new')
  assert.match(result.reason, /没有接受/)

  // 登记回调出错不影响发送
  ;({ result } = await launch({}, { onSession: () => { throw new Error('挂不上') } }))
  assert.equal(result.sent, true)

  const failures = events.filter(item => item.event === 'session.launch' && item.data.sent === false)
  assert.equal(failures.length, 3)
  assert.ok(failures.every(item => typeof item.data.reason === 'string'))
})

/** 与宿主 modelController.catalog() 同形的目录：一个能调强度的模型，一个不能调的 */
const CATALOG = {
  default: { provider: 'deepseek', model: 'deepseek-chat' },
  groups: [{
    id: 'deepseek',
    name: 'DeepSeek',
    models: [
      { id: 'deepseek-chat', name: 'DeepSeek V4', reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }], defaultEffort: 'high' } },
      { id: 'deepseek-lite', name: 'DeepSeek Lite' }
    ]
  }]
}

/**
 * 在 fakeServices 的基础上补齐模型相关的宿主服务。所有调用记在同一个 calls 里，能看出先后。
 * agent 传 null 表示取不到 Agent；catalog 传 null 表示没有模型目录服务
 */
function fakeModelHost ({ agent, catalog = CATALOG, sessionOptions } = {}) {
  const fake = fakeServices(sessionOptions)
  const { calls } = fake
  const selected = []
  const live = agent === undefined
    ? { id: 's_new', model: { select: selection => { calls.push(['model.select', selection]); selected.push(selection) }, current: () => selected.at(-1) } }
    : agent
  const extra = {
    modelController: catalog === null ? undefined : { catalog: async () => { calls.push(['models.catalog']); return catalog } },
    llm: { resolveCallConfig: async config => { calls.push(['llm.resolveCallConfig', config]); return config } },
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }), saveSelection: async next => { calls.push(['default.save', next]) } }
  }
  const controller = fake.ctx.get('sessionController')
  controller.resolveAgent = async id => { calls.push(['session.resolveAgent', id]); return { agent: live } }
  controller.selectModel = async request => { calls.push(['session.selectModel', request]); return { selected: request } }
  const ctx = { get: name => fake.ctx.get(name) ?? extra[name] }
  return { calls, ctx, selected }
}

test('launchCardSession：带模型且指定成功 —— 会话建好后、首条消息之前记到这个会话上，不动全局默认', async () => {
  const { dir, cards, devlog, events } = setupCards()
  const paths = { workspaceDir: path.join(dir, 'workspace') }
  const host = fakeModelHost()
  const marked = []
  const launcher = createSessionLauncher({ ctx: host.ctx, paths, cards, devlog, models: createModelCatalog({ ctx: host.ctx, devlog }), onSession: id => marked.push(`${id}@${host.calls.length}`) })

  const result = await launcher.launchCardSession({ kind: 'create', prompt: '看一下 CPU', model: { provider: 'deepseek', id: 'deepseek-chat', effort: 'low' } })
  assert.deepEqual(Object.keys(result), ['sessionId', 'sent', 'draft', 'cwd', 'workspaceId', 'modelApplied'])
  assert.deepEqual([result.sessionId, result.sent, result.modelApplied], ['s_new', true, true])
  assert.equal(Object.hasOwn(result, 'modelNote'), false, '指定上了就没有说明')
  assert.deepEqual(host.calls.map(call => call[0]), ['models.catalog', 'workspace.create', 'session.create', 'session.resolveAgent', 'llm.resolveCallConfig', 'model.select', 'session.prompt'])
  assert.deepEqual(host.selected, [{ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'low' }])
  assert.deepEqual(host.calls.find(call => call[0] === 'session.resolveAgent'), ['session.resolveAgent', 's_new'])
  assert.deepEqual(marked, ['s_new@3'], '先给会话挂卡片工具，再指定模型')
  assert.equal(host.calls.some(call => call[0] === 'session.selectModel' || call[0] === 'default.save'), false, '没有走会改全局默认模型的接口')
  assert.equal(result.draft.includes('deepseek'), false, '模型不写进首条消息')
  assert.deepEqual(events.filter(item => item.event === 'session.model').map(item => item.data), [{ sessionId: 's_new', provider: 'deepseek', model: 'deepseek-chat', effort: 'low', applied: true, note: null, readBack: { provider: 'deepseek', model: 'deepseek-chat', effort: 'low' } }])
  assert.deepEqual(events.at(-1), { event: 'session.launch', data: { kind: 'create', sessionId: 's_new', sent: true, model: { provider: 'deepseek', id: 'deepseek-chat', effort: 'low' }, modelApplied: true } })

  // 改卡同样可以带；不能调强度的模型不带强度
  const { card } = cards.create(sample())
  const modify = await launcher.launchCardSession({ kind: 'modify', cardId: card.id, model: { provider: 'deepseek', id: 'deepseek-lite' } })
  assert.deepEqual([modify.sent, modify.modelApplied], [true, true])
  assert.deepEqual(host.selected.at(-1), { provider: 'deepseek', model: 'deepseek-lite' })

  // 没带模型：返回值与调用都和原来一样
  const before = host.calls.length
  const plain = await launcher.launchCardSession({ kind: 'create', prompt: 'x' })
  assert.deepEqual(Object.keys(plain), ['sessionId', 'sent', 'draft', 'cwd', 'workspaceId'])
  assert.deepEqual(host.calls.slice(before).map(call => call[0]), ['workspace.create', 'session.create', 'session.prompt'])

  // 模型已经记上、首条消息却没发出去：modelApplied 仍如实为 true，页面自己决定怎么提示
  const flaky = fakeModelHost({ sessionOptions: { fail: ['prompt'] } })
  const unsent = await createSessionLauncher({ ctx: flaky.ctx, paths, cards, devlog, models: createModelCatalog({ ctx: flaky.ctx }) }).launchCardSession({ kind: 'create', prompt: 'x', model: { provider: 'deepseek', id: 'deepseek-lite' } })
  assert.deepEqual(Object.keys(unsent), ['sessionId', 'sent', 'draft', 'cwd', 'workspaceId', 'modelApplied', 'reason'])
  assert.deepEqual([unsent.sent, unsent.sessionId, unsent.modelApplied], [false, 's_new', true])
})

test('launchCardSession：模型不在列表里、形状不对或用在提问会话上 —— 按入参错误拒绝，此时什么都还没做', async () => {
  const { dir, cards, devlog } = setupCards()
  const paths = { workspaceDir: path.join(dir, 'workspace') }
  const host = fakeModelHost()
  const launcher = createSessionLauncher({ ctx: host.ctx, paths, cards, devlog, models: createModelCatalog({ ctx: host.ctx }) })
  const rejects = (input, pattern) => assert.rejects(launcher.launchCardSession(input), err => { assert.equal(err.code, 1400, err.message); assert.match(err.message, pattern); return true })

  await rejects({ kind: 'create', prompt: 'x', model: { provider: 'deepseek', id: 'gone' } }, /所选模型不在 DSH 当前可用的模型里：deepseek \/ gone/)
  await rejects({ kind: 'create', prompt: 'x', model: { provider: 'other', id: 'deepseek-chat' } }, /不在 DSH 当前可用的模型里/)
  await rejects({ kind: 'create', prompt: 'x', model: { provider: 'deepseek', id: 'deepseek-chat', effort: 'max' } }, /没有这个思考强度档位：max/)
  await rejects({ kind: 'create', prompt: 'x', model: 'deepseek-chat' }, /model 必须是/)
  await rejects({ kind: 'create', prompt: 'x', model: { provider: 'deepseek' } }, /model\.id/)
  await rejects({ kind: 'ask', prompt: '看看', model: { provider: 'deepseek', id: 'deepseek-chat' } }, /提问会话不支持指定模型/)
  assert.equal(host.calls.some(call => call[0].startsWith('session.') || call[0] === 'workspace.create'), false, '没有建工作区，也没有建会话')
  assert.equal(fs.existsSync(paths.workspaceDir), false, '连工作目录都还没建')

  // model 为 null 等同于没带
  const plain = await launcher.launchCardSession({ kind: 'create', prompt: 'x', model: null })
  assert.deepEqual(Object.keys(plain), ['sessionId', 'sent', 'draft', 'cwd', 'workspaceId'])
})

test('launchCardSession：指定模型的途径不可用或失败 —— 照常建卡并发出首条消息，modelApplied 为 false 并说明原因', async () => {
  const { dir, cards, devlog, events } = setupCards()
  const paths = { workspaceDir: path.join(dir, 'workspace') }
  const model = { provider: 'deepseek', id: 'deepseek-chat', effort: 'high' }
  const launch = async (options, deps = {}) => {
    const host = fakeModelHost(options)
    const models = deps.models === undefined ? createModelCatalog({ ctx: host.ctx }) : deps.models
    const result = await createSessionLauncher({ ctx: host.ctx, paths, cards, devlog, ...(models ? { models } : {}) }).launchCardSession({ kind: 'create', prompt: 'x', model })
    assert.deepEqual(Object.keys(result), ['sessionId', 'sent', 'draft', 'cwd', 'workspaceId', 'modelApplied', 'modelNote'])
    assert.deepEqual([result.sent, result.sessionId, result.modelApplied], [true, 's_new', false], '建卡不受影响')
    assert.equal(host.calls.at(-1)[0], 'session.prompt', '首条消息照常发出')
    return { result, calls: host.calls }
  }

  // 这一版宿主的 Agent 上没有模型接口
  let { result, calls } = await launch({ agent: { id: 's_new' } })
  assert.equal(result.modelNote, TEXT_UNSUPPORTED)
  assert.deepEqual(events.at(-1).data, { kind: 'create', sessionId: 's_new', sent: true, model: { provider: 'deepseek', id: 'deepseek-chat', effort: 'high' }, modelApplied: false })

  // 取不到 Agent
  ;({ result } = await launch({ agent: null }))
  assert.equal(result.modelNote, TEXT_UNSUPPORTED)

  // 记模型时宿主抛错
  ;({ result, calls } = await launch({ agent: { id: 's_new', model: { select: () => { throw new Error('session closed') } } } }))
  assert.equal(result.modelNote, '指定模型失败：session closed')

  // 读不到模型目录：没法确认所选模型，不拦着建卡，也不去碰会话的模型
  ;({ result, calls } = await launch({ catalog: null }))
  assert.ok(result.modelNote.includes('读不到 DSH 的模型列表') && result.modelNote.includes(TEXT_NO_CATALOG))
  assert.equal(calls.some(call => call[0] === 'session.resolveAgent' || call[0] === 'model.select'), false)

  // 发起器没接模型目录（降级装配）
  ;({ result, calls } = await launch({}, { models: null }))
  assert.equal(result.modelNote, TEXT_UNSUPPORTED)
  assert.equal(calls.some(call => call[0] === 'model.select'), false)

  // 模型目录自己出了意料之外的错：同样不拦着
  ;({ result } = await launch({}, { models: { resolveSelection: async () => { throw new Error('boom') }, applyToSession: async () => ({ applied: true }) } }))
  assert.equal(result.modelNote, '无法确认所选模型，将使用默认模型：boom')
  ;({ result } = await launch({}, { models: { resolveSelection: async () => ({ ok: true, selection: { provider: 'deepseek', model: 'deepseek-chat' } }), applyToSession: async () => { throw new Error('炸了') } } }))
  assert.equal(result.modelNote, '指定模型失败：炸了')

  // 会话都没建成：模型自然没指定上
  const down = fakeModelHost({ sessionOptions: { fail: ['create'] } })
  const failed = await createSessionLauncher({ ctx: down.ctx, paths, cards, devlog, models: createModelCatalog({ ctx: down.ctx }) }).launchCardSession({ kind: 'create', prompt: 'x', model })
  assert.deepEqual([failed.sent, failed.sessionId, failed.modelApplied, failed.modelNote], [false, null, false, '会话没有建成，模型未指定'])
  assert.match(failed.reason, /创建会话失败/)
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

test('routes：GET /templates 返回模板清单，POST /sessions 返回发起结果', async () => {
  const { dir, cards, devlog } = setupCards()
  const paths = { workspaceDir: path.join(dir, 'workspace') }
  const sessions = createSessionLauncher({ ctx: fakeServices().ctx, paths, cards, devlog })
  const call = httpCall(createApiDispatcher({ cards, devlog, sessions }))

  let r = await call('GET', '/templates')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json, { code: 0, msg: 'success', data: { list: listTemplates() } })
  assert.equal((await call('POST', '/templates', {})).status, 405)

  r = await call('POST', '/sessions', { kind: 'create', prompt: '看一下 CPU', template: 'system' })
  assert.equal(r.status, 200)
  assert.equal(r.json.code, 0)
  assert.deepEqual(Object.keys(r.json.data), ['sessionId', 'sent', 'draft', 'cwd', 'workspaceId'])
  assert.equal(r.json.data.sent, true)
  assert.equal(r.json.data.sessionId, 's_new')

  const { card } = cards.create(sample())
  r = await call('POST', '/sessions', { kind: 'modify', cardId: card.id })
  assert.equal(r.json.data.sent, true)
  assert.ok(r.json.data.draft.includes(card.id))

  // 宿主发不出去是正常结果，不是接口错误
  const offline = httpCall(createApiDispatcher({ cards, devlog, sessions: createSessionLauncher({ ctx: {}, paths, cards, devlog }) }))
  r = await offline('POST', '/sessions', { kind: 'create', prompt: 'x' })
  assert.equal(r.status, 200)
  assert.equal(r.json.data.sent, false)
  assert.equal(r.json.data.sessionId, null)
  assert.equal(typeof r.json.data.reason, 'string')
  assert.ok(r.json.data.draft.startsWith('/magic-cards '))

  // 入参错误走统一的错误响应
  r = await call('POST', '/sessions', { kind: 'nope' })
  assert.equal(r.status, 400)
  assert.equal(r.json.code, 1400)
  r = await call('POST', '/sessions', { kind: 'modify', cardId: 'c_missing' })
  assert.equal(r.status, 404)
  assert.equal(r.json.code, 1404)
  r = await call('POST', '/sessions', [1])
  assert.equal(r.status, 400)
  assert.equal((await call('GET', '/sessions')).status, 405)

  // body 里的 model 原样交给发起器：指定上了带 modelApplied，不在列表里是 400
  const modelHost = fakeModelHost()
  const withModels = httpCall(createApiDispatcher({ cards, devlog, sessions: createSessionLauncher({ ctx: modelHost.ctx, paths, cards, devlog, models: createModelCatalog({ ctx: modelHost.ctx }) }) }))
  r = await withModels('POST', '/sessions', { kind: 'create', prompt: 'x', model: { provider: 'deepseek', id: 'deepseek-chat', effort: 'high' } })
  assert.deepEqual([r.status, r.json.code, r.json.data.sent, r.json.data.modelApplied], [200, 0, true, true])
  assert.deepEqual(modelHost.selected, [{ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' }])
  r = await withModels('POST', '/sessions', { kind: 'create', prompt: 'x', model: { provider: 'deepseek', id: 'gone' } })
  assert.deepEqual([r.status, r.json.code, r.json.data], [400, 1400, null])
  assert.match(r.json.msg, /所选模型不在 DSH 当前可用的模型里/)
  // 没接模型目录的发起器：带了 model 也照常建卡
  r = await call('POST', '/sessions', { kind: 'create', prompt: 'x', model: { provider: 'deepseek', id: 'deepseek-chat' } })
  assert.deepEqual([r.status, r.json.data.sent, r.json.data.modelApplied, r.json.data.modelNote], [200, true, false, TEXT_UNSUPPORTED])

  // 没装配会话功能时如实报不可用；模板清单不依赖它
  const bare = httpCall(createApiDispatcher({ cards, devlog }))
  r = await bare('POST', '/sessions', { kind: 'create' })
  assert.equal(r.status, 503)
  assert.equal(r.json.code, 1503)
  assert.equal((await bare('GET', '/templates')).status, 200)
})

test('routes：GET /cards 的 runtime 带 secrets，每个密钥参数一项，没接密钥模块时恒为 false', async () => {
  const { cards, devlog } = setupCards()
  const call = httpCall(createApiDispatcher({ cards, devlog }))
  const made = cards.create(sample({ params: { schema: [{ key: 'url', type: 'url' }, { key: 'token', type: 'secret' }, { key: 'pass', type: 'secret' }], values: { url: 'https://x' } } }))
  cards.create(sample({ title: '没有参数' }))
  const r = await call('GET', '/cards')
  assert.deepEqual(r.json.data.list.map(item => item.runtime.secrets), [{ token: false, pass: false }, {}])
  assert.deepEqual(made.runtime.secrets, { token: false, pass: false })
  assert.deepEqual((await cards.refresh(made.card.id)).runtime.secrets, { token: false, pass: false })
  assert.deepEqual(cards.update(made.card.id, { title: '改名' }).runtime.secrets, { token: false, pass: false })
  assert.deepEqual(cards.duplicate(made.card.id).runtime.secrets, { token: false, pass: false })
})

test('selftest：tool 用例直接调用工具的执行逻辑，session 用例发起会话；只记形状与会话结果', async () => {
  const { dir, cards, devlog, events } = setupCards()
  const tools = createTools({ cards })
  const sessions = createSessionLauncher({ ctx: fakeServices({ fail: ['prompt'] }).ctx, paths: { workspaceDir: path.join(dir, 'workspace') }, cards, devlog: { write: () => true } })
  const ran = []
  const registry = { run: async type => { ran.push(type); return { value: 1 } } }
  fs.writeFileSync(path.join(dir, 'dev-selftest.json'), JSON.stringify({
    nonce: 'm5',
    cases: [
      { op: 'tool', name: 'magic_cards_create', args: { card: sample({ title: '私密标题' }) } },
      { op: 'tool', name: 'magic_cards_list', args: {}, label: '列表' },
      { op: 'tool', name: 'magic_cards_create', args: { card: { skin: 'neon' } } },
      { op: 'tool', name: 'magic_cards_nope' },
      { op: 'session', input: { kind: 'create', prompt: '私密需求' }, label: '建卡' },
      { op: 'session', input: { kind: 'nope' } },
      { type: 'system', config: {} }
    ]
  }))
  startSelfTest({ registry, devlog, ctx: {}, paths: { dataDir: dir }, tools: () => tools, sessions: () => sessions })
  await delay(150)
  const cases = events.filter(item => item.event === 'selftest.case').map(item => item.data)
  assert.equal(cases.length, 7)
  assert.equal(events.at(-1).event, 'selftest.done')

  assert.equal(cases[0].op, 'tool')
  assert.equal(cases[0].name, 'magic_cards_create')
  assert.equal(cases[0].ok, true)
  assert.equal(cases[0].shape.id, 'string(10)')
  assert.equal(cases[0].shape.title, 'string(4)')
  assert.deepEqual(cases[1].shape.cards, { 'array(1)': { id: 'string(10)', title: 'string(4)', tags: 'array(0)', sourceTypes: 'array(1)', hidden: 'boolean', projectId: 'null' } })
  assert.equal(cases[1].label, '列表')
  assert.equal(cases[2].ok, false, '工具返回 ok: false 时如实记为失败')
  assert.equal(cases[2].shape.error, 'string(10)')
  assert.equal(cases[3].ok, false)
  assert.match(cases[3].error, /没有这个工具/)

  assert.deepEqual(Object.keys(cases[4]), ['op', 'label', 'ok', 'ms', 'sessionId', 'sent', 'reason', 'workspaceId', 'cwd', 'draftChars'])
  assert.equal(cases[4].sessionId, 's_new')
  assert.equal(cases[4].sent, false)
  assert.match(cases[4].reason, /首条消息发送失败/)
  assert.equal(cases[4].workspaceId, 'ws_cards')
  assert.ok(cases[4].draftChars > 20)
  assert.equal(cases[5].ok, false)
  assert.match(cases[5].error, /kind 必须是/)

  assert.equal(cases[6].type, 'system', '原有的数据源用例照常可用')
  assert.deepEqual(ran, ['system'])
  assert.equal(JSON.stringify(events).includes('私密'), false, '用户内容不进日志')
  assert.equal(cards.count(), 1)

  // 没装配工具与会话时用例如实失败，不抛错
  fs.writeFileSync(path.join(dir, 'dev-selftest.json'), JSON.stringify({ nonce: 'm5-bare', cases: [{ op: 'tool', name: 'magic_cards_list' }, { op: 'session', input: { kind: 'create' } }] }))
  events.length = 0
  startSelfTest({ registry, devlog, ctx: {}, paths: { dataDir: dir } })
  await delay(80)
  assert.deepEqual(events.filter(item => item.event === 'selftest.case').map(item => item.data.ok), [false, false])
})

test('selftest：session 用例可以带 model，结果里多记有没有指定上与原因', async () => {
  const { dir, cards, devlog, events } = setupCards()
  const paths = { workspaceDir: path.join(dir, 'workspace') }
  const host = fakeModelHost()
  const quiet = { write: () => true }
  const good = createSessionLauncher({ ctx: host.ctx, paths, cards, devlog: quiet, models: createModelCatalog({ ctx: host.ctx }) })
  const old = fakeModelHost({ agent: { id: 's_new' } })
  const bad = createSessionLauncher({ ctx: old.ctx, paths, cards, devlog: quiet, models: createModelCatalog({ ctx: old.ctx }) })
  const input = { kind: 'create', prompt: '私密需求', model: { provider: 'deepseek', id: 'deepseek-chat', effort: 'low' } }
  fs.writeFileSync(path.join(dir, 'dev-selftest.json'), JSON.stringify({ nonce: 'm9-model', cases: [{ op: 'session', input, label: '指定模型' }, { op: 'session', input }, { op: 'session', input: { ...input, model: { provider: 'deepseek', id: 'gone' } } }] }))
  let turn = 0
  startSelfTest({ registry: { run: async () => ({}) }, devlog, ctx: {}, paths: { dataDir: dir }, sessions: () => (turn++ === 1 ? bad : good) })
  await delay(150)
  const cases = events.filter(item => item.event === 'selftest.case').map(item => item.data)
  assert.deepEqual(Object.keys(cases[0]), ['op', 'label', 'ok', 'ms', 'sessionId', 'sent', 'reason', 'workspaceId', 'cwd', 'draftChars', 'modelApplied', 'modelNote'])
  assert.deepEqual([cases[0].ok, cases[0].sent, cases[0].modelApplied, cases[0].modelNote], [true, true, true, null])
  assert.deepEqual([cases[1].ok, cases[1].sent, cases[1].modelApplied, cases[1].modelNote], [true, true, false, TEXT_UNSUPPORTED])
  assert.equal(cases[2].ok, false)
  assert.match(cases[2].error, /所选模型不在 DSH 当前可用的模型里/)
  assert.equal(JSON.stringify(events).includes('私密'), false, '用户内容不进日志')
})

/** 伪造带可选服务的宿主上下文：ctx.inject 在服务存在时立即回调 */
function fakeHostCtx (services, { withInject = true } = {}) {
  const routes = new Map()
  const effects = []
  const ctx = {
    routes,
    effects,
    injected: [],
    webServer: {
      register (route) {
        routes.set(`${route.kind} ${route.path}`, route)
        return () => routes.delete(`${route.kind} ${route.path}`)
      }
    },
    get: name => services[name],
    effect (callback) {
      const dispose = callback()
      effects.push(dispose)
      return dispose
    },
    on: () => () => {}
  }
  if (withInject) {
    ctx.inject = (names, callback) => {
      ctx.injected.push(names)
      if (names.every(name => services[name])) callback(ctx)
    }
  }
  return ctx
}

/** 在临时 DSH_HOME 下跑一次 apply，返回 host.apply 那条日志 */
function applyWith (ctx, config = {}) {
  const home = tmpDir()
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    host.apply(ctx, config)
    const paths = resolvePaths()
    const read = () => fs.readFileSync(paths.devLogFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const applied = read().find(item => item.event === 'host.apply')
    return { paths, applied, read }
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
}

test('host 入口：可选服务齐全时注册 skill 与工具，并在 host.apply 里记下结果', () => {
  const skills = []
  const toolNames = new Set()
  const services = {
    skills: { register: skill => { skills.push(skill.name); return () => skills.splice(skills.indexOf(skill.name), 1) } },
    tools: { register: def => { toolNames.add(def.name); return () => toolNames.delete(def.name) } },
    sessionController: { create: async () => ({ sessionId: 's' }), prompt: async () => ({ accepted: true }) }
  }
  const ctx = fakeHostCtx(services)
  const { applied, paths } = applyWith(ctx, { toolScope: 'global' })
  assert.deepEqual(ctx.injected, [['credentials'], ['skills'], ['tools']])
  assert.deepEqual(skills, ['magic-cards'])
  assert.equal(toolNames.size, 7)
  assert.deepEqual(applied.data.skill, { ok: true })
  assert.deepEqual(applied.data.tools, { count: 7, scope: 'global' })
  assert.deepEqual(applied.data.services, { skills: true, tools: true, sessionController: true, workspaceRegistry: false, agents: false, agentPresets: false, agentDefaultModel: false, modelController: false, llm: false, workingDirectory: false, systemPrompt: false, credentials: false })
  assert.equal(paths.workspaceDir, path.join(paths.dataDir, 'workspace'))
  assert.equal(fs.existsSync(paths.workspaceDir), false, '专用工作目录到发起会话时才创建')

  for (const dispose of ctx.effects.splice(0).reverse()) dispose()
  assert.deepEqual(skills, [], '卸载时注销 skill')
  assert.equal(toolNames.size, 0, '卸载时注销工具')
  assert.equal(ctx.routes.size, 0)
})

test('host 入口：默认按会话注册工具；可选服务缺失时照常启动并如实记录', () => {
  const toolNames = new Set()
  const scoped = fakeHostCtx({ tools: { register: def => { toolNames.add(def.name); return () => {} } } })
  let { applied } = applyWith(scoped)
  assert.deepEqual(applied.data.tools, { count: 7, scope: 'session' })
  assert.equal(toolNames.size, 0, '按会话注册时全局不注册')
  assert.deepEqual(applied.data.skill, { ok: false, reason: '宿主未提供 skills 服务' })
  for (const dispose of scoped.effects.splice(0).reverse()) dispose()

  // 什么可选服务都没有
  const bare = fakeHostCtx({})
  ;({ applied } = applyWith(bare))
  assert.equal(applied.data.skill.ok, false)
  assert.deepEqual(applied.data.tools, { count: 0, scope: 'none' })
  assert.ok(Object.values(applied.data.services).every(value => value === false))
  assert.ok(bare.routes.has(`prefix ${API_BASE}`), '接口照常注册')
  for (const dispose of bare.effects.splice(0).reverse()) dispose()

  // 没有 ctx.inject 的环境：现在有的服务照样挂上
  const skills = []
  const legacy = fakeHostCtx({ skills: { register: skill => { skills.push(skill.name); return () => {} } } }, { withInject: false })
  const run = applyWith(legacy)
  assert.deepEqual(skills, ['magic-cards'])
  assert.deepEqual(run.applied.data.skill, { ok: true })
  assert.equal(run.read().some(item => item.event === 'host.apply.failed'), false)
  for (const dispose of legacy.effects.splice(0).reverse()) dispose()

  // skill 注册抛错：降级，插件照常起来
  const broken = fakeHostCtx({ skills: { register: () => { throw new Error('名称冲突') } } })
  const failed = applyWith(broken)
  assert.deepEqual(failed.applied.data.skill, { ok: false, reason: '名称冲突' })
  assert.equal(failed.read().some(item => item.event === 'host.apply.failed'), false)
  assert.ok(failed.read().some(item => item.event === 'skill.unavailable'))
  for (const dispose of broken.effects.splice(0).reverse()) dispose()
})
