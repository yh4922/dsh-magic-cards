/*
 * @Description: 看板渲染测试：用 react-dom/server 把看板与各组件渲染成字符串，检查文字、类名、状态与容错（不走网络）
 * @Author: Yohann
 * @Date: 2026-12-24 17:05:00
 * @FilePath: /test/client-render.test.js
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
import { WIDGET_TYPES } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 产物放在 node_modules 里：既不进版本库，又能从这里解析到 react
const outDir = path.join(root, 'node_modules', '.cache', 'mcx-test')
const outfile = path.join(outDir, `render-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-24T14:00:00+08:00')

// 文案兜底字典按浏览器语言选；Node 也有 navigator，固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

/** 把 JSX 源码打成 Node 可以直接 import 的模块（React 仍从 node_modules 取，不打进去） */
const ENTRY = `
export { Board, BoardView, describeError } from './src/client/board/Board.jsx'
export { Card } from './src/client/board/Card.jsx'
export { renderChildren } from './src/client/board/model.js'
export { ErrorBoundary, errorMessage } from './src/client/ErrorBoundary.jsx'
export { Icon, ICON_NAMES, hasIcon } from './src/client/icons.jsx'
export { createBoardStore } from './src/client/store.js'
export { WIDGETS, resolveWidget } from './src/client/widgets/registry.js'
`

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'js', sourcefile: 'render-entry.js' },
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

/** 按宿主本里程碑的口径算运行时信息：static 数据源的 config.value 即数据 */
function entryOf (card, runtime = {}) {
  const data = {}
  const status = {}
  for (const source of card.sources ?? []) {
    data[source.id] = source.config?.value ?? null
    status[source.id] = { ok: true, at: new Date(NOW).toISOString() }
  }
  return { card, runtime: { data, status, history: {}, pendingAuth: [], ...runtime } }
}

const sampleEntries = () => sampleCards({ now: NOW }).map(card => entryOf(card))

/** 渲染看板 */
function renderBoard (initial) {
  const store = ui.createBoardStore({ initial, api: { listCards: async () => ({ list: [] }), createCard: async () => ({}) } })
  return renderToStaticMarkup(createElement(ui.BoardView, { store }))
}

/** 渲染单个组件 */
function renderWidget (item, ctx = { history: {} }) {
  return renderToStaticMarkup(createElement(ui.resolveWidget(item.type), { item, ctx }))
}

/** 渲染一张卡片（规格只写关心的字段） */
function renderCard (card, runtime) {
  const full = { id: 'c_test', title: '测试卡片', showTitle: true, icon: null, tags: [], skin: 'plain', color: 'c1', sources: [], params: { schema: [], values: {} }, view: { type: 'stack', children: [] }, ...card }
  return renderToStaticMarkup(createElement(ui.Card, { entry: entryOf(full, runtime), layout: { x: 1, y: 1, w: 3, h: 2 } }))
}

/** 取出每张卡片的 HTML 片段 */
function articles (html) {
  return html.split('<article').slice(1).map(part => `<article${part.split('</article>')[0]}</article>`)
}

/** 渲染结果里不应出现的东西：没取到值的占位、被当成 HTML 的内容 */
function assertClean (html) {
  for (const word of ['undefined', 'NaN', '[object Object]', 'dangerouslySetInnerHTML', '{{']) {
    assert.equal(html.includes(word), false, `渲染结果里不应出现 ${word}`)
  }
}

test('看板：示例数据渲染出工具栏、筛选计数与全部可见卡片', () => {
  const html = renderBoard({ status: 'ready', list: sampleEntries() })
  assertClean(html)
  assert.ok(html.includes('<h1 class="mc-title">魔法卡片</h1>'))
  assert.ok(html.includes('11 张卡片 · 2 张已隐藏'))
  for (const chip of ['全部<b>11</b>', '监控<b>5</b>', '资讯<b>2</b>', '工作<b>3</b>', '已隐藏<b>2</b>']) {
    assert.ok(html.includes(chip), `筛选栏应包含 ${chip}`)
  }
  assert.ok(html.indexOf('监控<b>') < html.indexOf('资讯<b>') && html.indexOf('资讯<b>') < html.indexOf('工作<b>'), '标签顺序与设计稿一致')
  assert.match(html, /<button class="mc-chip on"[^>]*aria-pressed="true"[^>]*>全部/)
  const head = html.slice(html.indexOf('<header'), html.indexOf('</header>'))
  assert.match(head, /<button class="mc-ibtn" type="button" aria-pressed="false" title="锁定布局" aria-label="锁定布局">/, '锁定布局是开关，默认未锁定')
  assert.match(head, /<button class="mc-ibtn bell" type="button" title="通知" aria-label="通知" aria-haspopup="dialog" aria-expanded="false"><svg[^>]*>.*?<\/svg><\/button>/, '没有未读时铃铛上不带数字')
  assert.match(head, /<button class="mc-ibtn" type="button" title="导出整个看板为 JSON" aria-label="导出整个看板为 JSON">/)
  assert.match(head, /<button class="mc-btn" type="button"><svg.*?<\/svg>一键排版<\/button>/, '一键排版可用')
  assert.match(head, /<button class="mc-btn pri" type="button"><svg.*?<\/svg>新建卡片<\/button>/)
  assert.equal(head.includes('disabled=""'), false, '工具栏里没有禁用的按钮')
  assert.ok(html.includes('<span class="mc-vline"></span><span class="mc-live off" role="status">实时更新未连接</span></nav>'), '筛选栏右侧显示实时连接状态')

  const cards = articles(html)
  assert.equal(cards.length, 11)
  for (const title of ['CPU 使用率', '内存', '网络流量', '服务可用性', '前端周刊', '显示器到手价', '仓库动态摘要', '清理构建缓存', '本周会话']) {
    assert.ok(html.includes(`<strong>${title}</strong>`), `应渲染标题「${title}」`)
  }
  assert.equal(html.includes('美元兑人民币'), false, '已隐藏的卡片不在「全部」里')
  assert.ok(html.includes('<section class="mc-grid" style="--mc-cols:12;--mc-row:78px;--mc-gap:12px" aria-label="卡片">'), '网格的列数、行高、间距由内联变量给出')
  assert.ok(html.includes('--x:8;--y:3;--w:3;--h:3;--k:var(--mc-c3)'), '按 layout 定位并带主题色')
  for (const card of cards) {
    assert.match(card, /^<article class="[^"]*" style="[^"]*"( aria-label="[^"]*")? data-card-id="c_[a-z0-9]{8}" tabindex="0">/, '卡片带 id 并且可以用键盘聚焦')
    assert.ok(card.includes('aria-haspopup="menu" aria-expanded="false"'), '「更多」按钮标明会弹出菜单')
  }
})

test('看板：锁定布局、连接状态、软上限与筛选视图下的工具栏', () => {
  const locked = renderBoard({ status: 'ready', list: sampleEntries(), locked: true, live: { status: 'connected', clientId: 'c1', clockOffset: 0 } })
  assert.match(locked, /<button class="mc-ibtn on" type="button" aria-pressed="true" title="解除布局锁定" aria-label="锁定布局">/)
  assert.match(locked, /<button class="mc-btn" type="button" disabled="" title="布局已锁定，解除后才能排版" aria-describedby="mcx-arrange-why"><svg.*?<\/svg>一键排版<\/button><span id="mcx-arrange-why" class="mc-vh">布局已锁定，解除后才能排版<\/span>/, '锁定后不能一键排版，并说明原因')
  assert.ok(locked.includes('<section class="mc-grid is-locked"'), '锁定后网格带标记，样式据此隐藏缩放手柄')
  assert.ok(locked.includes('<span class="mc-live" role="status">实时更新中</span>'))

  for (const [status, text, tone] of [['connecting', '正在连接…', 'wait'], ['reconnecting', '连接已断开，正在重连…', 'wait'], ['offline', '实时更新未连接', 'off'], ['idle', '实时更新未连接', 'off']]) {
    const html = renderBoard({ status: 'ready', list: sampleEntries(), live: { status, clientId: null, clockOffset: 0 } })
    assert.ok(html.includes(`<span class="mc-live ${tone}" role="status">${text}</span>`), `连接状态 ${status}`)
  }

  const tagged = renderBoard({ status: 'ready', list: sampleEntries(), filter: { kind: 'tag', tag: '资讯' } })
  assert.match(tagged, /<button class="mc-btn" type="button" disabled="" title="筛选视图下不能调整位置，请回到「全部」" aria-describedby="mcx-arrange-why"><svg.*?<\/svg>一键排版<\/button><span id="mcx-arrange-why" class="mc-vh">筛选视图下不能调整位置，请回到「全部」<\/span>/, '临时视图下不能一键排版：置灰的同时给出原因（悬停提示与无障碍描述）')
  for (const view of [{ filter: { kind: 'hidden', tag: null } }, { project: { kind: 'none', id: null } }]) {
    assert.ok(renderBoard({ status: 'ready', list: sampleEntries(), ...view }).includes('<span id="mcx-arrange-why" class="mc-vh">筛选视图下不能调整位置，请回到「全部」</span>'), '已隐藏、按项目筛选同样说明')
  }
  // 可以排版时、以及根本没有卡片可排时，都不挂原因
  const free = renderBoard({ status: 'ready', list: sampleEntries() })
  assert.match(free, /<button class="mc-btn" type="button"><svg.*?<\/svg>一键排版<\/button>/)
  assert.equal(free.includes('mcx-arrange-why'), false)
  assert.equal(renderBoard({ status: 'ready', list: [], locked: true }).includes('mcx-arrange-why'), false)

  const loading = renderBoard({ status: 'loading' })
  const head = loading.slice(loading.indexOf('<header'), loading.indexOf('</header>'))
  assert.equal(head.split('disabled=""').length - 1, 4, '还没有数据时工具栏的按钮都不可用，只有通知与卡片列表无关、照常能打开')
  assert.equal(/<button class="mc-ibtn bell"[^>]*disabled/.test(head), false)

  const many = renderBoard({ status: 'ready', list: sampleEntries(), softLimit: 12 })
  assert.ok(many.includes('<span class="mc-tag warn" role="status">卡片超过 12 张，可能影响性能</span>'), '13 张卡片超过了软上限 12')
  assert.equal(renderBoard({ status: 'ready', list: sampleEntries(), softLimit: 13 }).includes('可能影响性能'), false, '刚好等于上限不提示')
})

test('看板：四种外观的类名与底色变量', () => {
  const cards = articles(renderBoard({ status: 'ready', list: sampleEntries() }))
  const find = label => cards.find(card => card.includes(`aria-label="${label}"`))
  assert.match(find('CPU 使用率'), /^<article class="mc-card" style="[^"]*--k:var\(--mc-c1\)"/)
  assert.match(find('仓库动态摘要'), /^<article class="mc-card sk-tint" style="[^"]*--sk:var\(--mc-c5\)"/)
  assert.match(find('元旦发版'), /^<article class="mc-card sk-solid no-h" style="[^"]*--sk:var\(--mc-s1\)"/)
  assert.match(find('相册'), /^<article class="mc-card sk-image no-h"/)
  assert.equal(find('仓库动态摘要').includes('--k:'), false, '浅色底的图表色由样式表从 --sk 推出')
  assert.equal(find('元旦发版').includes('--k:'), false)
  assert.equal(cards.filter(card => !/^<article class="[^"]*sk-/.test(card)).length, 7, '其余 7 张是默认外观')
})

test('看板：隐藏标题的卡片没有标题栏，但仍有「更多」按钮与缩放手柄', () => {
  const cards = articles(renderBoard({ status: 'ready', list: sampleEntries() }))
  const noHead = cards.filter(card => card.includes('no-h'))
  assert.equal(noHead.length, 2)
  for (const card of noHead) {
    assert.equal(card.includes('mc-ch'), false, '不应渲染标题栏')
    assert.equal(card.includes('<strong>'), false)
    assert.equal(card.includes('mc-meta'), false)
    assert.ok(card.includes('mc-more'))
    assert.ok(card.includes('mc-grip'))
  }
  const withHead = cards.filter(card => !card.includes('no-h'))
  assert.equal(withHead.length, 9)
  for (const card of withHead) assert.ok(card.includes('<div class="mc-ch">'))
})

test('看板：示例卡片的内容与设计稿一致', () => {
  const cards = articles(renderBoard({ status: 'ready', list: sampleEntries() }))
  const find = label => cards.find(card => card.includes(`aria-label="${label}"`))

  const cpu = find('CPU 使用率')
  assert.ok(cpu.includes('<div class="mc-big">37<small>%</small><span class="mc-aside">16 核 · 61 ℃</span></div>'), '模板从 static 数据源取值')
  assert.match(cpu, /<svg class="mc-spark" viewBox="0 0 200 52" preserveAspectRatio="none" aria-hidden="true"><polygon class="ar" points="[\d., ]+"><\/polygon><polyline class="ln" points="[\d., ]+"><\/polyline><\/svg>/)
  assert.ok(cpu.includes('mc-pin'), '置顶标记')
  assert.ok(cpu.includes('aria-label="已置顶"'))
  assert.match(cpu, /<span class="mc-meta swap">.+<\/span>/, 'static 数据源有更新时间')

  const ram = find('内存')
  assert.ok(ram.includes('stroke-dasharray="58.8 163.4"'))
  assert.ok(ram.includes('<span class="mc-tn">36%</span>'))
  assert.ok(ram.includes('<div class="mc-big mid">11.6<small>/ 32 GB</small></div>'))
  assert.ok(ram.includes('<div class="mc-lg" style="--k:var(--mc-c6)">DSH<b>1.8 GB</b></div>'))

  const net = find('网络流量')
  assert.ok(net.includes('<span class="mc-lg" style="--k:var(--mc-c2)">下载</span><b>2.4<small>MB/s</small></b>'))
  assert.equal(net.split('<polyline').length - 1, 2, '两条序列')
  assert.equal(net.split('<polygon').length - 1, 1, '只给第一条填充')

  const release = find('元旦发版')
  assert.ok(release.includes('<span class="mc-kicker">距元旦发版 · 1 月 1 日 周五</span>'))
  assert.match(release, /<div class="mc-big" role="timer">.*<small>(天|小时|分|秒)<\/small>.*<\/div>/)
  assert.ok(release.includes('<span>迭代第 21 天</span><span>共 28 天</span>'))
  assert.ok(release.includes('<i style="width:73%"></i>'))

  const service = find('服务可用性')
  assert.ok(service.startsWith('<article class="mc-card is-alert"'), '有异常项时边框提示')
  assert.ok(service.includes('<span class="mc-tag err">1 项异常</span>'))
  assert.equal(service.split('<div class="mc-li">').length - 1, 5)
  assert.ok(service.includes('<i class="mc-st err"></i><span class="nm">构建机</span>'))
  assert.ok(service.includes('<span class="v mc-err">超时</span>'))
  assert.equal(service.split('<i class="bad">').length - 1, 3, '构建机最近 3 次检查失败')
  assert.equal(service.split('<span class="mc-ticks"').length - 1, 5)
  assert.ok(service.includes('4 / 5 正常 · 每 60 秒检查'))

  const feed = find('前端周刊')
  assert.equal(feed.split('<div class="mc-fi new">').length - 1, 2)
  assert.equal(feed.split('<div class="mc-fi read">').length - 1, 1)

  const price = find('显示器到手价')
  assert.ok(price.includes('<small>¥</small>2,899<span class="mc-tag ok">↓ ¥200</span>'))
  assert.match(price, /<path class="gd" d="M0 12H280M0 42H280M0 72H280"><\/path><path class="ar" d="M0 12H[\d.HV ]+V84H0Z"><\/path><path class="ln" d="M0 12H[\d.HV ]+"><\/path>/)
  assert.ok(price.includes('V72'), '最后一天降到最低价')

  const album = find('相册')
  assert.match(album, /<img class="mc-photo mc-fade" src="data:image\/svg\+xml,[^"]+" alt="湖面与远山的渐变占位图" referrerPolicy="no-referrer" decoding="async" loading="lazy" draggable="false"\/>/)
  assert.ok(album.includes('<div class="mc-cap"><b>周末出游</b><span class="mc-tn">第 3 张，共 12 张</span><div class="mc-dots" aria-hidden="true"><i></i><i></i><i class="on"></i><i></i><i></i></div></div>'))
  assert.equal(album.includes('mc-cb'), false, '图片铺满卡片，没有内容区')

  const digest = find('仓库动态摘要')
  assert.ok(digest.includes('<ul class="mc-ul"><li><strong>dsh-workspace</strong> 新增 3 个问题'))
  assert.equal(digest.split('<li>').length - 1, 3)

  const cache = find('清理构建缓存')
  assert.ok(cache.includes('<div class="mc-code"><span class="clamp">Remove-Item &#x27;D:\\build\\.cache&#x27; -Recurse -Force</span></div>'))
  assert.match(cache, /<button class="mc-btn sm" type="button" data-act="widget" data-index="\d+">查看并授权<\/button>/, '按钮带着它在规格里的位置，点击由网格统一处理')
  assert.ok(cache.includes('每天 03:00'))

  const chat = find('本周会话')
  assert.ok(chat.includes('46<span class="mc-tag ok">较上周 +9</span>'))
  assert.ok(chat.includes('<div><i style="--v:67%"></i>一</div><div><i style="--v:50%"></i>二</div><div><i style="--v:78%"></i>三</div><div class="now"><i style="--v:61%"></i>四</div><div class="nil"><i></i>五</div>'))
})

test('看板：「已隐藏」视图显示暂停的卡片与说明', () => {
  const html = renderBoard({ status: 'ready', list: sampleEntries(), filter: { kind: 'hidden', tag: null } })
  assertClean(html)
  const cards = articles(html)
  assert.equal(cards.length, 2)
  assert.match(cards[0], /^<article class="mc-card is-off" style="--x:1;--y:1;--w:3;--h:2;/)
  assert.match(cards[1], /^<article class="mc-card is-off" style="--x:4;--y:1;--w:3;--h:2;/)
  for (const card of cards) {
    assert.ok(card.includes('<span class="mc-tag">已暂停</span>'))
    assert.match(card, /停在 \d\d-\d\d \d\d:\d\d/)
    assert.ok(card.includes('<button class="mc-btn sm" type="button" data-act="restore">恢复显示</button>'), '恢复显示可以点')
    assert.equal(card.includes('mc-more'), false)
    assert.equal(card.includes('mc-grip'), false, '已隐藏的卡片不能缩放')
  }
  assert.ok(cards[0].includes('美元兑人民币') && cards[0].includes('7.0486'))
  assert.ok(cards[1].includes('412<small>GB 可用</small>') && cards[1].includes('width:56%'))
  assert.ok(html.includes('<p class="mc-hint" style="--y:3">隐藏的卡片不会刷新，也不会触发告警规则；恢复显示后按原计划继续。</p>'))
  assert.match(html, /<button class="mc-chip on"[^>]*aria-pressed="true"[^>]*><svg.*?<\/svg>已隐藏/)
  assert.ok(html.includes('aria-label="已隐藏的卡片"'))
  assert.equal(html.includes('CPU 使用率'), false)
})

test('看板：按标签筛选时只显示该标签的卡片并紧凑排布', () => {
  const html = renderBoard({ status: 'ready', list: sampleEntries(), filter: { kind: 'tag', tag: '资讯' } })
  const cards = articles(html)
  assert.equal(cards.length, 2)
  assert.ok(cards[0].includes('前端周刊') && cards[0].includes('--x:1;--y:1;--w:3;--h:3'))
  assert.ok(cards[1].includes('仓库动态摘要') && cards[1].includes('--x:4;--y:1;--w:6;--h:2'))
  assert.match(html, /<button class="mc-chip on"[^>]*>资讯<b>2<\/b>/)
})

test('看板：加载中、出错（404 / 网络）与空看板', () => {
  const loading = renderBoard({ status: 'loading' })
  assert.ok(loading.includes('正在读取卡片…') && loading.includes('mc-loadbar'))
  assert.equal(loading.includes('mc-filters'), false)
  assert.equal(loading.includes('张卡片'), false, '没有数据时不显示数量')
  assert.ok(renderBoard({}).includes('正在读取卡片…'), '尚未开始加载时也显示加载中')

  const notFound = renderBoard({ status: 'error', error: { message: 'HTTP 404', kind: 'http', status: 404, code: null } })
  assert.ok(notFound.includes('卡片读取失败'))
  assert.ok(notFound.includes('服务暂时不可用，请稍后重试；一直这样的话，重新加载插件后再试。'))
  assert.equal(/404|接口|宿主/.test(notFound), false, '不对用户说「接口（404）」「宿主」这类内部说法')
  assert.match(notFound, /<button class="mc-btn" type="button">.*?重试<\/button>/)
  assert.ok(notFound.includes('role="alert"'))

  const offline = renderBoard({ status: 'error', error: { message: 'Failed to fetch', kind: 'network', status: 0, code: null } })
  assert.ok(offline.includes('无法连接到 DSH：Failed to fetch'))
  assert.ok(offline.includes('重试'))

  const empty = renderBoard({ status: 'ready', list: [] })
  assert.ok(empty.includes('还没有卡片'))
  assert.match(empty, /<div class="mc-row"><button class="mc-btn pri" type="button"><svg.*?<\/svg>新建卡片<\/button><button class="mc-btn" type="button">填充示例卡片<\/button><\/div>/, '空看板的主按钮是「新建卡片」，「填充示例卡片」是次要按钮')
  assert.ok(empty.includes('0 张卡片 · 0 张已隐藏'))
  assert.equal(empty.includes('mc-filters'), false)

  const seeding = renderBoard({ status: 'ready', list: [], seed: { status: 'running', done: 3, total: 13, error: null } })
  assert.ok(seeding.includes('正在写入示例卡片 3 / 13…'))
  assert.match(seeding, /<div class="mc-row"><button class="mc-btn pri" type="button" disabled="">.*?新建卡片<\/button><button class="mc-btn" type="button" disabled="">填充示例卡片<\/button>/, '写入示例期间两个按钮都不可用')

  const seedFailed = renderBoard({ status: 'ready', list: [], seed: { status: 'error', done: 0, total: 13, error: { message: 'HTTP 404', kind: 'http', status: 404, code: null } } })
  assert.ok(seedFailed.includes('示例卡片写入中断（已写入 0 / 13）：服务暂时不可用，请稍后重试'))

  const stale = renderBoard({ status: 'ready', list: sampleEntries(), error: { message: 'Failed to fetch', kind: 'network', status: 0, code: null } })
  assert.ok(stale.includes('卡片读取失败：无法连接到 DSH：Failed to fetch'), '刷新失败时保留看板并提示')
  assert.equal(articles(stale).length, 11)

  const many = renderBoard({ status: 'ready', list: sampleEntries(), softLimit: 5 })
  assert.ok(many.includes('卡片超过 5 张，可能影响性能'))
})

test('卡片：置顶、项目标记、待授权、AI 刷新、图标与数据源失败', () => {
  const pending = renderCard({ title: '清理构建缓存', icon: 'term', pinned: true, projectId: 'ws_1' }, { pendingAuth: [{ kind: 'command', where: 'onClick', value: 'x' }] })
  assert.match(pending, /^<article class="mc-card is-pending"/)
  assert.ok(pending.includes('<button class="mc-tag warn mc-tagbtn" type="button" data-act="auth" title="查看并授权">待授权</button>'), '待授权标签就是打开授权确认的入口')
  assert.ok(pending.includes('mc-pin') && pending.includes('mc-proj') && pending.includes('aria-label="已关联项目"'))
  assert.equal(pending.includes('mc-meta'), false, '待授权时右侧显示标记而不是更新时间')
  assert.match(pending, /<div class="mc-ch"><svg class="mc-i s14" viewBox="0 0 24 24" aria-hidden="true"><rect /)
  // 设计稿：待授权卡片的底部另有一个明确的「查看并授权」按钮，标题栏上的标签只是状态标记
  const askRow = '<div class="mc-row mc-ask-auth"><span class="mc-sp"></span><button class="mc-btn sm" type="button" data-act="auth">查看并授权</button></div>'
  assert.ok(pending.includes(`</div>${askRow}<button class="mc-ibtn sm mc-more"`), '按钮在内容之后、卡片底部')
  assert.equal(pending.split('data-act="auth"').length - 1, 2, '标签与按钮各一个入口')
  // 不显示标题栏的卡片也要看得出待授权：标签浮在卡片角上；隐藏的卡片不提示
  const bare = renderCard({ title: '清理构建缓存', showTitle: false }, { pendingAuth: [{ kind: 'command', where: 'onClick', value: 'x' }] })
  assert.match(bare, /^<article class="mc-card no-h is-pending"[^>]*><div class="mc-pend"><button class="mc-tag warn mc-tagbtn" type="button" data-act="auth" title="查看并授权">待授权<\/button><\/div>/, '标签单独占一行放在内容上面，不盖住内容')
  assert.ok(bare.includes(askRow), '无标题卡片同样有「查看并授权」按钮')
  const withBody = renderCard({ title: '清理构建缓存', view: { type: 'stack', children: [{ type: 'caption', text: '每天 03:00' }] } }, { pendingAuth: [{ kind: 'command', where: 'onClick', value: 'x' }] })
  assert.ok(withBody.includes(`<div class="mc-cb"><div class="mc-cf"><span class="mc-ell">每天 03:00</span></div></div>${askRow}`), '有内容时排在内容区下面')
  // 等着授权的数据源还没运行过：不算「异常」，不会同时挂一个红色的异常数
  const waiting = renderCard({ title: '清理构建缓存' }, { status: { main: { ok: false, pending: true, error: '待授权' } }, pendingAuth: [{ kind: 'command', where: 'sources.main', value: 'x' }] })
  assert.equal(waiting.includes('项异常'), false)
  assert.equal(waiting.includes('is-alert'), false)
  const off = renderCard({ title: '清理构建缓存', showTitle: false, hidden: true }, { pendingAuth: [{ kind: 'command', where: 'onClick', value: 'x' }] })
  assert.equal(off.includes('mc-pend') || off.includes('mc-ask-auth'), false)
  assert.equal(renderCard({ title: '普通卡片', showTitle: false }).includes('待授权'), false)
  assert.equal(renderCard({ title: '普通卡片' }).includes('查看并授权'), false, '没有待授权内容时没有这个按钮')

  const plain = renderCard({ title: '没有图标' })
  assert.match(plain, /<div class="mc-ch"><strong>没有图标<\/strong><span class="mc-sp"><\/span><\/div>/)
  assert.equal(plain.includes('mc-cb'), false)

  const ai = renderCard({ sources: [{ id: 'main', type: 'ai', config: {} }] })
  assert.ok(ai.includes('<span class="mc-tag acc">AI 刷新</span>'))

  const failing = renderCard({}, { status: { main: { ok: false, at: new Date(NOW).toISOString(), error: 'timeout' } } })
  assert.match(failing, /^<article class="mc-card is-alert"/)
  assert.ok(failing.includes('1 项异常'))

  const odd = renderCard({ icon: '不存在的图标', skin: 'neon', color: 'c9' })
  assert.match(odd, /^<article class="mc-card" style="[^"]*--k:var\(--mc-c1\)"/, '非法外观与颜色回到默认')
  assert.ok(odd.includes('<svg class="mc-i s14"'), '不认识的图标名用兜底图标')
})

test('卡片：缺密钥时显示「待填密钥」标签（与「待授权」同级），不变红；刷新中带忙碌标记', () => {
  const sources = [{ id: 'main', type: 'http', config: { url: 'https://api.example.com', headers: { authorization: 'Bearer {{secret.token}}' } } }]
  const needs = { status: { main: { ok: false, needsSecret: 'token', error: '密钥「比价接口令牌」未设置' } }, secrets: { token: false } }
  const tag = '<button class="mc-tag warn mc-tagbtn" type="button" data-act="secret" data-key="token" title="密钥「比价接口令牌」未设置">待填密钥</button>'
  const card = renderCard({ title: '显示器到手价', sources }, needs)
  assert.match(card, /^<article class="mc-card" /, '缺密钥不是异常：没有红框')
  assert.ok(card.includes(`<span class="mc-sp"></span>${tag}</div>`), '标签在标题栏右侧，带着要填的参数键，悬停是原因')
  assert.equal(card.includes('项异常') || card.includes('is-alert') || card.includes('mc-meta'), false, '不挂异常数，更新时间的位置让给标签')
  // 没有标题栏：和待授权一样单独占一行；两种状态都有时并排
  const bare = renderCard({ title: '显示器到手价', showTitle: false, sources }, needs)
  assert.ok(bare.includes(`<div class="mc-pend">${tag}</div>`))
  const both = renderCard({ title: '显示器到手价', showTitle: false, sources }, { ...needs, pendingAuth: [{ kind: 'command', where: 'onClick', value: 'x' }] })
  assert.ok(both.includes(`<div class="mc-pend"><button class="mc-tag warn mc-tagbtn" type="button" data-act="auth" title="查看并授权">待授权</button>${tag}</div>`))
  // 宿主没给原因时悬停说怎么办；隐藏的卡片、密钥已经填好的卡片不提示
  assert.ok(renderCard({ sources }, { status: { main: { ok: false, needsSecret: 'token' } } }).includes('title="去卡片设置里填写密钥">待填密钥</button>'))
  assert.equal(renderCard({ sources, hidden: true }, needs).includes('待填密钥'), false)
  assert.equal(renderCard({ sources }, { ...needs, secrets: { token: true } }).includes('待填密钥'), false, '密钥填好后标签随之消失')
  assert.equal(renderCard({ sources }, { status: { main: { ok: true, at: new Date(NOW).toISOString() } }, secrets: { token: true } }).includes('待填密钥'), false)

  // 「立即刷新」进行中：卡片带 data-busy（与动作执行期间的忙碌样式是同一条规则），视口外的外壳也带
  const full = { id: 'c_test', title: '测试卡片', showTitle: true, icon: null, tags: [], skin: 'plain', color: 'c1', sources: [], params: { schema: [], values: {} }, view: { type: 'stack', children: [] } }
  const render = props => renderToStaticMarkup(createElement(ui.Card, { entry: entryOf(full), layout: { x: 1, y: 1, w: 3, h: 2 }, ...props }))
  assert.match(render({ busy: true }), /^<article class="mc-card"[^>]* tabindex="0" data-busy="" aria-busy="true">/)
  assert.match(render({ busy: true, inView: false }), /^<article class="mc-card is-idle"[^>]* data-busy="" aria-busy="true"><\/article>$/)
  assert.equal(render({}).includes('data-busy'), false)
  assert.equal(render({ busy: false }).includes('aria-busy'), false)
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [entryOf(full)] }, api: { listCards: async () => ({ list: [] }), createCard: async () => ({}) }, storage: null })
  store.setBusy('c_test', true)
  assert.ok(renderToStaticMarkup(createElement(ui.BoardView, { store })).includes('data-busy=""'), '看板里的卡片按仓库里的刷新标记渲染')
  store.setBusy('c_test', false)
  assert.equal(renderToStaticMarkup(createElement(ui.BoardView, { store })).includes('data-busy'), false)
})

/** oklch 颜色与白色的 WCAG 对比度（OKLab → 线性 sRGB → 相对亮度） */
function contrastWithWhite ([l, c, h]) {
  const a = c * Math.cos(h * Math.PI / 180)
  const b = c * Math.sin(h * Math.PI / 180)
  const lms = [l + 0.3963377774 * a + 0.2158037573 * b, l - 0.1055613458 * a - 0.0638541728 * b, l - 0.0894841775 * a - 1.2914855480 * b].map(v => v ** 3)
  const rgb = [
    4.0767416621 * lms[0] - 3.3077115913 * lms[1] + 0.2309699292 * lms[2],
    -1.2684380046 * lms[0] + 2.6097574011 * lms[1] - 0.3413193965 * lms[2],
    -0.0041960863 * lms[0] - 0.7034186147 * lms[1] + 1.7076147010 * lms[2]
  ].map(v => Math.min(1, Math.max(0, v)))
  return 1.05 / (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] + 0.05)
}

test('样式：纯色外观的六个底色在浅色与深色主题下都有定义，白字对比度不低于 4.5:1；s6 是青色；深色主题下纯色与图片卡片有细描边；键盘聚焦时「更多」可见', () => {
  const css = fs.readFileSync(path.join(root, 'src', 'client', 'styles.css'), 'utf8')
  const lines = css.split('\n')
  const palette = prefix => {
    const line = lines.find(text => text.startsWith(prefix) && text.includes('--mc-s1:'))
    assert.ok(line, `缺少 ${prefix} 下的 --mc-s1…s6`)
    return Object.fromEntries([...line.matchAll(/--mc-(s\d): oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/g)].map(match => [match[1], match.slice(2).map(Number)]))
  }
  const light = palette('.mcx {')
  const dark = palette('body[data-ds-dark-theme] .mcx {')
  for (const [name, colors] of [['浅色', light], ['深色', dark]]) {
    assert.deepEqual(Object.keys(colors), ['s1', 's2', 's3', 's4', 's5', 's6'], `${name}主题六个底色齐全，且都写成 oklch`)
    for (const key of Object.keys(colors)) {
      const ratio = contrastWithWhite(colors[key])
      assert.ok(ratio >= 4.5, `${name}主题 --mc-${key} 与白字的对比度 ${ratio.toFixed(2)} 低于 4.5`)
    }
  }
  // s6 与色板里「青」的预览（--mc-c6，色相 222）同一个色相，不再是近黑
  const c6 = /--mc-c6: oklch\([\d.]+ [\d.]+ ([\d.]+)\)/.exec(css)
  assert.deepEqual([light.s6[2], dark.s6[2]], [Number(c6[1]), Number(c6[1])])
  assert.ok(light.s6[1] >= 0.05 && dark.s6[1] >= 0.05, '有足够的彩度，看得出是青色')
  assert.equal(/--mc-s6:\s*#/.test(css), false)
  assert.ok(css.includes('.mcx .mc-card.sk-image { padding: 0; overflow: hidden; background: #1b1c20;'), '图片卡片的垫底色不再借用 --mc-s6')
  // 深色主题下的细描边：半透明白，8%–12%
  const border = /body\[data-ds-dark-theme\] \.mcx \.mc-card\.sk-solid, body\[data-ds-dark-theme\] \.mcx \.mc-card\.sk-image \{ border-color: rgb\(255 255 255 \/ (\.\d+)\); \}/.exec(css)
  assert.ok(border && Number(border[1]) >= 0.08 && Number(border[1]) <= 0.12)
  // 「更多」按钮默认 display: none（不在 Tab 顺序里）：键盘聚焦到卡片或卡片里的控件时显示出来
  assert.ok(css.includes('.mcx .mc-card:focus-visible .mc-more { display: inline-flex; }'))
  assert.ok(css.includes('.mcx .mc-card:has(:focus-visible) .mc-more { display: inline-flex; }'))
  assert.match(renderCard({ title: '可聚焦' }), /^<article [^>]*tabindex="0"/, '卡片本身就是键盘焦点的落点')
})

test('卡片：未知组件、残缺属性与 html 视图都不抛错', () => {
  const html = renderCard({
    view: {
      type: 'stack',
      children: [
        { type: 'nope', text: 'x' },
        'just-a-string',
        null,
        { type: 'constructor' },
        { type: '__proto__' },
        { type: 'metric' },
        { type: 'spark', series: 'bad' },
        { type: 'line', series: [null, { from: 'none.field' }] },
        { type: 'donut', segments: 'bad' },
        { type: 'status', items: [null, 'x', { name: 1 }] },
        { type: 'table', columns: [{ label: '缺 key' }], rows: [1, null] },
        { type: 'clock', mode: 'countdown', target: '不是时间' },
        { type: 'image', src: 'javascript:alert(1)' },
        { type: 'metric', value: '{{main.missing}}', unit: '{{params.none}}' }
      ]
    }
  })
  assert.ok(html.includes('不支持的组件：nope'))
  assert.ok(html.includes('不支持的组件：?'), '不是对象的子项')
  assert.ok(html.includes('不支持的组件：constructor'), '原型上的名字不会被当成组件')
  assert.ok(html.includes('不支持的组件：__proto__'))
  assert.ok(html.includes('图片地址不可用'))
  assert.equal(html.includes('javascript:'), false)
  assert.ok(html.includes('<div class="mc-big" role="timer">--</div>'))
  assertClean(html)

  const sandbox = renderCard({ view: { type: 'html', html: '<script>alert(1)</script>' } })
  assert.ok(sandbox.includes('自定义内容待授权'), '没授权的自定义内容只有占位')
  assert.equal(sandbox.includes('<script>'), false)
  assert.equal(sandbox.includes('<iframe'), false)

  for (const view of [null, undefined, 'x', { type: 'stack' }, { type: 'stack', children: 'x' }, { type: 'weird' }]) {
    assert.doesNotThrow(() => renderCard({ view }))
  }
  assert.doesNotThrow(() => renderToStaticMarkup(createElement(ui.Card, { entry: { card: { id: 'c_bare' }, runtime: undefined }, layout: { x: 1, y: 1, w: 3, h: 2 } })))
})

test('组件：每种规格里的组件类型都有实现，空属性不抛错', () => {
  assert.deepEqual(Object.keys(ui.WIDGETS).sort(), [...WIDGET_TYPES].sort())
  for (const type of WIDGET_TYPES) {
    assert.notEqual(ui.resolveWidget(type), ui.resolveWidget('nope'), `${type} 不应落到兜底组件`)
    assert.doesNotThrow(() => renderWidget({ type }), `${type} 在没有任何属性时也要能渲染`)
    assert.doesNotThrow(() => renderWidget({ type, items: 'x', series: 3, values: {}, columns: null, rows: 'y', segments: 1, legend: 2, value: {}, text: [] }, undefined), `${type} 收到乱七八糟的属性时也要能渲染`)
  }
})

test('组件：照设计稿样张的结构输出', () => {
  assert.equal(renderWidget({ type: 'metric', value: '1,284', unit: '次', delta: { text: '+12%', tone: 'ok' } }), '<div class="mc-big">1,284<small>次</small><span class="mc-tag ok">+12%</span></div>')
  assert.equal(renderWidget({ type: 'metric', value: 5, size: 'md', delta: { text: '持平', tone: 'neutral' }, color: 'c4' }), '<div class="mc-big mid" style="--k:var(--mc-c4)">5<span class="mc-tag">持平</span></div>')

  const gauge = renderWidget({ type: 'gauge', value: 68, unit: '℃', color: 'c3' })
  assert.equal(gauge, '<div class="mc-gaugew" style="--k:var(--mc-c3)"><svg class="mc-gauge" viewBox="0 0 112 62" aria-hidden="true"><path class="tr" d="M12 56A44 44 0 0 1 100 56"></path><path class="vl" d="M12 56A44 44 0 0 1 100 56" stroke-dasharray="94 138.2"></path></svg><b>68<small>℃</small></b></div>')

  const donut = renderWidget({ type: 'donut', segments: [{ label: '代码', value: 52 }, { label: '文档', value: 30 }, { label: '其他', value: 18 }] })
  assert.ok(donut.includes('<circle class="sg" style="--k:var(--mc-c1)" cx="32" cy="32" r="26" stroke-dasharray="85 163.4"></circle>'))
  assert.ok(donut.includes('<circle class="sg" style="--k:var(--mc-c2)" cx="32" cy="32" r="26" stroke-dasharray="49 163.4" stroke-dashoffset="-85"></circle>'))
  assert.ok(donut.includes('stroke-dasharray="29.4 163.4" stroke-dashoffset="-134"'))
  assert.ok(donut.includes('<div class="mc-lg" style="--k:var(--mc-c3)">其他<b>18%</b></div>'), '多段模式自动生成图例')

  const progress = renderWidget({ type: 'progress', items: [{ left: '打包', value: 82, color: 'c2' }, { left: '上传', right: '45%', value: 45 }] })
  assert.ok(progress.includes('<div class="mc-cf between"><span>打包</span><span>82%</span></div><div class="mc-bar" style="--k:var(--mc-c2)" role="progressbar"'))
  assert.equal(progress.split('<i style="width:').length - 1, 2)

  const uptime = renderWidget({ type: 'uptime', items: [{ name: '网关', ticks: [1, 1, 1, 1, 1, 1, 1, 1] }, { name: '构建机', ticks: [1, 1, 1, 1, 1, 1, 1, 0] }] })
  assert.ok(uptime.includes('<span class="v">100%</span>'))
  assert.ok(uptime.includes('<span class="v mc-err">87.5%</span>'), '最近一次失败时读数标红')
  assert.equal(uptime.includes('mc-st'), false, '可用性条没有状态点')

  const status = renderWidget({ type: 'status', items: [{ name: '主库', state: 'ok', text: '正常' }, { name: '从库', state: 'warn', text: '延迟 4 秒' }, { name: '旧集群', state: 'off' }] })
  assert.ok(status.includes('<i class="mc-st"></i><span class="nm">主库</span><span class="v">正常</span>'))
  assert.ok(status.includes('<i class="mc-st warn"></i>') && status.includes('<i class="mc-st off"></i>'))
  assert.equal(status.includes('mc-ticks'), false, '没写 ticks 时不画可用性条')

  const feed = renderWidget({ type: 'feed', max: 2, items: [{ title: '发布说明 2.4 已上线', time: '10 分钟前', unread: true, url: 'https://example.com/a' }, { title: '周三例会改到 15:00', url: 'javascript:alert(1)' }, { title: '第三条' }] })
  assert.ok(feed.includes('<div class="mc-fi new"><p><a class="mc-fa" href="https://example.com/a" target="_blank" rel="noopener noreferrer">发布说明 2.4 已上线</a></p><time>10 分钟前</time></div>'))
  assert.ok(feed.includes('<div class="mc-fi read"><p>周三例会改到 15:00</p></div>'), '不安全的链接不生成 <a>')
  assert.equal(feed.includes('第三条'), false, 'max 限制条数')
  // 订阅源数据源给的是 ISO 时间串：按时刻显示成「多久之前」；写好的文字（上面的「10 分钟前」）原样显示
  const isoFeed = renderWidget({ type: 'feed', items: [{ title: '新文章', time: '2020-01-02T03:04:05.000Z' }, { title: '旧写法', time: '2020-01-02' }, { title: '坏时间', time: '2020-13-99T99:99:99Z' }] })
  assert.match(isoFeed, /<p>新文章<\/p><time>\d{2}-\d{2} \d{2}:\d{2}<\/time>/)
  assert.ok(isoFeed.includes('<p>旧写法</p><time>2020-01-02</time>'), '只有日期的字符串不当成时刻')
  assert.ok(isoFeed.includes('<p>坏时间</p><time>2020-13-99T99:99:99Z</time>'), '解析不了的原样显示')

  assert.equal(
    renderWidget({ type: 'table', columns: [{ key: 'name', label: '进程' }, { key: 'mem', label: '内存', align: 'right' }], rows: [{ name: '浏览器', mem: '2.3 GB' }, { name: 'DSH' }] }),
    '<table class="mc-tbl"><thead><tr><th>进程</th><th style="text-align:right">内存</th></tr></thead><tbody><tr><td>浏览器</td><td style="text-align:right">2.3 GB</td></tr><tr><td>DSH</td><td style="text-align:right"></td></tr></tbody></table>'
  )
  assert.equal(renderWidget({ type: 'kv', items: [{ k: '版本', v: '0.3.0-rc.3' }, { k: '核数', v: 16 }] }), '<dl class="mc-kv"><dt>版本</dt><dd>0.3.0-rc.3</dd><dt>核数</dt><dd>16</dd></dl>')

  const heat = renderWidget({ type: 'heatmap', values: [20, 45, 0, 170], cols: 7 })
  assert.equal(heat, '<div class="mc-heat" aria-hidden="true" style="grid-template-columns:repeat(7, 1fr)"><i style="--v:20"></i><i style="--v:45"></i><i style="--v:0"></i><i style="--v:100"></i></div>')
  assert.ok(renderWidget({ type: 'heatmap', values: [1] }).startsWith('<div class="mc-heat" aria-hidden="true"><i'), '默认列数不加内联样式')

  const clock = renderWidget({ type: 'clock', mode: 'clock' })
  assert.match(clock, /^<div class="mc-clockw"><div class="mc-clock" role="timer">\d\d:\d\d:\d\d<\/div><div class="mc-center">\d+ 月 \d+ 日 周[日一二三四五六]<\/div><\/div>$/)
  assert.ok(renderWidget({ type: 'clock', mode: 'clock', caption: '东京' }).includes('<div class="mc-center">东京</div>'))
  assert.match(renderWidget({ type: 'clock', mode: 'countdown', target: Date.now() + 90061000 }), /^<div class="mc-big" role="timer">1<small>天<\/small>\u00a01<small>小时<\/small><\/div>$/)

  // 图片要显示哪些地址是展开模板时按规格原文定的，所以从规格走一遍展开再交给组件
  const figure = renderWidget(ui.renderChildren({ view: { type: 'stack', children: [{ type: 'image', src: 'https://example.com/a.jpg', alt: '风景', caption: '周末出游', index: 3, total: 12 }] } }, {})[0])
  // 服务端渲染会在最前面加一条图片预加载的 <link>，这里只比组件自己的输出
  assert.ok(figure.endsWith('<figure class="mc-fig"><img class="mc-fade" src="https://example.com/a.jpg" alt="风景" referrerPolicy="no-referrer" decoding="async" loading="lazy" draggable="false"/></figure><div class="mc-cf"><span class="mc-ell">周末出游 · 第 3 张，共 12 张</span></div>'))

  assert.equal(renderWidget({ type: 'button', label: '查看并授权' }), '<div class="mc-row"><span class="mc-sp"></span><button class="mc-btn sm" type="button" data-act="widget">查看并授权</button></div>')
  assert.equal(
    renderToStaticMarkup(createElement(ui.resolveWidget('button'), { item: { type: 'button', label: '重启', aside: '<b>每天</b>', action: { type: 'command', command: 'rm -rf /' } }, ctx: { history: {} }, index: 3 })),
    '<div class="mc-row"><span class="mc-sub mc-tn mc-s12 mc-ell">&lt;b&gt;每天&lt;/b&gt;</span><span class="mc-sp"></span><button class="mc-btn sm" type="button" data-act="widget" data-index="3">重启</button></div>',
    '按钮只带位置，不把动作的内容写进页面'
  )
  assert.equal(renderWidget({ type: 'caption', text: '每 30 分钟' }), '<div class="mc-cf"><span class="mc-ell">每 30 分钟</span></div>')
  assert.equal(renderWidget({ type: 'caption', text: '已超限', tone: 'err' }), '<div class="mc-cf err"><span class="mc-ell">已超限</span></div>')
  assert.equal(renderWidget({ type: 'caption', text: '距发版', tone: 'kicker' }), '<span class="mc-kicker">距发版</span>')
  assert.equal(renderWidget({ type: 'spacer' }), '<span class="mc-sp"></span>')

  const line = renderWidget({ type: 'line', series: [{ from: 'main.a', label: '本周', color: 'c1' }, { values: [1, 2], label: '上周', color: 'c3' }] }, { history: { 'main.a': [[1, 4], [2, 6]] } })
  assert.equal(line.split('<path class="ln"').length - 1, 2, '一条取历史，一条取内联数值')
  assert.equal(line.includes('class="gd"') || line.includes('class="ar"'), false, '网格与填充默认关闭')
  assert.ok(line.includes('<span class="mc-lg" style="--k:var(--mc-c3)">上周</span>'), '序列带名称时出图例')
})

test('文本组件：Markdown 子集，内容一律转义', () => {
  const html = renderWidget({ type: 'text', text: '**今日值班**：后端组。交接文档在 `ops/handover.md`，见 [说明](https://example.com/doc)。\n<img src=x onerror=alert(1)> [坏](javascript:alert(1))' })
  assert.ok(html.includes('<div class="mc-md"><p><strong>今日值班</strong>：后端组。交接文档在 <code>ops/handover.md</code>，见 <a class="mc-a" href="https://example.com/doc" target="_blank" rel="noopener noreferrer">说明</a>。</p></div>'))
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), '标签被转义成文字')
  assert.equal(html.includes('<img'), false)
  assert.equal(html.includes('href="javascript:'), false)
  assert.equal(renderWidget({ type: 'text', list: true, text: '甲\n- 乙' }), '<ul class="mc-ul"><li>甲</li><li>乙</li></ul>')
  assert.equal(renderWidget({ type: 'text' }), '')
})

test('错误边界：出错后渲染一行提示，输入更换后重新尝试', () => {
  const { ErrorBoundary, errorMessage } = ui
  assert.deepEqual(ErrorBoundary.getDerivedStateFromError(new Error('boom')), { failed: true, error: new Error('boom') })
  assert.equal(ErrorBoundary.getDerivedStateFromError(null).failed, true, '抛出 null 也算出错')
  assert.equal(errorMessage(new Error('boom')), 'boom')
  assert.equal(errorMessage('文本'), '文本')
  assert.equal(errorMessage(undefined), 'undefined')

  const boundary = new ErrorBoundary({ resetKey: 1, fallback: message => `提示：${message}`, children: '正常内容' })
  assert.equal(boundary.render(), '正常内容')
  boundary.state = { ...boundary.state, ...ErrorBoundary.getDerivedStateFromError(new Error('boom')) }
  assert.equal(boundary.render(), '提示：boom')
  assert.equal(ErrorBoundary.getDerivedStateFromProps({ resetKey: 1 }, boundary.state), null, '输入没变时保持提示')
  assert.deepEqual(ErrorBoundary.getDerivedStateFromProps({ resetKey: 2 }, boundary.state), { failed: false, error: null, resetKey: 2 })

  const broken = new ErrorBoundary({ fallback: () => { throw new Error('fallback boom') } })
  broken.state = { failed: true, error: new Error('boom'), resetKey: undefined }
  const last = renderToStaticMarkup(broken.render())
  assert.equal(last, '<p class="mc-crash">boom</p>', '连提示都渲染失败时退到最朴素的一行文字')
})

test('页面根组件：根节点 class 为 mcx，包在错误边界里', () => {
  const html = renderToStaticMarkup(createElement(ui.Board))
  assert.match(html, /^<div class="mcx"><div class="mc-page"><div class="mc-scroll"><header class="mc-head">/)
  assert.ok(html.includes('正在读取卡片…'))
  const tree = ui.Board()
  assert.equal(tree.props.className, 'mcx')
  assert.equal(tree.props.children.type, ui.ErrorBoundary)
  assert.equal(renderToStaticMarkup(tree.props.children.props.fallback('boom')), '<p class="mc-crash" role="alert">魔法卡片渲染出错：boom</p>')
})

test('图标：设计稿用到的名称都能取到', () => {
  for (const name of ['cpu', 'ram', 'net', 'timer', 'pulse', 'rss', 'globe', 'spark', 'term', 'chat', 'api', 'note', 'photo', 'folder', 'plus', 'bell', 'lock', 'arrange', 'more', 'pin', 'refresh', 'eyeoff', 'trash', 'copy', 'gear', 'export', 'x', 'warn', 'link', 'grip', 'chev', 'check']) {
    assert.equal(ui.hasIcon(name), true, `缺少图标 ${name}`)
    assert.match(renderToStaticMarkup(createElement(ui.Icon, { name })), /^<svg class="mc-i" viewBox="0 0 24 24" aria-hidden="true"><(path|rect|circle) /)
  }
  assert.equal(ui.hasIcon('toString'), false)
  assert.equal(renderToStaticMarkup(createElement(ui.Icon, { name: 'pin', size: 12, className: 'mc-pin', label: '已置顶' })), '<svg class="mc-i s12 mc-pin" viewBox="0 0 24 24" role="img" aria-label="已置顶"><path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v7"></path></svg>')
  assert.ok(renderToStaticMarkup(createElement(ui.Icon, { name: 'more' })).includes('stroke-width="2.6"'))
})
