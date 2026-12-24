/*
 * @Description: M7 页面端的测试：相册（地址白名单、轮播）、项目关联（筛选、计数、菜单、设置与新建）、数据源状态的分类与展示、AI 刷新的确认与用量、诊断开关
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /test/client-m7.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createBoardActions } from '../src/client/board/actions.js'
import { cardFlags, countAlerts, hasAiSource, renderChildren, statusKind, statusReasons } from '../src/client/board/model.js'
import { runRows, sourceRows } from '../src/client/overlays/detailModel.js'
import { menuItems, nextMenuIndex, parseProjectKey, projectFilterItems, projectLinkItems } from '../src/client/overlays/menuModel.js'
import { projectSelectOptions, sessionBody } from '../src/client/overlays/sessionModel.js'
import { formToPatch, specToForm } from '../src/client/overlays/settingsModel.js'
import { diagnostics, reportBoardMounted, reportCardsLoaded, reportClientApply, watchM6 } from '../src/client/probe.js'
import {
  createBoardStore, filterByProject, isTempView, normalizeProjectFilter, normalizeProjects, PROJECT_ALL, PROJECT_KEY, PROJECT_NONE,
  projectMark, projectOptions, resolveProject, selectEntries, summarize
} from '../src/client/store.js'
import { ALBUM_INTERVAL_MIN_SEC, ALBUM_INTERVAL_SEC, albumIntervalMs, carouselDots, safeImageSrc, slideIndex } from '../src/client/widgets/calc.js'
import { vettedSlides } from '../src/client/widgets/imageModel.js'
import { normalizeCard } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.cache', 'mcx-test', `m7-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-24T14:00:00+08:00')
const BASE = '/api/dsh-magic-cards'

Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const ENTRY = `
export { BoardView } from './src/client/board/Board.jsx'
export { Card } from './src/client/board/Card.jsx'
export { Filters } from './src/client/board/Filters.jsx'
export { createBoardActions } from './src/client/board/actions.js'
export { renderChildren } from './src/client/board/model.js'
export { CardMenu, ProjectMenu } from './src/client/overlays/CardMenu.jsx'
export { DetailDrawer } from './src/client/overlays/DetailDrawer.jsx'
export { CreateDialog, RefreshConfirm } from './src/client/overlays/Dialogs.jsx'
export { SettingsDrawer } from './src/client/overlays/SettingsDrawer.jsx'
export { createBoardStore } from './src/client/store.js'
export { resolveWidget } from './src/client/widgets/registry.js'
`

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'js', sourcefile: 'm7-entry.js' },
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

const tick = () => new Promise(resolve => setTimeout(resolve, 5))
const count = (html, piece) => html.split(piece).length - 1
const PROJECTS = [{ id: 'ws_a', title: '我的项目', path: 'D:\\Project\\alpha' }, { id: 'ws_b', title: '空项目', path: 'D:\\Project\\beta' }, { id: 'ws_c', title: '<b>文档</b>', path: '/home/me/docs' }]

function cardOf (id, extra = {}) {
  return normalizeCard({ id, title: `卡片 ${id}`, layout: { x: 1, y: 1, w: 3, h: 2 }, view: { type: 'stack', children: [] }, ...extra }, { now: NOW })
}
const entryOf = (id, extra = {}, runtime = {}) => ({ card: cardOf(id, extra), runtime: { data: {}, status: {}, history: {}, pendingAuth: [], ...runtime } })

/** 六张卡片：两张关联 ws_a（其中一张隐藏），一张关联 ws_c，一张关联已经不存在的项目，两张不关联 */
function sixEntries () {
  return [
    entryOf('a1', { projectId: 'ws_a', tags: ['监控'], layout: { x: 1, y: 1, w: 3, h: 2 } }),
    entryOf('n1', { tags: ['监控'], layout: { x: 4, y: 1, w: 3, h: 2 } }),
    entryOf('c1', { projectId: 'ws_c', tags: ['资讯'], pinned: true, layout: { x: 7, y: 1, w: 6, h: 2 } }),
    entryOf('a2', { projectId: 'ws_a', hidden: true, layout: { x: 1, y: 3, w: 3, h: 2 } }),
    entryOf('g1', { projectId: 'ws_gone', layout: { x: 1, y: 3, w: 3, h: 2 } }),
    entryOf('n2', { layout: { x: 4, y: 3, w: 6, h: 3 } })
  ]
}

function memoryStorage (initial = {}) {
  const data = new Map(Object.entries(initial))
  return { data, getItem: key => (data.has(key) ? data.get(key) : null), setItem: (key, value) => data.set(key, String(value)) }
}

/** 记录调用的假接口 */
function fakeApi (overrides = {}) {
  const calls = []
  const api = {
    listCards: async () => ({ list: [] }),
    createCard: async () => ({}),
    listProjects: async () => ({ list: PROJECTS }),
    saveLayout: async items => { calls.push(['saveLayout', items]); return { updated: items.length } },
    updateCard: async (id, patch) => { calls.push(['updateCard', id, patch]); return { card: { ...api.cards?.get(id), ...patch }, runtime: {} } },
    refreshCard: async id => { calls.push(['refreshCard', id]); return { runtime: { data: {}, status: {}, history: {}, pendingAuth: [] } } },
    getSettings: async () => ({ ai: { dailyLimit: 50, usedToday: 12 }, browser: { found: true, running: false } }),
    ...overrides
  }
  return { api, calls }
}

function setup (entries = sixEntries(), { overrides, storage = null, projects = PROJECTS } = {}) {
  const { api, calls } = fakeApi(overrides)
  const store = createBoardStore({ api, initial: { status: 'ready', list: entries, projects: { status: projects ? 'ready' : 'idle', list: projects ?? [] } }, storage })
  api.cards = { get: id => store.getEntry(id)?.card }
  const actions = createBoardActions({ store, api })
  return { store, actions, calls, api, toast: () => store.getState().toast }
}

// ---------------------------------------------------------------- 相册

test('safeImageSrc：只放行插件自己的同源接口、图片类型的 data URL，以及调用方允许时的 https', () => {
  for (const ok of [
    `${BASE}/cards/c_1/files/main/a%20b.jpg`,
    `${BASE}/cards/c_1/files/main/%E6%B9%96.png?v=2`,
    `${BASE}/cards/c_1/files/main/a..b.jpg`,
    'data:image/png;base64,AAAA',
    'data:image/svg+xml,%3Csvg%3E'
  ]) assert.equal(safeImageSrc(ok), ok, ok)
  assert.equal(safeImageSrc('https://example.com/a.jpg', true), 'https://example.com/a.jpg')
  assert.equal(safeImageSrc('https://example.com/a.jpg'), null, '远程图片缺省不放行')
  for (const bad of [
    'http://example.com/a.jpg', 'blob:http://127.0.0.1/uuid', '//example.com/api/dsh-magic-cards/a.jpg', 'api/dsh-magic-cards/a.jpg',
    '/api/workspaces', '/api/dsh-magic-cardsx/a.jpg', '/API/dsh-magic-cards/a.jpg', `${BASE}/../workspaces`, `${BASE}/cards/../../sessions`,
    `${BASE}/cards/%2e%2e/%2E%2e/sessions`, `${BASE}/./x`, `${BASE}/cards/..`, `${BASE}\\..\\x`, `${BASE}/cards/c%5c..%5cx`,
    // 首尾的空白不再悄悄去掉：带空白的地址一律不认
    '  https://example.com/a.jpg  ',
    'javascript:alert(1)', 'data:text/html,<script>', 'data:image/bmp;base64,AA', 'file:///c:/a.png', 'C:\\a.png', 'ftp://x/a.png', '', null, undefined, 42, {}
  ]) assert.equal(safeImageSrc(bad, true), null, String(bad))
})

test('相册的图片清单 / albumIntervalMs / slideIndex：相册的图片、间隔与轮播位置', () => {
  /** 规格里的图片组件 + 数据 → 组件要显示的图片（走真实的展开路径） */
  const slidesOf = (child, data = {}) => vettedSlides(renderChildren({ view: { type: 'stack', children: [child] } }, { data })[0])
  const items = [
    { url: `${BASE}/cards/c/files/main/1.jpg`, name: '1.jpg', size: 10, mtime: 1 },
    { url: 'http://example.com/2.jpg', name: '明文地址' },
    { url: 'https://example.com/3.jpg' },
    'data:image/png;base64,AAAA',
    { src: 'https://example.com/5.jpg', name: 5 },
    null, 'javascript:alert(1)', { name: '没有地址' }
  ]
  const expected = [
    { src: `${BASE}/cards/c/files/main/1.jpg`, name: '1.jpg' },
    { src: 'https://example.com/3.jpg', name: '' },
    { src: 'data:image/png;base64,AAAA', name: '' },
    { src: 'https://example.com/5.jpg', name: '5' }
  ]
  assert.deepEqual(slidesOf({ type: 'image', items: '{{main.items}}' }, { main: { items } }), expected, '地址不合格的丢掉，其余保持顺序')
  assert.deepEqual(slidesOf({ type: 'image', items }), expected, '直接写在规格里的列表同样')
  assert.deepEqual(slidesOf({ type: 'image', items: [], src: 'https://example.com/a.jpg' }), [], '写了 items 就以它为准，哪怕是空的（数据源还没有数据）')
  assert.deepEqual(slidesOf({ type: 'image', src: 'https://example.com/a.jpg', alt: '风景' }), [{ src: 'https://example.com/a.jpg', name: '风景' }])
  assert.deepEqual(slidesOf({ type: 'image', src: 'http://example.com/a.jpg' }), [])
  assert.deepEqual(slidesOf({ type: 'image', items: 'x' }), [], '模板没取到数组：没有 items 也没有 src')
  assert.deepEqual(vettedSlides(null), [])

  assert.equal(ALBUM_INTERVAL_SEC, 8)
  assert.equal(ALBUM_INTERVAL_MIN_SEC, 3)
  assert.equal(albumIntervalMs(undefined), 8000)
  assert.equal(albumIntervalMs('abc'), 8000)
  assert.equal(albumIntervalMs(20), 20000)
  assert.equal(albumIntervalMs('5'), 5000)
  assert.equal(albumIntervalMs(1), 3000, '最短 3 秒')
  assert.equal(albumIntervalMs(0), 3000)
  assert.equal(albumIntervalMs(-9), 3000)

  assert.deepEqual([0, 1, 2, 3, 4, 7].map(at => slideIndex(at, 3)), [0, 1, 2, 0, 1, 1], '自动换图一直往上加，位置回绕')
  assert.equal(slideIndex(0, 3, -1), 2, '第一张往前是最后一张')
  assert.equal(slideIndex(2, 3, 1), 0)
  assert.equal(slideIndex(5, 2), 1, '张数变少后位置收回范围内')
  assert.equal(slideIndex(4, 0), 0)
  assert.equal(slideIndex(NaN, 3, 1), 1)
  assert.equal(slideIndex(1, 1, 1), 0)
  // 圆点最多 5 个：12 张里轮到第 1、3、7、11、12 张时点亮的位置
  assert.deepEqual([1, 3, 7, 11, 12].map(index => carouselDots(index, 12).active), [0, 2, 2, 3, 4])
  assert.equal(carouselDots(1, 12).count, 5)
  assert.deepEqual(carouselDots(2, 3), { count: 3, active: 1 })
  assert.deepEqual(carouselDots(1, 1), { count: 0, active: -1 })
})

test('相册渲染：多张时带上一张 / 下一张与「第 N 张，共 M 张」；待授权时给授权引导；坏地址不出图', () => {
  // 图片要显示哪些地址是展开模板时按规格原文定的，所以从规格走一遍展开再交给组件
  const widget = (item, ctx = { history: {} }) => renderToStaticMarkup(createElement(ui.resolveWidget('image'), { item: ui.renderChildren({ view: { type: 'stack', children: [item] } }, {})[0], ctx }))
  const items = [{ url: `${BASE}/cards/c/files/main/1.jpg`, name: '湖 <1>' }, { url: `${BASE}/cards/c/files/main/2.jpg`, name: '山' }, { url: 'http://example.com/x.jpg', name: '丢掉' }]
  const album = widget({ type: 'image', items, caption: '周末出游', fit: 'contain', interval: 5 })
  assert.equal(count(album, '<img'), 1, '一次只渲染当前这一张')
  assert.ok(album.includes(`<img class="mc-fade" style="object-fit:contain" src="${BASE}/cards/c/files/main/1.jpg" alt="湖 &lt;1&gt;" referrerPolicy="no-referrer" decoding="async" loading="lazy" draggable="false"/>`))
  assert.ok(album.includes('<button class="mc-ibtn sm mc-nav prev" type="button" aria-label="上一张" title="上一张">'))
  assert.ok(album.includes('<button class="mc-ibtn sm mc-nav next" type="button" aria-label="下一张" title="下一张">'))
  assert.ok(album.includes('<span class="mc-ell">周末出游 · 第 1 张，共 2 张</span>'), '张数按能显示的图片算')
  // 单张：没有翻页按钮，规格里写的 index / total 照旧
  const single = widget({ type: 'image', src: 'https://example.com/a.jpg', alt: '风景', index: 3, total: 12 })
  assert.equal(single.includes('mc-nav'), false)
  assert.ok(single.includes('第 3 张，共 12 张'))
  // 地址不合格、相册为空、等着授权
  assert.ok(widget({ type: 'image', src: 'http://example.com/a.jpg' }).endsWith('<figure class="mc-fig"><span class="mc-ph">图片地址不可用</span></figure>'))
  assert.ok(widget({ type: 'image', src: `${BASE}/../sessions` }).includes('图片地址不可用'))
  assert.ok(widget({ type: 'image', items: [] }).includes('<span class="mc-ph">没有可显示的图片</span>'))
  const pending = widget({ type: 'image', items: undefined, src: undefined, caption: '相册' }, { history: {}, pending: true })
  assert.ok(pending.includes('<span class="mc-ph">授权后才能读取图片</span>'))
  assert.ok(pending.includes('<button class="mc-btn sm" type="button" data-act="auth">查看并授权</button>'), '复用「查看并授权」入口')
  assert.equal(pending.includes('<img'), false)

  // 图片外观：铺满卡片，说明压在底部，圆点最多 5 个
  const many = Array.from({ length: 7 }, (_, i) => ({ url: `${BASE}/cards/c_album/files/main/${i}.jpg`, name: `${i}.jpg` }))
  const card = cardOf('c_album', { title: '相册', showTitle: false, skin: 'image', sources: [{ id: 'main', type: 'file', config: { path: 'D:\\Photos', mode: 'images' }, schedule: { mode: 'manual' } }], view: { type: 'stack', children: [{ type: 'image', items: '{{main.items}}', caption: '周末出游' }, { type: 'caption', text: '共 {{main.total}} 张' }] } })
  const render = runtime => renderToStaticMarkup(createElement(ui.Card, { entry: { card, runtime: { data: {}, status: {}, history: {}, pendingAuth: [], ...runtime } }, layout: { x: 1, y: 1, w: 2, h: 3 } }))
  const cover = render({ data: { main: { items: many, total: 7 } } })
  assert.match(cover, /^<article class="mc-card sk-image no-h"[^>]*><img class="mc-photo mc-fade" src="\/api\/dsh-magic-cards\/cards\/c_album\/files\/main\/0\.jpg" alt="0\.jpg"/)
  assert.ok(cover.includes('<div class="mc-cb"><div class="mc-cf"><span class="mc-ell">共 7 张</span></div></div><div class="mc-cap"><b>周末出游</b><span class="mc-tn">第 1 张，共 7 张</span><div class="mc-dots" aria-hidden="true"><i class="on"></i><i></i><i></i><i></i><i></i></div></div>'), '其余组件夹在底图和说明之间')
  assert.equal(count(cover, 'mc-nav'), 2)
  // 数据源待授权：没有数据，卡片上是授权引导
  const locked = render({ status: { main: { ok: false, pending: true, error: '待授权' } }, pendingAuth: [{ kind: 'file', where: 'sources.main', value: 'D:\\Photos', fingerprint: 'fp' }] })
  assert.match(locked, /^<article class="mc-card sk-image no-h is-pending"/)
  assert.equal(locked.includes('<img'), false)
  assert.ok(locked.includes('<span class="mc-photo mc-ph">授权后才能读取图片</span>'))
  assert.equal(count(locked, 'data-act="auth"'), 2, '角上的「待授权」标签与说明里的「查看并授权」')
  assert.equal(locked.includes('项异常'), false)
})

// ---------------------------------------------------------------- 项目

test('项目：列表整理、筛选、计数与排序、筛选值的回退、卡片上的标记', () => {
  assert.deepEqual(normalizeProjects({ list: [{ id: 'a', title: ' 甲 ', path: 'D:\\x\\alpha' }, { id: 'a', title: '重复' }, { id: 'b', path: '/srv/beta/' }, { id: 'c' }, { id: '' }, { title: '没有 id' }, null, 'x'] }), [
    { id: 'a', title: '甲', path: 'D:\\x\\alpha' }, { id: 'b', title: 'beta', path: '/srv/beta/' }, { id: 'c', title: 'c', path: '' }
  ])
  assert.deepEqual(normalizeProjects(null), [])
  assert.deepEqual(normalizeProjects({ list: 'x' }), [])

  const list = sixEntries()
  const ids = project => filterByProject(list, project).map(entry => entry.card.id)
  assert.equal(filterByProject(list, PROJECT_ALL), list, '「全部项目」原样返回')
  assert.deepEqual(ids(PROJECT_NONE), ['n1', 'n2'])
  assert.deepEqual(ids({ kind: 'id', id: 'ws_a' }), ['a1', 'a2'])
  assert.deepEqual(ids({ kind: 'id', id: 'ws_b' }), [])
  assert.deepEqual(ids({ kind: 'id', id: 'ws_gone' }), ['g1'])

  const options = projectOptions(list, PROJECTS)
  assert.equal(options.all, 5, '只数未隐藏的卡片')
  assert.equal(options.none, 2)
  assert.deepEqual(options.items.map(item => [item.id, item.count]), [['ws_a', 1], ['ws_c', 1], ['ws_b', 0]], '没有任何卡片关联的项目排在后面')
  assert.equal(options.items[0].path, 'D:\\Project\\alpha')
  assert.deepEqual(projectOptions(list, []), { all: 5, none: 2, items: [] })

  assert.equal(normalizeProjectFilter(null), PROJECT_ALL)
  assert.equal(normalizeProjectFilter({ kind: 'none', id: 'x' }), PROJECT_NONE)
  assert.deepEqual(normalizeProjectFilter({ kind: 'id', id: 'ws_a', extra: 1 }), { kind: 'id', id: 'ws_a' })
  assert.equal(normalizeProjectFilter({ kind: 'id', id: '' }), PROJECT_ALL)
  assert.equal(normalizeProjectFilter({ kind: 'weird' }), PROJECT_ALL)
  const ready = { status: 'ready', list: PROJECTS }
  assert.deepEqual(resolveProject({ kind: 'id', id: 'ws_b' }, list, ready, true), { kind: 'id', id: 'ws_b' }, '项目还在，哪怕没有卡片')
  assert.deepEqual(resolveProject({ kind: 'id', id: 'ws_gone' }, list, ready, true), { kind: 'id', id: 'ws_gone' }, '项目没了但还有卡片关联着')
  assert.equal(resolveProject({ kind: 'id', id: 'ws_none' }, list, ready, true), PROJECT_ALL, '项目没了、也没有卡片关联：退回全部')
  assert.deepEqual(resolveProject({ kind: 'id', id: 'ws_none' }, list, { status: 'error', list: [] }, true), { kind: 'id', id: 'ws_none' }, '项目列表没读到时不下结论')
  assert.deepEqual(resolveProject({ kind: 'id', id: 'ws_none' }, [], ready, false), { kind: 'id', id: 'ws_none' }, '卡片列表没读到时不下结论')

  assert.deepEqual(projectMark('ws_a', ready), { name: '我的项目', gone: false })
  assert.deepEqual(projectMark('ws_gone', ready), { name: null, gone: true }, '列表已读到、里面没有：项目已移除')
  assert.deepEqual(projectMark('ws_gone', { status: 'error', list: [] }), { name: null, gone: false }, '列表没读到：只知道关联了项目')
  assert.deepEqual(projectMark('ws_a', undefined), { name: null, gone: false })
  assert.deepEqual(projectMark(null, ready), { name: null, gone: false })
  assert.deepEqual(projectMark('', ready), { name: null, gone: false })
})

test('项目筛选：与标签、已隐藏叠加；筛选视图只是临时排版，不改任何卡片保存的位置', () => {
  const list = sixEntries()
  const saved = JSON.stringify(list.map(entry => entry.card.layout))
  const view = (filter, project) => selectEntries(list, filter, project).map(entry => entry.card.id)
  assert.deepEqual(view({ kind: 'all', tag: null }, PROJECT_ALL), ['a1', 'n1', 'c1', 'g1', 'n2'])
  assert.deepEqual(view({ kind: 'all', tag: null }, { kind: 'id', id: 'ws_a' }), ['a1'])
  assert.deepEqual(view({ kind: 'hidden', tag: null }, { kind: 'id', id: 'ws_a' }), ['a2'], '与「已隐藏」叠加')
  assert.deepEqual(view({ kind: 'tag', tag: '监控' }, PROJECT_NONE), ['n1'], '与标签叠加')
  assert.deepEqual(view({ kind: 'tag', tag: '资讯' }, PROJECT_NONE), ['n1', 'n2'], '这个项目范围里没有的标签退回「全部」')
  assert.deepEqual(view({ kind: 'all', tag: null }, { kind: 'id', id: 'ws_b' }), [])
  // 默认参数：不传项目就是全部项目，位置原样
  assert.deepEqual(selectEntries(list, { kind: 'all', tag: null }).map(entry => entry.layout), list.filter(entry => !entry.card.hidden).map(entry => entry.card.layout))
  // 项目视图里的位置是临时排出来的：紧凑、置顶在前；卡片规格里保存的位置一个都没动
  const temp = selectEntries(list, { kind: 'all', tag: null }, PROJECT_NONE)
  assert.deepEqual(temp.map(entry => [entry.card.id, entry.layout]), [['n1', { x: 1, y: 1, w: 3, h: 2 }], ['n2', { x: 4, y: 1, w: 6, h: 3 }]])
  assert.notDeepEqual(temp[0].layout, list[1].card.layout)
  assert.equal(JSON.stringify(list.map(entry => entry.card.layout)), saved)

  assert.equal(isTempView({ filter: { kind: 'all' }, project: PROJECT_ALL }), false)
  assert.equal(isTempView({ filter: { kind: 'all' } }), false)
  assert.equal(isTempView({ filter: { kind: 'all' }, project: PROJECT_NONE }), true)
  assert.equal(isTempView({ filter: { kind: 'all' }, project: { kind: 'id', id: 'ws_a' } }), true)
  assert.equal(isTempView({ filter: { kind: 'tag' }, project: PROJECT_ALL }), true)
  // 标签的数字在项目范围里数
  assert.deepEqual(summarize(filterByProject(list, PROJECT_NONE)).tags, [{ tag: '监控', count: 1 }])
  assert.deepEqual(summarize(filterByProject(list, { kind: 'id', id: 'ws_a' })), { visible: 1, hidden: 1, tags: [{ tag: '监控', count: 1 }] })
})

test('仓库：项目列表的读取与降级、筛选的记忆与回退、定位卡片时放开项目筛选', async () => {
  const storage = memoryStorage({ [PROJECT_KEY]: JSON.stringify({ kind: 'id', id: 'ws_c' }) })
  const { store } = setup(sixEntries(), { storage, projects: null })
  assert.deepEqual(store.getState().project, { kind: 'id', id: 'ws_c' }, '打开时恢复上次的选择')
  assert.deepEqual(store.getState().projects, { status: 'idle', list: [] })
  assert.equal(await store.loadProjects(), true)
  assert.deepEqual(store.getState().projects, { status: 'ready', list: PROJECTS })

  store.setFilter({ kind: 'tag', tag: '资讯' })
  assert.deepEqual(store.getState().filter, { kind: 'tag', tag: '资讯' })
  store.setProject(PROJECT_NONE)
  assert.equal(store.getState().project, PROJECT_NONE)
  assert.equal(storage.data.get(PROJECT_KEY), '{"kind":"none","id":null}', '键带 mcx: 前缀')
  assert.ok(PROJECT_KEY.startsWith('mcx:'))
  assert.deepEqual(store.getState().filter, { kind: 'all', tag: null }, '换了项目后原来的标签在这个范围里没有了，退回「全部」')
  store.setProject({ kind: 'id', id: 'ws_none' })
  assert.equal(store.getState().project, PROJECT_ALL, '不存在的项目不记')
  store.setProject({ kind: 'id', id: 'ws_a' })
  // 点通知定位到一张不在这个项目里的卡片：放开项目筛选，否则卡片不在看板上
  assert.equal(store.locateCard('n2'), 'shown')
  assert.equal(store.getState().project, PROJECT_ALL)
  assert.equal(storage.data.get(PROJECT_KEY), '{"kind":"all","id":null}')
  store.setProject({ kind: 'id', id: 'ws_a' })
  assert.equal(store.locateCard('a2'), 'hidden')
  assert.deepEqual(store.getState().project, { kind: 'id', id: 'ws_a' }, '卡片就在这个项目里：筛选不动')

  // 读取失败：按没有项目处理，不报错、不清掉已经读到的
  let fail = false
  const flaky = setup(sixEntries(), { projects: null, overrides: { listProjects: async () => { if (fail) throw new Error('boom'); return { list: PROJECTS } } } })
  fail = true
  assert.equal(await flaky.store.loadProjects(), false)
  assert.deepEqual(flaky.store.getState().projects, { status: 'error', list: [] })
  assert.equal(flaky.store.getState().error, null, '项目读不到不算看板出错')
  assert.equal(flaky.store.getState().toast, null)
  fail = false
  await flaky.store.loadProjects()
  fail = true
  assert.equal(await flaky.store.loadProjects(), false)
  assert.equal(flaky.store.getState().projects.list.length, 3, '静默刷新失败时留着上一次的列表')
  // 宿主较旧，接口封装里没有这个方法
  const legacy = createBoardStore({ api: { listCards: async () => ({ list: [] }), createCard: async () => ({}) }, storage: null })
  assert.equal(await legacy.loadProjects(), false)
  assert.deepEqual(legacy.getState().projects, { status: 'idle', list: [] })
  // 存进去的东西坏了
  assert.equal(createBoardStore({ storage: memoryStorage({ [PROJECT_KEY]: '{bad json' }) }).getState().project, PROJECT_ALL)
  assert.equal(createBoardStore({ storage: { getItem () { throw new Error('denied') }, setItem () {} } }).getState().project, PROJECT_ALL)
})

test('操作：项目筛选下不能排版；关联项目先在本地生效，失败改回', async () => {
  const { store, actions, calls, toast } = setup()
  const saved = JSON.stringify(store.getState().list.map(entry => [entry.card.id, entry.card.layout]))
  store.setProject({ kind: 'id', id: 'ws_a' })
  assert.equal(await actions.arrange(), false)
  assert.deepEqual(calls, [], '筛选视图下一键排版不提交任何布局')
  assert.equal(toast().text, '筛选视图下不能调整位置，请回到「全部」')
  assert.equal(JSON.stringify(store.getState().list.map(entry => [entry.card.id, entry.card.layout])), saved, '被筛掉的卡片位置没有被打乱')
  store.setProject(PROJECT_ALL)
  store.setFilter({ kind: 'tag', tag: '监控' })
  assert.equal(await actions.arrange(), false)
  assert.deepEqual(calls, [])
  // 回到「全部」才真的排，而且排的是全部未隐藏的卡片
  store.setFilter({ kind: 'all', tag: null })
  assert.equal(await actions.arrange(), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'saveLayout')
  assert.equal(calls[0][1].some(item => item.id === 'a2'), false, '隐藏的卡片不参与')

  calls.length = 0
  assert.equal(await actions.setProject('n1', 'ws_a'), true)
  assert.deepEqual(calls, [['updateCard', 'n1', { projectId: 'ws_a' }]])
  assert.equal(store.getEntry('n1').card.projectId, 'ws_a')
  assert.equal(toast().text, '「卡片 n1」已关联到「我的项目」')
  assert.equal(await actions.setProject('n1', 'ws_a'), true)
  assert.equal(calls.length, 1, '没变就不发请求')
  assert.equal(await actions.setProject('n1', null), true)
  assert.deepEqual(calls[1], ['updateCard', 'n1', { projectId: null }])
  assert.equal(store.getEntry('n1').card.projectId, null)
  assert.equal(toast().text, '「卡片 n1」已取消关联项目')
  assert.equal(await actions.setProject('nope', 'ws_a'), false)

  const broken = setup(sixEntries(), { overrides: { updateCard: async () => { throw new Error('boom') } } })
  assert.equal(await broken.actions.setProject('a1', 'ws_c'), false)
  assert.equal(broken.store.getEntry('a1').card.projectId, 'ws_a', '宿主拒绝后改回原来的项目')
  assert.equal(broken.toast().text, '关联项目失败：boom')
})

test('菜单模型：「关联项目」子菜单与筛选栏的项目下拉；新建与设置里的下拉', () => {
  assert.deepEqual(menuItems({}).find(item => item.key === 'project'), { key: 'project', icon: 'folder', label: 'menuProject', more: true })
  const link = projectLinkItems(PROJECTS, 'ws_c')
  assert.deepEqual(link.map(item => item.key), ['back', 'sep', 'none', 'id:ws_a', 'id:ws_b', 'id:ws_c'])
  assert.deepEqual(link.filter(item => item.checked).map(item => item.key), ['id:ws_c'], '当前项打勾')
  assert.deepEqual(link[3], { key: 'id:ws_a', text: '我的项目', title: 'D:\\Project\\alpha', checked: false })
  assert.deepEqual(projectLinkItems(PROJECTS, null).filter(item => item.checked).map(item => item.key), ['none'])
  const gone = projectLinkItems(PROJECTS, 'ws_gone')
  assert.deepEqual(gone.at(-1), { key: 'gone', label: 'projectGone', checked: true, disabled: true })
  assert.deepEqual(projectLinkItems([], undefined).map(item => item.key), ['back', 'sep', 'none'], '没有项目时只剩「不关联」')
  // 方向键跳过分隔线与不可选的项
  assert.equal(nextMenuIndex(gone, 5, 'ArrowDown'), 0)
  assert.equal(nextMenuIndex(gone, -1, 'End'), 5)
  assert.equal(nextMenuIndex(gone, 0, 'ArrowDown'), 2)

  const filter = projectFilterItems(projectOptions(sixEntries(), PROJECTS), { kind: 'id', id: 'ws_c' })
  assert.deepEqual(filter.map(item => [item.key, item.count, item.checked]), [['all', 5, false], ['none', 2, false], ['sep', undefined, undefined], ['id:ws_a', 1, false], ['id:ws_c', 1, true], ['id:ws_b', 0, false]])
  assert.equal(filter[3].title, 'D:\\Project\\alpha')
  assert.deepEqual(projectFilterItems(projectOptions([], []), PROJECT_ALL).map(item => [item.key, item.checked]), [['all', true], ['none', false]])
  assert.deepEqual(parseProjectKey('all'), { kind: 'all', id: null })
  assert.deepEqual(parseProjectKey('none'), { kind: 'none', id: null })
  assert.deepEqual(parseProjectKey('id:all'), { kind: 'id', id: 'all' }, '项目 id 恰好叫 all 也不会和固定的键混淆')
  for (const key of ['back', 'gone', 'id:', '', null]) assert.equal(parseProjectKey(key), null)

  assert.deepEqual(projectSelectOptions(PROJECTS, ''), [{ value: '', label: '不关联' }, { value: 'ws_a', label: '我的项目' }, { value: 'ws_b', label: '空项目' }, { value: 'ws_c', label: '<b>文档</b>' }])
  assert.deepEqual(projectSelectOptions([], 'ws_gone'), [{ value: '', label: '不关联' }, { value: 'ws_gone', label: '项目已移除' }])
  assert.deepEqual(sessionBody({ kind: 'create', prompt: ' 做一张卡片 ', projectId: 'ws_a' }), { kind: 'create', prompt: '做一张卡片', projectId: 'ws_a' })
  assert.deepEqual(sessionBody({ kind: 'create', prompt: 'x', projectId: '' }), { kind: 'create', prompt: 'x' })
  assert.deepEqual(sessionBody({ kind: 'create', prompt: 'x', projectId: null }), { kind: 'create', prompt: 'x' })
  assert.deepEqual(sessionBody({ kind: 'modify', cardId: 'c1', projectId: 'ws_a' }), { kind: 'modify', cardId: 'c1' }, '改卡不带项目')

  const card = cardOf('c1', { projectId: 'ws_a' })
  const form = specToForm(card)
  assert.equal(form.projectId, 'ws_a')
  assert.deepEqual(formToPatch(card, form), { patch: {}, size: null })
  assert.deepEqual(formToPatch(card, { ...form, projectId: 'ws_c' }).patch, { projectId: 'ws_c' })
  assert.deepEqual(formToPatch(card, { ...form, projectId: '' }).patch, { projectId: null }, '选「不关联」提交 null')
  assert.equal(specToForm(cardOf('c2')).projectId, '')
})

test('项目渲染：筛选栏的下拉、卡片标记、「关联项目」子菜单、设置与新建对话框', () => {
  const { store, actions } = setup()
  const board = () => renderToStaticMarkup(createElement(ui.BoardView, { store }))
  let html = board()
  assert.ok(html.includes('<button class="mc-chip mc-pj" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="按项目筛选，当前为全部项目">'))
  assert.equal(/<button class="mc-chip[^"]*"[^>]*disabled/.test(html), false, '项目筛选不再是禁用的占位')
  for (const chip of ['全部<b>5</b>', '监控<b>2</b>', '资讯<b>1</b>', '已隐藏<b>1</b>']) assert.ok(html.includes(chip), chip)
  // 卡片标题旁的标记：项目名、已移除、没关联的不显示
  const mark = id => /<svg class="mc-i s12 (mc-proj[^"]*)" viewBox="0 0 24 24" role="img" aria-label="([^"]*)"><title>([^<]*)<\/title>/.exec(html.split(`data-card-id="${id}"`)[1].split('</article>')[0])
  assert.deepEqual(mark('a1').slice(1), ['mc-proj', '已关联项目：我的项目', '已关联项目：我的项目'], '悬停显示项目名')
  assert.deepEqual(mark('c1').slice(1), ['mc-proj', '已关联项目：&lt;b&gt;文档&lt;/b&gt;', '已关联项目：&lt;b&gt;文档&lt;/b&gt;'], '项目名当纯文本')
  assert.deepEqual(mark('g1').slice(1), ['mc-proj gone', '项目已移除', '项目已移除'])
  assert.equal(mark('n1'), null)
  // 无标题卡片不显示标记
  const bare = renderToStaticMarkup(createElement(ui.Card, { entry: entryOf('x', { projectId: 'ws_a', showTitle: false, view: { type: 'stack', children: [{ type: 'caption', text: 'hi' }] } }), layout: { x: 1, y: 1, w: 3, h: 2 }, projectName: '我的项目' }))
  assert.equal(bare.includes('mc-proj'), false)

  // 选了项目：高亮、显示项目名与路径，数字按这个项目数，网格只有它的卡片
  store.setProject({ kind: 'id', id: 'ws_a' })
  html = board()
  assert.ok(html.includes('<button class="mc-chip on mc-pj" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="按项目筛选，当前为我的项目" title="D:\\Project\\alpha">'))
  assert.ok(html.includes('<span class="mc-ell">我的项目</span>'))
  for (const chip of ['全部<b>1</b>', '监控<b>1</b>', '已隐藏<b>1</b>']) assert.ok(html.includes(chip), chip)
  assert.equal(html.includes('资讯<b>'), false)
  assert.equal(count(html, '<article'), 1)
  assert.ok(html.includes('5 张卡片 · 1 张已隐藏'), '工具栏上的总数不随筛选变')
  assert.match(html, /<button class="mc-btn" type="button" disabled="" title="筛选视图下不能调整位置，请回到「全部」" aria-describedby="mcx-arrange-why"><svg[^>]*>.*?<\/svg>一键排版<\/button><span id="mcx-arrange-why" class="mc-vh">筛选视图下不能调整位置，请回到「全部」<\/span>/, '筛选视图下一键排版不可用，并说明原因：悬停看得到，读屏也读得到')
  store.setProject({ kind: 'id', id: 'ws_b' })
  assert.ok(board().includes('这个筛选下没有卡片。'))
  store.setProject({ kind: 'id', id: 'ws_gone' })
  assert.ok(board().includes('aria-label="按项目筛选，当前为项目已移除"'))
  store.setProject(PROJECT_NONE)
  assert.ok(board().includes('<span class="mc-ell">未关联</span>'))

  // 项目下拉
  store.setProject({ kind: 'id', id: 'ws_c' })
  const menu = renderToStaticMarkup(createElement(ui.ProjectMenu, { store, anchor: { x: 1050, y: 60, w: 110, h: 30 }, bounds: { w: 1200, h: 800 } }))
  assert.match(menu, /<div class="mc-menu" role="menu" aria-label="按项目筛选" tabindex="-1" style="left:972px;top:90px">/, '右边放不下时与按钮右沿对齐')
  const rows = [...menu.matchAll(/<div id="mcx-menu-\d+" class="mc-mi" role="menuitemradio" aria-checked="(true|false)"(?: title="([^"]*)")?>(?:(<svg)[^>]*><path[^>]*><\/path><\/svg>|<span class="mc-i"><\/span>)(?:<span class="mc-ell">)?([^<]+)(?:<\/span>)?<kbd>(\d+)<\/kbd><\/div>/g)].map(m => [m[4], m[5], m[1], m[2] ?? '', m[3] === '<svg'])
  assert.deepEqual(rows, [
    ['全部项目', '5', 'false', '', false],
    ['未关联', '2', 'false', '', false],
    ['我的项目', '1', 'false', 'D:\\Project\\alpha', false],
    ['&lt;b&gt;文档&lt;/b&gt;', '1', 'true', '/home/me/docs', true],
    ['空项目', '0', 'false', 'D:\\Project\\beta', false]
  ], '每项带卡片数、悬停显示路径，当前项打勾，没有卡片的项目排在后面')
  assert.equal(menu.includes('<b>文档</b>'), false)
  // 项目读不到：只有全部项目与未关联
  const none = setup(sixEntries(), { projects: null })
  const empty = renderToStaticMarkup(createElement(ui.ProjectMenu, { store: none.store, anchor: { x: 10, y: 10 }, bounds: { w: 1200, h: 800 } }))
  assert.equal(count(empty, 'role="menuitemradio"'), 2)
  assert.equal(empty.includes('mc-msep'), false)

  // 卡片菜单：主菜单里「关联项目」带子菜单箭头；子菜单列出不关联与各项目
  const main = renderToStaticMarkup(createElement(ui.CardMenu, { store, actions, id: 'a1', anchor: { x: 100, y: 100 }, bounds: { w: 1200, h: 800 } }))
  assert.match(main, /role="menuitem" aria-haspopup="menu"><svg[^>]*>.*?<\/svg>关联项目<svg class="mc-i s12 mc-arrow"/)
  const sub = renderToStaticMarkup(createElement(ui.CardMenu, { store, actions, id: 'a1', anchor: { x: 100, y: 100 }, bounds: { w: 1200, h: 800 }, initialSub: true }))
  assert.ok(sub.includes('<div class="mc-menu" role="menu" aria-label="关联项目"'))
  assert.match(sub, /<div id="mcx-menu-0" class="mc-mi" role="menuitem"><svg[^>]*><path d="M15 6l-6 6 6 6"><\/path><\/svg>关联项目<\/div><div class="mc-msep" role="separator"><\/div>/)
  const picks = [...sub.matchAll(/role="menuitemradio" aria-checked="(true|false)"(?: aria-disabled="true")?(?: title="[^"]*")?>(?:<svg[^>]*><path[^>]*><\/path><\/svg>|<span class="mc-i"><\/span>)(?:<span class="mc-ell">)?([^<]+)/g)].map(m => [m[2], m[1]])
  assert.deepEqual(picks, [['不关联', 'false'], ['我的项目', 'true'], ['空项目', 'false'], ['&lt;b&gt;文档&lt;/b&gt;', 'false']])
  const goneSub = renderToStaticMarkup(createElement(ui.CardMenu, { store, actions, id: 'g1', anchor: { x: 100, y: 100 }, bounds: { w: 1200, h: 800 }, initialSub: true }))
  assert.match(goneSub, /class="mc-mi off" role="menuitemradio" aria-checked="true" aria-disabled="true"><svg.*?<\/svg>项目已移除<\/div>/)

  // 设置抽屉与新建对话框的下拉接上了真实的项目
  const settings = renderToStaticMarkup(createElement(ui.SettingsDrawer, { store, actions, id: 'a1' }))
  assert.ok(settings.includes('<select class="mc-in" aria-label="关联项目"><option value="">不关联</option><option value="ws_a" selected="">我的项目</option><option value="ws_b">空项目</option><option value="ws_c">&lt;b&gt;文档&lt;/b&gt;</option></select>'))
  const goneSettings = renderToStaticMarkup(createElement(ui.SettingsDrawer, { store, actions, id: 'g1' }))
  assert.ok(goneSettings.includes('<option value="ws_gone" selected="">项目已移除</option>'))
  // 正按某个项目筛选时新建：默认关联它
  const create = renderToStaticMarkup(createElement(ui.CreateDialog, { store, actions, seeding: false }))
  assert.ok(create.includes('<select class="mc-in w160" aria-label="关联项目"><option value="">不关联</option><option value="ws_a">我的项目</option><option value="ws_b">空项目</option><option value="ws_c" selected="">&lt;b&gt;文档&lt;/b&gt;</option></select>'))
  store.setProject(PROJECT_ALL)
  assert.ok(renderToStaticMarkup(createElement(ui.CreateDialog, { store, actions, seeding: false })).includes('<option value="" selected="">不关联</option>'))
})

test('操作：新建卡片时把选中的项目交给宿主', async () => {
  const bodies = []
  const { actions } = setup(sixEntries(), { overrides: { createSession: async body => { bodies.push(body); return { sessionId: null, sent: false, draft: 'x', cwd: '' } } } })
  await actions.startAiSession({ kind: 'create', prompt: '做一张卡片', template: 'system', projectId: 'ws_a' })
  await actions.startAiSession({ kind: 'create', prompt: '做一张卡片', template: null, projectId: '' })
  assert.deepEqual(bodies, [{ kind: 'create', prompt: '做一张卡片', template: 'system', projectId: 'ws_a' }, { kind: 'create', prompt: '做一张卡片' }])
})

// ---------------------------------------------------------------- 状态

const STATUS = {
  ok: { ok: true, at: NOW - 1000 },
  err: { ok: false, at: NOW - 2000, error: 'HTTP 502' },
  skipped: { ok: false, skipped: true, error: '浏览器未运行，已跳过', at: NOW - 3000, okAt: NOW - 9000 },
  quota: { ok: false, skipped: true, error: '今日 AI 刷新次数已用完', at: NOW - 3500 },
  unavailable: { ok: false, skipped: true, unavailable: true, error: '需要安装 EGO lite', at: NOW - 4000 },
  pending: { ok: false, pending: true, error: '待授权' }
}

test('状态分类：待授权、不可用、已跳过都不是失败；卡片上各有各的标记', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(STATUS).map(([key, value]) => [key, statusKind(value)])), { ok: 'ok', err: 'err', skipped: 'skipped', quota: 'skipped', unavailable: 'unavailable', pending: 'pending' })
  for (const none of [null, undefined, 'x', []]) assert.equal(statusKind(none), 'never')
  assert.equal(statusKind({}), 'ok')
  assert.equal(statusKind({ ok: false, pending: true, skipped: true, unavailable: true }), 'pending', '待授权优先')
  assert.equal(statusKind({ ok: true, skipped: 'yes' }), 'ok', '只认布尔的 true')

  const runtime = { status: STATUS, data: { skipped: { title: '上次成功的数据' } } }
  assert.deepEqual(statusReasons(runtime, 'skipped'), ['浏览器未运行，已跳过', '今日 AI 刷新次数已用完'])
  assert.deepEqual(statusReasons(runtime, 'unavailable'), ['需要安装 EGO lite'])
  assert.deepEqual(statusReasons({ status: { a: { skipped: true }, b: { skipped: true } } }, 'skipped'), [''], '没给原因的合成一条')
  assert.deepEqual(statusReasons(null, 'skipped'), [])
  assert.equal(countAlerts([], runtime), 1, '只有真的失败才算异常')
  assert.equal(countAlerts([], { status: { a: STATUS.skipped, b: STATUS.unavailable, c: STATUS.pending } }), 0)

  const flags = cardFlags({ sources: [{ id: 'main', type: 'browser' }] }, { status: { main: STATUS.skipped, more: STATUS.quota } }, [])
  assert.equal(flags.skipped, '浏览器未运行，已跳过；今日 AI 刷新次数已用完')
  assert.equal(flags.unavailable, null)
  assert.equal(flags.alerts, 0)
  assert.equal(flags.ai, false)
  assert.equal(cardFlags({}, { status: { main: STATUS.unavailable } }, []).unavailable, '需要安装 EGO lite')
  assert.equal(cardFlags({}, { status: { main: STATUS.unavailable } }, []).skipped, null, '不可用单独算，不重复算进已跳过')
  assert.equal(cardFlags({}, { status: { main: { skipped: true } } }, []).skipped, '', '没有原因也要显示「已跳过」')
  assert.equal(cardFlags({ hidden: true }, { status: { main: STATUS.skipped, b: STATUS.unavailable } }, []).skipped, null, '隐藏的卡片不提示')
  assert.equal(cardFlags({ hidden: true }, { status: { b: STATUS.unavailable } }, []).unavailable, null)
  assert.equal(hasAiSource({ sources: [{ id: 'a', type: 'http' }, { id: 'b', type: 'ai' }] }), true)
  assert.equal(hasAiSource({ sources: [{ id: 'a', type: 'http' }] }), false)
  assert.equal(hasAiSource(null), false)
})

test('状态渲染：已跳过占着更新时间的位置且不变红，不可用是一行弱化的说明，AI 刷新有标签', () => {
  const render = (extra, runtime) => renderToStaticMarkup(createElement(ui.Card, { entry: entryOf('s', { title: '价格', view: { type: 'stack', children: [{ type: 'metric', value: '{{main.price}}' }] }, ...extra }, runtime), layout: { x: 1, y: 1, w: 3, h: 2 } }))
  const skipped = render({}, { status: { main: STATUS.skipped }, data: { main: { price: 2899 } } })
  assert.match(skipped, /^<article class="mc-card" /, '不是异常：没有红框')
  assert.ok(skipped.includes('<span class="mc-meta swap" title="浏览器未运行，已跳过">已跳过</span>'), '原因悬停可见')
  assert.equal(skipped.includes('项异常'), false)
  assert.equal(count(skipped, 'mc-meta'), 1, '「已跳过」取代更新时间')
  assert.ok(skipped.includes('2899'), '上次成功的数据照常显示')
  const bareReason = render({}, { status: { main: { skipped: true, at: NOW } } })
  assert.ok(bareReason.includes('<span class="mc-meta swap">已跳过</span>'))

  const unavailable = render({}, { status: { main: STATUS.unavailable }, data: { main: { price: 2899 } } })
  assert.match(unavailable, /^<article class="mc-card" /)
  assert.ok(unavailable.includes('<div class="mc-una" title="需要安装 EGO lite"><svg class="mc-i s12"'))
  assert.ok(unavailable.includes('<span class="mc-ell">需要安装 EGO lite</span></div><div class="mc-cb">'), '提示条在内容上面')
  assert.equal(unavailable.includes('已跳过'), false)
  assert.equal(unavailable.includes('项异常'), false)
  assert.ok(render({ showTitle: false }, { status: { main: STATUS.unavailable } }).includes('mc-una'), '没有标题栏也看得到')
  assert.ok(render({}, { status: { main: { unavailable: true, skipped: true } } }).includes('<span class="mc-ell">不可用</span>'))
  // 真的失败还是红框；失败与跳过并存时两样都显示
  const mixed = render({}, { status: { main: STATUS.err, more: STATUS.skipped } })
  assert.match(mixed, /^<article class="mc-card is-alert"/)
  assert.ok(mixed.includes('1 项异常') && mixed.includes('已跳过'))
  // 含 AI 数据源：标题旁的标签
  const ai = render({ sources: [{ id: 'main', type: 'ai', config: { prompt: '总结' }, schedule: { mode: 'times', times: [{ days: 'daily', at: '09:00' }] } }] }, { status: { main: STATUS.quota } })
  assert.ok(ai.includes('<span class="mc-tag acc">AI 刷新</span>'))
  assert.ok(ai.includes('<span class="mc-meta swap" title="今日 AI 刷新次数已用完">已跳过</span>'))
})

test('详情抽屉：数据源页签与运行记录区分 成功 / 失败 / 已跳过 / 待授权 / 不可用', () => {
  const sources = Object.keys(STATUS).map(id => ({ id, type: id === 'unavailable' ? 'browser' : 'http', config: { url: 'https://example.com' }, schedule: { mode: 'manual' } }))
  const card = cardOf('d', { sources: [...sources, { id: 'fresh', type: 'http', config: { url: 'https://example.com' }, schedule: { mode: 'manual' } }] })
  const rows = sourceRows(card, { status: STATUS })
  assert.deepEqual(rows.map(row => [row.id, row.kind, row.state, row.label, row.reason, row.text]), [
    ['ok', 'ok', 'ok', '成功', '', '成功'],
    ['err', 'err', 'err', '失败', 'HTTP 502', 'HTTP 502'],
    ['skipped', 'skipped', 'off', '已跳过', '浏览器未运行，已跳过', '已跳过：浏览器未运行，已跳过'],
    ['quota', 'skipped', 'off', '已跳过', '今日 AI 刷新次数已用完', '已跳过：今日 AI 刷新次数已用完'],
    ['unavailable', 'unavailable', 'off', '不可用', '需要安装 EGO lite', '不可用：需要安装 EGO lite'],
    ['pending', 'pending', 'off', '待授权', '', '待授权'],
    ['fresh', 'never', 'off', '尚未运行', '', '尚未运行']
  ])
  assert.deepEqual(sourceRows(card, { status: { ok: { ok: false, pending: true }, err: { ok: false }, skipped: { skipped: true }, quota: {}, unavailable: { unavailable: true } } }).slice(0, 5).map(row => [row.label, row.text]), [
    ['正在运行', '正在运行'], ['失败', '失败'], ['已跳过', '已跳过'], ['成功', '成功'], ['不可用', '不可用']
  ], '宿主没给原因时只有名称')

  const store = ui.createBoardStore({ initial: { status: 'ready', list: [{ card, runtime: { data: {}, status: STATUS, history: {}, pendingAuth: [] } }] }, storage: null })
  const html = renderToStaticMarkup(createElement(ui.DetailDrawer, { store, actions: ui.createBoardActions({ store }), id: 'd', initialTab: 'sources' }))
  const tags = [...html.matchAll(/<dt>上次状态<\/dt><dd class="mc-row wrap"><span class="(mc-tag[^"]*)">([^<]+)<\/span>(?:<span(?: class="(mc-err)")?>([^<]*)<\/span>)?/g)].map(m => [m[1], m[2], m[4] ?? '', m[3] ?? ''])
  assert.deepEqual(tags, [
    ['mc-tag ok', '成功', '', ''],
    ['mc-tag err', '失败', 'HTTP 502', 'mc-err'],
    ['mc-tag', '已跳过', '浏览器未运行，已跳过', ''],
    ['mc-tag', '已跳过', '今日 AI 刷新次数已用完', ''],
    ['mc-tag', '不可用', '需要安装 EGO lite', ''],
    ['mc-tag warn', '待授权', '', ''],
    ['mc-tag', '尚未运行', '', '']
  ], '已跳过与不可用用中性色，不是红的')

  const runs = runRows([
    { at: NOW, kind: 'source', sourceId: 'main', ok: true, ms: 120 },
    { at: NOW, kind: 'source', sourceId: 'main', ok: false, error: 'HTTP 502' },
    { at: NOW, kind: 'source', sourceId: 'main', ok: false, skipped: '浏览器未运行' },
    { at: NOW, kind: 'source', sourceId: 'main', ok: false, skipped: true },
    { at: NOW, kind: 'source', sourceId: 'main', ok: false, skipped: '需要安装 EGO lite', unavailable: true },
    { at: NOW, kind: 'source', sourceId: 'ai', ok: false, unavailable: true, message: '模型不可用' },
    { at: NOW, kind: 'source', sourceId: 'ai', ok: false, unavailable: true },
    { at: NOW, kind: 'source', sourceId: 'main', ok: false, skipped: '待授权', pending: true },
    { at: NOW, kind: 'source', sourceId: 'main', ok: false, skipped: '待授权' },
    { at: NOW, kind: 'action', type: 'webhook', trigger: 'click', pending: true }
  ])
  assert.deepEqual(runs.map(row => [row.result, row.state, row.text]), [
    ['ok', 'ok', '成功'],
    ['err', 'err', 'HTTP 502'],
    ['skipped', 'off', '已跳过：浏览器未运行'],
    ['skipped', 'off', '已跳过'],
    ['unavailable', 'off', '不可用：需要安装 EGO lite'],
    ['unavailable', 'off', '不可用：模型不可用'],
    ['unavailable', 'off', '不可用'],
    ['pending', 'warn', '待授权，没有执行'],
    ['skipped', 'off', '已跳过：待授权'],
    ['pending', 'warn', '待授权，没有执行']
  ])
  const list = renderToStaticMarkup(createElement(ui.DetailDrawer, { store, actions: ui.createBoardActions({ store }), id: 'd', initialRuns: { status: 'ready', list: [{ at: NOW, kind: 'source', sourceId: 'main', ok: false, skipped: '需要安装 EGO lite', unavailable: true }, { at: NOW, kind: 'source', sourceId: 'main', ok: false, skipped: '待授权', pending: true }], message: '' } }))
  assert.ok(list.includes('<i class="mc-st off"></i>'))
  assert.ok(list.includes('<i class="mc-st warn"></i>'))
  assert.ok(list.includes('数据源 main · 不可用：需要安装 EGO lite'))
})

// ---------------------------------------------------------------- AI 刷新

const aiCard = extra => ({ title: '仓库动态摘要', sources: [{ id: 'main', type: 'ai', config: { prompt: '总结最近的变化' }, schedule: { mode: 'times', times: [{ days: 'daily', at: '09:00' }] } }], ...extra })

test('AI 刷新：手动刷新前先确认；没真的刷新时照实说；设置里提示最小间隔与今日用量', async () => {
  const { store, actions, calls, toast } = setup([entryOf('ai', aiCard()), entryOf('plain')])
  assert.equal(await actions.refresh('ai'), false)
  assert.deepEqual(calls, [], '没确认之前不发刷新请求')
  assert.deepEqual(store.getState().overlay, { kind: 'confirmRefresh', id: 'ai' })
  const confirm = renderToStaticMarkup(createElement(ui.RefreshConfirm, { store, actions, id: 'ai' }))
  assert.ok(confirm.includes('<h2 id="mcx-confirm-title">刷新「仓库动态摘要」？</h2>'))
  assert.ok(confirm.includes('这张卡片用 AI 刷新，每次刷新都会消耗模型额度，并计入今天的 AI 刷新次数。'))
  assert.match(confirm, /<button class="mc-btn" type="button" data-autofocus="">取消<\/button><button class="mc-btn pri" type="button">立即刷新<\/button>/, '焦点默认在「取消」上')
  assert.ok(renderToStaticMarkup(createElement(ui.BoardView, { store })).includes('role="alertdialog"'), '确认框经浮层出口渲染')
  store.closeOverlay()
  assert.equal(await actions.refresh('ai', { confirmed: true }), true)
  assert.deepEqual(calls, [['refreshCard', 'ai']])
  assert.equal(toast().text, '已刷新「仓库动态摘要」')
  // 普通卡片不打扰
  assert.equal(await actions.refresh('plain'), true)
  assert.deepEqual(calls.at(-1), ['refreshCard', 'plain'])
  assert.equal(store.getState().overlay, null)

  // 次数用完 / 浏览器没开 / 数据源用不了：宿主返回的状态是已跳过，提示里照实说
  const quota = setup([entryOf('ai', aiCard())], { overrides: { refreshCard: async () => ({ runtime: { data: {}, status: { main: STATUS.quota }, history: {}, pendingAuth: [] } }) } })
  assert.equal(await quota.actions.refresh('ai', { confirmed: true }), true)
  assert.equal(quota.toast().text, '没有刷新：今日 AI 刷新次数已用完')
  assert.equal(quota.store.getEntry('ai').runtime.status.main.skipped, true)
  const missing = setup([entryOf('b', { sources: [{ id: 'main', type: 'browser', config: { url: 'https://example.com' }, schedule: { mode: 'manual' } }] })], { overrides: { refreshCard: async () => ({ runtime: { data: {}, status: { main: STATUS.unavailable }, history: {}, pendingAuth: [] } }) } })
  await missing.actions.refresh('b')
  assert.equal(missing.toast().text, '没有刷新：需要安装 EGO lite')

  // 用量
  assert.deepEqual(await actions.loadAiUsage(), { usedToday: 12, dailyLimit: 50 })
  for (const bad of [async () => { throw new Error('404') }, async () => ({}), async () => ({ ai: { dailyLimit: '50', usedToday: 1 } }), async () => ({ ai: { dailyLimit: 50 } }), async () => null]) {
    assert.equal(await setup([], { overrides: { getSettings: bad } }).actions.loadAiUsage(), null, '读不到就不显示用量')
  }
  const hint = usage => renderToStaticMarkup(createElement(ui.SettingsDrawer, { store, actions, id: 'ai', initial: { aiUsage: usage } }))
  assert.ok(hint({ usedToday: 12, dailyLimit: 50 }).includes('<p class="mc-sub mc-s12 mc-p0">AI 刷新最小间隔 30 分钟，每次刷新消耗模型额度；今日已用 12 / 50</p>'))
  assert.ok(hint(null).includes('<p class="mc-sub mc-s12 mc-p0">AI 刷新最小间隔 30 分钟，每次刷新消耗模型额度</p>'), '用量读不到时只有前半句')
  assert.equal(renderToStaticMarkup(createElement(ui.SettingsDrawer, { store, actions, id: 'plain' })).includes('AI 刷新最小间隔'), false)
})

// ---------------------------------------------------------------- 诊断开关

test('诊断开关：/health 没有明确返回 diagnostics: true 时，页面除了这一次读取什么都不发', async () => {
  const seen = []
  let health = async () => ({ ok: true })
  globalThis.fetch = async (url, init) => {
    seen.push(`${init.method} ${url}`)
    if (String(url).endsWith('/health')) return { status: 200, json: health }
    return { status: 200, json: async () => ({ code: 0, msg: 'success', data: {} }) }
  }
  const data = value => async () => ({ code: 0, msg: 'success', data: value })
  const ctx = { get: () => undefined }
  const live = { getState: () => ({ live: { status: 'offline', clientId: null } }), subscribe: () => () => {} }
  const notify = { getState: () => ({ status: 'idle', unread: 0, list: [] }) }
  const cases = [
    ['字段缺失', data({ ok: true, version: '0.1.0' })],
    ['明确为假', data({ diagnostics: false })],
    ['不是布尔', data({ diagnostics: 'true' })],
    ['数字 1', data({ diagnostics: 1 })],
    ['data 为空', data(null)],
    ['接口报错', async () => ({ code: 500, msg: 'boom' })],
    ['不是约定的结构', async () => { throw new Error('not json') }]
  ]
  for (const [name, respond] of cases) {
    seen.length = 0
    health = respond
    reportClientApply(ctx, ['main'])
    const cancel = watchM6({ badge: 'registered', live: 'started' }, { store: live, notify, timeoutMs: 5 })
    reportBoardMounted()
    reportCardsLoaded({ status: 'ready', list: [] })
    await tick()
    await tick()
    assert.deepEqual(seen, [`GET ${BASE}/health`], `${name}：只读了一次开关，没有任何探测与上报`)
    assert.equal(await diagnostics(), null)
    cancel()
  }
  // 网络不通
  seen.length = 0
  globalThis.fetch = async (url, init) => { seen.push(`${init.method} ${url}`); throw new Error('offline') }
  reportClientApply(ctx, ['main'])
  reportBoardMounted()
  await tick()
  assert.deepEqual(seen, [`GET ${BASE}/health`])

  // 开着：照常探测与上报，而且整次加载只问一次开关
  seen.length = 0
  const hellos = []
  globalThis.fetch = async (url, init) => {
    seen.push(`${init.method} ${url}`)
    if (String(url).endsWith('/dev/client-hello')) hellos.push(JSON.parse(init.body).event)
    return { status: 200, json: data(String(url).endsWith('/health') ? { diagnostics: true, version: '0.1.0' } : {}) }
  }
  reportClientApply(ctx, ['main'])
  const cancel = watchM6({ badge: 'registered', live: 'started' }, { store: live, notify })
  reportBoardMounted()
  reportCardsLoaded({ status: 'ready', list: [] })
  await tick()
  await tick()
  cancel()
  assert.equal(seen.filter(line => line.endsWith('/health')).length, 1)
  assert.deepEqual([...new Set(seen)].sort(), [`GET ${BASE}/cards`, `GET ${BASE}/health`, `GET ${BASE}/stats`, `POST ${BASE}/dev/client-hello`, `POST ${BASE}/dev/selftest`])
  assert.deepEqual(hellos.sort(), ['board.mounted', 'cards.loaded', 'client.apply', 'probe.cards', 'probe.host', 'probe.m6', 'probe.stats'])
  // 显式关掉的观察不问宿主也不上报
  seen.length = 0
  watchM6({}, { store: live, notify, enabled: false })()
  await tick()
  assert.deepEqual(seen, [])
  // 下一次加载（重新问）开关关了：立刻安静
  globalThis.fetch = async (url, init) => { seen.push(`${init.method} ${url}`); return { status: 200, json: data({ diagnostics: false }) } }
  reportClientApply(ctx, ['main'])
  reportCardsLoaded({ status: 'ready', list: [] })
  await tick()
  assert.deepEqual(seen, [`GET ${BASE}/health`])
})
