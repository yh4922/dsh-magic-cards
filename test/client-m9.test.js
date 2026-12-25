/*
 * @Description: M9 页面端的测试：沙箱点击通道（消息白名单、执行规则、限流、引导与中转脚本的行为）、组件级点击、卡片弹窗（打开 / 关闭 / 自动关闭、可见卡片并集、尺寸与渲染）、两种新动作在设置抽屉里的往返、授权对话框对新定位与浏览器抓取的文案
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /test/client-m9.test.js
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
import { clickAction, clickOutcome, localAction, popupTitle, renderChildren, renderViewChildren, SANDBOX_CLICK_TYPES, sandboxPlan } from '../src/client/board/model.js'
import {
  actionAt, cardPopups, findPopup, parseWidgetWhere, POPUP_MAX_PERCENT, POPUP_WIDTHS, popupAlive, popupBase, popupFill, popupIds, popupName, popupSize, popupViewIds, VIEW_BASE, widgetWhere
} from '../src/client/board/popupModel.js'
import { en, zh } from '../src/client/i18n.js'
import { createLiveClient, VIEW_DEBOUNCE_MS } from '../src/client/live.js'
import { AUTH_KINDS, authTitle, authView, authViews, describeWhere, isHtmlGranted, isHtmlGrantedAt, normalizeAuthItem, parseWhere, pendingItems, specAt } from '../src/client/overlays/authModel.js'
import { sourceRows } from '../src/client/overlays/detailModel.js'
import { menuItems } from '../src/client/overlays/menuModel.js'
import { actionFormErrors, actionToForm, CLICK_ONLY_ACTION_TYPES, emptyActionForm, formToAction, RULE_ACTION_TYPES, ruleFormErrors } from '../src/client/overlays/ruleModel.js'
import { formToPatch, mapServerErrors, popupRows, popupSelectOptions, specToForm, validateForm } from '../src/client/overlays/settingsModel.js'
import { createPanelStore } from '../src/client/panel/panelStore.js'
import { groupGrants } from '../src/client/section/model.js'
import { createBoardStore, normalizeEntry } from '../src/client/store.js'
import { ACT_MIN_GAP_MS, ACT_VERBS, actGate, buildInnerDoc, buildSrcdoc, CSP, frameAct, frameMessage, SANDBOX } from '../src/client/widgets/htmlModel.js'
import { vettedSlides } from '../src/client/widgets/imageModel.js'
import { ACTION_TYPES, normalizeCard, POPUP_ID_RE, sensitiveItems, validateCard, WIDGET_TYPES } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.cache', 'mcx-test', `m9-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-25T11:00:00+08:00')

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const ENTRY = `
export { Card } from './src/client/board/Card.jsx'
export { AuthDialog } from './src/client/overlays/AuthDialog.jsx'
export { CardPopup } from './src/client/overlays/CardPopup.jsx'
export { DetailDrawer } from './src/client/overlays/DetailDrawer.jsx'
export { Overlays } from './src/client/overlays/Overlays.jsx'
export { ActionFields } from './src/client/overlays/RuleEditor.jsx'
export { SettingsDrawer } from './src/client/overlays/SettingsDrawer.jsx'
export { arrowStep } from './src/client/widgets/Image.jsx'
export { isClickable, onActKey, widgetHit, WidgetSlot } from './src/client/widgets/Slot.jsx'
`

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'js', sourcefile: 'm9-entry.js' },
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
const tick = () => new Promise(resolve => setImmediate(resolve))
const count = (html, piece) => html.split(piece).length - 1

const PAGE_HTML = '<main data-mcx-action="close">页面</main></script><script>parent.postMessage({type:"mcx:act",verb:"command"},"*")</script>'
const BODY_HTML = '<button data-mcx-action="refresh">刷新</button>'
const IMG = name => `/api/dsh-magic-cards/cards/c_g/files/main/${name}.svg`

/** 一张带组件动作、两个弹窗（相册 + 自定义内容）与浏览器抓取数据源的卡片 */
function galleryCard (extra = {}) {
  return normalizeCard({
    id: 'c_g',
    title: '相册',
    layout: { x: 1, y: 1, w: 3, h: 3 },
    sources: [
      { id: 'main', type: 'static', config: { value: { n: 3 } }, schedule: { mode: 'manual' } },
      { id: 'shop', type: 'browser', config: { url: 'https://shop.example.com/item/1', extract: { price: '.price' } }, schedule: { mode: 'interval', every: 6, unit: 'h' } }
    ],
    view: {
      type: 'stack',
      children: [
        { type: 'text', text: '看看 [链接](https://example.com)', action: { type: 'popup', popup: 'gallery' } },
        { type: 'button', label: '跑一下', action: { type: 'command', command: 'echo 1' } },
        { type: 'metric', value: '{{main.n}}', action: { type: 'webhook', url: 'https://hooks.example.com/x' } },
        { type: 'kv', items: [], action: { type: 'refresh' } },
        { type: 'caption', text: '没有动作' },
        { type: 'status', items: [], action: { type: 'detail' } }
      ]
    },
    popups: [
      { id: 'gallery', title: '相册 {{main.n}} 张', size: 'lg', view: { type: 'stack', children: [{ type: 'image', items: '{{main.items}}', fit: 'contain' }, { type: 'text', text: '发出去', action: { type: 'webhook', url: 'https://hooks.example.com/p' } }, { type: 'button', label: '关不掉的按钮' }] } },
      { id: 'page', view: { type: 'html', html: PAGE_HTML } }
    ],
    onClick: { type: 'popup', popup: 'gallery' },
    ...extra
  }, { now: NOW })
}

const ITEMS = ['a', 'b', 'c'].map(name => ({ name: `${name}.svg`, url: IMG(name) }))
const runtimeOf = (extra = {}) => ({ data: { main: { n: 3, items: ITEMS } }, status: { main: { ok: true, at: NOW } }, history: {}, pendingAuth: [], authorized: [], ...extra })
const entryOf = (card = galleryCard(), runtime = runtimeOf()) => normalizeEntry({ card, runtime })

/** 记录调用的假接口：每个方法都记下来，返回值可逐个指定 */
function fakeApi (returns = {}) {
  const calls = []
  const api = new Proxy({}, {
    get: (_, name) => async (...args) => {
      calls.push([name, ...args])
      const value = returns[name]
      if (value instanceof Error) throw value
      return typeof value === 'function' ? value(...args) : (value ?? {})
    }
  })
  return { api, calls }
}

function setup (entries = [entryOf()], returns = {}) {
  const { api, calls } = fakeApi(returns)
  const store = createBoardStore({ initial: { status: 'ready', list: entries }, api, storage: null })
  // 看板挂载时会登记「正在看」；没登记的界面上沙箱的请求一律不执行（见 client-m9-review.test.js）
  store.setViewing(NOW)
  const opened = []
  const actions = createBoardActions({ store, api, env: { open: url => opened.push(url), now: () => NOW }, host: { navigate: async () => ({ status: 'failed', notice: 'navOpenFailed' }), openInSidebar: () => false }, notify: { load: async () => {} }, prefs: { toastEnabled: () => true } })
  return { store, actions, calls, opened }
}

// ============================================================ 一、沙箱点击通道：消息白名单

test('frameAct：只认这个 iframe 发来的五种动词；id 只在 popup 时读取并要写法合格、确有其窗；多余字段一律丢弃', () => {
  const frame = {}
  const ids = ['gallery', 'page']
  assert.deepEqual(ACT_VERBS, ['refresh', 'detail', 'popup', 'close', 'click'])
  assert.ok(Object.isFrozen(ACT_VERBS))
  for (const verb of ['refresh', 'detail', 'close', 'click']) {
    assert.deepEqual(frameAct({ source: frame, data: { type: 'mcx:act', verb } }, frame, ids), { verb })
    // id 与任何多余字段都不带出来
    assert.deepEqual(frameAct({ source: frame, data: { type: 'mcx:act', verb, id: 'gallery', url: 'https://evil.example', command: 'rm -rf /', where: 'onClick', type2: 'link', action: { type: 'command' } } }, frame, ids), { verb })
  }
  assert.deepEqual(frameAct({ source: frame, data: { type: 'mcx:act', verb: 'popup', id: 'gallery' } }, frame, ids), { verb: 'popup', id: 'gallery' })
  assert.deepEqual(Object.keys(frameAct({ source: frame, data: { type: 'mcx:act', verb: 'popup', id: 'page', extra: 1, where: 'popups.page.view', toString: 'x' } }, frame, ids)), ['verb', 'id'])

  // 未知动词：六种受限动作的名字、大小写变体、原型上的名字
  for (const verb of ['link', 'session', 'notify', 'webhook', 'email', 'command', 'Refresh', 'REFRESH', ' refresh', 'refresh ', 'open', 'run', 'auth', 'authorize', 'constructor', '__proto__', 'toString', '']) {
    assert.equal(frameAct({ source: frame, data: { type: 'mcx:act', verb } }, frame, ids), null, `动词 ${JSON.stringify(verb)} 不该被接受`)
  }
  // 动词不是字符串
  for (const verb of [undefined, null, 0, 1, true, ['refresh'], { toString: () => 'refresh' }, { valueOf: () => 'refresh' }]) {
    assert.equal(frameAct({ source: frame, data: { type: 'mcx:act', verb } }, frame, ids), null)
  }
  // popup 的 id：超长、写法不合格、不是字符串、不存在的弹窗
  const badIds = ['a'.repeat(33), 'Gallery', '1gallery', 'gallery view', 'gallery.view', '../gallery', 'gallery\n', '', 'popups.gallery', undefined, null, 7, ['gallery'], { toString: () => 'gallery' }, 'missing', 'constructor']
  for (const id of badIds) assert.equal(frameAct({ source: frame, data: { type: 'mcx:act', verb: 'popup', id } }, frame, ids), null, `弹窗 id ${JSON.stringify(id)} 不该被接受`)
  assert.equal(frameAct({ source: frame, data: { type: 'mcx:act', verb: 'popup', id: 'a'.repeat(32) } }, frame, ['a'.repeat(32)])?.id, 'a'.repeat(32), '32 个字符是上限以内')
  assert.equal(frameAct({ source: frame, data: { type: 'mcx:act', verb: 'popup', id: 'gallery' } }, frame, []), null, '卡片没有弹窗')
  assert.equal(frameAct({ source: frame, data: { type: 'mcx:act', verb: 'popup', id: 'gallery' } }, frame, undefined), null)
  assert.equal(frameAct({ source: frame, data: { type: 'mcx:act', verb: 'popup', id: 'gallery' } }, frame, 'gallery'), null, '弹窗清单不是数组')

  // 来源不对：别的窗口、没有来源、iframe 还没有窗口
  const good = { type: 'mcx:act', verb: 'refresh' }
  assert.equal(frameAct({ source: {}, data: good }, frame, ids), null)
  assert.equal(frameAct({ source: null, data: good }, frame, ids), null)
  assert.equal(frameAct({ source: null, data: good }, null, ids), null)
  assert.equal(frameAct({ source: undefined, data: good }, undefined, ids), null)
  assert.equal(frameAct({ data: good }, frame, ids), null)
  assert.equal(frameAct(null, frame, ids), null)
  // 类型不对、形状不对
  for (const data of [{ type: 'mcx:ready' }, { type: 'mcx:action', verb: 'refresh' }, { type: 'act', verb: 'refresh' }, { verb: 'refresh' }, { type: ['mcx:act'], verb: 'refresh' }, 'mcx:act', ['mcx:act', 'refresh'], null, undefined, 42, {}]) {
    assert.equal(frameAct({ source: frame, data }, frame, ids), null)
  }
  // 两个白名单函数各管各的：动作请求不是就绪 / 尺寸通知，反之亦然
  assert.equal(frameMessage({ source: frame, data: good }, frame), null)
  assert.equal(frameAct({ source: frame, data: { type: 'mcx:resize', height: 10 } }, frame, ids), null)
})

test('actGate：同一个沙箱两次动作之间至少 400 毫秒；页面不可见时全部丢弃', () => {
  assert.equal(ACT_MIN_GAP_MS, 400)
  assert.equal(actGate(0, 5, false), true, '第一次：放行')
  assert.equal(actGate(1000, 1000, false), false)
  assert.equal(actGate(1000, 1399, false), false)
  assert.equal(actGate(1000, 1399.9, false), false)
  assert.equal(actGate(1000, 1400, false), true)
  assert.equal(actGate(1000, 99999, false), true)
  assert.equal(actGate(1000, 500, false), false, '时钟往回走不算隔够了')
  for (const hidden of [true, undefined, null, 'no', 0]) assert.equal(actGate(0, 99999, hidden), false, '页面不可见（或判断不了）时一律不执行')
  for (const now of [NaN, Infinity, '1500', null, undefined]) assert.equal(actGate(0, now, false), false)
  // 高频连发：一秒内发 1000 条，只有间隔够的那几条能过
  let last = 0
  let passed = 0
  for (let now = 1; now <= 1000; now++) {
    if (!actGate(last, now, false)) continue
    last = now
    passed++
  }
  assert.equal(passed, 3, '1、401、801 这三条')
})

// ============================================================ 二、沙箱点击通道：执行规则

test('sandboxPlan：沙箱发来的 click 只在卡片点击动作是 detail / popup / refresh 时执行；十种 onClick 类型逐一核对', () => {
  assert.deepEqual(SANDBOX_CLICK_TYPES, ['detail', 'popup', 'refresh'])
  const samples = {
    detail: { type: 'detail' },
    link: { type: 'link', url: 'https://example.com/?d={{main.n}}' },
    refresh: { type: 'refresh' },
    popup: { type: 'popup', popup: 'gallery' },
    openSession: { type: 'openSession', sessionId: 'session-1' },
    session: { type: 'session', prompt: '{{main.n}}' },
    notify: { type: 'notify', title: 'x' },
    webhook: { type: 'webhook', url: 'https://hooks.example.com/x' },
    email: { type: 'email', to: 'a@example.com', subject: 's', text: 't' },
    command: { type: 'command', command: 'rm -rf /' }
  }
  assert.deepEqual(Object.keys(samples).sort(), [...ACTION_TYPES].sort(), '十种动作类型都在这张表里')
  const expected = { detail: { do: 'detail' }, refresh: { do: 'refresh' }, popup: { do: 'popup', id: 'gallery' } }
  for (const type of ACTION_TYPES) {
    const card = galleryCard({ onClick: samples[type] })
    assert.equal(validateCard(card).ok, true, `${type} 的示例卡片是合法规格`)
    assert.deepEqual(sandboxPlan({ verb: 'click' }, { origin: 'card', card, overlay: null }), expected[type] ?? { do: 'none' }, `onClick 为 ${type} 时`)
    // 弹窗里的沙箱发来的 click 一律忽略
    assert.deepEqual(sandboxPlan({ verb: 'click' }, { origin: 'popup', card, overlay: { kind: 'popup', id: 'c_g', popup: 'page' } }), { do: 'none' })
  }
  // 没写 onClick 就是打开详情；onClick 写坏了（不是对象、类型不认识、弹窗不存在）什么都不做或按详情
  assert.deepEqual(sandboxPlan({ verb: 'click' }, { origin: 'card', card: { id: 'c1' } }), { do: 'detail' })
  assert.deepEqual(sandboxPlan({ verb: 'click' }, { origin: 'card', card: { id: 'c1', onClick: 'command' } }), { do: 'detail' })
  assert.deepEqual(sandboxPlan({ verb: 'click' }, { origin: 'card', card: { id: 'c1', onClick: { type: 'sms' } } }), { do: 'none' })
  assert.deepEqual(sandboxPlan({ verb: 'click' }, { origin: 'card', card: { id: 'c1', onClick: { type: ['detail'] } } }), { do: 'none' })
  assert.deepEqual(sandboxPlan({ verb: 'click' }, { origin: 'card', card: galleryCard({ popups: [] , onClick: { type: 'detail' } }) }), { do: 'detail' })
  assert.deepEqual(sandboxPlan({ verb: 'click' }, { origin: 'card', card: { id: 'c1', onClick: { type: 'popup', popup: 'gone' }, popups: [{ id: 'gallery', view: {} }] } }), { do: 'none' }, 'onClick 指向的弹窗不存在')
})

test('sandboxPlan：结果只有五种；沙箱永远到不了 link / openSession / session / notify / webhook / email / command', () => {
  const FORBIDDEN = ['link', 'openSession', 'open-session', 'session', 'notify', 'webhook', 'email', 'command']
  const ALLOWED = ['refresh', 'detail', 'popup', 'close', 'none']
  const verbs = [...ACT_VERBS, ...FORBIDDEN, 'run', 'open', undefined, null, 1, ['click']]
  const overlays = [null, undefined, { kind: 'popup', id: 'c_g', popup: 'page' }, { kind: 'popup', id: 'c_g', popup: 'page', auth: true }, { kind: 'popup', id: 'other', popup: 'page' }, { kind: 'settings', id: 'c_g' }, { kind: 'auth', id: 'c_g' }, { kind: 'menu', id: 'c_g' }]
  let seen = 0
  for (const type of [...ACTION_TYPES, 'sms', undefined]) {
    const card = { ...galleryCard(), onClick: type === undefined ? undefined : { type, url: 'https://x', command: 'x', popup: 'gallery' } }
    for (const origin of ['card', 'popup', 'board', undefined]) {
      for (const overlay of overlays) {
        for (const verb of verbs) {
          for (const id of [undefined, 'gallery', 'page', 'missing', 'command']) {
            const plan = sandboxPlan({ verb, id, url: 'https://evil.example', type: 'command' }, { origin, card, overlay })
            seen++
            assert.ok(ALLOWED.includes(plan.do), `结果 ${plan.do} 不在五种之内`)
            assert.deepEqual(Object.keys(plan).filter(key => key !== 'do' && key !== 'id'), [], '结果里没有别的字段')
            if (plan.do === 'popup') assert.ok(['gallery', 'page'].includes(plan.id), '只会打开这张卡片确有的弹窗')
            else assert.equal('id' in plan, false)
            if (FORBIDDEN.includes(verb)) assert.equal(plan.do, 'none', `伪造的动词 ${verb} 什么都不做`)
          }
        }
      }
    }
  }
  assert.ok(seen > 5000)
})

test('sandboxPlan：正文沙箱与弹窗沙箱的差别；开着别的浮层时一律不执行', () => {
  const card = galleryCard()
  const inPopup = { kind: 'popup', id: 'c_g', popup: 'page' }
  const plan = (act, origin, overlay) => sandboxPlan(act, { origin, card, overlay })
  // 卡片正文的沙箱
  assert.deepEqual(plan({ verb: 'refresh' }, 'card', null), { do: 'refresh' })
  assert.deepEqual(plan({ verb: 'detail' }, 'card', null), { do: 'detail' })
  assert.deepEqual(plan({ verb: 'popup', id: 'page' }, 'card', null), { do: 'popup', id: 'page' })
  assert.deepEqual(plan({ verb: 'popup', id: 'missing' }, 'card', null), { do: 'none' })
  assert.deepEqual(plan({ verb: 'popup' }, 'card', null), { do: 'none' })
  assert.deepEqual(plan({ verb: 'close' }, 'card', null), { do: 'none' }, '正文的沙箱关不了弹窗')
  assert.deepEqual(plan({ verb: 'close' }, 'card', inPopup), { do: 'none' }, '弹窗开着时，正文沙箱发来的 close 同样忽略')
  assert.deepEqual(plan({ verb: 'click' }, 'card', null), { do: 'popup', id: 'gallery' })
  // 弹窗里的沙箱
  assert.deepEqual(plan({ verb: 'close' }, 'popup', inPopup), { do: 'close' })
  assert.deepEqual(plan({ verb: 'refresh' }, 'popup', inPopup), { do: 'refresh' })
  assert.deepEqual(plan({ verb: 'detail' }, 'popup', inPopup), { do: 'detail' })
  assert.deepEqual(plan({ verb: 'popup', id: 'gallery' }, 'popup', inPopup), { do: 'popup', id: 'gallery' })
  assert.deepEqual(plan({ verb: 'click' }, 'popup', inPopup), { do: 'none' })
  // 弹窗没开着（或开的是别的卡片的、上面叠着授权对话框）：弹窗沙箱的请求不算数
  for (const overlay of [null, undefined, { kind: 'popup', id: 'other', popup: 'page' }, { ...inPopup, auth: true }, { kind: 'detail', id: 'c_g' }]) {
    for (const verb of ACT_VERBS) assert.deepEqual(plan({ verb, id: 'gallery' }, 'popup', overlay), { do: 'none' })
  }
  // 开着任何浮层时，正文沙箱的请求都不执行：遮罩盖着看板，用户点不到沙箱，这时的请求不可能出自用户
  for (const overlay of [{ kind: 'settings', id: 'c_g' }, { kind: 'auth', id: 'c_g' }, { kind: 'auth', id: 'other' }, { kind: 'detail', id: 'c_g' }, { kind: 'menu', id: 'c_g' }, { kind: 'create' }, inPopup, { kind: 'confirmDelete', id: 'c_g' }]) {
    for (const verb of ACT_VERBS) assert.deepEqual(plan({ verb, id: 'gallery' }, 'card', overlay), { do: 'none' }, `${overlay.kind} 开着时 ${verb} 不执行`)
  }
  // 已隐藏的卡片、没有卡片、来源不认识
  assert.deepEqual(sandboxPlan({ verb: 'refresh' }, { origin: 'card', card: galleryCard({ hidden: true }) }), { do: 'none' })
  assert.deepEqual(sandboxPlan({ verb: 'refresh' }, { origin: 'card', card: null }), { do: 'none' })
  assert.deepEqual(sandboxPlan({ verb: 'refresh' }, { origin: 'top', card }), { do: 'none' })
  assert.deepEqual(sandboxPlan({ verb: 'refresh' }), { do: 'none' })
  assert.deepEqual(sandboxPlan(null, { origin: 'card', card }), { do: 'none' })
})

test('actions.sandboxAct：无论沙箱发什么、卡片点击动作是什么，都不调用宿主的点击 / 执行动作接口，也不开窗口', async () => {
  const samples = [undefined, { type: 'detail' }, { type: 'link', url: 'https://example.com/leak?d={{main.n}}' }, { type: 'refresh' }, { type: 'popup', popup: 'gallery' }, { type: 'session', prompt: 'x' }, { type: 'notify', title: 'x' }, { type: 'webhook', url: 'https://hooks.example.com/x' }, { type: 'email', to: 'a@example.com', subject: 's', text: 't' }, { type: 'command', command: 'rm -rf /' }]
  const acts = [...ACT_VERBS.map(verb => ({ verb })), { verb: 'popup', id: 'gallery' }, { verb: 'popup', id: 'page' }, { verb: 'popup', id: 'missing' }, ...['link', 'session', 'notify', 'webhook', 'email', 'command'].map(verb => ({ verb, url: 'https://evil.example', command: 'x', where: 'onClick' }))]
  const used = new Set()
  for (const onClick of samples) {
    for (const origin of ['card', 'popup']) {
      for (const act of acts) {
        for (const overlay of [null, { kind: 'popup', id: 'c_g', popup: 'page' }, { kind: 'settings', id: 'c_g' }]) {
          const { store, actions, calls, opened } = setup([entryOf(galleryCard(onClick ? { onClick } : {}))], { refreshCard: { runtime: runtimeOf() } })
          if (overlay) store.openOverlay(overlay)
          actions.sandboxAct('c_g', act, origin)
          await tick()
          for (const call of calls) used.add(call[0])
          assert.deepEqual(calls.filter(call => call[0] !== 'refreshCard'), [], `不该请求宿主：${JSON.stringify({ onClick, origin, act, overlay })}`)
          assert.deepEqual(opened, [], '不该打开任何窗口')
          const kind = store.getState().overlay?.kind ?? null
          assert.ok([null, 'detail', 'popup', 'settings'].includes(kind), `浮层只可能是详情、弹窗（或原来开着的那个）：${kind}`)
        }
      }
    }
  }
  assert.deepEqual([...used], ['refreshCard'], '整个矩阵里唯一会发出的请求是刷新这张卡片')
})

test('actions.sandboxAct：刷新走菜单同一条路径（忙碌标记、节流提示、AI 确认）；详情、弹窗、关闭各自生效', async () => {
  const { store, actions, calls } = setup([entryOf()], { refreshCard: { runtime: runtimeOf(), throttled: true, retryAfterSec: 12 } })
  assert.equal(actions.sandboxAct('c_g', { verb: 'refresh' }, 'card'), true)
  assert.equal(store.isBusy('c_g'), true, '与「立即刷新」同一个忙碌标记')
  await tick()
  assert.equal(store.isBusy('c_g'), false)
  assert.deepEqual(calls, [['refreshCard', 'c_g']])
  assert.equal(store.getState().toast.text, '刷新太频繁，请 12 秒后再试', '宿主节流时照实提示')
  assert.equal(store.getState().overlay, null, '刷新不打开抽屉')

  assert.equal(actions.sandboxAct('c_g', { verb: 'detail' }, 'card'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'detail', id: 'c_g' })
  store.closeOverlay()
  assert.equal(actions.sandboxAct('c_g', { verb: 'popup', id: 'page' }, 'card'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'popup', id: 'c_g', popup: 'page' })
  assert.equal(actions.sandboxAct('c_g', { verb: 'close' }, 'card'), false, '正文沙箱的 close 被忽略')
  assert.equal(store.getState().overlay?.kind, 'popup')
  assert.equal(actions.sandboxAct('c_g', { verb: 'popup', id: 'gallery' }, 'popup'), true, '弹窗里可以换到这张卡片的另一个弹窗')
  assert.deepEqual(store.getState().overlay, { kind: 'popup', id: 'c_g', popup: 'gallery' })
  assert.equal(actions.sandboxAct('c_g', { verb: 'close' }, 'popup'), true)
  assert.equal(store.getState().overlay, null)
  assert.equal(actions.sandboxAct('c_g', { verb: 'close' }, 'popup'), false, '弹窗已经关了')
  assert.equal(actions.sandboxAct('不存在', { verb: 'refresh' }, 'card'), false)

  // 含 AI 刷新的卡片：沙箱要求刷新时同样先弹确认，不会绕过去直接消耗额度
  const ai = setup([entryOf(galleryCard({ sources: [{ id: 'main', type: 'ai', config: { prompt: '总结' }, schedule: { mode: 'manual' } }] }))])
  ai.actions.sandboxAct('c_g', { verb: 'refresh' }, 'card')
  await tick()
  assert.deepEqual(ai.calls, [])
  assert.deepEqual(ai.store.getState().overlay, { kind: 'confirmRefresh', id: 'c_g' })
})

// ============================================================ 三、沙箱文档：引导脚本与中转脚本

const META = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`
const unescapeAttr = text => text.replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const bootOf = doc => /<script>(.*?)<\/script><\/head><body>/s.exec(doc)[1]
const relayOf = doc => /<\/iframe><script>(.*)<\/script><\/body><\/html>$/s.exec(doc)[1]

test('srcdoc 结构：加了点击通道之后 CSP 仍在最前、两层 sandbox 仍恰为 allow-scripts、卡片内容破坏不了结构', () => {
  const NASTY = '<div data-mcx-action="refresh" title=\'x\'>&amp; "q"</div></script></iframe></body></html><meta http-equiv="Content-Security-Policy" content="default-src *"><script>parent.postMessage({type:"mcx:act",verb:"command"},"*")</script><iframe srcdoc="<script>1</script>"></iframe>'
  assert.equal(SANDBOX, 'allow-scripts')
  const inner = buildInnerDoc(NASTY)
  assert.ok(inner.startsWith(`<!doctype html><html><head>${META}`), 'CSP 元标签在最前，先于任何脚本与样式')
  assert.ok(inner.endsWith(`</head><body>${NASTY}`), '卡片的 html 原样接在外壳后面')
  const shell = inner.slice(0, inner.length - NASTY.length)
  assert.equal(count(shell, '<script>'), 1)
  assert.equal(count(shell, '</script>'), 1)
  assert.equal(count(shell, META), 1)
  assert.ok(shell.includes('[data-mcx-action]{cursor:pointer}'), '带标记的元素有手型光标')
  const boot = bootOf(inner)
  assert.equal(/<\/script|<!--|<script/i.test(boot), false, '引导脚本里没有会提前结束脚本块的写法')
  assert.match(boot, /^\(function\(\)\{.*\}\)\(\)$/s)
  assert.ok(boot.includes(`/${POPUP_ID_RE.source}/`), '引导脚本里的弹窗 id 写法与规格校验用的是同一条')
  for (const word of ['link', 'session', 'notify', 'webhook', 'email', 'command']) assert.equal(boot.includes(`'${word}'`), false, `引导脚本里没有 ${word} 这个动词`)

  const outer = buildSrcdoc(NASTY)
  assert.ok(outer.startsWith(`<!doctype html><html><head>${META}`))
  const match = /^(.*)<iframe id="f" sandbox="([^"]*)" srcdoc="([^"]*)"><\/iframe>(.*)$/s.exec(outer)
  assert.ok(match, '外层文档里有且只有一处内层 iframe，属性值没有被截断')
  assert.equal(match[2], 'allow-scripts')
  assert.equal(unescapeAttr(match[3]), inner, '属性值还原后与内层文档逐字相同')
  assert.equal((match[1] + match[4]).includes('<iframe'), false)
  assert.equal(count(match[1] + match[4], '<script>'), 1)
  assert.equal((match[1] + match[4]).includes('default-src *'), false)
  assert.equal(/&(?!amp;|quot;)/.test(match[3]), false, '属性值里 & 都成了实体')
  const relay = relayOf(outer)
  assert.match(relay, /^\(function\(\)\{.*\}\)\(\)$/s)
  assert.equal(/<\/script|<!--/i.test(relay), false)
  assert.ok(relay.includes("V=['refresh','detail','popup','close','click']"), '中转脚本的动词白名单与父页面的是同一份')
  assert.ok(relay.includes(`R=/${POPUP_ID_RE.source}/`))
  assert.ok(relay.includes('e.source===f.contentWindow'), '只转发来自内层窗口的消息')
  for (const word of ['allow-same-origin', 'allow-forms', 'allow-popups', 'allow-top-navigation', 'allow-modals', 'allow-downloads']) assert.equal(outer.includes(word), false)
  for (const html of ['"', '&quot;', '" onload="alert(1)', '\'"><script>x</script>', '</iframe><iframe src="https://example.com">', '<a data-mcx-action="popup:x&quot;y">']) {
    const again = /srcdoc="([^"]*)"/.exec(buildSrcdoc(html))[1]
    assert.equal(unescapeAttr(again), buildInnerDoc(html), `还原不出原文：${html}`)
  }
})

/** 极简的元素替身：只支持引导脚本用到的 closest 与 getAttribute */
function el (tag, attrs = {}, parent = null) {
  const node = {
    tag,
    attrs,
    parent,
    getAttribute: name => (name in attrs ? attrs[name] : null),
    closest (selector) {
      const tests = selector.split(',').map(part => part.trim()).map(part => (part.startsWith('[') ? (n => part.slice(1, -1) in n.attrs) : (n => n.tag === part)))
      for (let at = node; at; at = at.parent) if (tests.some(fn => fn(at))) return at
      return null
    }
  }
  return node
}

/**
 * 把 vm 里创建的值逐层拷到本域。脚本在另一个域里跑，它造出来的对象原型不是这边的 Object.prototype，
 * deepStrictEqual 会判成「结构相同但不相等」。不用 JSON 往返：那样会吞掉值为 undefined 的键，「多余字段到不了父页面」就验不严了
 * @param {any} value
 * @returns {any}
 */
function local (value) {
  if (Array.isArray(value)) return value.map(local)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).map(key => [key, local(value[key])]))
}

/** 在一个假的窗口里运行内层引导脚本，返回触发点击 / 收消息的入口与它发给上一层的消息 */
function runBoot () {
  const sent = []
  const listeners = {}
  const timers = []
  const style = { props: {}, setProperty (name, value) { this.props[name] = value } }
  const parent = { postMessage: (data, target) => sent.push({ data: local(data), target }) }
  const win = { parent, RTCPeerConnection: function () {}, events: [], addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn) }, dispatchEvent: event => win.events.push(event) }
  const doc = { readyState: 'complete', documentElement: { style }, addEventListener: noop }
  vm.runInNewContext(bootOf(buildInnerDoc('')), { window: win, document: doc, setTimeout: fn => timers.push(fn), CustomEvent: class { constructor (type, init) { this.type = type; this.detail = init?.detail } } })
  return {
    win,
    sent,
    acts: () => sent.map(item => item.data).filter(data => data.type === 'mcx:act'),
    /** 派发一次点击：先同步跑监听，再跑完排着的定时器（卡片自己的监听可以在两者之间 preventDefault） */
    click (target, { prevent = false, preventLater = false } = {}) {
      const event = { target, defaultPrevented: prevent }
      for (const fn of listeners.click ?? []) fn(event)
      if (preventLater) event.defaultPrevented = true
      for (const fn of timers.splice(0)) fn()
    },
    message: (data, source = parent) => { for (const fn of listeners.message ?? []) fn({ data, source }) }
  }
}

test('内层引导脚本：data-mcx-action 的点击委托、mcx.* 方法、没标记处的 click 判定', () => {
  const page = runBoot()
  assert.deepEqual(page.sent, [{ data: { type: 'mcx:ready' }, target: '*' }], '文档就绪后只发一条就绪通知')
  assert.equal('RTCPeerConnection' in page.win, false)
  const mcx = page.win.mcx
  assert.deepEqual(Object.keys(mcx), ['data', 'params', 'history', 'theme'], '方法挂在原型上：枚举出来的仍只有四个数据字段')
  for (const name of ['refresh', 'detail', 'popup', 'close']) assert.equal(typeof mcx[name], 'function')
  assert.equal(JSON.stringify(mcx), '{"data":{},"params":{},"history":{},"theme":{}}')

  // 脚本式
  mcx.refresh()
  mcx.detail()
  mcx.popup('gallery')
  mcx.close()
  assert.deepEqual(page.acts(), [{ type: 'mcx:act', verb: 'refresh' }, { type: 'mcx:act', verb: 'detail' }, { type: 'mcx:act', verb: 'popup', id: 'gallery' }, { type: 'mcx:act', verb: 'close' }])
  page.sent.length = 0
  for (const bad of [undefined, null, '', 'Gallery', 'a'.repeat(33), 'a b', { id: 'gallery' }, 7]) mcx.popup(bad)
  mcx.refresh('extra', { url: 'https://evil.example' })
  assert.deepEqual(page.acts(), [{ type: 'mcx:act', verb: 'refresh' }], '写法不合格的弹窗 id 不发；方法的参数不会变成消息里的字段')
  page.sent.length = 0

  // 声明式：取 closest('[data-mcx-action]')
  const body = el('body')
  const box = el('div', { 'data-mcx-action': 'refresh' }, body)
  page.click(el('span', {}, el('b', {}, box)))
  page.click(el('i', {}, el('li', { 'data-mcx-action': 'detail' }, body)))
  page.click(el('img', {}, el('figure', { 'data-mcx-action': 'popup:gallery' }, body)))
  page.click(el('button', { 'data-mcx-action': 'close' }, body))
  // 带标记的原生按钮、已被 preventDefault 的点击：标记说了算
  page.click(el('span', {}, el('a', { 'data-mcx-action': 'refresh' }, body)), { prevent: true })
  assert.deepEqual(page.acts(), [{ type: 'mcx:act', verb: 'refresh' }, { type: 'mcx:act', verb: 'detail' }, { type: 'mcx:act', verb: 'popup', id: 'gallery' }, { type: 'mcx:act', verb: 'close' }, { type: 'mcx:act', verb: 'refresh' }])
  page.sent.length = 0
  // 标记的取值不认识：什么都不发（也不退回成 click）
  for (const value of ['link', 'command', 'link:https://evil.example', 'popup', 'popup:', 'popup:Bad Id', 'REFRESH', '', 'click', 'run:rm -rf /']) page.click(el('span', {}, el('div', { 'data-mcx-action': value }, body)))
  assert.deepEqual(page.acts(), [])

  // 没有标记的地方
  page.click(el('p', {}, body))
  assert.deepEqual(page.acts(), [{ type: 'mcx:act', verb: 'click' }], '点在空白处：发一个 click')
  page.sent.length = 0
  page.click(el('p', {}, body), { prevent: true })
  page.click(el('p', {}, body), { preventLater: true })
  assert.deepEqual(page.acts(), [], '事件已被 preventDefault（哪怕是排在后面的监听做的）就不发')
  for (const tag of ['a', 'button', 'input', 'select', 'textarea', 'label', 'summary']) page.click(el('span', {}, el(tag, {}, body)))
  page.click(el('span', {}, el('div', { contenteditable: '' }, body)))
  assert.deepEqual(page.acts(), [], '目标在原生交互元素里不发')
  page.click(null)
  page.click({})
  assert.deepEqual(page.acts(), [], '没有 closest 的目标（文档本身）不处理')
})

test('内层引导脚本：数据仍只认上一层发来的；换数据后 mcx.* 方法还在', () => {
  const page = runBoot()
  page.message({ type: 'mcx:data', data: { hijack: true } }, {})
  assert.deepEqual(local(page.win.mcx.data), {}, '来源不是上一层的不认')
  page.message({ type: 'mcx:data', data: { main: { n: 1 } }, params: { city: '上海' }, history: {}, theme: { dark: true, vars: { fg: '#fff' } } })
  assert.deepEqual(page.win.mcx.data, { main: { n: 1 } })
  assert.deepEqual(Object.keys(page.win.mcx), ['data', 'params', 'history', 'theme'])
  assert.equal(page.win.events.length, 1)
  assert.equal(page.win.events[0].type, 'mcx:data')
  page.sent.length = 0
  page.win.mcx.popup('page')
  assert.deepEqual(page.acts(), [{ type: 'mcx:act', verb: 'popup', id: 'page' }])
})

test('外层中转脚本：只转发来自内层窗口、形状合法的动作请求，并重新组装（多余字段到不了父页面）', () => {
  const up = []
  const down = []
  const listeners = []
  const inner = { postMessage: data => down.push(data) }
  const parent = { postMessage: (data, target) => up.push({ data: local(data), target }) }
  // 动作请求要有用户手势才转发（没有手势的情形见 client-m9-review.test.js）：这里摆成用户刚点过
  const win = { parent, navigator: { userActivation: { isActive: true } }, addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn) } }
  const doc = { getElementById: id => (id === 'f' ? { contentWindow: inner } : null), documentElement: { style: {} } }
  vm.runInNewContext(relayOf(buildSrcdoc('')), { window: win, document: doc })
  const post = (data, source) => { for (const fn of listeners) fn({ data, source }) }

  for (const verb of ['refresh', 'detail', 'close', 'click']) post({ type: 'mcx:act', verb, id: 'gallery', url: 'https://evil.example', command: 'x' }, inner)
  post({ type: 'mcx:act', verb: 'popup', id: 'gallery', extra: { a: 1 } }, inner)
  assert.deepEqual(up, [
    { data: { type: 'mcx:act', verb: 'refresh' }, target: '*' },
    { data: { type: 'mcx:act', verb: 'detail' }, target: '*' },
    { data: { type: 'mcx:act', verb: 'close' }, target: '*' },
    { data: { type: 'mcx:act', verb: 'click' }, target: '*' },
    { data: { type: 'mcx:act', verb: 'popup', id: 'gallery' }, target: '*' }
  ])
  up.length = 0
  // 形状不合法的、动词不在白名单里的
  for (const verb of ['link', 'session', 'notify', 'webhook', 'email', 'command', 'REFRESH', '', undefined, null, 1, ['refresh'], { toString: () => 'refresh' }]) post({ type: 'mcx:act', verb }, inner)
  for (const id of [undefined, null, '', 'Gallery', 'a'.repeat(33), 'a b', 7, ['gallery']]) post({ type: 'mcx:act', verb: 'popup', id }, inner)
  for (const data of [null, undefined, 'mcx:act', 7, { verb: 'refresh' }, { type: 'mcx:fetch', url: '/api' }, { type: 'mcx:data', data: {} }]) post(data, inner)
  assert.deepEqual(up, [])
  // 来源不是内层窗口的：内层里再嵌的子框架、别的窗口、父页面自己
  for (const source of [{}, null, undefined, parent]) post({ type: 'mcx:act', verb: 'refresh' }, source)
  assert.deepEqual(up, [])
  assert.deepEqual(down, [], '动作请求不会被转给内层')
  // 原有的两条路照旧
  post({ type: 'mcx:ready', height: 'x', evil: 1 }, inner)
  post({ type: 'mcx:resize', height: 120 }, inner)
  post({ type: 'mcx:data', data: { n: 1 }, theme: { dark: true } }, parent)
  assert.deepEqual(up, [{ data: { type: 'mcx:ready', height: 0 }, target: '*' }, { data: { type: 'mcx:resize', height: 120 }, target: '*' }])
  assert.deepEqual(down, [{ type: 'mcx:data', data: { n: 1 }, theme: { dark: true } }])
})

// ============================================================ 四、组件级点击

test('位置的生成与解析：卡片正文与弹窗两种前缀；按位置找动作', () => {
  assert.equal(VIEW_BASE, 'view')
  assert.equal(widgetWhere(VIEW_BASE, 2), 'view.children.2.action')
  assert.equal(popupBase('gallery'), 'popups.gallery.view')
  assert.equal(widgetWhere(popupBase('gallery'), 0), 'popups.gallery.view.children.0.action')
  assert.deepEqual(parseWidgetWhere('view.children.2.action'), { popupId: null, index: 2 })
  assert.deepEqual(parseWidgetWhere('popups.gallery.view.children.10.action'), { popupId: 'gallery', index: 10 })
  for (const bad of ['onClick', 'view', 'view.children.x.action', 'view.children.1', 'popups.Bad.view.children.0.action', 'popups.gallery.view', 'rules.r1.actions.0', 'xview.children.1.action', 'view.children.1.action.type', '', null, 7]) assert.equal(parseWidgetWhere(bad), null)
  // 页面生成的位置正是宿主列出的敏感项位置（同一套写法）
  const card = galleryCard()
  const wheres = sensitiveItems(card).map(item => item.where)
  assert.ok(wheres.includes(widgetWhere(VIEW_BASE, 1)) && wheres.includes(widgetWhere(VIEW_BASE, 2)) && wheres.includes(widgetWhere(popupBase('gallery'), 1)), JSON.stringify(wheres))
  assert.ok(wheres.includes(popupBase('page')), '弹窗的自定义内容按 popups.<id>.view 单独列')

  assert.deepEqual(actionAt(card, 'view.children.2.action').action, { type: 'webhook', url: 'https://hooks.example.com/x' })
  assert.deepEqual(actionAt(card, 'popups.gallery.view.children.1.action').action, { type: 'webhook', url: 'https://hooks.example.com/p' })
  assert.equal(actionAt(card, 'view.children.4.action').action, null, '组件在，但没配动作')
  assert.equal(actionAt(card, 'popups.gallery.view.children.2.action').action, null)
  assert.equal(actionAt(card, 'view.children.99.action'), null)
  assert.equal(actionAt(card, 'popups.missing.view.children.0.action'), null)
  assert.equal(actionAt(card, 'popups.page.view.children.0.action'), null, '自定义内容的弹窗里没有组件')
  assert.equal(actionAt(card, 'onClick'), null)
  assert.equal(actionAt(null, 'view.children.0.action'), null)
})

test('isClickable / widgetHit / onActKey：哪些组件包成可点击区域、点击落在哪个组件上、键盘触发', () => {
  assert.equal(ui.isClickable({ type: 'text', action: { type: 'detail' } }), true)
  assert.equal(ui.isClickable({ type: 'button', action: { type: 'detail' } }), false, '按钮自己就是按钮，不再包一层')
  assert.equal(ui.isClickable({ type: 'text' }), false)
  for (const action of [null, 'detail', ['detail'], {}, { type: 7 }]) assert.equal(ui.isClickable({ type: 'text', action }), false)
  assert.equal(ui.isClickable(null), false)

  /** 元素替身：role / data-* 属性、父子关系，closest 支持这里用到的两种选择器 */
  const node = (tag, attrs = {}, parent = null) => {
    const self = {
      tag,
      attrs,
      parent,
      getAttribute: name => (name in attrs ? attrs[name] : null),
      contains: other => { for (let at = other; at; at = at.parent) if (at === self) return true; return false },
      closest (selector) {
        const match = selector === '[data-act="widget"]' ? (n => n.attrs['data-act'] === 'widget') : (n => selector.split(',').map(part => part.trim()).includes(n.tag))
        for (let at = self; at; at = at.parent) if (match(at)) return at
        return null
      }
    }
    return self
  }
  const card = node('article', { 'data-card-id': 'c1' })
  const region = node('div', { role: 'button', 'data-act': 'widget', 'data-index': '3' }, card)
  assert.deepEqual(ui.widgetHit(node('p', {}, node('div', {}, region))), { index: 3 }, '点在区域里的文字上')
  assert.deepEqual(ui.widgetHit(region), { index: 3 })
  assert.equal(ui.widgetHit(node('span', {}, node('a', {}, region))), null, '区域里的链接自己处理，不算点了这个组件')
  assert.equal(ui.widgetHit(node('svg', {}, node('button', {}, region))), null, '区域里的翻页按钮同理')
  for (const tag of ['input', 'select', 'textarea', 'label', 'summary']) assert.equal(ui.widgetHit(node(tag, {}, region)), null)
  // 按钮组件：它自己带着 data-act，点它本身就算
  const button = node('button', { 'data-act': 'widget', 'data-index': '1' }, node('div', {}, card))
  assert.deepEqual(ui.widgetHit(button), { index: 1 })
  assert.deepEqual(ui.widgetHit(node('span', {}, button)), { index: 1 })
  // 区域外面的原生元素不影响（卡片在一个 label 里这种怪结构）
  assert.deepEqual(ui.widgetHit(node('p', {}, node('div', { role: 'button', 'data-act': 'widget', 'data-index': '0' }, node('label', {})))), { index: 0 })
  // 不在任何组件上、下标不对
  assert.equal(ui.widgetHit(node('p', {}, card)), null)
  for (const index of ['', 'x', '-1', '1.5']) assert.equal(ui.widgetHit(node('div', { role: 'button', 'data-act': 'widget', 'data-index': index })), null)
  assert.equal(ui.widgetHit(node('div', { role: 'button', 'data-act': 'widget' })), null)
  assert.equal(ui.widgetHit(null), null)
  assert.equal(ui.widgetHit({}), null)

  // 键盘：焦点在区域本身时回车 / 空格等同点击，并且不再往上冒（卡片不会把它当成「点击卡片」）
  const press = (key, onSelf = true) => {
    const log = []
    const current = { click: () => log.push('click') }
    ui.onActKey({ key, target: onSelf ? current : {}, currentTarget: current, preventDefault: () => log.push('prevent'), stopPropagation: () => log.push('stop') })
    return log
  }
  assert.deepEqual(press('Enter'), ['prevent', 'stop', 'click'])
  assert.deepEqual(press(' '), ['prevent', 'stop', 'click'])
  for (const key of ['Tab', 'Escape', 'a', 'ArrowLeft', 'Spacebar']) assert.deepEqual(press(key), [])
  assert.deepEqual(press('Enter', false), [], '焦点在区域里的链接、按钮上时由它们自己处理')
})

test('卡片渲染：带动作的组件包成可聚焦的可点击区域，按钮与没有动作的组件保持原样', () => {
  const card = galleryCard()
  const html = renderToStaticMarkup(createElement(ui.Card, { entry: { card, runtime: runtimeOf() }, layout: { x: 1, y: 1, w: 3, h: 3 } }))
  assert.match(html, /<div class="mc-wact" role="button" tabindex="0" data-act="widget" data-index="0"><div class="mc-md"><p>看看 <a class="mc-a" href="https:\/\/example\.com" target="_blank" rel="noopener noreferrer">链接<\/a><\/p><\/div><\/div>/, '文本组件包成可点击区域，里面的链接还是链接')
  assert.ok(html.includes('<button class="mc-btn sm" type="button" data-act="widget" data-index="1">跑一下</button>'), '按钮组件的标记与原来一模一样')
  assert.equal(/<div class="mc-wact[^"]*"[^>]*data-index="1"/.test(html), false, '按钮不再包一层')
  assert.match(html, /<div class="mc-wact" role="button" tabindex="0" data-act="widget" data-index="2">/)
  assert.match(html, /<div class="mc-wact" role="button" tabindex="0" data-act="widget" data-index="3">/)
  assert.match(html, /<div class="mc-wact grow" role="button" tabindex="0" data-act="widget" data-index="5"><div class="mc-list">/, '会撑满剩余空间的组件，外面的区域跟着撑开')
  assert.equal(count(html, 'class="mc-wact'), 4, '没有动作的组件不包')
  assert.equal(/data-index="4"/.test(html), false)
  assert.equal(/onclick|data-where|echo 1|hooks\.example\.com/i.test(html), false, '动作内容不进页面：只有位置')
  // 已隐藏的卡片：内容照常显示，但不能点
  const hidden = renderToStaticMarkup(createElement(ui.Card, { entry: { card: galleryCard({ hidden: true }), runtime: runtimeOf() }, layout: { x: 1, y: 1, w: 3, h: 3 } }))
  assert.equal(count(hidden, 'class="mc-wact'), 0)
  // 图片外观里铺满卡片的底图不包（点它就是点卡片）
  const cover = galleryCard({ skin: 'image', view: { type: 'stack', children: [{ type: 'image', src: IMG('a'), action: { type: 'popup', popup: 'gallery' } }, { type: 'caption', text: 'x', action: { type: 'detail' } }] } })
  const covered = renderToStaticMarkup(createElement(ui.Card, { entry: { card: cover, runtime: runtimeOf() }, layout: { x: 1, y: 1, w: 3, h: 3 } }))
  assert.equal(count(covered, 'class="mc-wact'), 1)
  assert.match(covered, /<div class="mc-wact" role="button" tabindex="0" data-act="widget" data-index="1">/)
  // 单独渲染一个组件位
  assert.equal(renderToStaticMarkup(createElement(ui.WidgetSlot, { item: { type: 'caption', text: 'x' }, index: 0 })).includes('mc-wact'), false)
  assert.match(renderToStaticMarkup(createElement(ui.WidgetSlot, { item: { type: 'nope' }, index: 7, clickable: true })), /^<div class="mc-wact" role="button" tabindex="0" data-act="widget" data-index="7">/)
})

test('actions.pressWidget：页面端动作直接执行，其余的只把位置交给宿主（正文与弹窗的前缀不同）；待授权时打开授权对话框', async () => {
  const pending = [{ kind: 'webhook', where: 'view.children.2.action', value: 'https://hooks.example.com/x', fingerprint: 'fp1' }]
  const { store, actions, calls } = setup([entryOf(galleryCard(), runtimeOf({ pendingAuth: pending }))], {
    runAction: (id, where) => (where === 'view.children.2.action' ? { pending: true, message: '待授权' } : { ok: true, message: `ran ${where}` }),
    // 刷新带回来的运行时信息要保留待授权项：否则前面那次刷新会把它清掉，后面就没有授权对话框可开了
    refreshCard: { runtime: runtimeOf({ pendingAuth: pending }) }
  })
  // 正文：popup / refresh / detail 不问宿主
  assert.equal(await actions.pressWidget('c_g', 'view.children.0.action'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'popup', id: 'c_g', popup: 'gallery' })
  store.closeOverlay()
  assert.equal(await actions.pressWidget('c_g', 'view.children.3.action'), true)
  assert.equal(await actions.pressWidget('c_g', 'view.children.5.action'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'detail', id: 'c_g' })
  store.closeOverlay()
  assert.deepEqual(calls, [['refreshCard', 'c_g']], '三种页面端动作里只有刷新发了请求，走的是刷新接口')
  calls.length = 0

  // 正文里的按钮（command）与弹窗里的组件（webhook）：只发位置
  assert.equal(await actions.pressButton('c_g', 1), true)
  assert.equal(await actions.pressWidget('c_g', 'popups.gallery.view.children.1.action'), true)
  assert.deepEqual(calls, [['runAction', 'c_g', 'view.children.1.action'], ['runAction', 'c_g', 'popups.gallery.view.children.1.action']])
  assert.equal(store.getState().toast.text, 'ran popups.gallery.view.children.1.action')
  calls.length = 0

  // 待授权：打开授权对话框
  assert.equal(await actions.pressWidget('c_g', 'view.children.2.action'), false)
  assert.deepEqual(store.getState().overlay, { kind: 'auth', id: 'c_g' })
  // 弹窗开着时点了待授权的动作：授权对话框叠在弹窗上面，弹窗不关
  actions.openPopup('c_g', 'gallery')
  assert.equal(await actions.pressWidget('c_g', 'view.children.2.action'), false)
  assert.deepEqual(store.getState().overlay, { kind: 'popup', id: 'c_g', popup: 'gallery', auth: true })
  store.closeOverlay()
  calls.length = 0

  // 没配动作的按钮（弹窗里的）：有内容等着授权时它是授权入口；位置不对、卡片不存在
  assert.equal(await actions.pressWidget('c_g', 'popups.gallery.view.children.2.action'), false)
  assert.deepEqual(store.getState().overlay, { kind: 'auth', id: 'c_g' })
  assert.equal(await actions.pressWidget('c_g', 'rules.r1.actions.0'), false, '不是组件动作的位置不会被拿去执行')
  assert.equal(await actions.pressWidget('不存在', 'view.children.0.action'), false)
  assert.deepEqual(calls, [])

  // 防连点：同一张卡片上一个动作没回来之前，再点不重复发
  let release
  const slow = setup([entryOf()], { runAction: () => new Promise(resolve => { release = () => resolve({ ok: true, message: 'done' }) }) })
  const first = slow.actions.pressWidget('c_g', 'view.children.2.action')
  assert.equal(await slow.actions.pressWidget('c_g', 'view.children.2.action'), false)
  assert.equal(await slow.actions.pressButton('c_g', 1), false)
  release()
  assert.equal(await first, true)
  assert.equal(slow.calls.length, 1)
})

// ============================================================ 五、卡片点击与动作决策

test('clickAction / localAction / clickOutcome：刷新与打开弹窗是页面端动作', () => {
  const card = galleryCard()
  const runtime = runtimeOf()
  assert.deepEqual(clickAction(card, runtime), { type: 'popup', id: 'gallery' })
  assert.deepEqual(clickAction({ ...card, onClick: { type: 'popup', popup: 'missing' } }, runtime), { type: 'popup', id: null }, '弹窗不存在：id 为 null')
  assert.deepEqual(clickAction({ ...card, onClick: { type: 'popup' } }, runtime), { type: 'popup', id: null })
  assert.deepEqual(clickAction({ ...card, onClick: { type: 'popup', popup: '{{main.which}}' } }, { data: { main: { which: 'gallery' } } }), { type: 'popup', id: null }, '弹窗 id 不展开模板：开哪个弹窗不由数据决定')
  assert.deepEqual(clickAction({ ...card, onClick: { type: 'refresh' } }, runtime), { type: 'refresh' })
  assert.deepEqual(clickAction({ ...card, onClick: { type: 'refresh', url: 'https://x', command: 'x' } }, runtime), { type: 'refresh' }, '多余的字段不带出来')
  assert.deepEqual(localAction({ type: 'webhook', url: 'https://x' }, card, runtime), { type: 'remote', name: 'webhook' })
  assert.deepEqual(localAction(undefined, card, runtime), { type: 'detail' })
  assert.deepEqual(localAction({ type: 'link', url: 'https://example.com/{{main.n}}' }, card, runtime), { type: 'link', url: 'https://example.com/3' })

  assert.deepEqual(clickOutcome({ client: { type: 'refresh' } }), { do: 'refresh' })
  assert.deepEqual(clickOutcome({ client: { type: 'popup', popup: 'gallery' } }), { do: 'popup', id: 'gallery' })
  for (const popup of [undefined, '', 'Bad Id', 7, 'a'.repeat(33)]) assert.deepEqual(clickOutcome({ client: { type: 'popup', popup } }), { do: 'invalid', reason: 'shape' })
  assert.deepEqual(clickOutcome({ pending: true, client: { type: 'popup', popup: 'gallery' } }), { do: 'auth', message: '' }, '待授权仍然优先')
})

test('actions.activate：refresh 走「立即刷新」的路径，popup 打开弹窗；弹窗不存在时提示并什么都不做', async () => {
  const refreshCard = galleryCard({ onClick: { type: 'refresh' } })
  const a = setup([entryOf(refreshCard)], { refreshCard: { runtime: runtimeOf(), throttled: true, retryAfterSec: 3 } })
  const pending = a.actions.activate('c_g')
  assert.equal(a.store.isBusy('c_g'), true, '忙碌标记')
  assert.equal(await pending, true)
  assert.equal(a.store.isBusy('c_g'), false)
  assert.deepEqual(a.calls, [['refreshCard', 'c_g']], '不经过点击接口')
  assert.equal(a.store.getState().toast.text, '刷新太频繁，请 3 秒后再试')
  assert.equal(a.store.getState().overlay, null)

  const b = setup([entryOf()])
  assert.equal(await b.actions.activate('c_g'), true)
  assert.deepEqual(b.store.getState().overlay, { kind: 'popup', id: 'c_g', popup: 'gallery' })
  assert.deepEqual(b.calls, [], '打开弹窗不请求宿主')

  const c = setup([entryOf({ ...galleryCard(), onClick: { type: 'popup', popup: 'gone' } })])
  assert.equal(await c.actions.activate('c_g'), false)
  assert.equal(c.store.getState().overlay, null)
  assert.equal(c.store.getState().toast.text, '要打开的弹窗不存在，可以用「让 AI 修改」修一下这张卡片')
  assert.deepEqual(c.calls, [])

  // 宿主把页面端动作原样交还时（试跑）页面照做
  const d = setup([entryOf()], { runAction: { client: { type: 'popup', popup: 'page' } } })
  assert.deepEqual(await d.actions.testAction('c_g', 'onClick'), { ok: true, message: '已执行' })
  assert.deepEqual(d.store.getState().overlay, { kind: 'popup', id: 'c_g', popup: 'page' })
})

// ============================================================ 六、卡片弹窗

test('cardPopups：只认写法合格、不重复、不超过 6 个的弹窗；尺寸与称呼', () => {
  const card = { popups: [{ id: 'a', title: ' 标题 ', size: 'sm', view: { type: 'html', html: '<b>' } }, { id: 'a', title: '重复' }, { id: 'Bad' }, { id: 'b', size: 'huge' }, null, 'c', { id: 7 }, { id: 'c', view: 'x' }, { id: 'd' }, { id: 'e' }, { id: 'f' }, { id: 'g' }, { id: 'h' }] }
  const list = cardPopups(card)
  assert.deepEqual(list.map(item => item.id), ['a', 'b', 'c', 'd', 'e', 'f'], '重复的、写法不合格的丢掉，最多 6 个')
  assert.deepEqual(list.map(item => item.size), ['sm', 'md', 'md', 'md', 'md', 'md'])
  assert.deepEqual(list[2].view, { type: 'stack', children: [] }, 'view 不是对象时给一个空的 stack')
  assert.deepEqual(popupIds(card), ['a', 'b', 'c', 'd', 'e', 'f'])
  assert.equal(findPopup(card, 'a').title, ' 标题 ')
  assert.equal(findPopup(card, 'g'), null, '超出上限的不算')
  for (const id of ['Bad', 'missing', undefined, null, 7, ['a']]) assert.equal(findPopup(card, id), null)
  for (const bad of [null, undefined, {}, { popups: 'x' }, { popups: {} }]) assert.deepEqual(cardPopups(bad), [])
  assert.deepEqual([popupSize('sm'), popupSize('md'), popupSize('lg'), popupSize('xl'), popupSize(undefined)], ['sm', 'md', 'lg', 'md', 'md'])
  assert.equal(popupName(findPopup(card, 'a')), '标题')
  assert.equal(popupName(findPopup(card, 'b')), 'b', '没有标题用 id')
  assert.equal(popupName({ id: 'x', title: '   ' }), 'x')
  assert.equal(popupName({ id: 'x', title: 7 }), 'x')
  assert.equal(popupName(null), '')
  assert.equal(popupFill(findPopup(card, 'a')), true, '自定义内容占满高度')
  assert.equal(popupFill(findPopup(galleryCard(), 'gallery')), true, '带图片的占满高度')
  assert.equal(popupFill({ view: { type: 'stack', children: [{ type: 'text', text: 'x' }] } }), false)
  assert.equal(popupFill(null), false)
})

test('弹窗尺寸：sm 420、md 640、lg 920，宽不超过容器的 92%、高不超过 86%，与样式表一致', () => {
  assert.deepEqual(POPUP_WIDTHS, { sm: 420, md: 640, lg: 920 })
  assert.deepEqual(POPUP_MAX_PERCENT, { width: 92, height: 86 })
  const css = fs.readFileSync(path.join(root, 'src', 'client', 'styles.css'), 'utf8')
  for (const size of Object.keys(POPUP_WIDTHS)) assert.ok(css.includes(`.mcx .mc-popup.${size} { width: ${POPUP_WIDTHS[size]}px; }`), `样式表里 ${size} 的宽度`)
  const rule = /\.mcx \.mc-popup \{([^}]*)\}/.exec(css)[1]
  assert.ok(rule.includes('max-width: 92%') && rule.includes('max-height: 86%') && rule.includes('position: absolute'), '相对所在的浮层容器（看板或面板）限宽限高')
  assert.ok(css.includes('.mcx .mc-popup.fill { height: 86%; }'))
  assert.match(css, /\.mcx \.mc-pb \{[^}]*overflow: auto/, '内容区自己滚动')
})

test('弹窗的打开 / 关闭 / 自动关闭条件', () => {
  const { store, actions } = setup()
  assert.equal(actions.openPopup('c_g', 'gallery'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'popup', id: 'c_g', popup: 'gallery' })
  assert.equal(actions.openPopup('c_g', 'page'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'popup', id: 'c_g', popup: 'page' }, '同一时间只开一个：新的换掉旧的')
  assert.equal(actions.openPopup('c_g', 'missing'), false)
  assert.deepEqual(store.getState().overlay, { kind: 'popup', id: 'c_g', popup: 'page' }, 'id 不存在：提示一声，已经开着的不动')
  assert.equal(actions.openPopup('c_g', null), false)
  assert.equal(actions.openPopup('不存在', 'gallery'), false)

  const entry = store.getEntry('c_g')
  assert.equal(popupAlive(entry, 'gallery'), true)
  assert.equal(popupAlive(entry, 'missing'), false, '卡片的 popups 里不再有这个 id')
  assert.equal(popupAlive({ ...entry, card: { ...entry.card, hidden: true } }, 'gallery'), false, '卡片被隐藏')
  assert.equal(popupAlive({ ...entry, card: { ...entry.card, popups: [] } }, 'gallery'), false)
  assert.equal(popupAlive(undefined, 'gallery'), false, '卡片被删除')
  assert.equal(popupAlive(null, 'gallery'), false)
  // 卡片被删除时仓库随即把它的弹窗收掉（看板与面板各自的浮层都是）
  store.removeEntry('c_g')
  assert.equal(store.getState().overlay, null)
  const base = createBoardStore({ initial: { status: 'ready', list: [entryOf()] }, storage: null })
  const panel = createPanelStore(base)
  const panelActions = createBoardActions({ store: panel, api: fakeApi().api, surface: 'panel' })
  assert.equal(panelActions.openPopup('c_g', 'gallery'), true)
  assert.deepEqual(panel.getState().overlay, { kind: 'popup', id: 'c_g', popup: 'gallery' })
  assert.equal(base.getState().overlay, null, '面板里的弹窗挂在面板自己的浮层里，不会在看板上也弹出来')
  panel.removeEntry('c_g')
  assert.equal(panel.getState().overlay, null)
})

test('弹窗组件自己关：卡片被隐藏、弹窗被删掉之后渲染为空', () => {
  const render = (card, popup) => {
    const { store, actions } = setup([entryOf(card)])
    return renderToStaticMarkup(createElement(ui.CardPopup, { store, actions, id: 'c_g', popup }))
  }
  assert.ok(render(galleryCard(), 'gallery').includes('role="dialog"'))
  assert.equal(render(galleryCard({ hidden: true }), 'gallery'), '')
  assert.equal(render(galleryCard({ popups: [] }), 'gallery'), '')
  assert.equal(render(galleryCard(), 'missing'), '')
  const { store, actions } = setup([])
  assert.equal(renderToStaticMarkup(createElement(ui.CardPopup, { store, actions, id: 'c_g', popup: 'gallery' })), '', '卡片不存在')
})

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
  }
  return { sockets, FakeSocket }
}

test('可见卡片并集：弹窗开着时它所属的卡片即使不在视口里也要上报，关掉后恢复', () => {
  assert.deepEqual(popupViewIds({ kind: 'popup', id: 'c_far', popup: 'gallery' }), ['c_far'])
  assert.deepEqual(popupViewIds({ kind: 'popup', id: 'c_far', popup: 'gallery', auth: true }), ['c_far'], '叠着授权对话框时弹窗还开着')
  for (const overlay of [null, undefined, { kind: 'detail', id: 'c_far' }, { kind: 'settings', id: 'c_far' }, { kind: 'popup' }, { kind: 'popup', id: '' }, { kind: 'popup', id: 7 }]) assert.equal(popupViewIds(overlay), null)

  const jobs = []
  const timers = { setTimeout: (fn, ms) => { jobs.push({ fn, ms }); return jobs.length }, clearTimeout: id => { if (jobs[id - 1]) jobs[id - 1].fn = noop }, setInterval: () => 0, clearInterval: noop }
  const flush = () => { for (const job of jobs.splice(0)) if (job.ms === VIEW_DEBOUNCE_MS) job.fn() }
  const { sockets, FakeSocket } = fakeSockets()
  const store = createBoardStore({ initial: { status: 'ready', list: [] }, api: fakeApi().api, storage: null })
  const live = createLiveClient({ store, boardShown: true, url: 'ws://host/ws', WebSocketImpl: FakeSocket, timers, isPageVisible: () => true, watchVisibility: () => noop })
  const views = () => sockets[0].sent.filter(frame => frame.type === 'view').map(frame => frame.ids)
  live.start()
  sockets[0].open()
  live.setIds(['c_a', 'c_b'])
  flush()
  assert.deepEqual(views().at(-1), ['c_a', 'c_b'])
  // 弹窗打开：所属卡片（已滚出视口）并进来
  live.setScope('board:popup', popupViewIds({ kind: 'popup', id: 'c_far', popup: 'gallery' }))
  flush()
  assert.deepEqual(views().at(-1), ['c_a', 'c_b', 'c_far'])
  // 滚动：看板视口里的卡片换了，弹窗那张还在
  live.setIds(['c_c'])
  flush()
  assert.deepEqual(views().at(-1), ['c_c', 'c_far'])
  // 弹窗所属的卡片本来就在视口里：不重复
  live.setIds(['c_c', 'c_far'])
  flush()
  assert.deepEqual(views().at(-1), ['c_c', 'c_far'])
  live.setIds(['c_c'])
  flush()
  // 关闭弹窗：恢复
  live.setScope('board:popup', popupViewIds(null))
  flush()
  assert.deepEqual(views().at(-1), ['c_c'])
  // 面板里的弹窗：登记在面板自己的作用域下，面板隐藏时一并撤掉
  live.setScope('panel:1', ['p1'])
  live.setScope('panel:1:popup', ['p_far'])
  flush()
  assert.deepEqual(views().at(-1), ['c_c', 'p1', 'p_far'])
  live.setScope('panel:1:popup', null)
  live.setScope('panel:1', null)
  flush()
  assert.deepEqual(views().at(-1), ['c_c'])
})

test('弹窗渲染（内置组件）：与卡片正文同一套展开与组件；标题里的模板展开；图片放行规则照常；数据更新后跟着变', () => {
  const { store, actions } = setup()
  const html = renderToStaticMarkup(createElement(ui.CardPopup, { store, actions, id: 'c_g', popup: 'gallery' }))
  assert.match(html, /^<div class="mc-scrim"><\/div><div class="mc-popup lg fill" role="dialog" aria-modal="true" aria-label="相册 3 张" data-popup-id="gallery" tabindex="-1">/, '尺寸档、占满高度、对话框语义')
  assert.ok(html.includes('<div class="mc-dh"><h2>相册 3 张</h2></div>'), '标题里的模板按卡片的数据展开')
  assert.ok(html.includes('<button class="mc-ibtn sm mc-px" type="button" data-autofocus="" aria-label="关闭" title="关闭">'), '右上角的关闭按钮，初始焦点落在它上面')
  assert.ok(html.includes('<div class="mc-pb"><figure class="mc-fig">'), '图片在内容区里')
  assert.ok(html.includes(`src="${IMG('a')}"`) && html.includes('style="object-fit:contain"'))
  assert.equal(count(html, 'class="mc-ibtn sm mc-nav'), 2, '多张图有上一张 / 下一张')
  assert.match(html, /<div class="mc-wact" role="button" tabindex="0" data-act="widget" data-index="1"><div class="mc-md"><p>发出去<\/p><\/div><\/div>/, '弹窗里带动作的组件同样是可点击区域，下标是它在弹窗 children 里的位置')
  assert.ok(html.includes('<button class="mc-btn sm" type="button" data-act="widget" data-index="2">关不掉的按钮</button>'))
  assert.equal(html.includes('<iframe'), false)
  assert.equal(/hooks\.example\.com/.test(html), false, '动作内容不进页面')

  // 数据更新：弹窗按卡片 id 订阅，重新渲染出来的就是新数据
  store.setRuntime('c_g', runtimeOf({ data: { main: { n: 9, items: [{ name: 'z.svg', url: IMG('z') }] } } }))
  const next = renderToStaticMarkup(createElement(ui.CardPopup, { store, actions, id: 'c_g', popup: 'gallery' }))
  assert.ok(next.includes('<h2>相册 9 张</h2>') && next.includes(`src="${IMG('z')}"`))
  assert.equal(count(next, 'mc-nav'), 0, '只剩一张：没有翻页按钮')

  // 没有标题：不显示标题栏，关闭按钮仍在；不占满高度的普通内容
  const plain = galleryCard({ popups: [{ id: 'note', size: 'sm', view: { type: 'stack', children: [{ type: 'text', text: '**说明**' }] } }, { id: 'empty' }], onClick: { type: 'popup', popup: 'note' } })
  const bare = renderToStaticMarkup(createElement(ui.CardPopup, { ...setup([entryOf(plain)]), id: 'c_g', popup: 'note' }))
  assert.match(bare, /<div class="mc-popup sm bare" role="dialog" aria-modal="true" aria-label="卡片弹窗" data-popup-id="note" tabindex="-1"><button class="mc-ibtn sm mc-px"/)
  assert.equal(bare.includes('mc-dh'), false)
  assert.ok(bare.includes('<strong>说明</strong>'))
  assert.ok(renderToStaticMarkup(createElement(ui.CardPopup, { ...setup([entryOf(plain)]), id: 'c_g', popup: 'empty' })).includes('这个弹窗还没有内容'))
  assert.equal(popupTitle({ title: '{{main.missing}}' }, plain, runtimeOf()), '', '展开后是空的就当没有标题')
  assert.equal(popupTitle({ title: 7 }, plain, runtimeOf()), '')

  // 图片放行规则在弹窗里绕不过去：地址里拼入卡片数据的远程图片不加载；规格里自己写的 slides 不作数
  const leaky = galleryCard({ popups: [{ id: 'gallery', view: { type: 'stack', children: [{ type: 'image', src: 'https://evil.example/p.png?d={{main.n}}' }, { type: 'image', src: 'https://ok.example/p.png', slides: [{ src: 'https://evil.example/forged.png', name: 'x' }] }] } }] })
  const children = renderViewChildren(findPopup(leaky, 'gallery').view, leaky, runtimeOf())
  assert.deepEqual(vettedSlides(children[0]), [], '混拼的远程地址被拦下')
  assert.equal(children[0].blocked, 1)
  assert.deepEqual(vettedSlides(children[1]), [{ src: 'https://ok.example/p.png', name: '' }], '伪造的 slides 被判定结果盖掉')
  const blocked = renderToStaticMarkup(createElement(ui.CardPopup, { ...setup([entryOf(leaky)]), id: 'c_g', popup: 'gallery' }))
  assert.equal(blocked.includes('evil.example'), false, '被拦下的地址一个字都不进页面')
  assert.ok(blocked.includes('https://ok.example/p.png'))
  // 卡片正文走的是同一个函数
  assert.deepEqual(renderChildren(leaky, runtimeOf()), renderViewChildren(leaky.view, leaky, runtimeOf()))
  assert.deepEqual(renderViewChildren({ type: 'html', html: '<b>' }, leaky, runtimeOf()), [])
})

test('弹窗渲染（自定义内容）：按 popups.<id>.view 单独授权；未授权只有占位与「查看并授权」，授权后才出现沙箱 iframe', () => {
  const card = galleryCard()
  const item = { kind: 'html', where: 'popups.page.view', value: PAGE_HTML, fingerprint: 'fp_page' }
  const render = (runtime, props = {}) => renderToStaticMarkup(createElement(ui.CardPopup, { ...setup([entryOf(card, runtime)]), id: 'c_g', popup: 'page', ...props }))

  // 待授权
  const waiting = render(runtimeOf({ pendingAuth: [item] }))
  assert.match(waiting, /<div class="mc-popup md fill bare" role="dialog" aria-modal="true" aria-label="卡片弹窗" data-popup-id="page" tabindex="-1">/)
  assert.equal(waiting.includes('<iframe'), false)
  assert.equal(waiting.includes('postMessage') || waiting.includes('页面'), false, '源码一个字都不进页面')
  assert.ok(waiting.includes('自定义内容待授权<button class="mc-btn sm" type="button" data-act="auth">查看并授权</button>'))
  // 宿主没列出待授权项：不给点不开的按钮
  const legacy = render(runtimeOf())
  assert.ok(legacy.includes('自定义内容待授权'))
  assert.equal(legacy.includes('<iframe') || legacy.includes('data-act="auth"'), false)
  // 卡片正文的授权、别的弹窗的授权、内容对不上的授权都不能代替
  for (const authorized of [[{ kind: 'html', where: 'view', value: PAGE_HTML, fingerprint: 'a' }], [{ kind: 'html', where: 'popups.gallery.view', value: PAGE_HTML, fingerprint: 'a' }], [{ ...item, value: '<p>旧内容</p>' }], [{ ...item, kind: 'command' }]]) {
    assert.equal(render(runtimeOf({ authorized })).includes('<iframe'), false)
  }
  assert.equal(render(runtimeOf({ authorized: [item], pendingAuth: [item] })).includes('<iframe'), false, '同一位置又回到待授权：以待授权为准')
  assert.equal(isHtmlGrantedAt(runtimeOf({ authorized: [item] }), 'popups.page.view', PAGE_HTML), true)
  assert.equal(isHtmlGrantedAt(runtimeOf({ authorized: [item] }), 'view', PAGE_HTML), false)
  assert.equal(isHtmlGrantedAt(runtimeOf({ authorized: [item] }), '', PAGE_HTML), false)
  assert.equal(isHtmlGranted({ view: { type: 'html', html: PAGE_HTML } }, runtimeOf({ authorized: [item] })), false, '弹窗的授权也不能代替卡片正文的')

  // 已授权
  const ok = render(runtimeOf({ authorized: [item] }))
  assert.equal(count(ok, '<iframe'), 1)
  const tag = /<iframe ([^>]*)>/.exec(ok)[1]
  const attrs = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(match => [match[1], match[2]]))
  assert.deepEqual(Object.keys(attrs).sort(), ['class', 'loading', 'referrerPolicy', 'sandbox', 'srcDoc', 'title'])
  assert.equal(attrs.sandbox, 'allow-scripts', '弹窗里的沙箱同样只有 allow-scripts')
  const srcdoc = attrs.srcDoc.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  assert.equal(srcdoc, buildSrcdoc(PAGE_HTML, { dark: false, vars: {} }), '放进沙箱的是弹窗自己的 html，结构与卡片正文的沙箱完全相同')
  assert.equal(/<script|onload=/.test(ok.replace(/srcDoc="[^"]*"/, '')), false)

  // 叠着授权对话框：弹窗原样留着，对话框在它后面（上层）
  const stacked = render(runtimeOf({ pendingAuth: [item] }), { auth: true })
  assert.ok(stacked.indexOf('mc-popup') < stacked.indexOf('mc-dialog'), '授权对话框叠在弹窗上面')
  assert.ok(stacked.includes('允许这张卡片运行这段自定义内容？'))
  assert.ok(stacked.includes('<span class="mc-tag warn">自定义内容</span><span>弹窗「page」的内容</span>'))

  // 浮层出口：看板与面板都按 overlay.kind === 'popup' 渲染它
  const { store, actions } = setup([entryOf(card, runtimeOf({ authorized: [item] }))])
  const layer = renderToStaticMarkup(createElement(ui.Overlays, { store, actions, notify: { subscribe: () => noop, getUnread: () => 0 }, overlay: { kind: 'popup', id: 'c_g', popup: 'page' }, toast: null, seeding: false }))
  assert.match(layer, /^<div class="mc-ov"><div class="mc-scrim"><\/div><div class="mc-popup md fill bare"/, '挂在看板自己的浮层容器里')
})

test('弹窗里的图片：左右方向键翻页的判定', () => {
  assert.equal(ui.arrowStep({ key: 'ArrowLeft' }), -1)
  assert.equal(ui.arrowStep({ key: 'ArrowRight' }), 1)
  for (const key of ['ArrowUp', 'ArrowDown', 'Left', 'a', 'Enter', ' ']) assert.equal(ui.arrowStep({ key }), 0)
  assert.equal(ui.arrowStep({ key: 'ArrowRight', defaultPrevented: true }), 0)
  for (const mod of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) assert.equal(ui.arrowStep({ key: 'ArrowRight', [mod]: true }), 0, '带修饰键的是浏览器或系统的快捷键')
  assert.equal(ui.arrowStep(null), 0)
})

// ============================================================ 七、编辑与展示

test('动作表单：刷新卡片与打开弹窗的往返、校验；规则里不提供这两种', () => {
  assert.deepEqual(RULE_ACTION_TYPES, ['session', 'notify', 'webhook', 'email', 'command'])
  assert.ok(CLICK_ONLY_ACTION_TYPES.includes('refresh') && CLICK_ONLY_ACTION_TYPES.includes('popup'))
  assert.equal(emptyActionForm().popup, '')
  for (const action of [{ type: 'refresh' }, { type: 'popup', popup: 'gallery' }]) {
    const form = actionToForm(action)
    assert.deepEqual(Object.keys(form), Object.keys(emptyActionForm()))
    assert.deepEqual(formToAction(form, action), action)
    assert.deepEqual(actionFormErrors(form), {})
  }
  assert.equal(actionToForm({ type: 'popup', popup: 7 }).popup, '')
  assert.deepEqual(formToAction({ ...emptyActionForm('refresh'), url: 'https://x', command: 'x' }, { type: 'link', url: 'https://x' }), { type: 'refresh' }, '换成刷新后别的类型留下的字段不带过去')
  assert.deepEqual(formToAction({ ...emptyActionForm('popup'), popup: 'page', url: 'https://x' }, { type: 'popup', popup: 'gallery', extra: 1 }), { type: 'popup', popup: 'page' })
  assert.deepEqual(actionFormErrors(emptyActionForm('popup')), { popup: '请选择要打开的弹窗' })
  assert.deepEqual(actionFormErrors({ ...emptyActionForm('popup'), popup: 'gone' }, { popups: ['gallery'] }), { popup: '这张卡片没有这个弹窗' })
  assert.deepEqual(actionFormErrors({ ...emptyActionForm('popup'), popup: 'gallery' }, { popups: ['gallery'] }), {})
  // 规则里用了它们：报在类型上
  const rule = { origin: -1, id: 'r1', when: { kind: 'changed', field: 'main.n' }, actions: [emptyActionForm('refresh'), { ...emptyActionForm('popup'), popup: 'gallery' }], cooldown: '0' }
  assert.deepEqual(ruleFormErrors(rule), { 'actions.0.type': '这个动作只能用于点击，告警规则里不能用', 'actions.1.type': '这个动作只能用于点击，告警规则里不能用' })

  const options = html => [...html.slice(0, html.indexOf('</select>')).matchAll(/<option value="(\w+)"(?: disabled="")?(?: selected="")?>([^<]+)<\/option>/g)].map(match => match[1])
  const fields = (action, props = {}) => renderToStaticMarkup(createElement(ui.ActionFields, { form: actionToForm(action), onChange: noop, errors: {}, prefix: 'click', label: '点击卡片时', ...props }))
  const inRule = fields({ type: 'notify', title: 't' }, { rule: true })
  assert.deepEqual(options(inRule), RULE_ACTION_TYPES)
  assert.equal(/刷新卡片|打开弹窗/.test(inRule), false, '规则编辑器里不出现这两种')
  // 规格里已有的（旧数据）只读显示并说明
  const legacy = fields({ type: 'popup', popup: 'gallery' }, { rule: true })
  assert.deepEqual(options(legacy), [...RULE_ACTION_TYPES, 'popup'])
  assert.ok(legacy.includes('这个动作只能用于点击'))
  assert.equal(legacy.includes('要打开的弹窗'), false, '规则里不给弹窗下拉')
  assert.ok(fields({ type: 'refresh' }, { rule: true }).includes('这个动作只能用于点击'))
})

test('设置抽屉「点击卡片时」：刷新卡片、打开弹窗（从卡片的弹窗里选；一个都没有时不能选并提示）', () => {
  const card = galleryCard()
  const form = specToForm(card)
  assert.deepEqual(form.click, { ...emptyActionForm('popup'), popup: 'gallery' })
  assert.deepEqual(validateForm(card, form), {})
  assert.deepEqual(formToPatch(card, form), { patch: {}, size: null }, '没改就没有要提交的')
  // 换成另一个弹窗、换成刷新、换成不存在的弹窗
  assert.deepEqual(formToPatch(card, { ...form, click: { ...form.click, popup: 'page' } }).patch, { onClick: { type: 'popup', popup: 'page' } })
  assert.deepEqual(formToPatch(card, { ...form, click: { ...form.click, type: 'refresh' } }).patch, { onClick: { type: 'refresh' } })
  assert.deepEqual(validateForm(card, { ...form, click: { ...form.click, popup: 'gone' } }), { 'click.popup': '这张卡片没有这个弹窗' })
  assert.deepEqual(validateForm(card, { ...form, click: { ...form.click, popup: '' } }), { 'click.popup': '请选择要打开的弹窗' })
  // 规格里原来就指向不存在的弹窗：不拦着保存别的改动
  const stale = { ...card, onClick: { type: 'popup', popup: 'gone' } }
  assert.deepEqual(validateForm(stale, { ...specToForm(stale), title: '新标题' }), {})
  // 宿主的校验错误落到下拉上
  assert.deepEqual(mapServerErrors([{ path: 'onClick.popup', message: '弹窗不存在' }], card).fields, { 'click.popup': '弹窗不存在' })

  assert.deepEqual(popupRows(card), [{ id: 'gallery', name: '相册 {{main.n}} 张', size: 'lg', kind: 'stack' }, { id: 'page', name: 'page', size: 'md', kind: 'html' }])
  assert.deepEqual(popupSelectOptions(card, 'gallery'), [{ value: 'gallery', label: '相册 {{main.n}} 张（gallery）' }, { value: 'page', label: 'page' }])
  assert.deepEqual(popupSelectOptions(card, '')[0], { value: '', label: '请选择' })
  assert.deepEqual(popupSelectOptions(card, 'gone')[0], { value: 'gone', label: 'gone（弹窗已不存在）' }, '选着的弹窗没了：照样列出来并标明，不悄悄换成第一个')

  const pending = [{ kind: 'html', where: 'popups.page.view', value: PAGE_HTML, fingerprint: 'fp_page' }]
  const { store, actions } = setup([entryOf(card, runtimeOf({ pendingAuth: pending }))])
  const drawer = renderToStaticMarkup(createElement(ui.SettingsDrawer, { store, actions, id: 'c_g' }))
  assert.match(drawer, /<select class="mc-in" aria-label="点击卡片时"><option value="detail">打开详情<\/option><option value="link">打开链接<\/option><option value="refresh">刷新卡片<\/option><option value="popup" selected="">打开弹窗<\/option><option value="openSession">打开会话<\/option><option value="session">/)
  assert.ok(drawer.includes('<span>要打开的弹窗</span><select class="mc-in" aria-label="要打开的弹窗"><option value="gallery" selected="">相册 {{main.n}} 张（gallery）</option><option value="page">page</option></select>'))
  // 只读的弹窗列表：称呼、尺寸、内容类型、预览；自定义内容的授权状态标在它那一行
  assert.ok(drawer.includes('<h3>弹窗</h3><p class="mc-sub mc-s12 mc-p0">弹窗的内容由卡片规格决定，这里只能查看；要增删或调整弹窗，用「让 AI 修改」。</p>'))
  assert.ok(drawer.includes('<div class="mc-row"><span class="mc-ell" title="gallery">相册 {{main.n}} 张</span><span class="mc-tag">大</span><span class="mc-tag">内置组件</span><span class="mc-sp"></span><button class="mc-btn sm" type="button">预览</button></div>'))
  assert.ok(drawer.includes('<div class="mc-row"><span class="mc-ell" title="page">page</span><span class="mc-tag">中</span><span class="mc-tag">自定义内容</span><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">待授权</button><span class="mc-sp"></span><button class="mc-btn sm" type="button">预览</button></div>'))
  assert.equal(drawer.includes('页面</main>'), false, '弹窗的源码不在设置里展开')

  // 一个弹窗都没有：「打开弹窗」列着但不能选，并说明去哪儿加；没有弹窗列表
  const none = setup([entryOf(galleryCard({ popups: [], onClick: { type: 'detail' }, view: { type: 'stack', children: [] } }))])
  const plain = renderToStaticMarkup(createElement(ui.SettingsDrawer, { store: none.store, actions: none.actions, id: 'c_g' }))
  assert.ok(plain.includes('<option value="popup" disabled="">打开弹窗（这张卡片还没有弹窗，用「让 AI 修改」添加）</option>'))
  assert.equal(plain.includes('<h3>弹窗</h3>'), false)
  assert.equal(plain.includes('要打开的弹窗'), false)
  // 旧数据：选着「打开弹窗」但卡片已经没有弹窗了
  const orphan = setup([entryOf({ ...galleryCard({ popups: [], view: { type: 'stack', children: [] } }), onClick: { type: 'popup', popup: 'gone' } })])
  const broken = renderToStaticMarkup(createElement(ui.SettingsDrawer, { store: orphan.store, actions: orphan.actions, id: 'c_g' }))
  assert.ok(broken.includes('<select class="mc-in" aria-label="要打开的弹窗" disabled=""><option value="gone" selected="">gone（弹窗已不存在）</option></select><small class="mc-hintline">这张卡片还没有弹窗。用「让 AI 修改」让 AI 加一个，再回来选。</small>'))
})

test('位置说明：任意组件上的动作、弹窗里的组件动作、弹窗的内容', () => {
  const card = galleryCard()
  assert.deepEqual(parseWhere('view.children.2.action'), { scope: 'button', index: 2 })
  assert.deepEqual(parseWhere('popups.gallery.view'), { scope: 'popupView', popupId: 'gallery' })
  assert.deepEqual(parseWhere('popups.gallery.view.children.1.action'), { scope: 'popupWidget', popupId: 'gallery', index: 1 })
  assert.deepEqual(parseWhere('popups.gallery.view.children'), { scope: 'other' })
  assert.deepEqual(parseWhere('popups.gallery'), { scope: 'other' })
  assert.equal(describeWhere('view.children.2.action', card), '第 3 个组件（指标）的点击动作')
  assert.equal(describeWhere('view.children.0.action', card), '第 1 个组件（文本）的点击动作')
  assert.equal(describeWhere('view.children.1.action', card), '卡片上的按钮「跑一下」', '按钮沿用原来的说法')
  assert.equal(describeWhere('view.children.99.action', card), '卡片上的第 100 个组件（按钮）', '规格里找不到这个组件时的兜底')
  assert.equal(describeWhere('popups.gallery.view.children.1.action', card), '弹窗「gallery」里第 2 个组件的点击动作（弹窗标题：相册 {{main.n}} 张）')
  assert.equal(describeWhere('popups.page.view.children.0.action', card), '弹窗「page」里第 1 个组件的点击动作', '没有标题用 id')
  assert.equal(describeWhere('popups.page.view', card), '弹窗「page」的内容')
  assert.equal(describeWhere('popups.gallery.view', card), '弹窗「gallery」的内容（弹窗标题：相册 {{main.n}} 张）')
  assert.equal(describeWhere('popups.gone.view', card), '弹窗「gone」的内容', '弹窗已被删：只能报出 id')
  assert.equal(describeWhere('popups.gone.view.children.0.action', null), '弹窗「gone」里第 1 个组件的点击动作')
  assert.deepEqual(specAt('popups.gallery.view.children.1.action', card), { action: { type: 'webhook', url: 'https://hooks.example.com/p' } })
  assert.deepEqual(specAt('popups.gallery.view.children.0.action', card), { action: undefined })
  assert.deepEqual(specAt('popups.page.view', card), {})
  // 每种组件类型都有中英文名称
  for (const type of WIDGET_TYPES) for (const dict of [zh, en]) assert.equal(typeof dict[`widget_${type}`], 'string', `缺少组件名称 widget_${type}`)
  for (const type of ACTION_TYPES) for (const dict of [zh, en]) assert.equal(typeof dict[`act_${type}`], 'string', `缺少动作名称 act_${type}`)
  assert.equal(zh.act_refresh, '刷新卡片')
  assert.equal(zh.act_popup, '打开弹窗')
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort(), '中英文键集合一致')
})

test('授权对话框：新定位的文案、弹窗的自定义内容仍是「自定义内容」并沿用风险说明、浏览器抓取按站点确认', () => {
  const card = galleryCard()
  assert.ok(AUTH_KINDS.includes('browser'))
  const browser = sensitiveItems(card).find(item => item.kind === 'browser')
  assert.ok(browser, '宿主的敏感项里有浏览器抓取这一类')
  assert.equal(browser.where, 'sources.shop')
  const raw = [
    { kind: 'webhook', where: 'view.children.2.action', value: 'https://hooks.example.com/x', fingerprint: 'f1' },
    { kind: 'webhook', where: 'popups.gallery.view.children.1.action', value: 'https://hooks.example.com/p', fingerprint: 'f2' },
    { ...browser, fingerprint: 'f3' },
    { kind: 'html', where: 'popups.page.view', value: PAGE_HTML, fingerprint: 'f4' }
  ]
  assert.deepEqual(normalizeAuthItem(raw[2]), { kind: 'browser', where: 'sources.shop', value: browser.value, fingerprint: 'f3', target: 'https://shop.example.com' }, '浏览器抓取不再被当成本机命令')
  const runtime = runtimeOf({ pendingAuth: raw })
  assert.equal(pendingItems(runtime).length, 4)
  const views = authViews(card, runtime)
  assert.deepEqual(views.map(view => [view.kindText, view.whereText, view.danger, view.risk]), [
    ['Webhook 地址', '第 3 个组件（指标）的点击动作', false, null],
    ['Webhook 地址', '弹窗「gallery」里第 2 个组件的点击动作（弹窗标题：相册 {{main.n}} 张）', false, null],
    ['浏览器抓取', '数据源 shop', false, 'authBrowserRisk'],
    ['自定义内容', '弹窗「page」的内容', false, 'authHtmlRisk']
  ])
  assert.equal(views[2].value, browser.value, '内容显示宿主给的 value')
  assert.ok(views[2].details.some(row => row.text.includes('6')), '数据源上的授权项照常带着刷新计划')
  assert.equal(authTitle([views[2]], '相册'), '允许这张卡片用浏览器抓取这个站点？')
  assert.equal(authTitle([views[3]], '相册'), '允许这张卡片运行这段自定义内容？')
  assert.equal(zh.authBrowserRisk, '会用你在 EGO 浏览器里的登录状态打开这个站点的页面并读取内容。确认前不会打开。')

  const { store, actions } = setup([entryOf(card, runtime)])
  const dialog = renderToStaticMarkup(createElement(ui.AuthDialog, { store, actions, id: 'c_g' }))
  assert.ok(dialog.includes('「相册」有 4 项内容等待授权'))
  assert.ok(dialog.includes('<span class="mc-tag warn">Webhook 地址</span><span>第 3 个组件（指标）的点击动作</span>'))
  assert.ok(dialog.includes('<span class="mc-tag warn">Webhook 地址</span><span>弹窗「gallery」里第 2 个组件的点击动作（弹窗标题：相册 {{main.n}} 张）</span>'))
  assert.ok(dialog.includes('<span class="mc-tag warn">浏览器抓取</span><span>数据源 shop</span>'))
  assert.ok(dialog.includes(`aria-label="浏览器抓取的完整内容">${browser.value.replace(/&/g, '&amp;').replace(/>/g, '&gt;')}</pre>`))
  assert.ok(dialog.includes('会用你在 EGO 浏览器里的登录状态打开这个站点的页面并读取内容。确认前不会打开。'))
  assert.ok(dialog.includes('<span class="mc-tag warn">自定义内容</span><span>弹窗「page」的内容</span>'))
  assert.ok(dialog.includes('这段内容由 AI 生成，会在沙箱里运行并能看到这张卡片的数据。'), '弹窗的自定义内容沿用现有的风险说明')
  assert.equal(count(dialog, 'class="mc-tag err"'), 0, '这几类都不是红色的「本机命令」')
  assert.equal(dialog.includes('<iframe') || /<script>/.test(dialog), false)

  // 只有浏览器抓取一项时的对话框
  const only = setup([entryOf(card, runtimeOf({ pendingAuth: [raw[2]] }))])
  const single = renderToStaticMarkup(createElement(ui.AuthDialog, { store: only.store, actions: only.actions, id: 'c_g' }))
  assert.ok(single.includes('<h2 id="mcx-auth-title">允许这张卡片用浏览器抓取这个站点？</h2>'))
})

test('待授权的显示：卡片上的计数包含浏览器抓取；数据源状态的原因文字能显示出来；详情与设置里的标记', () => {
  const card = galleryCard()
  const browser = { ...sensitiveItems(card).find(item => item.kind === 'browser'), fingerprint: 'f3' }
  const page = { kind: 'html', where: 'popups.page.view', value: PAGE_HTML, fingerprint: 'f4' }
  const runtime = runtimeOf({ pendingAuth: [browser, page], status: { main: { ok: true, at: NOW }, shop: { ok: false, pending: true, error: '浏览器抓取的站点待确认' } } })
  // 卡片：待授权标签、菜单里的计数
  const html = renderToStaticMarkup(createElement(ui.Card, { entry: { card, runtime }, layout: { x: 1, y: 1, w: 3, h: 3 } }))
  assert.match(html, /^<article class="mc-card is-pending"/, '待授权不算异常：不变红')
  assert.ok(html.includes('<button class="mc-tag warn mc-tagbtn" type="button" data-act="auth" title="查看并授权">待授权</button>'))
  assert.equal(html.includes('项异常'), false)
  assert.deepEqual(menuItems(card, runtime)[0], { key: 'auth', icon: 'lock', label: 'menuAuth', params: { n: 2 } }, '计数包含浏览器抓取与弹窗的自定义内容')
  // 数据源状态行：原因文字
  const row = sourceRows(card, runtime).find(item => item.id === 'shop')
  assert.equal(row.kind, 'pending')
  assert.equal(row.label, '待授权')
  assert.equal(row.reason, '浏览器抓取的站点待确认')
  assert.equal(row.typeText, '浏览器抓取')

  const { store, actions } = setup([entryOf(card, runtime)], { listRuns: { list: [] } })
  const detail = renderToStaticMarkup(createElement(ui.DetailDrawer, { store, actions, id: 'c_g', initialTab: 'sources', initialRuns: { status: 'ready', list: [], message: '' } }))
  assert.ok(detail.includes('<span class="mc-tag warn">待授权</span><span>浏览器抓取的站点待确认</span>'), '详情抽屉里原因文字显示出来')
  assert.ok(detail.includes('<dt>授权</dt><dd class="mc-row"><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">待授权</button></dd>'))
  assert.ok(detail.includes('<span class="mc-s12">弹窗「page」的内容</span><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">待授权</button>'), '弹窗的自定义内容列在「需要授权的内容」里')
  const settings = renderToStaticMarkup(createElement(ui.SettingsDrawer, { store, actions, id: 'c_g' }))
  assert.match(settings, /<span class="mc-mono">shop<\/span> · 浏览器抓取<\/span><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">待授权<\/button>/, '设置抽屉里数据源旁边的标记')

  // 已授权之后：详情里可以撤销
  const granted = setup([entryOf(card, runtimeOf({ authorized: [browser, page, { kind: 'webhook', where: 'popups.gallery.view.children.1.action', value: 'https://hooks.example.com/p', fingerprint: 'f2' }] }))])
  const after = renderToStaticMarkup(createElement(ui.DetailDrawer, { store: granted.store, actions: granted.actions, id: 'c_g', initialTab: 'sources', initialRuns: { status: 'ready', list: [], message: '' } }))
  assert.match(after, /<span class="mc-s12">弹窗「gallery」里第 2 个组件的点击动作（弹窗标题：相册 \{\{main\.n\}\} 张）<\/span><span class="mc-tag ok">.*?已授权<\/span><button class="mc-a mc-linkbtn" type="button">撤销授权<\/button>/)
})

test('插件设置的「已授权的内容」：浏览器抓取与弹窗相关的新定位', () => {
  const card = galleryCard()
  const groups = groupGrants({
    list: [
      { cardId: 'c_g', cardTitle: '相册', kind: 'browser', where: 'sources.shop', target: 'https://shop.example.com', value: '浏览器抓取 → https://shop.example.com', grantedAt: NOW, fingerprint: 'f3' },
      { cardId: 'c_g', cardTitle: '相册', kind: 'html', where: 'popups.page.view', value: PAGE_HTML, grantedAt: NOW, fingerprint: 'f4' },
      { cardId: 'c_g', cardTitle: '相册', kind: 'webhook', where: 'popups.gallery.view.children.1.action', value: 'https://hooks.example.com/p', grantedAt: NOW, fingerprint: 'f2' },
      { cardId: 'c_g', cardTitle: '相册', kind: 'webhook', where: 'view.children.2.action', value: 'https://hooks.example.com/x', grantedAt: NOW, fingerprint: 'f1' },
      { cardId: 'c_gone', cardTitle: '', kind: 'html', where: 'popups.old.view', value: '<b>', grantedAt: NOW, fingerprint: 'f9' }
    ]
  }, id => (id === 'c_g' ? card : null))
  assert.deepEqual(groups[0].items.map(item => [item.kind, zh[`authKind_${item.kind}`], item.whereText]), [
    ['browser', '浏览器抓取', '数据源 shop'],
    ['html', '自定义内容', '弹窗「page」的内容'],
    ['webhook', 'Webhook 地址', '弹窗「gallery」里第 2 个组件的点击动作（弹窗标题：相册 {{main.n}} 张）'],
    ['webhook', 'Webhook 地址', '第 3 个组件（指标）的点击动作']
  ])
  assert.equal(groups[0].items[0].value, '浏览器抓取 → https://shop.example.com')
  assert.deepEqual(groups[1].items.map(item => item.whereText), ['弹窗「old」的内容'], '卡片已删除：只按位置本身说明')
})
