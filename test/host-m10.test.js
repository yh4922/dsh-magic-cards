/*
 * @Description: M10 宿主端测试：openSession 动作、rowAction 的定位、按行 id 执行（重新排序后仍命中正确的行、行不存在、类型被拒、行数据不二次展开）、已有卡片的授权不受影响
 * @Author: Yohann
 * @Date: 2026-12-25 14:20:00
 * @FilePath: /test/host-m10.test.js
 */
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { createActionRunner } from '../src/host/actions/index.js'
import { describeItems, locate } from '../src/host/authz.js'
import { createCardService } from '../src/host/cards.js'
import { API_BASE } from '../src/host/meta.js'
import { createApiDispatcher } from '../src/host/routes.js'
import { normalizeCard } from '../src/shared/spec.js'

const OPEN = { type: 'openSession', sessionId: '{{row.id}}' }
const GONE = { ok: false, message: '列表已更新，请再点一次' }
const opened = sessionId => ({ client: { type: 'openSession', sessionId } })
const feed = (over = {}) => ({ type: 'feed', items: '{{main.items}}', rowAction: OPEN, ...over })
const cardOf = (children, over = {}) => normalizeCard({
  id: 'c_m10',
  title: '会话榜单',
  sources: [{ id: 'main', type: 'dsh', config: { kind: 'sessions' } }],
  view: { type: 'stack', children },
  ...over
})

/** 存储与调度器是桩：直接放进一张（可能绕过校验的）卡片，数据随时能换 */
function setup (card, data) {
  const state = { data }
  const store = { get: id => (id === card.id ? card : null), has: id => id === card.id, count: () => 1, list: () => [card] }
  const scheduler = { sync: () => {}, getRuntime: () => ({ data: state.data, status: {}, history: {} }) }
  const executed = []
  const actions = createActionRunner({ authz: { isAllowed: () => true }, exec: async (...args) => { executed.push(args); return { code: 0, stdout: '', stderr: '' } } })
  const devlog = { write: () => true }
  const cards = createCardService({ store, devlog, scheduler })
  const dispatch = createApiDispatcher({ cards, devlog, scheduler, actions })
  const post = async body => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    Object.assign(req, { method: 'POST', url: `${API_BASE}/cards/${card.id}/actions/run`, headers: { 'content-type': 'application/json' } })
    const res = { status: 0, headersSent: false, text: '' }
    res.writeHead = status => { res.status = status; res.headersSent = true }
    res.end = (out = '') => { res.text = out }
    await dispatch(req, res)
    return { status: res.status, json: JSON.parse(res.text) }
  }
  const click = async (row, where = 'view.children.0.rowAction') => {
    const res = await post({ where, row })
    assert.equal(res.status, 200, JSON.stringify(res.json))
    return res.json.data
  }
  return { state, post, click, executed }
}

test('openSession：展开模板后回页面端指令；id 写法不对时如实失败；规则触发时忽略', async () => {
  const runner = createActionRunner()
  const card = cardOf([])
  const go = (sessionId, options) => runner.run(card, { type: 'openSession', sessionId }, { where: 'onClick', data: { main: { id: 'session-1', n: 5, bad: 'a b' } }, ...options })
  assert.deepEqual(await go('session-9'), opened('session-9'))
  assert.deepEqual(await go('{{main.id}}'), opened('session-1'))
  for (const bad of ['{{main.none}}', '{{main.n}}', '{{main.bad}}', '', 'a\nb', 'x'.repeat(201), undefined]) {
    assert.deepEqual(await go(bad), { ok: false, message: '会话 id 不正确，无法打开' }, String(bad))
  }
  assert.equal((await go('session-9', { trigger: 'rule' })).skipped, true)
  assert.deepEqual(runner.list().find(item => item.type === 'openSession').describe.fields.map(field => [field.key, field.required]), [['sessionId', true]])
})

test('locate：支持正文与弹窗里的 rowAction，action 的结果不变', () => {
  const card = cardOf([feed({ action: { type: 'refresh' } }), { type: 'text', text: 'x' }], { popups: [{ id: 'all', view: { type: 'stack', children: [feed()] } }] })
  assert.deepEqual(locate(card, 'view.children.0.action'), { scope: 'action', action: { type: 'refresh' } })
  assert.deepEqual(locate(card, 'view.children.0.rowAction'), { scope: 'action', action: OPEN, rowOf: card.view.children[0] })
  assert.deepEqual(locate(card, 'popups.all.view.children.0.rowAction').action, OPEN)
  for (const where of ['view.children.1.rowAction', 'view.children.9.rowAction', 'view.children.0.rowAction.type', 'view.rowAction', 'popups.nope.view.children.0.rowAction']) assert.equal(locate(card, where), null, where)
})

test('行级执行：按 id 找行，列表重新排序后仍打开同一个会话；行不在了请用户再点一次', async () => {
  const a = { id: 'session-a', title: '甲' }
  const b = { id: 'session-b', title: '乙' }
  const { state, click } = setup(cardOf([feed()], { popups: [{ id: 'all', view: { type: 'stack', children: [feed()] } }] }), { main: { items: [a, b] } })
  assert.deepEqual(await click('session-a'), opened('session-a'))
  assert.deepEqual(await click('session-b', 'popups.all.view.children.0.rowAction'), opened('session-b'))
  state.data = { main: { items: [b, null, 'x', { title: '没有 id' }, a] } }
  assert.deepEqual(await click('session-a'), opened('session-a'))
  state.data = { main: { items: [b] } }
  assert.deepEqual(await click('session-a'), GONE)
  assert.deepEqual(await click('undefined'), GONE, '没有 id 的行不会被字面 undefined 命中')
  for (const data of [{}, { main: null }, { main: { items: 'x' } }]) {
    state.data = data
    assert.deepEqual(await click('session-a'), GONE)
  }
})

test('行级执行：数字 id 按文本匹配；其他字段可引用；名叫 row 的数据源不会顶掉被点的那一行', async () => {
  const { click } = setup(cardOf([feed({ rowAction: { type: 'openSession', sessionId: 'im-{{row.id}}-{{row.key}}' } })]), { main: { items: [{ id: 7, key: 'k7' }] }, row: { id: 'evil', key: 'evil' } })
  assert.deepEqual(await click('7'), opened('im-7-k7'))
})

test('行级执行：行数据里的模板文本是数据，不会被再展开一次', async () => {
  const id = '{{main.hidden}}'
  const { click } = setup(cardOf([feed()], { params: { schema: [{ key: 'p', type: 'text' }], values: { p: '参数值' } } }), { main: { hidden: 'session-hidden', items: [{ id }, { id: '{{params.p}}' }] } })
  assert.deepEqual(await click(id), opened(id))
  assert.deepEqual(await click('{{params.p}}'), opened('{{params.p}}'))
  assert.deepEqual(await click('session-hidden'), GONE)
})

test('行级执行：缺 row、row 不合规、给普通动作带 row 都报 400；页面多传的内容不起作用', async () => {
  const { post } = setup(cardOf([feed({ action: { type: 'refresh' } })]), { main: { items: [{ id: 'session-a' }] } })
  const where = 'view.children.0.rowAction'
  for (const row of [undefined, null, '', 0, { id: 'session-a' }, ['session-a'], 'x'.repeat(201)]) {
    const res = await post({ where, row })
    assert.deepEqual([res.status, res.json.code], [400, 1400], JSON.stringify(row))
    assert.match(res.json.msg, /必须带 row/)
  }
  for (const other of ['view.children.0.action', 'onClick']) {
    const res = await post({ where: other, row: 'session-a' })
    assert.equal(res.status, 400)
    assert.match(res.json.msg, /row 只能用于行级动作/)
  }
  assert.deepEqual((await post({ where: 'view.children.0.action' })).json.data, { client: { type: 'refresh' } })
  assert.deepEqual((await post({ where, row: 'session-a', sessionId: 'evil', items: [{ id: 'evil' }] })).json.data, opened('session-a'))
})

test('行级执行：绕过校验的老数据也不能执行别的类型，不是 feed 的组件没有行级动作', async () => {
  const items = [{ id: 'session-a' }]
  for (const action of [{ type: 'command', command: 'echo {{row.id}}' }, { type: 'link', url: 'https://a.example/{{row.id}}' }]) {
    const { click, executed } = setup(cardOf([feed({ rowAction: action })]), { main: { items } })
    const result = await click('session-a')
    assert.equal(result.ok, false)
    assert.match(result.message, /行级动作只能是 openSession/)
    assert.deepEqual(executed, [], '即使授权放行也没有执行')
  }
  const { post } = setup(cardOf([{ type: 'table', items: '{{main.items}}', rowAction: OPEN }]), { main: { items } })
  assert.equal((await post({ where: 'view.children.0.rowAction', row: 'session-a' })).status, 400)
})

test('授权：给 feed 加上 rowAction 不改变其他内容的授权定位与指纹', () => {
  const mail = { type: 'button', label: '发', action: { type: 'email', to: 'a@example.com', subject: 's', text: 't' } }
  const items = rowAction => describeItems(cardOf([feed({ rowAction }), mail], { onClick: { type: 'webhook', url: 'https://hooks.example/a' } }))
  assert.equal(items(undefined).length, 2)
  assert.deepEqual(items(OPEN), items(undefined))
})
