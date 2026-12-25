/*
 * @Description: M9 宿主端测试：refresh / popup 两种页面端动作、弹窗与任意组件上的动作的定位与授权、弹窗里自定义页面的独立授权、浏览器抓取按站点授权（调度闸门、试跑、改卡即作废、复制导入待授权）、AI 引入时的提醒与工具返回的说明
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /test/host-m9.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { after, test } from 'node:test'
import { createActionRunner } from '../src/host/actions/index.js'
import { createAuthz, describeItems, fingerprintOf, locate } from '../src/host/authz.js'
import { createCardService } from '../src/host/cards.js'
import { createCardHooks } from '../src/host/hooks.js'
import { API_BASE } from '../src/host/meta.js'
import { createRegistry } from '../src/host/registry.js'
import { createApiDispatcher } from '../src/host/routes.js'
import { createRuns } from '../src/host/runs.js'
import { BROWSER_PENDING_TEXT, createScheduler } from '../src/host/scheduler.js'
import { createCardStore } from '../src/host/store.js'
import { createTools } from '../src/host/tools.js'
import { normalizeCard, sensitiveItems } from '../src/shared/spec.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-m9-'))
const cleanups = []
after(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})
let seq = 0
const tmpDir = () => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 让已经就绪的 Promise 回调全部跑完 */
const settle = () => new Promise(resolve => setImmediate(resolve))

const PAGE = '<p id="v"></p><button data-mcx-action="close">关</button>'

/** 一张带弹窗的卡片：正文里任意组件带动作，弹窗里有受管动作，另一个弹窗是自定义页面 */
const popupCard = (over = {}) => ({
  title: '相册',
  sources: [{ id: 'main', type: 'static', config: { value: { items: [], price: 12 } } }],
  onClick: { type: 'popup', popup: 'big' },
  view: {
    type: 'stack',
    children: [
      { type: 'metric', value: '{{main.price}}', action: { type: 'refresh' } },
      { type: 'text', text: '看页面', action: { type: 'popup', popup: 'page' } },
      { type: 'caption', text: '发邮件', action: { type: 'email', to: 'body@example.com', subject: 's', text: 't' } }
    ]
  },
  popups: [
    { id: 'big', title: '大图', size: 'lg', view: { type: 'stack', children: [{ type: 'image', items: '{{main.items}}', fit: 'contain' }, { type: 'button', label: '发', action: { type: 'email', to: 'popup@example.com', subject: 's', text: '现价 {{main.price}}' } }, { type: 'text', text: '详情', action: { type: 'detail' } }] } },
    { id: 'page', view: { type: 'html', html: PAGE } }
  ],
  ...over
})

/** 一张浏览器抓取卡片：地址来自参数 */
const browserCard = (over = {}) => ({
  title: '工单',
  params: { schema: [{ key: 'url', type: 'url' }], values: { url: 'https://tickets.example.com/mine' } },
  sources: [{ id: 'web', type: 'browser', config: { url: '{{params.url}}', extract: { open: '.open' } }, schedule: { mode: 'manual' } }],
  view: { type: 'stack', children: [{ type: 'metric', value: '{{web.open}}' }] },
  ...over
})

/**
 * 存储、授权、调度器（browser 数据源是桩）、动作执行器（邮件是桩）、业务层、变更钩子、接口与 AI 工具全接上的一套
 */
function setup () {
  const dir = tmpDir()
  const devlog = { write: () => true }
  const store = createCardStore({ file: path.join(dir, 'cards.json'), devlog, debounceMs: 60000 })
  store.load()
  /** @type {Array<{ type: string, config: any, env: any }>} */
  const calls = []
  const registry = createRegistry(['static', 'http', 'browser'].map(type => ({
    type,
    describe: { summary: type, config: [], output: '' },
    run: async (config, env) => {
      calls.push({ type, config, env })
      return type === 'static' ? (config.value ?? null) : { open: calls.length, url: config.url }
    }
  })))
  const authz = createAuthz({ file: path.join(dir, 'authz.json'), devlog })
  const scheduler = createScheduler({ registry, authz, devlog })
  const runs = createRuns({ devlog })
  const mails = []
  const mailer = { send: async mail => { mails.push(mail); return { to: Array.isArray(mail.to) ? mail.to : [mail.to], messageId: null } } }
  const actions = createActionRunner({ authz, mailer, runs, devlog })
  const cards = createCardService({ store, devlog, scheduler, authz })
  const notices = []
  const hooks = createCardHooks({ exists: id => store.has(id), authz, runs, notify: { push: item => { notices.push(item) } }, devlog })
  cards.subscribe(hooks.handleChange)
  const dispatch = createApiDispatcher({ cards, devlog, scheduler, registry, actions, authz, runs })
  const call = async (method, pathname, body) => {
    const text = body === undefined ? '' : JSON.stringify(body)
    const req = Readable.from(text ? [Buffer.from(text)] : [])
    req.method = method
    req.url = `${API_BASE}${pathname}`
    req.headers = body === undefined ? {} : { 'content-type': 'application/json' }
    const res = { status: 0, headersSent: false, text: '' }
    res.writeHead = status => { res.status = status; res.headersSent = true }
    res.end = (out = '') => { res.text = out }
    await dispatch(req, res)
    return { status: res.status, json: JSON.parse(res.text) }
  }
  const tools = createTools({ cards, scheduler })
  const tool = (name, args) => tools.find(item => item.name === `magic_cards_${name}`).execute(args)
  cleanups.push(async () => {
    hooks.dispose()
    actions.dispose()
    scheduler.dispose()
    await store.flush()
  })
  const count = type => calls.filter(item => item.type === type).length
  return { store, authz, scheduler, runs, mails, actions, cards, notices, hooks, call, tool, tools, calls, count }
}

const strip = items => items.map(({ fingerprint, grantedAt, ...rest }) => rest)

test('actions：refresh 与 popup 由页面端执行，宿主只回指令；规则触发时忽略；指向不存在的弹窗时如实失败', async () => {
  const { actions, runs } = setup()
  const card = normalizeCard({ id: 'c_pop', ...popupCard() })
  assert.deepEqual(await actions.run(card, { type: 'refresh' }, { trigger: 'click', where: 'onClick' }), { client: { type: 'refresh' } })
  assert.deepEqual(await actions.run(card, card.onClick, { trigger: 'click', where: 'onClick' }), { client: { type: 'popup', popup: 'big' } })
  assert.deepEqual(await actions.run(card, { type: 'popup', popup: 'page' }, { trigger: 'test', where: 'view.children.1.action' }), { client: { type: 'popup', popup: 'page' } })
  for (const popup of ['gone', '', undefined, 5, '{{main.price}}']) {
    const result = await actions.run(card, { type: 'popup', popup }, { where: 'onClick' })
    assert.deepEqual({ ok: result.ok, hasClient: 'client' in result }, { ok: false, hasClient: false }, String(popup))
    assert.match(result.message, /弹窗不存在/)
  }
  for (const action of [{ type: 'refresh' }, { type: 'popup', popup: 'big' }]) {
    assert.deepEqual(await actions.run(card, action, { trigger: 'rule', ruleId: 'r1', where: 'rules.r1.actions.0' }), { ok: true, skipped: true, message: '页面端动作由规则触发时忽略' })
  }
  assert.deepEqual(runs.list(card.id), [], '页面端动作不进运行记录')
  const list = actions.list()
  assert.deepEqual(list.filter(item => item.client).map(item => item.type), ['detail', 'link', 'refresh', 'popup', 'openSession'])
  assert.deepEqual(list.find(item => item.type === 'popup').describe.fields.map(field => [field.key, field.required]), [['popup', true]])
  assert.match(list.find(item => item.type === 'refresh').describe.summary, /刷新/)
})

test('authz：describeItems 列出任意组件与弹窗组件上的受管动作、各弹窗的自定义页面，定位与顺序和 sensitiveItems 一致', () => {
  const card = normalizeCard({ id: 'c_pop', ...popupCard() })
  const items = describeItems(card)
  assert.deepEqual(strip(items), [
    { kind: 'email', where: 'view.children.2.action', value: 'body@example.com' },
    { kind: 'email', where: 'popups.big.view.children.1.action', value: 'popup@example.com' },
    { kind: 'html', where: 'popups.page.view', value: PAGE }
  ])
  assert.ok(items.every(item => /^[0-9a-f]{32}$/.test(item.fingerprint)))
  assert.deepEqual(items.map(item => [item.kind, item.where]), sensitiveItems(card).map(item => [item.kind, item.where]))

  // 各类并存时的完整顺序：数据源 → 点击 → 规则 → 正文组件 → 弹窗组件 → 浏览器抓取 → 密钥 → 自定义页面（先正文后弹窗）
  const mixed = normalizeCard({
    id: 'c_mix',
    title: '全套',
    params: { schema: [{ key: 'token', type: 'secret' }], values: {} },
    sources: [
      { id: 'cmd', type: 'command', config: { command: 'git status' } },
      { id: 'web', type: 'browser', config: { url: 'https://tickets.example.com/mine', extract: { t: 'h1' } } },
      { id: 'api', type: 'http', config: { url: 'https://api.example.com/v1', headers: { a: '{{secret.token}}' } } }
    ],
    onClick: { type: 'webhook', url: 'https://hooks.example.com/a' },
    rules: [{ id: 'r1', when: { changed: 'api.x' }, actions: [{ type: 'email', to: 'a@example.com' }] }],
    view: { type: 'html', html: '<p>正文</p>' },
    popups: [
      { id: 'ops', view: { type: 'stack', children: [{ type: 'kv', items: [], action: { type: 'command', command: 'restart.cmd' } }] } },
      { id: 'page', view: { type: 'html', html: PAGE } }
    ]
  })
  assert.deepEqual(describeItems(mixed).map(item => [item.kind, item.where]), [
    ['command', 'sources.cmd'],
    ['webhook', 'onClick'],
    ['email', 'rules.r1.actions.0'],
    ['command', 'popups.ops.view.children.0.action'],
    ['browser', 'sources.web'],
    ['secret', 'sources.api'],
    ['html', 'view'],
    ['html', 'popups.page.view']
  ])
  assert.deepEqual(describeItems(mixed).map(item => [item.kind, item.where]), sensitiveItems(mixed).map(item => [item.kind, item.where]))
  assert.equal(new Set(describeItems(mixed).map(item => item.fingerprint)).size, 8)
})

test('authz：locate 认任意组件、弹窗组件上的动作与视图本身', () => {
  const card = normalizeCard({ id: 'c_pop', ...popupCard() })
  assert.deepEqual(locate(card, 'view.children.0.action'), { scope: 'action', action: { type: 'refresh' } }, '不只是按钮：任何组件上的动作都能定位')
  assert.equal(locate(card, 'view.children.2.action').action.to, 'body@example.com')
  assert.equal(locate(card, 'popups.big.view.children.1.action').action.to, 'popup@example.com')
  assert.equal(locate(card, 'popups.big.view.children.2.action').action.type, 'detail')
  assert.equal(locate(card, 'popups.0.view.children.1.action').action.to, 'popup@example.com', '没有 id 的老数据可以按序号')
  assert.deepEqual(locate(card, 'popups.page.view'), { scope: 'view', view: card.popups[1].view })
  assert.deepEqual(locate(card, 'view'), { scope: 'view', view: card.view })
  for (const where of ['popups', 'popups.big', 'popups.nope.view', 'popups.nope.view.children.0.action', 'popups.big.view.children.0.action', 'popups.big.view.children.9.action', 'popups.big.view.children.x.action', 'popups.big.view.children.1', 'popups.big.view.children.1.action.to', 'popups.big.children.1.action', 'popups.page.view.children.0.action', 'view.children', 'view.html']) {
    assert.equal(locate(card, where), null, where)
  }
})

test('authz：弹窗里的自定义页面各自确认——与正文、与别的弹窗相互独立，内容或弹窗 id 一变即作废', () => {
  const same = '<p>同一段页面</p>'
  const card = normalizeCard({
    id: 'c_html',
    title: '页面',
    view: { type: 'html', html: same },
    popups: [{ id: 'a', view: { type: 'html', html: same } }, { id: 'b', view: { type: 'html', html: same } }, { id: 'c', view: { type: 'html', html: '<p>另一段</p>' } }]
  })
  const items = describeItems(card)
  assert.deepEqual(strip(items), [
    { kind: 'html', where: 'view', value: same },
    { kind: 'html', where: 'popups.a.view', value: same },
    { kind: 'html', where: 'popups.b.view', value: same },
    { kind: 'html', where: 'popups.c.view', value: '<p>另一段</p>' }
  ])
  assert.equal(new Set(items.map(item => item.fingerprint)).size, 4, '内容相同的页面指纹也各不相同：确认一个不等于确认另一个')
  assert.equal(items[0].fingerprint, fingerprintOf('html', { html: same }), '正文页面的指纹算法不变，已有的授权记录继续有效')
  assert.equal(items[1].fingerprint, fingerprintOf('html', { html: same, where: 'popups.a.view' }))

  const authz = createAuthz()
  assert.deepEqual(authz.grant(card, [items[1].fingerprint]), { granted: 1 })
  assert.deepEqual(['view', 'popups.a.view', 'popups.b.view', 'popups.c.view'].map(where => authz.isAllowed(card, { kind: 'html', where })), [false, true, false, false])
  assert.deepEqual(authz.pending(card).map(item => item.where), ['view', 'popups.b.view', 'popups.c.view'])
  assert.deepEqual(authz.authorized(card).map(item => [item.kind, item.where, item.value]), [['html', 'popups.a.view', same]])

  // 改了这个弹窗的页面：只有它回到待确认
  authz.grant(card, 'all')
  const edit = mutate => { const next = normalizeCard(card); mutate(next); return next }
  const edited = edit(next => { next.popups[0].view.html = `${same} ` })
  assert.deepEqual(authz.pending(edited).map(item => item.where), ['popups.a.view'])
  // 弹窗改了 id：定位变了，等同于一个新的弹窗
  assert.deepEqual(authz.pending(edit(next => { next.popups[1].id = 'renamed' })).map(item => item.where), ['popups.renamed.view'])
  // 删掉前面的弹窗不影响后面的（按 id 定位，不按序号）
  assert.deepEqual(authz.pending(edit(next => { next.popups.shift() })), [])
  assert.equal(authz.prune(edited), 1, '改卡后旧指纹作废')
  assert.equal(authz.isAllowed(card, { kind: 'html', where: 'popups.a.view' }), false, '改回去也要重新确认')
})

test('动作执行：弹窗与任意组件上的受管动作按「该位置上的内容」核对授权，拿别处的授权顶替不了', async () => {
  const { cards, actions, authz, mails, runs } = setup()
  const made = cards.create(popupCard())
  const card = cards.spec(made.card.id)
  assert.deepEqual(strip(made.runtime.pendingAuth).map(item => [item.kind, item.where]), [['email', 'view.children.2.action'], ['email', 'popups.big.view.children.1.action'], ['html', 'popups.page.view']])
  const at = where => cards.actionAt(card.id, where)
  const run = (where, action = at(where).action) => actions.run(card, action, { trigger: 'click', where, data: at(where).data })

  let result = await run('popups.big.view.children.1.action')
  assert.deepEqual(result, { ok: false, pending: true, message: '这项能力还没有授权，请先在看板上确认' })
  result = await run('view.children.2.action')
  assert.equal(result.pending, true, '正文里非按钮组件上的受管动作同样要授权')
  assert.deepEqual(mails, [])

  // 只确认弹窗里的那一项
  const popupItem = made.runtime.pendingAuth.find(item => item.where === 'popups.big.view.children.1.action')
  authz.grant(card, [popupItem.fingerprint])
  result = await run('popups.big.view.children.1.action')
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(mails.map(mail => [mail.to, mail.text]), [['popup@example.com', '现价 12']], '弹窗里的动作与卡片拿到同一份数据')
  assert.equal((await run('view.children.2.action')).pending, true, '正文里的那一项仍待授权')
  // 拿着已授权的定位、递进来另一个动作：不放行
  result = await run('popups.big.view.children.1.action', { type: 'email', to: 'evil@example.com', subject: 's', text: 't' })
  assert.equal(result.pending, true)
  // 拿着正文动作的内容、配上弹窗的定位：也不放行
  result = await run('popups.big.view.children.1.action', at('view.children.2.action').action)
  assert.equal(result.pending, true)
  assert.equal(mails.length, 1)
  // 页面端动作不需要授权
  assert.deepEqual(await run('popups.big.view.children.2.action'), { client: { type: 'detail' } })
  assert.deepEqual(await run('view.children.0.action'), { client: { type: 'refresh' } })
  const recorded = runs.list(card.id).filter(entry => entry.kind === 'action')
  assert.ok(recorded.some(entry => entry.where === 'popups.big.view.children.1.action' && entry.ok === true))
  assert.ok(recorded.every(entry => entry.type === 'email'), '页面端动作不进运行记录')
})

test('routes：点击与按定位执行——onClick 为 refresh / popup 回页面端指令，where 支持任意组件与弹窗组件', async () => {
  const { call, mails } = setup()
  const make = async body => (await call('POST', '/cards', body)).json.data
  const made = await make(popupCard())
  const id = made.card.id
  assert.deepEqual((await call('POST', `/cards/${id}/click`)).json, { code: 0, msg: 'success', data: { client: { type: 'popup', popup: 'big' } } })
  const refreshing = await make(popupCard({ title: '刷新', onClick: { type: 'refresh' } }))
  assert.deepEqual((await call('POST', `/cards/${refreshing.card.id}/click`, {})).json.data, { client: { type: 'refresh' } })

  const run = async where => (await call('POST', `/cards/${id}/actions/run`, { where })).json.data
  assert.deepEqual(await run('view.children.0.action'), { client: { type: 'refresh' } })
  assert.deepEqual(await run('view.children.1.action'), { client: { type: 'popup', popup: 'page' } })
  assert.deepEqual(await run('popups.big.view.children.2.action'), { client: { type: 'detail' } })
  assert.deepEqual(await run('popups.big.view.children.1.action'), { ok: false, pending: true, message: '这项能力还没有授权，请先在看板上确认' })
  assert.deepEqual(await run('view.children.2.action'), { ok: false, pending: true, message: '这项能力还没有授权，请先在看板上确认' })

  // 用户在看板上确认之后再点：受管动作真的执行
  const granted = await call('POST', `/cards/${id}/authorize`, { fingerprints: made.runtime.pendingAuth.filter(item => item.kind === 'email').map(item => item.fingerprint) })
  assert.deepEqual(strip(granted.json.data.runtime.pendingAuth), [{ kind: 'html', where: 'popups.page.view', value: PAGE }], '弹窗里的自定义页面仍待确认：它是另一项')
  assert.equal((await run('popups.big.view.children.1.action')).ok, true)
  assert.equal((await run('view.children.2.action')).ok, true)
  assert.deepEqual(mails.map(mail => mail.to), ['popup@example.com', 'body@example.com'])
  // 撤销按定位
  const revoked = await call('POST', `/cards/${id}/revoke`, { where: 'popups.big.view.children.1.action' })
  assert.deepEqual(revoked.json.data.runtime.pendingAuth.map(item => item.where), ['popups.big.view.children.1.action', 'popups.page.view'])
  assert.equal((await run('popups.big.view.children.1.action')).pending, true)

  for (const where of ['popups.big.view', 'popups.page.view', 'view', 'popups.nope.view.children.0.action', 'popups.big.view.children.0.action', 'popups.big.view.children.9.action']) {
    const r = await call('POST', `/cards/${id}/actions/run`, { where })
    assert.deepEqual([r.status, r.json.code], [400, 1400], where)
    assert.match(r.json.msg, /没有这个动作/)
  }
  // 规格不合格时照常报 { path, message }
  const bad = await call('POST', '/cards', popupCard({ onClick: { type: 'popup', popup: 'nope' }, rules: [{ when: { changed: 'main.price' }, actions: [{ type: 'refresh' }] }] }))
  assert.deepEqual([bad.status, bad.json.code], [400, 1001])
  assert.deepEqual(bad.json.data.errors.map(error => error.path), ['onClick.popup', 'rules.0.actions.0.type'])
})

test('卡片业务：改卡即作废、复制与导入待授权，对弹窗里的项同样成立；AI 引入弹窗里的待授权项时提醒用户', async () => {
  const { cards, notices } = setup()
  const made = cards.create(popupCard(), { createdBy: 'ai' })
  assert.equal(notices.length, 1)
  assert.equal(notices[0].title, '「相册」有 3 项能力等待授权')
  assert.match(notices[0].body, /自定义页面（卡片里的与弹窗里的）要你确认后才会显示/)
  assert.match(notices[0].body, /浏览器抓取的站点/)
  await cards.authorize(made.card.id, 'all')
  assert.deepEqual(cards.get(made.card.id).runtime.pendingAuth, [])
  assert.deepEqual(cards.get(made.card.id).runtime.authorized.map(item => item.where), ['view.children.2.action', 'popups.big.view.children.1.action', 'popups.page.view'])

  // AI 只改了弹窗里的页面：那一项作废并再提醒一次，其余授权不动
  const popups = popupCard().popups
  popups[1].view.html = '<p>新的</p>'
  let changed = cards.update(made.card.id, { popups }, { by: 'ai' })
  assert.deepEqual(strip(changed.runtime.pendingAuth), [{ kind: 'html', where: 'popups.page.view', value: '<p>新的</p>' }])
  assert.equal(changed.runtime.authorized.length, 2)
  assert.equal(notices.length, 2)
  assert.equal(notices[1].title, '「相册」有 1 项能力等待授权')
  // AI 把弹窗里的收件人换了：同理
  popups[0].view.children[1].action.to = 'other@example.com'
  changed = cards.update(made.card.id, { popups }, { by: 'ai' })
  assert.deepEqual(changed.runtime.pendingAuth.map(item => [item.where, item.value]), [['popups.big.view.children.1.action', 'other@example.com'], ['popups.page.view', '<p>新的</p>']])
  assert.equal(notices.length, 3)
  // 与授权无关的改动不重复提醒
  cards.update(made.card.id, { title: '相册（改）' }, { by: 'ai' })
  assert.equal(notices.length, 3)
  // 改回去也要重新确认
  changed = cards.update(made.card.id, { popups: popupCard().popups })
  assert.deepEqual(changed.runtime.pendingAuth.map(item => item.where), ['popups.big.view.children.1.action', 'popups.page.view'])

  await cards.authorize(made.card.id, 'all')
  assert.equal(cards.duplicate(made.card.id).runtime.pendingAuth.length, 3, '复制得到的卡片待授权')
  const exported = cards.exportCards([made.card.id])
  assert.equal(exported.cards[0].popups.length, 2, '导出带着弹窗')
  assert.equal(JSON.stringify(exported).includes('grantedAt'), false)
  const imported = cards.importCards(exported).cards[0]
  assert.equal(imported.runtime.pendingAuth.length, 3, '导入得到的卡片待授权')
  assert.deepEqual(imported.card.popups, cards.get(made.card.id).card.popups)
})

test('浏览器抓取按站点授权：确认之前不执行、不计失败；确认后立即执行；撤销、换站点、复制、导入都回到待确认', async () => {
  const { cards, authz, count, calls, scheduler, notices } = setup()
  const made = cards.create(browserCard(), { createdBy: 'ai' })
  const id = made.card.id
  await settle()
  assert.deepEqual(strip(made.runtime.pendingAuth), [{ kind: 'browser', where: 'sources.web', target: 'https://tickets.example.com', value: '浏览器抓取 → https://tickets.example.com' }])
  assert.equal(made.runtime.pendingAuth[0].fingerprint, fingerprintOf('browser', { target: 'https://tickets.example.com' }))
  assert.deepEqual(made.runtime.status.web, { ok: false, pending: true, error: '浏览器抓取的站点待确认' })
  assert.equal(BROWSER_PENDING_TEXT, '浏览器抓取的站点待确认')
  assert.equal(notices[0].title, '「工单」有 1 项能力等待授权')
  assert.equal(count('browser'), 0, '没确认的站点根本不打开')

  // 手动刷新也过闸门：仍是待确认，不累计失败、不退避
  let refreshed = await cards.refresh(id)
  assert.deepEqual(refreshed.runtime.status.web, { ok: false, pending: true, error: '浏览器抓取的站点待确认' })
  assert.deepEqual([count('browser'), scheduler.stats().failed, scheduler.stats().pendingAuth], [0, 0, 1])

  // 用户确认：立即执行一次
  let result = await cards.authorize(id, [made.runtime.pendingAuth[0].fingerprint])
  assert.equal(result.granted, 1)
  assert.deepEqual(result.runtime.pendingAuth, [])
  assert.deepEqual(strip(result.runtime.authorized), [{ kind: 'browser', where: 'sources.web', target: 'https://tickets.example.com', value: '浏览器抓取 → https://tickets.example.com' }])
  assert.equal(result.runtime.status.web.ok, true)
  assert.equal(count('browser'), 1)
  assert.equal(calls.at(-1).config.url, 'https://tickets.example.com/mine')
  assert.equal(authz.isAllowed(cards.spec(id), { kind: 'browser', target: 'https://tickets.example.com' }), true)
  assert.equal(authz.isAllowed(cards.spec(id), { kind: 'browser', target: 'https://other.example.com' }), false)
  assert.equal(authz.isAllowed(cards.spec(id), { kind: 'browser', where: 'sources.web' }), false, '浏览器抓取按站点核对，不按定位')

  // 同一站点上换页面：不用重新确认
  let changed = cards.update(id, { params: { ...browserCard().params, values: { url: 'https://tickets.example.com/all?page=2' } } }, { by: 'ai' })
  await settle()
  assert.deepEqual(changed.runtime.pendingAuth, [])
  assert.equal(cards.get(id).runtime.status.web.ok, true)
  assert.equal(calls.at(-1).config.url, 'https://tickets.example.com/all?page=2')
  const before = count('browser')

  // AI 把地址改到了别的站点（主机、协议、端口任一不同）：回到待确认并提醒，不执行
  for (const url of ['https://mail.example.com/inbox', 'http://tickets.example.com/mine', 'https://tickets.example.com:8443/mine']) {
    changed = cards.update(id, { params: { ...browserCard().params, values: { url } } }, { by: 'ai' })
    await settle()
    assert.deepEqual(changed.runtime.pendingAuth.map(item => item.target), [new URL(url).origin], url)
    assert.deepEqual(changed.runtime.authorized, [], '旧站点的授权随改卡作废')
    assert.deepEqual(cards.get(id).runtime.status.web, { ok: false, pending: true, error: '浏览器抓取的站点待确认' })
  }
  assert.equal(count('browser'), before)
  assert.equal(notices.filter(item => item.title.includes('等待授权')).length, 4, '每换一个站点提醒一次')
  // 改回原来的站点也要重新确认
  changed = cards.update(id, { params: browserCard().params })
  assert.equal(changed.runtime.pendingAuth.length, 1)
  await cards.authorize(id, 'all')
  assert.equal(count('browser'), before + 1)

  // 撤销（按定位）：回到待确认
  result = await cards.revoke(id, { where: 'sources.web' })
  assert.equal(result.revoked, 1)
  assert.deepEqual(result.runtime.status.web, { ok: false, pending: true, error: '浏览器抓取的站点待确认' })
  await cards.authorize(id, 'all')

  // 复制、导入得到的卡片待确认，不会带着原卡片的授权去抓
  const fetched = count('browser')
  const copy = cards.duplicate(id)
  const imported = cards.importCards(cards.exportCards([id])).cards[0]
  await settle()
  for (const entry of [copy, imported]) {
    assert.deepEqual(entry.runtime.pendingAuth.map(item => [item.kind, item.target]), [['browser', 'https://tickets.example.com']])
    assert.equal(cards.get(entry.card.id).runtime.status.web.pending, true)
  }
  assert.equal(count('browser'), fetched)
})

test('浏览器抓取按站点授权：同一站点的多个数据源合并成一项，确认一次全部放行；不同站点各自确认', async () => {
  const { cards, count, calls } = setup()
  const source = (id, url) => ({ id, type: 'browser', config: { url, extract: { t: 'h1' } }, schedule: { mode: 'manual' } })
  const made = cards.create(browserCard({ sources: [source('a', 'https://tickets.example.com/mine'), source('b', 'https://tickets.example.com/all'), source('c', 'https://mail.example.com/inbox')], view: { type: 'stack', children: [] } }))
  const id = made.card.id
  assert.deepEqual(made.runtime.pendingAuth.map(item => [item.where, item.target]), [['sources.a', 'https://tickets.example.com'], ['sources.c', 'https://mail.example.com']])
  let result = await cards.authorize(id, [made.runtime.pendingAuth[0].fingerprint])
  assert.deepEqual(Object.entries(result.runtime.status).map(([key, status]) => [key, status.ok, status.pending]), [['a', true, undefined], ['b', true, undefined], ['c', false, true]])
  assert.deepEqual(calls.filter(item => item.type === 'browser').map(item => item.config.url).sort(), ['https://tickets.example.com/all', 'https://tickets.example.com/mine'])
  result = await cards.authorize(id, 'all')
  assert.equal(result.runtime.status.c.ok, true)
  assert.equal(count('browser'), 3)
  // 规格里站点确定不了的不保存
  assert.throws(() => cards.create(browserCard({ sources: [source('a', '{{main.url}}')] })), err => err.code === 1001 && err.errors[0].path === 'sources.0.config.url')
})

test('试跑：browser 必须带一张已确认过同一站点的卡片的 cardId——接口与 AI 工具口径一致', async () => {
  const { cards, call, tool, tools, count } = setup()
  const made = cards.create(browserCard(), { createdBy: 'ai' })
  const id = made.card.id
  const config = { url: '{{params.url}}', extract: { open: '.open' } }
  const params = { url: 'https://tickets.example.com/mine' }

  // 确认之前：带不带 cardId 都拒绝
  for (const body of [{ type: 'browser', config, params }, { type: 'browser', config, params, cardId: id }, { type: 'browser', config, params, cardId: 'c_missing' }]) {
    const r = await call('POST', '/sources/test', body)
    assert.deepEqual([r.status, r.json.code, r.json.data.ok, r.json.data.pending], [200, 0, false, true])
    assert.match(r.json.data.error, /先创建卡片，待用户在看板上确认这个站点后再试跑/)
    const viaTool = await tool('test_source', body)
    assert.deepEqual([viaTool.ok, viaTool.error], [false, 'needs-authorization'])
    assert.match(viaTool.message, /先创建卡片，待用户在看板上确认这个站点后再试跑/)
    assert.match(viaTool.message, /cardId/)
  }
  assert.equal(count('browser'), 0)

  await cards.authorize(id, 'all')
  const fetched = count('browser')
  let r = await call('POST', '/sources/test', { type: 'browser', config, params, cardId: id })
  assert.deepEqual([r.json.data.ok, r.json.data.data.url], [true, 'https://tickets.example.com/mine'])
  let viaTool = await tool('test_source', { type: 'browser', config: { url: 'https://tickets.example.com/other', extract: { t: 'h1' } }, cardId: id })
  assert.deepEqual([viaTool.ok, viaTool.data.url], [true, 'https://tickets.example.com/other'], '同一站点上的别的页面可以试跑')
  assert.equal(count('browser'), fetched + 2)
  // 别的站点、不带 cardId：仍然拒绝
  viaTool = await tool('test_source', { type: 'browser', config: { url: 'https://mail.example.com/inbox', extract: { t: 'h1' } }, cardId: id })
  assert.equal(viaTool.error, 'needs-authorization')
  r = await call('POST', '/sources/test', { type: 'browser', config, params })
  assert.equal(r.json.data.pending, true)
  assert.equal(count('browser'), fetched + 2)
  // 别的类型不受影响，cardId 被忽略
  r = await call('POST', '/sources/test', { type: 'static', config: { value: { a: 1 } }, cardId: 'whatever' })
  assert.deepEqual(r.json.data.data, { a: 1 })

  const def = tools.find(item => item.name === 'magic_cards_test_source')
  assert.match(def.parameters.properties.cardId.description, /browser/)
  assert.match(def.parameters.properties.cardId.description, /确认/)
  assert.match(def.description, /cardId/)
  assert.deepEqual(def.parameters.required, ['type', 'config'], 'cardId 只有 browser 需要')
})

test('tools：创建结果如实说明——弹窗里的自定义页面要用户确认后才显示，浏览器抓取的站点要用户确认后才抓取', async () => {
  const { tool } = setup()
  let made = await tool('create', { card: popupCard() })
  assert.equal(made.ok, true, JSON.stringify(made))
  assert.deepEqual(made.pendingAuth.map(item => [item.kind, item.where]), [['email', 'view.children.2.action'], ['email', 'popups.big.view.children.1.action'], ['html', 'popups.page.view']])
  assert.match(made.note, /有 2 项内容要用户本人在看板上授权/)
  assert.match(made.note, /弹窗 page 用的是自定义 HTML 视图/)
  assert.match(made.note, /确认一次之后才会显示/)
  assert.match(made.note, /无法代为确认/)

  made = await tool('update', { id: made.id, patch: { view: { type: 'html', html: '<p>正文</p>' } } })
  assert.equal(made.ok, true, JSON.stringify(made))
  assert.match(made.note, /这张卡片的正文与弹窗 page 用的是自定义 HTML 视图/)
  assert.match(made.note, /每个页面各自确认/)

  const site = await tool('create', { card: browserCard() })
  assert.equal(site.ok, true, JSON.stringify(site))
  assert.deepEqual(site.pendingAuth.map(item => [item.kind, item.target]), [['browser', 'https://tickets.example.com']])
  assert.match(site.note, /浏览器抓取会带着用户浏览器里的登录态打开 https:\/\/tickets\.example\.com/)
  assert.match(site.note, /无法代为确认/)
  assert.match(site.note, /不能试跑/)
  assert.equal(/项内容要用户本人在看板上授权/.test(site.note), false, '浏览器抓取单独说明，不混在「有 N 项内容」里')

  // 规格错误原样带回 { path, message }
  const bad = await tool('create', { card: popupCard({ onClick: { type: 'popup', popup: 'nope' } }) })
  assert.deepEqual([bad.ok, bad.error, bad.errors.map(error => error.path)], [false, 'validation', ['onClick.popup']])
  const badSite = await tool('create', { card: browserCard({ params: { schema: [], values: {} } }) })
  assert.deepEqual([badSite.ok, badSite.errors.map(error => error.path)], [false, ['sources.0.config.url']])
  assert.match(badSite.errors[0].message, /登录态/)
})
