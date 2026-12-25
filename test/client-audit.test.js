/*
 * @Description: 安全审计与需求审计的页面端回归测试：图片地址的放行规则（按规格原文判定）与畸形地址、密钥使用的授权展示、规则里的页面端动作、命令动作的提示、刷新节流的反馈、密钥使用位置、链接只放行 http / https
 * @Author: Yohann
 * @Date: 2026-12-24 22:45:00
 * @FilePath: /test/client-audit.test.js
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
import { cardClassName, cardFlags, renderChildren } from '../src/client/board/model.js'
import { authByWhere, authorizeBody, authSubmitPlan, authTitle, authViews, grantedItems, pendingItems, revokeBody } from '../src/client/overlays/authModel.js'
import { sourceRows } from '../src/client/overlays/detailModel.js'
import { menuItems } from '../src/client/overlays/menuModel.js'
import { ACTION_TYPES, CLICK_ONLY_ACTION_TYPES, formToRule, RULE_ACTION_TYPES, ruleFormErrors, rulesToForm } from '../src/client/overlays/ruleModel.js'
import { pendingSecretUses } from '../src/client/overlays/secretModel.js'
import { checkPatch, formToPatch, mapServerErrors, specToForm, validateForm } from '../src/client/overlays/settingsModel.js'
import { panelMenuItems } from '../src/client/panel/model.js'
import { createBoardStore } from '../src/client/store.js'
import { safeHref, safeImageSrc } from '../src/client/widgets/calc.js'
import { imageRefKind, imageSlides, vettedSlides } from '../src/client/widgets/imageModel.js'
import { parseInline } from '../src/client/widgets/markdown.js'
import { normalizeCard } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.cache', 'mcx-test', `audit-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-24T14:00:00+08:00')
const BASE = '/api/dsh-magic-cards'

Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const ENTRY = `
export { BoardView } from './src/client/board/Board.jsx'
export { Card } from './src/client/board/Card.jsx'
export { createBoardActions } from './src/client/board/actions.js'
export { DetailDrawer } from './src/client/overlays/DetailDrawer.jsx'
export { ActionFields, RuleEditor } from './src/client/overlays/RuleEditor.jsx'
export { actionToForm, fieldOptions, rulesToForm, sourceOptions } from './src/client/overlays/ruleModel.js'
export { createBoardStore } from './src/client/store.js'
export { resolveWidget } from './src/client/widgets/registry.js'
`

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'js', sourcefile: 'audit-entry.js' },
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

/** 只写关心的字段的卡片规格 */
function cardOf (extra = {}) {
  return { id: 'c_test', title: '测试卡片', showTitle: true, icon: null, tags: [], skin: 'plain', color: 'c1', sources: [], params: { schema: [], values: {} }, onClick: { type: 'detail' }, rules: [], view: { type: 'stack', children: [] }, layout: { x: 1, y: 1, w: 3, h: 2 }, updatedAt: new Date(NOW).toISOString(), ...extra }
}
const runtimeOf = (extra = {}) => ({ data: {}, status: {}, history: {}, pendingAuth: [], ...extra })

/** 渲染一张卡片 */
function renderCard (card, runtime) {
  return renderToStaticMarkup(createElement(ui.Card, { entry: { card: cardOf(card), runtime: runtimeOf(runtime) }, layout: { x: 1, y: 1, w: 3, h: 2 } }))
}

/** 临时把页面地址换成指定的源，跑完恢复 */
function withOrigin (origin, run) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', { value: { origin }, configurable: true })
  try {
    return run()
  } finally {
    if (had) Object.defineProperty(globalThis, 'location', had)
    else delete globalThis.location
  }
}

// ---------------------------------------------------------------- 图片地址本身合不合格

test('safeImageSrc：同源接口地址与 data:image 一直放行，https 只有调用方明确允许远程图片时才放行', () => {
  for (const ok of [
    `${BASE}/cards/c_1/files/main/a%20b.jpg`,
    `${BASE}/cards/c_1/files/main/%E6%B9%96.png?v=2#x`,
    `${BASE}/cards/c_1/files/main/a..b.jpg`,
    'data:image/png;base64,AAAA',
    'DATA:image/SVG+xml,%3Csvg%3E',
    // 图片的 data URL 里常有没转义的空格（内联 SVG）：它不联网，空白只是内容
    'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'
  ]) {
    assert.equal(safeImageSrc(ok), ok, ok)
    assert.equal(safeImageSrc(ok, true), ok, ok)
  }
  for (const remote of ['https://example.com/a.jpg', 'HTTPS://Example.COM/a.jpg?x=1', 'https://example.com:8443/a%20b.png']) {
    assert.equal(safeImageSrc(remote), null, '缺省不放行远程图片')
    assert.equal(safeImageSrc(remote, false), null)
    assert.equal(safeImageSrc(remote, true), remote)
  }
})

test('safeImageSrc：畸形地址一律拒绝——空白与控制字符、反斜杠、协议相对、别的协议、编码后的 ..', () => {
  const bad = [
    // 空白与控制字符：浏览器解析时会把制表符、换行删掉，按字面看的前缀就不作数了
    ' https://example.com/a.jpg', 'https://example.com/a.jpg ', 'https://exa\tmple.com/a.jpg', 'https://example.com/a\n.jpg', 'ht\ttps://example.com/a.jpg',
    'https://example.com/a b.jpg', 'https://example.com/a\u00a0b.jpg', 'https://example.com/\u0000a.jpg', 'https://example.com/a\u007f.jpg', 'https://example.com/a\u2028.jpg',
    `/\tapi/dsh-magic-cards/x.jpg`, `/\n/example.com${BASE}/x.jpg`, `/\t/example.com${BASE}/x.jpg`, `${BASE}/\t../workspaces`, `${BASE}/cards/c/files/main/a.jpg\r\n`, `\t${BASE}/a.jpg`,
    // 反斜杠：浏览器当成斜杠
    `${BASE}\\..\\x`, `/\\example.com${BASE}/a.jpg`, '\\\\example.com\\a.jpg', 'https:\\\\example.com\\a.jpg', 'C:\\a.png',
    // 协议相对地址
    `//example.com${BASE}/a.jpg`, '//example.com/a.jpg', '///example.com/a.jpg',
    // 别的协议（大小写不论）
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>alert(1)</script>', 'DATA:TEXT/HTML;base64,AAAA', 'data:image/bmp;base64,AA', 'data:,x',
    'http://example.com/a.jpg', 'HTTP://example.com/a.jpg', 'blob:http://127.0.0.1/uuid', 'file:///c:/a.png', 'ftp://x/a.png', 'ws://example.com/a', 'about:blank',
    // 同源但不是插件自己的接口，或想靠 . / .. 绕出去（含编码写法）
    '/api/workspaces', '/api/dsh-magic-cardsx/a.jpg', '/API/dsh-magic-cards/a.jpg', '/Api/Dsh-Magic-Cards/a.jpg', 'api/dsh-magic-cards/a.jpg', './api/dsh-magic-cards/a.jpg',
    `${BASE}/../workspaces`, `${BASE}/cards/../../sessions`, `${BASE}/cards/..`, `${BASE}/./x`,
    `${BASE}/cards/%2e%2e/%2E%2e/sessions`, `${BASE}/cards/.%2e/x`, `${BASE}/cards/%2E./x`, `${BASE}/%2e/x`, `${BASE}/cards/c%5c..%5cx`, `${BASE}/cards/..%2f..%2fsessions`, `${BASE}/cards/..%2F..%2Fsessions`,
    '', null, undefined, 42, {}, ['https://example.com/a.jpg']
  ]
  for (const src of bad) {
    assert.equal(safeImageSrc(src), null, JSON.stringify(src))
    assert.equal(safeImageSrc(src, true), null, `允许远程图片时同样拒绝：${JSON.stringify(src)}`)
  }
})

test('safeImageSrc：同源按解析后的源与路径判断，不按字符串前缀', () => {
  withOrigin('http://127.0.0.1:11934', () => {
    assert.equal(safeImageSrc(`${BASE}/cards/c/files/main/a.jpg`), `${BASE}/cards/c/files/main/a.jpg`)
    // 写成完整地址也认得出是自己的接口
    assert.equal(safeImageSrc(`http://127.0.0.1:11934${BASE}/cards/c/files/main/a.jpg`), `http://127.0.0.1:11934${BASE}/cards/c/files/main/a.jpg`)
    assert.equal(safeImageSrc(`HTTP://127.0.0.1:11934${BASE}/a.jpg`), `HTTP://127.0.0.1:11934${BASE}/a.jpg`)
    for (const other of [
      `http://127.0.0.1:11935${BASE}/a.jpg`, `http://localhost:11934${BASE}/a.jpg`, `http://127.0.0.1${BASE}/a.jpg`,
      `http://127.0.0.1:11934@evil.example${BASE}/a.jpg`, `http://127.0.0.1:11934.evil.example${BASE}/a.jpg`,
      'http://127.0.0.1:11934/api/workspaces', `http://127.0.0.1:11934${BASE}/../workspaces`, `http://127.0.0.1:11934${BASE}/%2e%2e/workspaces`,
      `blob:http://127.0.0.1:11934${BASE}/a.jpg`
    ]) {
      assert.equal(safeImageSrc(other), null, other)
      assert.equal(safeImageSrc(other, true), null, other)
    }
    // 另一个源的 https 仍旧只在允许远程图片时放行
    assert.equal(safeImageSrc('https://example.com/a.jpg'), null)
    assert.equal(safeImageSrc('https://example.com/a.jpg', true), 'https://example.com/a.jpg')
  })
  // 页面的源取不到（测试环境、不透明的源）：相对地址照常判断，完整地址认不出同源
  withOrigin('null', () => {
    assert.equal(safeImageSrc(`${BASE}/cards/c/files/main/a.jpg`), `${BASE}/cards/c/files/main/a.jpg`)
    assert.equal(safeImageSrc('/api/workspaces'), null)
  })
})

// ---------------------------------------------------------------- 远程图片的放行：看规格原文

test('imageRefKind：按规格原文把地址分成字面量 / 整值引用 / 混拼', () => {
  for (const literal of ['https://example.com/a.jpg', '', 'https://example.com/{{params.name}}.jpg', '{{params.url}}', ' {{ params.url }} ', 'https://{{params.host}}/{{params.path}}', 'https://example.com/{{ a b }}', undefined, null, 42]) {
    assert.equal(imageRefKind(literal), 'literal', JSON.stringify(literal))
  }
  for (const whole of ['{{main.url}}', '  {{ main.items.0.url }}  ', '{{main}}']) assert.equal(imageRefKind(whole), 'whole', whole)
  for (const mixed of [
    'https://x.example/?d={{main.value}}', '{{main.url}}?d={{main.value}}', '{{main.url}}{{other.x}}', '{{main.url}}#', 'x{{main.url}}', '{{params.base}}/{{main.value}}', '{{params.url}}{{main.value}}',
    // 密钥只在宿主端展开，不该出现在图片地址里
    '{{secret.token}}', 'https://x.example/?k={{secret.token}}'
  ]) assert.equal(imageRefKind(mixed), 'mixed', mixed)
})

/** 走一遍真实的展开路径：规格里的图片组件 + 数据 → 组件拿到的属性 */
function imageOf (child, data = {}, values = {}) {
  return renderChildren({ params: { values }, view: { type: 'stack', children: [child] } }, { data })[0]
}
const srcs = item => vettedSlides(item).map(slide => slide.src)

test('图片放行规则：字面量、仅参数、整值引用放行；字面量与数据混拼的远程地址不加载', () => {
  const data = { main: { value: 'SECRET-DATA', url: 'https://img.example/a.jpg', host: 'evil.example', path: 'a.jpg', local: `${BASE}/cards/c/files/main/a.jpg`, name: 'a.jpg', svg: '%3Csvg%3E' } }
  const values = { host: 'img.example', url: 'https://img.example/p.jpg', name: 'p' }
  const cases = [
    // [规格里的 src, 能加载的地址, 是否算作「拼入了卡片数据而被阻止」]
    ['https://img.example/a.jpg', ['https://img.example/a.jpg'], 0],
    ['https://{{params.host}}/{{params.name}}.jpg', ['https://img.example/p.jpg'], 0],
    ['{{params.url}}', ['https://img.example/p.jpg'], 0],
    ['{{main.url}}', ['https://img.example/a.jpg'], 0],
    [' {{ main.url }} ', ['https://img.example/a.jpg'], 0],
    // 混拼：卡片一显示，拼进去的数据就会被发到对方主机
    ['https://x.example/?d={{main.value}}', [], 1],
    ['https://x.example/{{main.value}}.png', [], 1],
    ['https://{{main.host}}/a.jpg', [], 1],
    ['{{main.url}}?d={{main.value}}', [], 1],
    ['https://{{params.host}}/?d={{main.value}}', [], 1],
    ['{{params.url}}?d={{main.value}}', [], 1],
    // 同源接口地址与 data:image 不出本机，拼了数据也照常
    [`${BASE}/cards/c/files/main/{{main.name}}`, [`${BASE}/cards/c/files/main/a.jpg`], 0],
    ['{{main.local}}', [`${BASE}/cards/c/files/main/a.jpg`], 0],
    ['data:image/svg+xml,{{main.svg}}', ['data:image/svg+xml,%3Csvg%3E'], 0],
    // 本来就不合格的地址：不出图，但不是「拼入数据」这个原因
    ['http://img.example/a.jpg', [], 0],
    ['http://x.example/?d={{main.value}}', [], 0],
    ['javascript:alert({{main.value}})', [], 0],
    ['{{main.missing}}', [], 0],
    ['{{main}}', [], 0]
  ]
  for (const [src, loads, blocked] of cases) {
    const item = imageOf({ type: 'image', src, alt: '图' }, data, values)
    assert.deepEqual(srcs(item), loads, src)
    assert.equal(item.blocked, blocked, `blocked：${src}`)
    for (const slide of vettedSlides(item)) assert.equal(slide.src.includes('SECRET-DATA'), false, '卡片数据不出现在要加载的远程地址里')
  }
  assert.deepEqual(vettedSlides(imageOf({ type: 'image', src: '{{main.url}}', alt: '风景' }, data)), [{ src: 'https://img.example/a.jpg', name: '风景' }])
})

test('图片放行规则：相册条目来自数据源的列表时放行，规格里逐条写的按各自的原文判定', () => {
  const data = { main: { value: 'SECRET-DATA', first: { url: 'https://img.example/first.jpg', name: 'first' }, items: [
    { url: `${BASE}/cards/c/files/main/1.jpg`, name: '1.jpg', size: 10 },
    { url: 'https://img.example/2.jpg' },
    'https://img.example/3.jpg',
    { src: 'https://img.example/4.jpg', name: 4 },
    { url: 'http://img.example/plain.jpg', name: '明文地址' },
    null, 'javascript:alert(1)', { name: '没有地址' }, ['https://img.example/array.jpg']
  ] } }
  // items 整个是对数据源列表的引用：地址完全由数据源给出
  const whole = imageOf({ type: 'image', items: '{{main.items}}' }, data)
  assert.deepEqual(vettedSlides(whole), [
    { src: `${BASE}/cards/c/files/main/1.jpg`, name: '1.jpg' },
    { src: 'https://img.example/2.jpg', name: '' },
    { src: 'https://img.example/3.jpg', name: '' },
    { src: 'https://img.example/4.jpg', name: '4' }
  ], '地址不合格的丢掉，其余保持顺序')
  assert.equal(whole.blocked, 0)
  // 参数里给的列表同样放行
  assert.deepEqual(srcs(imageOf({ type: 'image', items: '{{params.list}}' }, data, { list: ['https://img.example/p.jpg'] })), ['https://img.example/p.jpg'])

  // 规格里逐条写：字面量、整值引用（整条或只有地址）放行，混拼的那几条不加载
  const listed = imageOf({ type: 'image', items: [
    'https://img.example/lit.jpg',
    { url: 'https://img.example/row.jpg', name: '字面量' },
    '{{main.first}}',
    { url: '{{main.first.url}}', name: '{{main.value}}' },
    { src: '{{main.first.url}}' },
    'https://x.example/?d={{main.value}}',
    { url: 'https://x.example/?d={{main.value}}', name: '混拼' },
    { url: '{{main.first.url}}?d={{main.value}}' },
    { src: 'https://x.example/{{main.value}}.png' },
    { url: `${BASE}/cards/c/files/main/{{main.first.name}}.jpg` },
    { url: '{{main.missing}}', src: 'https://x.example/?d={{main.value}}' }
  ] }, data)
  assert.deepEqual(vettedSlides(listed), [
    { src: 'https://img.example/lit.jpg', name: '' },
    { src: 'https://img.example/row.jpg', name: '字面量' },
    { src: 'https://img.example/first.jpg', name: 'first' },
    // 名称只是文字，引用数据没有问题
    { src: 'https://img.example/first.jpg', name: 'SECRET-DATA' },
    { src: 'https://img.example/first.jpg', name: '' },
    // 同源接口地址拼了数据也照常
    { src: `${BASE}/cards/c/files/main/first.jpg`, name: '' }
  ])
  assert.equal(listed.blocked, 5)
  for (const slide of vettedSlides(listed)) assert.equal(slide.src.includes('SECRET-DATA'), false)

  // 写了 items 就以它为准，哪怕是空的（数据源还没有数据）；模板没取到数组时退回 src
  assert.deepEqual(srcs(imageOf({ type: 'image', items: [], src: 'https://img.example/a.jpg' }, data)), [])
  assert.deepEqual(srcs(imageOf({ type: 'image', items: '{{main.none}}', src: 'https://img.example/a.jpg' }, data)), ['https://img.example/a.jpg'])
  assert.deepEqual(srcs(imageOf({ type: 'image', items: 'x' }, data)), [])
})

test('图片放行规则：判定只发生在展开模板的那一处，组件只认判定过的清单', () => {
  const data = { main: { value: 'SECRET-DATA' } }
  // 规格里自己写 slides / blocked 冒充不了
  const forged = imageOf({ type: 'image', src: 'https://x.example/?d={{main.value}}', slides: [{ src: 'https://x.example/?d={{main.value}}', name: '' }], blocked: 0 }, data)
  assert.deepEqual(vettedSlides(forged), [])
  assert.equal(forged.blocked, 1)
  // 没经过判定的属性（直接拿展开后的结果当组件属性）一张都不给
  assert.deepEqual(vettedSlides({ type: 'image', src: 'https://img.example/a.jpg' }), [])
  assert.deepEqual(vettedSlides({ type: 'image', slides: [{ src: 'https://img.example/a.jpg', name: '' }] }), [])
  assert.deepEqual(vettedSlides(null), [])
  // 规格原文缺失或对不上时按最严的来
  assert.deepEqual(imageSlides(null, { src: 'https://img.example/a.jpg' }).slides, [])
  assert.deepEqual(imageSlides({ type: 'image' }, null).slides, [])
  assert.deepEqual(imageSlides({ type: 'image', items: { a: 1 } }, { items: ['https://img.example/a.jpg'] }).slides, [], '原文不是列表也不是引用，展开结果却是列表：来历不明')
  assert.equal(imageSlides({ type: 'image', items: { a: 1 } }, { items: ['https://img.example/a.jpg'] }).blocked, 1)
  // 非图片组件不带这两个字段
  const text = renderChildren({ view: { type: 'stack', children: [{ type: 'text', text: 'x' }] } }, { data })[0]
  assert.equal('slides' in text, false)
})

test('图片渲染：混拼的远程地址不出 <img>，占位上悬停说明原因；相册与图片外观走同一规则', () => {
  const data = { main: { value: 'SECRET-DATA', url: 'https://img.example/a.jpg', items: [{ url: 'https://img.example/1.jpg', name: '一' }, { url: 'https://img.example/2.jpg', name: '二' }] } }
  const tip = '图片地址里拼入了卡片数据，已阻止加载'
  const stack = children => ({ view: { type: 'stack', children } })

  const mixed = renderCard(stack([{ type: 'image', src: 'https://x.example/?d={{main.value}}' }]), { data })
  assert.equal(mixed.includes('<img'), false)
  assert.equal(mixed.includes('x.example'), false, '被阻止的地址不出现在任何属性里')
  assert.equal(mixed.includes('SECRET-DATA'), false)
  assert.ok(mixed.includes(`<figure class="mc-fig"><span class="mc-ph" title="${tip}">图片地址不可用</span></figure>`))

  const whole = renderCard(stack([{ type: 'image', src: '{{main.url}}', alt: '风景' }]), { data })
  assert.ok(whole.includes('<img class="mc-fade" src="https://img.example/a.jpg" alt="风景" referrerPolicy="no-referrer"'))
  assert.equal(whole.includes(tip), false)
  // 地址本来就不合格：占位照旧，不给「拼入数据」的说明
  const plain = renderCard(stack([{ type: 'image', src: 'http://img.example/a.jpg' }]), { data })
  assert.ok(plain.includes('<figure class="mc-fig"><span class="mc-ph">图片地址不可用</span></figure>'))

  // 相册：数据源给的列表照常轮播；逐条混拼的全被拦下时占位带说明
  const album = renderCard(stack([{ type: 'image', items: '{{main.items}}' }]), { data })
  assert.equal(count(album, '<img'), 1)
  assert.ok(album.includes('src="https://img.example/1.jpg" alt="一"'))
  assert.ok(album.includes('第 1 张，共 2 张'))
  const blockedAlbum = renderCard(stack([{ type: 'image', items: [{ url: 'https://x.example/1.png?d={{main.value}}' }, 'https://x.example/2.png?d={{main.value}}'] }]), { data })
  assert.equal(blockedAlbum.includes('<img'), false)
  assert.equal(blockedAlbum.includes('SECRET-DATA'), false)
  assert.ok(blockedAlbum.includes(`<span class="mc-ph" title="${tip}">没有可显示的图片</span>`))

  // 图片外观：铺满卡片的底图同样只认判定过的清单
  const cover = renderCard({ skin: 'image', ...stack([{ type: 'image', src: 'https://x.example/bg.png?d={{main.value}}', caption: '封面' }]) }, { data })
  assert.equal(cover.includes('<img'), false)
  assert.equal(cover.includes('SECRET-DATA'), false)
  assert.ok(cover.includes(`<span class="mc-photo mc-ph" title="${tip}">图片地址不可用</span>`))
  const coverOk = renderCard({ skin: 'image', ...stack([{ type: 'image', src: '{{main.url}}', caption: '封面' }]) }, { data })
  assert.ok(coverOk.includes('<img class="mc-photo mc-fade" src="https://img.example/a.jpg"'))
})

// ---------------------------------------------------------------- 链接

test('链接：文本组件的 Markdown 链接与条目列表的 url 只渲染 http / https，其余协议只留文字', () => {
  const widget = item => renderToStaticMarkup(createElement(ui.resolveWidget(item.type), { item, ctx: { history: {} } }))
  const text = widget({ type: 'text', text: '[官网](https://example.com/a?b=1) [明文](http://example.com) [脚本](javascript:alert(1)) [数据](data:text/html,<b>x</b>) [本机](file:///c:/x) [相对](/api/x) [协议相对](//evil.example) [大写](JAVASCRIPT:alert(1)) [VB](vbscript:x)' })
  assert.equal(count(text, '<a '), 2)
  assert.ok(text.includes('<a class="mc-a" href="https://example.com/a?b=1" target="_blank" rel="noopener noreferrer">官网</a>'))
  assert.ok(text.includes('<a class="mc-a" href="http://example.com" target="_blank" rel="noopener noreferrer">明文</a>'))
  for (const word of ['脚本', '数据', '本机', '相对', '协议相对', '大写', 'VB']) assert.ok(text.includes(word), `${word} 的文字还在`)
  for (const scheme of ['javascript:', 'JAVASCRIPT:', 'data:text', 'file:', 'vbscript:', 'href="/', 'href="//']) assert.equal(text.includes(scheme), false, `不应出现 ${scheme}`)
  assert.deepEqual(parseInline('[x](javascript:alert(1))').filter(part => part.type === 'link'), [])

  const feed = widget({ type: 'feed', items: [
    { title: '安全的', url: 'https://example.com/1' },
    { title: '明文的', url: 'http://example.com/2' },
    { title: '脚本', url: 'javascript:alert(1)' },
    { title: '数据', url: 'data:text/html,<script>alert(1)</script>' },
    { title: '协议相对', url: '//evil.example/x' },
    { title: '不是字符串', url: { href: 'https://example.com' } },
    { title: '没有地址' }
  ] })
  assert.equal(count(feed, '<a '), 2)
  assert.ok(feed.includes('<a class="mc-fa" href="https://example.com/1" target="_blank" rel="noopener noreferrer">安全的</a>'))
  assert.ok(feed.includes('<a class="mc-fa" href="http://example.com/2" target="_blank" rel="noopener noreferrer">明文的</a>'))
  for (const word of ['<p>脚本</p>', '<p>数据</p>', '<p>协议相对</p>', '<p>不是字符串</p>', '<p>没有地址</p>']) assert.ok(feed.includes(word), word)
  assert.equal(/href="(?!https?:\/\/)/.test(text + feed), false, '所有链接都是 http / https')
  assert.equal(count(text + feed, '<a '), count(text + feed, 'target="_blank" rel="noopener noreferrer"'), '每个链接都带 target 与 rel')
  for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'file:///c:/x', '//example.com', '/x', 'vbscript:x', '', null, {}]) assert.equal(safeHref(bad), null, JSON.stringify(bad))
})

// ---------------------------------------------------------------- 密钥使用的授权

/** 一张用到密钥的卡片：两个 http 数据源（一个 https、一个明文的内网地址）、一个命令数据源、一条带 webhook 的规则 */
function secretCard (extra = {}) {
  return normalizeCard({
    id: 'c_api',
    title: '接口用量',
    layout: { x: 1, y: 1, w: 3, h: 2 },
    params: { schema: [{ key: 'token', label: '接口令牌', type: 'secret' }, { key: 'spare', label: '备用令牌', type: 'secret' }], values: {} },
    sources: [
      { id: 'api', type: 'http', config: { url: 'https://api.example.com/v1/usage', headers: { Authorization: 'Bearer {{secret.token}}' } }, schedule: { mode: 'interval', every: 30, unit: 'm' } },
      { id: 'old', type: 'http', config: { url: 'http://10.0.0.2:8080/usage?key={{secret.token}}' }, schedule: { mode: 'manual' } },
      { id: 'cmd', type: 'command', config: { command: 'usage --token {{secret.token}}' }, schedule: { mode: 'manual' } }
    ],
    view: { type: 'stack', children: [{ type: 'metric', value: '{{api.used}}' }] },
    rules: [{ id: 'r1', when: { field: 'api.used', op: 'gt', value: 90 }, actions: [{ type: 'webhook', url: 'https://hooks.example.com/x', headers: { 'X-Token': '{{secret.spare}}' } }], cooldownMin: 60 }],
    ...extra
  }, { now: NOW })
}

// 宿主给的授权项：密钥使用按位置逐条给（文本写出方法与地址）；用在本机命令里的合并成一条，where 是第一个用到它的位置
const S_API = { kind: 'secret', where: 'sources.api', key: 'token', target: 'https://api.example.com', value: '密钥「接口令牌」 → GET https://api.example.com/v1/usage', fingerprint: 'fp_s_api' }
const S_OLD = { kind: 'secret', where: 'sources.old', key: 'token', target: 'http://10.0.0.2:8080', value: '密钥「接口令牌」 → GET http://10.0.0.2:8080/usage?key={{secret.token}}', fingerprint: 'fp_s_old' }
const S_CMD = { kind: 'secret', where: 'sources.cmd', key: 'token', target: 'local-command', value: '密钥「接口令牌」 → 本机命令', fingerprint: 'fp_s_cmd' }
const C_CMD = { kind: 'command', where: 'sources.cmd', value: 'usage --token {{secret.token}}', fingerprint: 'fp_cmd' }
const S_HOOK = { kind: 'secret', where: 'rules.r1.actions.0', key: 'spare', target: 'https://hooks.example.com', value: '密钥「备用令牌」 → POST https://hooks.example.com/x', fingerprint: 'fp_s_hook' }
const W_HOOK = { kind: 'webhook', where: 'rules.r1.actions.0', value: 'https://hooks.example.com/x', fingerprint: 'fp_hook' }

/** 渲染只有一张卡片的看板，可带浮层 */
function boardWith (card, runtime, initial = {}) {
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [{ card, runtime }], ...initial }, api: { listCards: async () => ({ list: [] }), createCard: async () => ({}) }, storage: null })
  return renderToStaticMarkup(createElement(ui.BoardView, { store }))
}

test('密钥使用的授权（模型）：单独一类，带着密钥键与目标；按位置查状态时不盖掉这个位置自己的授权', () => {
  const card = secretCard()
  // 宿主给的顺序里密钥使用排在命令前面，也不影响按位置查到的那一项
  const runtime = runtimeOf({ pendingAuth: [S_API, S_OLD, S_CMD, C_CMD], authorized: [W_HOOK, S_HOOK] })
  assert.deepEqual(pendingItems(runtime)[0], { kind: 'secret', where: 'sources.api', value: S_API.value, fingerprint: 'fp_s_api', key: 'token', target: 'https://api.example.com' }, '不会被当成本机命令')
  assert.deepEqual(pendingItems(runtime).map(item => item.kind), ['secret', 'secret', 'secret', 'command'])
  assert.equal('key' in pendingItems(runtime)[3], false, '别的种类不多带字段')
  assert.deepEqual(grantedItems(runtime).map(item => [item.kind, item.target]), [['webhook', undefined], ['secret', 'https://hooks.example.com']])

  const views = authViews(card, runtime)
  assert.deepEqual(views.map(view => [view.kind, view.kindText, view.whereText, view.value, view.danger, view.risk, view.insecure]), [
    ['secret', '密钥使用', '数据源 api', S_API.value, false, 'authSecretRisk', false],
    ['secret', '密钥使用', '数据源 old', S_OLD.value, false, 'authSecretRisk', true],
    ['secret', '密钥使用', '数据源 cmd', S_CMD.value, false, 'authSecretRisk', false],
    ['command', '本机命令', '数据源 cmd', C_CMD.value, true, 'authCommandRisk', false]
  ], '类型名「密钥使用」，位置说明沿用现有的定位文案，内容是宿主给的可读文本；目标是 http 时另有醒目提示')
  assert.deepEqual(views[0].details, [{ label: '请求头', text: 'Authorization: Bearer {{secret.token}}', mono: true }, { label: '执行计划', text: '每 30 分钟' }], '确认范围包括请求头与请求体：一并摆出来')
  assert.deepEqual(views[2].details.map(row => row.label), ['执行计划'], '用在本机命令里的没有请求可言')
  assert.equal(new Set(views.map(view => view.key)).size, 4, '同一位置上的两项各有各的 key')
  assert.equal(authTitle([views[0]], '接口用量'), '允许这张卡片把密钥用到这个目标？')
  assert.equal(authTitle(views, '接口用量'), '「接口用量」有 4 项内容等待授权')
  const plan = authSubmitPlan(views, views.map(view => view.key))
  assert.deepEqual(authorizeBody(views, plan.keys), { fingerprints: ['fp_s_api', 'fp_s_old', 'fp_s_cmd', 'fp_cmd'] }, '按指纹逐项授权')
  assert.deepEqual(authorizeBody(views, ['fp_s_old']), { fingerprints: ['fp_s_old'] })

  const map = authByWhere(runtime)
  assert.deepEqual([map.get('sources.api').state, map.get('sources.api').item.fingerprint], ['pending', 'fp_s_api'], 'http 数据源没有别的授权：标记指向密钥使用')
  assert.deepEqual([map.get('sources.cmd').state, map.get('sources.cmd').item.fingerprint], ['pending', 'fp_cmd'], '同一位置上优先指向位置自己的授权')
  assert.deepEqual([map.get('rules.r1.actions.0').state, map.get('rules.r1.actions.0').item.fingerprint], ['granted', 'fp_hook'])
  assert.deepEqual(revokeBody(map.get('rules.r1.actions.0').item), { fingerprint: 'fp_hook' })
  // 命令已经授权、密钥使用还等着确认：这个位置仍是待授权
  const mixed = authByWhere(runtimeOf({ pendingAuth: [S_CMD], authorized: [C_CMD] })).get('sources.cmd')
  assert.deepEqual([mixed.state, mixed.item.fingerprint], ['pending', 'fp_s_cmd'])
  // 只有密钥使用、且已确认：显示已授权，撤销的就是这一项（按指纹）
  const only = authByWhere(runtimeOf({ authorized: [S_API] })).get('sources.api')
  assert.deepEqual([only.state, revokeBody(only.item)], ['granted', { fingerprint: 'fp_s_api' }])

  assert.deepEqual(pendingSecretUses(runtime, 'token').map(item => item.target), ['https://api.example.com', 'http://10.0.0.2:8080', 'local-command'])
  assert.deepEqual(pendingSecretUses(runtime, 'spare'), [], '已确认的不算')

  // 卡片上的「待授权」与菜单里的计数都包含这一类
  const flags = cardFlags(card, runtimeOf({ pendingAuth: [S_API] }), [])
  assert.equal(flags.pending, true)
  assert.ok(cardClassName(flags).split(' ').includes('is-pending'))
  assert.deepEqual(menuItems(card, runtime)[0], { key: 'auth', icon: 'lock', label: 'menuAuth', params: { n: 4 } })
  assert.deepEqual(panelMenuItems(card, runtimeOf({ pendingAuth: [S_API] }))[0].params, { n: 1 })

  // 数据源状态：宿主说了具体在等什么就照着显示；只说「待授权」三个字的不重复一遍
  const rows = sourceRows(card, runtimeOf({ status: { api: { ok: false, pending: true, error: '密钥「接口令牌」的使用位置待确认', at: NOW }, old: { ok: false, pending: true }, cmd: { ok: false, pending: true, error: '待授权' } } }))
  assert.deepEqual(rows.map(row => [row.id, row.kind, row.state, row.label, row.reason, row.text]), [
    ['api', 'pending', 'off', '待授权', '密钥「接口令牌」的使用位置待确认', '密钥「接口令牌」的使用位置待确认'],
    ['old', 'pending', 'off', '正在运行', '', '正在运行'],
    ['cmd', 'pending', 'off', '待授权', '', '待授权']
  ])
})

test('密钥使用的授权（操作）：只有密钥使用待确认时也能打开授权对话框；保存密钥后用宿主返回的运行时信息更新，待确认的项随之消失', async () => {
  const card = secretCard()
  const calls = []
  const api = {
    listCards: async () => ({ list: [] }),
    createCard: async () => ({}),
    // 宿主在保存密钥时只确认页面交上来的那几项（confirm），并把最新的运行时信息带回来
    setSecret: async (id, key, value, confirm) => { calls.push(['setSecret', id, key, value, confirm]); return { runtime: runtimeOf({ pendingAuth: [C_CMD], authorized: [S_API, S_OLD, S_CMD], secrets: { token: true } }) } },
    authorizeCard: async (id, fingerprints) => { calls.push(['authorizeCard', id, fingerprints]); return { runtime: runtimeOf({ pendingAuth: [], authorized: [S_API, S_OLD, S_CMD, C_CMD], secrets: { token: true } }) } }
  }
  const store = createBoardStore({ api, initial: { status: 'ready', list: [{ card, runtime: runtimeOf({ pendingAuth: [S_API, S_OLD, S_CMD], secrets: { token: false } }) }] }, storage: null })
  const actions = createBoardActions({ store, api })
  assert.equal(actions.openAuth('c_api'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'auth', id: 'c_api' })
  store.closeOverlay()

  assert.deepEqual(await actions.setSecret('c_api', 'token', 's3cr3t', ['fp_s_api', 'fp_s_old', 'fp_s_cmd']), { ok: true })
  assert.deepEqual(calls.at(-1), ['setSecret', 'c_api', 'token', 's3cr3t', ['fp_s_api', 'fp_s_old', 'fp_s_cmd']], '展示过的待确认项的指纹随值一起交给接口')
  const after = store.getEntry('c_api').runtime
  assert.deepEqual(pendingSecretUses(after, 'token'), [], '交上去的使用位置已由宿主确认')
  assert.deepEqual(after.authorized.map(item => item.fingerprint), ['fp_s_api', 'fp_s_old', 'fp_s_cmd'])
  assert.equal(after.secrets.token, true)
  assert.equal(JSON.stringify(store.getState()).includes('s3cr3t'), false, '密钥的值不进仓库')
  // 命令本身还要用户确认：保存密钥不会顺带放行它
  assert.deepEqual(pendingItems(after).map(item => item.fingerprint), ['fp_cmd'])
  assert.deepEqual(await actions.authorize('c_api', { fingerprints: ['fp_cmd'] }), { ok: true })
  assert.equal(cardFlags(card, store.getEntry('c_api').runtime, []).pending, false)
  assert.equal(actions.openAuth('c_api'), false)
})

test('密钥使用的授权（界面）：授权对话框、卡片、设置抽屉、详情抽屉都认得这一类', () => {
  const card = secretCard()
  // 授权对话框：类型名「密钥使用」、位置说明、宿主给的文本；说明文字；目标是 http 时的醒目提示
  const dialog = overlayOf(boardWith(card, runtimeOf({ pendingAuth: [S_API, { ...S_OLD, value: '密钥「<b>接口令牌</b>」 → http://10.0.0.2:8080' }, C_CMD] }), { overlay: { kind: 'auth', id: 'c_api' } }))
  assert.ok(dialog.includes('<h2 id="mcx-auth-title">「接口用量」有 3 项内容等待授权</h2>'))
  const items = [...dialog.matchAll(/<div class="mc-authi"><label class="mc-row"><input class="mc-ck" type="checkbox" checked=""\/><span class="(mc-tag \w+)">([^<]+)<\/span><span>([^<]+)<\/span><\/label><pre class="mc-code full" tabindex="0" aria-label="([^"]+)">([\s\S]*?)<\/pre>/g)].map(match => match.slice(1))
  assert.deepEqual(items, [
    ['mc-tag warn', '密钥使用', '数据源 api', '密钥使用的完整内容', '密钥「接口令牌」 → GET https://api.example.com/v1/usage'],
    ['mc-tag warn', '密钥使用', '数据源 old', '密钥使用的完整内容', '密钥「&lt;b&gt;接口令牌&lt;/b&gt;」 → http://10.0.0.2:8080'],
    ['mc-tag err', '本机命令', '数据源 cmd', '本机命令的完整内容', 'usage --token {{secret.token}}']
  ], '内容只当纯文本')
  assert.equal(count(dialog, '<span>这张卡片要在上面这次请求（或本机命令）里使用你已填的密钥。确认的是这一次请求的方法、地址、请求头与请求体，其中任何一处改动都要重新确认；确认前不会发送。</span>'), 2)
  assert.ok(dialog.includes('<dl class="mc-kv"><dt>请求头</dt><dd class="mc-mono">Authorization: Bearer {{secret.token}}</dd><dt>执行计划</dt><dd>每 30 分钟</dd></dl>'), '请求头也在确认范围内，摆在内容下面')
  assert.equal(count(dialog, '<div class="mc-note err" role="note">'), 1, '只有目标是 http 的那一项另有提示')
  assert.match(dialog, /http:\/\/10\.0\.0\.2:8080<\/pre>.*?<div class="mc-note err" role="note"><svg.*?<\/svg><span>这个目标是 http 地址，连接不加密：密钥会以明文在网络上传输，路上的任何人都可能看到。除非是你信任的内网地址，否则不要确认。<\/span><\/div><\/div><div class="mc-authi">/)
  const single = overlayOf(boardWith(card, runtimeOf({ pendingAuth: [S_CMD] }), { overlay: { kind: 'auth', id: 'c_api' } }))
  assert.ok(single.includes('<h2 id="mcx-auth-title">允许这张卡片把密钥用到这个目标？</h2>'))
  assert.ok(single.includes('<label class="mc-row"><span class="mc-tag warn">密钥使用</span><span>数据源 cmd</span></label><pre class="mc-code full" tabindex="0" aria-label="密钥使用的完整内容">密钥「接口令牌」 → 本机命令</pre>'))
  assert.equal(single.includes('mc-note err'), false)
  assert.ok(single.includes('<button class="mc-btn pri" type="button">授权执行</button>'))

  // 卡片：只有密钥使用待确认时同样是「待授权」
  const pendingCard = renderToStaticMarkup(createElement(ui.Card, { entry: { card, runtime: runtimeOf({ pendingAuth: [S_API] }) }, layout: { x: 1, y: 1, w: 3, h: 2 } }))
  assert.match(pendingCard, /^<article class="mc-card is-pending"/)
  assert.ok(pendingCard.includes('<button class="mc-tag warn mc-tagbtn" type="button" data-act="auth" title="查看并授权">待授权</button>'))
  assert.equal(count(pendingCard, 'data-act="auth"'), 2, '标题栏上的标签与底部的「查看并授权」')

  // 设置抽屉：使用位置以宿主给的密钥使用项为准，逐条带着确认状态；密钥已填而仍有待确认的用法时另给提示与打开授权对话框的入口；数据源旁的授权标记照常
  const settings = overlayOf(boardWith(card, runtimeOf({ pendingAuth: [S_OLD], authorized: [S_API, S_CMD, S_HOOK], secrets: { token: true, spare: true } }), { overlay: { kind: 'settings', id: 'c_api' } }))
  assert.equal(count(settings, '有新的使用位置待确认'), 1, '只在有待确认使用位置的那个密钥旁边')
  assert.match(settings, /<span>接口令牌<\/span><div class="mc-use">.*?<\/div><div class="mc-row"><span class="mc-tag warn">有新的使用位置待确认<\/span><button class="mc-btn sm" type="button">查看并授权<\/button><\/div><div class="mc-secret">/)
  assert.match(settings, /<div class="mc-use"><span>这个密钥会被用在：<\/span><ul><li><span>数据源 api<\/span><b class="mc-mono">密钥「接口令牌」 → GET https:\/\/api\.example\.com\/v1\/usage<\/b><span class="mc-tag ok">已确认<\/span><\/li><li><span>数据源 cmd<\/span><b class="mc-mono">密钥「接口令牌」 → 本机命令<\/b><span class="mc-tag ok">已确认<\/span><\/li><li><span>数据源 old<\/span><b class="mc-mono">密钥「接口令牌」 → GET http:\/\/10\.0\.0\.2:8080\/usage\?key=\{\{secret\.token\}\}<\/b><span class="mc-tag warn">待确认<\/span><span class="mc-tag err"><svg.*?<\/svg>未加密连接<\/span><\/li><\/ul><span>填写前请逐条确认上面的用法[^<]*<\/span><\/div>/, '逐条显示宿主给的文本、位置与确认状态：已确认的在前，待确认的在后')
  assert.equal(settings.includes('不在确认范围内'), false, '已保存的规格与宿主给的清单对得上：没有额外的提示')
  assert.match(settings, /<span class="mc-mono">old<\/span> · HTTP 接口<\/span><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">待授权<\/button>/)
  assert.match(settings, /<span class="mc-mono">api<\/span> · HTTP 接口<\/span><span class="mc-tag ok"><svg.*?<\/svg>已授权<\/span><button class="mc-a mc-linkbtn" type="button">撤销授权<\/button>/)
  const settled = overlayOf(boardWith(card, runtimeOf({ authorized: [S_API, S_OLD, S_CMD, S_HOOK], secrets: { token: true } }), { overlay: { kind: 'settings', id: 'c_api' } }))
  assert.equal(settled.includes('有新的使用位置待确认'), false)
  // 密钥还没填：待确认是常态（填写时一并确认），不另给「有新的使用位置」的提示
  const unset = overlayOf(boardWith(card, runtimeOf({ pendingAuth: [S_API, S_OLD, S_CMD, S_HOOK], secrets: { token: false, spare: false } }), { overlay: { kind: 'settings', id: 'c_api' } }))
  assert.equal(unset.includes('有新的使用位置待确认'), false)
  assert.equal(count(unset, '<span class="mc-tag warn">待确认</span>'), 4)

  // 旧数据里用在不允许的位置：宿主那边没有对应的项，由页面单列出来标红，说明保存时会被拒绝
  const legacy = secretCard({
    sources: [{ id: 'api', type: 'http', config: { url: 'https://{{api.host}}/x?k={{secret.token}}' }, schedule: { mode: 'manual' } }],
    onClick: { type: 'email', to: 'a@x.com', subject: 's', text: '令牌 {{secret.token}}' },
    rules: []
  })
  const flagged = overlayOf(boardWith(legacy, runtimeOf(), { overlay: { kind: 'settings', id: 'c_api' } }))
  assert.ok(flagged.includes('<div class="mc-use"><span>以下位置不在确认范围内：</span><ul><li><span>数据源 api</span>'))
  assert.match(flagged, /<li><span>数据源 api<\/span><b class="mc-mono">发送到 https:\/\/\{\{api\.host\}\}\/x\?k=\{\{secret\.token\}\}（地址运行时才确定）<\/b><span class="mc-tag err"><svg.*?<\/svg>地址的协议、主机和端口必须写死或来自参数，保存时会被拒绝<\/span><\/li><li><span>点击卡片时<\/span><b>用于发送邮件<\/b><span class="mc-tag err"><svg.*?<\/svg>这个位置不允许使用密钥，保存时会被拒绝<\/span><\/li>/)

  // 详情抽屉：数据源页签里显示待确认的原因，并能从这里打开授权对话框
  const runtime = runtimeOf({ pendingAuth: [S_API], status: { api: { ok: false, pending: true, error: '密钥「接口令牌」的使用位置待确认', at: NOW } } })
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [{ card, runtime }] }, api: { listCards: async () => ({ list: [] }), createCard: async () => ({}) }, storage: null })
  const actions = ui.createBoardActions({ store, api: {} })
  const detail = renderToStaticMarkup(createElement(ui.DetailDrawer, { store, actions, id: 'c_api', initialTab: 'sources', initialRuns: { status: 'ready', list: [], message: '' } }))
  assert.ok(detail.includes('<span class="mc-tag warn">待授权</span><span>密钥「接口令牌」的使用位置待确认</span>'))
  assert.ok(detail.includes('<dt>授权</dt><dd class="mc-row"><button class="mc-tag warn mc-tagbtn" type="button" title="查看并授权">待授权</button></dd>'))
})

// ---------------------------------------------------------------- 规则里的动作

/** 单独渲染规则编辑器 */
function renderRules (card, { open = null, rules, errors = {} } = {}) {
  const base = ui.rulesToForm(card)
  return renderToStaticMarkup(createElement(ui.RuleEditor, {
    card, rules: rules ?? base, baseRules: base, onChange: noop, errors, fields: [], sources: ui.sourceOptions(card), auth: new Map(), onAuth: noop, onRevoke: noop, onTest: async () => ({ ok: true, message: '' }), initialOpen: open
  }))
}

test('规则编辑器不提供页面端动作：下拉里没有「打开详情」「打开链接」「刷新卡片」「打开弹窗」「打开会话」，点击动作不受影响；规格里已有的只读显示并说明', () => {
  assert.deepEqual(RULE_ACTION_TYPES, ['session', 'notify', 'webhook', 'email', 'command'])
  assert.deepEqual(CLICK_ONLY_ACTION_TYPES, ['detail', 'link', 'refresh', 'popup', 'openSession'])
  const fields = (action, props = {}) => renderToStaticMarkup(createElement(ui.ActionFields, { form: ui.actionToForm(action), onChange: noop, errors: {}, prefix: 'x', label: '动作', ...props }))
  /** 类型下拉（表单里的第一个下拉）的选项 */
  const options = html => [...html.slice(0, html.indexOf('</select>')).matchAll(/<option value="(\w+)"(?: disabled="")?(?: selected="")?>[^<]+<\/option>/g)].map(match => match[1])
  const HINT = '<p class="mc-err mc-s12 mc-p0" role="note">这个动作只能用于点击：规则触发时没有人在页面前，它不会执行。请换成其他动作，或删除它。</p>'

  const inRule = fields({ type: 'notify', title: 't' }, { rule: true })
  assert.deepEqual(options(inRule), RULE_ACTION_TYPES)
  assert.equal(/打开详情|打开链接|刷新卡片|打开弹窗|打开会话/.test(inRule), false)
  // 「点击卡片时」与按钮动作：十种都在
  assert.deepEqual(options(fields({ type: 'notify', title: 't' })), ACTION_TYPES)
  const clickLink = fields({ type: 'link', url: 'https://example.com' })
  assert.ok(clickLink.includes('<input class="mc-in mono" type="text" inputMode="url" placeholder="https://" value="https://example.com"/>'), '点击动作里的链接照常可以编辑')
  assert.equal(clickLink.includes('只能用于点击'), false)

  // 规格里原来就带着的：类型照原样列出来（不悄悄换成别的），内容只读，说明原因
  const legacyLink = fields({ type: 'link', url: 'https://example.com/"><b>x</b>', target: 'sidebar' }, { rule: true })
  assert.deepEqual(options(legacyLink), [...RULE_ACTION_TYPES, 'link'])
  assert.ok(legacyLink.includes('<option value="link" selected="">打开链接</option>'))
  assert.ok(legacyLink.includes(HINT))
  assert.ok(legacyLink.includes('<dl class="mc-kv"><dt>链接地址</dt><dd class="mc-mono">https://example.com/&quot;&gt;&lt;b&gt;x&lt;/b&gt;</dd></dl>'), '内容只读、只当纯文本')
  assert.equal(/<input|<textarea|role="radiogroup"|引用卡片的数据/.test(legacyLink), false, '没有可以编辑的字段')
  const legacyDetail = fields({ type: 'detail' }, { rule: true })
  assert.deepEqual(options(legacyDetail), [...RULE_ACTION_TYPES, 'detail'])
  assert.ok(legacyDetail.includes(HINT))

  const card = cardOf({
    sources: [{ id: 'main', type: 'static', config: { value: { n: 1 } }, schedule: { mode: 'manual' } }],
    rules: [{ id: 'r1', when: { changed: 'main.n' }, actions: [{ type: 'detail' }, { type: 'notify', title: '变了' }, { type: 'link', url: 'https://example.com/a' }], cooldownMin: 60 }]
  })
  const folded = renderRules(card)
  assert.ok(folded.includes('<span class="mc-pill">打开详情</span><span class="mc-tag err">只能用于点击</span><span class="mc-pill">发通知</span><span class="mc-pill">打开链接</span><span class="mc-tag err">只能用于点击</span>'), '收起时也标出来')
  const open = renderRules(card, { open: 0 })
  assert.equal(count(open, HINT), 2)
  assert.equal(count(open, '<option value="detail"'), 1, '只有原来就是它的那个动作还列着它')
  assert.equal(count(open, '<option value="link"'), 1)

  // 没动过的规则不拦着保存别的改动；一旦改了这条规则，就在那个动作的类型上报错
  const form = specToForm(card)
  assert.deepEqual(validateForm(card, form), {})
  const touched = { ...form, rules: [{ ...form.rules[0], cooldown: '30' }] }
  assert.deepEqual(validateForm(card, touched), { 'rules.0.actions.0.type': '这个动作只能用于点击，告警规则里不能用', 'rules.0.actions.2.type': '这个动作只能用于点击，告警规则里不能用' })
  assert.deepEqual(ruleFormErrors(rulesToForm(card)[0]), { 'actions.0.type': '这个动作只能用于点击，告警规则里不能用', 'actions.2.type': '这个动作只能用于点击，告警规则里不能用' })
  // 删掉这两个动作之后可以保存，提交的规则里不再有它们
  const fixed = { ...form, rules: [{ ...form.rules[0], actions: [form.rules[0].actions[1]] }] }
  assert.deepEqual(validateForm(card, fixed), {})
  assert.deepEqual(formToPatch(card, fixed).patch.rules.map(rule => rule.actions.map(action => action.type)), [['notify']])
  assert.deepEqual(formToRule(fixed.rules[0], card.rules[0]).actions, [{ type: 'notify', title: '变了' }])
  assert.deepEqual(checkPatch(card, formToPatch(card, fixed).patch), [])

  // 页面与宿主用同一套校验：新加进规则的页面端动作保存前就被查出来，定位到那个动作
  const clean = cardOf({ sources: card.sources, rules: [{ id: 'r1', when: { changed: 'main.n' }, actions: [{ type: 'notify', title: '变了' }], cooldownMin: 60 }] })
  const problems = checkPatch(clean, { rules: [{ ...clean.rules[0], actions: [{ type: 'notify', title: '变了' }, { type: 'link', url: 'https://example.com' }] }] })
  assert.deepEqual(problems.map(item => item.path), ['rules.0.actions.1.type'])
  // 宿主拒绝保存时的错误落到对应动作的类型下拉下面，收起的规则标红
  const mapped = mapServerErrors([{ path: 'rules.0.actions.2.type', message: '告警规则的动作不能是 link' }, { path: 'rules.0.actions.0', message: '告警规则的动作不能是 detail' }], card)
  assert.deepEqual(mapped, { fields: { 'rules.0.actions.2.type': '告警规则的动作不能是 link', 'rules.0.actions.0.type': '告警规则的动作不能是 detail' }, rest: [] })
  assert.match(renderRules(card, { errors: mapped.fields }), /<div class="mc-rule bad">.*?<span class="mc-tag err">有未填好的内容<\/span>/)
  assert.match(renderRules(card, { open: 0, errors: mapped.fields }), /<option value="link" selected="">打开链接<\/option><\/select><small class="mc-ferr" role="alert"><svg.*?<\/svg>告警规则的动作不能是 link<\/small>/)
})

test('命令动作的提示：数据缺省不传、打开开关才从标准输入传入，不再列环境变量名', () => {
  const command = renderToStaticMarkup(createElement(ui.ActionFields, { form: ui.actionToForm({ type: 'command', command: 'deploy' }), onChange: noop, errors: {}, prefix: 'x', label: '动作', rule: true }))
  assert.ok(command.includes('<p class="mc-sub mc-s12 mc-p0">命令和工作目录只能写死或引用参数 {{params.x}}。卡片数据缺省不传给命令；打开上面的开关后以 JSON 形式从标准输入传入。不带脚本参数的解释器（python、node、sh 等）会把标准输入当脚本执行，这类命令不要打开。</p>'))
  assert.equal(/MCX_|环境变量|environment variable/i.test(command), false)
  const source = fs.readFileSync(path.join(root, 'src', 'client', 'i18n.js'), 'utf8')
  assert.equal(/MCX_[A-Z]/.test(source), false, '中英文文案里都不再出现环境变量名')
})

// ---------------------------------------------------------------- 手动刷新被节流

test('立即刷新被节流：轻提示说明要等多久，不当作失败，忙碌标记照常清除', async () => {
  const card = cardOf({ id: 'a', title: '汇率', sources: [{ id: 'main', type: 'http', config: { url: 'https://api.example.com/rate' }, schedule: { mode: 'manual' } }] })
  const fresh = runtimeOf({ data: { main: { usd: 7.1 } }, status: { main: { ok: true, at: NOW } } })
  let reply = { runtime: fresh, throttled: true, retryAfterSec: 1.2, throttledSources: ['main'] }
  const api = { listCards: async () => ({ list: [] }), createCard: async () => ({}), refreshCard: async () => reply }
  const store = createBoardStore({ api, initial: { status: 'ready', list: [{ card, runtime: runtimeOf() }] }, storage: null })
  const actions = createBoardActions({ store, api })
  const seen = []
  const pending = actions.refresh('a')
  seen.push(store.isBusy('a'))
  assert.equal(await pending, true, '不算失败')
  assert.deepEqual(seen, [true], '请求期间带着忙碌标记')
  assert.equal(store.isBusy('a'), false, '结束后忙碌标记清除')
  assert.equal(store.getState().toast.text, '刷新太频繁，请 2 秒后再试', '等待秒数向上取整')
  assert.notEqual(store.getState().toast.error, true, '用的是普通的轻提示，不是失败提示')
  assert.deepEqual(store.getEntry('a').runtime.data, { main: { usd: 7.1 } }, '没被节流的数据源已经刷新，带回来的运行时信息照常采用')

  for (const [retryAfterSec, text] of [[30, '刷新太频繁，请 30 秒后再试'], [60, '刷新太频繁，请 60 秒后再试'], [0.2, '刷新太频繁，请 1 秒后再试'], [undefined, '刷新太频繁，请稍后再试'], [0, '刷新太频繁，请稍后再试'], ['x', '刷新太频繁，请稍后再试']]) {
    reply = { runtime: fresh, throttled: true, retryAfterSec }
    assert.equal(await actions.refresh('a'), true)
    assert.equal(store.getState().toast.text, text)
    assert.equal(store.isBusy('a'), false)
  }
  // 没被节流：照常报「已刷新」；throttled 不是 true 时不误判
  reply = { runtime: fresh, throttled: false, retryAfterSec: 9 }
  assert.equal(await actions.refresh('a'), true)
  assert.equal(store.getState().toast.text, '已刷新「汇率」')
})
