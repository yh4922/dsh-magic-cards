/*
 * @Description: 通知、授权与规则编辑的渲染测试：用 react-dom/server 渲染侧栏角标、工具栏铃铛、通知弹层、授权对话框、规则编辑器的各个状态，检查结构、文案、无障碍属性与纯文本渲染
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /test/client-m6-render.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { normalizeCard } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.cache', 'mcx-test', `m6-render-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-24T14:00:00+08:00')

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const ENTRY = `
export { BoardView } from './src/client/board/Board.jsx'
export { createBoardActions } from './src/client/board/actions.js'
export { BadgeMark, NavBadge } from './src/client/NavBadge.jsx'
export { createNotifyStore, normalizeNotification } from './src/client/notify.js'
export { AuthDialog } from './src/client/overlays/AuthDialog.jsx'
export { NotifyPanel } from './src/client/overlays/NotifyPopover.jsx'
export { ActionFields, AuthMark, RuleEditor } from './src/client/overlays/RuleEditor.jsx'
export { actionToForm, fieldOptions, rulesToForm, sourceOptions } from './src/client/overlays/ruleModel.js'
export { createBoardStore } from './src/client/store.js'
`

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'js', sourcefile: 'm6-render-entry.js' },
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

const count = (html, piece) => html.split(piece).length - 1
const overlayOf = html => html.slice(html.indexOf('<div class="mc-ov">'))
const noop = () => {}

/** 一张带命令数据源、命令点击动作、三条规则的卡片 */
function opsCard (extra = {}) {
  return normalizeCard({
    id: 'c_ops',
    title: '清理构建缓存',
    icon: 'term',
    createdBy: 'ai',
    layout: { x: 1, y: 1, w: 3, h: 2 },
    sources: [
      { id: 'main', type: 'command', config: { command: 'du -sh D:\\build', cwd: 'D:\\build', timeoutMs: 30000 }, schedule: { mode: 'times', times: [{ days: 'daily', at: '03:00' }] } },
      { id: 'log', type: 'file', config: { path: 'D:\\logs\\build.log' }, schedule: { mode: 'manual' } }
    ],
    view: { type: 'stack', children: [{ type: 'metric', value: '{{main.size}}' }, { type: 'button', label: '立即清理', action: { type: 'command', command: 'Remove-Item D:\\build\\.cache -Recurse' } }] },
    onClick: { type: 'detail' },
    rules: [
      { id: 'r1', when: { field: 'main.size', op: 'gt', value: 50 }, actions: [{ type: 'notify', title: '缓存过大' }, { type: 'webhook', url: 'https://hooks.example.com/x' }], cooldownMin: 720 },
      { id: 'r2', when: { any: [{ failures: { source: 'main', count: 3 } }, { sustained: { cond: { field: 'main.size', op: 'gte', value: 80 }, minutes: 10 } }, { changed: 'log.tail' }] }, actions: [{ type: 'email', to: 'ops@example.com', subject: '构建机异常', text: '请检查' }], cooldownMin: 60 },
      { id: 'deep', when: { all: [{ any: [{ field: 'main.size', op: 'lt', value: 1 }, { changed: 'main.size' }] }, { field: 'main.size', op: 'exists' }] }, actions: [{ type: 'notify', title: '深层条件' }], cooldownMin: 0 }
    ],
    ...extra
  }, { now: NOW })
}

const COMMAND = "Remove-Item 'D:\\build\\.cache' -Recurse -Force\nD:\\build"
const pendingAuth = () => [
  { kind: 'command', where: 'sources.main', value: COMMAND, fingerprint: 'fp_src' },
  { kind: 'file', where: 'sources.log', value: 'D:\\logs\\<b>build</b>.log', fingerprint: 'fp_file' },
  { kind: 'webhook', where: 'rules.r1.actions.1', value: 'https://hooks.example.com/x', fingerprint: 'fp_hook' },
  { kind: 'email', where: 'rules.r2.actions.0', value: 'ops@example.com', fingerprint: 'fp_mail' }
]
const runtimeOf = (extra = {}) => ({ data: { main: { size: 61, path: 'D:\\build' }, log: { tail: 'ok' } }, status: { main: { ok: true, at: NOW - 60000 } }, history: {}, pendingAuth: [], ...extra })

function boardWith (card, runtime, initial = {}, notify) {
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [{ card, runtime }], ...initial }, api: { listCards: async () => ({ list: [] }), createCard: async () => ({}) }, storage: null })
  return renderToStaticMarkup(createElement(ui.BoardView, { store, notify }))
}

/** 一个已经有内容的通知仓库（不走网络） */
function notifyWith (items, unread) {
  const notify = ui.createNotifyStore({ api: { listNotifications: async () => ({ list: [], unread: 0 }), markNotificationsRead: async () => ({ unread: 0 }) }, isPageVisible: () => true, watchVisibility: () => () => {} })
  for (const item of items) notify.applyNew(item)
  if (unread !== undefined) notify.applyState(unread)
  return notify
}

test('侧栏角标：0 不显示，超过 99 写成 99+，收起的窄栏只留一个小圆点；数字对读屏隐藏、另给一段读屏文字', () => {
  const mark = (unread, wide) => renderToStaticMarkup(createElement(ui.BadgeMark, { unread, wide }))
  assert.equal(mark(0, true), '', '没有未读时什么都不渲染')
  assert.equal(mark(undefined, true), '')
  const three = mark(3, true)
  assert.match(three, /^<span data-mcx-badge=""><span aria-hidden="true" style="[^"]*min-width:16px;height:16px[^"]*">3<\/span><span style="[^"]*">3 条未读通知<\/span><\/span>$/)
  assert.ok(three.includes('background:var(--dsw-alias-state-error-primary, #e5484d)'), '颜色取宿主的主题变量并带回退值')
  assert.ok(three.includes('pointer-events:none'), '角标不拦截这一行的点击')
  assert.match(mark(100, true), /aria-hidden="true"[^>]*>99\+<\/span><span[^>]*>99\+ 条未读通知</)
  const dot = mark(12, false)
  assert.match(dot, /<span aria-hidden="true" style="[^"]*width:6px;height:6px[^"]*"><\/span><span[^>]*>12 条未读通知</, '窄栏里只画一个小圆点，数量留给读屏')
  assert.equal(/<(button|a|input)/.test(three + dot), false, '槽位约定：不放任何可交互的元素')
  // 注册到槽位的组件：订阅的是页面的通知仓库单例，刚加载时没有未读，不渲染任何东西
  assert.equal(renderToStaticMarkup(createElement(ui.NavBadge, { wide: true, active: false })), '')
  assert.equal(renderToStaticMarkup(createElement(ui.NavBadge, {})), '')
})

test('工具栏铃铛：带未读数，打开弹层时保持按下的样子；卡片列表读取失败时照常可用', () => {
  const notify = notifyWith([{ id: 'n1', at: NOW - 120000, title: '构建机超时', level: 'err', read: false }, { id: 'n2', at: NOW, title: '已读的', level: 'info', read: true }])
  const html = boardWith(opsCard(), runtimeOf(), {}, notify)
  assert.match(html, /<button class="mc-ibtn bell" type="button" title="通知" aria-label="通知，1 条未读" aria-haspopup="dialog" aria-expanded="false"><svg.*?<\/svg><span class="mc-dot-n" aria-hidden="true">1<\/span><\/button>/)
  const many = notifyWith([{ id: 'n1', at: NOW, title: 'x', read: false }], 250)
  assert.ok(boardWith(opsCard(), runtimeOf(), {}, many).includes('aria-label="通知，99+ 条未读" aria-haspopup="dialog" aria-expanded="false">'))
  assert.ok(boardWith(opsCard(), runtimeOf(), {}, many).includes('<span class="mc-dot-n" aria-hidden="true">99+</span>'))
  const open = boardWith(opsCard(), runtimeOf(), { overlay: { kind: 'notify' } }, notify)
  assert.ok(open.includes('<button class="mc-ibtn bell on" type="button" title="通知" aria-label="通知，1 条未读" aria-haspopup="dialog" aria-expanded="true">'))
  const failed = boardWith(opsCard(), runtimeOf(), { status: 'error', list: [], error: { message: 'boom', kind: 'network', status: 0, code: null } }, notify)
  assert.equal(/<button class="mc-ibtn bell"[^>]*disabled/.test(failed), false)
})

test('通知弹层：按时间倒序、未读标记、级别底色、多久之前、全部已读；标题与正文只当纯文本', () => {
  // 时间都相对真实时钟给：「多久之前」跟的是真实时钟，这样测试哪天、几点跑结果都一样
  const T = Date.now()
  const notify = notifyWith([
    { id: 'n1', at: T - 6 * 3600000, cardId: 'c_price', cardTitle: '显示器到手价', title: '显示器到手价变为 ¥2,899', body: '比昨天低 ¥200', level: 'ok', read: false },
    { id: 'n2', at: T - 2 * 3600000 - 40 * 60000, cardId: 'c_ops', cardTitle: '本机命令', title: '「清理构建缓存」等待你授权', level: 'warn', read: false },
    { id: 'n3', at: T - 3 * 3600000, cardId: 'c_feed', cardTitle: '前端周刊', title: '前端周刊有 1 篇新文章', level: 'info', read: true },
    // 取两分半之前：测试跑得快慢都落在「2 分钟前」
    { id: 'n4', at: T - 150000, cardId: 'c_up', cardTitle: '服务<b>可用性</b>', title: '<img src=x onerror=alert(1)>构建机连续 3 次检查失败', body: '<script>alert(1)</script>', level: 'err', read: false },
    { id: 'n5', at: T - 9 * 3600000, title: '', cardTitle: '只有卡片名', level: 'info', read: true }
  ])
  const html = overlayOf(boardWith(opsCard(), runtimeOf(), { overlay: { kind: 'notify' } }, notify))
  assert.match(html, /^<div class="mc-ov"><div class="mc-catch"><\/div><div class="mc-pop" role="dialog" aria-label="通知" tabindex="-1"><div class="mc-ph">通知<span class="mc-sub mc-s12 mc-w400">3 条未读<\/span><button class="mc-btn sm" type="button">全部已读<\/button><\/div><div class="mc-pl">/)
  const items = [...html.matchAll(/<div class="(mc-ni[^"]*)" role="button" tabindex="0"><span class="(ic[^"]*)"><svg.*?<\/svg><\/span><div><p>(.*?)<\/p>(?:<p class="bd">(.*?)<\/p>)?<small>(.*?)<\/small><\/div><\/div>/g)].map(match => match.slice(1))
  assert.equal(items.length, 5)
  assert.deepEqual(items.map(item => [item[0], item[1]]), [['mc-ni new', 'ic err'], ['mc-ni new', 'ic warn'], ['mc-ni', 'ic'], ['mc-ni new', 'ic ok'], ['mc-ni', 'ic']], '新的在前；未读带标记；级别对应不同的图标底色')
  assert.equal(items[0][2], '&lt;img src=x onerror=alert(1)&gt;构建机连续 3 次检查失败<span class="mc-vh">（未读）</span>')
  assert.equal(items[0][3], '&lt;script&gt;alert(1)&lt;/script&gt;')
  assert.equal(items[0][4], '服务&lt;b&gt;可用性&lt;/b&gt; · 2 分钟前', '卡片名 + 多久之前')
  assert.match(items[1][4], /^本机命令 · (今天|\d\d-\d\d) \d\d:\d\d$/, '超过一小时给出时刻')
  assert.equal(items[3][3], '比昨天低 ¥200')
  assert.equal(items[4][2], '只有卡片名', '没有标题时用卡片名，不重复显示')
  assert.match(items[4][4], /^(今天|\d\d-\d\d) \d\d:\d\d$/)
  for (const tag of ['<img', '<script', '<b>']) assert.equal(html.includes(tag), false, `通知内容里的 ${tag} 不能变成标签`)
  assert.equal(count(html, 'mc-vh'), 3, '未读的那几条另有读屏文字')

  // 没有未读时「全部已读」不可点
  const read = notifyWith([{ id: 'n1', at: T, title: '读过了', read: true }])
  assert.ok(overlayOf(boardWith(opsCard(), runtimeOf(), { overlay: { kind: 'notify' } }, read)).includes('<div class="mc-ph">通知<button class="mc-btn sm" type="button" disabled="">全部已读</button></div>'))
})

test('通知弹层：加载中、空、加载失败（有没有旧列表两种）', () => {
  const panel = state => renderToStaticMarkup(createElement(ui.NotifyPanel, { state: { status: 'ready', error: null, list: [], unread: 0, ...state }, onPick: noop, onReadAll: noop, onRetry: noop, onClose: noop }))
  assert.ok(panel({ status: 'loading' }).includes('<div class="mc-pe" role="status" aria-busy="true"><p>正在读取通知…</p></div>'))
  assert.ok(panel({ status: 'idle' }).includes('正在读取通知…'), '还没拉过也按读取中显示')
  assert.ok(panel({}).includes('<div class="mc-pe"><p>还没有通知。告警规则触发、卡片等待授权时会出现在这里。</p></div>'))
  const failed = panel({ status: 'error', error: { message: 'HTTP 404' } })
  assert.match(failed, /<div class="mc-pe" role="alert"><p>通知读取失败：HTTP 404<\/p><button class="mc-btn sm" type="button"><svg.*?<\/svg>重试<\/button><\/div>/)
  // 静默刷新失败：旧列表留着，顶上说一声
  const stale = panel({ error: { message: 'fetch failed' }, list: [ui.normalizeNotification({ id: 'n1', at: NOW, title: '旧通知', read: true })] })
  assert.ok(stale.includes('<div class="mc-pw" role="alert">通知读取失败：fetch failed</div><div class="mc-pl">'))
  assert.ok(stale.includes('旧通知'))
  // 推送攒下了几条但列表没拉到：有什么显示什么
  assert.ok(panel({ status: 'error', error: { message: 'x' }, unread: 1, list: [ui.normalizeNotification({ id: 'n9', at: NOW, title: '推送来的', read: false })] }).includes('推送来的'))
})

test('待授权的卡片：虚线样式、可点的标签、菜单里的「查看并授权（N）」', () => {
  const html = boardWith(opsCard(), runtimeOf({ pendingAuth: pendingAuth() }), { overlay: { kind: 'menu', id: 'c_ops', anchor: { x: 20, y: 20 }, bounds: { w: 1000, h: 700 } } })
  assert.match(html, /<article class="mc-card is-pending is-menu"/)
  assert.ok(html.includes('<button class="mc-tag warn mc-tagbtn" type="button" data-act="auth" title="查看并授权">待授权</button>'))
  const labels = [...overlayOf(html).matchAll(/role="menuitem"[^>]*><svg.*?<\/svg>([^<]+)(?:<svg class="mc-i s12 mc-arrow".*?<\/svg>)?<\/div>/g)].map(match => match[1])
  assert.deepEqual(labels.slice(0, 2), ['查看并授权（4）', '立即刷新'])
  assert.equal(count(overlayOf(html), 'role="separator"'), 3)
  const calm = overlayOf(boardWith(opsCard(), runtimeOf(), { overlay: { kind: 'menu', id: 'c_ops', anchor: { x: 20, y: 20 }, bounds: { w: 1000, h: 700 } } }))
  assert.equal(calm.includes('查看并授权'), false, '没有待授权内容时菜单里没有这一项')
})

test('授权确认对话框：逐项列出类型、位置、完整内容；命令有风险提示；可勾选，只有一个跟着勾选变的提交按钮', () => {
  const html = overlayOf(boardWith(opsCard(), runtimeOf({ pendingAuth: pendingAuth() }), { overlay: { kind: 'auth', id: 'c_ops' } }))
  assert.match(html, /^<div class="mc-ov"><div class="mc-scrim"><\/div><div class="mc-dialog" role="dialog" aria-modal="true" aria-labelledby="mcx-auth-title" tabindex="-1"><div class="mc-dh"><h2 id="mcx-auth-title">「清理构建缓存」有 4 项内容等待授权<\/h2>/)
  assert.ok(html.includes('<p>「清理构建缓存」由 AI 创建，下列内容需要你确认一次。授权后它会按计划自动执行，不再逐次询问；内容一旦改动，需要重新授权。</p>'), '说明：授权后自动执行不再询问，内容改动要重新授权')
  const items = [...html.matchAll(/<div class="mc-authi"><label class="mc-row"><input class="mc-ck" type="checkbox" checked=""\/><span class="(mc-tag \w+)">([^<]+)<\/span><span>([^<]+)<\/span><\/label><pre class="mc-code full" tabindex="0" aria-label="([^"]+)">([\s\S]*?)<\/pre>/g)].map(match => match.slice(1))
  assert.deepEqual(items.map(item => [item[0], item[1], item[2], item[3]]), [
    ['mc-tag err', '本机命令', '数据源 main', '本机命令的完整内容'],
    ['mc-tag warn', '本地文件', '数据源 log', '本地文件的完整内容'],
    ['mc-tag warn', 'Webhook 地址', '第 1 条告警规则的第 2 个动作', 'Webhook 地址的完整内容'],
    ['mc-tag warn', '邮件收件人', '第 2 条告警规则的第 1 个动作', '邮件收件人的完整内容']
  ], '默认全部勾选')
  assert.equal(items[0][4], 'Remove-Item &#x27;D:\\build\\.cache&#x27; -Recurse -Force\nD:\\build', '命令原文完整显示，换行保留')
  assert.equal(items[1][4], 'D:\\logs\\&lt;b&gt;build&lt;/b&gt;.log', '内容只当纯文本')
  assert.ok(html.includes('<dl class="mc-kv"><dt>工作目录</dt><dd class="mc-mono">D:\\build</dd><dt>超时</dt><dd>30 秒后中止</dd><dt>执行计划</dt><dd>每天 03:00</dd></dl>'), '从规格里补充工作目录、超时与执行计划')
  assert.equal(count(html, '<div class="mc-note" role="note">'), 1, '只有命令类给出风险提示')
  assert.match(html, /<div class="mc-note" role="note"><svg.*?<\/svg><span>本机命令以你的账户权限直接运行，可能修改或删除文件、访问网络。请逐字确认上面的内容，看不懂的命令不要授权。<\/span><\/div>/)
  assert.ok(html.includes('<div class="mc-df"><span class="mc-sp"></span><button class="mc-btn" type="button" data-autofocus="">暂不授权</button><button class="mc-btn pri" type="button">全部授权</button></div></div></div>'), '全勾着时唯一的提交按钮是「全部授权」；焦点默认落在「暂不授权」上')
  assert.equal(html.includes('授权所选'), false)

  // 只勾了一部分：主按钮改成「授权所选（n）」，不再有一个不看勾选的「全部授权」
  const some = overlayOf(boardWith(opsCard(), runtimeOf({ pendingAuth: pendingAuth() }), { overlay: { kind: 'auth', id: 'c_ops', initial: { checked: ['fp_file', 'fp_mail'] } } }))
  assert.deepEqual([...some.matchAll(/<input class="mc-ck" type="checkbox"( checked="")?\/>/g)].map(match => match[1] !== undefined), [false, true, false, true])
  assert.ok(some.includes('<button class="mc-btn" type="button" data-autofocus="">暂不授权</button><button class="mc-btn pri" type="button">授权所选（2）</button></div>'))
  assert.equal(some.includes('全部授权'), false, '取消勾选过任何一项，界面上就没有「全部授权」可点')
  assert.equal(count(some.slice(some.indexOf('<div class="mc-df">')), '<button'), 2, '底部只有「暂不授权」和一个提交按钮')
  // 一个都没勾：提交按钮不可用
  const none = overlayOf(boardWith(opsCard(), runtimeOf({ pendingAuth: pendingAuth() }), { overlay: { kind: 'auth', id: 'c_ops', initial: { checked: [] } } }))
  assert.ok(none.includes('<button class="mc-btn pri" type="button" disabled="">授权所选（0）</button></div>'))
  assert.equal(none.includes('全部授权'), false)

  // 提交中、提交失败
  const busy = overlayOf(boardWith(opsCard(), runtimeOf({ pendingAuth: pendingAuth() }), { overlay: { kind: 'auth', id: 'c_ops', initial: { busy: true } } }))
  assert.ok(busy.includes('aria-busy="true"'))
  assert.ok(busy.includes('<button class="mc-btn pri" type="button" disabled="">正在授权…</button>'))
  assert.equal(count(busy, 'disabled=""'), 7, '提交期间关闭、四个勾选与两个按钮都不可用')
  assert.ok(busy.includes('role="progressbar" aria-label="正在授权…"'))
  const failed = overlayOf(boardWith(opsCard(), runtimeOf({ pendingAuth: pendingAuth() }), { overlay: { kind: 'auth', id: 'c_ops', initial: { error: '授权失败：指纹已过期' } } }))
  assert.match(failed, /<small class="mc-ferr" role="alert"><svg.*?<\/svg>授权失败：指纹已过期<\/small>/)
})

test('授权确认对话框：只有一项时直接问这一类能力，不出勾选框；没有待授权内容时不渲染', () => {
  const one = [{ kind: 'command', where: 'view.children.1.action', value: 'Remove-Item D:\\build\\.cache -Recurse', fingerprint: 'fp_btn' }]
  const html = overlayOf(boardWith(opsCard({ createdBy: 'user' }), runtimeOf({ pendingAuth: one }), { overlay: { kind: 'auth', id: 'c_ops' } }))
  assert.ok(html.includes('<h2 id="mcx-auth-title">允许这张卡片执行本机命令？</h2>'))
  assert.ok(html.includes('<p>「清理构建缓存」里的下列内容需要你确认一次。'))
  assert.ok(html.includes('<label class="mc-row"><span class="mc-tag err">本机命令</span><span>卡片上的按钮「立即清理」</span></label>'))
  assert.equal(html.includes('mc-ck'), false)
  assert.equal(html.includes('授权所选'), false)
  assert.ok(html.includes('<button class="mc-btn pri" type="button">授权执行</button>'))
  assert.equal(html.includes('<dl'), false, '按钮动作没有工作目录、超时、执行计划时不出说明表')
  for (const [kind, where, title] of [['file', 'sources.log', '允许这张卡片读取本地文件？'], ['webhook', 'rules.r1.actions.1', '允许这张卡片向这个 Webhook 地址发送请求？'], ['email', 'rules.r2.actions.0', '允许这张卡片向这些收件人发邮件？']]) {
    const single = overlayOf(boardWith(opsCard(), runtimeOf({ pendingAuth: [{ kind, where, value: 'x', fingerprint: 'fp' }] }), { overlay: { kind: 'auth', id: 'c_ops' } }))
    assert.ok(single.includes(`>${title}</h2>`))
    assert.equal(single.includes('mc-note'), false)
  }

  const empty = boardWith(opsCard(), runtimeOf(), { overlay: { kind: 'auth', id: 'c_ops' } })
  assert.equal(empty.includes('mc-dialog'), false)
  const gone = boardWith(opsCard(), runtimeOf({ pendingAuth: pendingAuth() }), { overlay: { kind: 'auth', id: '不存在' } })
  assert.equal(gone.includes('mc-dialog'), false)
})

/** 单独渲染规则编辑器 */
function renderRules (card, { open = null, rules, errors = {}, runtime = runtimeOf(), auth = new Map() } = {}) {
  const base = ui.rulesToForm(card)
  return renderToStaticMarkup(createElement(ui.RuleEditor, {
    card, rules: rules ?? base, baseRules: base, onChange: noop, errors, fields: ui.fieldOptions(runtime), sources: ui.sourceOptions(card), auth, onAuth: noop, onRevoke: noop, onTest: async () => ({ ok: true, message: '' }), initialOpen: open
  }))
}

test('规则编辑器：收起的列表 —— 条件摘要、动作、冷却、授权标记、未保存与有错的标记', () => {
  const card = opsCard()
  const auth = new Map([
    ['rules.r1.actions.1', { state: 'pending', item: { kind: 'webhook', where: 'rules.r1.actions.1', value: 'https://hooks.example.com/x', fingerprint: 'fp_hook' } }],
    ['rules.r2.actions.0', { state: 'granted', item: { kind: 'email', where: 'rules.r2.actions.0', value: 'ops@example.com', fingerprint: 'fp_mail' } }]
  ])
  const html = renderRules(card, { auth })
  assert.match(html, /^<div class="mc-sec"><h3>告警规则<span class="mc-sp"><\/span><button class="mc-btn sm" type="button"><svg.*?<\/svg>添加规则<\/button><\/h3><datalist id="mcx-rule-fields"><option value="main.size"><\/option><option value="main.path"><\/option><option value="log.tail"><\/option><\/datalist>/)
  assert.equal(count(html, '<div class="mc-rule">'), 3)
  assert.ok(html.includes('当<span class="mc-pill">main.size</span><span class="mc-pill">大于 50</span>时</div>'))
  assert.ok(html.includes('<span class="mc-pill">发通知</span><span class="mc-pill">Webhook</span><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">Webhook 待授权</button><span class="mc-sp"></span><span class="mc-sub mc-s12">冷却 12 小时</span>'), '设计稿：动作旁边标「Webhook 待授权」')
  assert.ok(html.includes('当<span class="mc-pill">main</span><span class="mc-pill">连续 3 次抓取失败</span><span>或</span><span class="mc-pill">main.size</span><span class="mc-pill">不小于 80</span><span class="mc-pill">持续 10 分钟</span><span>或</span><span class="mc-pill">log.tail</span><span class="mc-pill">发生变化</span>时</div>'))
  assert.match(html, /<span class="mc-pill">发送邮件<\/span><span class="mc-tag ok"><svg.*?<\/svg>已授权<\/span><button class="mc-a mc-linkbtn" type="button">撤销授权<\/button>/)
  assert.ok(html.includes('<span class="mc-sub mc-s12">无冷却</span>'))
  assert.equal(html.includes('未保存'), false)
  assert.equal(count(html, '>编辑</button>'), 3)
  assert.equal(count(html, '>删除规则</button>'), 3)

  // 改过还没保存的规则：标「未保存」，授权标记先不显示（它说的是已保存的内容）；有校验错误的标红
  const rules = ui.rulesToForm(card)
  rules[0] = { ...rules[0], cooldown: '' }
  const dirty = renderRules(card, { rules, auth, errors: { 'rules.0.cooldown': '冷却时间要填不小于 0 的数字' } })
  assert.match(dirty, /<div class="mc-rule bad">.*?<span class="mc-pill">Webhook<\/span><span class="mc-sp"><\/span><span class="mc-sub mc-s12">无冷却<\/span><\/div><div class="mc-row"><span class="mc-tag">未保存<\/span><span class="mc-tag err">有未填好的内容<\/span>/)
  assert.equal(count(dirty, '待授权'), 0)

  const empty = renderRules(opsCard({ rules: [] }))
  assert.ok(empty.includes('<p class="mc-sub mc-s12 mc-p0">这张卡片没有告警规则。</p>'))
})

test('规则编辑器：展开比较条件 —— 字段候选、运算符、阈值、动作表单、测试与排序、冷却时间', () => {
  const card = opsCard()
  const html = renderRules(card, { open: 0 })
  assert.equal(count(html, '<div class="mc-rule edit">'), 1)
  assert.equal(count(html, '<div class="mc-rule">'), 2, '其余规则保持收起')
  assert.match(html, /<div class="mc-f"><span>条件<\/span><div class="mc-row wrap"><select class="mc-in w120" aria-label="条件类型"><option value="compare" selected="">比较数值<\/option><option value="changed">内容变化<\/option><option value="failures">连续失败<\/option><option value="sustained">持续满足<\/option><option value="group">多个条件<\/option><\/select><input class="mc-in mono mc-fld" type="text" list="mcx-rule-fields" placeholder="数据源.字段" aria-label="字段" value="main.size"\/>/)
  assert.match(html, /<select class="mc-in w96" aria-label="比较方式"><option value="gt" selected="">大于<\/option><option value="gte">不小于<\/option><option value="lt">小于<\/option><option value="lte">不大于<\/option><option value="eq">等于<\/option><option value="ne">不等于<\/option><option value="contains">包含<\/option><option value="notContains">不包含<\/option><option value="exists">有值<\/option><option value="missing">为空<\/option><\/select><input class="mc-in w96 mc-tn" type="text" aria-label="阈值" placeholder="阈值" value="50"\/>/)

  // 动作：编号、测试（已保存的才能点）、上移 / 下移 / 删除
  assert.equal(count(html, '<div class="mc-act">'), 2)
  assert.match(html, /<b class="mc-s12">动作 1<\/b><span class="mc-sp"><\/span><button class="mc-btn sm" type="button">测试<\/button><button class="mc-ibtn sm up" type="button" aria-label="上移" title="上移" disabled="">.*?<\/button><button class="mc-ibtn sm" type="button" aria-label="下移" title="下移">.*?<\/button><button class="mc-ibtn sm" type="button" aria-label="删除这个动作" title="删除这个动作">/)
  assert.match(html, /<b class="mc-s12">动作 2<\/b><span class="mc-sp"><\/span><button class="mc-btn sm" type="button">测试<\/button><button class="mc-ibtn sm up" type="button" aria-label="上移" title="上移">.*?<\/button><button class="mc-ibtn sm" type="button" aria-label="下移" title="下移" disabled="">/)
  assert.match(html, /<select class="mc-in" aria-label="动作">.*?<option value="notify" selected="">发通知<\/option>/)
  assert.ok(html.includes('<label class="mc-f"><span>通知标题</span><input class="mc-in" type="text" value="缓存过大"/></label>'))
  assert.match(html, /<select class="mc-in w96" aria-label="级别"><option value="info" selected="">一般<\/option><option value="ok">好消息<\/option><option value="warn">提醒<\/option><option value="err">异常<\/option><\/select>/)
  assert.ok(html.includes('<span class="mc-sw sm on" role="switch" aria-checked="true" aria-label="同时发系统桌面通知" tabindex="0"></span>'))
  assert.match(html, /<option value="webhook" selected="">Webhook<\/option>.*?保存后需要授权才会执行<\/p>/)
  assert.ok(html.includes('<input class="mc-in mono" type="text" inputMode="url" placeholder="https://" value="https://hooks.example.com/x"/>'))
  assert.match(html, /<select class="mc-in w96" aria-label="方法"><option value="POST" selected="">POST<\/option><option value="GET">GET<\/option>/)
  assert.ok(html.includes('<textarea class="mc-in mono mc-ta" placeholder="Content-Type: application/json"></textarea>'))
  assert.match(html, /添加动作<\/button><span class="mc-sp"><\/span><span class="mc-lbl">冷却时间<\/span><input class="mc-in w72 mc-tn" type="text" inputMode="decimal" aria-label="冷却时间" value="720"\/><span class="mc-sub mc-s12">分钟<\/span>/)
  assert.match(html, /<button class="mc-btn sm" type="button">删除规则<\/button><button class="mc-btn sm" type="button">收起<\/button><\/div><\/div>/)
  assert.equal(html.includes('保存后才能测试'), false)

  // 没保存的规则不能测试，并说明原因；校验错误标到对应的字段上
  const rules = ui.rulesToForm(card)
  rules[0] = { ...rules[0], when: { ...rules[0].when, value: '' }, actions: [{ ...rules[0].actions[0], title: '' }, { ...rules[0].actions[1], url: 'ftp://x' }], cooldown: '-1' }
  const bad = renderRules(card, { open: 0, rules, errors: { 'rules.0.when': '请填写阈值', 'rules.0.actions.0.title': '请填写通知标题', 'rules.0.actions.1.url': '地址要以 http:// 或 https:// 开头', 'rules.0.cooldown': '冷却时间要填不小于 0 的数字' } })
  assert.equal(count(bad, '<button class="mc-btn sm" type="button" disabled="" title="保存后才能测试">测试</button>'), 2)
  assert.ok(bad.includes('<span class="mc-sub mc-s12">保存后才能测试</span>'))
  assert.ok(bad.includes('aria-label="阈值" placeholder="阈值" aria-invalid="true" value=""/>'))
  for (const message of ['请填写阈值', '请填写通知标题', '地址要以 http:// 或 https:// 开头', '冷却时间要填不小于 0 的数字']) {
    assert.match(bad, new RegExp(`<small class="mc-ferr" role="alert"><svg.*?</svg>${message}</small>`), `就地提示：${message}`)
  }
  assert.ok(bad.includes('<input class="mc-in" type="text" aria-invalid="true" value=""/>'))
  assert.ok(bad.includes('aria-label="冷却时间" aria-invalid="true" value="-1"/>'))
})

test('规则编辑器：且 / 或组合、连续失败、持续满足、内容变化；深层嵌套只读并提示用「让 AI 修改」', () => {
  const card = opsCard()
  const group = renderRules(card, { open: 1 })
  assert.match(group, /<option value="group" selected="">多个条件<\/option><\/select><div class="mc-seg" role="radiogroup" aria-label="组合方式"><span role="radio" aria-checked="false" data-value="all" tabindex="-1">全部满足（且）<\/span><span class="on" role="radio" aria-checked="true" data-value="any" tabindex="0">任一满足（或）<\/span><\/div><\/div><div class="mc-conds">/)
  const inner = group.slice(group.indexOf('<div class="mc-conds">'))
  assert.equal(count(inner, 'aria-label="删除这个条件"'), 3)
  assert.deepEqual([...inner.matchAll(/<select class="mc-in w120" aria-label="条件类型">(.*?)<\/select>/g)].map(match => /<option value="(\w+)" selected="">/.exec(match[1])[1]), ['failures', 'sustained', 'changed'])
  assert.equal(/<select class="mc-in w120" aria-label="条件类型">[^/]*value="group"/.test(inner), false, '组合里面不能再放组合')
  // 连续 N 次失败：选数据源
  assert.match(inner, /<select class="mc-in w120" aria-label="数据源"><option value="main" selected="">main<\/option><option value="log">log<\/option><\/select><span class="mc-sub mc-s12">连续<\/span><input class="mc-in w48 mc-tn" type="text" inputMode="numeric" aria-label="次数" value="3"\/><span class="mc-sub mc-s12">次失败<\/span>/)
  // 持续满足 N 分钟：包着一个比较条件
  assert.match(inner, /aria-label="字段" value="main.size"\/><select class="mc-in w96" aria-label="比较方式">.*?<option value="gte" selected="">不小于<\/option>.*?<\/select><input class="mc-in w96 mc-tn" type="text" aria-label="阈值" placeholder="阈值" value="80"\/><span class="mc-sub mc-s12">持续<\/span><input class="mc-in w48 mc-tn" type="text" inputMode="decimal" aria-label="分钟数" value="10"\/><span class="mc-sub mc-s12">分钟<\/span>/)
  // 内容发生变化
  assert.match(inner, /aria-label="字段" value="log.tail"\/><span class="mc-sub mc-s12">发生变化<\/span>/)
  assert.match(inner, /<button class="mc-btn sm" type="button"><svg.*?<\/svg>添加条件<\/button>/)
  // 邮件动作的表单
  assert.match(group, /<option value="email" selected="">发送邮件<\/option>/)
  assert.ok(group.includes('<label class="mc-f"><span>收件人</span><input class="mc-in" type="text" placeholder="多个收件人用逗号分隔" value="ops@example.com"/><small class="mc-hintline">只能写死，或用 {{params.参数}} 引用卡片参数；不能引用数据源的数据</small></label>'), '收件人是授权的对象：就地说明不能引用数据源的数据')
  assert.ok(group.includes('<label class="mc-f"><span>正文</span><textarea class="mc-in mc-ta">请检查</textarea></label>'))

  // 组合里某一项有错：标在那一项下面
  const flagged = renderRules(card, { open: 1, errors: { 'rules.1.when.2': '请填写字段，写成「数据源.字段」' } })
  assert.match(flagged, /value="log.tail"\/>.*?<\/div><small class="mc-ferr" role="alert"><svg.*?<\/svg>请填写字段，写成「数据源.字段」<\/small>/)

  // 引用的数据源已经不在了：照样列出来，不悄悄换成别的
  const orphan = renderRules(opsCard({ rules: [{ id: 'r9', when: { failures: { source: 'gone', count: 2 } }, actions: [{ type: 'notify', title: 'x' }], cooldownMin: 1 }] }), { open: 0 })
  assert.match(orphan, /<select class="mc-in w120" aria-label="数据源"><option value="gone" selected="">gone<\/option><option value="main">main<\/option><option value="log">log<\/option><\/select>/)

  // 嵌套超过一层：只读展示
  const deep = renderRules(card, { open: 2 })
  assert.ok(deep.includes('<div class="mc-f"><span>条件</span><div class="mc-row wrap"><span class="mc-pill">main.size</span><span class="mc-pill">小于 1</span><span>或</span><span class="mc-pill">main.size</span><span class="mc-pill">发生变化</span><span>且</span><span class="mc-pill">main.size</span><span class="mc-pill">有值</span></div><p class="mc-sub mc-s12 mc-p0">这个条件的组合方式超出了表单能编辑的范围，这里只读；要改请用「让 AI 修改」。</p></div>'))
  const editing = deep.slice(deep.indexOf('<div class="mc-rule edit">'))
  assert.equal(editing.includes('aria-label="条件类型"'), false, '只读的条件不出类型下拉')
  assert.ok(editing.includes('aria-label="冷却时间" value="0"/>'), '动作与冷却时间照常可以改')
})

test('动作表单：十种类型各自的字段；需要授权的类型就地提示；内容只当纯文本', () => {
  const fields = (action, errors = {}) => renderToStaticMarkup(createElement(ui.ActionFields, { form: ui.actionToForm(action), onChange: noop, errors, prefix: 'click', label: '点击卡片时' }))
  const detail = fields({ type: 'detail' })
  assert.equal(count(detail, '<option '), 10)
  assert.equal(detail.includes('<input'), false, '打开详情没有要填的')
  assert.equal(detail.includes('引用卡片的数据'), false)

  const link = fields({ type: 'link', url: 'https://example.com/"><script>alert(1)</script>', target: 'sidebar' })
  assert.ok(link.includes('value="https://example.com/&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'))
  assert.match(link, /<span class="mc-lbl">打开位置<\/span><div class="mc-seg" role="radiogroup" aria-label="打开位置"><span role="radio" aria-checked="false" data-value="browser" tabindex="-1">系统浏览器<\/span><span class="on" role="radio" aria-checked="true" data-value="sidebar" tabindex="0">DSH 右侧栏<\/span><\/div>/)
  assert.equal(link.includes('保存后需要授权才会执行'), false)
  assert.ok(link.includes('引用卡片的数据</p>'))

  assert.ok(fields({ type: 'session', prompt: '看看' }).includes('<span>提示词</span>'))
  const notify = fields({ type: 'notify', title: 't', desktop: false }, { 'click.title': '请填写通知标题' })
  assert.ok(notify.includes('<span class="mc-sw sm" role="switch" aria-checked="false" aria-label="同时发系统桌面通知" tabindex="0"></span>'))
  assert.ok(notify.includes('aria-invalid="true"'))
  assert.equal(notify.includes('保存后需要授权才会执行'), false)

  for (const action of [{ type: 'webhook', url: 'https://x' }, { type: 'email', to: 'a@x.com' }, { type: 'command', command: 'ls' }]) {
    assert.match(fields(action), /<p class="mc-sub mc-s12 mc-p0 mc-row"><svg.*?<\/svg>保存后需要授权才会执行<\/p>/, `${action.type} 需要授权`)
  }
  const command = fields({ type: 'command', command: 'echo "</textarea><b>x</b>"', cwd: 'D:\\repo', timeoutMs: 1500 }, { 'click.timeoutSec': '超时要填大于 0 的数字', 'click.type': '动作类型不对' })
  assert.ok(command.includes('<textarea class="mc-in mono mc-ta">echo &quot;&lt;/textarea&gt;&lt;b&gt;x&lt;/b&gt;&quot;</textarea>'))
  assert.ok(command.includes('<span>工作目录（可不填）</span><input class="mc-in mono" type="text" value="D:\\repo"/>'))
  assert.ok(command.includes('aria-label="超时（秒）" aria-invalid="true" value="1.5"/>'))
  assert.equal(count(command, 'mc-ferr'), 2, '动作类型上的错误显示在类型下拉下面')

  // 字段下方的提示按宿主的实际规则分开写，不笼统地说「可以引用数据」
  const trusted = '<small class="mc-hintline">只能写死，或用 {{params.参数}} 引用卡片参数；不能引用数据源的数据</small>'
  assert.equal(count(command, trusted), 2, '命令与工作目录：只能写死或引用参数')
  assert.ok(command.includes('</textarea><small class="mc-hintline">只能写死'), '提示紧跟在命令输入框下面')
  assert.ok(command.includes('<span class="mc-lbl">把卡片数据从标准输入传给命令</span><span class="mc-sp"></span><span class="mc-sw sm" role="switch" aria-checked="false" aria-label="把卡片数据从标准输入传给命令" tabindex="0"></span></div><p class="mc-sub mc-s12 mc-p0">命令和工作目录只能写死或引用参数 {{params.x}}。卡片数据缺省不传给命令；'), '命令动作：数据缺省不传，开关下面另有一句说明')
  assert.equal(/MCX_|环境变量/.test(command), false, '宿主不再通过环境变量传数据，提示里不留变量名')
  assert.equal(command.includes('{{数据源.字段}}'), false, '命令动作没有哪个字段能引用数据源的数据，不出现那句提示')
  const hook = fields({ type: 'webhook', url: 'https://hooks.example.com/{{main.id}}' })
  assert.ok(hook.includes('<span>Webhook 地址</span><input class="mc-in mono" type="text" inputMode="url" placeholder="https://" value="https://hooks.example.com/{{main.id}}"/><small class="mc-hintline">协议、主机和端口必须写死或来自参数；{{数据源.字段}} 与密钥只能出现在路径和查询串里</small>'))
  assert.ok(hook.includes('<p class="mc-sub mc-s12 mc-p0">其余字段可以用 {{数据源.字段}}、{{params.参数}} 引用卡片的数据</p>'), '请求头与请求体照常可以引用数据')
  assert.equal(hook.includes(trusted), false)
  const mail = fields({ type: 'email', to: 'a@x.com' })
  assert.equal(count(mail, trusted), 1, '邮件只有收件人受限')
  assert.ok(mail.includes('<p class="mc-sub mc-s12 mc-p0">其余字段可以用 {{数据源.字段}}、{{params.参数}} 引用卡片的数据</p>'))
  for (const html of [link, notify, fields({ type: 'session', prompt: '看看' })]) {
    assert.ok(html.includes('<p class="mc-sub mc-s12 mc-p0">可以用 {{数据源.字段}}、{{params.参数}} 引用卡片的数据</p>'), '其余动作保持原来的提示')
    assert.equal(html.includes('mc-hintline'), false)
  }

  // 规格比页面新：不认识的类型列在下拉里，不丢
  const future = fields({ type: 'sms', to: '10086' })
  assert.ok(future.includes('<option value="sms" selected="">sms</option>'))
  assert.equal(count(future, '<option '), 11)
})
