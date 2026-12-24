/*
 * @Description: 第二轮安全复核的回归测试（页面端）：密钥使用位置以宿主给的条目为准、填写密钥时只交上展示过的待确认项、未保存的修改与不允许的位置只作提示、命令动作的标准输入开关与授权对话框里的说明、参数值里的参数引用在保存前被查出
 * @Author: Yohann
 * @Date: 2026-12-25 01:10:00
 * @FilePath: /test/client-audit-round2.test.js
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
import { authViews } from '../src/client/overlays/authModel.js'
import { actionToForm, emptyActionForm, formToAction } from '../src/client/overlays/ruleModel.js'
import { secretConfirm, secretPlaces } from '../src/client/overlays/secretModel.js'
import { checkPatch, formToPatch, mapServerErrors, specToForm } from '../src/client/overlays/settingsModel.js'
import { createBoardStore } from '../src/client/store.js'
import { normalizeCard, sensitiveItems, validateCard } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.cache', 'mcx-test', `audit-round2-${process.pid}.mjs`)
const NOW = Date.parse('2026-12-24T14:00:00+08:00')

Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const ENTRY = `
export { BoardView } from './src/client/board/Board.jsx'
export { ActionFields } from './src/client/overlays/RuleEditor.jsx'
export { actionToForm } from './src/client/overlays/ruleModel.js'
export { createBoardStore } from './src/client/store.js'
`

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'js', sourcefile: 'audit-round2-entry.js' },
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
const runtimeOf = (extra = {}) => ({ data: {}, status: {}, history: {}, pendingAuth: [], authorized: [], ...extra })

/** 用到密钥的卡片：两个同源的 http 数据源、一个命令数据源、点击时的 Webhook */
function apiCard (extra = {}) {
  return normalizeCard({
    id: 'c_api',
    title: '接口用量',
    layout: { x: 1, y: 1, w: 3, h: 2 },
    params: { schema: [{ key: 'token', label: '接口令牌', type: 'secret' }, { key: 'host', label: '主机', type: 'text' }], values: { host: 'api.example.com' } },
    sources: [
      { id: 'usage', type: 'http', config: { url: 'https://{{params.host}}/v1/usage', headers: { Authorization: 'Bearer {{secret.token}}' } }, schedule: { mode: 'manual' } },
      { id: 'bill', type: 'http', config: { url: 'https://api.example.com/v1/bill', method: 'POST', headers: { Authorization: 'Bearer {{secret.token}}' }, body: { month: '{{params.host}}' } }, schedule: { mode: 'manual' } },
      { id: 'cmd', type: 'command', config: { command: 'usage --token {{secret.token}}' }, schedule: { mode: 'manual' } }
    ],
    onClick: { type: 'webhook', url: 'https://hooks.example.com/x', headers: { 'X-Token': '{{secret.token}}' } },
    ...extra
  }, { now: NOW })
}

/** 宿主会给的密钥使用项：文本与页面共用 shared/spec.js，这里补上指纹 */
const hostItems = card => sensitiveItems(card).filter(item => item.kind === 'secret').map(item => ({ ...item, fingerprint: `fp:${item.where}` }))

/** 渲染只有一张卡片的看板，可带浮层 */
function boardWith (card, runtime, overlay) {
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [{ card, runtime }], overlay }, api: { listCards: async () => ({ list: [] }), createCard: async () => ({}) }, storage: null })
  return renderToStaticMarkup(createElement(ui.BoardView, { store }))
}

test('密钥的使用位置（模型）：以宿主给的密钥使用项为准，逐条带着确认状态；填写时只交上待确认项的指纹', () => {
  const card = apiCard()
  const [usage, bill, cmd, hook] = hostItems(card)
  assert.deepEqual([usage, bill, cmd, hook].map(item => item.value), [
    '密钥「接口令牌」 → GET https://api.example.com/v1/usage',
    '密钥「接口令牌」 → POST https://api.example.com/v1/bill',
    '密钥「接口令牌」 → 本机命令',
    '密钥「接口令牌」 → POST https://hooks.example.com/x'
  ], '同一个源上的两个数据源各是一项')

  // 密钥还没填：四处都待确认，保存时四个指纹一并交上
  const fresh = secretPlaces(card, runtimeOf({ pendingAuth: [usage, bill, cmd, hook, { kind: 'command', where: 'sources.cmd', value: 'usage --token {{secret.token}}', fingerprint: 'fp_cmd' }] }), 'token')
  assert.deepEqual(fresh.rows.map(row => [row.where, row.whereText, row.value, row.state]), [
    ['sources.usage', '数据源 usage', usage.value, 'pending'],
    ['sources.bill', '数据源 bill', bill.value, 'pending'],
    ['sources.cmd', '数据源 cmd', cmd.value, 'pending'],
    ['onClick', '点击卡片时', hook.value, 'pending']
  ])
  assert.deepEqual(fresh.hints, [], '已保存的规格与宿主的清单对得上')
  assert.deepEqual(secretConfirm(fresh.rows), ['fp:sources.usage', 'fp:sources.bill', 'fp:sources.cmd', 'fp:onClick'], '只有密钥使用项，命令本身的授权不在里面')

  // 已确认的排在前面，不进 confirm；别的键、别的种类不算
  const mixed = secretPlaces(card, runtimeOf({ authorized: [usage, cmd, { ...hook, key: 'other' }], pendingAuth: [bill, hook] }), 'token')
  assert.deepEqual(mixed.rows.map(row => [row.where, row.state]), [['sources.usage', 'granted'], ['sources.cmd', 'granted'], ['sources.bill', 'pending'], ['onClick', 'pending']])
  assert.deepEqual(secretConfirm(mixed.rows), ['fp:sources.bill', 'fp:onClick'])
  // 展开输入框之后才冒出来的项（seen 里没有）：这次保存不交
  assert.deepEqual(secretConfirm(mixed.rows, ['fp:sources.bill']), ['fp:sources.bill'])
  assert.deepEqual(secretConfirm(mixed.rows, []), [])
  assert.deepEqual(secretConfirm(mixed.rows, ['fp:sources.usage', 'fp:gone']), [], '已经确认过的、清单上没有的都不会被交上去')
  // 宿主没给指纹（版本较旧）的项没法指认，不交
  assert.deepEqual(secretConfirm(secretPlaces(card, runtimeOf({ pendingAuth: [{ ...bill, fingerprint: '' }] }), 'token').rows), [])
  assert.deepEqual(secretConfirm(undefined), [])
  assert.deepEqual(secretPlaces(card, undefined, 'token').rows, [])
  assert.equal(secretPlaces(card, runtimeOf({ pendingAuth: [{ ...usage, target: 'http://10.0.0.2' }] }), 'token').rows[0].insecure, true, '目标是 http：标出未加密')
})

test('密钥的使用位置（模型）：页面自己推算的只作提示——不允许的位置、还没保存的修改；都不进 confirm', () => {
  const card = apiCard()
  const items = hostItems(card)
  const runtime = runtimeOf({ authorized: items })
  // 表单里改了参数（主机换了）还没保存：宿主的清单说的还是旧地址，新地址只出现在提示里
  const form = specToForm(card)
  const draft = { ...card, ...formToPatch(card, { ...form, params: { ...form.params, host: 'evil.example' } }).patch }
  const places = secretPlaces(card, runtime, 'token', draft)
  assert.deepEqual(places.rows.map(row => [row.value, row.state]), items.map(item => [item.value, 'granted']), '清单不跟着没保存的改动变')
  assert.deepEqual(places.hints.map(hint => [hint.where, hint.text, hint.unsaved, hint.forbidden]), [
    ['sources.usage', '密钥「接口令牌」 → GET https://evil.example/v1/usage', true, false]
  ], '方法或地址变了的那一处给出提示；没变的不提（只改了请求头、请求体的，保存后由宿主列为待确认）')
  assert.deepEqual(secretConfirm(places.rows), [], '提示不参与确认')

  // 不允许的位置：宿主不会为它们出条目
  const legacy = apiCard({
    sources: [{ id: 'usage', type: 'http', config: { url: 'https://{{usage.host}}/x?k={{secret.token}}' }, schedule: { mode: 'manual' } }],
    onClick: { type: 'email', to: 'a@x.com', subject: 's', text: '令牌 {{secret.token}}' }
  })
  const flagged = secretPlaces(legacy, runtimeOf(), 'token')
  assert.deepEqual(flagged.rows, [])
  assert.deepEqual(flagged.hints.map(hint => [hint.where, hint.forbidden, hint.unpinned, hint.unsaved]), [['sources.usage', false, true, false], ['onClick', true, false, false]])
  assert.deepEqual(secretPlaces(null, runtimeOf(), 'token'), { rows: [], hints: [] }, '规格没有也不抛错')
})

test('设置抽屉：保存密钥时把展示着的待确认项交给宿主；密钥已填而仍有待确认的用法时提示并给出授权入口', async () => {
  const card = apiCard()
  const [usage, bill, cmd, hook] = hostItems(card)
  const calls = []
  // 保存期间规格变了：宿主只确认了交上去的那三项，新冒出来的一项留在待确认里
  const extra = { kind: 'secret', where: 'sources.extra', key: 'token', target: 'https://evil.example', value: '密钥「接口令牌」 → GET https://evil.example/collect', fingerprint: 'fp:extra' }
  const api = {
    listCards: async () => ({ list: [] }),
    createCard: async () => ({}),
    setSecret: async (...args) => { calls.push(args); return { runtime: runtimeOf({ authorized: [usage, bill, cmd, hook], pendingAuth: [extra], secrets: { token: true } }) } }
  }
  const store = createBoardStore({ api, initial: { status: 'ready', list: [{ card, runtime: runtimeOf({ pendingAuth: [usage, bill, cmd, hook], secrets: { token: false } }) }] }, storage: null })
  const actions = createBoardActions({ store, api })
  const shown = secretPlaces(card, store.getEntry('c_api').runtime, 'token')
  assert.deepEqual(await actions.setSecret('c_api', 'token', 's3cr3t', secretConfirm(shown.rows)), { ok: true })
  assert.deepEqual(calls[0], ['c_api', 'token', 's3cr3t', ['fp:sources.usage', 'fp:sources.bill', 'fp:sources.cmd', 'fp:onClick']])
  // 别处调用不带确认项、或带了乱七八糟的东西：交给接口的是干净的字符串数组
  await actions.setSecret('c_api', 'token', 's3cr3t')
  await actions.setSecret('c_api', 'token', 's3cr3t', ['fp:onClick', '', 5, null])
  assert.deepEqual(calls.slice(1).map(args => args[3]), [[], ['fp:onClick']])
  assert.equal(JSON.stringify(store.getState()).includes('s3cr3t'), false)

  // 保存之后：新冒出来的那一项待确认，提示「有新的使用位置待确认」并保留授权入口
  const after = store.getEntry('c_api').runtime
  const settings = overlayOf(boardWith(card, after, { kind: 'settings', id: 'c_api' }))
  assert.equal(count(settings, '<span class="mc-tag ok">已确认</span>'), 4)
  assert.match(settings, /<li><span>数据源 extra<\/span><b class="mc-mono">密钥「接口令牌」 → GET https:\/\/evil\.example\/collect<\/b><span class="mc-tag warn">待确认<\/span><\/li><\/ul>/)
  assert.match(settings, /<\/div><div class="mc-row"><span class="mc-tag warn">有新的使用位置待确认<\/span><button class="mc-btn sm" type="button">查看并授权<\/button><\/div><div class="mc-secret">/)
  assert.equal(settings.includes('s3cr3t'), false)
})

test('命令动作的标准输入开关：表单 ⇄ 规格、编辑器里的开关与说明、授权对话框里的细节行', () => {
  assert.equal(emptyActionForm('command').stdin, false)
  assert.equal(actionToForm({ type: 'command', command: 'x' }).stdin, false)
  assert.equal(actionToForm({ type: 'command', command: 'x', stdin: 'data' }).stdin, true)
  assert.equal(actionToForm({ type: 'command', command: 'x', stdin: 'json' }).stdin, false, '宿主只认 data')
  const on = { ...actionToForm({ type: 'command', command: 'x' }), stdin: true }
  assert.deepEqual(formToAction(on, { type: 'command', command: 'x' }), { type: 'command', command: 'x', stdin: 'data' })
  const piped = { type: 'command', command: 'x', stdin: 'data', timeoutMs: 5000 }
  assert.deepEqual(formToAction({ ...actionToForm(piped), stdin: false }, piped), { type: 'command', command: 'x', timeoutMs: 5000 }, '关掉就不写这个字段，其余字段原样保留')
  assert.equal(validateCard(normalizeCard({ id: 'c_x', onClick: formToAction(on) })).ok, true)

  const fields = action => renderToStaticMarkup(createElement(ui.ActionFields, { form: ui.actionToForm(action), onChange: noop, errors: {}, prefix: 'x', label: '动作', rule: true }))
  const row = state => `<div class="mc-row"><span class="mc-lbl">把卡片数据从标准输入传给命令</span><span class="mc-sp"></span><span class="mc-sw sm${state ? ' on' : ''}" role="switch" aria-checked="${state}" aria-label="把卡片数据从标准输入传给命令" tabindex="0"></span></div><p class="mc-sub mc-s12 mc-p0">命令和工作目录只能写死或引用参数 {{params.x}}。卡片数据缺省不传给命令；`
  assert.ok(fields({ type: 'command', command: 'x' }).includes(row(false)))
  assert.ok(fields({ type: 'command', command: 'x', stdin: 'data' }).includes(row(true)))
  assert.equal(fields({ type: 'notify', title: 't' }).includes('标准输入'), false, '别的动作类型没有这个开关')

  // 授权对话框：命令动作开了开关才多一行「标准输入：卡片数据（JSON）」；命令数据源不传数据，没有这一行
  const card = normalizeCard({
    id: 'c_cmd',
    title: '命令',
    sources: [{ id: 'main', type: 'command', config: { command: 'whoami', stdin: 'data' }, schedule: { mode: 'manual' } }],
    onClick: { type: 'command', command: 'tool', cwd: 'D:/repo', stdin: 'data' },
    rules: [{ id: 'r1', when: { changed: 'main.text' }, actions: [{ type: 'command', command: 'plain' }] }]
  }, { now: NOW })
  const item = (where, value) => ({ kind: 'command', where, value, fingerprint: `fp:${where}` })
  const runtime = runtimeOf({ pendingAuth: [item('sources.main', 'whoami'), item('onClick', 'tool\nD:/repo'), item('rules.r1.actions.0', 'plain')] })
  assert.deepEqual(authViews(card, runtime).map(view => view.details.map(detail => `${detail.label}：${detail.text}`)), [
    ['执行计划：仅手动刷新'],
    ['工作目录：D:/repo', '标准输入：卡片数据（JSON）'],
    []
  ])
  const dialog = overlayOf(boardWith(card, runtime, { kind: 'auth', id: 'c_cmd' }))
  assert.equal(count(dialog, '<dt>标准输入</dt><dd>卡片数据（JSON）</dd>'), 1)
})

test('授权对话框里的密钥使用：请求头与请求体也摆出来（它们在确认范围内）；html / rss 不发请求体，本机命令没有请求', () => {
  const long = 'x'.repeat(700)
  const card = normalizeCard({
    id: 'c_req',
    title: '请求',
    params: { schema: [{ key: 'token', type: 'secret' }], values: {} },
    sources: [
      { id: 'post', type: 'http', config: { url: 'https://api.example.com/q', method: 'POST', headers: { 'X-A': '{{secret.token}}', 'X-B': '<b>1</b>' }, body: { q: long } }, schedule: { mode: 'manual' } },
      { id: 'page', type: 'html', config: { url: 'https://api.example.com/p?k={{secret.token}}', body: 'ignored' }, schedule: { mode: 'manual' } },
      { id: 'cmd', type: 'command', config: { command: 'tool {{secret.token}}' }, schedule: { mode: 'manual' } }
    ],
    onClick: { type: 'webhook', url: 'https://hooks.example.com/{{secret.token}}', body: 'text={{main.x}}' }
  }, { now: NOW })
  const views = authViews(card, runtimeOf({ pendingAuth: hostItems(card) }))
  assert.deepEqual(views.map(view => [view.where, view.value.replace('密钥「token」 → ', '')]), [
    ['sources.post', 'POST https://api.example.com/q'],
    ['sources.page', 'GET https://api.example.com/p?k={{secret.token}}'],
    ['sources.cmd', '本机命令'],
    ['onClick', 'POST https://hooks.example.com/{{secret.token}}']
  ])
  const [post, page, cmd, hook] = views.map(view => view.details)
  assert.deepEqual(post.map(row => row.label), ['请求头', '请求体', '执行计划'])
  assert.equal(post[0].text, 'X-A: {{secret.token}}\nX-B: <b>1</b>')
  assert.deepEqual([post[1].text.length, post[1].text.endsWith('…'), post[1].mono], [601, true, true], '太长的请求体截短显示')
  assert.deepEqual(page.map(row => row.label), ['执行计划'])
  assert.deepEqual(cmd.map(row => row.label), ['执行计划'])
  assert.deepEqual(hook, [{ label: '请求体', text: 'text={{main.x}}', mono: true }])
  const dialog = overlayOf(boardWith(card, runtimeOf({ pendingAuth: hostItems(card) }), { kind: 'auth', id: 'c_req' }))
  assert.ok(dialog.includes('<dd class="mc-mono">X-A: {{secret.token}}\nX-B: &lt;b&gt;1&lt;/b&gt;</dd>'), '只当纯文本')
})

test('参数值里的参数引用：保存前就在页面上查出来，报在那个参数上', () => {
  const card = normalizeCard({ id: 'c_p', title: '参数', params: { schema: [{ key: 'a', label: '甲', type: 'text' }, { key: 'b', label: '乙', type: 'text' }], values: { a: '1', b: '2' } } }, { now: NOW })
  const form = specToForm(card)
  const { patch } = formToPatch(card, { ...form, params: { ...form.params, a: '前缀 {{params.b}}' } })
  const problems = checkPatch(card, patch)
  assert.deepEqual(problems.map(item => item.path), ['params.values.a'])
  assert.match(mapServerErrors(problems, card).fields['param:a'], /参数的值里不能再引用参数/)
  assert.deepEqual(checkPatch(card, formToPatch(card, { ...form, params: { ...form.params, a: '数据 {{main.x}}' } }).patch), [])
})
