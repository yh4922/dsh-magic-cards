/*
 * @Description: 卡片接口测试：路由注册、各接口的成功与错误码、两种请求地址形态、刷新与数据源接口、入口装配（含调度器与实时通道）与卸载落盘
 * @Author: Yohann
 * @Date: 2026-12-24 15:45:00
 * @FilePath: /test/host-routes.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test } from 'node:test'
import WebSocket from 'ws'
import { createAuthz } from '../src/host/authz.js'
import { createCardService } from '../src/host/cards.js'
import { createHistory } from '../src/host/history.js'
import * as host from '../src/host/index.js'
import { API_BASE } from '../src/host/meta.js'
import { resolvePaths } from '../src/host/paths.js'
import { WS_PATH } from '../src/host/realtime.js'
import { createRegistry } from '../src/host/registry.js'
import { createApiDispatcher, MAX_BODY_BYTES, parseTarget, registerRoutes } from '../src/host/routes.js'
import { createScheduler } from '../src/host/scheduler.js'
import { createCardStore } from '../src/host/store.js'
import { CARD_SOFT_LIMIT } from '../src/shared/limits.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-routes-'))
const stores = []
after(async () => {
  await Promise.all(stores.map(store => store.flush()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

let seq = 0
const tmpDir = () => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

const JSON_HEADERS = { 'content-type': 'application/json' }

/** 伪造请求：可读流 + method / url / headers；body 为对象时按 JSON 发送 */
function fakeReq (method, url, body, headers) {
  const text = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body))
  const req = Readable.from(text ? [Buffer.from(text)] : [])
  req.method = method
  req.url = url
  req.headers = headers ?? (body === undefined ? {} : JSON_HEADERS)
  return req
}

/** 伪造响应：记录状态码与 JSON 响应体 */
function fakeRes () {
  const res = { status: 0, headers: {}, headersSent: false, text: '' }
  res.writeHead = (status, headers) => { res.status = status; res.headers = headers; res.headersSent = true }
  res.end = (text = '') => { res.text = text }
  res.json = () => JSON.parse(res.text)
  return res
}

/** 伪造 webServer：按「kind + path」保存路由，重复注册抛错（与宿主契约一致） */
function fakeCtx () {
  const routes = new Map()
  const effects = []
  return {
    routes,
    effects,
    webServer: {
      register (route) {
        const key = `${route.kind} ${route.path}`
        if (routes.has(key)) throw new Error(`duplicate route ${key}`)
        routes.set(key, route)
        return () => routes.delete(key)
      }
    },
    effect (callback) {
      const dispose = callback()
      effects.push(dispose)
      return dispose
    }
  }
}

/** 一套独立的存储 + 业务层 + 分发函数；call 返回 { status, json } */
function setup () {
  const dir = tmpDir()
  const events = []
  const devlog = { write: (event, data) => { events.push({ event, data }); return true } }
  const store = createCardStore({ file: path.join(dir, 'cards.json'), devlog, debounceMs: 60000 })
  store.load()
  stores.push(store)
  const cards = createCardService({ store, devlog })
  const rt = { version: '9.9.9', paths: { dataDir: dir }, devlog, cards }
  const dispatch = createApiDispatcher(rt)
  const call = async (method, pathname, body, headers) => {
    const res = fakeRes()
    await dispatch(fakeReq(method, `${API_BASE}${pathname}`, body, headers), res)
    return { status: res.status, json: res.json(), headers: res.headers }
  }
  return { dir, store, cards, rt, dispatch, call, events }
}

const sample = (over = {}) => ({
  title: '示例',
  sources: [{ id: 'main', type: 'static', config: { value: { price: 12 } } }],
  view: { type: 'stack', children: [{ type: 'metric', value: '{{main.price}}' }] },
  ...over
})

/** 断言失败响应的形态 */
function assertFail (result, status, code, msgPattern) {
  assert.equal(result.status, status, JSON.stringify(result.json))
  assert.equal(result.json.code, code, JSON.stringify(result.json))
  assert.equal(typeof result.json.msg, 'string')
  if (msgPattern) assert.match(result.json.msg, msgPattern)
  assert.ok('data' in result.json)
}

test('routes：有卡片服务时多注册一条前缀路由，没有时只有两条精确路由', () => {
  const { rt } = setup()
  const ctx = fakeCtx()
  const dispose = registerRoutes(ctx, rt)
  assert.deepEqual([...ctx.routes.keys()].sort(), [
    `exact ${API_BASE}/dev/client-hello`,
    `exact ${API_BASE}/health`,
    `prefix ${API_BASE}`
  ])
  for (const route of ctx.routes.values()) assert.equal(route.auth, 'required')
  dispose()
  assert.equal(ctx.routes.size, 0)

  const bare = fakeCtx()
  registerRoutes(bare, { version: '1.0.0', paths: rt.paths, devlog: rt.devlog })
  assert.deepEqual([...bare.routes.keys()].sort(), [`exact ${API_BASE}/dev/client-hello`, `exact ${API_BASE}/health`])
})

test('routes：parseTarget 同时接受带前缀的完整路径与已去掉前缀的相对路径', () => {
  assert.deepEqual(parseTarget(`${API_BASE}/cards/c_1/duplicate`).segments, ['cards', 'c_1', 'duplicate'])
  assert.deepEqual(parseTarget('/cards/c_1/duplicate').segments, ['cards', 'c_1', 'duplicate'])
  assert.deepEqual(parseTarget('cards/c_1').segments, ['cards', 'c_1'])
  assert.deepEqual(parseTarget(`${API_BASE}/cards/`).segments, ['cards'])
  assert.deepEqual(parseTarget(API_BASE).segments, [])
  assert.deepEqual(parseTarget(`${API_BASE}/cards/a%20b%2Fc`).segments, ['cards', 'a b/c'], '路径段逐段解码')
  const { segments, query } = parseTarget(`${API_BASE}/export?ids=a,b&x=1`)
  assert.deepEqual(segments, ['export'])
  assert.equal(query.get('ids'), 'a,b')
  assert.throws(() => parseTarget(`${API_BASE}/cards/%E0%A4%A`), err => err.code === 1400 && err.status === 400)
})

test('routes：卡片增删改查、复制、批量布局的成功响应', async () => {
  const { call } = setup()
  let r = await call('GET', '/cards')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json, { code: 0, msg: 'success', data: { list: [], softLimit: CARD_SOFT_LIMIT } })
  assert.match(r.headers['content-type'], /application\/json/)

  r = await call('POST', '/cards', sample({ title: '第一张' }))
  assert.equal(r.status, 200)
  assert.equal(r.json.code, 0)
  const first = r.json.data.card
  assert.equal(first.title, '第一张')
  assert.equal(first.createdBy, 'user')
  assert.deepEqual(Object.keys(r.json.data.runtime), ['data', 'status', 'history', 'pendingAuth', 'secrets'])
  assert.deepEqual(r.json.data.runtime.data, { main: { price: 12 } })

  r = await call('PUT', `/cards/${first.id}`, { title: '改名', color: 'c3' })
  assert.equal(r.status, 200)
  assert.equal(r.json.data.card.title, '改名')
  assert.equal(r.json.data.card.color, 'c3')
  assert.deepEqual(r.json.data.card.sources, first.sources, '没提到的字段不变')
  assert.ok(r.json.data.runtime)

  r = await call('POST', `/cards/${first.id}/duplicate`)
  assert.equal(r.status, 200)
  const copy = r.json.data.card
  assert.equal(copy.title, '改名 副本')
  assert.notEqual(copy.id, first.id)
  assert.ok(r.json.data.runtime)

  r = await call('POST', '/cards/layout', { items: [{ id: first.id, x: 4, y: 1, w: 3, h: 2 }, { id: copy.id, x: 1, y: 1, w: 3, h: 2 }, { id: 'c_missing', x: 1, y: 1, w: 1, h: 1 }] })
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.data, { updated: 2, ids: [first.id, copy.id] })

  r = await call('GET', '/cards')
  assert.deepEqual(r.json.data.list.map(item => [item.card.id, item.card.layout.x]), [[first.id, 4], [copy.id, 1]])
  assert.ok(r.json.data.list.every(item => item.runtime && item.card))

  r = await call('DELETE', `/cards/${copy.id}`)
  assert.equal(r.status, 200)
  assert.deepEqual(r.json, { code: 0, msg: 'success', data: { id: copy.id } })

  // 撤销删除：带着原 id 重建
  r = await call('POST', '/cards', copy)
  assert.equal(r.status, 200)
  assert.equal(r.json.data.card.id, copy.id)
  r = await call('GET', '/cards')
  assert.equal(r.json.data.list.length, 2)
})

test('routes：请求地址已被去掉前缀时同样能分发', async () => {
  const { dispatch } = setup()
  const run = async (method, url, body) => {
    const res = fakeRes()
    await dispatch(fakeReq(method, url, body), res)
    return { status: res.status, json: res.json() }
  }
  let r = await run('POST', '/cards', sample())
  assert.equal(r.status, 200)
  const id = r.json.data.card.id
  r = await run('PUT', `cards/${id}`, { title: '相对路径' })
  assert.equal(r.json.data.card.title, '相对路径')
  r = await run('GET', `/export?ids=${id}`)
  assert.deepEqual(r.json.data.cards.map(card => card.id), [id])
  r = await run('GET', '/cards/')
  assert.equal(r.json.data.list.length, 1)
  r = await run('DELETE', `/cards/${encodeURIComponent(id)}?t=1`)
  assert.deepEqual(r.json.data, { id })
  r = await run('GET', '/nothing')
  assert.equal(r.status, 404)
})

test('routes：导出与导入', async () => {
  const { call } = setup()
  const a = (await call('POST', '/cards', sample({ title: '甲' }))).json.data.card
  const b = (await call('POST', '/cards', sample({ title: '乙' }))).json.data.card

  let r = await call('GET', '/export')
  assert.equal(r.status, 200)
  assert.equal(r.json.data.version, 1)
  assert.match(r.json.data.exportedAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.deepEqual(r.json.data.cards.map(card => card.id), [a.id, b.id])
  const exported = r.json.data

  r = await call('GET', `/export?ids=${b.id},c_missing`)
  assert.deepEqual(r.json.data.cards.map(card => card.id), [b.id])
  r = await call('GET', '/export?ids=')
  assert.equal(r.json.data.cards.length, 2, 'ids 为空等同于没传')

  r = await call('POST', '/import', { ...exported, cards: [...exported.cards, { skin: 'neon' }] })
  assert.equal(r.status, 200)
  assert.equal(r.json.data.imported, 2)
  assert.deepEqual(r.json.data.cards.map(item => item.card.title), ['甲', '乙'])
  assert.ok(r.json.data.cards.every(item => item.card.id !== a.id && item.card.id !== b.id && item.runtime))
  assert.deepEqual(r.json.data.skipped.map(item => item.index), [2])
  assert.equal(r.json.data.skipped[0].errors[0].path, 'skin')
  assert.equal((await call('GET', '/cards')).json.data.list.length, 4)

  assertFail(await call('POST', '/import', { nothing: true }), 400, 1400, /cards/)
  assertFail(await call('POST', '/export'), 405, 1400)
  assertFail(await call('GET', '/import'), 405, 1400)
})

test('routes：错误码与 HTTP 状态码', async () => {
  const { call } = setup()
  const a = (await call('POST', '/cards', sample({ layout: { x: 1, y: 1, w: 3, h: 2 } }))).json.data.card
  const b = (await call('POST', '/cards', sample({ layout: { x: 4, y: 1, w: 3, h: 2 } }))).json.data.card

  // 1001 校验失败 → 400，data 带 errors
  let r = await call('POST', '/cards', sample({ skin: 'neon' }))
  assertFail(r, 400, 1001, /校验失败/)
  assert.deepEqual(r.json.data.errors.map(item => item.path), ['skin'])
  assert.equal(typeof r.json.data.errors[0].message, 'string')
  r = await call('PUT', `/cards/${a.id}`, { view: { type: 'unknown' } })
  assertFail(r, 400, 1001)
  assert.equal(r.json.data.errors[0].path, 'view.type')

  // 1404 不存在 → 404
  assertFail(await call('PUT', '/cards/c_missing', { title: 'x' }), 404, 1404, /不存在/)
  assertFail(await call('DELETE', '/cards/c_missing'), 404, 1404)
  assertFail(await call('POST', '/cards/c_missing/duplicate'), 404, 1404)
  r = await call('GET', '/no/such/api')
  assertFail(r, 404, 1404)
  assert.equal(r.json.msg, '接口不存在')
  assert.equal(r.json.data, null)
  assertFail(await call('GET', ''), 404, 1404)
  assertFail(await call('POST', `/cards/${a.id}/explode`), 404, 1404)

  // 1409 id 已存在 → 409
  assertFail(await call('POST', '/cards', sample({ id: a.id })), 409, 1409, /已存在/)

  // 1002 布局冲突 → 409，且一张都不改
  r = await call('POST', '/cards/layout', { items: [{ id: a.id, x: 5, y: 1, w: 3, h: 2 }] })
  assertFail(r, 409, 1002, /重叠/)
  assertFail(await call('PUT', `/cards/${b.id}`, { layout: { x: 2 } }), 409, 1002)
  r = await call('GET', '/cards')
  assert.deepEqual(r.json.data.list.map(item => item.card.layout.x), [1, 4])

  // 1400 请求不合法 → 400
  assertFail(await call('POST', '/cards', '{not json'), 400, 1400, /JSON/)
  assertFail(await call('POST', '/cards', '[1,2]'), 400, 1400)
  assertFail(await call('POST', '/cards', JSON.stringify(sample()), { 'content-type': 'text/plain' }), 400, 1400, /JSON/)
  assertFail(await call('PUT', `/cards/${a.id}`, '"text"'), 400, 1400)
  assertFail(await call('POST', '/cards/layout', { items: 'nope' }), 400, 1400)
  assertFail(await call('POST', '/cards/layout', '[]'), 400, 1400)
  assertFail(await call('POST', '/cards/layout', { items: [{ id: a.id, x: 'left' }] }), 400, 1400)
  assertFail(await call('GET', '/cards/%E0%A4%A'), 400, 1400, /编码/)

  // 方法不对 → 405
  assertFail(await call('DELETE', '/cards'), 405, 1400)
  assertFail(await call('GET', `/cards/${a.id}`), 405, 1400)
  assertFail(await call('GET', `/cards/${a.id}/duplicate`), 405, 1400)

  // 请求体超过 512KB → 413
  assert.equal(MAX_BODY_BYTES, 512 * 1024)
  assertFail(await call('POST', '/cards', sample({ title: 'x'.repeat(MAX_BODY_BYTES) })), 413, 1400, /过大/)
  assertFail(await call('POST', '/cards', sample(), { ...JSON_HEADERS, 'content-length': String(MAX_BODY_BYTES + 1) }), 413, 1400)

  assert.equal((await call('GET', '/cards')).json.data.list.length, 2, '失败的请求都没有落库')
})

test('routes：业务层抛出未预期的异常时返回 500 并记入 dev.log', async () => {
  const events = []
  const devlog = { write: (event, data) => { events.push({ event, data }); return true } }
  const broken = { softLimit: 100, list () { const err = new Error('disk gone'); err.code = 'ENOENT'; throw err } }
  const dispatch = createApiDispatcher({ cards: broken, devlog })
  const res = fakeRes()
  await dispatch(fakeReq('GET', `${API_BASE}/cards`), res)
  assert.equal(res.status, 500)
  assert.deepEqual({ code: res.json().code, data: res.json().data }, { code: 1500, data: null })
  assert.match(res.json().msg, /服务内部错误.*disk gone/)
  assert.equal(events[0].event, 'api.error')
})

test('routes：health 返回卡片数量', async () => {
  const { rt, call } = setup()
  const ctx = fakeCtx()
  registerRoutes(ctx, rt)
  const health = ctx.routes.get(`exact ${API_BASE}/health`).handler
  let res = fakeRes()
  await health(fakeReq('GET', `${API_BASE}/health`), res)
  assert.equal(res.json().data.cards, 0)
  await call('POST', '/cards', sample())
  await call('POST', '/cards', sample())
  res = fakeRes()
  await health(fakeReq('GET', `${API_BASE}/health`), res)
  assert.equal(res.status, 200)
  assert.equal(res.json().data.cards, 2)
  assert.equal(res.json().data.version, '9.9.9')
})

test('host 入口：装配存储与路由，卸载时落盘，重新加载能读回；启动时遇到损坏文件照常可用', async () => {
  const home = tmpDir()
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const paths = resolvePaths()
    assert.equal(paths.cardsFile, path.join(home, 'dsh-magic-cards', 'cards.json'))

    let ctx = fakeCtx()
    host.apply(ctx, {})
    const api = ctx.routes.get(`prefix ${API_BASE}`)
    assert.equal(typeof api?.handler, 'function', '入口应注册卡片接口的前缀路由')
    let res = fakeRes()
    await api.handler(fakeReq('POST', `${API_BASE}/cards`, sample({ title: '要落盘的卡片' })), res)
    assert.equal(res.json().code, 0)
    assert.equal(fs.existsSync(paths.cardsFile), false, '还在合并窗口内，尚未写盘')

    // 卸载：清理函数里触发 flush，稍等异步写入完成
    for (const dispose of ctx.effects) dispose()
    assert.equal(ctx.routes.size, 0)
    const deadline = Date.now() + 3000
    while (!fs.existsSync(paths.cardsFile) && Date.now() < deadline) await delay(10)
    const disk = JSON.parse(fs.readFileSync(paths.cardsFile, 'utf8'))
    assert.equal(disk.version, 1)
    assert.deepEqual(disk.cards.map(card => card.title), ['要落盘的卡片'])

    // 重新加载：读回卡片
    ctx = fakeCtx()
    host.apply(ctx, {})
    res = fakeRes()
    await ctx.routes.get(`exact ${API_BASE}/health`).handler(fakeReq('GET', `${API_BASE}/health`), res)
    assert.equal(res.json().data.cards, 1)
    for (const dispose of ctx.effects) dispose()

    // 文件损坏：入口不抛错，看板从空开始，原文件留作备份
    fs.writeFileSync(paths.cardsFile, '{broken', 'utf8')
    ctx = fakeCtx()
    assert.doesNotThrow(() => host.apply(ctx, {}))
    res = fakeRes()
    await ctx.routes.get(`prefix ${API_BASE}`).handler(fakeReq('GET', `${API_BASE}/cards`), res)
    assert.deepEqual(res.json().data.list, [])
    const backups = fs.readdirSync(paths.dataDir).filter(name => name.startsWith('cards.json.corrupt-'))
    assert.equal(backups.length, 1)
    assert.equal(fs.readFileSync(path.join(paths.dataDir, backups[0]), 'utf8'), '{broken')
    const events = fs.readFileSync(paths.devLogFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.ok(events.some(item => item.event === 'store.load.corrupt'))
    assert.equal(events.filter(item => item.event === 'host.apply').pop().data.corruptBackup, path.join(paths.dataDir, backups[0]))
    for (const dispose of ctx.effects) dispose()
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})

/** 带调度器的一套：真实的注册表、历史与授权闸门，接口行为与入口装配出来的一致 */
function setupScheduled () {
  const dir = tmpDir()
  const devlog = { write: () => true }
  const store = createCardStore({ file: path.join(dir, 'cards.json'), devlog, debounceMs: 60000 })
  store.load()
  stores.push(store)
  const registry = createRegistry()
  const history = createHistory({ file: path.join(dir, 'history.json'), devlog })
  const scheduler = createScheduler({ registry, history, authz: createAuthz(), devlog })
  const cards = createCardService({ store, devlog, scheduler })
  const rt = { version: '9.9.9', paths: { dataDir: dir }, devlog, cards, registry, history, scheduler }
  const dispatch = createApiDispatcher(rt)
  const call = async (method, pathname, body, headers) => {
    const res = fakeRes()
    await dispatch(fakeReq(method, `${API_BASE}${pathname}`, body, headers), res)
    return { status: res.status, json: res.json() }
  }
  schedulers.push(scheduler)
  return { dir, rt, call, cards, scheduler, registry }
}

const schedulers = []
after(() => { for (const scheduler of schedulers) scheduler.dispose() })

test('routes：POST /cards/:id/refresh 立即执行并返回运行态', async () => {
  const { call } = setupScheduled()
  const made = (await call('POST', '/cards', sample({
    sources: [
      { id: 'main', type: 'static', config: { value: { price: 12 } } },
      { id: 'cmd', type: 'command', config: { command: 'whoami' } }
    ]
  }))).json.data
  assert.deepEqual(made.runtime.data, { main: { price: 12 } }, 'static 建卡即有数据')
  assert.deepEqual(made.runtime.status.cmd, { ok: false, pending: true, error: '待授权' })

  // 不带请求体
  let r = await call('POST', `/cards/${made.card.id}/refresh`)
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(Object.keys(r.json.data), ['runtime'])
  assert.deepEqual(Object.keys(r.json.data.runtime), ['data', 'status', 'history', 'pendingAuth', 'secrets'])
  assert.deepEqual(r.json.data.runtime.data, { main: { price: 12 } })
  assert.equal(r.json.data.runtime.status.main.ok, true)
  assert.equal(r.json.data.runtime.status.cmd.pending, true, '手动刷新也过不了授权闸门')
  assert.equal(r.json.data.runtime.pendingAuth.length, 1)

  // 指定数据源；空对象请求体
  r = await call('POST', `/cards/${made.card.id}/refresh`, { sourceId: 'main' })
  assert.equal(r.status, 200)
  r = await call('POST', `/cards/${made.card.id}/refresh`, {})
  assert.equal(r.status, 200)

  assertFail(await call('POST', `/cards/${made.card.id}/refresh`, { sourceId: 'nope' }), 400, 1400, /数据源 nope 不存在/)
  assertFail(await call('POST', `/cards/${made.card.id}/refresh`, { sourceId: 7 }), 400, 1400, /sourceId/)
  assertFail(await call('POST', `/cards/${made.card.id}/refresh`, '[1]'), 400, 1400)
  assertFail(await call('POST', `/cards/${made.card.id}/refresh`, '{bad'), 400, 1400, /JSON/)
  assertFail(await call('POST', '/cards/c_missing/refresh'), 404, 1404, /不存在/)
  assertFail(await call('GET', `/cards/${made.card.id}/refresh`), 405, 1400)
})

test('routes：GET /sources 返回数据源清单，GET /stats 返回调度统计', async () => {
  const { call } = setupScheduled()
  let r = await call('GET', '/sources')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.data.list.map(item => item.type), ['static', 'system', 'http', 'html', 'rss', 'file', 'command', 'dsh', 'browser', 'ai'])
  for (const item of r.json.data.list) {
    assert.deepEqual(Object.keys(item), ['type', 'describe'])
    assert.equal(typeof item.describe.summary, 'string')
    assert.ok(Array.isArray(item.describe.config))
  }
  assertFail(await call('POST', '/sources', {}), 405, 1400)

  await call('POST', '/cards', sample())
  await call('POST', '/cards', sample({ hidden: true }))
  r = await call('GET', '/stats')
  assert.equal(r.status, 200)
  assert.deepEqual(
    Object.keys(r.json.data),
    ['tasks', 'hidden', 'running', 'queued', 'paused', 'pendingAuth', 'byType', 'visibleCards', 'clients', 'executed', 'deduped', 'failed']
  )
  assert.deepEqual({ tasks: r.json.data.tasks, hidden: r.json.data.hidden, byType: r.json.data.byType, running: r.json.data.running }, { tasks: 1, hidden: 1, byType: { static: 1 }, running: 0 })
  assertFail(await call('POST', '/stats', {}), 405, 1400)
})

test('routes：POST /sources/test 试跑数据源，command 与 file 一律拒绝', async () => {
  const { call, scheduler } = setupScheduled()
  let r = await call('POST', '/sources/test', { type: 'static', config: { value: { hello: '{{params.name}}' } }, params: { name: '世界' } })
  assert.equal(r.status, 200)
  assert.equal(r.json.code, 0)
  assert.deepEqual({ ok: r.json.data.ok, data: r.json.data.data }, { ok: true, data: { hello: '世界' } })
  assert.equal(typeof r.json.data.ms, 'number')
  assert.equal(scheduler.stats().tasks, 0, '试跑不进任务表')

  for (const body of [{ type: 'command', config: { command: 'whoami' } }, { type: 'file', config: { path: 'C:/Windows/win.ini' } }]) {
    r = await call('POST', '/sources/test', body)
    assert.equal(r.status, 200)
    assert.deepEqual({ ok: r.json.data.ok, error: r.json.data.error }, { ok: false, error: '该类型需要授权后才能运行' })
    assert.equal(Object.hasOwn(r.json.data, 'data'), false)
  }

  // 数据源自身的失败是试跑的正常结果：接口成功，data.ok 为 false
  r = await call('POST', '/sources/test', { type: 'http', config: { url: 'ftp://example.com/x' } })
  assert.equal(r.status, 200)
  assert.equal(r.json.data.ok, false)
  assert.match(r.json.data.error, /只支持 http/)
  r = await call('POST', '/sources/test', { type: 'browser', config: {} })
  assert.match(r.json.data.error, /后续版本提供/)
  r = await call('POST', '/sources/test', { type: 'teleport', config: {} })
  assert.match(r.json.data.error, /未知的数据源类型/)
  r = await call('POST', '/sources/test', { type: 'system', config: { metrics: ['mem', 'uptime'] } })
  assert.equal(r.json.data.ok, true)
  assert.ok(r.json.data.data.mem.total > 0)

  assertFail(await call('POST', '/sources/test', { config: {} }), 400, 1400, /type/)
  assertFail(await call('POST', '/sources/test', '[]'), 400, 1400)
  assertFail(await call('POST', '/sources/test'), 400, 1400, /JSON/)
  assertFail(await call('GET', '/sources/test'), 405, 1400)
  assertFail(await call('GET', '/sources/test/more'), 404, 1404)
})

test('routes：没装配调度器时，新接口如实报不可用，刷新退回最小运行态；health 带调度统计', async () => {
  const bare = setup()
  assertFail(await bare.call('GET', '/stats'), 503, 1503, /调度器未启用/)
  assertFail(await bare.call('GET', '/sources'), 503, 1503, /未启用/)
  assertFail(await bare.call('POST', '/sources/test', { type: 'static', config: {} }), 503, 1503)
  const card = (await bare.call('POST', '/cards', sample())).json.data.card
  const r = await bare.call('POST', `/cards/${card.id}/refresh`)
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.data.runtime.data, { main: { price: 12 } })

  const healthOf = async rt => {
    const ctx = fakeCtx()
    registerRoutes(ctx, rt)
    const res = fakeRes()
    await ctx.routes.get(`exact ${API_BASE}/health`).handler(fakeReq('GET', `${API_BASE}/health`), res)
    return res.json().data
  }
  assert.equal((await healthOf(bare.rt)).scheduler, null)
  const full = setupScheduled()
  await full.call('POST', '/cards', sample())
  const health = await healthOf(full.rt)
  assert.deepEqual(health.scheduler, full.scheduler.stats())
  assert.equal(health.scheduler.tasks, 1)
})

test('host 入口：装配调度器与实时通道，页面经 WebSocket 收到刷新结果，卸载后全部收干净', async () => {
  const home = tmpDir()
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const upgrades = new Map()
  const ctx = fakeCtx()
  ctx.webServer.registerUpgrade = route => {
    if (upgrades.has(route.path)) throw new Error(`duplicate upgrade route ${route.path}`)
    upgrades.set(route.path, route)
    return () => upgrades.delete(route.path)
  }
  // 相当于宿主的 HTTP 服务器：先匹配精确路由，再匹配前缀路由；升级请求按路径交给升级路由
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://local').pathname
    const route = ctx.routes.get(`exact ${pathname}`) ?? ctx.routes.get(`prefix ${API_BASE}`)
    if (!route) { res.writeHead(404); return res.end() }
    route.handler(req, res)
  })
  server.on('upgrade', (req, socket, head) => {
    const route = upgrades.get(new URL(req.url, 'http://local').pathname)
    if (!route) return socket.destroy()
    route.handler(req, socket, head)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `127.0.0.1:${server.address().port}`
  const api = async (method, pathname, body) => {
    const res = await fetch(`http://${origin}${API_BASE}${pathname}`, { method, headers: body === undefined ? {} : JSON_HEADERS, body: body === undefined ? undefined : JSON.stringify(body) })
    return res.json()
  }
  let ws
  try {
    host.apply(ctx, {})
    // ws 包是动态加载的，升级路由稍后才注册
    const deadline = Date.now() + 5000
    while (!upgrades.has(WS_PATH) && Date.now() < deadline) await delay(10)
    assert.equal(upgrades.get(WS_PATH)?.auth, 'required', '升级路由沿用默认鉴权')

    const health = (await api('GET', '/health')).data
    assert.equal(health.scheduler.tasks, 0)
    assert.equal((await api('GET', '/sources')).data.list.length, 10)

    const made = (await api('POST', '/cards', sample({ sources: [{ id: 'main', type: 'static', config: { value: { price: 12 } }, history: { field: 'price' } }] }))).data
    assert.deepEqual(made.runtime.data, { main: { price: 12 } })
    assert.equal((await api('GET', '/stats')).data.tasks, 1)

    ws = new WebSocket(`ws://${origin}${WS_PATH}`)
    const messages = []
    ws.on('message', raw => messages.push(JSON.parse(raw.toString('utf8'))))
    ws.on('error', () => {})
    const waitFor = async (predicate, label) => {
      const until = Date.now() + 3000
      for (;;) {
        const hit = messages.find(predicate)
        if (hit) return hit
        if (Date.now() > until) throw new Error(`等待${label}超时：${JSON.stringify(messages)}`)
        await delay(5)
      }
    }
    await waitFor(message => message.type === 'hello', ' hello')
    ws.send(JSON.stringify({ type: 'view', visible: true, ids: [made.card.id] }))
    const stats = async () => (await api('GET', '/stats')).data
    while ((await stats()).visibleCards < 1 && Date.now() < deadline) await delay(10)
    assert.deepEqual({ clients: (await stats()).clients, visibleCards: (await stats()).visibleCards }, { clients: 1, visibleCards: 1 }, '可见性上报到了调度器')

    const refreshed = (await api('POST', `/cards/${made.card.id}/refresh`)).data
    assert.equal(refreshed.runtime.history['main.price'].length, 1)
    const pushed = await waitFor(message => message.type === 'card.data', '数据推送')
    assert.deepEqual({ id: pushed.id, sourceId: pushed.sourceId, data: pushed.data, ok: pushed.status.ok }, { id: made.card.id, sourceId: 'main', data: { price: 12 }, ok: true })
    assert.deepEqual(pushed.history['main.price'], refreshed.runtime.history['main.price'][0], '推送只带本次新增的那个点')

    await api('PUT', `/cards/${made.card.id}`, { title: '改名' })
    assert.deepEqual(await waitFor(message => message.type === 'cards.changed', '变更通知'), { type: 'cards.changed', reason: 'update', ids: [made.card.id] })

    // 卸载：路由与升级路由都注销，连接被断开，历史同步落盘
    const closed = new Promise(resolve => ws.on('close', resolve))
    for (const dispose of ctx.effects) dispose()
    assert.equal(ctx.routes.size, 0)
    assert.equal(upgrades.size, 0)
    await closed
    const paths = resolvePaths()
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(paths.historyFile, 'utf8')).cards), [made.card.id])

    // 卡片文件是异步落盘的，等它写完再重新装配
    while (!fs.existsSync(paths.cardsFile) && Date.now() < deadline) await delay(10)

    // 热加载：同一个宿主上再装配一次不冲突，历史读得回来
    const again = fakeCtx()
    again.webServer.registerUpgrade = ctx.webServer.registerUpgrade
    host.apply(again, {})
    while (!upgrades.has(WS_PATH) && Date.now() < deadline + 5000) await delay(10)
    assert.equal(upgrades.size, 1)
    const res = fakeRes()
    await again.routes.get(`prefix ${API_BASE}`).handler(fakeReq('GET', `${API_BASE}/cards`), res)
    assert.equal(res.json().data.list[0].runtime.history['main.price'].length, 1)
    for (const dispose of again.effects) dispose()
    assert.equal(upgrades.size, 0)
    const events = fs.readFileSync(paths.devLogFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(events.filter(item => item.event === 'host.apply').map(item => item.data.realtime), ['starting', 'starting'])
    assert.equal(events.some(item => item.event === 'host.apply.failed' || item.event === 'realtime.unavailable'), false)
  } finally {
    try { ws?.terminate() } catch {}
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})

test('host 入口：宿主没有升级路由，或卸载发生在 ws 加载完成之前，都不留下任何注册', async () => {
  const home = tmpDir()
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    // 没有 registerUpgrade：其余功能照常，host.apply 里如实记下
    const plain = fakeCtx()
    host.apply(plain, {})
    assert.equal(plain.routes.size, 3)
    const paths = resolvePaths()
    const applied = fs.readFileSync(paths.devLogFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(item => item.event === 'host.apply')
    assert.equal(applied.data.realtime, 'unsupported')
    for (const dispose of plain.effects) dispose()

    // 立刻卸载：动态加载完成后不该再去注册
    let registered = 0
    const quick = fakeCtx()
    quick.webServer.registerUpgrade = () => { registered++; return () => {} }
    host.apply(quick, {})
    for (const dispose of quick.effects) dispose()
    await delay(300)
    assert.equal(registered, 0)
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})
