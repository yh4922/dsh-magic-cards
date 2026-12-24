/*
 * @Description: M8 页面端的测试：右侧栏面板（卡片筛选与窄栏排布、会话切换的竞态、可见卡片并集上报、面板自己的浮层）、链接打开方式的决策、插件设置分区（校验与提交体、密码不进入全局状态、授权分组）、文案键一致性与各状态的渲染
 * @Author: Yohann
 * @Date: 2026-12-24 21:10:00
 * @FilePath: /test/client-m8.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ApiError } from '../src/client/api.js'
import { createBoardActions } from '../src/client/board/actions.js'
import { createHostBridge, linkOpenMode, TAB_ID, TAB_KIND } from '../src/client/host.js'
import { en, zh } from '../src/client/i18n.js'
import { createLiveClient, mergeViewIds, VIEW_DEBOUNCE_MS } from '../src/client/live.js'
import { createNotifyStore } from '../src/client/notify.js'
import { createProjectResolver, panelEntries, panelMenuItems, panelScene, projectName } from '../src/client/panel/model.js'
import { createPanelStore } from '../src/client/panel/panelStore.js'
import { watchM8 } from '../src/client/probe.js'
import {
  AI_DAILY_MAX, applyPatch, browserView, FIELDS, fieldSubmit, fieldValue, groupGrants, normalizeSettings, passwordSubmit, recipientSubmit, revokeTarget, togglePatch
} from '../src/client/section/model.js'
import { createPrefsStore } from '../src/client/section/store.js'
import { createBoardStore, normalizeEntry } from '../src/client/store.js'
import { hasOverlap } from '../src/shared/layout.js'
import { normalizeCard } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.cache', 'mcx-test', `m8-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-24T14:00:00+08:00')
const BASE = '/api/dsh-magic-cards'

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const ENTRY = `
export { PanelView, PanelTab } from './src/client/panel/Panel.jsx'
export { HeaderButton, openFromHeader } from './src/client/panel/HeaderButton.jsx'
export { SectionView, SettingsSection } from './src/client/section/Section.jsx'
export { createPrefsStore } from './src/client/section/store.js'
export { createBoardStore } from './src/client/store.js'
`

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'js', sourcefile: 'm8-entry.js' },
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2022',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime', 'react-dom'],
    loader: { '.css': 'text' },
    define: { __MCX_VERSION__: '"test"' },
    logLevel: 'silent'
  })
  ui = await import(pathToFileURL(outfile).href)
})

after(() => {
  try { fs.rmSync(outfile, { force: true }) } catch {}
})

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const tick = () => new Promise(resolve => setImmediate(resolve))
const count = (html, piece) => html.split(piece).length - 1
const PROJECTS = [{ id: 'ws_a', title: '我的项目', path: 'D:\\Project\\alpha' }, { id: 'ws_b', title: '<b>空</b>项目', path: 'D:\\Project\\beta' }]

function cardOf (id, extra = {}) {
  return normalizeCard({ id, title: `卡片 ${id}`, layout: { x: 1, y: 1, w: 3, h: 2 }, view: { type: 'stack', children: [] }, ...extra }, { now: NOW })
}
const entryOf = (id, extra = {}, runtime = {}) => normalizeEntry({ card: cardOf(id, extra), runtime: { data: {}, status: {}, history: {}, pendingAuth: [], ...runtime } })

/** 七张卡片：四张关联 ws_a（其中一张隐藏），一张关联 ws_b，两张不关联 */
function sevenEntries () {
  return [
    entryOf('wide', { projectId: 'ws_a', layout: { x: 1, y: 3, w: 8, h: 3 } }),
    entryOf('other', { projectId: 'ws_b', layout: { x: 9, y: 3, w: 4, h: 2 } }),
    entryOf('small', { projectId: 'ws_a', layout: { x: 1, y: 1, w: 3, h: 2 } }),
    entryOf('free', { layout: { x: 4, y: 1, w: 3, h: 2 } }),
    entryOf('gone', { projectId: 'ws_a', hidden: true, layout: { x: 7, y: 1, w: 3, h: 2 } }),
    entryOf('pin', { projectId: 'ws_a', pinned: true, layout: { x: 1, y: 9, w: 6, h: 2 } }),
    entryOf('free2', { layout: { x: 10, y: 1, w: 3, h: 2 } })
  ]
}

/** 可以手动拨动的定时器 */
function fakeTimers () {
  let now = 0
  let seq = 0
  const jobs = new Map()
  return {
    setTimeout: (fn, ms) => { jobs.set(++seq, { fn, at: now + ms, every: null }); return seq },
    clearTimeout: id => { jobs.delete(id) },
    setInterval: (fn, ms) => { jobs.set(++seq, { fn, at: now + ms, every: ms }); return seq },
    clearInterval: id => { jobs.delete(id) },
    advance (ms) {
      const end = now + ms
      for (;;) {
        const due = [...jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        const [id, job] = due
        now = job.at
        if (job.every === null) jobs.delete(id)
        else job.at += job.every
        job.fn()
      }
      now = end
    }
  }
}

/** 假的 WebSocket：记录发出的帧 */
function fakeSockets () {
  const sockets = []
  class FakeSocket {
    constructor () {
      this.readyState = 0
      this.sent = []
      sockets.push(this)
    }

    send (text) { this.sent.push(JSON.parse(text)) }
    close () { this.readyState = 3 }
    open () { this.readyState = 1; this.onopen?.() }
    receive (frame) { this.onmessage?.({ data: JSON.stringify(frame) }) }
  }
  return { sockets, FakeSocket }
}

// ---------- 面板：卡片筛选与排布 ----------

test('面板的卡片：只要关联到这个项目且没隐藏的；按窄栏规则现排（宽的占满、窄的占一半、置顶在前），不改卡片保存的位置', () => {
  const list = sevenEntries()
  const before = JSON.stringify(list.map(entry => entry.card.layout))
  const entries = panelEntries(list, 'ws_a')
  assert.deepEqual(entries.map(entry => entry.card.id), ['wide', 'small', 'pin'], '顺序与仓库里一致；隐藏的、别的项目的、没关联的都不在')
  const byId = Object.fromEntries(entries.map(entry => [entry.card.id, entry.layout]))
  assert.deepEqual(byId.pin, { x: 1, y: 1, w: 3, h: 2 }, '置顶的排最前；原宽 6 格不超过看板一半，占半行')
  assert.deepEqual(byId.small, { x: 4, y: 1, w: 3, h: 2 }, '原宽 3 格占半行，接在置顶的后面')
  assert.deepEqual(byId.wide, { x: 1, y: 3, w: 6, h: 3 }, '原宽 8 格超过看板一半，占满整行；高度不变')
  assert.equal(hasOverlap(entries.map(entry => ({ id: entry.card.id, ...entry.layout }))), false)
  assert.ok(entries.every(entry => entry.layout.x + entry.layout.w - 1 <= 6), '不超出 6 列')
  assert.equal(JSON.stringify(list.map(entry => entry.card.layout)), before, '卡片保存的位置原封不动')
  assert.equal(entries[0].card, list[0].card, '卡片对象沿用仓库里的，不复制')

  assert.deepEqual(panelEntries(list, 'ws_b').map(entry => [entry.card.id, entry.layout]), [['other', { x: 1, y: 1, w: 3, h: 2 }]])
  assert.deepEqual(panelEntries(list, 'ws_none'), [])
  for (const none of [null, undefined, '', 7]) assert.deepEqual(panelEntries(list, none), [], '没有项目时一张都不显示（包括没关联的）')
  assert.deepEqual(panelEntries(null, 'ws_a'), [])
})

test('面板的状态决策与项目名', () => {
  const ready = { status: 'ready', list: [], error: null }
  const resolved = projectId => ({ status: 'ready', projectId, error: null })
  assert.deepEqual(panelScene({ status: 'idle', projectId: null }, ready, 0), { kind: 'loading' })
  assert.deepEqual(panelScene({ status: 'loading', projectId: null }, ready, 0), { kind: 'loading' }, '还不知道属于哪个项目')
  assert.deepEqual(panelScene({ status: 'error', projectId: null, error: { message: 'x' } }, ready, 3), { kind: 'error', from: 'resolve', error: { message: 'x' } })
  assert.deepEqual(panelScene(resolved(null), { status: 'loading', list: [] }, 0), { kind: 'noProject' }, '不属于任何项目时不必等卡片')
  assert.deepEqual(panelScene(resolved(null), { status: 'error', list: [], error: {} }, 0), { kind: 'noProject' })
  assert.deepEqual(panelScene(resolved('ws_a'), { status: 'loading', list: [] }, 0), { kind: 'loading' })
  assert.deepEqual(panelScene(resolved('ws_a'), { status: 'idle', list: [] }, 0), { kind: 'loading' })
  assert.deepEqual(panelScene(resolved('ws_a'), { status: 'error', list: [], error: { message: 'boom' } }, 0), { kind: 'error', from: 'cards', error: { message: 'boom' } })
  assert.deepEqual(panelScene(resolved('ws_a'), ready, 0), { kind: 'empty' })
  assert.deepEqual(panelScene(resolved('ws_a'), ready, 2), { kind: 'cards' })

  assert.equal(projectName('ws_a', { status: 'ready', list: PROJECTS }), '我的项目')
  assert.equal(projectName('ws_x', { status: 'ready', list: PROJECTS }), null, '项目列表里没有它：界面改用代称')
  assert.equal(projectName('ws_a', { status: 'error', list: [] }), null)
  assert.equal(projectName(null, { list: PROJECTS }), null)
  assert.equal(projectName('ws_a', undefined), null)
})

test('面板的卡片菜单：刷新、让 AI 修改、设置、取消关联、隐藏、删除；待授权时最前面多一项', () => {
  const keys = items => items.filter(item => !item.separator).map(item => item.key)
  assert.deepEqual(keys(panelMenuItems(cardOf('a'), {})), ['refresh', 'ai', 'settings', 'unlink', 'hide', 'delete'])
  const pending = panelMenuItems(cardOf('a'), { pendingAuth: [{}, {}] })
  assert.deepEqual(keys(pending), ['auth', 'refresh', 'ai', 'settings', 'unlink', 'hide', 'delete'])
  assert.deepEqual(pending[0].params, { n: 2 })
  assert.equal(panelMenuItems(cardOf('a'), {}).find(item => item.key === 'delete').danger, true)
  for (const item of pending.filter(entry => !entry.separator)) assert.ok(zh[item.label] && en[item.label], `${item.label} 有中英文案`)
})

// ---------- 面板：会话 → 项目的解析 ----------

test('会话切换时的竞态：每次发起都作废上一次，只采用最后一次请求的结果', async () => {
  const pending = new Map()
  const signals = new Map()
  const api = {
    resolveProject: (sessionId, { signal }) => new Promise((resolve, reject) => {
      pending.set(sessionId, { resolve, reject })
      signals.set(sessionId, signal)
    })
  }
  const seen = []
  const resolver = createProjectResolver({ api, onChange: state => seen.push(state) })

  const first = resolver.run('s1')
  assert.deepEqual(seen.at(-1), { status: 'loading', sessionId: 's1', projectId: null, error: null })
  const second = resolver.run('s2')
  assert.equal(signals.get('s1').aborted, true, '切到下一个会话时取消上一个请求')
  assert.equal(signals.get('s2').aborted, false)
  // 后发的先回来，先发的后回来：界面上只能出现后发的结论
  pending.get('s2').resolve({ projectId: 'ws_b' })
  assert.equal(await second, true)
  pending.get('s1').resolve({ projectId: 'ws_a' })
  assert.equal(await first, false, '过期的结果不采用')
  assert.deepEqual(seen.at(-1), { status: 'ready', sessionId: 's2', projectId: 'ws_b', error: null })
  assert.deepEqual(seen.map(state => `${state.sessionId}:${state.status}`), ['s1:loading', 's2:loading', 's2:ready'])

  // 过期请求晚到的失败同样不采用
  const third = resolver.run('s3')
  const fourth = resolver.run('s4')
  pending.get('s3').reject(new ApiError('boom', { kind: 'network' }))
  assert.equal(await third, false)
  assert.equal(seen.at(-1).status, 'loading')
  pending.get('s4').reject(new ApiError('宿主没有工作区服务', { kind: 'api', status: 503, code: 1503 }))
  assert.equal(await fourth, false)
  assert.deepEqual(seen.at(-1), { status: 'error', sessionId: 's4', projectId: null, error: { message: '宿主没有工作区服务', kind: 'api', status: 503, code: 1503 } })

  // 卸载：作废进行中的请求，之后回来的结果不再触发任何变化
  const fifth = resolver.run('s5')
  const size = seen.length
  resolver.cancel()
  assert.equal(signals.get('s5').aborted, true)
  pending.get('s5').resolve({ projectId: 'ws_a' })
  assert.equal(await fifth, false)
  assert.equal(seen.length, size)
})

test('会话 → 项目：没有会话 id 时不问宿主；宿主说不属于任何项目时为 null；不认识的返回值按 null', async () => {
  const calls = []
  let reply = { projectId: null }
  const seen = []
  const resolver = createProjectResolver({ api: { resolveProject: async id => { calls.push(id); return reply } }, onChange: state => seen.push(state) })
  for (const none of [null, undefined, '', 12]) {
    assert.equal(await resolver.run(none), true)
    assert.deepEqual(seen.at(-1), { status: 'ready', sessionId: null, projectId: null, error: null })
  }
  assert.deepEqual(calls, [])
  assert.equal(await resolver.run('s1'), true)
  assert.equal(seen.at(-1).projectId, null)
  reply = { projectId: 'ws_a' }
  await resolver.run('s1')
  assert.equal(seen.at(-1).projectId, 'ws_a')
  for (const odd of [null, {}, { projectId: 7 }, { projectId: '' }, 'ws_a']) {
    reply = odd
    await resolver.run('s1')
    assert.equal(seen.at(-1).projectId, null)
  }
  assert.deepEqual(calls, ['s1', 's1', 's1', 's1', 's1', 's1', 's1'])
})

// ---------- 面板：实时连接里的可见卡片 ----------

test('mergeViewIds：几处界面视口内的卡片取并集，去重并排序', () => {
  assert.deepEqual(mergeViewIds([['b', 'a'], ['c', 'a'], null, undefined, new Set(['d'])]), ['a', 'b', 'c', 'd'])
  assert.deepEqual(mergeViewIds([['a', 7, null, 'a']]), ['a'])
  assert.deepEqual(mergeViewIds([]), [])
  assert.deepEqual(mergeViewIds(null), [])
})

test('可见卡片并集上报：面板显示时并入自己视口内的卡片，隐藏时撤掉；只有面板显示着也算「有人在看」', async () => {
  const timers = fakeTimers()
  const { sockets, FakeSocket } = fakeSockets()
  let cardLoads = 0
  const store = createBoardStore({ initial: { status: 'ready', list: [entryOf('a')] }, api: { listCards: async () => { cardLoads++; return { list: [entryOf('a')] } }, createCard: async () => ({}) }, storage: null })
  const notify = createNotifyStore({ api: { listNotifications: async () => ({ list: [], unread: 0 }), markNotificationsRead: async () => ({ unread: 0 }) }, isPageVisible: () => true, watchVisibility: () => () => {} })
  const live = createLiveClient({ store, notify, boardShown: false, url: 'ws://host/ws', WebSocketImpl: FakeSocket, timers, isPageVisible: () => true, watchVisibility: () => () => {} })
  const views = () => sockets[0].sent.filter(frame => frame.type === 'view')
  live.start()
  sockets[0].open()
  assert.deepEqual(views(), [{ type: 'view', visible: false, ids: [] }])
  assert.equal(live.isShown(), false)

  // 只有面板显示着：不等防抖，马上告诉宿主可以推数据了
  live.setScope('panel:1', ['c2', 'c1'])
  assert.deepEqual(views().at(-1), { type: 'view', visible: true, ids: ['c1', 'c2'] })
  assert.equal(live.isShown(), true)
  assert.equal(live.isBoardShown(), false)
  sockets[0].receive({ type: 'cards.changed', reason: 'update', ids: ['c1'] })
  await tick()
  assert.equal(cardLoads, 1, '面板显示着时 cards.changed 照常重新拉列表')

  // 面板里滚动：视口变化走防抖；内容没变不重复上报
  live.setScope('panel:1', ['c2', 'c3'])
  assert.equal(views().length, 2, '防抖期间不发')
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.deepEqual(views().at(-1), { type: 'view', visible: true, ids: ['c2', 'c3'] })
  live.setScope('panel:1', ['c3', 'c2', 'c2'])
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.equal(views().length, 3)

  // 看板也挂载了：两边取并集，同一张卡片只报一次
  live.setIds(['c3', 'b1'])
  live.setBoardShown(true)
  assert.deepEqual(views().at(-1), { type: 'view', visible: true, ids: ['b1', 'c2', 'c3'] })
  // 分栏里的第二个面板
  live.setScope('panel:2', ['c9'])
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.deepEqual(views().at(-1).ids, ['b1', 'c2', 'c3', 'c9'])

  // 看板卸载：面板还在，仍然可见，只是并集小了
  live.setBoardShown(false)
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.deepEqual(views().at(-1), { type: 'view', visible: true, ids: ['c2', 'c3', 'c9'] })

  // 面板一个个隐藏：它独占的卡片不再上报；最后一个也没了就马上切回不可见
  live.setScope('panel:1', null)
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.deepEqual(views().at(-1), { type: 'view', visible: true, ids: ['c9'] })
  live.setScope('panel:2', null)
  assert.deepEqual(views().at(-1), { type: 'view', visible: false, ids: [] }, '不等防抖，让宿主马上停推')
  const sent = views().length
  live.setScope('panel:2', null)
  live.setScope('', ['x'])
  live.setScope(7, ['x'])
  timers.advance(VIEW_DEBOUNCE_MS)
  assert.equal(views().length, sent, '重复撤销、不合法的名字都不产生上报')
  sockets[0].receive({ type: 'cards.changed', reason: 'update', ids: ['c1'] })
  await tick()
  assert.equal(cardLoads, 1, '都不显示时不拉卡片列表')
  live.stop()
})

// ---------- 面板自己的浮层与提示 ----------

test('面板的仓库外观：卡片与看板是同一份；浮层与轻提示各面板自己一份，不漏到看板也不互相串', () => {
  const base = createBoardStore({ initial: { status: 'ready', list: [entryOf('a', { projectId: 'ws_a' }), entryOf('b')], projects: { status: 'ready', list: PROJECTS } }, storage: null })
  const one = createPanelStore(base)
  const two = createPanelStore(base)
  let ones = 0
  let twos = 0
  let boards = 0
  one.subscribeBoard(() => ones++)
  const offTwo = two.subscribeBoard(() => twos++)
  base.subscribeBoard(() => boards++)

  assert.equal(one.getBoardState(), one.getBoardState(), '没有变化时快照是同一个对象')
  assert.equal(one.getBoardState().list, base.getBoardState().list)
  assert.equal(one.getEntry('a'), base.getEntry('a'))

  one.openOverlay({ kind: 'menu', id: 'a' })
  assert.deepEqual(one.getBoardState().overlay, { kind: 'menu', id: 'a' })
  assert.equal(two.getBoardState().overlay, null, '另一个面板不受影响')
  assert.equal(base.getBoardState().overlay, null, '看板也不受影响')
  assert.deepEqual([ones, twos, boards], [1, 0, 0], '只通知自己的订阅者')

  // 看板那边的变化（卡片规格、拖拽预览）照样传过来；拖拽预览不显示在面板里
  base.setDraft({ id: 'a', kind: 'move', items: { a: { x: 2, y: 1, w: 3, h: 2 } } })
  assert.equal(one.getBoardState().draft, null)
  base.patchCard('a', { title: '改过的标题' })
  assert.equal(one.getBoardState().list[0].card.title, '改过的标题')
  assert.ok(ones >= 2 && twos >= 1)

  // 看板自己开浮层不会出现在面板里
  base.openOverlay({ kind: 'create' })
  assert.deepEqual(one.getBoardState().overlay, { kind: 'menu', id: 'a' })
  base.closeOverlay()

  const id = one.showToast({ text: '已隐藏' })
  assert.equal(one.getBoardState().toast.text, '已隐藏')
  assert.equal(one.getBoardState().toast.duration, 4000)
  assert.equal(base.getBoardState().toast, null)
  one.dismissToast(id + 1)
  assert.notEqual(one.getBoardState().toast, null, '只收起指定的那一条')
  one.dismissToast(id)
  assert.equal(one.getBoardState().toast, null)

  // 卡片被删：它在面板里开着的浮层跟着关掉
  one.openOverlay({ kind: 'settings', id: 'b' })
  assert.equal(one.removeEntry('b').card.id, 'b')
  assert.equal(one.getBoardState().overlay, null)
  assert.equal(base.getEntry('b'), undefined, '删除作用在共用的列表上')

  // 面板隐藏：浮层与提示一并收掉
  one.openOverlay({ kind: 'detail', id: 'a' })
  one.showToast({ text: 'x' })
  one.setViewing(123)
  assert.equal(one.isViewing(), true)
  assert.equal(base.isViewing(), false, '面板显示着不等于看板显示着')
  one.setViewing(null)
  assert.equal(one.isViewing(), false)
  assert.equal(one.getBoardState().overlay, null)
  assert.equal(one.getBoardState().toast, null)
  assert.equal(one.locateCard('a'), null)

  offTwo()
  const before = twos
  base.patchCard('a', { title: '再改' })
  two.openOverlay({ kind: 'menu', id: 'a' })
  assert.equal(twos, before, '取消订阅后两边的变化都不再通知')
})

// ---------- 链接在哪儿打开 ----------

test('链接打开方式的决策：看板里一律新窗口；面板里动作写明 sidebar 才用右侧栏浏览器', () => {
  assert.equal(linkOpenMode({ surface: 'board', target: 'sidebar' }), 'window')
  assert.equal(linkOpenMode({ surface: 'board', target: 'browser' }), 'window')
  assert.equal(linkOpenMode({ surface: 'panel', target: 'sidebar' }), 'sidebar')
  assert.equal(linkOpenMode({ surface: 'panel', target: 'browser' }), 'window')
  assert.equal(linkOpenMode({ surface: 'panel' }), 'window')
  assert.equal(linkOpenMode({ target: 'sidebar' }), 'window', '不知道在哪个界面时按看板处理')
  assert.equal(linkOpenMode({ surface: 'popup', target: 'sidebar' }), 'window')
  assert.equal(linkOpenMode(), 'window')
})

test('操作：面板里的链接 —— sidebar 交给右侧栏浏览器，打不开退回新窗口；看板里不碰右侧栏、不切主区', async () => {
  const sidebar = []
  const panels = []
  let broken = false
  const hostCtx = {
    get: name => ({
      sidebarRight: { openTab: (kind, options) => { if (broken) throw new Error('no browser tab'); sidebar.push([kind, options]) } },
      layout: { selectPanel: id => panels.push(id) }
    })[name]
  }
  const list = [entryOf('side', { onClick: { type: 'link', url: 'https://x' } }), entryOf('plain', { onClick: { type: 'link', url: 'https://x' } })]
  const replies = {
    side: { client: { type: 'link', url: 'https://example.com/side', target: 'sidebar' } },
    plain: { client: { type: 'link', url: 'https://example.com/plain', target: 'browser' } }
  }
  const make = surface => {
    const opened = []
    const fakeApi = { listCards: async () => ({ list }), createCard: async () => ({}), clickCard: async id => replies[id] }
    const store = createBoardStore({ api: fakeApi, initial: { status: 'ready', list }, storage: null })
    const host = createHostBridge({ getCtx: () => hostCtx, env: { clipboard: null } })
    const actions = createBoardActions({ store, api: fakeApi, host, env: { open: url => opened.push(url) }, ...(surface ? { surface } : {}) })
    return { actions, opened }
  }

  const panel = make('panel')
  assert.equal(await panel.actions.activate('side'), true)
  assert.deepEqual(sidebar, [['browser', { params: { url: 'https://example.com/side' } }]])
  assert.deepEqual(panel.opened, [], '交给右侧栏之后不再另开窗口')
  assert.equal(await panel.actions.activate('plain'), true)
  assert.deepEqual(panel.opened, ['https://example.com/plain'], '没写 sidebar 的照常开新窗口')
  broken = true
  assert.equal(await panel.actions.activate('side'), true)
  assert.deepEqual(panel.opened, ['https://example.com/plain', 'https://example.com/side'], '右侧栏打不开：退回新窗口')
  broken = false

  for (const board of [make('board'), make(undefined)]) {
    assert.equal(await board.actions.activate('side'), true)
    assert.deepEqual(board.opened, ['https://example.com/side'])
  }
  assert.equal(sidebar.length, 1, '看板里不碰右侧栏')
  assert.deepEqual(panels, [], '任何情况下都不为了开链接切换主区')
})

test('宿主服务桥：打开右侧栏的魔法卡片页签；顶栏按钮打不开页签时退到完整看板', () => {
  const calls = []
  let mode = 'ok'
  const ctx = {
    get: name => ({
      sidebarRight: mode === 'none' ? undefined : { openTab: (kind, options) => { if (mode === 'throw') throw new Error('kind is not registered'); calls.push(['openTab', kind, options]) } },
      layout: mode === 'nolayout' ? undefined : { selectPanel: id => calls.push(['selectPanel', id]) }
    })[name]
  }
  const host = createHostBridge({ getCtx: () => ctx, env: { clipboard: null } })
  assert.equal(TAB_KIND, 'magic-cards')
  assert.equal(TAB_ID, 'dsh-magic-cards')
  assert.equal(host.openPanelTab(), true)
  assert.deepEqual(calls, [['openTab', 'magic-cards', undefined]])
  assert.equal(ui.openFromHeader(host), 'tab')

  calls.length = 0
  mode = 'throw'
  assert.equal(host.openPanelTab(), false, '页签类型没注册上时宿主会抛错：自己消化')
  assert.equal(host.openInSidebar('https://example.com'), false)
  assert.deepEqual(calls, [], '打不开右侧栏浏览器时不再切主区重试')
  assert.equal(ui.openFromHeader(host), 'board')
  assert.deepEqual(calls, [['selectPanel', 'magic-cards']])

  mode = 'none'
  assert.equal(host.openPanelTab(), false)
  assert.equal(host.openInSidebar('https://example.com'), false)
  assert.equal(host.describe().sidebarRight, null)
  assert.equal(host.describe().sidebarRightTabs, null)
  assert.equal(createHostBridge({ getCtx: () => null }).openPanelTab(), false)
  assert.equal(ui.openFromHeader({ openPanelTab: () => { throw new Error('x') }, showBoard: () => false }), 'none')
})

// ---------- 设置分区：模型 ----------

test('设置的整理：固定形状，缺的补默认值，没有任何密钥字段', () => {
  const empty = normalizeSettings(null)
  assert.deepEqual(empty, {
    notify: { desktop: true, toast: true },
    ai: { dailyLimit: 50, usedToday: 0 },
    smtp: { host: '', port: 465, secure: true, user: '', from: '' },
    smtpPasswordSet: false,
    browser: { egoPath: '', path: '', found: false, running: null, version: '' },
    dev: { diagnostics: false, forced: false },
    platform: ''
  })
  const full = normalizeSettings({
    notify: { desktop: false, toast: false, desktopAppId: 'x' },
    ai: { dailyLimit: 0, usedToday: 12 },
    smtp: { host: 'smtp.example.com', port: 587, secure: false, user: 'me@example.com', from: 'Bot <bot@example.com>', password: 'leak' },
    smtpPasswordSet: true,
    smtpPassword: 'leak',
    browser: { egoPath: 'D:\\ego\\ego-browser.exe', path: 'D:\\ego\\ego-browser.exe', found: true, running: false, version: '0.6.5' },
    dev: { diagnostics: true, forced: true },
    platform: 'win32'
  })
  assert.deepEqual(full.notify, { desktop: false, toast: false })
  assert.deepEqual(full.ai, { dailyLimit: 0, usedToday: 12 }, '上限 0 是合法值（停用），不能被当成缺省')
  assert.equal(full.smtp.port, 587)
  assert.equal(full.smtpPasswordSet, true)
  assert.equal(JSON.stringify(full).includes('leak'), false, '不认识的字段（哪怕叫 password）不带进状态')
  assert.equal(full.browser.running, false)
  assert.deepEqual(full.dev, { diagnostics: true, forced: true })
  for (const odd of [{ ai: { dailyLimit: -1, usedToday: 1.5 } }, { ai: 'x', smtp: [], notify: null }, { smtp: { port: 70000 } }, { smtp: { port: '25' } }]) {
    const fixed = normalizeSettings(odd)
    assert.equal(fixed.ai.dailyLimit, 50)
    assert.equal(fixed.ai.usedToday, 0)
    assert.equal(fixed.smtp.port, 465)
  }
  assert.equal(normalizeSettings({ browser: { running: 'yes' } }).browser.running, null)
})

test('设置表单的校验与提交体：没改不提交、不合法就地提示、合法时只带改动的那一项', () => {
  const settings = normalizeSettings({ ai: { dailyLimit: 50, usedToday: 3 }, smtp: { host: 'smtp.example.com', port: 465, secure: true, user: 'me', from: '' }, browser: { egoPath: '' } })
  assert.equal(fieldValue('ai.dailyLimit', settings), '50')
  assert.equal(fieldValue('smtp.host', settings), 'smtp.example.com')
  assert.equal(fieldValue('smtp.port', settings), '465')
  assert.equal(fieldValue('browser.egoPath', settings), '')
  assert.equal(fieldValue('nope', settings), '')

  // 每日次数上限
  assert.deepEqual(fieldSubmit('ai.dailyLimit', ' 80 ', settings), { action: 'save', patch: { ai: { dailyLimit: 80 } }, value: 80 })
  assert.deepEqual(fieldSubmit('ai.dailyLimit', '0', settings), { action: 'save', patch: { ai: { dailyLimit: 0 } }, value: 0 })
  assert.deepEqual(fieldSubmit('ai.dailyLimit', String(AI_DAILY_MAX), settings).patch, { ai: { dailyLimit: 1000 } })
  assert.deepEqual(fieldSubmit('ai.dailyLimit', '50', settings), { action: 'none' }, '值没变不提交')
  assert.deepEqual(fieldSubmit('ai.dailyLimit', '050', settings), { action: 'none' })
  for (const bad of ['', '  ', '-1', '1001', '12.5', '1e2', '0x10', 'abc', '１２', '99999999999999999999']) {
    assert.deepEqual(fieldSubmit('ai.dailyLimit', bad, settings), { action: 'invalid', error: 'setErrInt', params: { min: 0, max: 1000 } }, `「${bad}」不是 0–1000 的整数`)
  }

  // 端口
  assert.deepEqual(fieldSubmit('smtp.port', '587', settings), { action: 'save', patch: { smtp: { port: 587 } }, value: 587 })
  assert.deepEqual(fieldSubmit('smtp.port', '0', settings), { action: 'invalid', error: 'setErrInt', params: { min: 1, max: 65535 } })
  assert.equal(fieldSubmit('smtp.port', '65536', settings).action, 'invalid')
  assert.equal(fieldSubmit('smtp.port', '465', settings).action, 'none')

  // 文本：去掉首尾空白，可以清空
  assert.deepEqual(fieldSubmit('smtp.host', '  mail.example.com ', settings), { action: 'save', patch: { smtp: { host: 'mail.example.com' } }, value: 'mail.example.com' })
  assert.deepEqual(fieldSubmit('smtp.user', '', settings), { action: 'save', patch: { smtp: { user: '' } }, value: '' })
  assert.deepEqual(fieldSubmit('smtp.from', '   ', settings), { action: 'none' }, '原来就是空的')
  assert.deepEqual(fieldSubmit('smtp.host', 'x'.repeat(256), settings), { action: 'invalid', error: 'setErrLong', params: { max: 255 } })
  assert.deepEqual(fieldSubmit('smtp.from', 'a@b.c\r\nBcc: x@y.z', settings), { action: 'invalid', error: 'setErrNewline' }, '换行会被当成邮件头的分隔')
  assert.deepEqual(fieldSubmit('smtp.host', 42, settings), { action: 'save', patch: { smtp: { host: '' } }, value: '' }, '不是字符串按空处理')

  // 浏览器路径：留空表示自动查找，否则必须是绝对路径
  assert.deepEqual(fieldSubmit('browser.egoPath', 'D:\\tools\\ego\\ego-browser.exe', settings), { action: 'save', patch: { browser: { egoPath: 'D:\\tools\\ego\\ego-browser.exe' } }, value: 'D:\\tools\\ego\\ego-browser.exe' })
  assert.equal(fieldSubmit('browser.egoPath', '/usr/local/bin/ego-browser', settings).action, 'save')
  assert.equal(fieldSubmit('browser.egoPath', 'c:/ego/ego.exe', settings).action, 'save')
  for (const bad of ['ego-browser.exe', '.\\ego.exe', '~/ego', 'tools\\ego.exe', 'C:ego.exe']) {
    assert.deepEqual(fieldSubmit('browser.egoPath', bad, settings), { action: 'invalid', error: 'setErrPath' }, `「${bad}」不是绝对路径`)
  }
  assert.deepEqual(fieldSubmit('browser.egoPath', '', settings), { action: 'none' })
  assert.deepEqual(fieldSubmit('browser.egoPath', '', normalizeSettings({ browser: { egoPath: 'D:\\x.exe' } })), { action: 'save', patch: { browser: { egoPath: '' } }, value: '' }, '清空 = 改回自动查找')
  assert.equal(fieldSubmit('browser.egoPath', `D:\\${'x'.repeat(1024)}`, settings).error, 'setErrLong')
  assert.deepEqual(fieldSubmit('nope', 'x', settings), { action: 'none' })
  for (const name of Object.keys(FIELDS)) assert.ok(['int', 'text', 'path'].includes(FIELDS[name].type))

  // 开关
  assert.deepEqual(togglePatch('notify.toast', false), { notify: { toast: false } })
  assert.deepEqual(togglePatch('notify.desktop', true), { notify: { desktop: true } })
  assert.deepEqual(togglePatch('smtp.secure', false), { smtp: { secure: false } })
  assert.deepEqual(togglePatch('dev.diagnostics', 'yes'), { dev: { diagnostics: false } }, '只有 true 算开')
  assert.equal(togglePatch('smtp.password', true), null)

  // 乐观更新：只合并认识的段，不改入参
  const next = applyPatch(settings, { ai: { dailyLimit: 9 }, smtpPasswordSet: true, secrets: { x: 1 } })
  assert.equal(next.ai.dailyLimit, 9)
  assert.equal(next.ai.usedToday, 3)
  assert.equal(next.smtpPasswordSet, false)
  assert.equal('secrets' in next, false)
  assert.equal(settings.ai.dailyLimit, 50)
})

test('浏览器抓取的状态说明、发信密码与测试收件人的检查', () => {
  assert.deepEqual(browserView({ found: true, running: true, version: '0.6.5', egoPath: '' }), { tone: 'ok', tag: 'egoTagReady', text: 'egoReadyV', params: { version: '0.6.5' } })
  assert.deepEqual(browserView({ found: true, running: true, version: '' }), { tone: 'ok', tag: 'egoTagReady', text: 'egoReady', params: { version: '' } })
  assert.equal(browserView({ found: true, running: false, version: '0.6.5' }).text, 'egoStoppedV')
  assert.deepEqual([browserView({ found: true, running: false }).tone, browserView({ found: true, running: false }).tag], ['warn', 'egoTagStopped'])
  assert.deepEqual([browserView({ found: true, running: null }).tone, browserView({ found: true, running: null }).text], ['idle', 'egoFound'], '宿主也不知道它在不在运行')
  assert.equal(browserView({ found: false, running: null, egoPath: '' }).text, 'egoMissing')
  assert.equal(browserView({ found: false, running: true, egoPath: 'D:\\nope.exe' }).text, 'egoMissingCustom', '自己填的路径没找到，说法不一样')
  assert.equal(browserView(undefined).tone, 'idle')
  for (const view of [browserView({ found: true, running: true, version: '1' }), browserView({ found: true, running: false }), browserView({ found: true }), browserView({}), browserView({ egoPath: 'x' })]) {
    assert.ok(zh[view.tag] && en[view.tag] && zh[view.text] && en[view.text])
  }

  assert.deepEqual(passwordSubmit(' p@ss word '), { ok: true, body: { value: ' p@ss word ' } }, '密码原样提交，首尾空格也可能是密码的一部分')
  assert.deepEqual(passwordSubmit(''), { ok: false, error: 'setErrPasswordEmpty' })
  assert.deepEqual(passwordSubmit(undefined), { ok: false, error: 'setErrPasswordEmpty' })

  assert.deepEqual(recipientSubmit(' me@example.com '), { ok: true, to: 'me@example.com' })
  assert.deepEqual(recipientSubmit('a@x.io; b@y.io ,c@z.io'), { ok: true, to: 'a@x.io, b@y.io, c@z.io' })
  assert.deepEqual(recipientSubmit(''), { ok: false, error: 'setErrRecipientEmpty' })
  assert.deepEqual(recipientSubmit(' , ; '), { ok: false, error: 'setErrRecipientEmpty' })
  for (const bad of ['me', 'me@', '@example.com', 'a b@example.com', 'a@x.io, nope']) assert.deepEqual(recipientSubmit(bad), { ok: false, error: 'setErrRecipient' })
})

test('授权列表分组：按卡片归组，位置给出可读说明，撤销时有指纹用指纹', () => {
  const card = cardOf('c1', {
    title: '备份笔记目录',
    rules: [{ id: 'r1', when: { field: 'main.ok', op: 'eq', value: false }, actions: [{ type: 'webhook', url: 'https://hooks.example.com/robot/send' }] }],
    view: { type: 'stack', children: [{ type: 'text', text: 'x' }, { type: 'button', label: '立即备份', action: { type: 'command', command: 'robocopy' } }] }
  })
  const data = {
    list: [
      { cardId: 'c1', cardTitle: '备份笔记目录', kind: 'command', where: 'sources.main', value: 'robocopy D:\\notes E:\\backup\\notes /MIR', grantedAt: '2026-12-22T08:40:00.000Z', fingerprint: 'fp1' },
      { cardId: 'c2', cardTitle: '', kind: 'file', where: 'sources.log', value: 'D:\\logs\\app.log', grantedAt: 1766390400000, fingerprint: 'fp2' },
      { cardId: 'c1', cardTitle: '备份笔记目录', kind: 'webhook', where: 'rules.r1.actions.0', value: 'https://hooks.example.com/robot/send', grantedAt: null, fingerprint: '' },
      { cardId: 'c1', cardTitle: '备份笔记目录', kind: 'command', where: 'view.children.1.action', value: 'robocopy', grantedAt: 'not a date', fingerprint: 'fp4' },
      { cardId: 'c1', kind: 'weird', where: 'onClick', value: 42, fingerprint: 'fp5' },
      { cardId: '', kind: 'command', where: 'onClick', value: 'x', fingerprint: 'fp6' },
      { cardId: 'c3', kind: 'command', where: '', value: 'x', fingerprint: '' },
      null,
      'x'
    ]
  }
  const groups = groupGrants(data, id => (id === 'c1' ? card : undefined))
  assert.deepEqual(groups.map(group => [group.cardId, group.cardTitle, group.items.length]), [['c1', '备份笔记目录', 4], ['c2', '', 1]], '组按卡片首次出现的先后；没有卡片 id、既没位置也没指纹的项丢掉')
  const [first, hook, button, odd] = groups[0].items
  assert.deepEqual(first, { key: 'fp1', kind: 'command', where: 'sources.main', whereText: '数据源 main', value: 'robocopy D:\\notes E:\\backup\\notes /MIR', grantedAt: Date.parse('2026-12-22T08:40:00.000Z'), fingerprint: 'fp1' })
  assert.equal(hook.whereText, '第 1 条告警规则的第 1 个动作', '有卡片规格时说得出是第几条规则')
  assert.equal(hook.grantedAt, null)
  assert.equal(button.whereText, '卡片上的按钮「立即备份」')
  assert.equal(button.grantedAt, null, '看不懂的时间不显示')
  assert.deepEqual([odd.kind, odd.value, odd.whereText], ['command', '42', '点击卡片时'], '不认识的类型按本机命令（最严的那一类）处理')
  assert.equal(new Set(groups[0].items.map(item => item.key)).size, 4, '同一组里 key 不重复')
  assert.equal(groups[1].items[0].grantedAt, 1766390400000)

  // 卡片规格拿不到（看板没打开过）时照样能列出来，只是位置说得粗一些
  const bare = groupGrants(data)
  assert.equal(bare[0].items[1].whereText, '告警规则 r1 的第 1 个动作')
  assert.equal(bare[0].items[2].whereText, '卡片上的第 2 个组件（按钮）')
  assert.equal(groupGrants(data, () => { throw new Error('boom') })[0].items.length, 4, '取卡片规格出错不影响列表')
  // 宿主没给标题时用卡片规格里的
  assert.equal(groupGrants({ list: [{ cardId: 'c1', kind: 'file', where: 'sources.a', value: 'x', fingerprint: 'f' }] }, () => card)[0].cardTitle, '备份笔记目录')
  for (const none of [null, undefined, {}, { list: 'x' }, { list: [] }]) assert.deepEqual(groupGrants(none), [])

  assert.deepEqual(revokeTarget(first), { fingerprint: 'fp1' })
  assert.deepEqual(revokeTarget(hook), { where: 'rules.r1.actions.0' }, '宿主没给指纹时按位置撤销')
})

// ---------- 设置分区：仓库 ----------

/** 带假接口的设置仓库：服务端的设置放在 remote 里 */
function setupPrefs ({ remote = {}, fail = {} } = {}) {
  const calls = []
  const server = { settings: normalizeSettings(remote), passwordSet: remote.smtpPasswordSet === true }
  const gates = []
  const fakeApi = {
    getSettings: async () => {
      calls.push(['get'])
      if (fail.get) throw fail.get
      return { ...server.settings, smtpPasswordSet: server.passwordSet }
    },
    updateSettings: async patch => {
      calls.push(['put', patch])
      // 测试可以让某一次保存卡住，观察请求在途时的状态
      if (gates.length > 0) await gates.shift()
      if (fail.put) throw fail.put
      server.settings = applyPatch(server.settings, patch)
      return { ...server.settings, smtpPasswordSet: server.passwordSet }
    },
    setSmtpPassword: async value => {
      calls.push(['password', value])
      if (fail.password) throw fail.password
      server.passwordSet = value !== ''
      return { smtpPasswordSet: server.passwordSet }
    }
  }
  return { store: createPrefsStore({ api: fakeApi }), calls, server, fail, hold: () => { let release; gates.push(new Promise(resolve => { release = resolve })); return release } }
}

test('设置仓库：读取、乐观保存与失败回滚；保存一个接一个地发', async () => {
  const { store, calls, fail, hold } = setupPrefs({ remote: { notify: { desktop: true, toast: true }, ai: { dailyLimit: 50, usedToday: 12 } } })
  let renders = 0
  const off = store.subscribe(() => renders++)
  assert.equal(store.getState().status, 'idle')
  assert.equal(store.toastEnabled(), true, '设置还没读到时轻提示按开着算')
  assert.equal(await store.load(), true)
  assert.equal(store.getState().status, 'ready')
  assert.equal(store.getState().data.ai.usedToday, 12)

  // 乐观更新：请求还没回来界面就已经变了
  const release = hold()
  const saving = store.save({ notify: { toast: false } })
  assert.equal(store.getState().data.notify.toast, false)
  assert.equal(store.toastEnabled(), false)
  // 第二次保存排在第一次后面
  const second = store.save({ ai: { dailyLimit: 80 } })
  await tick()
  assert.deepEqual(calls.filter(call => call[0] === 'put'), [['put', { notify: { toast: false } }]], '上一次没回来之前不发下一次')
  release()
  assert.deepEqual(await saving, { ok: true })
  assert.deepEqual(await second, { ok: true })
  assert.deepEqual(calls.filter(call => call[0] === 'put').map(call => call[1]), [{ notify: { toast: false } }, { ai: { dailyLimit: 80 } }])
  assert.deepEqual([store.getState().data.notify.toast, store.getState().data.ai.dailyLimit], [false, 80])

  // 宿主拒绝：只把这次改的那一项改回去，并把原因交还给界面
  fail.put = new ApiError('ai.dailyLimit 必须是 0–1000 的整数', { kind: 'api', status: 400, code: 1400 })
  const failed = await store.save({ ai: { dailyLimit: 5000 } })
  assert.equal(failed.ok, false)
  assert.equal(failed.error.message, 'ai.dailyLimit 必须是 0–1000 的整数')
  assert.equal(store.getState().data.ai.dailyLimit, 80, '改回保存前的值')
  assert.equal(store.getState().data.notify.toast, false, '别的设置不受影响')
  assert.equal(store.getState().status, 'ready')
  fail.put = null

  // 静默刷新失败：已有的设置留着
  fail.get = new ApiError('network down', { kind: 'network' })
  assert.equal(await store.load(), false)
  assert.equal(store.getState().status, 'ready')
  assert.equal(store.getState().error.kind, 'network')
  assert.equal(store.getState().data.ai.dailyLimit, 80)
  assert.ok(renders > 0)
  off()

  // 首次读取就失败
  const broken = setupPrefs({ fail: { get: new ApiError('HTTP 404', { kind: 'http', status: 404 }) } })
  assert.equal(await broken.store.load(), false)
  assert.equal(broken.store.getState().status, 'error')
  assert.equal(broken.store.toastEnabled(), true)
})

test('设置仓库：保存期间回来的旧读取不会把刚改的值盖回去', async () => {
  let releaseGet = null
  const server = normalizeSettings({ notify: { toast: true } })
  const fakeApi = {
    getSettings: () => new Promise(resolve => { releaseGet = () => resolve({ ...server, notify: { ...server.notify, toast: true } }) }),
    updateSettings: async patch => ({ ...server, notify: { ...server.notify, ...patch.notify } }),
    setSmtpPassword: async () => ({ smtpPasswordSet: false })
  }
  const store = createPrefsStore({ api: fakeApi, initial: { status: 'ready', data: server } })
  const loading = store.load()
  assert.deepEqual(await store.save({ notify: { toast: false } }), { ok: true })
  releaseGet()
  assert.equal(await loading, false, '保存之前发起的读取作废')
  assert.equal(store.getState().data.notify.toast, false)
})

test('密码不进入全局状态：值只出现在那一次请求里，仓库只记「是否已设置」', async () => {
  const SECRET = 'S3cr3t-邮箱授权码-9f2a'
  const { store, calls, fail } = setupPrefs({ remote: { smtp: { host: 'smtp.example.com', user: 'me' } } })
  await store.load()
  const snapshots = []
  store.subscribe(() => snapshots.push(JSON.stringify(store.getState())))
  assert.equal(store.getState().data.smtpPasswordSet, false)

  assert.deepEqual(await store.setPassword(SECRET), { ok: true })
  assert.deepEqual(calls.at(-1), ['password', SECRET], '值原样交给接口')
  assert.equal(store.getState().data.smtpPasswordSet, true)
  assert.ok(snapshots.length >= 1)
  for (const snapshot of [...snapshots, JSON.stringify(store.getState())]) assert.equal(snapshot.includes(SECRET), false, '任何一次状态快照里都没有密码')
  assert.equal(JSON.stringify(Object.keys(store)).includes('password'), false, '仓库没有读回密码的入口')

  // 之后的保存、读取也不会把它带回来
  await store.save({ smtp: { port: 587 } })
  await store.load()
  assert.equal(JSON.stringify(store.getState()).includes(SECRET), false)
  assert.equal(calls.filter(call => call[0] === 'put').some(call => JSON.stringify(call[1]).includes(SECRET)), false, '密码不走普通设置接口')

  // 清除
  assert.deepEqual(await store.setPassword(''), { ok: true })
  assert.deepEqual(calls.at(-1), ['password', ''])
  assert.equal(store.getState().data.smtpPasswordSet, false)

  // 保存失败：标记不变，错误里也不带密码
  fail.password = new ApiError('密码保存失败', { kind: 'api', status: 400, code: 1400 })
  const failed = await store.setPassword(SECRET)
  assert.equal(failed.ok, false)
  assert.equal(JSON.stringify(failed).includes(SECRET), false)
  assert.equal(store.getState().data.smtpPasswordSet, false)
})

test('页面内轻提示开关真正生效：关掉后看板不弹新通知的轻提示，打开后照常', () => {
  const store = createBoardStore({ initial: { status: 'ready', list: [] }, storage: null })
  const prefs = createPrefsStore({ api: {}, initial: { status: 'ready', data: normalizeSettings({ notify: { toast: false } }) } })
  const actions = createBoardActions({ store, api: {}, prefs })
  actions.notifyArrived({ title: '构建机超时', body: '', cardTitle: '' })
  assert.equal(store.getState().toast, null, '关着：不弹')

  const on = createBoardActions({ store, api: {}, prefs: createPrefsStore({ api: {}, initial: { status: 'ready', data: normalizeSettings({ notify: { toast: true } }) } }) })
  on.notifyArrived({ title: '构建机超时', body: '', cardTitle: '' })
  assert.equal(store.getState().toast.text, '构建机超时')
  store.dismissToast()

  // 设置读不到（仓库出错）时按开着算，不让通知悄悄消失
  const broken = createBoardActions({ store, api: {}, prefs: { toastEnabled: () => { throw new Error('boom') } } })
  broken.notifyArrived({ title: '还是要弹', body: '', cardTitle: '' })
  assert.equal(store.getState().toast.text, '还是要弹')
})

// ---------- 文案 ----------

test('文案：中英文的键集合完全一致，没有空值，占位符两边对得上', () => {
  const zhKeys = Object.keys(zh)
  const enKeys = Object.keys(en)
  assert.deepEqual(zhKeys.filter(key => !(key in en)), [], '英文里缺的键')
  assert.deepEqual(enKeys.filter(key => !(key in zh)), [], '中文里缺的键')
  assert.equal(zhKeys.length, enKeys.length)
  const holes = text => [...String(text).matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join(',')
  for (const key of zhKeys) {
    for (const [lang, dict] of [['zh', zh], ['en', en]]) {
      assert.equal(typeof dict[key], 'string', `${lang}.${key} 应是字符串`)
      assert.notEqual(dict[key].trim(), '', `${lang}.${key} 不能是空的`)
    }
    assert.equal(holes(zh[key]), holes(en[key]), `${key} 的占位符两种语言应一致`)
  }
  assert.equal('notSupported' in zh, false, '「暂未支持」的占位文案已经删掉')
  // 源码里按字面量取用的文案键都得在字典里（按模板拼出来的键，如 authKind_xxx，不在这项检查里）
  const used = new Set()
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (/\.jsx?$/.test(entry.name) && entry.name !== 'i18n.js') {
        for (const match of fs.readFileSync(file, 'utf8').matchAll(/\bt\('([A-Za-z][\w]*)'/g)) used.add(match[1])
      }
    }
  }
  walk(path.join(root, 'src', 'client'))
  assert.ok(used.size > 200)
  assert.deepEqual([...used].filter(key => !(key in zh)).sort(), [], '界面用到但字典里没有的文案键')
})

// ---------- 探测 ----------

test('probe.m8：如实上报顶栏按钮、右侧栏页签、设置分区是否注册成功；槽位还没回调时等一会儿再报', async () => {
  const posts = []
  globalThis.fetch = async (url, init) => {
    posts.push({ url, body: init.body ? JSON.parse(init.body) : undefined })
    return { status: 200, json: async () => ({ code: 0, msg: 'success', data: {} }) }
  }
  const all = { header: 'registered', tabType: 'registered', tabBody: 'registered', settings: 'registered', settingsIcon: 'registered' }
  watchM8(all, { enabled: true })
  await tick()
  assert.equal(posts.length, 1)
  assert.equal(posts[0].url, `${BASE}/dev/client-hello`)
  assert.deepEqual(posts[0].body, { event: 'probe.m8', headerSlot: 'registered', tabType: 'registered', tabSlot: 'registered', settingsSlot: 'registered', settingsIconSlot: 'registered', ok: true, sidebarRight: null })

  // 有一项失败：ok 为假；图标不算在内
  posts.length = 0
  watchM8({ ...all, tabType: 'failed' }, { enabled: true })
  watchM8({ ...all, settingsIcon: 'failed' }, { enabled: true })
  await tick()
  assert.deepEqual(posts.map(post => [post.body.tabType, post.body.settingsIconSlot, post.body.ok]), [['failed', 'registered', false], ['registered', 'failed', true]])

  // 还有没回调的槽位：等到点再按当时的状态报
  posts.length = 0
  const flags = { ...all, header: 'pending' }
  watchM8(flags, { enabled: true, delayMs: 15 })
  await tick()
  assert.equal(posts.length, 0)
  flags.header = 'registered'
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(posts.length, 1)
  assert.equal(posts[0].body.ok, true, '上报时读到的是当时的值')

  // 取消、诊断关着：什么都不发
  posts.length = 0
  const cancel = watchM8({ ...all, header: 'pending' }, { enabled: true, delayMs: 10 })
  cancel()
  watchM8(all, { enabled: false })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(posts.length, 0)
  assert.doesNotThrow(() => watchM8(null, { enabled: true }))
})

// ---------- 渲染 ----------

const boardState = (extra = {}) => ({ status: 'ready', list: sevenEntries(), projects: { status: 'ready', list: PROJECTS }, ...extra })
const resolvedTo = projectId => ({ status: 'ready', sessionId: 's1', projectId, error: null })
const renderPanel = (state, initial) => renderToStaticMarkup(createElement(ui.PanelView, { store: ui.createBoardStore({ initial: state, storage: null }), sessionId: 's1', api: {}, initial }))

test('渲染面板：有卡片 —— 头部（项目名、关联卡片数、打开完整看板、新建卡片）、6 列网格、底部说明', () => {
  const html = renderPanel(boardState(), { resolve: resolvedTo('ws_a') })
  assert.ok(html.startsWith('<div class="mc-page side">'))
  assert.ok(html.includes('<div class="mc-scroll side">'))
  assert.ok(html.includes('<h1 class="mc-title sm" title="我的项目">我的项目</h1>'))
  assert.ok(html.includes('<span class="mc-sub">3 张关联卡片</span>'))
  assert.ok(html.includes('aria-label="打开完整看板"'))
  assert.ok(/<button class="mc-btn pri" type="button"><svg[^>]*>.*?<\/svg>新建卡片<\/button>/.test(html))
  assert.ok(html.includes('<section class="mc-grid g6 is-locked" style="--mc-cols:6;--mc-row:78px;--mc-gap:12px" aria-label="本项目的卡片">'))
  const ids = [...html.matchAll(/data-card-id="([^"]+)"/g)].map(match => match[1])
  assert.deepEqual(ids, ['wide', 'small', 'pin'], '只有关联到这个项目且没隐藏的卡片')
  assert.ok(html.includes('--x:1;--y:1;--w:3;--h:2'), '置顶的那张排在最前')
  assert.ok(html.includes('--x:1;--y:3;--w:6;--h:3'), '宽卡片占满 6 列')
  assert.equal(count(html, 'mc-ghost'), 0, '面板里没有拖拽占位框')
  assert.ok(html.includes('<p class="mc-foot">只显示关联到「我的项目」的卡片，在这里新建的卡片会自动关联。<button class="mc-a mc-linkbtn" type="button">查看全部卡片</button></p>'))
  assert.equal(html.includes('mc-state'), false)
  assert.equal(html.includes('mc-dialog'), false)
})

test('渲染面板：卡片复用看板的实现 —— 四种外观、无标题、待授权；项目名当纯文本', () => {
  const list = [
    entryOf('solid', { projectId: 'ws_b', skin: 'solid', color: 'c3', showTitle: false, view: { type: 'stack', children: [{ type: 'text', text: '距发版 7 天' }] } }),
    entryOf('tint', { projectId: 'ws_b', skin: 'tint', color: 'c5' }),
    entryOf('image', { projectId: 'ws_b', skin: 'image' }),
    entryOf('pending', { projectId: 'ws_b', title: '清理构建缓存' }, { pendingAuth: [{ kind: 'command', where: 'sources.main', value: 'Remove-Item', fingerprint: 'fp' }] })
  ]
  const html = renderPanel(boardState({ list }), { resolve: resolvedTo('ws_b') })
  assert.ok(html.includes('title="&lt;b&gt;空&lt;/b&gt;项目">&lt;b&gt;空&lt;/b&gt;项目</h1>'), '项目名里的标记被转义')
  assert.equal(html.includes('<b>空</b>'), false)
  assert.ok(html.includes('class="mc-card sk-solid no-h"'))
  assert.ok(html.includes('--sk:var(--mc-s3)'))
  assert.ok(html.includes('class="mc-card sk-tint"'))
  assert.ok(html.includes('class="mc-card sk-image"'))
  assert.ok(html.includes('class="mc-card is-pending"'))
  assert.ok(html.includes('data-act="auth"'), '待授权的入口照旧')
  assert.ok(html.includes('4 张关联卡片'))
  assert.equal(count(html, 'aria-label="更多操作"'), 4, '每张卡片都有「更多」按钮')
})

test('渲染面板：空、无项目、出错、加载中', () => {
  const empty = renderPanel(boardState({ list: sevenEntries().filter(entry => entry.card.projectId !== 'ws_b') }), { resolve: resolvedTo('ws_b') })
  assert.ok(empty.includes('<h2>「&lt;b&gt;空&lt;/b&gt;项目」还没有关联卡片</h2>'))
  assert.ok(empty.includes('去看板关联'))
  assert.equal(count(empty, '新建卡片</button>'), 2, '头部和引导里各一个')
  assert.ok(empty.includes('0 张关联卡片'))
  assert.equal(empty.includes('mc-grid'), false)

  // 项目列表里没有这个项目（列表读失败）：用代称，照样能用
  const unnamed = renderPanel(boardState({ projects: { status: 'error', list: [] } }), { resolve: resolvedTo('ws_a') })
  assert.ok(unnamed.includes('<h1 class="mc-title sm" title="当前项目">当前项目</h1>'))
  assert.ok(unnamed.includes('只显示关联到「当前项目」的卡片'))
  assert.deepEqual([...unnamed.matchAll(/data-card-id="([^"]+)"/g)].map(match => match[1]), ['wide', 'small', 'pin'])

  const none = renderPanel(boardState(), { resolve: resolvedTo(null) })
  assert.ok(none.includes('<h2>这个会话不属于任何项目</h2>'))
  assert.ok(none.includes('<h1 class="mc-title sm">魔法卡片</h1>'))
  assert.ok(none.includes('打开完整看板</button>'))
  assert.equal(none.includes('新建卡片'), false, '没有项目可关联，不给新建入口')
  assert.equal(none.includes('data-card-id'), false, '没关联的卡片也不显示')

  const resolveFailed = renderPanel(boardState(), { resolve: { status: 'error', sessionId: 's1', projectId: null, error: { message: 'Failed to fetch', kind: 'network', status: 0, code: null } } })
  assert.ok(resolveFailed.includes('<div class="mc-state" role="alert"><h2>无法确定当前会话所属的项目</h2><p>无法连接到 DSH：Failed to fetch</p>'))
  assert.ok(resolveFailed.includes('重试</button>'))

  const cardsFailed = renderPanel({ status: 'error', list: [], error: { message: 'HTTP 404', kind: 'http', status: 404, code: null }, projects: { status: 'ready', list: PROJECTS } }, { resolve: resolvedTo('ws_a') })
  assert.ok(cardsFailed.includes('<h2>卡片读取失败</h2>'))
  assert.ok(cardsFailed.includes('服务暂时不可用，请稍后重试'))
  assert.equal(cardsFailed.includes('404'), false, '不对用户说「接口（404）」')
  assert.ok(cardsFailed.includes('title="我的项目"'), '项目已经知道，头部照常显示')
  assert.equal(cardsFailed.includes('张关联卡片'), false, '卡片没读到时不报数量')

  for (const loading of [renderPanel(boardState(), undefined), renderPanel({ status: 'loading', list: [], projects: { status: 'idle', list: [] } }, { resolve: resolvedTo('ws_a') })]) {
    assert.ok(loading.includes('<div class="mc-state" role="status" aria-busy="true"><div class="mc-loadbar"></div>'))
    assert.equal(loading.includes('data-card-id'), false)
  }

  // 静默刷新失败：卡片留着，上面多一条提示
  const stale = renderPanel(boardState({ error: { message: 'timeout', kind: 'network', status: 0, code: null } }), { resolve: resolvedTo('ws_a') })
  assert.ok(stale.includes('class="mc-note gap" role="alert"'))
  assert.equal(count(stale, 'data-card-id'), 3)
})

test('渲染面板：浮层画在面板内 —— 紧凑版新建、面板自己的卡片菜单、手动复制兜底', () => {
  const create = renderPanel(boardState(), { resolve: resolvedTo('ws_a'), overlay: { kind: 'panelCreate', initial: { text: '盯一下构建机' } } })
  assert.ok(create.includes('<div class="mc-ov"><div class="mc-scrim"></div><div class="mc-dialog md" role="dialog" aria-modal="true" aria-label="新建卡片"'))
  assert.ok(create.includes('>盯一下构建机</textarea>'))
  assert.ok(create.includes('将关联到「我的项目」'))
  assert.ok(create.includes('开始创建</button>'))
  assert.equal(create.includes('mc-tpls'), false, '紧凑版没有模板、导入与示例卡片')
  assert.equal(create.includes('导入 JSON'), false)
  assert.equal(create.includes('type="file"'), false)
  // 面板根节点里一切浮层都在 .mc-page 内部
  assert.ok(create.endsWith('</div></div></div>'))
  assert.ok(create.indexOf('mc-ov') > create.indexOf('mc-page side'))

  const busy = renderPanel(boardState(), { resolve: resolvedTo('ws_a'), overlay: { kind: 'panelCreate', initial: { text: 'x', busy: true } } })
  assert.ok(busy.includes('aria-busy="true"'))
  assert.ok(busy.includes('role="progressbar"'))

  const manual = renderPanel(boardState(), { resolve: resolvedTo('ws_a'), overlay: { kind: 'panelCreate', initial: { manual: { notice: 'navManualNoSession', reason: '宿主没有会话服务', draft: '<script>x</script>请建一张卡片', sessionId: null, canOpen: false } } } })
  assert.ok(manual.includes('&lt;script&gt;x&lt;/script&gt;请建一张卡片'))
  assert.equal(manual.includes('<script>'), false)
  assert.ok(manual.includes('复制首条消息'))

  // 没有项目时即使有人塞了新建的浮层也不渲染
  assert.equal(renderPanel(boardState(), { resolve: resolvedTo(null), overlay: { kind: 'panelCreate' } }).includes('mc-dialog'), false)

  const menu = renderPanel(boardState(), { resolve: resolvedTo('ws_a'), overlay: { kind: 'menu', id: 'small', anchor: { x: 20, y: 30 }, bounds: { w: 574, h: 762 } } })
  assert.ok(menu.includes('<div class="mc-menu" role="menu" aria-label="更多操作"'))
  const labels = [...menu.matchAll(/role="menuitem"[^>]*>(?:<svg.*?<\/svg>)?([^<]+)/g)].map(match => match[1])
  assert.deepEqual(labels, ['立即刷新', '让 AI 修改', '设置', '取消关联', '隐藏', '删除'])
  assert.ok(menu.includes('class="mc-card is-menu"') || menu.includes(' is-menu"'), '开着菜单的那张卡片保持悬停样式')

  // 删除确认、让 AI 修改也在面板里
  const confirm = renderPanel(boardState(), { resolve: resolvedTo('ws_a'), overlay: { kind: 'confirmDelete', id: 'small' } })
  assert.ok(confirm.includes('role="alertdialog"'))
  assert.ok(confirm.includes('卡片 small'))
  const modify = renderPanel(boardState(), { resolve: resolvedTo('ws_a'), overlay: { kind: 'aiModify', id: 'small' } })
  assert.ok(modify.includes('class="mc-dialog md"'))
})

test('渲染页签正文与顶栏按钮：各自带根节点与错误边界；按钮有无障碍名称', () => {
  const tab = renderToStaticMarkup(createElement(ui.PanelTab, { sessionId: 's1' }))
  assert.ok(tab.startsWith('<div class="mcx mcx-side"><div class="mc-page side">'))
  assert.ok(tab.includes('mc-loadbar'), '还没解析出项目时是加载中')
  // 宿主给了 useTabInfo：照常渲染；Hook 抛错（页签正在关闭）也不让面板崩
  assert.ok(renderToStaticMarkup(createElement(ui.PanelTab, { sessionId: 's1', useTabInfo: () => ({ tab: { visible: true } }) })).includes('mc-page side'))
  assert.ok(renderToStaticMarkup(createElement(ui.PanelTab, { sessionId: 's1', useTabInfo: () => { throw new Error('tab is not committed') } })).includes('mc-page side'))
  assert.ok(renderToStaticMarkup(createElement(ui.PanelTab, {})).includes('mc-page side'), '宿主没给会话 id 也不抛错')

  const button = renderToStaticMarkup(createElement(ui.HeaderButton, {}))
  assert.ok(button.startsWith('<button class="mcx-hbtn" type="button" title="魔法卡片" aria-label="打开魔法卡片面板">'))
  assert.ok(button.includes('<svg width="16" height="16"'))
  assert.ok(button.includes('aria-hidden="true"'))
})

const prefsWith = (remote, extra = {}) => ui.createPrefsStore({ api: {}, initial: { status: 'ready', error: null, data: normalizeSettings(remote), ...extra } })
const renderSection = (prefs, initial) => renderToStaticMarkup(createElement(ui.SectionView, { prefs, api: {}, initial }))
const FULL = {
  notify: { desktop: true, toast: false },
  ai: { dailyLimit: 50, usedToday: 12 },
  smtp: { host: 'smtp.example.com', port: 465, secure: true, user: 'notify@example.com', from: '' },
  smtpPasswordSet: true,
  browser: { egoPath: '', path: 'C:\\Users\\me\\.local\\share\\ego\\ego-browser.exe', found: true, running: true, version: '0.6.5' },
  dev: { diagnostics: false, forced: false },
  platform: 'win32'
}

test('渲染设置分区：通知、AI 刷新、浏览器抓取、邮件、已授权的内容、数据、高级', () => {
  const grants = {
    status: 'ready',
    error: null,
    groups: groupGrants({
      list: [
        { cardId: 'c1', cardTitle: '备份<i>笔记</i>目录', kind: 'command', where: 'sources.main', value: 'robocopy D:\\notes E:\\backup\\notes /MIR', grantedAt: Date.parse('2026-12-22T16:40:00+08:00'), fingerprint: 'fp1' },
        { cardId: 'c1', cardTitle: '备份<i>笔记</i>目录', kind: 'webhook', where: 'onClick', value: 'https://hooks.example.com/robot/send?<x>', fingerprint: 'fp2' },
        { cardId: 'c2', cardTitle: '', kind: 'file', where: 'sources.log', value: 'D:\\logs\\app.log', fingerprint: 'fp3' }
      ]
    })
  }
  const html = renderSection(prefsWith(FULL), { grants })
  assert.ok(html.startsWith('<div class="mc-set"><h1>魔法卡片</h1>'))
  assert.deepEqual([...html.matchAll(/<h3>([^<]+)/g)].map(match => match[1]), ['通知', 'AI 刷新', '浏览器抓取', '邮件', '已授权的内容', '数据', '高级'])

  // 通知：两个开关如实反映设置，外加测试按钮
  assert.ok(html.includes('<span class="mc-sw on" role="switch" aria-checked="true" aria-label="系统桌面通知" tabindex="0"></span>'))
  assert.ok(html.includes('<span class="mc-sw" role="switch" aria-checked="false" aria-label="页面内轻提示" tabindex="0"></span>'))
  assert.ok(html.includes('发送测试通知'))

  // AI 刷新
  assert.ok(html.includes('<input class="mc-in w80 mc-tn" type="text" inputMode="numeric" aria-label="每日次数上限" value="50"/>') || html.includes('aria-label="每日次数上限" value="50"'))
  assert.ok(html.includes('今天已用 12 次'))

  // 浏览器抓取
  assert.ok(html.includes('已检测到 0.6.5，正在运行'))
  assert.ok(/<span class="mc-tag ok"><svg.*?<\/svg>可用<\/span>/.test(html))
  assert.ok(html.includes('placeholder="留空 = 自动查找"'))
  assert.ok(html.includes('当前使用：C:\\Users\\me\\.local\\share\\ego\\ego-browser.exe'))

  // 邮件
  assert.ok(html.includes('value="smtp.example.com"'))
  assert.ok(html.includes('value="465"'))
  assert.ok(html.includes('value="notify@example.com"'))
  assert.ok(html.includes('<option value="on" selected="">SSL / TLS（常用端口 465）</option>'))
  assert.ok(/<span class="mc-tag ok"><svg.*?<\/svg>已设置<\/span>/.test(html))
  assert.ok(html.includes('更换</button>'))
  assert.ok(html.includes('清除</button>'))
  assert.ok(html.includes('placeholder="收件人"'))
  // 页面上没有任何密码的值：占位的输入框是空的
  assert.ok(html.includes('type="password" readOnly="" tabindex="-1" aria-label="密码" placeholder="••••••••" value=""') || /type="password"[^>]*value=""/.test(html))
  assert.equal(/type="password"[^>]*value="[^"]+"/.test(html), false, '密码框里没有值')

  // 已授权的内容：按卡片分组，内容等宽显示并转义
  assert.equal(count(html, 'class="mc-grp"'), 2)
  assert.ok(html.includes('<span class="mc-ell">备份&lt;i&gt;笔记&lt;/i&gt;目录</span>'))
  assert.equal(html.includes('<i>笔记</i>'), false)
  assert.ok(html.includes('<span class="mc-ell">已删除的卡片</span>'), '没有标题的那组用代称')
  assert.ok(html.includes('本机命令 · 数据源 main'))
  assert.ok(html.includes('<small class="mc-mono" title="robocopy D:\\notes E:\\backup\\notes /MIR">robocopy D:\\notes E:\\backup\\notes /MIR</small>'))
  assert.ok(html.includes('https://hooks.example.com/robot/send?&lt;x&gt;'))
  assert.ok(html.includes('授权于 '))
  assert.equal(count(html, '>撤销</button>'), 3, '每一项都能撤销')
  assert.equal(html.includes('确认撤销'), false, '第二步的确认要点了才出现')

  // 数据
  assert.ok(html.includes('导出整个看板</button>'))
  assert.ok(html.includes('导入 JSON</button>'))
  assert.ok(html.includes('导出内容不含密钥'))
  assert.ok(html.includes('<input type="file" accept=".json,application/json" hidden="" aria-hidden="true" tabindex="-1"/>'))

  // 高级：诊断开关在最底部
  assert.ok(html.includes('aria-label="开发期诊断"'))
  assert.ok(html.includes('排查问题时用：把页面加载时的检查结果记进这台电脑上的日志。只影响本机的日志，平时不必打开'))
  assert.ok(html.lastIndexOf('开发期诊断') > html.lastIndexOf('导出内容不含密钥'))
})

test('渲染设置分区：未设置密码、浏览器未找到、诊断被强制开启、授权为空 / 读取中 / 失败；整体加载中与读取失败', () => {
  const bare = renderSection(prefsWith({ ...FULL, smtpPasswordSet: false, smtp: { ...FULL.smtp, secure: false }, browser: { egoPath: 'D:\\nope\\ego.exe', found: false, running: null }, dev: { diagnostics: true, forced: true } }), { grants: { status: 'ready', groups: [], error: null } })
  assert.ok(bare.includes('<span class="mc-tag">未设置</span>'))
  assert.ok(bare.includes('>设置</button>'))
  assert.equal(bare.includes('清除</button>'), false, '没设置过就没有清除')
  assert.equal(bare.includes('••••'), false)
  assert.ok(bare.includes('<option value="off" selected="">'))
  assert.ok(bare.includes('<span class="mc-tag">未找到</span>'))
  assert.ok(bare.includes('在填写的路径上没有找到可执行文件'))
  assert.ok(bare.includes('value="D:\\nope\\ego.exe"'))
  assert.equal(bare.includes('当前使用：'), false)
  assert.ok(bare.includes('诊断当前被这台电脑上的一个本地标记强制开启，在这里关掉也不会停'))
  assert.equal(bare.includes('dev-diagnostics'), false, '界面文案里不出现内部的文件名')
  assert.ok(bare.includes('aria-checked="true" aria-label="开发期诊断"'))
  assert.ok(bare.includes('还没有授权过任何内容。卡片里的本机命令、本地文件、Webhook 地址这些需要授权的内容，在你确认之后才会出现在这里。'))
  assert.equal(bare.includes('mc-grp'), false)

  const stopped = renderSection(prefsWith({ ...FULL, browser: { found: true, running: false, version: '' } }), { grants: { status: 'loading', groups: [], error: null } })
  assert.ok(stopped.includes('<span class="mc-tag warn">未运行</span>'))
  assert.ok(stopped.includes('已检测到，但没有在运行'))
  assert.ok(stopped.includes('<small role="status">正在读取…</small>'))

  const grantsFailed = renderSection(prefsWith(FULL), { grants: { status: 'error', groups: [], error: '无法连接到 DSH：boom' } })
  assert.ok(grantsFailed.includes('已授权的内容读取失败<small>无法连接到 DSH：boom</small>'))
  assert.ok(grantsFailed.includes('重试</button>'))
  assert.ok(grantsFailed.includes('导出整个看板'), '授权列表读不到不影响其余设置')

  // 静默刷新失败：设置照常显示，上面多一条提示
  const stale = renderSection(prefsWith(FULL, { error: { message: 'timeout', kind: 'network', status: 0, code: null } }), { grants: { status: 'ready', groups: [], error: null } })
  assert.ok(stale.includes('class="mc-note" role="alert"'))
  assert.ok(stale.includes('aria-label="系统桌面通知"'))

  const loading = renderSection(ui.createPrefsStore({ api: {} }))
  assert.ok(loading.includes('<div class="mc-state" role="status" aria-busy="true">'))
  assert.equal(loading.includes('role="switch"'), false)

  const failed = renderSection(ui.createPrefsStore({ api: {}, initial: { status: 'error', error: { message: 'HTTP 404', kind: 'http', status: 404, code: null } } }))
  assert.ok(failed.includes('<h2>设置读取失败</h2>'))
  assert.ok(failed.includes('重试</button>'))

  // 槽位组件本身：自带 .mcx 根节点（高度随内容）与错误边界，不依赖看板是否挂载
  const slot = renderToStaticMarkup(createElement(ui.SettingsSection, { close () {} }))
  assert.ok(slot.startsWith('<div class="mcx mcx-flow"><div class="mc-set"><h1>魔法卡片</h1>'))
})
