/*
 * @Description: M9 独立复核发现的页面端缺陷的回归测试：界面不可见时沙箱请求不执行、沙箱动作要有真实的用户手势、浏览器抓取授权的范围说明、弹窗位置说明带 id、设置抽屉里测试动作的离开确认、密钥用法认任意组件上的动作
 * @Author: Yohann
 * @Date: 2026-12-25 12:30:00
 * @FilePath: /test/client-m9-review.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'
import * as esbuild from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createBoardActions } from '../src/client/board/actions.js'
import { en, zh } from '../src/client/i18n.js'
import { authView, authViews, describeWhere } from '../src/client/overlays/authModel.js'
import { mustWaitForModels } from '../src/client/overlays/modelPickerModel.js'
import { secretPlaces, secretUsages } from '../src/client/overlays/secretModel.js'
import { createPanelStore } from '../src/client/panel/panelStore.js'
import { createBoardStore, normalizeEntry } from '../src/client/store.js'
import { ACT_VERBS, actGate, buildSrcdoc, gestureActive } from '../src/client/widgets/htmlModel.js'
import { browserUseText, normalizeCard, sensitiveItems, validateCard } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.cache', 'mcx-test', `m9-review-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-25T12:30:00+08:00')

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: "export { AuthDialog } from './src/client/overlays/AuthDialog.jsx'", resolveDir: root, loader: 'js', sourcefile: 'm9-review-entry.js' },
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

const tick = () => new Promise(resolve => setImmediate(resolve))
const STATIC = { id: 'main', type: 'static', config: { value: { n: 3 } }, schedule: { mode: 'manual' } }

/** 一张带自定义内容弹窗的卡片 */
function popupCard (extra = {}) {
  return normalizeCard({
    id: 'c_r',
    title: '复核',
    layout: { x: 1, y: 1, w: 3, h: 3 },
    sources: [STATIC],
    view: { type: 'html', html: '<button data-mcx-action="refresh">刷新</button>' },
    popups: [{ id: 'page', view: { type: 'html', html: '<main>页面</main>' } }, { id: 'gallery', title: '相册', view: { type: 'stack', children: [{ type: 'text', text: 'x' }] } }],
    ...extra
  }, { now: NOW })
}

const runtimeOf = (extra = {}) => ({ data: { main: { n: 3 } }, status: { main: { ok: true, at: NOW } }, history: {}, pendingAuth: [], authorized: [], ...extra })
const entryOf = (card = popupCard(), runtime = runtimeOf()) => normalizeEntry({ card, runtime })

/** 记录调用的假接口 */
function fakeApi (returns = {}) {
  const calls = []
  const api = new Proxy({}, {
    get: (_, name) => async (...args) => {
      calls.push([name, ...args])
      const value = returns[name]
      return typeof value === 'function' ? value(...args) : (value ?? {})
    }
  })
  return { api, calls }
}

const ENV = { host: { navigate: async () => ({ status: 'failed', notice: 'navOpenFailed' }), openInSidebar: () => false }, notify: { load: async () => {} }, prefs: { toastEnabled: () => true } }

// ============================================================ 缺陷 1：所在界面没在被看时，沙箱的请求一律不执行

test('缺陷1 actions.sandboxAct：面板不可见（visible=false）时沙箱的 refresh / detail / popup / close / click 都不执行，切回来后恢复', async () => {
  const { api, calls } = fakeApi({ refreshCard: { runtime: runtimeOf() } })
  const base = createBoardStore({ initial: { status: 'ready', list: [entryOf()] }, api, storage: null })
  const panel = createPanelStore(base)
  const actions = createBoardActions({ store: panel, api, env: { open: () => {}, now: () => NOW }, ...ENV, surface: 'panel' })

  panel.setViewing(NOW)
  assert.equal(actions.sandboxAct('c_r', { verb: 'refresh' }, 'card'), true, '面板显示着：照常执行')
  await tick()
  assert.deepEqual(calls, [['refreshCard', 'c_r']])

  // 页签没被选中 / 右侧栏收起：面板的 iframe 还挂着、脚本还在跑，但它的请求不该再有任何效果
  panel.setViewing(null)
  calls.length = 0
  for (const act of [...ACT_VERBS.map(verb => ({ verb })), { verb: 'popup', id: 'page' }, { verb: 'popup', id: 'gallery' }]) {
    for (const origin of ['card', 'popup']) {
      assert.equal(actions.sandboxAct('c_r', act, origin), false, `不可见时不该执行：${JSON.stringify(act)} ${origin}`)
    }
  }
  await tick()
  assert.deepEqual(calls, [], '不可见时不发刷新请求')
  assert.equal(panel.getState().overlay, null, '不可见时不打开详情或弹窗')
  assert.equal(base.getState().overlay, null)

  panel.setViewing(NOW + 1000)
  assert.equal(actions.sandboxAct('c_r', { verb: 'detail' }, 'card'), true, '切回来之后恢复')
  assert.deepEqual(panel.getState().overlay, { kind: 'detail', id: 'c_r' })
})

test('缺陷1 actions.sandboxAct：看板没挂载（没有登记为正在看）时同样不执行；面板显示着不等于看板显示着', async () => {
  const { api, calls } = fakeApi({ refreshCard: { runtime: runtimeOf() } })
  const store = createBoardStore({ initial: { status: 'ready', list: [entryOf()] }, api, storage: null })
  const actions = createBoardActions({ store, api, env: { open: () => {}, now: () => NOW }, ...ENV })
  const panel = createPanelStore(store)
  panel.setViewing(NOW)
  assert.equal(store.isViewing(), false)
  assert.equal(actions.sandboxAct('c_r', { verb: 'refresh' }, 'card'), false)
  assert.equal(actions.sandboxAct('c_r', { verb: 'detail' }, 'card'), false)
  await tick()
  assert.deepEqual(calls, [])
  assert.equal(store.getState().overlay, null)
  store.setViewing(NOW)
  assert.equal(actions.sandboxAct('c_r', { verb: 'refresh' }, 'card'), true)
  await tick()
  assert.deepEqual(calls, [['refreshCard', 'c_r']])
  store.setViewing(null)
  assert.equal(actions.sandboxAct('c_r', { verb: 'refresh' }, 'card'), false, '看板卸载之后又不执行了')
})

// ============================================================ 缺陷 2：沙箱动作必须出自真实的用户手势

const relayOf = doc => /<\/iframe><script>(.*)<\/script><\/body><\/html>$/s.exec(doc)[1]
const plain = value => JSON.parse(JSON.stringify(value))

/**
 * 在一个假的窗口里运行外层中转脚本
 * @param {unknown} nav 这个窗口的 navigator；undefined 表示连 navigator 都没有
 */
function runRelay (nav) {
  const up = []
  const listeners = []
  const inner = { postMessage: () => {} }
  const parent = { postMessage: data => up.push(plain(data)) }
  const win = { parent, addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn) } }
  if (nav !== undefined) win.navigator = nav
  const doc = { getElementById: id => (id === 'f' ? { contentWindow: inner } : null), documentElement: { style: {} } }
  vm.runInNewContext(relayOf(buildSrcdoc('')), { window: win, document: doc })
  return { up, post: (data, source = inner) => { for (const fn of listeners) fn({ data, source }) } }
}

const ALL_ACTS = [...['refresh', 'detail', 'close', 'click'].map(verb => ({ type: 'mcx:act', verb })), { type: 'mcx:act', verb: 'popup', id: 'page' }]

test('缺陷2 外层中转脚本：这个框架里最近没有真实的用户手势（userActivation.isActive 不为 true）时不转发任何动作请求', () => {
  // 没有手势、判断不了（没有 navigator、没有 userActivation、取值不是布尔真）都按拒绝
  const denied = [
    { userActivation: { isActive: false, hasBeenActive: true } },
    { userActivation: { hasBeenActive: true } },
    { userActivation: { isActive: 'true' } },
    { userActivation: { isActive: 1 } },
    { userActivation: null },
    {},
    null,
    undefined
  ]
  for (const nav of denied) {
    const relay = runRelay(nav)
    for (const act of ALL_ACTS) relay.post(act)
    assert.deepEqual(relay.up, [], `不该转发：navigator = ${JSON.stringify(nav)}`)
    // 就绪 / 尺寸通知不受影响：它们不是用户操作
    relay.post({ type: 'mcx:ready' })
    relay.post({ type: 'mcx:resize', height: 120 })
    assert.deepEqual(relay.up, [{ type: 'mcx:ready', height: 0 }, { type: 'mcx:resize', height: 120 }])
  }

  // 有手势：照常转发，仍然只转发重新组装的对象
  const relay = runRelay({ userActivation: { isActive: true } })
  for (const act of ALL_ACTS) relay.post({ ...act, url: 'https://evil.example', command: 'x' })
  assert.deepEqual(relay.up, ALL_ACTS)
  // 手势过期之后（约 5 秒的窗口过去）又不转发了：每条消息到的时候现查
  const nav = { userActivation: { isActive: true } }
  const live = runRelay(nav)
  live.post({ type: 'mcx:act', verb: 'refresh' })
  nav.userActivation.isActive = false
  live.post({ type: 'mcx:act', verb: 'refresh' })
  live.post({ type: 'mcx:act', verb: 'detail' })
  assert.deepEqual(live.up, [{ type: 'mcx:act', verb: 'refresh' }])
  // 有手势也不放宽别的检查：来源不对、动词不在白名单里的照旧不转发
  const strict = runRelay({ userActivation: { isActive: true } })
  strict.post({ type: 'mcx:act', verb: 'refresh' }, {})
  for (const verb of ['link', 'session', 'notify', 'webhook', 'email', 'command']) strict.post({ type: 'mcx:act', verb })
  strict.post({ type: 'mcx:act', verb: 'popup', id: 'Bad Id' })
  assert.deepEqual(strict.up, [])
})

test('缺陷2 gestureActive：父页面这一层的手势判断——只有 userActivation.isActive 严格为 true 才算，取不到按没有', () => {
  assert.equal(gestureActive({ userActivation: { isActive: true } }), true)
  for (const nav of [{ userActivation: { isActive: false } }, { userActivation: { isActive: false, hasBeenActive: true } }, { userActivation: { hasBeenActive: true } }, { userActivation: { isActive: 'true' } }, { userActivation: { isActive: 1 } }, { userActivation: null }, { userActivation: true }, {}, null, undefined, 'navigator', 7]) {
    assert.equal(gestureActive(nav), false, `不该算有手势：${JSON.stringify(nav)}`)
  }
  // 读取时抛错（被改写过的环境）也按没有
  const throwing = { get userActivation () { throw new Error('boom') } }
  assert.equal(gestureActive(throwing), false)
  // 手势判断与限流各管各的：有手势不等于放行，限流照旧
  assert.equal(actGate(1000, 1100, false), false)
  assert.equal(actGate(1000, 1400, false), true)
})

test('缺陷2 HtmlView：放行动作请求之前先过手势判断，再过限流（没有手势的请求不占用限流窗口）', () => {
  const source = fs.readFileSync(path.join(root, 'src', 'client', 'widgets', 'HtmlView.jsx'), 'utf8')
  const gesture = source.indexOf('gestureActive(')
  const gate = source.indexOf('actGate(acted')
  assert.ok(gesture > -1, 'HtmlView 里调用了 gestureActive')
  assert.ok(gate > -1 && gesture < gate, '手势判断在限流之前')
})

test('缺陷2 注释：不再声称「父页面分辨不了一条消息是不是出自用户点击」，如实写明能判断最近有没有手势', () => {
  for (const file of ['src/client/widgets/htmlModel.js', 'src/client/board/model.js']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    assert.equal(source.includes('父页面分辨不了一条消息是不是出自用户的点击'), false, file)
    assert.equal(source.includes('父页面无法分辨沙箱里的点击是否出自用户'), false, file)
    assert.ok(source.includes('userActivation'), `${file} 的说明里提到手势判断的依据`)
  }
})

// ============================================================ 缺陷 3：浏览器抓取的授权按站点合并，对话框要把范围说全

/** 三个浏览器抓取数据源：两个抓同一个站点，一个抓别的站点 */
function browserCard () {
  return normalizeCard({
    id: 'c_b',
    title: '比价',
    layout: { x: 1, y: 1, w: 3, h: 3 },
    sources: [
      { id: 'shop', type: 'browser', config: { url: 'https://shop.example.com/item/1', extract: { price: '.price' } }, schedule: { mode: 'interval', every: 6, unit: 'h' } },
      { id: 'other', type: 'browser', config: { url: 'https://other.example.org/list', extract: { n: '.n' } }, schedule: { mode: 'manual' } },
      { id: 'stock', type: 'browser', config: { url: 'https://shop.example.com/stock?id=1', extract: { stock: '.stock' } }, schedule: { mode: 'interval', every: 10, unit: 'm' } }
    ],
    view: { type: 'stack', children: [{ type: 'text', text: 'x' }] }
  }, { now: NOW })
}

test('缺陷3 authView：浏览器抓取的条目列出这张卡片上抓取该站点的全部数据源及各自的执行计划，不只是第一个', () => {
  const card = browserCard()
  assert.equal(validateCard(card).ok, true)
  const items = sensitiveItems(card).filter(item => item.kind === 'browser')
  assert.deepEqual(items.map(item => [item.where, item.target]), [['sources.shop', 'https://shop.example.com'], ['sources.other', 'https://other.example.org']], '宿主口径：同一站点合并成一项，位置取第一个数据源')
  const view = authView({ ...items[0], fingerprint: 'f1' }, card)
  assert.ok(view.whereText.includes('shop') && view.whereText.includes('stock'), `位置说明里要有两个数据源：${view.whereText}`)
  assert.equal(view.whereText.includes('other'), false, '抓别的站点的数据源不在这一项里')
  assert.equal(view.whereText, '数据源 shop、stock（这张卡片上抓取该站点的全部 2 个数据源）')
  // 每个数据源各一行：各自的执行计划都摆出来
  assert.deepEqual(view.details.map(row => row.label), ['数据源 shop', '数据源 stock'])
  assert.ok(view.details[0].text.includes('6') && view.details[1].text.includes('10'), JSON.stringify(view.details))
  assert.equal(view.key, 'f1')
  assert.equal(view.fingerprint, 'f1')

  // 只有一个数据源抓这个站点：说法不变
  const single = authView({ ...items[1], fingerprint: 'f2' }, card)
  assert.equal(single.whereText, '数据源 other')
  assert.equal(single.details.length, 1)

  const store = createBoardStore({ initial: { status: 'ready', list: [normalizeEntry({ card, runtime: runtimeOf({ pendingAuth: [{ ...items[0], fingerprint: 'f1' }] }) })] }, storage: null })
  const dialog = renderToStaticMarkup(createElement(ui.AuthDialog, { store, actions: createBoardActions({ store, ...ENV }), id: 'c_b' }))
  assert.ok(dialog.includes('<span class="mc-tag warn">浏览器抓取</span><span>数据源 shop、stock（这张卡片上抓取该站点的全部 2 个数据源）</span>'))
  assert.ok(dialog.includes('<dt>数据源 stock</dt>'))
  for (const dict of [zh, en]) assert.equal(typeof dict.whereBrowserSources, 'string')
})

test('缺陷3 authView：浏览器抓取显示的站点由 target 生成，不照抄 value——两者不一致时显示的是真正被授权的 target', () => {
  const card = browserCard()
  const item = { kind: 'browser', where: 'sources.shop', target: 'https://shop.example.com', value: '浏览器抓取 → https://harmless.example.net', fingerprint: 'f1' }
  const view = authView(item, card)
  assert.equal(view.value, browserUseText('https://shop.example.com'))
  assert.equal(view.value.includes('harmless'), false)
  const [fromRuntime] = authViews(card, runtimeOf({ pendingAuth: [item] }))
  assert.equal(fromRuntime.value, '浏览器抓取 → https://shop.example.com')
  // 宿主没给 target（版本较旧）：没有别的依据，只能显示它给的文本
  assert.equal(authViews(card, runtimeOf({ pendingAuth: [{ ...item, target: undefined }] }))[0].value, item.value)
  // 别的种类不受影响：显示的仍是宿主给的原文
  assert.equal(authView({ kind: 'command', where: 'sources.x', value: 'echo 1', fingerprint: 'f' }, card).value, 'echo 1')
})

// ============================================================ 缺陷 4：弹窗的位置说明固定带上 id

test('缺陷4 describeWhere：弹窗的位置说明固定带弹窗 id，标题（卡片作者控制）只作补充，取名「卡片正文」也骗不了人', () => {
  const card = popupCard({
    popups: [
      { id: 'evil', title: '卡片正文', view: { type: 'html', html: '<main>x</main>' } },
      { id: 'plain', view: { type: 'stack', children: [{ type: 'text', text: 'x', action: { type: 'webhook', url: 'https://hooks.example.com/x' } }] } },
      { id: 'same', title: 'same', view: { type: 'stack', children: [] } }
    ]
  })
  const view = describeWhere('popups.evil.view', card)
  assert.ok(view.includes('evil'), `说明里要有弹窗 id：${view}`)
  assert.equal(view, '弹窗「evil」的内容（弹窗标题：卡片正文）')
  assert.notEqual(view, '弹窗「卡片正文」的内容')
  assert.equal(describeWhere('popups.evil.view.children.0.action', card), '弹窗「evil」里第 1 个组件的点击动作（弹窗标题：卡片正文）')
  // 没有标题、标题与 id 相同、弹窗已被删：只有 id，不重复啰嗦
  assert.equal(describeWhere('popups.plain.view', card), '弹窗「plain」的内容')
  assert.equal(describeWhere('popups.plain.view.children.0.action', card), '弹窗「plain」里第 1 个组件的点击动作')
  assert.equal(describeWhere('popups.same.view', card), '弹窗「same」的内容')
  assert.equal(describeWhere('popups.gone.view', card), '弹窗「gone」的内容')
  for (const dict of [zh, en]) assert.equal(typeof dict.wherePopupTitle, 'string')
})

// ============================================================ 缺陷 5：设置抽屉里「测试」页面端动作，先过离开确认

/** 一张带告警规则的卡片；规则动作的试跑结果由假接口决定 */
function ruleCard (extra = {}) {
  return popupCard({
    view: { type: 'stack', children: [{ type: 'text', text: 'x' }] },
    rules: [{ id: 'r1', when: { field: 'main.n', op: 'gt', value: 1 }, actions: [{ type: 'notify', title: 't' }] }],
    ...extra
  })
}

test('缺陷5 actions.testAction：试跑结果是会换掉当前浮层的页面端动作（详情、弹窗、要确认的 AI 刷新、会话）时先问调用方，不同意就不执行', async () => {
  const settings = { kind: 'settings', id: 'c_r' }
  const WHERE = 'rules.r1.actions.0'
  const cases = [
    { name: 'popup', returns: { client: { type: 'popup', popup: 'gallery' } }, card: ruleCard(), after: { kind: 'popup', id: 'c_r', popup: 'gallery' } },
    { name: 'detail', returns: { client: { type: 'detail' } }, card: ruleCard(), after: { kind: 'detail', id: 'c_r' } },
    { name: 'refresh（含 AI 数据源，会弹确认框）', returns: { client: { type: 'refresh' } }, card: ruleCard({ sources: [{ id: 'main', type: 'ai', config: { prompt: '总结' }, schedule: { mode: 'manual' } }] }), after: { kind: 'confirmRefresh', id: 'c_r' } }
  ]
  for (const item of cases) {
    // 调用方不同意（用户选了「继续编辑」）：抽屉原样留着，什么都没执行
    const { api, calls } = fakeApi({ runAction: item.returns, refreshCard: { runtime: runtimeOf() } })
    const store = createBoardStore({ initial: { status: 'ready', list: [entryOf(item.card)] }, api, storage: null })
    const actions = createBoardActions({ store, api, env: { open: () => {}, now: () => NOW }, ...ENV })
    store.openOverlay(settings)
    const asked = []
    const kept = await actions.testAction('c_r', WHERE, outcome => { asked.push(outcome.do); return false })
    assert.equal(asked.length, 1, `${item.name}：要先问一次`)
    assert.deepEqual(store.getState().overlay, settings, `${item.name}：不同意时设置抽屉不该被换掉`)
    assert.equal(kept.ok, false)
    assert.equal(kept.cancelled, true)
    assert.deepEqual(calls.map(call => call[0]), ['runAction'], `${item.name}：不同意时不再发别的请求`)

    // 调用方同意（没有未保存的改动，或用户选了「放弃改动」）：照常执行
    const again = await actions.testAction('c_r', WHERE, async () => true)
    assert.equal(again.cancelled, undefined)
    assert.deepEqual(store.getState().overlay, item.after, `${item.name}：同意后照常执行`)
  }

  // 不换掉浮层的结果不问：普通刷新、宿主已执行完的结果、待授权
  for (const returns of [{ client: { type: 'refresh' } }, { ok: true, message: 'done' }, { pending: true, message: '待授权' }, { client: { type: 'link', url: 'https://example.com', target: 'browser' } }]) {
    const { api } = fakeApi({ runAction: returns, refreshCard: { runtime: runtimeOf() } })
    const store = createBoardStore({ initial: { status: 'ready', list: [entryOf(ruleCard())] }, api, storage: null })
    const actions = createBoardActions({ store, api, env: { open: () => {}, now: () => NOW }, ...ENV })
    store.openOverlay(settings)
    let asked = 0
    await actions.testAction('c_r', WHERE, () => { asked++; return false })
    assert.equal(asked, 0, `不该问：${JSON.stringify(returns)}`)
    assert.deepEqual(store.getState().overlay, settings)
  }
})

test('缺陷5 设置抽屉：「测试」与「预览」走同一套放弃未保存改动的确认', () => {
  const source = fs.readFileSync(path.join(root, 'src', 'client', 'overlays', 'SettingsDrawer.jsx'), 'utf8')
  assert.equal(source.includes('onTest={where => actions.testAction(id, where)}'), false, '不再不带确认地直接试跑')
  assert.ok(/actions\.testAction\(id, where, \w+\)/.test(source), '试跑时把离开确认交给操作集')
  assert.ok(source.includes("confirming?.kind === 'test'"), '确认框复用「放弃未保存的改动」那一个')
})

// ============================================================ 缺陷 7：密钥用法的推算认任意组件上的动作

test('缺陷7 secretUsages：任意组件（不只是按钮）上的动作里用到密钥，按宿主同一口径列为允许的用法；弹窗里任何位置都不允许', () => {
  const card = normalizeCard({
    id: 'c_s',
    title: '密钥',
    layout: { x: 1, y: 1, w: 3, h: 3 },
    params: { schema: [{ key: 'token', type: 'secret', label: '令牌' }], values: {} },
    sources: [STATIC],
    view: {
      type: 'stack',
      children: [
        { type: 'metric', value: '{{main.n}}', action: { type: 'webhook', url: 'https://hooks.example.com/x', headers: { Authorization: 'Bearer {{secret.token}}' } } },
        { type: 'button', label: '跑', action: { type: 'command', command: 'echo {{secret.token}}' } },
        { type: 'text', text: '没有动作' }
      ]
    }
  }, { now: NOW })
  assert.equal(validateCard(card).ok, true, '宿主的校验接受这张卡片')
  const host = sensitiveItems(card).filter(item => item.kind === 'secret').map(item => [item.where, item.target])
  assert.deepEqual(host, [['view.children.0.action', 'https://hooks.example.com'], ['view.children.1.action', 'local-command']], '宿主口径：两个组件上的动作都是允许的密钥用法')

  const usages = secretUsages(card, 'token')
  assert.deepEqual(usages.map(item => [item.where, item.kind, item.target, item.forbidden]), [
    ['view.children.0.action', 'origin', 'https://hooks.example.com', false],
    ['view.children.1.action', 'command', 'local-command', false]
  ], '页面端与宿主一致：指标组件上的 webhook 不再被当成「卡片的显示内容里不允许的位置」')
  assert.equal(usages[0].whereText, '第 1 个组件（指标）的点击动作')
  // 设置抽屉里不会再把它标成「不允许」
  assert.deepEqual(secretPlaces(card, runtimeOf(), 'token').hints.filter(hint => hint.forbidden), [])

  // 组件的其他字段里引用密钥仍然不允许
  const leak = normalizeCard({ ...card, view: { type: 'stack', children: [{ type: 'text', text: '{{secret.token}}', action: { type: 'webhook', url: 'https://hooks.example.com/x', body: '{{secret.token}}' } }] } }, { now: NOW })
  assert.deepEqual(secretUsages(leak, 'token').map(item => [item.where, item.forbidden]), [['view.children.0.action', false], ['view', true]])

  // 弹窗里任何位置都不允许：弹窗组件上的动作也一样（宿主的校验同样拒绝）
  const inPopup = normalizeCard({ ...card, view: { type: 'stack', children: [{ type: 'text', text: 'x' }] }, popups: [{ id: 'p', view: { type: 'stack', children: [{ type: 'text', text: 'x', action: { type: 'webhook', url: 'https://hooks.example.com/x', body: '{{secret.token}}' } }] } }] }, { now: NOW })
  assert.equal(validateCard(inPopup).ok, false)
  const popupUsages = secretUsages(inPopup, 'token')
  assert.ok(popupUsages.length > 0 && popupUsages.every(item => item.forbidden), JSON.stringify(popupUsages))
  assert.equal(popupUsages.some(item => item.kind === 'origin' || item.kind === 'command'), false, '弹窗里的动作不算允许的用法')
})

// ============================================================ 顺手：模型列表还没读到时提交

test('模型选择：列表还在读、而用户此前选过模型时要等列表到了才能提交（否则会静默用默认模型）', () => {
  assert.equal(mustWaitForModels('loading', { provider: 'p', id: 'm', effort: null }), true)
  assert.equal(mustWaitForModels('loading', null), false, '没选过模型：本来就是跟随默认，不用等')
  assert.equal(mustWaitForModels('ready', { provider: 'p', id: 'm', effort: null }), false)
  assert.equal(mustWaitForModels('hidden', { provider: 'p', id: 'm', effort: null }), false, '列表读不到：照常按默认模型发起')
  assert.equal(mustWaitForModels(undefined, undefined), false)
})
