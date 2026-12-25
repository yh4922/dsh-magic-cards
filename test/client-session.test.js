/*
 * @Description: AI 建卡页面端的纯逻辑测试：导航决策、宿主服务桥的降级、模板选择与覆盖确认、建卡 / 改卡的请求体与结果处理、密钥状态、新卡片高亮
 * @Author: Yohann
 * @Date: 2026-12-24 18:40:00
 * @FilePath: /test/client-session.test.js
 */
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import * as api from '../src/client/api.js'
import { createBoardActions } from '../src/client/board/actions.js'
import { bindHost, createHostBridge, draftOptions, hostBridge, methodNames, PANEL_ID, planNavigation, safeGet } from '../src/client/host.js'
import { zh } from '../src/client/i18n.js'
import { applyTemplate, normalizeTemplates, pickTemplate, sessionBody, TEMPLATES, viewTemplates } from '../src/client/overlays/sessionModel.js'
import { isSecretSet } from '../src/client/overlays/settingsModel.js'
import { createBoardStore, normalizeEntry, pickSpotlight } from '../src/client/store.js'

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const ALL = { openSession: true, startSession: true, selectPanel: true, workspaces: true, refreshSessions: true, clipboard: true }
const NONE = { openSession: false, startSession: false, selectPanel: false, workspaces: false, refreshSessions: false, clipboard: false }
const doing = plan => plan.steps.map(step => step.do)

/**
 * 搭一个假的页面端上下文：各服务的调用都记在 calls 里；missing 里的服务不存在，broken 里的方法会抛错
 */
function fakeCtx ({ missing = [], broken = [], workspaceId = 'ws_cards', refresh } = {}) {
  const calls = []
  const call = (name, args) => {
    calls.push([name, ...args])
    if (broken.includes(name)) throw new Error(`${name} boom`)
  }
  const services = {
    uiWorkspace: {
      openSession: id => call('openSession', [id]),
      startSession: (workspace, options) => call('startSession', [workspace, options])
    },
    layout: { selectPanel: id => call('selectPanel', [id]) },
    workspaces: { create: async input => { call('workspaces.create', [input]); return { workspaceId, path: input.path } } },
    sessions: { refresh: refresh ?? (async () => { call('sessions.refresh', []) }), retain () {}, binding () {} }
  }
  for (const name of missing) delete services[name]
  return { calls, ctx: { get: name => services[name] } }
}

/** 假剪贴板：ok 为假时写入会被拒绝 */
function fakeClipboard (ok = true) {
  const written = []
  return { written, writeText: async text => { if (!ok) throw new Error('denied'); written.push(text) } }
}

test('planNavigation：首条消息已发出 —— 能打开就跳过去，不能就留在看板上说明', () => {
  const sent = { sessionId: 's_1', sent: true, draft: '做一张卡片', cwd: 'D:/cards' }
  const plan = planNavigation(sent, ALL)
  assert.equal(plan.status, 'navigated')
  assert.equal(plan.notice, null)
  assert.deepEqual(doing(plan), ['sync', 'open', 'conversation'])
  assert.deepEqual(plan.steps[1], { do: 'open', needs: 'openSession', sessionId: 's_1' })
  assert.equal(plan.steps[0].soft, true, '同步会话列表只是尽力而为')
  assert.equal(plan.steps[2].soft, true, '切回会话视图失败不算导航失败：打开会话本身通常已经切过去了')

  assert.deepEqual(doing(planNavigation(sent, { ...ALL, refreshSessions: false, selectPanel: false })), ['open'], '没有的能力不产生步骤')

  const stuck = planNavigation(sent, { ...ALL, openSession: false })
  assert.deepEqual([stuck.status, stuck.notice, stuck.steps.length, stuck.canOpen], ['stay', 'navSentNoOpen', 0, false])
  // 说已发出却没给会话 id：同样没法跳，也没有需要补发的内容
  assert.deepEqual([planNavigation({ sessionId: null, sent: true, draft: 'x' }, ALL).status, planNavigation({ sent: true }, ALL).notice], ['stay', 'navSentNoOpen'])
})

test('planNavigation：没发出且没有会话 —— 新开空白会话填草稿；做不到就交给用户手动复制', () => {
  const result = { sessionId: null, sent: false, draft: '做一张卡片', cwd: 'D:/cards' }
  const plan = planNavigation(result, ALL)
  assert.deepEqual([plan.status, plan.notice], ['navigated', 'navDraftFilled'])
  assert.deepEqual(doing(plan), ['workspace', 'draft', 'conversation'])
  assert.deepEqual(plan.steps[0], { do: 'workspace', needs: 'workspaces', soft: true, path: 'D:/cards' })
  assert.deepEqual(plan.steps[1], { do: 'draft', needs: 'startSession', text: '做一张卡片', workspaceId: null, agentPreset: null })

  // 宿主直接给了工作区：不必再解析目录
  const known = planNavigation({ ...result, workspaceId: 'ws_9', agentPreset: 'cards' }, ALL)
  assert.deepEqual(doing(known), ['draft', 'conversation'])
  assert.deepEqual([known.steps[0].workspaceId, known.steps[0].agentPreset], ['ws_9', 'cards'])
  // 没有目录、或没有工作区服务：草稿落到当前工作区
  assert.deepEqual(doing(planNavigation({ ...result, cwd: '' }, ALL)), ['draft', 'conversation'])
  assert.deepEqual(doing(planNavigation(result, { ...ALL, workspaces: false })), ['draft', 'conversation'])

  for (const caps of [{ ...ALL, startSession: false }, { ...NONE, clipboard: true }, NONE, undefined]) {
    const manual = planNavigation(result, caps)
    assert.deepEqual([manual.status, manual.notice, manual.steps.length, manual.canOpen, manual.draft], ['manual', 'navManualNoSession', 0, false, '做一张卡片'])
  }
})

test('planNavigation：没发出但会话已建好 —— 先打开它再填草稿；填不了就复制后打开；都不行则手动', () => {
  const result = { sessionId: 's_2', sent: false, draft: '改成 10 分钟刷新', cwd: 'D:/cards', workspaceId: null }
  const plan = planNavigation(result, ALL)
  assert.deepEqual([plan.status, plan.notice], ['navigated', 'navDraftFilled'])
  assert.deepEqual(doing(plan), ['sync', 'open', 'workspace', 'draft', 'conversation'])

  // 打不开会话但能新开：直接新开空白会话填草稿
  assert.deepEqual(doing(planNavigation(result, { ...ALL, openSession: false })), ['workspace', 'draft', 'conversation'])

  const copied = planNavigation(result, { ...ALL, startSession: false })
  assert.deepEqual([copied.status, copied.notice], ['navigated', 'navDraftCopied'])
  assert.deepEqual(doing(copied), ['copy', 'sync', 'open', 'conversation'], '先复制后跳转：复制失败时人还在看板上')
  assert.equal(copied.steps[0].text, '改成 10 分钟刷新')

  const manual = planNavigation(result, { ...ALL, startSession: false, clipboard: false })
  assert.deepEqual([manual.status, manual.notice, manual.canOpen, manual.sessionId], ['manual', 'navManual', true, 's_2'], '对话框里还能点「打开会话」')
  const dead = planNavigation(result, { ...NONE, clipboard: true })
  assert.deepEqual([dead.status, dead.notice, dead.canOpen], ['manual', 'navManualNoSession', false])
})

test('planNavigation：没发出又没有可发送的内容时如实报失败；入参残缺不抛错', () => {
  for (const draft of ['', '   ', undefined, 42]) {
    const plan = planNavigation({ sessionId: 's_1', sent: false, draft }, ALL)
    assert.deepEqual([plan.status, plan.notice, plan.steps.length], ['failed', 'navNoDraft', 0])
  }
  assert.equal(planNavigation(null, ALL).status, 'failed')
  assert.equal(planNavigation(undefined).status, 'failed')
  assert.equal(planNavigation({ sessionId: 7, sent: 'yes', draft: 'x' }, ALL).sessionId, null, '会话 id 不是字符串时当作没有')
  // 每一种状态的提示都有对应的中文文案
  for (const key of ['navDraftFilled', 'navDraftCopied', 'navSentNoOpen', 'navNoDraft', 'navManual', 'navManualNoSession', 'navOpenFailed']) assert.equal(typeof zh[key], 'string')
})

test('draftOptions：知道专用工作区时替换草稿，落到用户当前工作区时只追加', () => {
  assert.deepEqual(draftOptions('你好', { workspaceId: 'ws_1' }), { prompt: '你好', whenDraftExists: 'replace' })
  assert.deepEqual(draftOptions('你好'), { prompt: '你好', whenDraftExists: 'append' })
  assert.deepEqual(draftOptions('你好', { workspaceId: null, agentPreset: 'cards' }), { prompt: '你好', whenDraftExists: 'append', agentPreset: 'cards' })
})

test('服务桥：服务齐全时按宿主契约调用', async () => {
  const { ctx, calls } = fakeCtx()
  const clipboard = fakeClipboard()
  const host = createHostBridge({ getCtx: () => ctx, env: { clipboard } })
  assert.deepEqual(host.capabilities(), ALL)

  assert.equal(host.openSession('s_1'), true)
  assert.equal(host.startDraftSession('做一张卡片', { workspaceId: 'ws_1' }), true)
  assert.equal(host.startDraftSession('做一张卡片'), true)
  assert.equal(host.showConversation(), true)
  assert.equal(host.showBoard(), true)
  assert.equal(await host.resolveWorkspace('D:/cards'), 'ws_cards')
  assert.equal(await host.syncSessions(), true)
  assert.equal(await host.copyText('abc'), true)
  assert.deepEqual(calls, [
    ['openSession', 's_1'],
    ['startSession', 'ws_1', { prompt: '做一张卡片', whenDraftExists: 'replace' }],
    ['startSession', undefined, { prompt: '做一张卡片', whenDraftExists: 'append' }],
    ['selectPanel', null],
    ['selectPanel', PANEL_ID],
    ['workspaces.create', { path: 'D:/cards' }],
    ['sessions.refresh']
  ])
  assert.deepEqual(clipboard.written, ['abc'])
  assert.equal(PANEL_ID, 'magic-cards')

  // 入参不对时不去碰宿主
  assert.equal(host.openSession(''), false)
  assert.equal(host.openSession(null), false)
  assert.equal(host.startDraftSession(''), false)
  assert.equal(await host.resolveWorkspace(''), null)
  assert.equal(await host.copyText(''), false)
  assert.equal(calls.length, 7)
})

test('服务桥：服务缺失、方法缺失、抛错、上下文本身有问题时都只返回失败，不抛错', async () => {
  const silence = console.warn
  console.warn = () => {}
  try {
    const cases = [
      () => null,
      () => undefined,
      () => ({}),
      () => ({ get: () => undefined }),
      () => ({ get: () => ({}) }),
      () => ({ get () { throw new Error('ctx boom') } }),
      () => { throw new Error('no ctx') },
      () => ({ get: () => new Proxy({}, { get () { throw new Error('getter boom') } }) })
    ]
    for (const getCtx of cases) {
      const host = createHostBridge({ getCtx, env: { clipboard: null } })
      assert.deepEqual(host.capabilities(), NONE)
      assert.equal(host.openSession('s_1'), false)
      assert.equal(host.startDraftSession('x'), false)
      assert.equal(host.showBoard(), false)
      assert.equal(host.showConversation(), false)
      assert.equal(await host.resolveWorkspace('D:/cards'), null)
      assert.equal(await host.syncSessions(), false)
      assert.equal(await host.copyText('x'), false)
      assert.equal((await host.navigate({ sessionId: 's_1', sent: true })).status, 'stay')
      assert.equal(typeof host.describe(), 'object')
    }

    // 方法存在但调用时抛错
    const { ctx, calls } = fakeCtx({ broken: ['openSession', 'startSession', 'selectPanel', 'workspaces.create', 'sessions.refresh'] })
    const host = createHostBridge({ getCtx: () => ctx, env: { clipboard: fakeClipboard(false) } })
    assert.equal(host.capabilities().openSession, true, '方法在就算可用，调用失败由调用时兜住')
    assert.equal(host.openSession('s_1'), false)
    assert.equal(host.startDraftSession('x'), false)
    assert.equal(host.showConversation(), false)
    assert.equal(await host.resolveWorkspace('D:/cards'), null)
    assert.equal(await host.syncSessions(), false)
    assert.equal(await host.copyText('x'), false)
    assert.equal(calls.length, 5)

    // 工作区服务返回的不是约定的结构
    const odd = createHostBridge({ getCtx: () => ({ get: () => ({ create: async () => ({ id: 'x' }) }) }), env: { clipboard: null } })
    assert.equal(await odd.resolveWorkspace('D:/cards'), null)
  } finally {
    console.warn = silence
  }
})

test('服务桥：同步会话列表超时就放弃，不拖住导航', async () => {
  const { ctx } = fakeCtx({ refresh: () => new Promise(() => {}) })
  const host = createHostBridge({ getCtx: () => ctx, env: { clipboard: null, syncTimeoutMs: 20 } })
  const started = Date.now()
  assert.equal(await host.syncSessions(), false)
  assert.ok(Date.now() - started < 1000)
  const plan = await host.navigate({ sessionId: 's_1', sent: true })
  assert.equal(plan.status, 'navigated', '同步没等到也照常打开会话')
})

test('navigate：各分支实际调用了哪些宿主方法', async () => {
  // 已发出：同步列表 → 打开会话 → 切回会话视图
  let env = fakeCtx()
  let host = createHostBridge({ getCtx: () => env.ctx, env: { clipboard: fakeClipboard() } })
  assert.equal((await host.navigate({ sessionId: 's_1', sent: true, draft: 'x', cwd: 'D:/cards' })).status, 'navigated')
  assert.deepEqual(env.calls, [['sessions.refresh'], ['openSession', 's_1'], ['selectPanel', null]])

  // 没发出、没有会话：解析专用工作区 → 新开空白会话填草稿（替换）→ 切回会话视图
  env = fakeCtx()
  host = createHostBridge({ getCtx: () => env.ctx, env: { clipboard: fakeClipboard() } })
  let plan = await host.navigate({ sessionId: null, sent: false, draft: '做一张卡片', cwd: 'D:/cards' })
  assert.deepEqual([plan.status, plan.notice], ['navigated', 'navDraftFilled'])
  assert.deepEqual(env.calls, [['workspaces.create', { path: 'D:/cards' }], ['startSession', 'ws_cards', { prompt: '做一张卡片', whenDraftExists: 'replace' }], ['selectPanel', null]])

  // 宿主给了工作区 id：直接用它
  env = fakeCtx()
  host = createHostBridge({ getCtx: () => env.ctx, env: { clipboard: null } })
  await host.navigate({ sessionId: null, sent: false, draft: '做一张卡片', cwd: 'D:/cards', workspaceId: 'ws_host' })
  assert.deepEqual(env.calls, [['startSession', 'ws_host', { prompt: '做一张卡片', whenDraftExists: 'replace' }], ['selectPanel', null]])

  // 工作区解析不出来：落到当前工作区，草稿只追加
  env = fakeCtx({ broken: ['workspaces.create'] })
  host = createHostBridge({ getCtx: () => env.ctx, env: { clipboard: null } })
  const silence = console.warn
  console.warn = () => {}
  try {
    plan = await host.navigate({ sessionId: null, sent: false, draft: '做一张卡片', cwd: 'D:/cards' })
  } finally {
    console.warn = silence
  }
  assert.equal(plan.status, 'navigated')
  assert.deepEqual(env.calls.slice(1), [['startSession', undefined, { prompt: '做一张卡片', whenDraftExists: 'append' }], ['selectPanel', null]])

  // 没发出、会话已建好：打开它 → 在同一个工作区填草稿
  env = fakeCtx()
  host = createHostBridge({ getCtx: () => env.ctx, env: { clipboard: null } })
  plan = await host.navigate({ sessionId: 's_2', sent: false, draft: '改一改', cwd: 'D:/cards', workspaceId: 'ws_host' })
  assert.deepEqual([plan.status, plan.notice], ['navigated', 'navDraftFilled'])
  assert.deepEqual(env.calls, [['sessions.refresh'], ['openSession', 's_2'], ['startSession', 'ws_host', { prompt: '改一改', whenDraftExists: 'replace' }], ['selectPanel', null]])
})

test('navigate：某一步在运行时失败，就关掉那项能力重新决策，一路退到手动复制', async () => {
  const silence = console.warn
  console.warn = () => {}
  try {
    // 打开会话抛错 → 已发出的会话只能留在看板上说明
    let env = fakeCtx({ broken: ['openSession'] })
    let host = createHostBridge({ getCtx: () => env.ctx, env: { clipboard: fakeClipboard() } })
    let plan = await host.navigate({ sessionId: 's_1', sent: true })
    assert.deepEqual([plan.status, plan.notice, plan.canOpen], ['stay', 'navSentNoOpen', false])

    // 填草稿抛错 → 改为复制后打开会话
    env = fakeCtx({ broken: ['startSession'] })
    let clipboard = fakeClipboard()
    host = createHostBridge({ getCtx: () => env.ctx, env: { clipboard } })
    plan = await host.navigate({ sessionId: 's_2', sent: false, draft: '改一改', workspaceId: 'ws_host' })
    assert.deepEqual([plan.status, plan.notice], ['navigated', 'navDraftCopied'])
    assert.deepEqual(clipboard.written, ['改一改'])
    assert.deepEqual(env.calls.at(-1), ['selectPanel', null])

    // 填草稿抛错、剪贴板也被拒绝 → 手动，对话框里还能点「打开会话」
    env = fakeCtx({ broken: ['startSession'] })
    host = createHostBridge({ getCtx: () => env.ctx, env: { clipboard: fakeClipboard(false) } })
    plan = await host.navigate({ sessionId: 's_2', sent: false, draft: '改一改', workspaceId: 'ws_host' })
    assert.deepEqual([plan.status, plan.notice, plan.canOpen, plan.draft], ['manual', 'navManual', true, '改一改'])

    // 没有会话、填草稿抛错 → 手动，新建会话后粘贴
    env = fakeCtx({ broken: ['startSession'] })
    clipboard = fakeClipboard()
    host = createHostBridge({ getCtx: () => env.ctx, env: { clipboard } })
    plan = await host.navigate({ sessionId: null, sent: false, draft: '做一张卡片' })
    assert.deepEqual([plan.status, plan.notice, plan.canOpen], ['manual', 'navManualNoSession', false])
    assert.deepEqual(clipboard.written, [], '手动状态下不擅自动剪贴板，由用户点「复制首条消息」')

    // 切回会话视图失败不影响结果
    env = fakeCtx({ broken: ['selectPanel'] })
    host = createHostBridge({ getCtx: () => env.ctx, env: { clipboard: null } })
    assert.equal((await host.navigate({ sessionId: 's_1', sent: true })).status, 'navigated')
  } finally {
    console.warn = silence
  }
})

test('服务桥：describe 只读属性做探测，不调用任何宿主方法；bindHost 绑定与解除', () => {
  const { ctx, calls } = fakeCtx()
  const host = createHostBridge({ getCtx: () => ctx, env: { clipboard: null } })
  const info = host.describe()
  assert.deepEqual(info.uiWorkspace, { openSession: 'function', startSession: 'function', openWorkspace: 'undefined', connectWorkspace: 'undefined' })
  assert.deepEqual(info.layout, { selectPanel: 'function', beginNavigation: 'undefined' })
  assert.deepEqual(info.workspaces, { create: 'function' })
  assert.deepEqual(info.sessions, ['binding', 'refresh', 'retain'])
  assert.equal(info.bound, true)
  assert.equal(info.capabilities.clipboard, false)
  assert.equal(calls.length, 0, '探测不创建会话、不切换面板')
  assert.doesNotThrow(() => JSON.stringify(info))

  const empty = createHostBridge({ getCtx: () => null, env: { clipboard: null } }).describe()
  assert.deepEqual([empty.bound, empty.uiWorkspace, empty.layout, empty.sessions], [false, null, null, null])

  // 原型上的方法也列得出来；会抛错的 getter 只跳过它自己
  class Face { open () {} get bad () { throw new Error('x') } }
  assert.deepEqual(methodNames(Object.assign(new Face(), { own () {}, value: 1 })), ['open', 'own'])
  assert.equal(methodNames(null), null)
  assert.equal(methodNames('text'), null)

  assert.equal(safeGet({ get: name => (name === 'a' ? 1 : null) }, 'a'), 1)
  assert.equal(safeGet({ get: () => null }, 'a'), undefined)
  assert.equal(safeGet(null, 'a'), undefined)

  // 页面用的单例：绑定前什么都做不了，绑定后可用，解除后又回到不可用；旧的解除函数不会误伤新绑定
  assert.equal(hostBridge.openSession('s_1'), false)
  const off = bindHost(ctx)
  assert.equal(hostBridge.openSession('s_1'), true)
  const other = fakeCtx()
  const offOther = bindHost(other.ctx)
  off()
  assert.equal(hostBridge.openSession('s_9'), true)
  assert.deepEqual(other.calls, [['openSession', 's_9']])
  offOther()
  assert.equal(hostBridge.openSession('s_1'), false)
})

test('模板：宿主列表的整理与内置兜底', () => {
  assert.equal(TEMPLATES.length, 8)
  assert.deepEqual(TEMPLATES.map(item => `${zh[item.key]} ${item.icon}`), ['系统监控 cpu', '网页监控 globe', '接口数据 api', '订阅源 rss', '倒计时 timer', 'AI 摘要 spark', '本机命令 term', '便签 note'])
  for (const item of TEMPLATES) assert.ok(zh[item.hintKey].length > 8, `${item.id} 要有示例描述`)

  for (const bad of [null, undefined, {}, { list: 'x' }, { list: [] }, { list: [null, 3, { label: '没有 id' }, { id: '' }] }]) assert.equal(normalizeTemplates(bad), null)
  const remote = normalizeTemplates({ list: [{ id: 'system', label: '系统', icon: 'cpu', hint: '宿主给的示例' }, { id: 'system', label: '重复的' }, { id: 'stock', label: '股票', icon: 7, hint: null }] })
  assert.deepEqual(remote, [{ id: 'system', label: '系统', icon: 'cpu', hint: '宿主给的示例' }, { id: 'stock', label: '股票', icon: '', hint: '' }])

  const fallback = viewTemplates(null)
  assert.deepEqual(fallback.map(item => item.id), ['system', 'web', 'api', 'feed', 'countdown', 'ai', 'command', 'note'])
  assert.deepEqual(fallback[0], { id: 'system', label: '系统监控', icon: 'cpu', hint: zh.tplSystemHint })

  const view = viewTemplates(remote)
  assert.deepEqual(view[0], { id: 'system', label: '系统监控', icon: 'cpu', hint: '宿主给的示例' }, '内置模板的名称用本地文案，示例以宿主的为准')
  assert.deepEqual(view[1], { id: 'stock', label: '股票', icon: 'spark', hint: '' }, '宿主新增的模板用它自己的名称')
  assert.equal(viewTemplates([{ id: 'x', label: '', icon: '', hint: '' }])[0].label, 'x')
})

test('模板：点选、再点取消、已有内容时先确认是否覆盖', () => {
  const [system, web] = viewTemplates(null)
  const empty = { text: '', template: null, filled: null }

  // 描述为空：直接填入并记住所选模板
  const first = pickTemplate(empty, system)
  assert.deepEqual(first, { type: 'apply', state: { text: system.hint, template: 'system', filled: system.hint } })
  assert.deepEqual(pickTemplate({ ...empty, text: '  \n ' }, system).type, 'apply', '只有空白也算空')

  // 没改过模板填的内容：换模板不用确认
  assert.deepEqual(pickTemplate(first.state, web), { type: 'apply', state: { text: web.hint, template: 'web', filled: web.hint } })

  // 再点同一个：取消选择；没改过就清空，改过就保留
  assert.deepEqual(pickTemplate(first.state, system), { type: 'apply', state: empty })
  const edited = { ...first.state, text: `${system.hint}，再加上网速` }
  assert.deepEqual(pickTemplate(edited, system), { type: 'apply', state: { text: edited.text, template: null, filled: null } })

  // 用户自己写了内容：先确认；确认后覆盖
  const typed = { text: '看一下 D 盘还剩多少', template: null, filled: null }
  assert.deepEqual(pickTemplate(typed, system), { type: 'confirm' })
  assert.deepEqual(pickTemplate(edited, web), { type: 'confirm' }, '改过模板填的内容再换模板，同样要确认')
  assert.deepEqual(applyTemplate(typed, system), { text: system.hint, template: 'system', filled: system.hint })

  // 模板没有示例文字：只记住选了它，描述不动、也不用确认
  const bare = { id: 'stock', hint: '' }
  assert.deepEqual(pickTemplate(typed, bare), { type: 'apply', state: { text: typed.text, template: 'stock', filled: null } })
})

test('sessionBody：新建带描述与模板，改卡带卡片 id；描述去空白，空的不带', () => {
  assert.deepEqual(sessionBody({ kind: 'create', prompt: '  做一张卡片 \n', template: 'web' }), { kind: 'create', prompt: '做一张卡片', template: 'web' })
  assert.deepEqual(sessionBody({ kind: 'create', prompt: '做一张卡片', template: null }), { kind: 'create', prompt: '做一张卡片' })
  assert.deepEqual(sessionBody({ kind: 'modify', cardId: 'c_1', prompt: '   ' }), { kind: 'modify', cardId: 'c_1' })
  assert.deepEqual(sessionBody({ kind: 'modify', cardId: 'c_1', prompt: '改成 10 分钟', template: 'web' }), { kind: 'modify', cardId: 'c_1', prompt: '改成 10 分钟' }, '改卡不带模板')
  assert.deepEqual(sessionBody({ kind: 'modify', cardId: 'c_1' }), { kind: 'modify', cardId: 'c_1' })
})

test('sessionBody：选了具体模型才带 model，跟随 DSH 默认时不带；新建与改卡都可以带', () => {
  const model = { provider: 'deepseek', id: 'deepseek-chat', effort: 'high' }
  assert.deepEqual(sessionBody({ kind: 'create', prompt: '做一张卡片', template: 'web', projectId: 'ws_1', model }), { kind: 'create', prompt: '做一张卡片', template: 'web', projectId: 'ws_1', model })
  assert.deepEqual(sessionBody({ kind: 'modify', cardId: 'c_1', model: { provider: 'deepseek', id: 'deepseek-lite' } }), { kind: 'modify', cardId: 'c_1', model: { provider: 'deepseek', id: 'deepseek-lite' } }, '没有强度档位的模型不带 effort')
  assert.deepEqual(sessionBody({ kind: 'create', prompt: 'x', model: { provider: 'p', id: 'm', effort: null, label: '多余的字段' } }), { kind: 'create', prompt: 'x', model: { provider: 'p', id: 'm' } }, '只带宿主认的三个字段')
  assert.notEqual(sessionBody({ kind: 'create', prompt: 'x', model }).model, model, '请求体里是副本')
  for (const none of [null, undefined, '', 'deepseek-chat', [], {}, { provider: 'p' }, { id: 'm' }, { provider: '', id: 'm' }, { provider: 'p', id: 7 }]) {
    assert.deepEqual(sessionBody({ kind: 'create', prompt: 'x', model: none }), { kind: 'create', prompt: 'x' }, JSON.stringify(none))
  }
})

test('接口：GET /templates、GET /models 与 POST /sessions 的请求形态', async () => {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init })
    return { status: 200, json: async () => ({ code: 0, msg: 'success', data: { ok: true } }) }
  }
  await api.listTemplates()
  await api.createSession({ kind: 'modify', cardId: 'c_1' })
  assert.deepEqual([calls[0].url, calls[0].init.method, calls[0].init.body], ['/api/dsh-magic-cards/templates', 'GET', undefined])
  assert.deepEqual([calls[1].url, calls[1].init.method, calls[1].init.headers['content-type']], ['/api/dsh-magic-cards/sessions', 'POST', 'application/json'])
  assert.deepEqual(JSON.parse(calls[1].init.body), { kind: 'modify', cardId: 'c_1' })
  await api.listModels()
  assert.deepEqual([calls[2].url, calls[2].init.method, calls[2].init.body], ['/api/dsh-magic-cards/models', 'GET', undefined])
  await api.createSession({ kind: 'create', prompt: 'x', model: { provider: 'deepseek', id: 'deepseek-chat', effort: 'high' } })
  assert.deepEqual(JSON.parse(calls[3].init.body), { kind: 'create', prompt: 'x', model: { provider: 'deepseek', id: 'deepseek-chat', effort: 'high' } })
})

const cardOf = (id, extra = {}) => ({ id, title: `卡片 ${id}`, tags: [], hidden: false, pinned: false, layout: { x: 1, y: 1, w: 3, h: 2 }, sources: [], onClick: { type: 'detail' }, createdAt: '2026-12-24T10:00:00.000Z', createdBy: 'user', ...extra })
const entryOf = (id, extra, runtime) => normalizeEntry({ card: cardOf(id, extra), runtime })

/**
 * 搭一个看板：session 是 POST /sessions 的结果（或要抛的错误），plan 是服务桥导航后给出的结论
 */
function setup ({ session, plan, templates, copyOk = true, openOk = true } = {}) {
  const calls = []
  const fakeApi = {
    listCards: async () => ({ list: [] }),
    listTemplates: async () => {
      calls.push(['listTemplates'])
      if (templates instanceof Error) throw templates
      return templates
    },
    createSession: async body => {
      calls.push(['createSession', body])
      if (session instanceof Error) throw session
      return session
    }
  }
  const host = {
    navigate: async result => {
      calls.push(['navigate', result])
      if (plan instanceof Error) throw plan
      return typeof plan === 'function' ? plan(result) : plan
    },
    copyText: async text => { calls.push(['copyText', text]); return copyOk },
    openSession: id => { calls.push(['openSession', id]); return openOk },
    showConversation: () => { calls.push(['showConversation']); return true }
  }
  const store = createBoardStore({ api: fakeApi, initial: { status: 'ready', list: [entryOf('a')] }, storage: null })
  const actions = createBoardActions({ store, api: fakeApi, host })
  return { store, actions, calls, toast: () => store.getState().toast }
}

test('操作：新建与改卡提交的请求体，成功后只需关对话框', async () => {
  const done = { status: 'navigated', notice: null, steps: [], sessionId: 's_1', draft: '', canOpen: true }
  const { actions, calls, toast, store } = setup({ session: { sessionId: 's_1', sent: true, draft: '（完整的首条消息）', cwd: 'D:/cards', workspaceId: 'ws_1' }, plan: done })
  store.setViewing(Date.now())

  assert.deepEqual(await actions.startAiSession({ kind: 'create', prompt: ' 每 5 分钟看一下官网 ', template: 'web' }), { ok: true })
  assert.deepEqual(calls[0], ['createSession', { kind: 'create', prompt: '每 5 分钟看一下官网', template: 'web' }])
  assert.deepEqual(calls[1], ['navigate', { sessionId: 's_1', sent: true, draft: '（完整的首条消息）', cwd: 'D:/cards', workspaceId: 'ws_1' }], '宿主的结果原样交给导航')
  assert.equal(toast(), null, '顺利跳走时不需要提示')

  assert.deepEqual(await actions.startAiSession({ kind: 'modify', cardId: 'a', prompt: '' }), { ok: true })
  assert.deepEqual(calls[2], ['createSession', { kind: 'modify', cardId: 'a' }])
  assert.deepEqual(await actions.startAiSession({ kind: 'modify', cardId: 'a', prompt: '换成折线图' }), { ok: true })
  assert.deepEqual(calls[4], ['createSession', { kind: 'modify', cardId: 'a', prompt: '换成折线图' }])
})

test('操作：宿主没给首条消息的原文时用用户写的那句兜底；接口失败时把原因交还对话框', async () => {
  const bare = setup({ session: { sessionId: null, sent: false, draft: '', cwd: '' }, plan: result => planNavigation(result, {}) })
  const result = await bare.actions.startAiSession({ kind: 'create', prompt: '做一张便签' })
  assert.equal(bare.calls[1][1].draft, '做一张便签')
  assert.deepEqual(result.manual.draft, '做一张便签')

  // 改卡没写要求、宿主也没给内容：没有东西可发
  const nothing = setup({ session: { sessionId: 's_1', sent: false }, plan: res => planNavigation(res, ALL) })
  assert.deepEqual(await nothing.actions.startAiSession({ kind: 'modify', cardId: 'a' }), { ok: false, message: 'DSH 没有返回要发送的内容，请重试' })

  for (const data of [null, undefined, 'x']) {
    const odd = setup({ session: data, plan: res => planNavigation(res, {}) })
    assert.equal((await odd.actions.startAiSession({ kind: 'create', prompt: '做一张便签' })).manual.draft, '做一张便签', '响应不是对象时不抛错')
  }

  const down = setup({ session: new api.ApiError('HTTP 404', { kind: 'http', status: 404 }) })
  const failed = await down.actions.startAiSession({ kind: 'create', prompt: '做一张便签' })
  assert.equal(failed.ok, false)
  assert.match(failed.message, /服务暂时不可用/, '宿主还没重载插件时说清楚原因')
  assert.equal(down.calls.length, 1, '没有会话就不导航')

  const refused = setup({ session: new api.ApiError('会话功能未装配', { kind: 'api', status: 503, code: 1503 }) })
  assert.deepEqual(await refused.actions.startAiSession({ kind: 'create', prompt: 'x' }), { ok: false, message: '会话功能未装配' })
})

test('操作：需要手动发送时给出原文、原因与能否打开会话；导航本身抛错也退到手动', async () => {
  const session = { sessionId: 's_2', sent: false, draft: '请修改卡片 a', cwd: 'D:/cards', reason: '会话服务没有响应' }
  const manual = setup({ session, plan: res => planNavigation(res, { openSession: true }) })
  const result = await manual.actions.startAiSession({ kind: 'modify', cardId: 'a', prompt: '改一改' })
  assert.deepEqual(result, { ok: false, manual: { notice: 'navManual', reason: '会话服务没有响应', draft: '请修改卡片 a', sessionId: 's_2', canOpen: true } })
  assert.equal(manual.toast().text, '会话已创建，但首条消息没有自动发出。请复制下面的内容，打开会话后粘贴发送。')

  const crashed = setup({ session: { ...session, sessionId: null, reason: undefined }, plan: new Error('navigate boom') })
  assert.deepEqual(await crashed.actions.startAiSession({ kind: 'create', prompt: '做一张卡片' }), { ok: false, manual: { notice: 'navManualNoSession', reason: '', draft: '请修改卡片 a', sessionId: null, canOpen: false } })
  assert.equal(crashed.toast().text, '没能自动打开会话。请复制下面的内容，新建一个会话后粘贴发送。')
})

test('操作：导航后的提示只在看板还显示着时出现；已发出但跳不过去时如实说明', async () => {
  const filled = { status: 'navigated', notice: 'navDraftFilled', steps: [], sessionId: null, draft: 'x', canOpen: false }
  const shown = setup({ session: { sessionId: null, sent: false, draft: 'x' }, plan: filled })
  shown.store.setViewing(Date.now())
  assert.deepEqual(await shown.actions.startAiSession({ kind: 'create', prompt: 'x' }), { ok: true })
  assert.equal(shown.toast().text, '已填入输入框，按回车发送')

  // 看板已经卸载（主区切走了）：不往单例仓库里留提示，免得下次回来时冒出一条过期的话
  const gone = setup({ session: { sessionId: null, sent: false, draft: 'x' }, plan: filled })
  assert.deepEqual(await gone.actions.startAiSession({ kind: 'create', prompt: 'x' }), { ok: true })
  assert.equal(gone.toast(), null)

  const stay = setup({ session: { sessionId: 's_1', sent: true, draft: 'x' }, plan: res => planNavigation(res, {}) })
  stay.store.setViewing(Date.now())
  assert.deepEqual(await stay.actions.startAiSession({ kind: 'create', prompt: 'x' }), { ok: true })
  assert.equal(stay.toast().text, '会话已创建并开始处理，但没能自动跳转，请从会话列表里打开它')
})

test('操作：选了模型 —— 请求体带 model；没能指定上或走了草稿退路时如实提示，指定成功时不打扰', async () => {
  const model = { provider: 'deepseek', id: 'deepseek-chat', effort: 'high' }
  const done = { status: 'navigated', notice: null, steps: [], sessionId: 's_1', draft: '', canOpen: true }
  const input = { kind: 'create', prompt: '看一下 CPU', model }

  // 指定成功：请求体带上 model，宿主的结果原样交给导航，没有任何提示
  const applied = setup({ session: { sessionId: 's_1', sent: true, draft: 'd', cwd: 'D:/cards', modelApplied: true }, plan: done })
  applied.store.setViewing(Date.now())
  assert.deepEqual(await applied.actions.startAiSession(input), { ok: true })
  assert.deepEqual(applied.calls[0], ['createSession', { kind: 'create', prompt: '看一下 CPU', model }])
  assert.equal(applied.calls[1][1].modelApplied, true)
  assert.equal(applied.toast(), null)

  // 跟随默认：不带 model，宿主的结果里也没有 modelApplied，不提示
  const follow = setup({ session: { sessionId: 's_1', sent: true, draft: 'd' }, plan: done })
  follow.store.setViewing(Date.now())
  await follow.actions.startAiSession({ kind: 'create', prompt: '看一下 CPU', model: null })
  assert.deepEqual(follow.calls[0], ['createSession', { kind: 'create', prompt: '看一下 CPU' }])
  assert.equal(follow.toast(), null)

  // 没指定上：会话照常发起（对话框照常关），提示里带着宿主给的原因，停留得久一些
  const failed = setup({ session: { sessionId: 's_1', sent: true, draft: 'd', modelApplied: false, modelNote: '当前 DSH 版本不支持为插件发起的会话指定模型，将使用默认模型' }, plan: done })
  failed.store.setViewing(Date.now())
  assert.deepEqual(await failed.actions.startAiSession({ kind: 'modify', cardId: 'a', model }), { ok: true })
  assert.equal(failed.toast().text, '未能指定模型，已按默认模型发起（当前 DSH 版本不支持为插件发起的会话指定模型，将使用默认模型）')
  assert.equal(failed.toast().duration, 8000)

  // 看板已经卸载（主区切到会话了）：不往单例仓库里留提示
  const gone = setup({ session: { sessionId: 's_1', sent: true, draft: 'd', modelApplied: false }, plan: done })
  assert.deepEqual(await gone.actions.startAiSession(input), { ok: true })
  assert.equal(gone.toast(), null)

  // 草稿退路：填草稿的提示后面接着说明模型的事
  const filled = setup({ session: { sessionId: 's_2', sent: false, draft: 'd', modelApplied: true }, plan: { status: 'navigated', notice: 'navDraftFilled', steps: [], sessionId: 's_2', draft: 'd', canOpen: true } })
  filled.store.setViewing(Date.now())
  assert.deepEqual(await filled.actions.startAiSession(input), { ok: true })
  assert.equal(filled.toast().text, `已填入输入框，按回车发送 ${zh.modelDraftFallback}`)

  // 需要手动发送：同一条提示里一并说明
  const manual = setup({ session: { sessionId: null, sent: false, draft: 'd', modelApplied: false, modelNote: '会话没有建成，模型未指定' }, plan: res => planNavigation(res, {}) })
  const result = await manual.actions.startAiSession(input)
  assert.equal(result.ok, false)
  assert.equal(result.manual.notice, 'navManualNoSession')
  assert.equal(manual.toast().text, '没能自动打开会话。请复制下面的内容，新建一个会话后粘贴发送。 未能指定模型，已按默认模型发起（会话没有建成，模型未指定）')
})

test('操作：复制首条消息、手动打开会话、模板只拉一次、让 AI 修改的入口', async () => {
  const ok = setup({})
  assert.equal(await ok.actions.copyFirstMessage('首条消息'), true)
  assert.deepEqual(ok.calls[0], ['copyText', '首条消息'])
  assert.equal(ok.toast().text, '已复制到剪贴板')
  assert.equal(ok.actions.openSession('s_1'), true)
  assert.deepEqual(ok.calls.slice(1), [['openSession', 's_1'], ['showConversation']])

  const bad = setup({ copyOk: false, openOk: false })
  assert.equal(await bad.actions.copyFirstMessage('首条消息'), false)
  assert.equal(bad.toast().text, '复制失败：文本已选中，请按 Ctrl+C 复制')
  assert.equal(bad.actions.openSession('s_1'), false)
  assert.equal(bad.toast().text, '没能打开会话，请从会话列表里打开它')
  assert.equal(bad.calls.some(call => call[0] === 'showConversation'), false)

  // 模板：拿到就缓存；失败或为空不缓存，下次再试
  const remote = setup({ templates: { list: [{ id: 'web', label: '网页监控', icon: 'globe', hint: '看官网' }] } })
  assert.deepEqual(await remote.actions.loadTemplates(), [{ id: 'web', label: '网页监控', icon: 'globe', hint: '看官网' }])
  await remote.actions.loadTemplates()
  assert.equal(remote.calls.length, 1)
  const down = setup({ templates: new Error('404') })
  assert.equal(await down.actions.loadTemplates(), null)
  assert.equal(await down.actions.loadTemplates(), null)
  assert.equal(down.calls.length, 2)
  assert.equal(await setup({ templates: { list: [] } }).actions.loadTemplates(), null)

  // 让 AI 修改：弹小输入框；卡片不存在时不弹
  ok.actions.requestAiModify('a')
  assert.deepEqual(ok.store.getState().overlay, { kind: 'aiModify', id: 'a' })
  ok.store.closeOverlay()
  ok.actions.requestAiModify('nope')
  assert.equal(ok.store.getState().overlay, null)
})

test('密钥参数：只有宿主明确说已设置才算；刷新结果不带密钥状态时沿用已知的', () => {
  assert.equal(isSecretSet({ secrets: { token: true } }, 'token'), true)
  for (const runtime of [{ secrets: { token: false } }, { secrets: { token: 'yes' } }, { secrets: {} }, { secrets: null }, {}, null, undefined, { secrets: { other: true } }]) {
    assert.equal(isSecretSet(runtime, 'token'), false)
  }
  assert.equal(isSecretSet({ secrets: { token: true } }, 'toString'), false, '不把原型上的东西当成密钥')

  const store = createBoardStore({ initial: { status: 'ready', list: [entryOf('a', {}, { secrets: { token: true } })] }, storage: null })
  assert.deepEqual(store.getEntry('a').runtime.secrets, { token: true })
  store.setRuntime('a', { data: { main: 1 }, status: {}, history: {}, pendingAuth: [] })
  assert.deepEqual(store.getEntry('a').runtime.secrets, { token: true }, '点一次刷新不会变成未设置')
  assert.deepEqual(store.getEntry('a').runtime.data, { main: 1 })
  store.setRuntime('a', { data: {}, secrets: { token: false } })
  assert.deepEqual(store.getEntry('a').runtime.secrets, { token: false }, '宿主给了就以宿主为准')
  store.applyCardData({ id: 'a', sourceId: 'main', data: { v: 2 }, status: { ok: true, at: 1 } })
  assert.deepEqual(store.getEntry('a').runtime.secrets, { token: false }, '数据推送不影响密钥状态')
})

test('pickSpotlight：只认看板显示期间新出现、由 AI 创建的卡片', () => {
  const since = Date.parse('2026-12-24T10:00:00.000Z')
  const at = minutes => new Date(since + minutes * 60000).toISOString()
  const before = [entryOf('old')]
  const pick = cards => pickSpotlight(before, [...before, ...cards], since)
  assert.equal(pick([entryOf('n1', { createdBy: 'ai', createdAt: at(1) })]), 'n1')
  assert.equal(pick([entryOf('n1', { createdBy: 'user', createdAt: at(1) })]), null, '用户自己建的（复制、导入）不打扰')
  assert.equal(pick([entryOf('n1', { createdBy: 'ai', createdAt: at(-1) })]), null, '切走期间建好的不算')
  assert.equal(pick([entryOf('n1', { createdBy: 'ai', createdAt: at(0) })]), null, '恰好等于挂载时刻不算')
  assert.equal(pick([entryOf('n1', { createdBy: 'ai', createdAt: 'not a date' })]), null)
  assert.equal(pick([entryOf('n1', { createdBy: 'ai', createdAt: at(1), hidden: true })]), null, '隐藏的卡片看不到，不用高亮')
  assert.equal(pick([entryOf('n1', { createdBy: 'ai', createdAt: at(1) }), entryOf('n2', { createdBy: 'ai', createdAt: at(3) }), entryOf('n3', { createdBy: 'ai', createdAt: at(2) })]), 'n2', '同时冒出几张时取最新的')
  assert.equal(pickSpotlight([entryOf('n1', { createdBy: 'ai', createdAt: at(1) })], [entryOf('n1', { createdBy: 'ai', createdAt: at(1) })], since), null, '已经在看板上的不重复高亮')
  assert.equal(pickSpotlight([], [], since), null)
})

test('仓库：看板显示期间刷新出 AI 新卡片才高亮；没在显示、或首次加载时不高亮', async () => {
  const mounted = Date.parse('2026-12-24T10:00:00.000Z')
  const fresh = (id, minutes, by = 'ai') => entryOf(id, { createdBy: by, createdAt: new Date(mounted + minutes * 60000).toISOString() })
  let remote = [entryOf('a')]
  const store = createBoardStore({ api: { listCards: async () => ({ list: remote }) }, storage: null })

  // 首次加载：所有卡片都是「新出现」的，不高亮
  remote = [entryOf('a'), fresh('early', 1)]
  store.setViewing(mounted)
  assert.equal(store.isViewing(), true)
  await store.load()
  assert.equal(store.getState().spotlight, null)

  // 看板显示着，宿主推来「有新卡片」，刷新后高亮它
  remote = [...remote, fresh('n1', 2)]
  await store.load()
  const first = store.getState().spotlight
  assert.deepEqual([first.id, typeof first.seq], ['n1', 'number'])
  assert.equal(store.getBoardState().spotlight, first, '高亮是看板级状态，看板据此滚动')

  // 定时器只清自己那一次
  remote = [...remote, fresh('n2', 3)]
  await store.load()
  const second = store.getState().spotlight
  assert.equal(second.id, 'n2')
  store.clearSpotlight(first.seq)
  assert.equal(store.getState().spotlight, second)
  store.clearSpotlight(second.seq)
  assert.equal(store.getState().spotlight, null)

  // 用户自己复制出来的卡片不高亮
  remote = [...remote, fresh('mine', 4, 'user')]
  await store.load()
  assert.equal(store.getState().spotlight, null)

  // 宿主的时钟比本机快 1 小时：用握手时算出的时钟差对齐，本机时刻之前建的仍然不算
  store.setLive({ clockOffset: 3600000 })
  remote = [...remote, fresh('skew', 30)]
  await store.load()
  assert.equal(store.getState().spotlight, null)
  store.setLive({ clockOffset: 0 })

  // 看板切走：还没播完的高亮收掉；期间建好的卡片回来后不高亮
  remote = [...remote, fresh('n3', 5)]
  await store.load()
  assert.equal(store.getState().spotlight.id, 'n3')
  store.setViewing(null)
  assert.equal(store.isViewing(), false)
  assert.equal(store.getState().spotlight, null)
  remote = [...remote, fresh('away', 6)]
  await store.load()
  assert.equal(store.getState().spotlight, null, '没在显示时不做任何打扰')
  store.setViewing(mounted + 10 * 60000)
  await store.load()
  assert.equal(store.getState().spotlight, null, '回到看板只是照常刷新')
})
