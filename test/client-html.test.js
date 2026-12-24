/*
 * @Description: 自定义 HTML 视图的测试：沙箱文档的组装、发给沙箱的数据、来自沙箱的消息白名单、授权前不创建 iframe，以及卡片 / 授权对话框 / 设置抽屉的渲染
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /test/client-html.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { en, zh } from '../src/client/i18n.js'
import { authView, authViews, describeWhere, isHtmlGranted, parseWhere } from '../src/client/overlays/authModel.js'
import { buildInnerDoc, buildMessage, buildSrcdoc, CSP, frameMessage, makeTheme, pushDelay, PUSH_INTERVAL_MS, SANDBOX, THEME_KEYS } from '../src/client/widgets/htmlModel.js'
import { normalizeCard } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.cache', 'mcx-test', `html-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-24T14:00:00+08:00')

Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const ENTRY = `
export { BoardView } from './src/client/board/Board.jsx'
export { Card } from './src/client/board/Card.jsx'
export { createBoardActions } from './src/client/board/actions.js'
export { AuthDialog } from './src/client/overlays/AuthDialog.jsx'
export { DetailDrawer } from './src/client/overlays/DetailDrawer.jsx'
export { SettingsDrawer } from './src/client/overlays/SettingsDrawer.jsx'
export { createBoardStore } from './src/client/store.js'
export { HtmlView } from './src/client/widgets/HtmlView.jsx'
`

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'js', sourcefile: 'html-entry.js' },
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

/** 专挑会破坏结构的写法：提前闭合脚本 / iframe / 属性、实体、再塞一条放宽的 CSP */
const NASTY = '<div class="a" title=\'x\'>&amp; &quot; "q" \'s\'</div></script></iframe></body></html><meta http-equiv="Content-Security-Policy" content="default-src *"><script>parent.postMessage("x","*")</script><iframe srcdoc="<script>1</script>"></iframe>'
const THEME = makeTheme({ dark: true, vars: { fg: 'rgb(249, 250, 251)', bg: 'color(srgb 0.12 0.12 0.13)', sub: '#adb2b8', line: 'rgba(255, 255, 255, 0.16)', accent: '#7aaaff', k: 'oklch(0.72 0.14 258)', c1: 'oklch(0.72 0.14 258)', c6: 'oklch(0.76 0.1 222)' } })
const META = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`
const unescapeAttr = text => text.replace(/&quot;/g, '"').replace(/&amp;/g, '&')

/** 从外层文档里取出内层 iframe 的属性与外壳的其余部分 */
function splitOuter (doc) {
  const match = /^(.*)<iframe id="f" sandbox="([^"]*)" srcdoc="([^"]*)"><\/iframe>(.*)$/s.exec(doc)
  assert.ok(match, '外层文档里有且只有一处内层 iframe，属性值没有被卡片内容里的引号截断')
  return { head: match[1], sandbox: match[2], inner: unescapeAttr(match[3]), tail: match[4] }
}

function htmlCard (extra = {}) {
  return normalizeCard({
    id: 'c_html',
    title: '自定义面板',
    icon: 'canvas',
    layout: { x: 1, y: 1, w: 3, h: 3 },
    sources: [{ id: 'main', type: 'static', config: { value: { n: 1 } }, schedule: { mode: 'manual' } }],
    view: { type: 'html', html: NASTY },
    ...extra
  }, { now: NOW })
}
const granted = (html = NASTY) => [{ kind: 'html', where: 'view', value: html, fingerprint: 'fp_html' }]
const runtimeOf = (extra = {}) => ({ data: { main: { n: 1 } }, status: { main: { ok: true, at: NOW } }, history: {}, pendingAuth: [], ...extra })
const renderCard = (card, runtime) => renderToStaticMarkup(createElement(ui.Card, { entry: { card, runtime }, layout: { x: 1, y: 1, w: 3, h: 3 } }))

test('沙箱常量：sandbox 只有 allow-scripts，CSP 不放行任何网络来源', () => {
  assert.equal(SANDBOX, 'allow-scripts')
  assert.equal(CSP, "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'")
  for (const word of ['http:', 'https:', '*', "'self'", 'ws:', "'unsafe-eval'"]) assert.equal(CSP.includes(word), false, `CSP 里不应出现 ${word}`)
})

test('buildInnerDoc：CSP 是 <head> 的第一项，外壳之后原样接上卡片的 html', () => {
  const doc = buildInnerDoc(NASTY, THEME)
  assert.ok(doc.startsWith(`<!doctype html><html><head>${META}`), 'CSP 元标签在最前，先于任何脚本与样式')
  assert.ok(doc.endsWith(`</head><body>${NASTY}`), '卡片的 html 原样放在外壳后面，不做清洗')
  const shell = doc.slice(0, doc.length - NASTY.length)
  assert.equal(shell.split(META).length - 1, 1)
  assert.ok(shell.indexOf(META) < shell.indexOf('<script>') && shell.indexOf(META) < shell.indexOf('<style>'))
  // 外壳自己只有一段脚本，而且是完整闭合的：卡片内容里的 </script> 影响不到它
  assert.equal(shell.split('<script>').length - 1, 1)
  assert.equal(shell.split('</script>').length - 1, 1)
  assert.match(shell, /<script>\(function\(\)\{.*\}\)\(\)<\/script><\/head><body>$/s)
  const boot = /<script>(.*)<\/script>/s.exec(shell)[1]
  assert.equal(/<\/script|<!--/i.test(boot), false, '引导脚本里没有会提前结束脚本块的写法')
  assert.ok(boot.includes("e.source!==w.parent") && boot.includes("'mcx:data'") && boot.includes("'mcx:ready'"), '只认上一层发来的数据，就绪后通知上一层')
  assert.ok(boot.includes('delete w.RTCPeerConnection'))
  // 主题：color-scheme 与变量
  assert.ok(shell.includes(':root{color-scheme:dark;--mcx-fg:rgb(249, 250, 251);--mcx-bg:color(srgb 0.12 0.12 0.13);--mcx-sub:#adb2b8;'))
  assert.ok(shell.includes('--mcx-c6:oklch(0.76 0.1 222)}'))
  assert.ok(buildInnerDoc('', undefined).includes(':root{color-scheme:light;}'), '没有主题时按浅色，变量用各自的回退值')
  for (const bad of [null, undefined, 42, { toString: () => '<b>' }]) assert.ok(buildInnerDoc(bad).endsWith('</head><body>'), 'html 不是字符串时内容为空')
})

test('buildSrcdoc：外层只有内层 iframe 和中转脚本；html 里的 </script>、</iframe>、引号都破坏不了结构', () => {
  const doc = buildSrcdoc(NASTY, THEME)
  assert.ok(doc.startsWith(`<!doctype html><html><head>${META}`), '外层文档的 CSP 同样在最前：内层的导航由它的 frame-src 拦')
  const { head, sandbox, inner, tail } = splitOuter(doc)
  assert.equal(sandbox, 'allow-scripts', '内层 iframe 的 sandbox 恰为 allow-scripts')
  assert.equal(inner, buildInnerDoc(NASTY, THEME), '属性值还原后与内层文档逐字相同')
  // 卡片内容只出现在 srcdoc 属性里：外壳的其余部分一个字都没有
  assert.equal(head.includes('<iframe') || tail.includes('<iframe'), false)
  assert.equal((head + tail).includes('default-src *'), false)
  assert.equal((head + tail).split('<script>').length - 1, 1)
  assert.match(tail, /^<script>\(function\(\)\{.*\}\)\(\)<\/script><\/body><\/html>$/s)
  const relay = /<script>(.*)<\/script>/s.exec(tail)[1]
  assert.ok(relay.includes('e.source===w.parent') && relay.includes('e.source===f.contentWindow'), '中转脚本按来源分流')
  assert.ok(relay.includes("w.parent.postMessage({type:m.type,height:+m.height||0},'*')"), '往上只转类型和一个数字，不透传内容')
  assert.ok(head.includes(':root{color-scheme:dark}'))
  // 属性值里没有裸的双引号，& 都成了实体
  const raw = /srcdoc="([^"]*)"/.exec(doc)[1]
  assert.equal(/&(?!amp;|quot;)/.test(raw), false)
  for (const html of ['"', '&quot;', '&amp;quot;', '" onload="alert(1)', '\'"><script>x</script>', '</iframe><iframe src="https://example.com">']) {
    assert.equal(splitOuter(buildSrcdoc(html)).inner, buildInnerDoc(html), `还原不出原文：${html}`)
  }
})

test('makeTheme：只留认识的变量名和像颜色的值', () => {
  const theme = makeTheme({ dark: 'yes', vars: { fg: ' #fff ', bg: 'red;}</style><script>alert(1)</script>', sub: 'url(https://example.com/x)', evil: '#000', line: 42, accent: 'color-mix(in srgb, #0f1115 64%, #ffffff)', c1: 'x'.repeat(200) } })
  assert.deepEqual(theme, { dark: false, vars: { fg: '#fff', accent: 'color-mix(in srgb, #0f1115 64%, #ffffff)' } }, 'dark 只认 true；带分号、尖括号、冒号的值和不认识的名字都丢掉')
  assert.deepEqual(makeTheme(null), { dark: false, vars: {} })
  assert.equal(THEME_KEYS.length, 12)
  const css = buildInnerDoc('', { dark: true, vars: { fg: 'red}</style><script>' } })
  assert.equal(css.split('<script>').length - 1, 1, '不合格的主题值进不了样式表')
})

test('buildMessage：只带这张卡片自己的数据、参数和历史；密钥参数与其余运行时信息不带', () => {
  const card = { id: 'c1', params: { schema: [{ key: 'city', type: 'text' }, { key: 'token', type: 'secret' }], values: { city: '上海', token: '{{secret.token}}', extra: 1 } }, sources: [{ id: 'main', type: 'http', config: { headers: { authorization: 'Bearer {{secret.token}}' } } }] }
  const runtime = { data: { main: { temp: 21 } }, history: { 'main.temp': [[1, 20], [2, 21]] }, status: { main: { ok: true } }, pendingAuth: [{ kind: 'command', where: 'onClick', value: 'rm -rf' }], authorized: [{ kind: 'html', where: 'view', value: '<b>' }], secrets: { token: true }, rules: { r1: {} } }
  const message = buildMessage(card, runtime, THEME)
  assert.deepEqual(message, { type: 'mcx:data', data: { main: { temp: 21 } }, params: { city: '上海', extra: 1 }, history: { 'main.temp': [[1, 20], [2, 21]] }, theme: THEME })
  assert.deepEqual(Object.keys(message), ['type', 'data', 'params', 'history', 'theme'])
  const text = JSON.stringify(message)
  for (const word of ['secret', 'rm -rf', 'authorization', 'pendingAuth', 'authorized', 'sources']) assert.equal(text.includes(word), false, `消息里不应出现 ${word}`)
  assert.deepEqual(buildMessage(null, null), { type: 'mcx:data', data: {}, params: {}, history: {}, theme: { dark: false, vars: {} } })
  assert.doesNotThrow(() => structuredClone(message), '消息要能被结构化克隆')
})

test('frameMessage：只认这个 iframe 发来的 mcx:ready / mcx:resize，其余一律丢弃', () => {
  const frame = {}
  const other = {}
  assert.deepEqual(frameMessage({ source: frame, data: { type: 'mcx:ready' } }, frame), { type: 'ready' })
  assert.deepEqual(frameMessage({ source: frame, data: { type: 'mcx:ready', call: '/api/dsh-magic-cards/cards', navigate: 'https://example.com' } }, frame), { type: 'ready' }, '认识的消息也只取类型，多余的字段不带出来')
  assert.deepEqual(frameMessage({ source: frame, data: { type: 'mcx:resize', height: 123.6 } }, frame), { type: 'resize', height: 124 })
  assert.deepEqual(frameMessage({ source: frame, data: { type: 'mcx:resize', height: 1e9 } }, frame), { type: 'resize', height: 10000 })
  for (const height of ['300', -5, NaN, Infinity, null, { valueOf: () => 9 }]) assert.deepEqual(frameMessage({ source: frame, data: { type: 'mcx:resize', height } }, frame), { type: 'resize', height: 0 })
  // 来源不对：别的窗口、没有来源、iframe 还没有窗口
  assert.equal(frameMessage({ source: other, data: { type: 'mcx:ready' } }, frame), null)
  assert.equal(frameMessage({ source: null, data: { type: 'mcx:ready' } }, frame), null)
  assert.equal(frameMessage({ source: null, data: { type: 'mcx:ready' } }, null), null)
  assert.equal(frameMessage({ source: undefined, data: { type: 'mcx:ready' } }, undefined), null)
  // 类型不在白名单里、形状不对
  for (const data of [{ type: 'mcx:data', data: {} }, { type: 'mcx:fetch', url: '/api' }, { type: 'mcx:navigate' }, { type: 'ready' }, { type: ['mcx:ready'] }, 'mcx:ready', null, undefined, 42, ['mcx:ready'], {}]) {
    assert.equal(frameMessage({ source: frame, data }, frame), null)
  }
  assert.equal(frameMessage(null, frame), null)
})

test('pushDelay：同一张卡片的数据每秒最多发一次', () => {
  assert.equal(PUSH_INTERVAL_MS, 1000)
  assert.equal(pushDelay(0, 5000), 0, '没发过：马上发')
  assert.equal(pushDelay(5000, 5000), 1000)
  assert.equal(pushDelay(5000, 5400), 600)
  assert.equal(pushDelay(5000, 6000), 0)
  assert.equal(pushDelay(5000, 99999), 0)
  assert.equal(pushDelay(9000, 5000), 1000, '本机时钟往回拨了也不会等超过一秒')
})

test('isHtmlGranted：只认宿主明确列出的授权；字段缺失、内容变了、又回到待授权都按未授权', () => {
  const card = htmlCard()
  assert.equal(isHtmlGranted(card, runtimeOf({ authorized: granted() })), true)
  assert.equal(isHtmlGranted(card, runtimeOf()), false, '没有 authorized 字段（宿主较旧 / 接口不可用）')
  assert.equal(isHtmlGranted(card, undefined), false)
  assert.equal(isHtmlGranted(card, runtimeOf({ authorized: null })), false)
  assert.equal(isHtmlGranted(card, runtimeOf({ authorized: [] })), false)
  assert.equal(isHtmlGranted(card, runtimeOf({ authorized: [{ kind: 'command', where: 'onClick', value: 'x', fingerprint: 'a' }, { kind: 'file', where: 'sources.main', value: 'y', fingerprint: 'b' }] })), false, '别的授权不算')
  assert.equal(isHtmlGranted(card, runtimeOf({ authorized: [{ kind: 'command', where: 'view', value: NASTY, fingerprint: 'a' }] })), false, '位置对、种类不对')
  assert.equal(isHtmlGranted(card, runtimeOf({ authorized: [{ kind: 'html', where: 'view.children.0.action', value: NASTY, fingerprint: 'a' }] })), false, '种类对、位置不对')
  assert.equal(isHtmlGranted(card, runtimeOf({ authorized: granted('<p>旧内容</p>') })), false, '授权的原文与现在的 html 对不上')
  assert.equal(isHtmlGranted(card, runtimeOf({ authorized: granted(), pendingAuth: granted() })), false, '同一位置又出现在待授权里：以待授权为准')
  assert.equal(isHtmlGranted({ ...card, view: { type: 'html' } }, runtimeOf({ authorized: granted() })), false, 'html 不是字符串')
  assert.equal(isHtmlGranted({ ...card, view: { type: 'html', html: '<p>新内容</p>' } }, runtimeOf({ authorized: granted() })), false, '卡片内容变了，旧授权不再作数')
})

test('卡片：授权前不渲染任何自定义内容，授权后才出现沙箱 iframe', () => {
  const card = htmlCard()
  // 待授权：占位 + 授权入口，没有 iframe，源码一个字都不进页面
  const pending = renderCard(card, runtimeOf({ pendingAuth: granted() }))
  assert.match(pending, /^<article class="mc-card is-pending"/)
  assert.equal(pending.includes('<iframe'), false)
  assert.equal(pending.includes('postMessage'), false)
  assert.ok(pending.includes('<div class="mc-sand"><svg class="mc-i" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"></rect><path d="M8 11V8a4 4 0 0 1 8 0v3"></path></svg>自定义内容待授权<button class="mc-btn sm" type="button" data-act="auth">查看并授权</button></div>'))
  // 没有 authorized 字段：按未授权；宿主也没列出待授权项时不给点不开的按钮
  const legacy = renderCard(card, runtimeOf())
  assert.equal(legacy.includes('<iframe'), false)
  assert.ok(legacy.includes('自定义内容待授权'))
  assert.equal(legacy.includes('data-act="auth"'), false)
  assert.equal(renderCard(card, undefined).includes('<iframe'), false)
  // 内容变化后回到占位
  assert.equal(renderCard(card, runtimeOf({ authorized: granted('<p>旧内容</p>') })).includes('<iframe'), false)
  assert.equal(renderCard(card, runtimeOf({ authorized: granted(), pendingAuth: granted() })).includes('<iframe'), false)

  // 已授权
  const ok = renderCard(card, runtimeOf({ authorized: granted() }))
  assert.equal(ok.split('<iframe').length - 1, 1)
  const tag = /<iframe ([^>]*)>/.exec(ok)[1]
  const attrs = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(match => [match[1], match[2]]))
  assert.deepEqual(Object.keys(attrs).sort(), ['class', 'loading', 'referrerPolicy', 'sandbox', 'srcDoc', 'title'])
  assert.equal(attrs.sandbox, 'allow-scripts', 'sandbox 恰为 allow-scripts')
  assert.equal(attrs.class, 'mc-frame')
  assert.equal(attrs.loading, 'lazy')
  assert.equal(attrs.referrerPolicy, 'no-referrer')
  assert.equal(attrs.title, '卡片的自定义内容')
  const srcdoc = attrs.srcDoc.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
  assert.equal(srcdoc, buildSrcdoc(NASTY, makeTheme(null)), '属性值由 React 转义，还原后就是组装出来的外层文档')
  assert.equal(ok.includes('</iframe><iframe'), false)
  assert.equal(/<script|onload=/.test(ok.replace(/srcDoc="[^"]*"/, '')), false, '卡片内容只在 srcdoc 属性里，页面本身没有多出脚本')
  for (const word of ['allow-same-origin', 'allow-forms', 'allow-popups', 'allow-top-navigation', 'allow-modals', 'allow-downloads']) assert.equal(ok.includes(word), false)
  assert.ok(ok.includes('<div class="mc-ch">'), '有标题栏时标题栏就是拖动把手')
  assert.equal(ok.includes('mc-hold'), false)

  // 没有标题栏：内容上方另给一条把手（不是按钮，按下去能拖、松开算点击），不被 iframe 盖住
  const bare = renderCard(htmlCard({ showTitle: false }), runtimeOf({ authorized: granted() }))
  assert.ok(bare.includes('<div class="mc-hold" title="拖动卡片，点击查看详情"></div><div class="mc-cb"><iframe'))
  assert.ok(bare.includes('<iframe'))
  // 已隐藏的卡片不跑沙箱
  const hidden = renderCard(htmlCard({ hidden: true }), runtimeOf({ authorized: granted() }))
  assert.equal(hidden.includes('<iframe'), false)
  assert.ok(hidden.includes('自定义内容'))
  // 视口外只有外壳
  const idle = renderToStaticMarkup(createElement(ui.Card, { entry: { card, runtime: runtimeOf({ authorized: granted() }) }, layout: { x: 1, y: 1, w: 3, h: 3 }, inView: false }))
  assert.equal(idle.includes('<iframe'), false, '离开视口即卸载')
})

test('授权模型与对话框：自定义内容是单独一类，完整源码当纯文本显示，风险说明不声称绝对隔离', () => {
  assert.deepEqual(parseWhere('view'), { scope: 'view' })
  assert.equal(describeWhere('view', htmlCard()), '卡片的显示内容')
  const view = authView({ kind: 'html', where: 'view', value: NASTY, fingerprint: 'fp_html' }, htmlCard())
  assert.deepEqual(view, { key: 'fp_html', kind: 'html', kindText: '自定义内容', where: 'view', whereText: '卡片的显示内容', value: NASTY, fingerprint: 'fp_html', danger: false, risk: 'authHtmlRisk', insecure: false, details: [] })
  assert.equal(authView({ kind: 'command', where: 'onClick', value: 'x', fingerprint: 'a' }, htmlCard()).risk, 'authCommandRisk')
  assert.equal(authView({ kind: 'file', where: 'sources.main', value: 'x', fingerprint: 'a' }, htmlCard()).risk, null)
  assert.equal(authViews(htmlCard(), runtimeOf({ pendingAuth: granted() })).length, 1)

  const store = ui.createBoardStore({ initial: { status: 'ready', list: [{ card: htmlCard(), runtime: runtimeOf({ pendingAuth: granted() }) }] }, storage: null })
  const actions = ui.createBoardActions({ store })
  const dialog = renderToStaticMarkup(createElement(ui.AuthDialog, { store, actions, id: 'c_html' }))
  assert.ok(dialog.includes('<h2 id="mcx-auth-title">允许这张卡片运行这段自定义内容？</h2>'))
  assert.ok(dialog.includes('<span class="mc-tag warn">自定义内容</span><span>卡片的显示内容</span>'))
  assert.ok(dialog.includes('<pre class="mc-code full" tabindex="0" aria-label="自定义内容的完整内容">&lt;div class=&quot;a&quot; title=&#x27;x&#x27;&gt;&amp;amp; &amp;quot;'), '完整源码放在等宽可滚动的块里，当纯文本显示')
  assert.equal(dialog.includes('<iframe'), false)
  assert.equal(/<script>|<meta /.test(dialog), false)
  assert.ok(dialog.includes('这段内容由 AI 生成，会在沙箱里运行并能看到这张卡片的数据。沙箱会阻止它访问 DSH 和本机接口、发起普通网络请求，但无法完全排除它通过底层网络通道把看到的数据传出去。请确认你信任它的来源。'))
  assert.equal(dialog.includes('不能联网'), false)
})

test('设置与详情抽屉：自定义内容的说明、只读源码与授权状态', () => {
  const entry = { card: htmlCard(), runtime: runtimeOf({ authorized: granted() }) }
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [entry] }, storage: null })
  const actions = ui.createBoardActions({ store })
  const settings = renderToStaticMarkup(createElement(ui.SettingsDrawer, { store, actions, id: 'c_html' }))
  assert.ok(settings.includes('<h3>自定义内容</h3><p class="mc-sub mc-s12 mc-p0">自定义内容由 AI 生成，在沙箱里运行，会阻止它访问 DSH 和本机接口、发起普通网络请求，但不保证绝对隔离。</p>'), '与授权对话框同一个口径：说清沙箱拦什么，也说清不保证绝对隔离')
  assert.equal(/不能(访问|联网|发起)/.test(settings), false, '没有残留的绝对化说法')
  for (const dict of [zh, en]) assert.equal(/不能联网|不能访问|cannot reach|cannot make/i.test(`${dict.htmlNote} ${dict.authHtmlRisk}`), false, '中英文都不留「不能联网」这类绝对化说法')
  assert.equal(settings.includes('不能联网'), false, '不对用户声称绝对不能联网')
  assert.ok(settings.includes('已授权') && settings.includes('撤销授权'))
  assert.ok(settings.includes('<pre class="mc-raw" tabindex="0" aria-label="自定义内容的源码">&lt;div class=&quot;a&quot;'), '源码只读、等宽、可滚动，当纯文本显示')
  assert.equal(settings.includes('<iframe'), false)
  assert.equal(/<script>/.test(settings), false)
  // 待授权时在同一处给出入口
  const waiting = ui.createBoardStore({ initial: { status: 'ready', list: [{ card: htmlCard(), runtime: runtimeOf({ pendingAuth: granted() }) }] }, storage: null })
  const pending = renderToStaticMarkup(createElement(ui.SettingsDrawer, { store: waiting, actions: ui.createBoardActions({ store: waiting }), id: 'c_html' }))
  assert.match(pending, /<h3>自定义内容<\/h3><p[^>]*>[^<]+<\/p><div class="mc-row"><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">待授权<\/button><\/div>/)
  // 普通卡片没有这一节
  const plain = ui.createBoardStore({ initial: { status: 'ready', list: [{ card: htmlCard({ view: { type: 'stack', children: [] } }), runtime: runtimeOf() }] }, storage: null })
  assert.equal(renderToStaticMarkup(createElement(ui.SettingsDrawer, { store: plain, actions: ui.createBoardActions({ store: plain }), id: 'c_html' })).includes('自定义内容'), false)
  // 详情抽屉里可以撤销
  const detail = renderToStaticMarkup(createElement(ui.DetailDrawer, { store, actions, id: 'c_html' }))
  assert.match(detail, /<span class="mc-s12">卡片的显示内容<\/span><span class="mc-tag ok">.*?已授权<\/span><button class="mc-a mc-linkbtn" type="button">撤销授权<\/button>/)
})

test('HtmlView：服务端渲染出的就是那一个 iframe', () => {
  const html = renderToStaticMarkup(createElement(ui.HtmlView, { card: htmlCard({ view: { type: 'html', html: '<b>hi</b>' } }), runtime: runtimeOf() }))
  assert.match(html, /^<iframe class="mc-frame" sandbox="allow-scripts" srcDoc="[^"]*" loading="lazy" referrerPolicy="no-referrer" title="卡片的自定义内容"><\/iframe>$/)
})
