/*
 * @Description: M9 共用逻辑测试：refresh / popup 两种页面端动作、卡片自定义弹窗（popups）的归一化与校验、任意组件上的动作、弹窗里的授权条目、浏览器抓取按站点授权的条目与地址校验
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /test/shared-m9.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HTML_MAX_CHARS, POPUPS_MAX, TITLE_MAX, VIEW_CHILDREN_MAX } from '../src/shared/limits.js'
import {
  ACTION_TYPES,
  BROWSER_KIND,
  CLIENT_ACTION_TYPES,
  POPUP_ID_RE,
  POPUP_SIZES,
  RULE_ACTION_TYPES,
  actionSites,
  browserTarget,
  browserUses,
  htmlSites,
  normalizeCard,
  secretUses,
  sensitiveItems,
  validateCard
} from '../src/shared/spec.js'

const NOW = Date.UTC(2026, 11, 25, 3, 0, 0)

/** 一张带两个弹窗的合法卡片 */
const base = (over = {}) => normalizeCard({
  id: 'c_m9',
  title: '弹窗',
  params: { schema: [{ key: 'token', type: 'secret' }, { key: 'site', type: 'url' }], values: { site: 'https://tickets.example.com/mine' } },
  sources: [{ id: 'main', type: 'static', config: { value: { items: [] } } }],
  view: { type: 'stack', children: [{ type: 'text', text: '点我', action: { type: 'popup', popup: 'big' } }, { type: 'metric', value: 1, action: { type: 'refresh' } }] },
  popups: [
    { id: 'big', title: '大图 {{main.title}}', size: 'lg', view: { type: 'stack', children: [{ type: 'image', items: '{{main.items}}', fit: 'contain' }] } },
    { id: 'page', view: { type: 'html', html: '<b data-mcx-action="close">关</b>' } }
  ],
  ...over
}, { now: NOW })

const errorsOf = card => validateCard(card).errors.map(error => [error.path, error.message])
const pathsOf = card => validateCard(card).errors.map(error => error.path)

test('常量：十种动作，页面端动作五种，规则里可用的仍是五种', () => {
  assert.deepEqual(ACTION_TYPES, ['detail', 'link', 'refresh', 'popup', 'openSession', 'session', 'notify', 'webhook', 'email', 'command'])
  assert.deepEqual([...CLIENT_ACTION_TYPES], ['detail', 'link', 'refresh', 'popup', 'openSession'])
  assert.deepEqual(RULE_ACTION_TYPES, ['session', 'notify', 'webhook', 'email', 'command'])
  assert.deepEqual(POPUP_SIZES, ['sm', 'md', 'lg'])
  assert.equal(POPUPS_MAX, 6)
  assert.equal(BROWSER_KIND, 'browser')
  assert.ok(POPUP_ID_RE.test('a') && POPUP_ID_RE.test('big-photo_2') && POPUP_ID_RE.test(`a${'b'.repeat(31)}`))
  for (const bad of ['', 'A', '1a', '-a', 'a.b', 'a b', `a${'b'.repeat(32)}`]) assert.equal(POPUP_ID_RE.test(bad), false, bad)
})

test('normalizeCard：popups 缺省为空数组；每项补尺寸与视图、整理 id 与标题，不修改入参', () => {
  assert.deepEqual(normalizeCard({}, { now: NOW }).popups, [])
  assert.deepEqual(normalizeCard({ popups: null }, { now: NOW }).popups, [])
  const input = { popups: [{ id: ' big ', title: ' 标题 ' }, { id: 'p2', size: 'sm', view: { type: 'html', html: '<i>x</i>' }, extra: 1 }, 'bad'] }
  const snapshot = JSON.stringify(input)
  const card = normalizeCard(input, { now: NOW })
  assert.deepEqual(card.popups, [
    { id: 'big', title: '标题', size: 'md', view: { type: 'stack', children: [] } },
    { id: 'p2', size: 'sm', view: { type: 'html', html: '<i>x</i>' }, extra: 1 },
    'bad'
  ])
  assert.equal(JSON.stringify(input), snapshot)
  assert.notEqual(card.popups[1].view, input.popups[1].view, '返回的是深拷贝')
  assert.deepEqual(Object.keys(card).slice(Object.keys(card).indexOf('view'), Object.keys(card).indexOf('rules') + 1), ['view', 'popups', 'onClick', 'rules'])
  assert.deepEqual(normalizeCard(card, { now: NOW + 1000 }).popups, card.popups, '归一化是幂等的')
  // 类型不对的不悄悄丢掉，留给校验报出来：悄悄丢掉的话，AI 写错了形态却以为弹窗已经建好
  assert.deepEqual(pathsOf(normalizeCard({ popups: { big: {} } }, { now: NOW })), ['popups'])
})

test('validateCard：弹窗的 id、标题、尺寸、数量与视图', () => {
  assert.deepEqual(errorsOf(base()), [])
  const edit = mutate => { const card = base(); mutate(card); return pathsOf(card) }
  assert.deepEqual(edit(card => { card.popups[0].id = 'Big' }), ['popups.0.id', 'view.children.0.action.popup'], 'id 不合规，指向它的动作也就落空了')
  assert.deepEqual(edit(card => { card.popups[1].id = 'big' }), ['popups.1.id'], 'id 重复')
  assert.deepEqual(edit(card => { delete card.popups[1].id }), ['popups.1.id'])
  assert.deepEqual(edit(card => { card.popups[0].title = 5 }), ['popups.0.title'])
  assert.deepEqual(edit(card => { card.popups[0].title = 'x'.repeat(TITLE_MAX) }), [])
  assert.deepEqual(edit(card => { card.popups[0].title = 'x'.repeat(TITLE_MAX + 1) }), ['popups.0.title'])
  assert.deepEqual(edit(card => { card.popups[0].size = 'xl' }), ['popups.0.size'])
  assert.deepEqual(edit(card => { card.popups[1] = 'x' }), ['popups.1'])
  assert.deepEqual(edit(card => { card.popups = 'x' }), ['popups', 'view.children.0.action.popup'])
  assert.deepEqual(edit(card => { card.popups = Array.from({ length: POPUPS_MAX }, (_, i) => ({ id: i === 0 ? 'big' : `p${i}`, size: 'md', view: { type: 'stack', children: [] } })) }), [])
  assert.deepEqual(edit(card => { card.popups = Array.from({ length: POPUPS_MAX + 1 }, (_, i) => ({ id: i === 0 ? 'big' : `p${i}`, size: 'md', view: { type: 'stack', children: [] } })) }), ['popups'])
  // 视图与卡片正文走同一套校验
  const widget = { type: 'text', text: 'x' }
  assert.deepEqual(edit(card => { card.popups[0].view = { type: 'grid' } }), ['popups.0.view.type'])
  assert.deepEqual(edit(card => { card.popups[0].view = null }), ['popups.0.view'])
  assert.deepEqual(edit(card => { card.popups[0].view = { type: 'stack' } }), ['popups.0.view.children'])
  assert.deepEqual(edit(card => { card.popups[0].view.children = Array.from({ length: VIEW_CHILDREN_MAX }, () => ({ ...widget })) }), [])
  assert.deepEqual(edit(card => { card.popups[0].view.children = Array.from({ length: VIEW_CHILDREN_MAX + 1 }, () => ({ ...widget })) }), ['popups.0.view.children'])
  assert.deepEqual(edit(card => { card.popups[0].view.children = [{ type: 'chart' }, 'x'] }), ['popups.0.view.children.0.type', 'popups.0.view.children.1'])
  assert.deepEqual(edit(card => { card.popups[1].view = { type: 'html' } }), ['popups.1.view.html'])
  assert.deepEqual(edit(card => { card.popups[1].view.html = 'x'.repeat(HTML_MAX_CHARS) }), [])
  assert.deepEqual(edit(card => { card.popups[1].view.html = 'x'.repeat(HTML_MAX_CHARS + 1) }), ['popups.1.view.html'])
  // 没归一化的输入缺 popups、缺尺寸都不算错，也不抛
  const raw = { ...base(), popups: undefined }
  raw.view = { type: 'stack', children: [] }
  assert.deepEqual(pathsOf(raw), [])
  assert.deepEqual(pathsOf({ ...raw, popups: [{ id: 'a', view: { type: 'stack', children: [] } }] }), [])
  for (const popups of [[null], [[]], [{ id: 'a', view: 'x' }], [{ view: { type: 'stack', children: [null] } }]]) assert.doesNotThrow(() => validateCard({ ...raw, popups }))
})

test('validateCard：refresh 与 popup 可用在点击事件与任意组件上；popup 必须指向存在的弹窗', () => {
  assert.deepEqual(pathsOf(base({ onClick: { type: 'refresh' } })), [])
  assert.deepEqual(pathsOf(base({ onClick: { type: 'popup', popup: 'page' } })), [])
  assert.deepEqual(errorsOf(base({ onClick: { type: 'popup' } })).map(error => error[0]), ['onClick.popup'])
  assert.deepEqual(pathsOf(base({ onClick: { type: 'popup', popup: 5 } })), ['onClick.popup'])
  const missing = errorsOf(base({ onClick: { type: 'popup', popup: 'nope' } }))
  assert.deepEqual(missing.map(error => error[0]), ['onClick.popup'])
  assert.match(missing[0][1], /弹窗「nope」不存在/)
  assert.match(missing[0][1], /big、page/, '报错里列出现有的弹窗，方便 AI 改')
  assert.match(errorsOf(base({ popups: [], view: { type: 'stack', children: [] }, onClick: { type: 'popup', popup: 'big' } }))[0][1], /还没有定义弹窗/)
  // 模板不展开：弹窗 id 必须写死
  assert.deepEqual(pathsOf(base({ onClick: { type: 'popup', popup: '{{params.site}}' } })), ['onClick.popup'])

  // 任意组件都可以带动作（不只是按钮），九种动作都走同一套校验
  const view = children => base({ view: { type: 'stack', children } })
  assert.deepEqual(pathsOf(view([
    { type: 'metric', value: 1, action: { type: 'detail' } },
    { type: 'image', src: 'https://a.example/a.png', action: { type: 'link', url: 'https://a.example' } },
    { type: 'text', text: 'x', action: { type: 'session', prompt: '看看' } },
    { type: 'kv', items: [], action: { type: 'notify', title: 't' } },
    { type: 'status', items: [], action: { type: 'webhook', url: 'https://hooks.example/a' } },
    { type: 'caption', text: 'x', action: { type: 'email', to: 'a@example.com' } },
    { type: 'spark', values: [], action: { type: 'command', command: 'echo 1' } },
    { type: 'table', rows: [], action: { type: 'popup', popup: 'big' } },
    { type: 'feed', items: [], action: { type: 'refresh' } },
    { type: 'button', label: '没有动作', action: null }
  ])), [])
  assert.deepEqual(pathsOf(view([
    { type: 'text', text: 'x', action: { type: 'link' } },
    { type: 'metric', value: 1, action: 'detail' },
    { type: 'image', action: { type: 'popup', popup: 'gone' } },
    { type: 'kv', action: { type: 'open' } }
  ])), ['view.children.0.action.url', 'view.children.1.action', 'view.children.2.action.popup', 'view.children.3.action.type'])
  // 弹窗里的组件同理；弹窗里可以再开别的弹窗
  const inPopup = children => base({ popups: [{ id: 'big', view: { type: 'stack', children } }, { id: 'page', view: { type: 'stack', children: [] } }] })
  assert.deepEqual(pathsOf(inPopup([{ type: 'text', text: 'x', action: { type: 'popup', popup: 'page' } }, { type: 'button', label: 'r', action: { type: 'refresh' } }, { type: 'button', label: 'c', action: { type: 'command', command: 'echo 1' } }])), [])
  assert.deepEqual(pathsOf(inPopup([{ type: 'text', text: 'x', action: { type: 'popup', popup: 'x' } }, { type: 'button', label: 'r', action: { type: 'webhook' } }])), ['popups.0.view.children.0.action.popup', 'popups.0.view.children.1.action.url'])
})

test('validateCard：规则里拒绝五种页面端动作，文案口径一致', () => {
  for (const action of [{ type: 'detail' }, { type: 'link', url: 'https://a.example' }, { type: 'refresh' }, { type: 'popup', popup: 'big' }, { type: 'openSession', sessionId: 's_1' }]) {
    const errors = errorsOf(base({ rules: [{ when: { changed: 'main.items' }, actions: [action] }] }))
    assert.deepEqual(errors.map(error => error[0]), ['rules.0.actions.0.type'], action.type)
    assert.match(errors[0][1], new RegExp(`告警规则的动作不能是 ${action.type}：它要有人在页面前才有意义`))
    assert.match(errors[0][1], /session、notify、webhook、email、command/)
  }
})

test('validateCard：弹窗里任何位置都不能引用密钥，无字段引用的规则与卡片正文一致', () => {
  const ref = '{{secret.token}}'
  const popup = view => base({ popups: [{ id: 'big', view }, { id: 'page', view: { type: 'stack', children: [] } }] })
  /** @type {Array<[string, any]>} */
  const denied = [
    ['标题', base({ popups: [{ id: 'big', title: `x ${ref}`, view: { type: 'stack', children: [] } }], view: { type: 'stack', children: [] } })],
    ['组件文字', popup({ type: 'stack', children: [{ type: 'text', text: ref }] })],
    ['自定义页面', popup({ type: 'html', html: `<p>${ref}</p>` })],
    ['组件上的 notify', popup({ type: 'stack', children: [{ type: 'button', label: 'x', action: { type: 'notify', title: ref } }] })],
    // 正文里的 webhook / command 可以带密钥，弹窗里的不行：弹窗只做展示与轻量操作，带密钥的请求放在卡片正文或规则里
    ['组件上的 webhook', popup({ type: 'stack', children: [{ type: 'button', label: 'x', action: { type: 'webhook', url: `https://hooks.example/${ref}` } }] })],
    ['组件上的 command', popup({ type: 'stack', children: [{ type: 'button', label: 'x', action: { type: 'command', command: `tool ${ref}` } }] })]
  ]
  for (const [label, card] of denied) {
    const errors = errorsOf(card)
    assert.deepEqual(errors.map(error => error[0]), ['popups'], `${label}：${JSON.stringify(errors)}`)
    assert.match(errors[0][1], /不能引用 \{\{secret\.…\}\}/, label)
  }
  assert.deepEqual(secretUses(popup({ type: 'stack', children: [{ type: 'button', label: 'x', action: { type: 'webhook', url: `https://hooks.example/${ref}` } }] })), [], '弹窗里的密钥引用不算合法用法，执行时拿不到密钥')
  // 正文里任意组件上的 webhook / command 仍可带密钥，并各自成为一项密钥用法
  const body = base({ view: { type: 'stack', children: [{ type: 'text', text: 'x', action: { type: 'webhook', url: `https://hooks.example/${ref}` } }] } })
  assert.deepEqual(errorsOf(body), [])
  assert.deepEqual(secretUses(body).map(use => [use.key, use.where, use.target]), [['token', 'view.children.0.action', 'https://hooks.example']])
  assert.deepEqual(pathsOf(base({ view: { type: 'stack', children: [{ type: 'text', text: 'x', action: { type: 'notify', title: ref } }] } })), ['view.children.0.action.title'])

  // 无字段的 {{params}} / {{card}}：组件里不行，自定义页面的正文里不查
  assert.deepEqual(pathsOf(popup({ type: 'stack', children: [{ type: 'text', text: '{{params}}' }] })), ['popups'])
  assert.deepEqual(pathsOf(popup({ type: 'html', html: '<script>const t = "{{params}} {{card}}"</script>' })), [])
})

test('actionSites / htmlSites：列出卡片里全部动作与自定义页面的定位，顺序固定', () => {
  const card = base({
    onClick: { type: 'popup', popup: 'big' },
    rules: [{ id: 'r1', when: { changed: 'main.items' }, actions: [{ type: 'notify', title: 't' }, { type: 'webhook', url: 'https://hooks.example/a' }] }],
    view: { type: 'html', html: '<p>正文</p>' },
    popups: [
      { id: 'big', view: { type: 'stack', children: [{ type: 'text', text: 'x' }, { type: 'button', label: 'c', action: { type: 'command', command: 'echo 1' } }] } },
      { id: 'page', view: { type: 'html', html: '<p>弹窗</p>' } },
      { id: 'blank', view: { type: 'html', html: '  ' } }
    ]
  })
  assert.deepEqual(actionSites(card).map(site => [site.where, site.path, site.popup, site.action.type]), [
    ['onClick', 'onClick', false, 'popup'],
    ['rules.r1.actions.0', 'rules.0.actions.0', false, 'notify'],
    ['rules.r1.actions.1', 'rules.0.actions.1', false, 'webhook'],
    ['popups.big.view.children.1.action', 'popups.0.view.children.1.action', true, 'command']
  ])
  assert.deepEqual(htmlSites(card), [{ where: 'view', html: '<p>正文</p>' }, { where: 'popups.page.view', html: '<p>弹窗</p>' }])
  assert.deepEqual(actionSites(base()).map(site => site.where), ['onClick', 'view.children.0.action', 'view.children.1.action'])
  assert.deepEqual([actionSites(null), htmlSites(null), actionSites({ popups: 'x', view: 'x' }), htmlSites({ popups: [null, { view: null }] })], [[], [], [], []])
})

test('sensitiveItems：任意组件与弹窗组件上的受管动作、各弹窗的自定义页面都要授权，顺序固定', () => {
  const page = '<p>弹窗页面</p>'
  const card = base({
    sources: [{ id: 'log', type: 'file', config: { path: 'C:/logs/app.log' } }, { id: 'web', type: 'browser', config: { url: '{{params.site}}', extract: { t: 'h1' } } }, { id: 'api', type: 'http', config: { url: 'https://api.example.com/v1', headers: { a: '{{secret.token}}' } } }],
    onClick: { type: 'popup', popup: 'big' },
    rules: [{ id: 'r1', when: { changed: 'api.x' }, actions: [{ type: 'email', to: 'a@example.com' }] }],
    view: { type: 'stack', children: [{ type: 'metric', value: 1, action: { type: 'command', command: 'echo body' } }, { type: 'text', text: 'x', action: { type: 'popup', popup: 'page' } }, { type: 'button', label: 'h', action: { type: 'webhook', url: 'https://hooks.example/a' } }] },
    popups: [
      { id: 'big', view: { type: 'stack', children: [{ type: 'image', items: [] }, { type: 'kv', items: [], action: { type: 'command', command: 'echo popup', cwd: 'D:/x' } }, { type: 'button', label: 'm', action: { type: 'email', to: ['b@example.com', 'a@example.com'] } }] } },
      { id: 'page', view: { type: 'html', html: page } }
    ]
  })
  assert.deepEqual(errorsOf(card), [])
  assert.deepEqual(sensitiveItems(card), [
    { kind: 'file', where: 'sources.log', value: 'C:/logs/app.log' },
    { kind: 'email', where: 'rules.r1.actions.0', value: 'a@example.com' },
    { kind: 'command', where: 'view.children.0.action', value: 'echo body' },
    { kind: 'webhook', where: 'view.children.2.action', value: 'https://hooks.example/a' },
    { kind: 'command', where: 'popups.big.view.children.1.action', value: 'echo popup\nD:/x' },
    { kind: 'email', where: 'popups.big.view.children.2.action', value: 'a@example.com,b@example.com' },
    { kind: 'browser', where: 'sources.web', target: 'https://tickets.example.com', value: '浏览器抓取 → https://tickets.example.com' },
    { kind: 'secret', where: 'sources.api', key: 'token', target: 'https://api.example.com', value: '密钥「token」 → GET https://api.example.com/v1' },
    { kind: 'html', where: 'popups.page.view', value: page }
  ])
  // 正文与弹窗都是自定义页面：各自一项，先正文、后各弹窗
  const both = base({ view: { type: 'html', html: '<p>正文</p>' }, popups: [{ id: 'a', view: { type: 'html', html: page } }, { id: 'b', view: { type: 'html', html: page } }, { id: 'c', view: { type: 'html', html: '' } }], onClick: { type: 'detail' } })
  assert.deepEqual(sensitiveItems(both), [
    { kind: 'html', where: 'view', value: '<p>正文</p>' },
    { kind: 'html', where: 'popups.a.view', value: page },
    { kind: 'html', where: 'popups.b.view', value: page }
  ])
})

test('browserTarget / browserUses：目标是地址只展开参数之后的源，同源的数据源合并为一项', () => {
  const params = { site: 'https://tickets.example.com/mine', host: 'a.example.com' }
  assert.equal(browserTarget({ url: '{{params.site}}' }, params), 'https://tickets.example.com')
  assert.equal(browserTarget({ url: ' https://{{params.host}}:8443/x/{{main.id}}?q=1 ' }, params), 'https://a.example.com:8443')
  assert.equal(browserTarget({ url: 'HTTP://A.example.com:80/' }, params), 'http://a.example.com')
  for (const url of ['', '   ', undefined, null, 5, '{{main.url}}', 'https://{{main.host}}/x', 'https://a.example{{main.tail}}', '{{secret.token}}', '{{params.missing}}', 'file:///C:/a.html', 'javascript:alert(1)', 'not a url']) {
    assert.equal(browserTarget({ url }, params), null, String(url))
  }
  assert.equal(browserTarget(null, params), null)
  assert.equal(browserTarget({ url: '{{params.site}}' }, undefined), null)

  const browser = (id, url) => ({ id, type: 'browser', config: { url, extract: { t: 'h1' } } })
  const card = base({ sources: [browser('a', '{{params.site}}'), { id: 'main', type: 'static', config: {} }, browser('b', 'https://other.example.com/x'), browser('c', 'https://tickets.example.com/other'), browser('d', 'https://tickets.example.com:8443/')] })
  assert.deepEqual(errorsOf(card), [])
  assert.deepEqual(browserUses(card), [
    { target: 'https://tickets.example.com', where: 'sources.a' },
    { target: 'https://other.example.com', where: 'sources.b' },
    { target: 'https://tickets.example.com:8443', where: 'sources.d' }
  ])
  assert.deepEqual(sensitiveItems(card).filter(item => item.kind === BROWSER_KIND).map(item => [item.kind, item.where, item.target, item.value]), [
    ['browser', 'sources.a', 'https://tickets.example.com', '浏览器抓取 → https://tickets.example.com'],
    ['browser', 'sources.b', 'https://other.example.com', '浏览器抓取 → https://other.example.com'],
    ['browser', 'sources.d', 'https://tickets.example.com:8443', '浏览器抓取 → https://tickets.example.com:8443']
  ])
  // 改参数就换了站点
  card.params.values.site = 'https://evil.example.net/'
  assert.equal(browserUses(card)[0].target, 'https://evil.example.net')
  assert.deepEqual([browserUses(null), browserUses({ sources: 'x' }), browserUses({ sources: [null, { type: 'browser' }, { type: 'browser', config: { url: '{{main.u}}' } }] })], [[], [], []])
})

test('validateCard：浏览器抓取的站点必须能确定——地址的源不能来自数据、密钥或没有值的参数', () => {
  const browser = url => base({ sources: [{ id: 'main', type: 'static', config: {} }, { id: 'web', type: 'browser', config: { url, extract: { t: 'h1' } } }] })
  for (const url of ['https://tickets.example.com/mine', '{{params.site}}', 'https://tickets.example.com/item/{{main.id}}?q={{params.site}}', 'http://127.0.0.1:8080/']) {
    assert.deepEqual(errorsOf(browser(url)), [], url)
  }
  for (const url of ['{{main.url}}', 'https://{{main.host}}/x', 'https://a.example{{main.tail}}', '{{params.missing}}', '', undefined, 5, 'ftp://a.example/', 'tickets.example.com/mine']) {
    const errors = errorsOf(browser(url))
    assert.deepEqual(errors.map(error => error[0]), ['sources.1.config.url'], String(url))
    assert.match(errors[0][1], /协议、主机与端口/)
    assert.match(errors[0][1], /登录态/, '错误信息说明原因')
  }
  // 密钥引用：位置本身就不允许，只报那一条
  assert.deepEqual(pathsOf(browser('https://a.example/?k={{secret.token}}')), ['sources.1.config.url'])
  assert.match(errorsOf(browser('https://a.example/?k={{secret.token}}'))[0][1], /不能引用 \{\{secret\.…\}\}/)
  // 配置不是对象时只报配置本身
  const odd = browser('https://a.example/')
  odd.sources[1].config = 'x'
  assert.deepEqual(pathsOf(odd), ['sources.1.config'])
  // 别的抓取类型不受这条限制
  assert.deepEqual(pathsOf(base({ sources: [{ id: 'main', type: 'static', config: {} }, { id: 'page', type: 'html', config: { url: 'https://{{main.host}}/x', extract: { t: 'h1' } } }] })), [])
})
