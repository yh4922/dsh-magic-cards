/*
 * @Description: 浮层渲染测试：用 react-dom/server 渲染各浮层打开状态的看板（菜单、详情、设置、新建、让 AI 修改、删除确认、轻提示），检查关键文字、结构与无障碍属性
 * @Author: Yohann
 * @Date: 2026-12-24 17:40:00
 * @FilePath: /test/client-overlays.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sampleCards } from '../src/shared/samples.js'
import { normalizeCard, sensitiveItems } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'node_modules', '.cache', 'mcx-test')
const outfile = path.join(outDir, `overlays-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-24T14:00:00+08:00')
const DAY = 86400000

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const ENTRY = `
export { BoardView } from './src/client/board/Board.jsx'
export { Card, CardSlot } from './src/client/board/Card.jsx'
export { createBoardActions } from './src/client/board/actions.js'
export { liveLabel } from './src/client/board/Filters.jsx'
export { radioMove } from './src/client/overlays/controls.jsx'
export { DetailDrawer } from './src/client/overlays/DetailDrawer.jsx'
export { ConfirmDialog, TEMPLATES } from './src/client/overlays/Dialogs.jsx'
export { createBoardStore } from './src/client/store.js'
`

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'js', sourcefile: 'overlays-entry.js' },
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

/** 一张带历史、参数表单、两个数据源和告警规则的价格卡片 */
function priceCard (extra = {}) {
  return normalizeCard({
    id: 'c_price',
    title: '显示器到手价',
    icon: 'globe',
    tags: ['监控', '购物'],
    color: 'c3',
    layout: { x: 8, y: 3, w: 3, h: 3 },
    createdBy: 'ai',
    params: {
      schema: [
        { key: 'url', label: '商品页地址', type: 'url' },
        { key: 'mode', label: '抓取方式', type: 'select', options: [{ value: 'browser', label: '浏览器抓取' }, { value: 'html', label: '静态抓取' }] },
        { key: 'retries', label: '重试次数', type: 'number' },
        { key: 'notify', label: '降价时通知', type: 'switch' },
        { key: 'timeout', label: '超时', type: 'duration' },
        { key: 'token', label: '比价接口令牌', type: 'secret' }
      ],
      values: { url: 'https://shop.example.com/item/100012345', mode: 'browser', retries: 2, notify: true, timeout: 30 }
    },
    sources: [
      { id: 'main', type: 'browser', config: { url: '{{params.url}}' }, schedule: { mode: 'interval', every: 6, unit: 'h' }, history: { field: 'price', max: 500 } },
      { id: 'rate', type: 'http', config: { url: 'https://api.example.com/rate' }, schedule: { mode: 'times', times: [{ days: 'daily', at: '09:00' }, { days: [1, 5], at: '18:30' }] } }
    ],
    view: {
      type: 'stack',
      children: [
        { type: 'metric', prefix: '¥', value: '{{main.price}}', delta: { text: '↓ ¥200', tone: 'ok' } },
        { type: 'line', series: [{ from: 'main.price' }], step: true }
      ]
    },
    onClick: { type: 'detail' },
    rules: [{ id: 'r1', when: { changed: 'main.price' }, actions: [{ type: 'notify', title: '价格变化' }, { type: 'webhook', url: 'https://hooks.example.com/x' }], cooldownMin: 720 }],
    ...extra
  }, { now: NOW })
}

const priceRuntime = () => ({
  data: { main: { price: '2,899', url: 'https://shop.example.com/item/100012345' }, rate: { usd: 7.05 } },
  status: { main: { ok: true, at: NOW - 3 * 60000 }, rate: { ok: false, at: NOW - 60000, error: 'HTTP 502', failures: 2 } },
  history: { 'main.price': [[NOW - 30 * DAY, 3299], [NOW - 20 * DAY, 3199], [NOW - 10 * DAY, 3099], [NOW, 2899]] },
  pendingAuth: []
})

const entryOf = (card, runtime = {}) => ({ card, runtime: { data: {}, status: {}, history: {}, pendingAuth: [], ...runtime } })

/** 宿主会为这张卡片列出的密钥使用项（文本与页面共用 shared/spec.js，这里补上指纹）：设置抽屉里的「使用位置」以它们为准 */
const secretItemsOf = card => sensitiveItems(card).filter(item => item.kind === 'secret').map((item, index) => ({ ...item, fingerprint: `fp_s${index}` }))

/** 示例卡片 + 价格卡片；static 数据源的数据按宿主的口径给出 */
function boardList (extraCard = {}) {
  const samples = sampleCards({ now: NOW }).filter(card => card.title !== '显示器到手价').map(card => {
    const data = {}
    const status = {}
    for (const source of card.sources) {
      data[source.id] = source.config?.value ?? null
      status[source.id] = { ok: true, at: NOW }
    }
    return entryOf(card, { data, status })
  })
  return [...samples, entryOf(priceCard(extraCard), priceRuntime())]
}

/** 渲染看板，可带浮层与提示 */
function renderBoard (initial) {
  const store = ui.createBoardStore({ initial: { status: 'ready', list: boardList(), ...initial }, api: { listCards: async () => ({ list: [] }), createCard: async () => ({}) }, storage: null })
  return renderToStaticMarkup(createElement(ui.BoardView, { store }))
}

/** 截出浮层那一段（看板主体之后的部分） */
const overlayOf = html => html.slice(html.indexOf('<div class="mc-ov">'))
const count = (html, piece) => html.split(piece).length - 1

function assertClean (html) {
  for (const word of ['undefined', 'NaN', '[object Object]', 'dangerouslySetInnerHTML', '{{']) {
    assert.equal(html.includes(word), false, `渲染结果里不应出现 ${word}`)
  }
}

test('没有浮层时：看板里不渲染任何浮层节点', () => {
  const html = renderBoard({})
  assert.equal(html.includes('mc-ov'), false)
  assert.equal(html.includes('mc-toast'), false)
  assert.equal(html.includes('mc-scrim'), false)
  assert.match(html, /^<div class="mc-page"><div class="mc-scroll">/, '浮层与看板主体同在看板根节点内')
})

test('卡片菜单：项目齐全，按锚点定位，所属卡片高亮', () => {
  const html = renderBoard({ overlay: { kind: 'menu', id: 'c_price', anchor: { x: 176, y: 316 }, bounds: { w: 1000, h: 700 } } })
  assertClean(html)
  const layer = overlayOf(html)
  assert.match(layer, /^<div class="mc-ov"><div class="mc-catch"><\/div><div class="mc-menu" role="menu" aria-label="更多操作" tabindex="-1" style="left:176px;top:316px">/)
  const labels = [...layer.matchAll(/<div id="mcx-menu-\d+" class="mc-mi[^"]*" role="menuitem"[^>]*><svg.*?<\/svg>([^<]+)(?:<svg class="mc-i s12 mc-arrow".*?<\/svg>)?<\/div>/g)].map(match => match[1])
  assert.deepEqual(labels, ['立即刷新', '让 AI 修改', '设置', '复制一张', '关联项目', '置顶', '隐藏', '导出 JSON', '删除'])
  assert.equal(count(layer, '<div class="mc-msep" role="separator"></div>'), 2)
  assert.match(layer, /<div id="mcx-menu-10" class="mc-mi danger" role="menuitem">/)
  // 这张卡片有一个数据源上次抓取失败，所以同时带着异常的红框
  assert.match(html, /<article class="mc-card is-alert is-menu" style="[^"]*" aria-label="显示器到手价" data-card-id="c_price"/, '菜单所属的卡片高亮')
  assert.equal(count(html, 'is-menu'), 1)
  assert.equal(count(html, 'aria-expanded="true"'), 1)

  // 贴着右下角打开：翻到指针的左上方
  const flipped = overlayOf(renderBoard({ overlay: { kind: 'menu', id: 'c_price', anchor: { x: 980, y: 680 }, bounds: { w: 1000, h: 700 } } }))
  assert.ok(flipped.includes('style="left:792px;top:376px"'))

  // 置顶 / 已隐藏的卡片：两项换成反向操作
  const hidden = sampleCards({ now: NOW }).find(card => card.hidden)
  const list = [entryOf({ ...hidden, pinned: true })]
  const state = overlayOf(renderBoard({ list, filter: { kind: 'hidden', tag: null }, overlay: { kind: 'menu', id: hidden.id, anchor: { x: 10, y: 10 }, bounds: { w: 1000, h: 700 } } }))
  assert.ok(state.includes('取消置顶') && state.includes('恢复显示'))
  assert.equal(state.includes('>隐藏<'), false)

  const gone = renderBoard({ overlay: { kind: 'menu', id: '不存在', anchor: { x: 0, y: 0 }, bounds: { w: 100, h: 100 } } })
  assert.equal(gone.includes('mc-menu'), false, '卡片已经不在时菜单不渲染')
})

test('详情抽屉：头部、主数值、趋势图、统计、页签、运行记录、告警规则与底部按钮', () => {
  const iso = ms => new Date(ms).toISOString()
  const runs = {
    status: 'ready',
    message: '',
    list: [
      { kind: 'source', at: iso(NOW - 3 * 60000), sourceId: 'main', ok: true, ms: 3200, count: 1 },
      { kind: 'action', at: iso(NOW - 3 * 60000), trigger: 'rule', ruleId: 'r1', where: 'rules.r1.actions.0', type: 'notify', ok: true, message: '已发送通知', count: 1 },
      { kind: 'action', at: iso(NOW - 3 * 60000), trigger: 'rule', ruleId: 'r1', where: 'rules.r1.actions.1', type: 'webhook', ok: false, pending: true, message: '待授权', count: 1 },
      { kind: 'source', at: iso(NOW - 60000), sourceId: 'rate', ok: false, error: 'HTTP 502', ms: 120, count: 3 },
      { kind: 'source', at: iso(NOW - 6 * 3600000), sourceId: 'main', ok: false, skipped: '浏览器未运行', count: 1 },
      { kind: 'action', at: iso(NOW - 7 * 3600000), trigger: 'click', where: 'onClick', type: 'command', ok: false, message: '<b>退出码 1</b>', ms: 15 },
      { kind: 'action', at: iso(NOW - 8 * 3600000), trigger: 'test', where: 'rules.r1.actions.0', type: 'notify', ok: true, message: '' }
    ]
  }
  const html = renderBoard({ overlay: { kind: 'detail', id: 'c_price', initial: { runs } } })
  assertClean(html)
  const layer = overlayOf(html)
  assert.match(layer, /^<div class="mc-ov"><div class="mc-scrim light"><\/div><aside class="mc-drawer" role="dialog" aria-modal="true" aria-label="卡片详情" tabindex="-1">/)
  assert.match(layer, /<div class="mc-wh"><svg class="mc-i".*?<\/svg><h2>显示器到手价<\/h2><span class="mc-tag">监控<\/span><span class="mc-tag">购物<\/span><span class="mc-sp"><\/span><button class="mc-ibtn" type="button" aria-label="关闭" title="关闭">/)
  assert.ok(layer.includes('<div class="mc-wb" style="--k:var(--mc-c3)">'), '图表用卡片的主题色')
  assert.ok(layer.includes('<div class="mc-big"><small>¥</small>2,899<span class="mc-tag ok">↓ ¥200</span><span class="mc-aside">更新于 '), '主数值取卡片的第一个数值指标')

  // 趋势图：四条刻度、阶梯线（卡片上的折线图用了 step）、最新点、起止时间
  assert.deepEqual([...layer.matchAll(/<span class="y" style="top:([\d.]+)px">([^<]+)<\/span>/g)].map(match => [match[1], match[2]]), [['14', '3,299'], ['48.67', '3,166'], ['83.33', '3,032'], ['118', '2,899']])
  assert.ok(layer.includes('<svg class="mc-spark" viewBox="0 0 346 132" preserveAspectRatio="none" aria-hidden="true"><path class="gd" d="M0 14H346M0 48.67H346M0 83.33H346M0 118H346"></path>'))
  assert.ok(layer.includes('<path class="ln" d="M0 14H115.33V40H230.67V66H346V118"></path>'), '横向按时间比例，纵向最高在上')
  assert.ok(layer.includes('<path class="ar" d="M0 14H115.33V40H230.67V66H346V118V132H0Z"></path>'))
  assert.ok(layer.includes('<circle class="pt" cx="346" cy="118" r="3.5"></circle>'))
  assert.ok(layer.includes('<div class="x"><span>11-24</span><span>12-02</span><span>12-09</span><span>12-17</span><span>12-24</span></div>'))
  assert.ok(layer.includes('<div class="mc-stats"><div><span>当前</span><b>2,899</b></div><div><span>最高</span><b>3,299</b></div><div><span>最低</span><b>2,899</b></div></div>'))

  // 页签：默认「运行记录」，数据源执行与动作执行分开标注，失败、跳过、待授权都带原因
  assert.deepEqual([...layer.matchAll(/role="tab" id="mcx-tab-(\w+)" data-tab="\w+" aria-selected="(\w+)" aria-controls="mcx-tabpanel" tabindex="(-?\d)">([^<]+)</g)].map(match => match.slice(1)), [['runs', 'true', '0', '运行记录'], ['raw', 'false', '-1', '原始数据'], ['sources', 'false', '-1', '数据源']])
  assert.ok(layer.includes('<div id="mcx-tabpanel" role="tabpanel" aria-labelledby="mcx-tab-runs"><div class="mc-list">'))
  const rows = [...layer.matchAll(/<div class="mc-li"><i class="mc-st([^"]*)"><\/i><span class="nm mc-tn">[^<]+<\/span><span class="v (?:mc-err )?mc-ell" title="[^"]*">(.*?)<\/span>(?:<span class="v">([^<]+)<\/span>)?<\/div>/g)].map(match => [match[1].trim(), match[2], match[3] ?? ''])
  assert.deepEqual(rows, [
    ['', '数据源 main · 成功', '3.2 秒'],
    ['', '发通知（规则 r1 触发） · 已发送通知', ''],
    ['warn', 'Webhook（规则 r1 触发） · 待授权，没有执行', ''],
    ['err', '数据源 rate · HTTP 502 ×3', '120 毫秒'],
    ['off', '数据源 main · 已跳过：浏览器未运行', ''],
    ['err', '执行命令（点击触发） · &lt;b&gt;退出码 1&lt;/b&gt;', '15 毫秒'],
    ['', '发通知（手动测试） · 成功', '']
  ])
  assert.equal(layer.includes('<b>退出码'), false, '运行记录里的文字只当纯文本')

  // 告警规则只读；宿主没给规则状态时按「还没有触发过」
  assert.ok(layer.includes('<h3>告警规则</h3><div class="mc-rule"><div class="mc-row">当<span class="mc-pill">main.price</span><span class="mc-pill">发生变化</span>时<span class="mc-pill">发通知</span><span class="mc-pill">Webhook</span></div><div class="mc-sub mc-tn mc-s12">冷却 12 小时 · 还没有触发过</div></div>'))
  assert.equal(layer.includes('已授权'), false, '宿主没说已授权就不显示')

  // 底部：数据里有链接时出现「打开链接」
  const foot = layer.slice(layer.indexOf('<div class="mc-wf">'))
  assert.deepEqual([...foot.matchAll(/<button class="mc-btn" type="button"><svg.*?<\/svg>([^<]+)<\/button>/g)].map(match => match[1]), ['打开链接', '让 AI 修改', '设置'])
  assert.equal(count(html, '<aside'), 1)

  // 运行记录的其余状态：读取中（刚打开）、读取失败、还没有记录
  assert.ok(overlayOf(renderBoard({ overlay: { kind: 'detail', id: 'c_price' } })).includes('<p class="mc-sub mc-s12" role="status">正在读取运行记录…</p>'))
  const failed = overlayOf(renderBoard({ overlay: { kind: 'detail', id: 'c_price', initial: { runs: { status: 'error', list: [], message: '卡片接口不存在' } } } }))
  assert.match(failed, /<div class="mc-row" role="alert"><span class="mc-err mc-s12">运行记录读取失败：卡片接口不存在<\/span><span class="mc-sp"><\/span><button class="mc-btn sm" type="button">重试<\/button><\/div>/)
  assert.ok(overlayOf(renderBoard({ overlay: { kind: 'detail', id: 'c_price', initial: { runs: { status: 'ready', list: [], message: '' } } } })).includes('<p class="mc-sub mc-s12">还没有运行记录。</p>'))
})

test('详情抽屉：规则的触发状态、各处的待授权标记与撤销授权入口', () => {
  const card = priceCard({
    onClick: { type: 'command', command: 'git pull' },
    sources: [{ id: 'main', type: 'command', config: { command: 'df -h' }, schedule: { mode: 'interval', every: 1, unit: 'm' } }]
  })
  const runtime = {
    ...priceRuntime(),
    pendingAuth: [
      { kind: 'webhook', where: 'rules.r1.actions.1', value: 'https://hooks.example.com/x', fingerprint: 'fp_hook' },
      { kind: 'command', where: 'onClick', value: 'git pull', fingerprint: 'fp_click' }
    ],
    authorized: [{ kind: 'command', where: 'sources.main', value: 'df -h', fingerprint: 'fp_src', grantedAt: '2026-12-24T03:00:00.000Z' }],
    rules: { r1: { lastFiredAt: new Date(NOW - 8 * 3600000).toISOString(), matched: true } }
  }
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [entryOf(card, runtime)] }, storage: null })
  const actions = ui.createBoardActions({ store })
  const render = initialTab => renderToStaticMarkup(createElement(ui.DetailDrawer, { store, actions, id: 'c_price', initialTab, initialRuns: { status: 'ready', list: [], message: '' } }))
  const html = render('runs')
  assert.ok(html.includes('<span class="mc-pill">Webhook</span><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">Webhook 待授权</button><span class="mc-tag warn">当前满足</span></div>'), '待授权的动作旁边有标记，规则当前满足时也标出来')
  assert.match(html, /<div class="mc-sub mc-tn mc-s12">冷却 12 小时 · 上次触发 (今天|\d\d-\d\d) \d\d:\d\d<\/div>/)
  assert.ok(html.includes('<h3>需要授权的内容</h3><div class="mc-row"><span class="mc-s12">点击卡片时</span><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">待授权</button></div>'), '点击事件上的命令单独列出')
  const sources = render('sources')
  assert.ok(sources.includes('<dt>授权</dt><dd class="mc-row"><span class="mc-tag ok"><svg class="mc-i s12" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>已授权</span><button class="mc-a mc-linkbtn" type="button">撤销授权</button></dd>'), '已授权的数据源可以撤销')

  // 规则当前不满足
  const calm = ui.createBoardStore({ initial: { status: 'ready', list: [entryOf(priceCard(), { ...priceRuntime(), rules: { r1: { lastFiredAt: null, matched: false } } })] }, storage: null })
  const quiet = renderToStaticMarkup(createElement(ui.DetailDrawer, { store: calm, actions: ui.createBoardActions({ store: calm }), id: 'c_price' }))
  assert.ok(quiet.includes('冷却 12 小时 · 还没有触发过 · 当前未满足</div>'))
  assert.equal(quiet.includes('需要授权的内容'), false)
})

test('待填密钥：详情的数据源页签说明原因并给「去填写」；从标签或「去填写」进设置时停在那个密钥参数上', () => {
  const card = priceCard({
    sources: [
      { id: 'main', type: 'http', config: { url: 'https://api.example.com/v1', headers: { authorization: 'Bearer {{secret.token}}' } }, schedule: { mode: 'interval', every: 10, unit: 'm' } },
      { id: 'rate', type: 'http', config: { url: 'https://api.example.com/rate' }, schedule: { mode: 'manual' } }
    ]
  })
  const runtime = { ...priceRuntime(), status: { main: { ok: false, needsSecret: 'token', error: '密钥「比价接口令牌」未设置' }, rate: { ok: true, at: NOW } }, secrets: { token: false } }
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [entryOf(card, runtime)] }, storage: null })
  const actions = ui.createBoardActions({ store })
  const sources = renderToStaticMarkup(createElement(ui.DetailDrawer, { store, actions, id: 'c_price', initialTab: 'sources', initialRuns: { status: 'ready', list: [], message: '' } }))
  assert.ok(sources.includes('<dt>上次状态</dt><dd class="mc-row wrap"><span class="mc-tag warn">待填密钥</span><span>密钥「比价接口令牌」未设置</span><button class="mc-a mc-linkbtn" type="button">去填写</button></dd>'), '和卡片上同一个说法：橙色的「待填密钥」而不是红色的「失败」，原因留着，并给出入口')
  assert.equal(count(sources, '去填写'), 1, '只有缺密钥的那个数据源有入口')
  assert.equal(sources.includes('class="mc-err"'), false)

  // 入口：打开这张卡片的设置，并带上要填的参数键
  assert.equal(actions.openSecret('c_price', 'token'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'settings', id: 'c_price', initial: { focusSecret: 'token' } })
  assert.equal(actions.openSecret('不存在', 'token'), false)
  assert.equal(actions.openSecret('c_price'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'settings', id: 'c_price' })

  // 设置抽屉：直接展开那个密钥的输入框，初始焦点交给它（标题不再抢焦点）
  const focused = overlayOf(renderToStaticMarkup(createElement(ui.BoardView, { store: ui.createBoardStore({ initial: { status: 'ready', list: [entryOf(card, { ...runtime, pendingAuth: secretItemsOf(card) })], overlay: { kind: 'settings', id: 'c_price', initial: { focusSecret: 'token' } } }, api: { listCards: async () => ({ list: [] }), createCard: async () => ({}) }, storage: null }) })))
  assert.match(focused, /<div class="mc-secret"><input class="mc-in" type="password" autoComplete="new-password" autofocus="" data-autofocus="" placeholder="输入后保存，不会回显" aria-label="比价接口令牌" value=""\/><button class="mc-btn sm pri" type="button" disabled="">保存<\/button><button class="mc-btn sm" type="button">取消<\/button><\/div>/)
  assert.equal(count(focused, 'data-autofocus=""'), 1, '初始焦点只有一个落点')
  assert.ok(focused.includes('<input class="mc-in" type="text" aria-label="标题" value="显示器到手价"/>'), '标题输入框不再带 data-autofocus')
  assert.ok(focused.includes('这个密钥会被用在：') && focused.includes('<b class="mc-mono">密钥「比价接口令牌」 → GET https://api.example.com/v1</b><span class="mc-tag warn">待确认</span>'), '填之前照样能看到密钥会被用在哪一次请求里')
  assert.equal(focused.includes('这次保存不会确认它'), false, '输入框展开时就摆在眼前的用法，保存时一并确认')

  // 密钥其实已经设置（状态是旧的）：不展开输入框，焦点落在「更换」上；参数键不在表单里：照常聚焦标题
  const already = overlayOf(renderBoard({ list: [entryOf(card, { ...runtime, secrets: { token: true } })], overlay: { kind: 'settings', id: 'c_price', initial: { focusSecret: 'token' } } }))
  assert.ok(already.includes('<button class="mc-btn sm" type="button" data-autofocus="">更换</button>'))
  assert.equal(already.includes('type="password" autoComplete="new-password"'), false)
  const unknown = overlayOf(renderBoard({ list: [entryOf(card, runtime)], overlay: { kind: 'settings', id: 'c_price', initial: { focusSecret: '不存在的参数' } } }))
  assert.ok(unknown.includes('<input class="mc-in" type="text" data-autofocus="" aria-label="标题" value="显示器到手价"/>'))
  assert.equal(count(unknown, 'data-autofocus=""'), 1)
  // 平常打开设置：和原来一样
  const normal = overlayOf(renderBoard({ list: [entryOf(card, runtime)], overlay: { kind: 'settings', id: 'c_price' } }))
  assert.ok(normal.includes('<input class="mc-in" type="text" data-autofocus="" aria-label="标题" value="显示器到手价"/>'))
  assert.ok(normal.includes('<span class="mc-tag">未设置</span><button class="mc-btn sm" type="button">设置</button>'))
})

test('详情抽屉：原始数据与数据源页签；没有历史、没有数值、没有链接时相应的部分不出现', () => {
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [entryOf(priceCard(), priceRuntime())] }, storage: null })
  const actions = ui.createBoardActions({ store })
  const render = initialTab => renderToStaticMarkup(createElement(ui.DetailDrawer, { store, actions, id: 'c_price', initialTab }))

  const raw = render('raw')
  assert.ok(raw.includes('<pre class="mc-raw" tabindex="0" aria-label="原始数据">{\n  &quot;main&quot;: {\n    &quot;price&quot;: &quot;2,899&quot;,'), '格式化的 JSON，放在可滚动的等宽块里')
  assert.ok(raw.includes('aria-labelledby="mcx-tab-raw"'))
  assert.equal(raw.includes('mc-list'), false)

  const sources = render('sources')
  assert.ok(sources.includes('<dl class="mc-kv mc-srckv"><dt>标识</dt><dd class="mc-mono">main</dd><dt>类型</dt><dd>浏览器抓取</dd><dt>定时</dt><dd>每 6 小时</dd><dt>上次状态</dt><dd class="mc-row wrap"><span class="mc-tag ok">成功</span><span class="mc-sub mc-tn">'))
  assert.ok(sources.includes('<dd class="mc-mono">rate</dd><dt>类型</dt><dd>HTTP 接口</dd><dt>定时</dt><dd>每天 09:00，每周一、周五 18:30</dd><dt>上次状态</dt><dd class="mc-row wrap"><span class="mc-tag err">失败</span><span class="mc-err">HTTP 502</span><span class="mc-sub mc-tn">'))

  const bare = normalizeCard({ id: 'c_note', title: '便签', view: { type: 'stack', children: [{ type: 'text', text: '记得交周报' }] } }, { now: NOW })
  const plainStore = ui.createBoardStore({ initial: { status: 'ready', list: [entryOf(bare)] }, storage: null })
  const plain = renderToStaticMarkup(createElement(ui.DetailDrawer, { store: plainStore, actions: ui.createBoardActions({ store: plainStore }), id: 'c_note' }))
  assertClean(plain)
  assert.equal(plain.includes('mc-chart'), false, '没有历史就不显示图表')
  assert.equal(plain.includes('mc-stats'), false)
  assert.equal(plain.includes('mc-big'), false)
  assert.ok(plain.includes('<div class="mc-sub mc-s12 mc-tn">还没有数据</div>'))
  assert.ok(plain.includes('正在读取运行记录…'), '运行记录要等接口返回')
  assert.ok(renderToStaticMarkup(createElement(ui.DetailDrawer, { store: plainStore, actions: ui.createBoardActions({ store: plainStore }), id: 'c_note', initialTab: 'sources' })).includes('这张卡片没有数据源。'))
  assert.equal(plain.includes('告警规则'), false, '没有规则时不出这一节')
  assert.equal(plain.includes('打开链接'), false)
  assert.ok(plain.includes('<svg class="mc-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h9l4 4v12H6z'), '没有图标的卡片用便签图标')

  const linked = normalizeCard({ id: 'c_link', title: '文档', onClick: { type: 'link', url: 'https://docs.example.com' } }, { now: NOW })
  const linkStore = ui.createBoardStore({ initial: { status: 'ready', list: [entryOf(linked)] }, storage: null })
  assert.ok(renderToStaticMarkup(createElement(ui.DetailDrawer, { store: linkStore, actions: ui.createBoardActions({ store: linkStore }), id: 'c_link' })).includes('打开链接'), '点击动作是链接时也出现')
})

test('设置抽屉：通用、点击动作、外观与刷新、动态参数表单、规则列表与底部按钮', () => {
  const html = renderBoard({ overlay: { kind: 'settings', id: 'c_price' } })
  assertClean(html)
  const layer = overlayOf(html)
  assert.match(layer, /^<div class="mc-ov"><div class="mc-scrim light"><\/div><aside class="mc-drawer" role="dialog" aria-modal="true" aria-label="卡片设置" tabindex="-1">/)
  assert.ok(layer.includes('<h2>卡片设置 · 显示器到手价</h2>'))
  assert.deepEqual([...layer.matchAll(/<h3>([^<]+)/g)].map(match => match[1]), ['通用', '外观与刷新', '卡片参数', '告警规则'])

  // 通用
  assert.ok(layer.includes('在卡片上显示<span class="mc-sw sm on" role="switch" aria-checked="true" aria-label="在卡片上显示标题" tabindex="0"></span></span><input class="mc-in" type="text" data-autofocus="" aria-label="标题" value="显示器到手价"/>'))
  assert.match(layer, /<select class="mc-in" aria-label="点击卡片时"><option value="detail" selected="">打开详情<\/option><option value="link">打开链接<\/option><option value="refresh">刷新卡片<\/option><option value="popup" disabled="">打开弹窗（这张卡片还没有弹窗，用「让 AI 修改」添加）<\/option><option value="openSession">打开会话<\/option><option value="session">发起 AI 会话<\/option><option value="notify">发通知<\/option><option value="webhook">Webhook<\/option><option value="email">发送邮件<\/option><option value="command">执行命令<\/option><\/select>/, '十种动作都列着；这张卡片没有弹窗，「打开弹窗」不能选并说明去哪儿加')
  assert.equal(layer.includes('链接地址'), false, '点击动作是「打开详情」时不出地址输入框')
  assert.equal(layer.includes('保存后需要授权才会执行'), false)
  assert.match(layer, /<select class="mc-in" aria-label="关联项目"><option value="" selected="">不关联<\/option><\/select>/, '没有项目列表时只有「不关联」')
  assert.deepEqual([...layer.matchAll(/<span class="mc-pill">([^<]+)<button class="mc-pillx" type="button" aria-label="移除标签「([^」]+)」"/g)].map(match => match[1]), ['监控', '购物'])
  assert.match(layer, /<button class="mc-btn sm" type="button"><svg.*?<\/svg>添加<\/button>/)

  // 外观四选一、主题色六选一、尺寸快捷档
  const radios = label => {
    const group = layer.slice(layer.indexOf(`role="radiogroup" aria-label="${label}"`))
    return [...group.slice(0, group.indexOf('</div>')).matchAll(/<(?:span|i)(?: class="(on)")?[^>]*role="radio" aria-checked="(true|false)"(?: aria-label="([^"]+)")?[^>]*tabindex="(-?\d)"[^>]*>([^<]*)/g)].map(match => `${match[5] || match[3]}${match[2] === 'true' ? '✓' : ''}`)
  }
  assert.deepEqual(radios('卡片外观'), ['默认✓', '浅色底', '纯色', '图片'])
  assert.deepEqual(radios('主题色'), ['蓝', '绿', '橙✓', '红', '紫', '青'])
  assert.deepEqual(radios('尺寸'), ['小 3×2', '中 3×3✓', '宽 6×2', '大 6×4'])
  assert.ok(layer.includes('<i class="on" style="--sk:var(--mc-c3)" role="radio" aria-checked="true" aria-label="橙" title="橙" data-value="c3" tabindex="0"></i>'))

  // 每个数据源的定时
  assert.ok(layer.includes('<span><span class="mc-mono">main</span> · 浏览器抓取</span>'), '有多个数据源时标出是哪一个')
  assert.deepEqual(radios('刷新方式'), ['按间隔✓', '固定时刻', '仅手动'])
  assert.ok(layer.includes('<span class="mc-sub mc-s12">每</span><input class="mc-in w48 mc-tn" type="text" inputMode="decimal" aria-label="间隔数值" value="6"/>'))
  assert.match(layer, /<select class="mc-in w72" aria-label="间隔单位"><option value="s">秒<\/option><option value="m">分钟<\/option><option value="h" selected="">小时<\/option><\/select>/)
  assert.equal(count(layer, '<input class="mc-in w96 mc-tn" type="time"'), 3, '固定时刻：每天 09:00，周一、周五 18:30 各一行')
  assert.match(layer, /<option value="daily" selected="">每天<\/option><option value="1">周一<\/option>.*?<option value="7">周日<\/option><\/select><input class="mc-in w96 mc-tn" type="time" aria-label="时刻" value="09:00"\/>/)
  assert.match(layer, /<option value="5" selected="">周五<\/option>.*?<input class="mc-in w96 mc-tn" type="time" aria-label="时刻" value="18:30"\/>/)
  assert.equal(count(layer, 'aria-label="删除这个时刻"'), 3)
  assert.match(layer, /<button class="mc-btn sm" type="button"><svg.*?<\/svg>添加时刻<\/button>/)

  // 按参数定义动态渲染
  assert.ok(layer.includes('卡片参数<span class="mc-tag acc">AI 生成的表单</span></h3>'))
  assert.ok(layer.includes('<label class="mc-f"><span>商品页地址</span><input class="mc-in mono" type="text" inputMode="url" value="https://shop.example.com/item/100012345"/></label>'))
  assert.match(layer, /<div class="mc-f"><span>抓取方式<\/span><select class="mc-in" aria-label="抓取方式"><option value="browser" selected="">浏览器抓取<\/option><option value="html">静态抓取<\/option><\/select><\/div>/)
  assert.ok(layer.includes('<label class="mc-f"><span>重试次数</span><input class="mc-in mono" type="text" inputMode="decimal" value="2"/></label>'))
  assert.ok(layer.includes('<div class="mc-row"><span class="mc-lbl">降价时通知</span><span class="mc-sp"></span><span class="mc-sw on" role="switch" aria-checked="true" aria-label="降价时通知" tabindex="0"></span></div>'))
  assert.match(layer, /<div class="mc-f"><span>超时<\/span><div class="mc-row"><input class="mc-in w48 mc-tn" type="text" inputMode="decimal" aria-label="超时" value="30"\/><select class="mc-in w72" aria-label="间隔单位"><option value="s" selected="">秒/)
  assert.ok(layer.includes('<div class="mc-f"><span>比价接口令牌</span><div class="mc-use"><span>当前没有任何地方使用这个密钥。</span></div><div class="mc-secret"><input class="mc-in" type="password" readOnly="" tabindex="-1" aria-label="比价接口令牌" value=""/><span class="mc-tag">未设置</span><button class="mc-btn sm" type="button">设置</button></div></div>'), '密钥只显示状态；没设置时只有「设置」，没有「清除」；上方说明它会被用在哪里')

  // 宿主说密钥已经设置：标签换成「已设置」，可以更换或清除
  const withSecret = overlayOf(renderBoard({ list: [entryOf(priceCard(), { ...priceRuntime(), secrets: { token: true } })], overlay: { kind: 'settings', id: 'c_price' } }))
  assert.match(withSecret, /placeholder="••••••••" aria-label="比价接口令牌" value=""\/><span class="mc-tag ok"><svg[^>]*>.*?<\/svg>已设置<\/span><button class="mc-btn sm" type="button">更换<\/button><button class="mc-btn sm" type="button">清除<\/button><\/div>/)
  assert.equal(withSecret.includes('未设置'), false)
  const unset = overlayOf(renderBoard({ list: [entryOf(priceCard(), { ...priceRuntime(), secrets: { token: false, other: true } })], overlay: { kind: 'settings', id: 'c_price' } }))
  assert.ok(unset.includes('<span class="mc-tag">未设置</span>') && !unset.includes('已设置'))

  // 密钥会被用在哪里：以宿主给的密钥使用项为准——位置 + 这次请求的方法与地址（展开参数后）+ 确认状态，不是 https 的醒目提示；内容只当纯文本
  const used = priceCard({
    sources: [
      { id: 'main', type: 'http', config: { url: '{{params.url}}/api?key={{secret.token}}' }, schedule: { mode: 'manual' } },
      { id: 'legacy', type: 'http', config: { url: 'http://old.example.com/<b>x</b>', headers: { 'X-Token': '{{secret.token}}' } }, schedule: { mode: 'manual' } }
    ],
    rules: [{ id: 'r1', when: { changed: 'main.price' }, actions: [{ type: 'command', command: 'curl -H "T: {{secret.token}}" https://x' }], cooldownMin: 1 }]
  })
  const usage = overlayOf(renderBoard({ list: [entryOf(used, { ...priceRuntime(), pendingAuth: secretItemsOf(used) })], overlay: { kind: 'settings', id: 'c_price' } }))
  assert.match(usage, /<div class="mc-use"><span>这个密钥会被用在：<\/span><ul><li><span>数据源 main<\/span><b class="mc-mono">密钥「比价接口令牌」 → GET https:\/\/shop\.example\.com\/item\/100012345\/api\?key=\{\{secret\.token\}\}<\/b><span class="mc-tag warn">待确认<\/span><\/li><li><span>数据源 legacy<\/span><b class="mc-mono">密钥「比价接口令牌」 → GET http:\/\/old\.example\.com\/&lt;b&gt;x&lt;\/b&gt;<\/b><span class="mc-tag warn">待确认<\/span><span class="mc-tag err"><svg.*?<\/svg>未加密连接<\/span><\/li><li><span>第 1 条告警规则的第 1 个动作<\/span><b class="mc-mono">密钥「比价接口令牌」 → 本机命令<\/b><span class="mc-tag warn">待确认<\/span><\/li><\/ul><span>填写前请逐条确认上面的用法：保存密钥时会一并确认其中「待确认」的各项，之后卡片每次运行都会照此使用密钥。带密钥的请求一旦改动，需要重新确认。<\/span><\/div><div class="mc-secret">/, '说明放在输入框上方')
  assert.equal(usage.includes('<b>x</b>'), false)
  // 宿主没有列出来、页面却从规格里算得出的用法（这里是宿主的清单还没跟上）：只作提示，不算在确认范围里
  const stale = overlayOf(renderBoard({ list: [entryOf(used, priceRuntime())], overlay: { kind: 'settings', id: 'c_price' } }))
  assert.equal(stale.includes('这个密钥会被用在：'), false)
  assert.match(stale, /<div class="mc-use"><span>以下位置不在确认范围内：<\/span><ul><li><span>数据源 main<\/span><b class="mc-mono">密钥「比价接口令牌」 → GET [^<]+<\/b><span class="mc-tag">还没保存的修改，保存后需要另行确认<\/span><\/li>/)

  // 规则列表（收起状态）、底部按钮；没有改动时「保存」不可点
  assert.match(layer, /<h3>告警规则<span class="mc-sp"><\/span><button class="mc-btn sm" type="button"><svg.*?<\/svg>添加规则<\/button><\/h3><datalist id="mcx-rule-fields"><option value="main.price"><\/option><option value="main.url"><\/option><option value="rate.usd"><\/option><\/datalist><div class="mc-rule"><div class="mc-row">当<span class="mc-pill">main.price<\/span><span class="mc-pill">发生变化<\/span>时<\/div><div class="mc-row"><span class="mc-pill">发通知<\/span><span class="mc-pill">Webhook<\/span><span class="mc-sp"><\/span><span class="mc-sub mc-s12">冷却 12 小时<\/span><\/div><div class="mc-row"><span class="mc-sp"><\/span><button class="mc-btn sm" type="button">编辑<\/button><button class="mc-btn sm" type="button">删除规则<\/button><\/div><\/div><\/div>/, '字段候选来自各数据源当前的数据')
  const foot = layer.slice(layer.indexOf('<div class="mc-wf">'))
  assert.match(foot, /^<div class="mc-wf"><button class="mc-btn" type="button"><svg.*?<\/svg>让 AI 修改<\/button><span class="mc-sp"><\/span><button class="mc-btn" type="button">取消<\/button><button class="mc-btn pri" type="button" disabled="">保存<\/button><\/div>/)
  assert.equal(layer.includes('mc-ferr'), false, '规格合法时没有错误提示')
  assert.equal(layer.includes('mc-dialog'), false, '没有未保存的改动时不出二次确认')
})

test('设置抽屉：自定义尺寸、链接动作、间隔低于下限的就地提示、无参数无数据源的卡片', () => {
  const odd = priceCard({
    layout: { x: 1, y: 1, w: 5, h: 3 },
    onClick: { type: 'link', url: 'https://shop.example.com/item/1' },
    sources: [{ id: 'main', type: 'browser', config: {}, schedule: { mode: 'interval', every: 1, unit: 'm' } }]
  })
  const layer = overlayOf(renderBoard({ list: [entryOf(odd)], overlay: { kind: 'settings', id: 'c_price' } }))
  assert.ok(layer.includes('<span class="on" role="radio" aria-checked="true" data-value="5x3" tabindex="0">自定义 5×3</span>'), '不是快捷档的尺寸单独显示一项')
  assert.match(layer, /<option value="link" selected="">打开链接<\/option>/)
  assert.ok(layer.includes('<label class="mc-f"><span>链接地址</span><input class="mc-in mono" type="text" inputMode="url" placeholder="https://" value="https://shop.example.com/item/1"/></label>'))
  assert.ok(layer.includes('aria-label="间隔数值" aria-invalid="true" value="1"/>'))
  assert.ok(layer.includes('<small class="mc-ferr" role="alert"><svg class="mc-i s12" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3zM12 10v4.5M12 17.5v.01"></path></svg>这类数据源的刷新间隔不能小于 5 分钟</small>'), '间隔小于最小间隔时就地提示')
  assert.equal(layer.includes('<span class="mc-mono">main</span> ·'), false, '只有一个数据源时不必标名字')

  const session = overlayOf(renderBoard({ list: [entryOf(priceCard({ onClick: { type: 'session', prompt: '看看 <b>这张</b>卡片' } }))], overlay: { kind: 'settings', id: 'c_price' } }))
  assert.match(session, /<option value="session" selected="">发起 AI 会话<\/option>/)
  assert.match(session, /<label class="mc-f"><span>提示词<\/span><textarea class="mc-in mc-ta" placeholder="会带着卡片当前的数据发给 AI">看看 &lt;b&gt;这张&lt;\/b&gt;卡片<\/textarea><\/label>/)

  // 需要授权的内容：就地提示；已保存且待授权 / 已授权的，在旁边标出来
  const command = priceCard({ onClick: { type: 'command', command: 'git pull', cwd: 'D:\\repo', timeoutMs: 30000 } })
  const pendingClick = overlayOf(renderBoard({ list: [entryOf(command, { ...priceRuntime(), pendingAuth: [{ kind: 'command', where: 'onClick', value: 'git pull\nD:\\repo', fingerprint: 'fp1' }] })], overlay: { kind: 'settings', id: 'c_price' } }))
  assert.match(pendingClick, /<option value="command" selected="">执行命令<\/option>/)
  assert.ok(pendingClick.includes('保存后需要授权才会执行</p>'))
  assert.match(pendingClick, /<label class="mc-f"><span>命令<\/span><textarea class="mc-in mono mc-ta">git pull<\/textarea><small class="mc-hintline">只能写死，或用 \{\{params\.参数\}\} 引用卡片参数；不能引用数据源的数据<\/small><\/label>/)
  assert.ok(pendingClick.includes('aria-label="超时（秒）" value="30"/>'))
  assert.ok(pendingClick.includes('<div class="mc-row"><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">待授权</button></div>'))
  const grantedClick = overlayOf(renderBoard({ list: [entryOf(command, { ...priceRuntime(), authorized: [{ kind: 'command', where: 'onClick', value: 'git pull\nD:\\repo', fingerprint: 'fp1' }] })], overlay: { kind: 'settings', id: 'c_price' } }))
  assert.match(grantedClick, /已授权<\/span><button class="mc-a mc-linkbtn" type="button">撤销授权<\/button><\/div>/)
  assert.equal(grantedClick.includes('保存后需要授权才会执行'), false, '已经授权过的动作不再提示')

  const bare = normalizeCard({ id: 'c_note', title: '便签', showTitle: false, skin: 'solid', color: 'c5', layout: { x: 1, y: 1, w: 6, h: 4 } }, { now: NOW })
  const plain = overlayOf(renderBoard({ list: [entryOf(bare)], overlay: { kind: 'settings', id: 'c_note' } }))
  assertClean(plain)
  assert.deepEqual([...plain.matchAll(/<h3>([^<]+)/g)].map(match => match[1]), ['通用', '外观与刷新', '告警规则'], '没有参数定义时不出「卡片参数」')
  assert.ok(plain.includes('<span class="mc-sw sm" role="switch" aria-checked="false" aria-label="在卡片上显示标题" tabindex="0"></span>'))
  assert.ok(plain.includes('<span class="on" role="radio" aria-checked="true" data-value="solid" tabindex="0">纯色</span>'))
  assert.ok(plain.includes('<span class="on" role="radio" aria-checked="true" data-value="6x4" tabindex="0">大 6×4</span>'))
  assert.ok(plain.includes('这张卡片没有数据源，不需要设置刷新。'))
  assert.ok(plain.includes('这张卡片没有告警规则。'))
  assert.match(plain, /<button class="mc-btn sm" type="button"><svg.*?<\/svg>添加<\/button>/)
})

test('新建卡片对话框：描述输入、关联项目、8 个模板、导入 JSON、开始创建与填充示例卡片', () => {
  const html = renderBoard({ overlay: { kind: 'create' } })
  assertClean(html)
  const layer = overlayOf(html)
  assert.match(layer, /^<div class="mc-ov"><div class="mc-scrim"><\/div><div class="mc-dialog" role="dialog" aria-modal="true" aria-label="新建卡片" tabindex="-1"><div class="mc-dh"><h2>新建卡片<\/h2><button class="mc-ibtn sm" type="button" aria-label="关闭" title="关闭">/)
  assert.match(layer, /<div class="mc-f"><span>想在卡片上看到什么<\/span><textarea class="mc-in" data-autofocus="" aria-label="想在卡片上看到什么" placeholder="例如：[^"]+"><\/textarea><\/div>/)
  assert.match(layer, /<span class="mc-lbl">关联项目<\/span><select class="mc-in w160" aria-label="关联项目"><option value="" selected="">不关联<\/option><\/select>/)
  assert.deepEqual([...layer.matchAll(/<button class="mc-tpl" type="button" aria-pressed="false" title="[^"]+"><svg.*?<\/svg>([^<]+)<\/button>/g)].map(match => match[1]), ['系统监控', '网页监控', '接口数据', '订阅源', '倒计时', 'AI 摘要', '本机命令', '便签'])
  assert.equal(ui.TEMPLATES.length, 8)
  assert.equal(layer.includes('暂未支持'), false)
  assert.equal(layer.includes('mc-ferr') || layer.includes('mc-loadbar') || layer.includes('aria-busy'), false, '刚打开时没有错误提示也没有加载态')
  assert.ok(layer.includes('想先看看效果？<button class="mc-a mc-linkbtn" type="button">填充示例卡片</button>'))
  const foot = layer.slice(layer.indexOf('<div class="mc-df">'))
  assert.ok(foot.includes('会新建一个会话，AI 确认细节后创建'))
  assert.ok(foot.includes('<input type="file" accept=".json,application/json" hidden="" aria-hidden="true" tabindex="-1"/>'), '文件选择框藏在对话框里，不往页面别处挂节点')
  assert.ok(foot.includes('<button class="mc-btn" type="button">导入 JSON</button><button class="mc-btn pri" type="button">开始创建</button>'))

  const seeding = overlayOf(renderBoard({ overlay: { kind: 'create' }, seed: { status: 'running', done: 1, total: 13, error: null } }))
  assert.ok(seeding.includes('<button class="mc-a mc-linkbtn" type="button" disabled="">填充示例卡片</button>'), '示例卡片写入期间不能重复点')

  // 空看板上同样能打开
  const empty = renderBoard({ list: [], overlay: { kind: 'create' } })
  assert.ok(empty.includes('还没有卡片') && empty.includes('role="dialog" aria-modal="true" aria-label="新建卡片"'))
})

test('新建卡片对话框的各个状态：已选模板、描述为空的就地提示、创建中、接口失败、需要手动发送', () => {
  const open = initial => overlayOf(renderBoard({ overlay: { kind: 'create', initial } }))

  // 选中的模板带选中态；描述框里是填进去的示例
  const picked = open({ text: '每 5 分钟检查一次官网', template: 'web' })
  assert.ok(picked.includes('placeholder="例如：每 5 分钟检查一次官网首页能不能打开，打不开就发桌面通知">每 5 分钟检查一次官网</textarea>'))
  assert.equal(count(picked, '<button class="mc-tpl on" type="button" aria-pressed="true"'), 1)
  assert.match(picked, /<button class="mc-tpl on" type="button" aria-pressed="true" title="[^"]+"><svg.*?<\/svg>网页监控<\/button>/)
  assert.equal(count(picked, 'aria-pressed="false"'), 7)

  // 描述为空就点了「开始创建」：就地提示，输入框标成无效
  const blank = open({ error: '先写一句想在卡片上看到什么，或者点一个模板' })
  assert.ok(blank.includes('aria-label="想在卡片上看到什么" aria-invalid="true"'))
  assert.match(blank, /<\/textarea><small class="mc-ferr" role="alert"><svg.*?<\/svg>先写一句想在卡片上看到什么，或者点一个模板<\/small><\/div>/)

  // 创建中：按钮进入加载态并禁用，对话框标记忙碌，底边有进度条，输入框只读
  const busy = open({ text: '看一下 D 盘', busy: true })
  assert.ok(busy.includes('aria-label="新建卡片" aria-busy="true"'))
  assert.ok(busy.includes('<button class="mc-btn" type="button" disabled="">导入 JSON</button><button class="mc-btn pri" type="button" disabled="">正在创建会话…</button>'))
  assert.ok(busy.includes('<div class="mc-loadbar mc-dlgbar" role="progressbar" aria-label="正在创建会话…"></div>'))
  assert.ok(busy.includes('readOnly=""'))
  assert.ok(busy.includes('<button class="mc-ibtn sm" type="button" aria-label="关闭" title="关闭" disabled="">'), '创建中不能关')
  assert.equal(busy.includes('开始创建'), false)

  // 接口失败：原因显示在输入框下面，描述还在，可以直接再试
  const failed = open({ text: '看一下 D 盘', error: '没能创建会话：服务暂时不可用，请稍后重试；一直这样的话，重新加载插件后再试。' })
  assert.ok(failed.includes('>看一下 D 盘</textarea>'))
  assert.ok(failed.includes('没能创建会话：服务暂时不可用，请稍后重试'))
  assert.ok(failed.includes('<button class="mc-btn pri" type="button">开始创建</button>'))

  // 首条消息没能自动发出：说明、原因、可选中的原文、复制与打开会话
  const manual = open({ manual: { notice: 'navManual', reason: '会话服务没有响应', draft: '请创建一张卡片：看一下 D 盘', sessionId: 's_1', canOpen: true } })
  assertClean(manual)
  assert.ok(manual.includes('<div class="mc-note" role="alert">'))
  assert.ok(manual.includes('<div>会话已创建，但首条消息没有自动发出。请复制下面的内容，打开会话后粘贴发送。</div><div>原因：会话服务没有响应</div>'))
  assert.ok(manual.includes('<label class="mc-f"><span>首条消息</span><textarea class="mc-in mc-draft" readOnly="">请创建一张卡片：看一下 D 盘</textarea></label>'))
  assert.match(manual, /<button class="mc-btn" type="button">关闭<\/button><button class="mc-btn" type="button">打开会话<\/button><button class="mc-btn pri" type="button"><svg.*?<\/svg>复制首条消息<\/button><\/div>/)
  assert.equal(manual.includes('mc-tpl') || manual.includes('开始创建'), false, '手动发送这一屏不再显示输入表单')

  const orphan = open({ manual: { notice: 'navManualNoSession', reason: '', draft: '看一下 D 盘', sessionId: null, canOpen: false } })
  assert.ok(orphan.includes('没能自动打开会话。请复制下面的内容，新建一个会话后粘贴发送。'))
  assert.equal(orphan.includes('原因：') || orphan.includes('打开会话</button>'), false, '没有会话可开时不出「打开会话」')
})

test('让 AI 修改：小输入框可留空，带卡片标题；创建中、失败与手动发送的状态同新建', () => {
  const html = renderBoard({ overlay: { kind: 'aiModify', id: 'c_price' } })
  assertClean(html)
  const layer = overlayOf(html)
  assert.match(layer, /^<div class="mc-ov"><div class="mc-scrim"><\/div><div class="mc-dialog md" role="dialog" aria-modal="true" aria-label="让 AI 修改「显示器到手价」" tabindex="-1"><div class="mc-dh"><h2>让 AI 修改「显示器到手价」<\/h2>/)
  assert.match(layer, /<div class="mc-f"><span>想怎么改<\/span><textarea class="mc-in" data-autofocus="" aria-label="想怎么改" placeholder="可以留空，[^"]+"><\/textarea><\/div>/)
  assert.ok(layer.includes('会新建一个会话，AI 带着这张卡片开始<span class="mc-sp"></span><button class="mc-btn" type="button">取消</button><button class="mc-btn pri" type="button">开始修改</button></div>'))
  assert.equal(layer.includes('mc-tpl'), false)

  const busy = overlayOf(renderBoard({ overlay: { kind: 'aiModify', id: 'c_price', initial: { text: '改成 10 分钟刷新', busy: true } } }))
  assert.ok(busy.includes('aria-busy="true"') && busy.includes('>改成 10 分钟刷新</textarea>'))
  assert.ok(busy.includes('<button class="mc-btn" type="button" disabled="">取消</button><button class="mc-btn pri" type="button" disabled="">正在创建会话…</button>'))
  assert.ok(busy.includes('role="progressbar"'))

  const failed = overlayOf(renderBoard({ overlay: { kind: 'aiModify', id: 'c_price', initial: { error: '没能创建会话：卡片 c_price 不存在' } } }))
  assert.match(failed, /<small class="mc-ferr" role="alert"><svg.*?<\/svg>没能创建会话：卡片 c_price 不存在<\/small>/)

  const manual = overlayOf(renderBoard({ overlay: { kind: 'aiModify', id: 'c_price', initial: { manual: { notice: 'navManualNoSession', reason: '', draft: '请修改卡片 c_price', sessionId: null, canOpen: false } } } }))
  assert.ok(manual.includes('<h2>让 AI 修改「显示器到手价」</h2>'))
  assert.ok(manual.includes('<textarea class="mc-in mc-draft" readOnly="">请修改卡片 c_price</textarea>'))
  assert.ok(manual.includes('复制首条消息</button>') && !manual.includes('开始修改'))

  // 卡片已经不在了：不渲染对话框
  assert.equal(renderBoard({ overlay: { kind: 'aiModify', id: 'c_gone' } }).includes('mc-dialog'), false)
})

test('删除确认：看板内的小对话框，焦点默认在「取消」上', () => {
  const html = renderBoard({ overlay: { kind: 'confirmDelete', id: 'c_price' } })
  const layer = overlayOf(html)
  assert.ok(layer.startsWith('<div class="mc-ov"><div class="mc-scrim"></div><div class="mc-dialog sm" role="alertdialog" aria-modal="true" aria-labelledby="mcx-confirm-title" aria-describedby="mcx-confirm-body" tabindex="-1"><div class="mc-dh"><h2 id="mcx-confirm-title">删除「显示器到手价」？</h2></div>'))
  assert.ok(layer.includes('<p id="mcx-confirm-body">它的定时任务和告警规则会一并停止。删除后几秒内可以撤销。</p>'))
  assert.ok(layer.includes('<button class="mc-btn" type="button" data-autofocus="">取消</button><button class="mc-btn danger" type="button">删除</button>'))
  assert.equal(html.includes('显示器到手价</strong>'), true, '确认之前卡片还在看板上')

  const custom = renderToStaticMarkup(createElement(ui.ConfirmDialog, { title: '放弃未保存的改动？', confirmLabel: '放弃改动', cancelLabel: '继续编辑', onConfirm () {}, onCancel () {} }))
  assert.ok(custom.includes('<button class="mc-btn" type="button" data-autofocus="">继续编辑</button><button class="mc-btn pri" type="button">放弃改动</button>'))
  assert.equal(custom.includes('aria-describedby'), false)
})

test('轻提示：底部一条，可带操作按钮，文字最多折两行（完整内容在 title 里）；与浮层同时存在时都在看板根节点内', () => {
  const undo = renderBoard({ toast: { id: 1, text: '已隐藏「D 盘空间」，它的定时任务已停止', actionLabel: '撤销', onAction () {}, duration: 6000 } })
  assert.ok(undo.endsWith('<div class="mc-toast" role="status" aria-live="polite"><span class="mc-ell" title="已隐藏「D 盘空间」，它的定时任务已停止">已隐藏「D 盘空间」，它的定时任务已停止</span><button type="button">撤销</button></div></div>'))
  assert.equal(count(undo, 'mc-toast'), 1)

  const plain = renderBoard({ toast: { id: 2, text: '设置已保存', duration: 4000 } })
  assert.ok(plain.endsWith('<div class="mc-toast plain" role="status" aria-live="polite"><span class="mc-ell" title="设置已保存">设置已保存</span></div></div>'))

  // 样式：允许折行、最多两行，宽度按内容取、再封顶（不再是一行截断）
  const css = fs.readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8')
  const toastRules = css.split('\n').filter(line => line.startsWith('.mcx .mc-toast'))
  assert.equal(toastRules.some(line => /white-space:\s*nowrap/.test(line) && !line.startsWith('.mcx .mc-toast button')), false, '提示文字不再强制单行')
  assert.ok(toastRules.some(line => line.startsWith('.mcx .mc-toast > span') && line.includes('-webkit-line-clamp: 2') && line.includes('white-space: normal')))
  assert.ok(toastRules.some(line => line.includes('width: max-content') && line.includes('max-width:')))

  const both = renderBoard({ overlay: { kind: 'detail', id: 'c_price' }, toast: { id: 3, text: '已刷新「显示器到手价」', duration: 4000 } })
  assert.ok(both.indexOf('mc-drawer') < both.indexOf('mc-toast'), '提示画在抽屉之后，不会被它盖住')
  assert.match(both, /^<div class="mc-page">.*<\/div>$/s)
})

test('拖拽预览：目标格画占位框，被拖的卡片留在原格，其余卡片按让位结果摆放', () => {
  const list = boardList()
  const a = list[0].card
  const b = list[1].card
  const draft = { id: a.id, kind: 'move', items: { [a.id]: { x: 4, y: 1, w: 3, h: 2 }, [b.id]: { x: 4, y: 3, w: 3, h: 2 } } }
  const html = renderBoard({ list, draft })
  assert.ok(html.includes('<div class="mc-ghost" aria-hidden="true" style="--x:4;--y:1;--w:3;--h:2"></div>'), '占位框在目标格')
  assert.match(html, new RegExp(`<article class="mc-card" style="--x:1;--y:1;--w:3;--h:2;[^"]*" aria-label="${a.title}" data-card-id="${a.id}"`), '被拖的卡片留在原格，靠内联样式跟手')
  assert.match(html, new RegExp(`<article class="mc-card" style="--x:4;--y:3;--w:3;--h:2;[^"]*" aria-label="${b.title}" data-card-id="${b.id}"`), '被挤开的卡片按预览摆放')
  assert.equal(renderBoard({ list }).includes('mc-ghost'), false)
})

test('视口外的卡片只留外壳：类名、位置与尺寸照旧，不渲染内容', () => {
  const entry = boardList()[0]
  const layout = { x: 1, y: 1, w: 3, h: 2 }
  const full = renderToStaticMarkup(createElement(ui.Card, { entry, layout }))
  const idle = renderToStaticMarkup(createElement(ui.Card, { entry, layout, inView: false }))
  assert.ok(full.includes('mc-ch') && full.includes('mc-cb') && full.includes('mc-spark'))
  assert.equal(idle, `<article class="mc-card is-idle" style="--x:1;--y:1;--w:3;--h:2;--k:var(--mc-c1)" aria-label="${entry.card.title}" data-card-id="${entry.card.id}" tabindex="0"></article>`)
  const alert = { ...entry, runtime: { ...entry.runtime, status: { main: { ok: false, at: NOW, error: 'x' } } } }
  assert.match(renderToStaticMarkup(createElement(ui.Card, { entry: alert, layout, inView: false })), /^<article class="mc-card is-alert is-idle"/, '数据源失败的红框在外壳上也保留')

  // 卡片位：仓库里没有这张卡片时不渲染
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [entry] }, storage: null })
  assert.equal(renderToStaticMarkup(createElement(ui.CardSlot, { store, id: '不存在', layout })), '')
  assert.ok(renderToStaticMarkup(createElement(ui.CardSlot, { store, id: entry.card.id, layout })).startsWith('<article class="mc-card"'))
})

test('控件：实时状态文案键与单选组的方向键', () => {
  assert.deepEqual(ui.liveLabel('connected'), { key: 'liveOn', tone: 'on' })
  assert.deepEqual(ui.liveLabel('reconnecting'), { key: 'liveReconnecting', tone: 'wait' })
  assert.deepEqual(ui.liveLabel('connecting'), { key: 'liveConnecting', tone: 'wait' })
  assert.deepEqual(ui.liveLabel('offline'), { key: 'liveOff', tone: 'off' })
  assert.deepEqual(ui.liveLabel(undefined), { key: 'liveOff', tone: 'off' })

  const options = [{ value: 'a' }, { value: 'b', disabled: true }, { value: 'c' }]
  assert.equal(ui.radioMove(options, 'a', 'ArrowRight'), 'c', '跳过不可选的项')
  assert.equal(ui.radioMove(options, 'c', 'ArrowDown'), 'a', '到头回绕')
  assert.equal(ui.radioMove(options, 'a', 'ArrowLeft'), 'c')
  assert.equal(ui.radioMove(options, 'x', 'ArrowRight'), 'c', '当前值不在选项里时从第一项算起')
  assert.equal(ui.radioMove(options, 'a', 'Enter'), undefined)
  assert.equal(ui.radioMove([], 'a', 'ArrowRight'), undefined)
})
