/*
 * @Description: M10 页面端的测试：列表行的点击目标与命中、键盘、行与组件动作并存、请求体、打开会话前的状态判断与提示、沙箱不可触发、设置往返不丢行级动作、卡片内滚动的标记
 * @Author: Yohann
 * @Date: 2026-12-25 14:20:00
 * @FilePath: /test/client-m10.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { runAction } from '../src/client/api.js'
import { createBoardActions } from '../src/client/board/actions.js'
import { clickOutcome, SANDBOX_CLICK_TYPES, sandboxPlan } from '../src/client/board/model.js'
import { actionAt, parseWidgetWhere, popupBase, rowWhere, VIEW_BASE } from '../src/client/board/popupModel.js'
import { createHostBridge, sessionLinkState } from '../src/client/host.js'
import { actionFormErrors, actionToForm, emptyActionForm, formToAction } from '../src/client/overlays/ruleModel.js'
import { secretUsages } from '../src/client/overlays/secretModel.js'
import { formToPatch, specToForm, validateForm } from '../src/client/overlays/settingsModel.js'
import { createBoardStore, normalizeEntry } from '../src/client/store.js'
import { normalizeCard, validateCard } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.cache', 'mcx-test', `m10-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-25T14:00:00+08:00')

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: {
      contents: `
export { Card } from './src/client/board/Card.jsx'
export { ActionFields } from './src/client/overlays/RuleEditor.jsx'
export { CardPopup } from './src/client/overlays/CardPopup.jsx'
export { Feed, rowId } from './src/client/widgets/Feed.jsx'
export { isRowClickable, widgetHit } from './src/client/widgets/Slot.jsx'
`,
      resolveDir: root,
      loader: 'js',
      sourcefile: 'm10-entry.js'
    },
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

const noop = () => {}
const count = (html, piece) => html.split(piece).length - 1
const ROW_ACTION = { type: 'openSession', sessionId: '{{row.id}}' }
const ROWS = [
  { id: 'session-1', title: '第一个', running: true, unread: true, url: 'https://example.com/1' },
  { id: 7, title: '数字 id', running: 'true' },
  { title: '没有 id', url: 'https://example.com/3' }
]

/** 一张会话列表卡片：正文与弹窗里各有一个可逐行点击的 feed */
function sessionCard (extra = {}, feed = {}) {
  return normalizeCard({
    id: 'c_s',
    title: '会话',
    layout: { x: 1, y: 1, w: 3, h: 3 },
    sources: [{ id: 'main', type: 'static', config: { value: { list: ROWS } }, schedule: { mode: 'manual' } }],
    view: { type: 'stack', children: [{ type: 'caption', text: '会话' }, { type: 'feed', items: '{{main.list}}', rowAction: ROW_ACTION, ...feed }] },
    popups: [{ id: 'more', view: { type: 'stack', children: [{ type: 'feed', items: '{{main.list}}', rowAction: ROW_ACTION }] } }],
    ...extra
  }, { now: NOW })
}
const runtimeOf = () => ({ data: { main: { list: ROWS } }, status: { main: { ok: true, at: NOW } }, history: {}, pendingAuth: [], authorized: [] })
const renderCard = card => renderToStaticMarkup(createElement(ui.Card, { entry: { card, runtime: runtimeOf() }, layout: { x: 1, y: 1, w: 3, h: 3 } }))

/** 看板动作：接口与宿主都换成只记录的替身 */
function setup ({ card = sessionCard(), run = {}, state = 'available', open = true } = {}) {
  const calls = []
  const api = new Proxy({}, { get: (_, name) => async (...args) => { calls.push([name, ...args]); return name === 'runAction' ? (typeof run === 'function' ? run(...args) : run) : {} } })
  const store = createBoardStore({ initial: { status: 'ready', list: [normalizeEntry({ card, runtime: runtimeOf() })] }, api, storage: null })
  store.setViewing(NOW)
  const host = {
    navigate: async () => ({ status: 'failed', notice: 'navOpenFailed' }),
    openInSidebar: () => false,
    sessionState: async id => { calls.push(['sessionState', id]); if (state instanceof Error) throw state; return state },
    openSession: id => { calls.push(['openSession', id]); return open },
    showConversation: () => { calls.push(['showConversation']) }
  }
  const actions = createBoardActions({ store, api, env: { open: noop, now: () => NOW }, host, notify: { load: async () => {} }, prefs: { toastEnabled: () => true } })
  return { store, actions, calls }
}

test('列表行渲染：配了行级动作时有 id 的行是独立的点击目标，标题不再是链接；没有 id 的行不可点', () => {
  assert.equal(validateCard(sessionCard()).ok, true)
  const html = renderCard(sessionCard())
  assert.ok(html.includes('<div class="mc-fi new act" role="button" tabindex="0" data-act="row" data-index="1" data-row="session-1"><p>第一个</p><span class="mc-run">运行中</span></div>'))
  assert.ok(html.includes('data-row="7"><p>数字 id</p></div>'), '数字 id 按文本给出；running 只认 true')
  assert.ok(html.includes('<div class="mc-fi read"><p><a class="mc-fa" href="https://example.com/3"'), '没有 id 的行保持原样')
  assert.equal(count(html, 'data-act="row"'), 2)
  assert.equal(/openSession|\{\{row/.test(html), false, '动作内容不进页面')
  assert.equal(count(renderCard(sessionCard({ hidden: true })), 'data-act="row"'), 0, '隐藏的卡片不可点')
})

test('列表行渲染：没有 rowAction 时标记不变，「运行中」照常显示；数据里带的 rowAction 不算数', () => {
  const html = renderCard(sessionCard({}, { rowAction: undefined }))
  assert.ok(html.includes('<div class="mc-fi new"><p><a class="mc-fa" href="https://example.com/1" target="_blank" rel="noopener noreferrer">第一个</a></p><span class="mc-run">运行中</span></div>'))
  assert.equal(html.includes('data-act="row"'), false)
  assert.equal(ui.isRowClickable({ type: 'feed', rowAction: ROW_ACTION }), true)
  for (const raw of [null, { type: 'feed' }, { type: 'table', rowAction: ROW_ACTION }, { type: 'feed', rowAction: 'openSession' }, { type: 'feed', rowAction: { type: 'link', url: 'https://x' } }, { type: 'feed', rowAction: { type: 'command', sessionId: 'x' } }, { type: 'feed', rowAction: { type: 'openSession' } }, { type: 'feed', rowAction: { type: 'openSession', sessionId: ' ' } }]) {
    assert.equal(ui.isRowClickable(raw), false, JSON.stringify(raw))
  }
  for (const id of [undefined, null, '', ' ', {}, NaN, true, 'x'.repeat(201)]) assert.equal(ui.rowId(id), null)
  assert.equal(ui.rowId(0), '0')
  assert.equal(ui.rowId('x'.repeat(200)).length, 200)
})

/** 元素替身：closest 支持 [data-act="…"] 与标签列表两种选择器 */
function node (tag, attrs = {}, parent = null) {
  const self = {
    tag,
    attrs,
    parent,
    getAttribute: name => attrs[name] ?? null,
    contains: other => { for (let at = other; at; at = at.parent) if (at === self) return true; return false },
    closest (selector) {
      const act = /^\[data-act="(\w+)"\]$/.exec(selector)?.[1]
      const tags = selector.split(',').map(part => part.trim())
      for (let at = self; at; at = at.parent) if (act ? at.attrs['data-act'] === act : tags.includes(at.tag)) return at
      return null
    }
  }
  return self
}

test('widgetHit：点在行上只算那一行；行外仍算组件；行 id 或下标缺失时不算', () => {
  const region = node('div', { role: 'button', 'data-act': 'widget', 'data-index': '1' })
  const row = node('div', { role: 'button', 'data-act': 'row', 'data-index': '1', 'data-row': 'session-1' }, region)
  assert.deepEqual(ui.widgetHit(node('p', {}, row)), { index: 1, row: 'session-1' })
  assert.deepEqual(ui.widgetHit(row), { index: 1, row: 'session-1' })
  assert.deepEqual(ui.widgetHit(node('p', {}, node('div', {}, region))), { index: 1 })
  assert.equal(ui.widgetHit(node('div', { role: 'button', 'data-act': 'row', 'data-index': '1' }, region)), null)
  assert.equal(ui.widgetHit(node('div', { role: 'button', 'data-act': 'row', 'data-row': 'x' }, region)), null)
})

test('行的键盘操作：回车 / 空格转成点击并不再上冒；其他键与行内元素上的按键不管', () => {
  const tree = ui.Feed({ item: { items: ROWS }, index: 1, rowClickable: true })
  const { onKeyDown } = tree.props.children[0].props
  const press = (key, self = true) => {
    const log = []
    const current = { click: () => log.push('click') }
    onKeyDown({ key, target: self ? current : {}, currentTarget: current, preventDefault: () => log.push('prevent'), stopPropagation: () => log.push('stop') })
    return log
  }
  assert.deepEqual(press('Enter'), ['prevent', 'stop', 'click'])
  assert.deepEqual(press(' '), ['prevent', 'stop', 'click'])
  assert.deepEqual(press('ArrowDown'), [], '方向键留给滚动')
  assert.deepEqual(press('Enter', false), [])
  assert.equal(tree.props.children[2].props.onKeyDown, undefined)
})

test('组件同时有 action 与 rowAction：外层区域与行各自是点击目标', () => {
  const card = sessionCard({}, { action: { type: 'detail' } })
  const html = renderCard(card)
  assert.match(html, /<div class="mc-wact grow" role="button" tabindex="0" data-act="widget" data-index="1"><div class="mc-feed"><div class="mc-fi new act" role="button" tabindex="0" data-act="row"/)
  assert.deepEqual(actionAt(card, 'view.children.1.action').action, { type: 'detail' })
  assert.deepEqual(actionAt(card, 'view.children.1.rowAction').action, ROW_ACTION)
})

test('行级动作的位置：正文与弹窗两种前缀往返；弹窗里的行同样可点', () => {
  assert.equal(rowWhere(VIEW_BASE, 2), 'view.children.2.rowAction')
  assert.equal(rowWhere(popupBase('more'), 0), 'popups.more.view.children.0.rowAction')
  assert.deepEqual(parseWidgetWhere('view.children.2.rowAction'), { popupId: null, index: 2, row: true })
  assert.deepEqual(parseWidgetWhere('popups.more.view.children.0.rowAction'), { popupId: 'more', index: 0, row: true })
  assert.deepEqual(parseWidgetWhere('view.children.2.action'), { popupId: null, index: 2 })
  assert.equal(parseWidgetWhere('view.children.2.rowActions'), null)
  const { store, actions } = setup()
  store.openOverlay({ kind: 'popup', id: 'c_s', popup: 'more' })
  const html = renderToStaticMarkup(createElement(ui.CardPopup, { store, actions, id: 'c_s', popupId: 'more', popup: 'more' }))
  assert.equal(count(html, 'data-act="row" data-index="0"'), 2)
})

test('请求体：行级动作带 { where, row }，普通动作仍只有 { where }', async () => {
  const original = globalThis.fetch
  const bodies = []
  globalThis.fetch = async (url, init) => { bodies.push([String(url), JSON.parse(init.body)]); return new Response(JSON.stringify({ code: 0, msg: 'success', data: { ok: true } }), { headers: { 'content-type': 'application/json' } }) }
  try {
    await runAction('c_s', 'view.children.1.rowAction', 'session-1')
    await runAction('c_s', 'view.children.0.action')
  } finally {
    globalThis.fetch = original
  }
  assert.ok(bodies[0][0].endsWith('/cards/c_s/actions/run'))
  assert.deepEqual(bodies.map(item => item[1]), [{ where: 'view.children.1.rowAction', row: 'session-1' }, { where: 'view.children.0.action' }])
})

test('clickOutcome：openSession 用 SESSION_ID_RE 校验，不合格为 invalid', () => {
  const of = client => clickOutcome({ client })
  assert.deepEqual(of({ type: 'openSession', sessionId: 'session-1', extra: 1 }), { do: 'open-session', sessionId: 'session-1' })
  for (const sessionId of [undefined, null, 7, '', 'a b', 'a\nb', 'x'.repeat(201), ['session-1']]) {
    assert.deepEqual(of({ type: 'openSession', sessionId }), { do: 'invalid', reason: 'shape' }, JSON.stringify(sessionId))
  }
})

test('pressRow：把位置与行 id 交给宿主，按宿主给的会话 id 打开并切回会话主区；位置上没有行级动作时不发请求', async () => {
  const { actions, calls } = setup({ run: { client: { type: 'openSession', sessionId: 'session-9' } } })
  await actions.pressRow('c_s', 'view.children.1.rowAction', 'session-1')
  assert.deepEqual(calls, [['runAction', 'c_s', 'view.children.1.rowAction', 'session-1'], ['sessionState', 'session-9'], ['openSession', 'session-9'], ['showConversation']])
  calls.length = 0
  assert.equal(await actions.pressRow('c_s', 'view.children.0.rowAction', 'session-1'), false)
  assert.equal(await actions.pressRow('gone', 'view.children.1.rowAction', 'session-1'), false)
  assert.deepEqual(calls, [])
})

test('打开会话前的状态：已归档 / 不存在只提示，不切走；判断不了照常打开；行不在时显示宿主的提示', async () => {
  const run = { client: { type: 'openSession', sessionId: 'session-1' } }
  for (const [state, text] of [['archived', '这个会话已归档，取消归档后才能打开'], ['missing', '这个会话已经不存在了']]) {
    const { store, actions, calls } = setup({ run, state })
    await actions.pressRow('c_s', 'view.children.1.rowAction', 'session-1')
    assert.equal(calls.some(([name]) => name === 'openSession' || name === 'showConversation'), false, state)
    assert.equal(store.getState().toast.text, text)
  }
  for (const state of ['unknown', new Error('boom')]) {
    const { actions, calls } = setup({ run, state })
    await actions.pressRow('c_s', 'view.children.1.rowAction', 'session-1')
    assert.ok(calls.some(([name]) => name === 'openSession'))
  }
  const { store, actions, calls } = setup({ run: { ok: false, message: '列表已更新，请再点一次' } })
  await actions.pressRow('c_s', 'view.children.1.rowAction', 'session-1')
  assert.equal(store.getState().toast.text, '执行失败：列表已更新，请再点一次', '与其他动作失败用同一种提示')
  assert.equal(calls.some(([name]) => name === 'openSession'), false)
})

test('sessionLinkState：归档优先；只看 ids 不看 byId；没加载完或读不到为 unknown', () => {
  const sessions = { ids: ['a', 'b'], byId: { a: {}, b: {}, local: {} }, phase: 'ready' }
  const workspaces = { archivedSessionIds: ['b'], phase: 'ready', state: 'idle' }
  assert.equal(sessionLinkState('a', sessions, workspaces), 'available')
  assert.equal(sessionLinkState('b', sessions, workspaces), 'archived')
  assert.equal(sessionLinkState('local', sessions, workspaces), 'missing')
  assert.equal(sessionLinkState('a', sessions, null), 'available', '工作区快照读不到时不拦')
  for (const bad of [null, undefined, {}, { ids: 'a' }, { ids: [], phase: 'pending' }]) assert.equal(sessionLinkState('a', bad, workspaces), 'unknown')
})

test('host.sessionState：不存在时先同步一次再判断；服务缺失或抛错时为 unknown', async () => {
  let ids = ['a']
  let refreshed = 0
  const services = {
    sessions: { refresh: async () => { refreshed++; ids = ['a', 'fresh'] }, list: { getSnapshot: () => ({ ids, byId: {}, phase: 'ready' }) } },
    workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: ['old'], phase: 'ready' }) } }
  }
  const bridge = get => createHostBridge({ getCtx: () => ({ get }), env: { clipboard: null, syncTimeoutMs: 20 } })
  const host = bridge(name => services[name])
  assert.equal(await host.sessionState('a'), 'available')
  assert.equal(await host.sessionState('old'), 'archived')
  assert.equal(refreshed, 0, '已经有结论时不同步')
  assert.equal(await host.sessionState('fresh'), 'available', '同步后才出现的新会话')
  assert.equal(refreshed, 1)
  assert.equal(await host.sessionState('gone'), 'missing')
  assert.equal(await bridge(() => undefined).sessionState('a'), 'unknown')
  assert.equal(await bridge(() => { throw new Error('x') }).sessionState('a'), 'unknown')
  assert.equal(await bridge(() => ({ list: { getSnapshot: () => { throw new Error('x') } } })).sessionState('a'), 'unknown')
})

test('沙箱不能触发 openSession：卡片点击动作是它时 click 什么都不做，伪造的动词同样', () => {
  assert.deepEqual(SANDBOX_CLICK_TYPES, ['detail', 'popup', 'refresh'])
  const card = sessionCard({ onClick: { type: 'openSession', sessionId: 'session-1' } })
  assert.equal(validateCard(card).ok, true)
  for (const verb of ['click', 'openSession', 'open-session', 'row']) {
    assert.deepEqual(sandboxPlan({ verb, id: 'session-1', sessionId: 'session-1' }, { origin: 'card', card, overlay: null }), { do: 'none' }, verb)
  }
})

test('动作编辑器：打开会话有会话 id 输入框与校验；规则里不可选', () => {
  const fields = props => renderToStaticMarkup(createElement(ui.ActionFields, { form: actionToForm({ type: 'openSession', sessionId: 'session-1' }), onChange: noop, errors: {}, prefix: 'click', label: '动作', ...props }))
  assert.match(fields(), /<span>会话 ID<\/span><input class="mc-in mono" type="text"[^>]*value="session-1"\/>/)
  const legacy = fields({ rule: true })
  assert.ok(legacy.includes('这个动作只能用于点击'))
  assert.equal(legacy.includes('<input'), false)
  const form = sessionId => ({ ...emptyActionForm('openSession'), sessionId })
  assert.deepEqual(actionFormErrors(form(' ')), { sessionId: '请填写会话 ID' })
  assert.deepEqual(actionFormErrors(form('a b')), { sessionId: '会话 ID 不能有空格，最长 200 个字符' })
  assert.deepEqual(actionFormErrors(form('{{main.list.0.id}}')), {})
  assert.deepEqual(formToAction(form(' session-2 ')), { type: 'openSession', sessionId: 'session-2' })
})

test('设置往返不丢 rowAction：没改不提交，改了别的也不带 view / popups', () => {
  const card = sessionCard()
  const form = specToForm(card)
  assert.deepEqual(validateForm(card, form), {})
  assert.deepEqual(formToPatch(card, form), { patch: {}, size: null })
  const { patch } = formToPatch(card, { ...form, title: '新标题', click: { ...form.click, type: 'openSession', sessionId: 'session-1' } })
  assert.deepEqual(patch, { title: '新标题', onClick: { type: 'openSession', sessionId: 'session-1' } })
  const saved = normalizeCard({ ...card, ...patch }, { now: NOW })
  assert.deepEqual(saved.view.children[1].rowAction, ROW_ACTION)
  assert.deepEqual(saved.popups[0].view.children[0].rowAction, ROW_ACTION)
})

test('密钥用途：rowAction 里误写的密钥只列一处', () => {
  const card = sessionCard({}, { rowAction: { type: 'openSession', sessionId: '{{secret.k}}' } })
  assert.equal(secretUsages(card, 'k').length, 1)
})

test('卡片内滚动的标记：只有一个列表类组件时由列表滚动，其余由正文区滚动；表格外面有滚动层', () => {
  assert.ok(renderCard(sessionCard()).includes('<div class="mc-cb one">'))
  const feed = { type: 'feed', items: '{{main.list}}' }
  assert.ok(renderCard(sessionCard({ view: { type: 'stack', children: [feed, feed] } })).includes('<div class="mc-cb">'))
  assert.ok(renderCard(sessionCard({ view: { type: 'stack', children: [{ type: 'caption', text: 'x' }] } })).includes('<div class="mc-cb">'))
  assert.ok(renderCard(sessionCard({ view: { type: 'stack', children: [{ type: 'table', columns: [{ key: 'title' }], rows: '{{main.list}}' }] } })).includes('<div class="mc-cb one"><div class="mc-tblw"><table class="mc-tbl">'))
})
