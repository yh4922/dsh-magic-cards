/*
 * @Description: 看板操作的纯逻辑测试：菜单项与位置翻转、撤销栈、详情数据整理、导入导出辅助，以及各项操作的乐观更新 / 回滚 / 撤销
 * @Author: Yohann
 * @Date: 2026-12-24 17:30:00
 * @FilePath: /test/client-actions.test.js
 */
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import * as api from '../src/client/api.js'
import { createBoardActions, describeError, titleOf } from '../src/client/board/actions.js'
import { cardLink, clickAction } from '../src/client/board/model.js'
import { exportFileName, importSummary, readJsonFile } from '../src/client/download.js'
import { en, zh } from '../src/client/i18n.js'
import {
  describeCondition,
  describeRule,
  describeSchedule,
  durationText,
  formatNumber,
  historyChart,
  historyStats,
  mainMetric,
  pickHistory,
  rawJson,
  RAW_MAX_CHARS,
  sourceRows,
  weekdayName
} from '../src/client/overlays/detailModel.js'
import { MENU_WIDTH, menuItems, menuPosition, menuSize, nextMenuIndex } from '../src/client/overlays/menuModel.js'
import { panelMenuItems } from '../src/client/panel/model.js'
import { createBoardStore, normalizeEntry, TOAST_ERROR_MS, TOAST_MS } from '../src/client/store.js'
import { createUndoStack, UNDO_TTL_MS } from '../src/client/undo.js'
import { hasOverlap } from '../src/shared/layout.js'

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

const cardOf = (id, extra = {}) => ({
  id,
  title: `卡片 ${id}`,
  tags: [],
  hidden: false,
  pinned: false,
  layout: { x: 1, y: 1, w: 3, h: 2 },
  sources: [],
  onClick: { type: 'detail' },
  ...extra
})
const entryOf = (id, extra, runtime) => normalizeEntry({ card: cardOf(id, extra), runtime })
const apiError = (message, detail) => new api.ApiError(message, { kind: 'api', status: 400, ...detail })

/**
 * 搭一个带假接口的看板：接口调用都记在 calls 里，fail 里登记了的方法会抛对应的错误；wait.refreshCard 给了的话刷新接口等它结束才返回
 */
function setup (list, { fail = {}, wait = {}, now = () => 1000 } = {}) {
  const calls = []
  const opened = []
  const downloads = []
  let remote = list.map(entry => entry)
  const call = (name, args, result) => {
    calls.push([name, ...args])
    if (fail[name]) throw fail[name]
    return result
  }
  const fakeApi = {
    listCards: async () => call('listCards', [], { list: remote }),
    createCard: async spec => call('createCard', [spec], { card: { ...spec, updatedAt: 'recreated' }, runtime: {} }),
    updateCard: async (id, patch) => call('updateCard', [id, patch], { card: { ...store.getEntry(id).card, ...patch, updatedAt: 'saved' }, runtime: {} }),
    deleteCard: async id => call('deleteCard', [id], { id }),
    duplicateCard: async id => call('duplicateCard', [id], { card: cardOf(`${id}_copy`, { title: `卡片 ${id} 副本`, layout: { x: 1, y: 9, w: 3, h: 2 } }), runtime: {} }),
    saveLayout: async items => call('saveLayout', [items], { updated: items.length, ids: items.map(item => item.id) }),
    refreshCard: async id => {
      if (wait.refreshCard) await wait.refreshCard
      return call('refreshCard', [id], { runtime: { data: { main: { v: 2 } }, status: { main: { ok: true, at: 5 } }, history: {}, pendingAuth: [] } })
    },
    exportCards: async ids => call('exportCards', [ids], { version: 1, exportedAt: 'now', cards: store.getState().list.filter(entry => !ids || ids.includes(entry.card.id)).map(entry => entry.card) }),
    importCards: async payload => call('importCards', [payload], { imported: 2, cards: [{}, {}], skipped: [{ index: 2, errors: [] }] }),
    clickCard: async id => call('clickCard', [id], { ok: true, message: '' })
  }
  const store = createBoardStore({ api: fakeApi, initial: { status: 'ready', list }, storage: null })
  const undo = createUndoStack({ now })
  const actions = createBoardActions({ store, api: fakeApi, undo, env: { open: url => opened.push(url), download: (filename, data) => downloads.push({ filename, data }), now: () => Date.parse('2026-12-24T16:30:00+08:00') } })
  const toast = () => store.getState().toast
  return { store, actions, undo, calls, opened, downloads, toast, setRemote: next => { remote = next } }
}

test('文案：中英文词条一一对应，占位符一致', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  const holes = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
  for (const key of Object.keys(zh)) {
    assert.deepEqual(holes(en[key]), holes(zh[key]), `词条 ${key} 的占位符中英文不一致`)
    assert.ok(en[key].trim() !== '' && zh[key].trim() !== '', `词条 ${key} 不能为空`)
  }
})

test('menuItems：菜单项与设计稿一致，置顶 / 隐藏两项随状态换文案', () => {
  const items = menuItems(cardOf('a'))
  assert.deepEqual(items.map(item => (item.separator ? '—' : zh[item.label])), ['立即刷新', '让 AI 修改', '设置', '复制一张', '关联项目', '—', '置顶', '隐藏', '导出 JSON', '—', '删除'])
  assert.deepEqual(items.filter(item => item.danger).map(item => item.key), ['delete'])
  assert.deepEqual(items.filter(item => !item.separator).map(item => item.icon), ['refresh', 'spark', 'gear', 'copy', 'folder', 'pin', 'eyeoff', 'export', 'trash'])
  const flipped = menuItems(cardOf('a', { pinned: true, hidden: true }))
  assert.equal(zh[flipped.find(item => item.key === 'pin').label], '取消置顶')
  assert.equal(zh[flipped.find(item => item.key === 'hide').label], '恢复显示')
  assert.deepEqual(menuSize(items), { w: MENU_WIDTH, h: 9 * 30 + 2 * 11 + 12 })
})

test('menuPosition：贴近指针或按钮，超出看板边界时翻转', () => {
  const size = { w: 188, h: 304 }
  const bounds = { w: 1000, h: 700 }
  assert.deepEqual(menuPosition({ anchor: { x: 176, y: 316 }, size, bounds }), { left: 176, top: 316, flipX: false, flipY: false }, '放得下时左上角对着指针')

  const right = menuPosition({ anchor: { x: 950, y: 100 }, size, bounds })
  assert.deepEqual(right, { left: 762, top: 100, flipX: true, flipY: false }, '右边放不下：翻到指针左侧')

  const bottom = menuPosition({ anchor: { x: 100, y: 600 }, size, bounds })
  assert.deepEqual(bottom, { left: 100, top: 296, flipX: false, flipY: true }, '下边放不下：翻到指针上方')

  const corner = menuPosition({ anchor: { x: 990, y: 690 }, size, bounds })
  assert.deepEqual(corner, { left: 802, top: 386, flipX: true, flipY: true })

  // 「更多」按钮：菜单在按钮下方、左沿对齐；翻转后在按钮上方、右沿对齐
  const button = { x: 400, y: 200, w: 24, h: 28 }
  assert.deepEqual(menuPosition({ anchor: button, size, bounds }), { left: 400, top: 228, flipX: false, flipY: false })
  const edge = menuPosition({ anchor: { x: 960, y: 500, w: 24, h: 28 }, size, bounds })
  assert.deepEqual(edge, { left: 796, top: 196, flipX: true, flipY: true }, '右沿对齐按钮右沿，底边贴着按钮上沿')

  // 恰好放得下不翻；多 1 像素就翻
  assert.equal(menuPosition({ anchor: { x: 1000 - 8 - 188, y: 0 }, size, bounds }).flipX, false)
  assert.equal(menuPosition({ anchor: { x: 1000 - 8 - 188 + 1, y: 0 }, size, bounds }).flipX, true)

  // 翻过去也放不下（看板比菜单还小）：贴边，不跑到看板外面
  const tiny = menuPosition({ anchor: { x: 150, y: 150 }, size, bounds: { w: 200, h: 200 } })
  assert.deepEqual(tiny, { left: 8, top: 8, flipX: true, flipY: true })
  const upTooFar = menuPosition({ anchor: { x: 100, y: 500 }, size, bounds: { w: 1000, h: 520 } })
  assert.equal(upTooFar.flipY, true)
  assert.equal(upTooFar.top, 196)
  assert.equal(menuPosition({ anchor: { x: 100, y: 250 }, size, bounds: { w: 1000, h: 320 } }).top, 8, '上面也放不下时贴着上边缘')
  for (const anchor of [{ x: -50, y: -50 }, { x: 5000, y: 5000 }, { x: 3.4, y: 7.6 }]) {
    const pos = menuPosition({ anchor, size, bounds })
    assert.ok(pos.left >= 8 && pos.left + size.w <= bounds.w - 8 && pos.top >= 8 && pos.top + size.h <= bounds.h - 8, '始终留在看板内')
    assert.ok(Number.isInteger(pos.left) && Number.isInteger(pos.top), '取整，菜单不落在半个像素上')
  }
})

test('nextMenuIndex：方向键跳过分隔线并回绕', () => {
  const items = menuItems(cardOf('a'))
  assert.equal(nextMenuIndex(items, -1, 'ArrowDown'), 0)
  assert.equal(nextMenuIndex(items, -1, 'ArrowUp'), 10)
  assert.equal(nextMenuIndex(items, 4, 'ArrowDown'), 6, '跳过分隔线')
  assert.equal(nextMenuIndex(items, 6, 'ArrowUp'), 4)
  assert.equal(nextMenuIndex(items, 10, 'ArrowDown'), 0, '到底回到第一项')
  assert.equal(nextMenuIndex(items, 0, 'ArrowUp'), 10)
  assert.equal(nextMenuIndex(items, 3, 'Home'), 0)
  assert.equal(nextMenuIndex(items, 3, 'End'), 10)
  assert.equal(nextMenuIndex(items, 3, 'a'), 3)
  assert.equal(nextMenuIndex([{ key: 's', separator: true }], -1, 'ArrowDown'), -1)
})

test('撤销栈：几秒内可撤销，过期作废，同一条不会撤销两次', () => {
  let now = 0
  const stack = createUndoStack({ now: () => now, limit: 3 })
  assert.equal(UNDO_TTL_MS, 6000)
  assert.equal(stack.pop(), null)
  const log = []
  const first = stack.push({ label: '隐藏 A', undo: () => log.push('A') })
  now = 1000
  const second = stack.push({ label: '删除 B', undo: () => log.push('B') })
  assert.equal(stack.size(), 2)
  assert.equal(stack.peek().label, '删除 B')
  assert.equal(second.expiresAt, 7000)

  assert.equal(stack.take(first.id), first, '提示条上的「撤销」取指定的一条')
  assert.equal(stack.take(first.id), null, '取走后不能再取')
  assert.equal(stack.size(), 1)

  now = 6999
  assert.equal(stack.peek(), second)
  now = 7000
  assert.equal(stack.peek(), null, '到期后作废')
  assert.equal(stack.take(second.id), null)
  assert.equal(stack.size(), 0)

  // Ctrl+Z：按倒序逐个撤销
  for (const name of ['1', '2', '3', '4']) stack.push({ label: name, undo: () => log.push(name) })
  assert.equal(stack.size(), 3, '最多保留 3 条，最旧的被挤掉')
  assert.deepEqual([stack.pop().label, stack.pop().label, stack.pop().label, stack.pop()], ['4', '3', '2', null])
  stack.push({ label: 'x', undo () {} })
  stack.clear()
  assert.equal(stack.size(), 0)
})

test('describeError / titleOf', () => {
  assert.equal(describeError({ message: 'HTTP 404', kind: 'http', status: 404 }), zh.errNotFound, '响应不是约定结构的 404：接口不存在')
  assert.equal(describeError({ message: '卡片 x 不存在', kind: 'api', status: 404 }), '卡片 x 不存在', '宿主明确返回的 404 用它自己的原因')
  assert.equal(describeError({ message: 'Failed to fetch', kind: 'network', status: 0 }), '无法连接到 DSH：Failed to fetch')
  assert.equal(describeError(null), '')
  assert.equal(titleOf({ title: '内存' }), '内存')
  assert.equal(titleOf({ title: '' }), '未命名卡片')
  assert.equal(titleOf(undefined), '未命名卡片')
})

test('clickAction / cardLink：点击动作与可打开的链接', () => {
  const runtime = { data: { main: { id: 7, link: 'https://example.com/item/7' }, other: 'text' } }
  assert.deepEqual(clickAction({}, runtime), { type: 'detail' })
  assert.deepEqual(clickAction({ onClick: { type: 'detail' } }, runtime), { type: 'detail' })
  assert.deepEqual(clickAction({ onClick: { type: 'link', url: 'https://example.com/{{main.id}}' } }, runtime), { type: 'link', url: 'https://example.com/7' }, '地址里的模板会展开')
  assert.deepEqual(clickAction({ onClick: { type: 'link', url: '{{params.url}}' }, params: { values: { url: ' https://a.b/c ' } } }, runtime), { type: 'link', url: 'https://a.b/c' })
  assert.deepEqual(clickAction({ onClick: { type: 'link', url: 'javascript:alert(1)' } }, runtime), { type: 'link', url: null }, '只放行 http / https')
  assert.deepEqual(clickAction({ onClick: { type: 'link', url: '{{main.missing}}' } }, runtime), { type: 'link', url: null })
  assert.deepEqual(clickAction({ onClick: { type: 'command', command: 'rm -rf /' } }, runtime), { type: 'remote', name: 'command' }, '其余动作交给宿主')

  assert.equal(cardLink({ onClick: { type: 'link', url: 'https://click.example.com' } }, runtime), 'https://click.example.com', '点击动作的链接优先')
  assert.equal(cardLink({ onClick: { type: 'detail' } }, runtime), 'https://example.com/item/7', '其次是数据里的 url / link / href')
  assert.equal(cardLink({}, { data: { main: { url: 'file:///etc/passwd' } } }), null)
  assert.equal(cardLink({}, undefined), null)
})

test('导入导出辅助：文件名、读取 JSON、结果统计', async () => {
  const at = new Date(2026, 11, 24, 16, 5).getTime()
  assert.equal(exportFileName(null, at), 'magic-cards-board-20261224-1605.json')
  assert.equal(exportFileName('显示器到手价', at), 'magic-cards-显示器到手价-20261224-1605.json')
  assert.equal(exportFileName('a/b\\c: d*e?"f<g>h|i', at), 'magic-cards-a-b-c-d-e-f-g-h-i-20261224-1605.json', '文件名里不能出现的字符换成连字符')
  assert.equal(exportFileName('  ..  ', at), 'magic-cards-card-20261224-1605.json')
  assert.equal(exportFileName('', at), 'magic-cards-card-20261224-1605.json')
  assert.ok(exportFileName('长'.repeat(200), at).length < 80)

  assert.deepEqual(await readJsonFile({ size: 10, text: async () => '{"cards":[]}' }), { cards: [] })
  await assert.rejects(readJsonFile({ size: 10, text: async () => '{oops' }), err => err.reason === 'badJson')
  await assert.rejects(readJsonFile({ size: 10, text: async () => { throw new Error('denied') } }), err => err.reason === 'badJson')
  await assert.rejects(readJsonFile({ size: 600 * 1024, text: async () => '{}' }), err => err.reason === 'tooLarge', '超过上限的文件不读')

  assert.deepEqual(importSummary({ imported: 3, cards: [1, 2, 3], skipped: [{}, {}] }), { imported: 3, skipped: 2 })
  assert.deepEqual(importSummary({ cards: [1] }), { imported: 1, skipped: 0 })
  assert.deepEqual(importSummary(null), { imported: 0, skipped: 0 })
})

test('接口封装：路径、方法与请求体', async () => {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url, method: init.method, type: init.headers?.['content-type'], body: init.body === undefined ? undefined : JSON.parse(init.body) })
    return { status: 200, json: async () => ({ code: 0, msg: 'success', data: {} }) }
  }
  await api.updateCard('c_1', { pinned: true })
  await api.deleteCard('c_1')
  await api.duplicateCard('c 1/x')
  await api.saveLayout([{ id: 'c_1', x: 2, y: 1, w: 3, h: 2 }])
  await api.refreshCard('c_1')
  await api.refreshCard('c_1', 'main')
  await api.exportCards()
  await api.exportCards(['a', 'b c'])
  await api.importCards({ cards: [] })
  const base = '/api/dsh-magic-cards'
  assert.deepEqual(calls, [
    { url: `${base}/cards/c_1`, method: 'PUT', type: 'application/json', body: { pinned: true } },
    { url: `${base}/cards/c_1`, method: 'DELETE', type: undefined, body: undefined },
    { url: `${base}/cards/c%201%2Fx/duplicate`, method: 'POST', type: 'application/json', body: {} },
    { url: `${base}/cards/layout`, method: 'POST', type: 'application/json', body: { items: [{ id: 'c_1', x: 2, y: 1, w: 3, h: 2 }] } },
    { url: `${base}/cards/c_1/refresh`, method: 'POST', type: 'application/json', body: {} },
    { url: `${base}/cards/c_1/refresh`, method: 'POST', type: 'application/json', body: { sourceId: 'main' } },
    { url: `${base}/export`, method: 'GET', type: undefined, body: undefined },
    { url: `${base}/export?ids=a,b%20c`, method: 'GET', type: undefined, body: undefined },
    { url: `${base}/import`, method: 'POST', type: 'application/json', body: { cards: [] } }
  ])
  assert.equal(api.CODE_LAYOUT_CONFLICT, 1002)
})

test('操作：点击卡片 —— 打开详情不问宿主；宿主没有点击接口时链接由页面兜底打开', async () => {
  const missing = new api.ApiError('HTTP 404', { kind: 'http', status: 404 })
  const { store, actions, opened, toast, calls } = setup([
    entryOf('a'),
    entryOf('b', { onClick: { type: 'link', url: 'https://example.com/{{main.id}}' } }, { data: { main: { id: 42 } } }),
    entryOf('c', { onClick: { type: 'link', url: 'javascript:alert(1)' } }),
    entryOf('d', { onClick: { type: 'session', prompt: '看看' } })
  ], { fail: { clickCard: missing } })
  assert.equal(await actions.activate('a'), true)
  assert.deepEqual(store.getState().overlay, { kind: 'detail', id: 'a' })
  assert.deepEqual(calls, [], '打开详情不请求宿主')
  assert.equal(await actions.activate('b'), true)
  assert.deepEqual(opened, ['https://example.com/42'])
  await actions.activate('c')
  assert.equal(opened.length, 1, '不安全的地址不打开')
  assert.equal(toast().text, '链接地址不可用，只能打开 http 或 https 地址')
  assert.equal(await actions.activate('d'), false)
  assert.equal(toast().text, '执行动作失败：服务暂时不可用，请稍后重试；一直这样的话，重新加载插件后再试。', '其余动作宿主做不了就如实提示')
  assert.equal(await actions.activate('不存在'), false)
  assert.equal('unsupported' in actions, false, '「暂未支持」的占位操作已经删掉')
})

test('操作：拖拽提交失败时回滚并提示', async () => {
  const ok = setup([entryOf('a'), entryOf('b', { layout: { x: 4, y: 1, w: 3, h: 2 } })])
  assert.equal(await ok.actions.commitLayout([{ id: 'a', x: 7, y: 1, w: 3, h: 2 }]), true)
  assert.deepEqual(ok.calls, [['saveLayout', [{ id: 'a', x: 7, y: 1, w: 3, h: 2 }]]])
  assert.deepEqual(ok.store.getEntry('a').card.layout, { x: 7, y: 1, w: 3, h: 2 })
  assert.equal(ok.toast(), null, '成功时不打扰')

  const bad = setup([entryOf('a'), entryOf('b', { layout: { x: 4, y: 1, w: 3, h: 2 } })], { fail: { saveLayout: apiError('布局冲突：卡片 a 与 b 重叠', { status: 409, code: 1002 }) } })
  bad.store.setDraft({ id: 'a', kind: 'move', items: { a: { x: 4, y: 1, w: 3, h: 2 } } })
  const pending = bad.actions.commitLayout([{ id: 'a', x: 4, y: 1, w: 3, h: 2 }, { id: 'b', x: 4, y: 3, w: 3, h: 2 }])
  assert.deepEqual(bad.store.getEntry('a').card.layout, { x: 4, y: 1, w: 3, h: 2 }, '先在本地生效，界面不等接口')
  assert.equal(bad.store.getState().draft, null, '让位预览随之清掉')
  assert.equal(await pending, false)
  assert.deepEqual(bad.store.getEntry('a').card.layout, { x: 1, y: 1, w: 3, h: 2 }, '宿主拒绝后回到原位')
  assert.deepEqual(bad.store.getEntry('b').card.layout, { x: 4, y: 1, w: 3, h: 2 })
  assert.equal(bad.toast().text, '布局没有保存，已恢复原位：布局冲突：卡片 a 与 b 重叠')
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(bad.calls.some(call => call[0] === 'listCards'), '失败后重新拉一次列表对齐')

  assert.equal(await ok.actions.commitLayout([]), true, '没有改动时不发请求')
  assert.equal(ok.calls.length, 1)
})

test('操作：一键排版 → 提交 → 撤销恢复原布局', async () => {
  const { store, actions, calls, toast } = setup([
    entryOf('a', { layout: { x: 4, y: 3, w: 3, h: 2 } }),
    entryOf('b', { layout: { x: 9, y: 7, w: 3, h: 2 }, pinned: true }),
    entryOf('h', { layout: { x: 1, y: 1, w: 12, h: 4 }, hidden: true })
  ])
  assert.equal(await actions.arrange(), true)
  assert.deepEqual(store.getEntry('b').card.layout, { x: 1, y: 1, w: 3, h: 2 }, '置顶的排最前')
  assert.deepEqual(store.getEntry('a').card.layout, { x: 4, y: 1, w: 3, h: 2 })
  assert.deepEqual(store.getEntry('h').card.layout, { x: 1, y: 1, w: 12, h: 4 }, '隐藏的卡片不参与，也不占位')
  assert.equal(hasOverlap([store.getEntry('a').card.layout, store.getEntry('b').card.layout]), false)
  assert.deepEqual(calls[0][1].map(item => item.id).sort(), ['a', 'b'])
  assert.equal(toast().text, '已重新排版')
  assert.equal(toast().actionLabel, '撤销')
  assert.equal(toast().duration, 6000, '撤销提示停留约 6 秒')

  await toast().onAction()
  assert.deepEqual(store.getEntry('a').card.layout, { x: 4, y: 3, w: 3, h: 2 })
  assert.deepEqual(store.getEntry('b').card.layout, { x: 9, y: 7, w: 3, h: 2 })
  assert.equal(calls.length, 2, '撤销同样提交到宿主')
  assert.deepEqual(calls[1][1].find(item => item.id === 'b'), { id: 'b', x: 9, y: 7, w: 3, h: 2 })
  assert.equal(toast().text, '已撤销')

  const packed = setup([entryOf('a')])
  assert.equal(await packed.actions.arrange(), false)
  assert.equal(packed.toast().text, '卡片已经是紧凑排列')
  assert.equal(packed.calls.length, 0)

  const failing = setup([entryOf('a', { layout: { x: 4, y: 3, w: 3, h: 2 } })], { fail: { saveLayout: apiError('boom') } })
  assert.equal(await failing.actions.arrange(), false)
  assert.deepEqual(failing.store.getEntry('a').card.layout, { x: 4, y: 3, w: 3, h: 2 }, '提交失败时回到原布局')
  assert.equal(failing.toast().actionLabel, undefined, '失败了就没有可撤销的')
})

test('操作：删除要先确认，删除后可撤销，撤销用原规格（含原 id）重建', async () => {
  const { store, actions, calls, toast, undo } = setup([entryOf('a', { tags: ['监控'] }), entryOf('b')])
  actions.requestDelete('a')
  assert.deepEqual(store.getState().overlay, { kind: 'confirmDelete', id: 'a' })
  assert.equal(calls.length, 0, '确认之前不调接口')
  assert.equal(store.getEntry('a') !== undefined, true)

  const original = store.getEntry('a').card
  assert.equal(await actions.confirmDelete('a'), true)
  assert.deepEqual(calls, [['deleteCard', 'a']])
  assert.equal(store.getEntry('a'), undefined)
  assert.equal(store.getState().overlay, null)
  assert.equal(toast().text, '已删除「卡片 a」')
  assert.equal(toast().actionLabel, '撤销')
  assert.equal(undo.size(), 1)

  await toast().onAction()
  assert.deepEqual(calls[1], ['createCard', original], '原样重建，id 也是原来的')
  assert.equal(store.getEntry('a').card.id, 'a')
  assert.deepEqual(store.getEntry('a').card.tags, ['监控'])
  assert.equal(undo.size(), 0)
  assert.equal(toast().text, '已撤销')

  const failing = setup([entryOf('a')], { fail: { deleteCard: apiError('卡片 a 不存在', { status: 404, code: 1404 }) } })
  assert.equal(await failing.actions.confirmDelete('a'), false)
  assert.equal(failing.store.getEntry('a') !== undefined, true, '接口失败时卡片还在')
  assert.equal(failing.toast().text, '删除失败：卡片 a 不存在')
  assert.equal(failing.undo.size(), 0)
})

test('操作：撤销过期或失败时如实提示', async () => {
  let now = 1000
  const { store, actions, calls, toast } = setup([entryOf('a')], { now: () => now, fail: { createCard: apiError('卡片 a 已存在', { status: 409, code: 1409 }) } })
  await actions.confirmDelete('a')
  const stale = toast().onAction
  await stale()
  assert.equal(toast().text, '撤销失败：卡片 a 已存在')
  assert.equal(store.getEntry('a'), undefined)
  assert.equal(await actions.undoLast(), false, '失败的那条不会留在栈里反复重试')

  const expired = setup([entryOf('a')], { now: () => now })
  await expired.actions.setHidden('a', true)
  const late = expired.toast().onAction
  now += 6001
  await late()
  assert.equal(expired.store.getEntry('a').card.hidden, true, '过了有效期，撤销不再生效')
  assert.equal(expired.calls.filter(call => call[0] === 'updateCard').length, 1)
  assert.equal(calls.filter(call => call[0] === 'createCard').length, 1)
})

test('操作：隐藏立即生效并可撤销；恢复显示；置顶；失败时改回去', async () => {
  const { store, actions, calls, toast } = setup([entryOf('a'), entryOf('b')])
  const hiding = actions.setHidden('a', true)
  assert.equal(store.getEntry('a').card.hidden, true, '不等接口返回，界面立即生效')
  assert.equal(await hiding, true)
  assert.deepEqual(calls[0], ['updateCard', 'a', { hidden: true }])
  assert.equal(store.getEntry('a').card.updatedAt, 'saved', '用宿主返回的卡片更新本地')
  assert.equal(toast().text, '已隐藏「卡片 a」，它的定时任务已停止')
  assert.equal(toast().actionLabel, '撤销')

  assert.equal(await actions.undoLast(), true, 'Ctrl+Z 撤销最近一次操作')
  assert.deepEqual(calls[1], ['updateCard', 'a', { hidden: false }])
  assert.equal(store.getEntry('a').card.hidden, false)
  assert.equal(await actions.undoLast(), false)

  await actions.setHidden('a', true)
  await actions.setHidden('a', false)
  assert.equal(toast().text, '已恢复显示「卡片 a」')
  assert.equal(toast().actionLabel, undefined, '恢复显示不需要撤销')

  assert.equal(await actions.togglePin('b'), true)
  assert.equal(store.getEntry('b').card.pinned, true)
  assert.equal(toast().text, '已置顶「卡片 b」，一键排版时排在最前')
  await actions.togglePin('b')
  assert.equal(store.getEntry('b').card.pinned, false)
  assert.equal(toast().text, '已取消置顶「卡片 b」')
  assert.equal(await actions.togglePin('不存在'), false)

  const failing = setup([entryOf('a')], { fail: { updateCard: new api.ApiError('Failed to fetch', { kind: 'network' }) } })
  assert.equal(await failing.actions.setHidden('a', true), false)
  assert.equal(failing.store.getEntry('a').card.hidden, false, '接口失败时改回去')
  assert.equal(failing.toast().text, '隐藏失败：无法连接到 DSH：Failed to fetch')
  assert.equal(await failing.actions.togglePin('a'), false)
  assert.equal(failing.store.getEntry('a').card.pinned, false)
  assert.equal(failing.toast().text, '置顶失败：无法连接到 DSH：Failed to fetch')
})

test('操作：刷新、复制、导出、导入', async () => {
  const { store, actions, calls, downloads, toast, setRemote } = setup([entryOf('a', { title: '显示器到手价' }), entryOf('b')])
  let cardNotified = 0
  let boardNotified = 0
  store.subscribeCard('a', () => { cardNotified++ })
  store.subscribeBoard(() => { boardNotified++ })
  assert.equal(await actions.refresh('a'), true)
  assert.deepEqual(store.getEntry('a').runtime.data, { main: { v: 2 } })
  assert.equal(cardNotified, 3, '打上忙碌标记、换成新数据、摘掉忙碌标记，各通知一次这张卡片')
  assert.equal(toast().text, '已刷新「显示器到手价」')

  assert.equal(await actions.duplicate('a'), true)
  assert.equal(store.getEntry('a_copy').card.title, '卡片 a 副本')
  assert.equal(store.getState().list.length, 3)
  assert.equal(toast().text, '已复制为「卡片 a 副本」')

  assert.equal(await actions.exportCards('a'), true)
  assert.deepEqual(calls.at(-1), ['exportCards', ['a']])
  assert.equal(downloads[0].filename, 'magic-cards-显示器到手价-20261224-1630.json')
  assert.deepEqual(downloads[0].data.cards.map(card => card.id), ['a'])
  assert.equal(toast().text, '已导出 1 张卡片')
  assert.equal(await actions.exportCards(), true)
  assert.deepEqual(calls.at(-1), ['exportCards', undefined])
  assert.equal(downloads[1].filename, 'magic-cards-board-20261224-1630.json')
  assert.equal(downloads[1].data.cards.length, 3)

  setRemote([entryOf('a'), entryOf('b'), entryOf('i1'), entryOf('i2')])
  const file = { size: 20, text: async () => '{"version":1,"cards":[{},{},{}]}' }
  assert.equal(await actions.importFile(file), true)
  assert.deepEqual(calls.find(call => call[0] === 'importCards')[1], { version: 1, cards: [{}, {}, {}] })
  assert.equal(toast().text, '已导入 2 张卡片，跳过 1 张不合格的')
  assert.equal(store.getState().list.length, 4, '导入后重新拉了列表')

  assert.equal(await actions.importFile({ size: 5, text: async () => 'nope' }), false)
  assert.equal(toast().text, '这不是有效的 JSON 文件')
  assert.equal(await actions.importFile({ size: 9e6, text: async () => '{}' }), false)
  assert.equal(toast().text, '文件太大，导入文件不能超过 500KB')
  assert.equal(calls.filter(call => call[0] === 'importCards').length, 1, '读不了的文件不发请求')
  assert.ok(boardNotified > 0)

  // 宿主的刷新接口还没加载：给出明确的提示，而不是崩溃
  const missing = setup([entryOf('a')], { fail: { refreshCard: new api.ApiError('HTTP 404', { kind: 'http', status: 404 }), duplicateCard: apiError('boom'), exportCards: apiError('boom'), importCards: apiError('导入内容必须包含 cards 数组') } })
  assert.equal(await missing.actions.refresh('a'), false)
  assert.equal(missing.toast().text, `立即刷新失败：${zh.errNotFound}`)
  assert.equal(zh.errNotFound.includes('404') || zh.errNotFound.includes('接口'), false, '不对用户说「接口（404）」，只说服务暂时不可用、可以重试')
  assert.equal(await missing.actions.duplicate('a'), false)
  assert.equal(missing.toast().text, '复制一张失败：boom')
  assert.equal(await missing.actions.exportCards(), false)
  assert.equal(missing.downloads.length, 0)
  assert.equal(await missing.actions.importFile({ size: 2, text: async () => '[]' }), false)
  assert.equal(missing.toast().text, '导入 JSON失败：导入内容必须包含 cards 数组')

  const empty = setup([])
  assert.equal(await empty.actions.exportCards(), false)
  assert.equal(empty.toast().text, '没有可导出的卡片')
})

test('操作：立即刷新进行期间卡片带忙碌标记、菜单里的「立即刷新」不可选；成功、失败都会摘掉，进行中不重复发请求', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const { store, actions, calls } = setup([entryOf('a'), entryOf('b')], { wait: { refreshCard: gate } })
  const refreshOf = id => menuItems(store.getEntry(id).card, store.getEntry(id).runtime, { refreshing: store.isBusy(id) }).find(item => item.key === 'refresh')
  let cardNotified = 0
  let otherNotified = 0
  let boardNotified = 0
  store.subscribeCard('a', () => { cardNotified++ })
  store.subscribeCard('b', () => { otherNotified++ })
  store.subscribeBoard(() => { boardNotified++ })
  assert.deepEqual(refreshOf('a'), { key: 'refresh', icon: 'refresh', label: 'menuRefresh' }, '没在刷新时菜单项和原来一样')

  const running = actions.refresh('a')
  assert.deepEqual([store.isBusy('a'), store.isBusy('b')], [true, false], '请求一发出就打上标记，只打这一张')
  assert.deepEqual([cardNotified, otherNotified, boardNotified], [1, 0, 0], '只通知这张卡片的订阅者，看板不重渲染')
  assert.deepEqual(refreshOf('a'), { key: 'refresh', icon: 'refresh', label: 'menuRefreshing', disabled: true })
  assert.equal(zh[refreshOf('a').label], '正在刷新…')
  const items = menuItems(store.getEntry('a').card, store.getEntry('a').runtime, { refreshing: true })
  assert.equal(items[nextMenuIndex(items, -1, 'Home')].key, 'ai', '方向键跳过不可选的「正在刷新…」')
  assert.deepEqual(panelMenuItems(store.getEntry('a').card, store.getEntry('a').runtime, { refreshing: true })[0], { key: 'refresh', icon: 'refresh', label: 'menuRefreshing', disabled: true }, '右侧栏面板的菜单同样')
  assert.deepEqual(refreshOf('b'), { key: 'refresh', icon: 'refresh', label: 'menuRefresh' }, '别的卡片照常可以刷新')

  assert.equal(await actions.refresh('a'), false, '上一次还没回来：不重复发请求')
  release()
  assert.equal(await running, true)
  assert.equal(calls.filter(call => call[0] === 'refreshCard').length, 1)
  assert.equal(store.isBusy('a'), false, '请求结束后摘掉')
  assert.deepEqual(refreshOf('a'), { key: 'refresh', icon: 'refresh', label: 'menuRefresh' })
  assert.equal(boardNotified, 1, '看板级的变化只有结束时的那条轻提示')
  assert.equal(await actions.refresh('a'), true, '结束之后可以再刷新')

  // 失败（接口报错、超时断开）同样摘掉，不会留下一张一直转的卡片
  const broken = setup([entryOf('a')], { fail: { refreshCard: new api.ApiError('Failed to fetch', { kind: 'network' }) } })
  assert.equal(await broken.actions.refresh('a'), false)
  assert.equal(broken.store.isBusy('a'), false)
  assert.equal(broken.toast().text, '立即刷新失败：无法连接到 DSH：Failed to fetch')

  // AI 刷新先弹确认：还没真的发请求，不打标记
  const ai = setup([entryOf('a', { sources: [{ id: 'main', type: 'ai', config: {} }] })])
  assert.equal(await ai.actions.refresh('a'), false)
  assert.deepEqual([ai.store.getState().overlay, ai.store.isBusy('a'), ai.calls.length], [{ kind: 'confirmRefresh', id: 'a' }, false, 0])
  assert.equal(await ai.actions.refresh('a', { confirmed: true }), true)
  assert.equal(ai.store.isBusy('a'), false)
})

test('轻提示：带错误原因的停留约 8 秒，其余 4 秒；显式给了时长的以给的为准', async () => {
  assert.deepEqual([TOAST_MS, TOAST_ERROR_MS], [4000, 8000])
  const { store, actions, toast } = setup([entryOf('a')], { fail: { duplicateCard: apiError('卡片数量已达上限，请先删除一些再试'), updateCard: apiError('boom') } })
  assert.equal(await actions.togglePin('a'), false)
  assert.deepEqual([toast().text, toast().duration, toast().error], ['置顶失败：boom', TOAST_ERROR_MS, true])
  assert.equal(await actions.duplicate('a'), false)
  assert.deepEqual([toast().text, toast().duration], ['复制一张失败：卡片数量已达上限，请先删除一些再试', TOAST_ERROR_MS])
  actions.notify('布局已锁定，解除后才能拖动')
  assert.deepEqual([toast().duration, toast().error], [TOAST_MS, undefined], '不带原因的提示照旧 4 秒')
  actions.notify('清除失败：boom', { error: true })
  assert.equal(toast().duration, TOAST_ERROR_MS)
  store.showToast({ text: 'x', error: true, duration: 1234 })
  assert.equal(toast().duration, 1234)

  // 带「撤销」的提示有自己的时长，并带着 undo 标记（新通知据此不顶替它）
  const ok = setup([entryOf('a')])
  assert.equal(await ok.actions.setHidden('a', true), true)
  assert.deepEqual([ok.toast().actionLabel, ok.toast().undo, ok.toast().duration], ['撤销', true, UNDO_TTL_MS])
})

test('操作：保存设置 —— 规格走 PUT，尺寸走布局接口并带上被挤开的卡片', async () => {
  const { store, actions, calls, toast } = setup([entryOf('a'), entryOf('b', { layout: { x: 4, y: 1, w: 3, h: 2 } }), entryOf('c', { layout: { x: 1, y: 3, w: 3, h: 2 } })])
  assert.deepEqual(await actions.saveSettings('a', { patch: { title: '新标题' }, size: { w: 6, h: 2 } }), { ok: true })
  assert.deepEqual(calls[0], ['updateCard', 'a', { title: '新标题' }])
  assert.equal(calls[1][0], 'saveLayout')
  assert.deepEqual(calls[1][1], [{ id: 'a', x: 1, y: 1, w: 6, h: 2 }, { id: 'b', x: 4, y: 3, w: 3, h: 2 }], '变宽后盖住的卡片一起往下让')
  assert.equal(store.getEntry('a').card.title, '新标题')
  assert.deepEqual(store.getEntry('a').card.layout, { x: 1, y: 1, w: 6, h: 2 })
  assert.deepEqual(store.getEntry('b').card.layout, { x: 4, y: 3, w: 3, h: 2 })
  assert.equal(hasOverlap(store.getState().list.map(entry => entry.card.layout)), false)
  assert.equal(toast().text, '设置已保存')

  assert.deepEqual(await actions.saveSettings('a', { patch: { skin: 'tint' }, size: null }), { ok: true })
  assert.equal(calls.length, 3, '没改尺寸时不调布局接口')
  assert.deepEqual(await actions.saveSettings('a', { patch: {}, size: { w: 3, h: 2 } }), { ok: true })
  assert.equal(calls.at(-1)[0], 'saveLayout', '只改尺寸时不发规格修改')

  const errors = [{ path: 'sources.0.schedule', message: '刷新间隔不能小于 5 分钟（数据源类型 browser）' }]
  const invalid = setup([entryOf('a')], { fail: { updateCard: new api.ApiError('卡片校验失败：sources.0.schedule 刷新间隔不能小于 5 分钟', { kind: 'api', status: 400, code: 1001, errors }) } })
  const result = await invalid.actions.saveSettings('a', { patch: { sources: [] }, size: { w: 6, h: 2 } })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 1001)
  assert.deepEqual(result.errors, errors, '校验失败时把逐项原因交给表单')
  assert.equal(invalid.calls.length, 1, '规格没保存成功就不再改尺寸')
  assert.equal(invalid.toast(), null)

  const conflict = setup([entryOf('a')], { fail: { saveLayout: apiError('布局冲突', { status: 409, code: 1002 }) } })
  const sized = await conflict.actions.saveSettings('a', { patch: {}, size: { w: 6, h: 2 } })
  assert.equal(sized.ok, false)
  assert.deepEqual(sized.errors, [{ path: 'layout', message: '布局冲突' }])
  assert.deepEqual(conflict.store.getEntry('a').card.layout, { x: 1, y: 1, w: 3, h: 2 })

  const hidden = setup([entryOf('a', { hidden: true }), entryOf('b')])
  await hidden.actions.saveSettings('a', { patch: {}, size: { w: 6, h: 4 } })
  assert.deepEqual(hidden.calls[0][1], [{ id: 'a', x: 1, y: 1, w: 6, h: 4 }], '隐藏的卡片不占位，改尺寸不会挤到别人')
})

test('操作：锁定布局开关', () => {
  const { store, actions } = setup([entryOf('a')])
  assert.equal(store.getState().locked, false)
  actions.toggleLock()
  assert.equal(store.getState().locked, true)
  actions.toggleLock()
  assert.equal(store.getState().locked, false)
})

test('详情：数字、时长、定时与星期的文字描述', () => {
  assert.equal(formatNumber(2899), '2,899')
  assert.equal(formatNumber(1234567.891), '1,234,567.89')
  assert.equal(formatNumber(-1500.5), '-1,500.5')
  assert.equal(formatNumber(0.004), '0')
  assert.equal(formatNumber(-0.004), '0', '舍入成 0 之后不带负号')
  assert.equal(formatNumber(37), '37')
  for (const bad of [NaN, Infinity, '12', null, undefined]) assert.equal(formatNumber(bad), '')

  assert.equal(durationText(43200), '12 小时')
  assert.equal(durationText(1800), '30 分钟')
  assert.equal(durationText(90), '90 秒')
  assert.equal(durationText(0), '0 秒')
  assert.equal(durationText(-1), '')

  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(weekdayName), ['周一', '周二', '周三', '周四', '周五', '周六', '周日'])
  assert.equal(describeSchedule({ mode: 'interval', every: 6, unit: 'h' }), '每 6 小时')
  assert.equal(describeSchedule({ mode: 'interval', every: 2, unit: 's' }), '每 2 秒')
  assert.equal(describeSchedule({ mode: 'times', times: [{ days: 'daily', at: '09:00' }, { days: [1, 5], at: '18:30' }] }), '每天 09:00，每周一、周五 18:30')
  assert.equal(describeSchedule({ mode: 'manual' }), '仅手动刷新')
  for (const bad of [undefined, null, {}, { mode: 'interval', unit: 'd' }, { mode: 'times', times: [] }, { mode: 'weird' }]) assert.equal(describeSchedule(bad), '仅手动刷新')
})

test('详情：取第一条有历史的序列，算统计与图表', () => {
  const card = { sources: [{ id: 'a', history: { field: 'x' } }, { id: 'main', history: { field: 'price' } }] }
  const history = { 'zzz.other': [[1, 1]], 'a.x': [], 'main.price': [[1000, 3299], [2000, 3199], ['bad', 1], [3000, null], [4000, 2899]] }
  const picked = pickHistory(card, { history })
  assert.equal(picked.key, 'main.price', '按数据源声明的顺序找，空的跳过')
  assert.deepEqual(picked.points, [[1000, 3299], [2000, 3199], [4000, 2899]], '不是数字的点丢弃')
  assert.equal(pickHistory({ sources: [] }, { history }).key, 'zzz.other', '没有声明时用运行时里第一条非空的')
  assert.equal(pickHistory(card, { history: {} }), null)
  assert.equal(pickHistory(card, undefined), null)

  assert.deepEqual(historyStats(picked.points), { current: 2899, max: 3299, min: 2899 })
  assert.equal(historyStats([]), null)

  const box = { width: 300, height: 120, top: 10, bottom: 10 }
  const chart = historyChart(picked.points, box)
  assert.deepEqual(chart.line, [[0, 10], [100, 35], [300, 110]], '横向按时间比例，纵向最高在上')
  assert.deepEqual(chart.ticks.map(tick => [Math.round(tick.value), tick.y]), [[3299, 10], [3166, 43.33], [3032, 76.67], [2899, 110]])
  assert.deepEqual(chart.ticks.map(tick => tick.text), ['3,299', '3,166', '3,032', '2,899'], '范围大时刻度取整，不带一串小数')
  assert.deepEqual(historyChart([[1, 1], [2, 2.5]], box).ticks.map(tick => tick.text), ['2.5', '2', '1.5', '1'], '范围小时保留小数')
  assert.deepEqual(historyChart([[1, 0.2], [2, 0.5]], box).ticks.map(tick => tick.text), ['0.5', '0.4', '0.3', '0.2'])
  assert.deepEqual(historyChart([[1, 20], [2, 80]], box).ticks.map(tick => tick.text), ['80', '60', '40', '20'])
  assert.equal(chart.labels.length >= 1, true)

  const day = 86400000
  const start = new Date(2026, 10, 24, 12, 0).getTime()
  const monthly = historyChart([[start, 1], [start + 30 * day, 2]])
  assert.deepEqual(monthly.labels, ['11-24', '12-02', '12-09', '12-17', '12-24'], '跨度超过两天时横轴写月-日')
  const hourly = historyChart([[start, 1], [start + 4 * 3600000, 2]])
  assert.deepEqual(hourly.labels, ['12:00', '13:00', '14:00', '15:00', '16:00'], '跨度不到两天时写时:分')
  const brief = historyChart([[start, 1], [start + 60000, 2]])
  assert.deepEqual(brief.labels, ['12:00', '12:01'], '时间文本有重复时只留起止')

  const flat = historyChart([[1000, 5], [2000, 5]], box)
  assert.deepEqual(flat.line, [[0, 60], [300, 60]], '数值全相等时画在中间')
  assert.equal(flat.ticks.length, 1)
  const single = historyChart([[1000, 5]], box)
  assert.deepEqual(single.line, [[0, 60], [300, 60]], '只有一个点时补成水平线')
  assert.equal(single.labels.length, 1)
  assert.equal(historyChart([]), null)
})

test('详情：主数值、数据源状态、告警规则与原始数据', () => {
  assert.deepEqual(mainMetric([{ type: 'caption' }, { type: 'metric', value: '' }, { type: 'metric', value: '2,899', prefix: '¥' }]), { type: 'metric', value: '2,899', prefix: '¥' })
  assert.equal(mainMetric([{ type: 'text' }]), null)
  assert.equal(mainMetric(undefined), null)

  const card = {
    sources: [
      { id: 'main', type: 'browser', schedule: { mode: 'interval', every: 6, unit: 'h' } },
      { id: 'rate', type: 'http', schedule: { mode: 'times', times: [{ days: 'daily', at: '09:00' }] } },
      { id: 'cmd', type: 'command', schedule: { mode: 'manual' } },
      { id: 'next', type: 'future' },
      null
    ]
  }
  const rows = sourceRows(card, { status: { main: { ok: true, at: '2026-12-24T04:00:00.000Z' }, rate: { ok: false, at: 2000, error: 'HTTP 502', failures: 3 }, cmd: { ok: true, at: 1000, pending: true } } })
  assert.deepEqual(rows.map(row => [row.id, row.typeText, row.schedule, row.state, row.ran, row.text]), [
    ['main', '浏览器抓取', '每 6 小时', 'ok', true, '成功'],
    ['rate', 'HTTP 接口', '每天 09:00', 'err', true, 'HTTP 502'],
    ['cmd', '本机命令', '仅手动刷新', 'off', true, '正在运行'],
    ['next', 'future', '仅手动刷新', 'off', false, '尚未运行']
  ])
  assert.equal(rows[0].at, Date.parse('2026-12-24T04:00:00.000Z'))
  assert.equal(rows[3].at, null)
  assert.deepEqual(sourceRows({}, undefined), [])

  const texts = when => describeCondition(when).map(part => (part.pill ? `[${part.text}]` : part.text)).join(' ')
  assert.equal(texts({ changed: 'main.price' }), '[main.price] [发生变化]')
  assert.equal(texts({ field: 'main.price', op: 'lt', value: 3000 }), '[main.price] [小于 3000]')
  assert.equal(texts({ field: 'main.title', op: 'exists', value: false }), '[main.title] [为空]')
  assert.equal(texts({ failures: { source: 'main', count: 3 } }), '[main] [连续 3 次抓取失败]')
  assert.equal(texts({ sustained: { cond: { field: 'main.cpu', op: 'gte', value: 90 }, minutes: 5 } }), '[main.cpu] [不小于 90] [持续 5 分钟]')
  assert.equal(texts({ all: [{ field: 'a.x', op: 'gt', value: 1 }, { any: [{ changed: 'a.y' }, { field: 'a.z', op: 'contains', value: 'err' }] }] }), '[a.x] [大于 1] 且 [a.y] [发生变化] 或 [a.z] [包含 err]')
  assert.equal(texts(null), '')
  assert.equal(texts({ weird: true }), '')

  assert.deepEqual(describeRule({ id: 'r1', when: { changed: 'main.price' }, actions: [{ type: 'notify' }, { type: 'webhook', url: 'https://x' }, { type: 'future' }, null], cooldownMin: 720 }), {
    id: 'r1',
    when: [{ text: 'main.price', pill: true }, { text: '发生变化', pill: true }],
    actions: ['发通知', 'Webhook', 'future'],
    cooldown: '冷却 12 小时',
    firedAt: null,
    matched: null
  })
  const states = { r1: { lastFiredAt: '2026-12-24T06:00:00.000Z', matched: true }, r2: { lastFiredAt: null, matched: false } }
  assert.deepEqual([describeRule({ id: 'r1' }, states).firedAt, describeRule({ id: 'r1' }, states).matched], [Date.parse('2026-12-24T06:00:00.000Z'), true], '带上宿主给的上次触发时间与当前是否满足')
  assert.deepEqual([describeRule({ id: 'r2' }, states).firedAt, describeRule({ id: 'r2' }, states).matched], [null, false])
  assert.equal(describeRule({ id: 'toString' }, states).matched, null, '规则 id 撞上原型上的名字也不会取错')
  assert.equal(describeRule({ cooldownMin: 0 }).cooldown, '无冷却')
  assert.equal(describeRule({ cooldownMin: 1.5 }).cooldown, '冷却 90 秒')
  assert.doesNotThrow(() => describeRule(null))

  assert.deepEqual(rawJson({ main: { price: 2899 } }), { text: '{\n  "main": {\n    "price": 2899\n  }\n}', truncated: false })
  assert.deepEqual(rawJson(undefined), { text: '{}', truncated: false })
  const huge = rawJson({ text: 'x'.repeat(RAW_MAX_CHARS * 2) })
  assert.equal(huge.truncated, true)
  assert.equal(huge.text.length, RAW_MAX_CHARS)
  const loop = {}
  loop.self = loop
  assert.doesNotThrow(() => rawJson(loop))
})
