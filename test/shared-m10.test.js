/*
 * @Description: M10 共用逻辑测试：openSession 动作与 feed 的行级动作 rowAction 的校验、会话 id 的写法、动作位置清单、密钥引用检查的覆盖
 * @Author: Yohann
 * @Date: 2026-12-25 14:20:00
 * @FilePath: /test/shared-m10.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findSecretIssues } from '../src/host/secretlint.js'
import { actionSites, normalizeCard, ROW_ACTION_TYPES, secretUses, sensitiveItems, SESSION_ID_RE, validateCard } from '../src/shared/spec.js'

const OPEN = { type: 'openSession', sessionId: '{{row.id}}' }
const feed = (over = {}) => ({ type: 'feed', items: '{{main.items}}', rowAction: OPEN, ...over })
const cardOf = (children, over = {}) => normalizeCard({
  id: 'c_m10',
  title: '会话榜单',
  params: { schema: [{ key: 'token', type: 'secret' }], values: {} },
  sources: [{ id: 'main', type: 'dsh', config: { kind: 'sessions' } }],
  view: { type: 'stack', children },
  ...over
})
const pathsOf = card => validateCard(card).errors.map(error => error.path)

test('会话 id 的写法：放行宿主的各种 id，拒绝空白、控制字符、不可见字符与超长', () => {
  for (const id of ['session-0b0e7a52-5f0e-4a53-9f9b-2f1f7e1f0a11', '0b0e7a52-5f0e-4a53-9f9b-2f1f7e1f0a11', 'im-0123456789abcdef0123456789abcdef', 'webhook-1', 'a.b:c/d', '自定义', 'x'.repeat(200)]) assert.ok(SESSION_ID_RE.test(id), id)
  for (const id of ['', ' ', 'a b', 'a\n', 'a\tb', 'a\u0000', 'a\u007f', 'a\u200b', 'a\u202e', 'x'.repeat(201)]) assert.equal(SESSION_ID_RE.test(id), false, JSON.stringify(id))
})

test('validateCard：openSession 必须有非空的 sessionId，可用在点击事件与组件上，规则里不行', () => {
  assert.deepEqual(pathsOf(cardOf([{ type: 'button', label: '开', action: { type: 'openSession', sessionId: 's_1' } }], { onClick: { type: 'openSession', sessionId: '{{main.items.0.id}}' } })), [])
  for (const sessionId of [undefined, null, '', '  ', 5, {}]) assert.deepEqual(pathsOf(cardOf([], { onClick: { type: 'openSession', sessionId } })), ['onClick.sessionId'])
  assert.deepEqual(pathsOf(cardOf([], { rules: [{ when: { changed: 'main.total' }, actions: [{ type: 'openSession', sessionId: 's_1' }] }] })), ['rules.0.actions.0.type'])
})

test('validateCard：rowAction 只有 feed 能写，只允许 openSession，弹窗里同样检查', () => {
  assert.deepEqual([...ROW_ACTION_TYPES], ['openSession'])
  assert.deepEqual(pathsOf(cardOf([feed(), feed({ rowAction: null }), feed({ action: { type: 'refresh' } })])), [])
  assert.deepEqual(pathsOf(cardOf([{ type: 'table', rows: [], rowAction: OPEN }])), ['view.children.0.rowAction'])
  for (const type of ['link', 'detail', 'command', 'webhook', 'nope', undefined]) {
    assert.deepEqual(pathsOf(cardOf([feed({ rowAction: { type, url: 'https://a.example', command: 'echo 1' } })])), ['view.children.0.rowAction.type'], String(type))
  }
  assert.deepEqual(pathsOf(cardOf([feed({ rowAction: 'x' })])), ['view.children.0.rowAction'])
  assert.deepEqual(pathsOf(cardOf([feed({ rowAction: { type: 'openSession' } })])), ['view.children.0.rowAction.sessionId'])
  // action 与 rowAction 各查各的，一处出错不掩盖另一处
  assert.deepEqual(pathsOf(cardOf([feed({ action: { type: 'link' }, rowAction: { type: 'openSession' } })])), ['view.children.0.action.url', 'view.children.0.rowAction.sessionId'])
  const popups = [{ id: 'all', view: { type: 'stack', children: [feed({ rowAction: { type: 'refresh' } })] } }]
  assert.deepEqual(pathsOf(cardOf([], { popups })), ['popups.0.view.children.0.rowAction.type'])
})

test('actionSites：列出 rowAction；需要授权的清单不因它多出条目', () => {
  const card = cardOf([feed({ action: { type: 'refresh' } })], { popups: [{ id: 'all', view: { type: 'stack', children: [feed()] } }] })
  assert.deepEqual(actionSites(card).map(site => [site.where, site.path, site.popup, site.action.type]), [
    ['onClick', 'onClick', false, 'detail'],
    ['view.children.0.action', 'view.children.0.action', false, 'refresh'],
    ['view.children.0.rowAction', 'view.children.0.rowAction', false, 'openSession'],
    ['popups.all.view.children.0.rowAction', 'popups.0.view.children.0.rowAction', true, 'openSession']
  ])
  assert.deepEqual(sensitiveItems(card), [])
})

test('rowAction 里不能引用密钥：正文与弹窗都拦下，且正文只报一处', () => {
  const leak = feed({ rowAction: { type: 'openSession', sessionId: '{{secret.token}}' } })
  assert.deepEqual(pathsOf(cardOf([leak])), ['view.children.0.rowAction.sessionId'])
  assert.deepEqual(secretUses(cardOf([leak])), [])
  assert.deepEqual(pathsOf(cardOf([], { popups: [{ id: 'all', view: { type: 'stack', children: [leak] } }] })), ['popups'])
  const undeclared = feed({ rowAction: { type: 'openSession', sessionId: '{{secret.other}}' } })
  assert.deepEqual(findSecretIssues(cardOf([undeclared])).map(error => error.path), ['params.schema'])
})
