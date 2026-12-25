/*
 * @Description: 卡片接口测试：路由注册、各接口的成功与错误码、两种请求地址形态、刷新与数据源接口、点击与动作试跑、授权、密钥、运行记录、通知中心、设置（含浏览器抓取后端与开发期诊断）、入口装配（含调度器与实时通道）与卸载落盘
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
import { createActionRunner } from '../src/host/actions/index.js'
import { createAuthz } from '../src/host/authz.js'
import { createCardService } from '../src/host/cards.js'
import { createEngine } from '../src/host/engine.js'
import { createHistory } from '../src/host/history.js'
import { createCardHooks } from '../src/host/hooks.js'
import { createMailer } from '../src/host/mailer.js'
import { createNotifyCenter } from '../src/host/notify.js'
import { createRuns } from '../src/host/runs.js'
import { createSecrets, REDACTED } from '../src/host/secrets.js'
import { createSettings, diagnosticsState } from '../src/host/settings.js'
import * as host from '../src/host/index.js'
import { API_BASE } from '../src/host/meta.js'
import { resolvePaths } from '../src/host/paths.js'
import { WS_PATH } from '../src/host/realtime.js'
import { createRegistry } from '../src/host/registry.js'
import { createApiDispatcher, MAX_BODY_BYTES, parseTarget, registerRoutes } from '../src/host/routes.js'
import { createScheduler } from '../src/host/scheduler.js'
import { createCardStore } from '../src/host/store.js'
import { CARD_SOFT_LIMIT } from '../src/shared/limits.js'

// 这个文件会真的装配宿主入口：明确关掉系统通知，测试进程里绝不能弹出来
process.env.MCX_DISABLE_DESKTOP = '1'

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
  assert.deepEqual(Object.keys(r.json.data.runtime), ['data', 'status', 'history', 'pendingAuth', 'authorized', 'secrets', 'rules'])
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
  assert.deepEqual(Object.keys(r.json.data.runtime), ['data', 'status', 'history', 'pendingAuth', 'authorized', 'secrets', 'rules'])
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
  // browser 带着用户的登录态：不指明一张已确认过这个站点的卡片就不试跑（放行之后的情形见 host-m9 的测试）
  r = await call('POST', '/sources/test', { type: 'browser', config: {} })
  assert.equal(r.status, 200)
  assert.equal(r.json.data.ok, false)
  assert.match(r.json.data.error, /无法确定浏览器抓取的站点/)
  for (const body of [{ type: 'browser', config: { url: 'https://example.com/' } }, { type: 'browser', config: { url: 'https://example.com/' }, cardId: 'c_missing' }]) {
    r = await call('POST', '/sources/test', body)
    assert.deepEqual({ status: r.status, ok: r.json.data.ok, pending: r.json.data.pending }, { status: 200, ok: false, pending: true })
    assert.match(r.json.data.error, /先创建卡片，待用户在看板上确认这个站点后再试跑/)
  }
  // ai 会消耗额度，一律拒绝试跑
  r = await call('POST', '/sources/test', { type: 'ai', config: { prompt: '总结' } })
  assert.equal(r.json.data.ok, false)
  assert.match(r.json.data.error, /不能试跑/)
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

test('routes：设置里的浏览器抓取后端现状与命令行位置、开发期诊断开关', async () => {
  const { call, rt, settings, dir } = setupFull()
  rt.ego = {
    status: async () => {
      const egoPath = settings.get().browser.egoPath
      return { egoPath, path: egoPath || 'C:\\default\\ego-browser.exe', found: egoPath !== '', running: egoPath !== '' ? true : null, ...(egoPath ? { version: '0.6.5' } : {}) }
    }
  }
  const flag = path.join(dir, 'dev-diagnostics.on')
  rt.diagnostics = () => diagnosticsState(settings, flag)

  let r = await call('GET', '/settings')
  assert.deepEqual(r.json.data.browser, { egoPath: '', path: 'C:\\default\\ego-browser.exe', found: false, running: null })
  assert.deepEqual(r.json.data.dev, { diagnostics: false, forced: false })

  r = await call('PUT', '/settings', { browser: { egoPath: 'D:\\Tools\\ego-browser.exe' }, dev: { diagnostics: true } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.data.browser, { egoPath: 'D:\\Tools\\ego-browser.exe', path: 'D:\\Tools\\ego-browser.exe', found: true, running: true, version: '0.6.5' }, '改完立刻按新位置重新检测')
  assert.deepEqual(r.json.data.dev, { diagnostics: true, forced: false })
  assert.equal(settings.get().browser.egoPath, 'D:\\Tools\\ego-browser.exe')
  assertFail(await call('PUT', '/settings', { browser: { egoPath: 'ego-browser.exe' } }), 400, 1400, /绝对路径/)
  assertFail(await call('PUT', '/settings', { dev: { diagnostics: 1 } }), 400, 1400, /dev\.diagnostics/)

  // 标记文件：强制开启，设置里存的值不变
  await call('PUT', '/settings', { dev: { diagnostics: false } })
  fs.writeFileSync(flag, '')
  r = await call('GET', '/settings')
  assert.deepEqual(r.json.data.dev, { diagnostics: false, forced: true })

  // 检测本身出错不影响设置页
  rt.ego = { status: async () => { throw new Error('boom') } }
  r = await call('GET', '/settings')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.data.browser, { egoPath: 'D:\\Tools\\ego-browser.exe', found: false, running: null })
})

test('routes：POST /dev/selftest 只在诊断开启时执行', async () => {
  const { call, rt } = setup()
  let ran = 0
  rt.runSelfTest = () => { ran++; return true }
  assert.deepEqual((await call('POST', '/dev/selftest', {})).json.data, { started: false }, '没有诊断开关等于关闭')
  const diag = { on: false }
  rt.diagnostics = () => ({ on: diag.on, forced: false })
  assert.deepEqual((await call('POST', '/dev/selftest', {})).json.data, { started: false })
  assert.equal(ran, 0)
  diag.on = true
  assert.deepEqual((await call('POST', '/dev/selftest', {})).json.data, { started: true })
  assert.equal(ran, 1)
  rt.diagnostics = () => { throw new Error('boom') }
  assert.deepEqual((await call('POST', '/dev/selftest', {})).json.data, { started: false })
  assertFail(await call('GET', '/dev/selftest'), 405, 1400)
})

test('host 入口：诊断缺省关闭——不读自检文件、client-hello 不写日志；放了 dev-diagnostics.on 之后才执行；没有抓取后端与模型时 browser / ai 报「不可用」', async () => {
  const home = tmpDir()
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const paths = resolvePaths()
    fs.mkdirSync(paths.dataDir, { recursive: true })
    fs.writeFileSync(path.join(paths.dataDir, 'dev-selftest.json'), JSON.stringify({ nonce: 'diag-1', cases: [{ type: 'static', config: { value: 1 } }] }))
    const readLog = () => fs.readFileSync(paths.devLogFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const request = async (ctx, key, method, url, body) => {
      const res = fakeRes()
      await ctx.routes.get(key).handler(fakeReq(method, url, body), res)
      return res.json()
    }

    let ctx = fakeCtx()
    host.apply(ctx, {})
    await delay(60)
    assert.equal(fs.existsSync(path.join(paths.dataDir, 'dev-selftest.done')), false, '诊断关闭时加载不读自检文件')
    assert.equal((await request(ctx, `exact ${API_BASE}/health`, 'GET', `${API_BASE}/health`)).data.diagnostics, false)
    assert.deepEqual((await request(ctx, `exact ${API_BASE}/dev/client-hello`, 'POST', `${API_BASE}/dev/client-hello`, { event: 'client.apply' })).data, { ok: true, diagnostics: false })
    assert.deepEqual((await request(ctx, `prefix ${API_BASE}`, 'POST', `${API_BASE}/dev/selftest`, {})).data, { started: false })
    let events = readLog()
    assert.deepEqual(events.filter(item => item.event === 'host.apply').pop().data.diagnostics, { on: false, forced: false })
    assert.equal(events.some(item => item.event === 'client.hello' || item.event.startsWith('selftest.')), false)

    // 设置页：浏览器抓取后端在测试进程里是停用的，不查进程表
    const view = await request(ctx, `prefix ${API_BASE}`, 'GET', `${API_BASE}/settings`)
    assert.deepEqual({ found: typeof view.data.browser.found, running: view.data.browser.running, egoPath: view.data.browser.egoPath }, { found: 'boolean', running: null, egoPath: '' })
    assert.deepEqual(view.data.dev, { diagnostics: false, forced: false })
    const made = await request(ctx, `prefix ${API_BASE}`, 'POST', `${API_BASE}/cards`, sample({
      title: '后台刷新',
      sources: [
        { id: 'web', type: 'browser', config: { url: 'https://example.com', extract: { title: 'h1' } }, schedule: { mode: 'manual' } },
        { id: 'sum', type: 'ai', config: { prompt: '总结' }, schedule: { mode: 'manual' } }
      ],
      view: { type: 'stack', children: [] }
    }))
    assert.equal(made.code, 0, JSON.stringify(made))
    // 浏览器抓取的站点要用户确认：确认之前不执行，状态是「待确认」而不是失败
    assert.deepEqual(made.data.runtime.pendingAuth.map(item => [item.kind, item.where, item.target, item.value]), [['browser', 'sources.web', 'https://example.com', '浏览器抓取 → https://example.com']])
    let refreshed = await request(ctx, `prefix ${API_BASE}`, 'POST', `${API_BASE}/cards/${made.data.card.id}/refresh`, { sourceId: 'web' })
    assert.deepEqual(refreshed.data.runtime.status.web, { ok: false, pending: true, error: '浏览器抓取的站点待确认' })
    const granted = await request(ctx, `prefix ${API_BASE}`, 'POST', `${API_BASE}/cards/${made.data.card.id}/authorize`, { fingerprints: 'all' })
    assert.deepEqual(granted.data.runtime.pendingAuth, [])
    await delay(40)
    refreshed = await request(ctx, `prefix ${API_BASE}`, 'POST', `${API_BASE}/cards/${made.data.card.id}/refresh`, {})
    const status = refreshed.data.runtime.status
    assert.deepEqual({ ok: status.web.ok, skipped: status.web.skipped, unavailable: status.web.unavailable }, { ok: false, skipped: true, unavailable: true })
    assert.deepEqual({ ok: status.sum.ok, skipped: status.sum.skipped, unavailable: status.sum.unavailable, error: status.sum.error }, { ok: false, skipped: true, unavailable: true, error: '当前 DSH 未提供后台 Agent 服务' })
    const runs = await request(ctx, `prefix ${API_BASE}`, 'GET', `${API_BASE}/cards/${made.data.card.id}/runs`)
    const ran = runs.data.list.filter(item => item.pending !== true)
    assert.ok(ran.length >= 2 && ran.every(item => typeof item.skipped === 'string' && item.unavailable === true), JSON.stringify(runs.data.list))
    assert.ok(runs.data.list.some(item => item.pending === true && item.skipped === '浏览器抓取的站点待确认'), '待确认也进运行记录，但不算失败')
    for (const dispose of ctx.effects) dispose()

    // 放上标记文件：加载时执行自检，client-hello 写日志
    fs.writeFileSync(paths.diagnosticsFlagFile, '')
    ctx = fakeCtx()
    host.apply(ctx, {})
    const deadline = Date.now() + 3000
    while (!readLog().some(item => item.event === 'selftest.done') && Date.now() < deadline) await delay(10)
    events = readLog()
    assert.deepEqual(events.filter(item => item.event === 'host.apply').pop().data.diagnostics, { on: true, forced: true })
    assert.deepEqual(events.filter(item => item.event === 'selftest.case').map(item => [item.data.type, item.data.ok]), [['static', true]])
    assert.equal((await request(ctx, `exact ${API_BASE}/health`, 'GET', `${API_BASE}/health`)).data.diagnostics, true)
    assert.deepEqual((await request(ctx, `exact ${API_BASE}/dev/client-hello`, 'POST', `${API_BASE}/dev/client-hello`, { event: 'client.apply' })).data, { ok: true })
    assert.ok(readLog().some(item => item.event === 'client.hello'))
    assert.deepEqual((await request(ctx, `prefix ${API_BASE}`, 'POST', `${API_BASE}/dev/selftest`, {})).data, { started: true })
    for (const dispose of ctx.effects) dispose()
  } finally {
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

const SECRET = 'tok_1a2b3c4d5e6f'

/**
 * 动作、授权、密钥、通知、设置、运行记录全都接上的一套，接口行为与入口装配出来的一致。
 * 系统通知与 nodemailer 是桩：desktopCalls 与 mails 记下它们被调用时的入参
 */
function setupFull () {
  const dir = tmpDir()
  const events = []
  const devlog = { write: (event, data) => { events.push({ event, data }); return true } }
  const store = createCardStore({ file: path.join(dir, 'cards.json'), devlog, debounceMs: 60000 })
  store.load()
  stores.push(store)
  const registry = createRegistry()
  const history = createHistory({ file: path.join(dir, 'history.json'), devlog })
  const settings = createSettings({ file: path.join(dir, 'settings.json'), devlog })
  const secrets = createSecrets({ file: path.join(dir, 'secrets.json'), devlog })
  secrets.load()
  const authz = createAuthz({ file: path.join(dir, 'authz.json'), devlog })
  const runs = createRuns({ devlog })
  const desktopCalls = []
  const notify = createNotifyCenter({ settings, devlog, desktop: async input => { desktopCalls.push(input); return { ok: true } } })
  const mails = []
  const nodemailer = { createTransport: options => ({ sendMail: async mail => { mails.push({ options, mail }); return { messageId: '<1@test>' } }, close () {} }) }
  const mailer = createMailer({ settings, secrets, load: async () => nodemailer })
  const scheduler = createScheduler({ registry, history, authz, secrets, devlog })
  const actions = createActionRunner({ authz, secrets, notify, settings, mailer, runs, devlog })
  const engine = createEngine({ devlog, getCard: id => scheduler.cardOf(id), run: actions.run })
  scheduler.onResult(result => {
    runs.recordSource(result)
    if (result.skipped === undefined) engine.handleResult(result)
  })
  const cards = createCardService({ store, devlog, scheduler, authz, secrets, engine })
  const hooks = createCardHooks({ exists: id => store.has(id), authz, secrets, engine, runs, notify, devlog })
  cards.subscribe(hooks.handleChange)
  const rt = { version: '9.9.9', paths: { dataDir: dir }, devlog, cards, registry, history, scheduler, actions, authz, secrets, notify, settings, mailer, runs }
  const dispatch = createApiDispatcher(rt)
  const call = async (method, pathname, body, headers) => {
    const res = fakeRes()
    await dispatch(fakeReq(method, `${API_BASE}${pathname}`, body, headers), res)
    return { status: res.status, json: res.json(), text: res.text }
  }
  schedulers.push(scheduler)
  cleanups.push(() => { hooks.dispose(); actions.dispose(); engine.dispose() })
  return { dir, rt, call, cards, scheduler, authz, secrets, notify, settings, runs, engine, events, desktopCalls, mails }
}

const cleanups = []
after(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

/** 起一个本地 HTTP 服务，记下收到的请求并把请求头里的令牌回显在响应里 */
async function echoServer () {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ price: 12, echo: req.headers['x-token'] ?? null }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => { server.closeAllConnections?.(); server.close() })
  return { requests, origin: `http://127.0.0.1:${server.address().port}` }
}

test('routes：POST /cards/:id/click 执行 onClick——页面端动作回指令，宿主端动作回结果，待授权时不执行', async () => {
  const { call, notify, desktopCalls } = setupFull()
  const make = async onClick => (await call('POST', '/cards', sample({ title: '点我', onClick }))).json.data.card.id

  // 缺省的 onClick 是 detail
  let id = (await call('POST', '/cards', sample())).json.data.card.id
  let r = await call('POST', `/cards/${id}/click`)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json, { code: 0, msg: 'success', data: { client: { type: 'detail' } } })
  r = await call('POST', `/cards/${id}/click`, {})
  assert.deepEqual(r.json.data, { client: { type: 'detail' } }, '带空对象请求体也可以')

  id = await make({ type: 'link', url: 'https://example.com/p/{{main.price}}', target: 'sidebar' })
  assert.deepEqual((await call('POST', `/cards/${id}/click`)).json.data, { client: { type: 'link', url: 'https://example.com/p/12', target: 'sidebar' } })
  id = await make({ type: 'link', url: 'javascript:alert(1)' })
  r = await call('POST', `/cards/${id}/click`)
  assert.equal(r.status, 200)
  assert.deepEqual({ ok: r.json.data.ok, hasClient: 'client' in r.json.data }, { ok: false, hasClient: false })
  assert.match(r.json.data.message, /只支持 http/)

  id = await make({ type: 'notify', title: '现价 {{main.price}}', level: 'ok' })
  r = await call('POST', `/cards/${id}/click`)
  assert.deepEqual(r.json.data, { ok: true, message: '已发送通知', desktop: { ok: true } })
  assert.deepEqual(notify.list().list.map(item => [item.title, item.level, item.cardId]), [['现价 12', 'ok', id]])
  assert.deepEqual(desktopCalls, [{ title: '点我：现价 12', body: '', appId: null }])

  id = await make({ type: 'webhook', url: 'http://127.0.0.1:1/never' })
  r = await call('POST', `/cards/${id}/click`)
  assert.equal(r.status, 200, '动作待授权是正常结果，不是接口错误')
  assert.deepEqual(r.json, { code: 0, msg: 'success', data: { ok: false, pending: true, message: '这项能力还没有授权，请先在看板上确认' } })

  assertFail(await call('POST', '/cards/c_missing/click'), 404, 1404, /不存在/)
  assertFail(await call('GET', `/cards/${id}/click`), 405, 1400)
  assertFail(await call('POST', `/cards/${id}/click`, '{bad'), 400, 1400, /JSON/)
})

test('routes：POST /cards/:id/actions/run 按定位试跑规则动作与按钮动作，同样受授权约束', async () => {
  const { call, notify, runs } = setupFull()
  const made = (await call('POST', '/cards', sample({
    title: '规则卡',
    view: { type: 'stack', children: [{ type: 'metric', value: '{{main.price}}' }, { type: 'button', label: '跑一下', action: { type: 'command', command: 'echo hi' } }] },
    rules: [{ id: 'low', when: { field: 'main.price', op: 'lt', value: 100 }, actions: [{ type: 'notify', title: '低于 100：{{main.price}}', desktop: false }, { type: 'email', to: 'me@example.com', subject: 's', text: 't' }], cooldownMin: 0 }]
  }))).json.data
  const id = made.card.id
  assert.deepEqual(made.runtime.pendingAuth.map(item => [item.kind, item.where, item.value]), [['email', 'rules.low.actions.1', 'me@example.com'], ['command', 'view.children.1.action', 'echo hi']])

  let r = await call('POST', `/cards/${id}/actions/run`, { where: 'rules.low.actions.0' })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual({ ok: r.json.data.ok, message: r.json.data.message }, { ok: true, message: '已发送通知' })
  assert.equal(notify.list().list.filter(item => item.title === '低于 100：12').length >= 1, true)
  r = await call('POST', `/cards/${id}/actions/run`, { where: 'rules.low.actions.1' })
  assert.deepEqual(r.json.data, { ok: false, pending: true, message: '这项能力还没有授权，请先在看板上确认' })
  r = await call('POST', `/cards/${id}/actions/run`, { where: 'view.children.1.action' })
  assert.equal(r.json.data.pending, true, '按钮上的命令同样要授权')
  r = await call('POST', `/cards/${id}/actions/run`, { where: 'onClick' })
  assert.deepEqual(r.json.data, { client: { type: 'detail' } })

  const recorded = runs.list(id).filter(entry => entry.kind === 'action')
  assert.ok(recorded.some(entry => entry.trigger === 'test' && entry.where === 'rules.low.actions.0' && entry.ruleId === 'low' && entry.ok))
  assert.ok(recorded.some(entry => entry.trigger === 'test' && entry.where === 'view.children.1.action' && entry.pending === true))

  for (const where of ['rules.low.actions.9', 'rules.nope.actions.0', 'sources.main', 'view.children.0.action', '', 5, undefined]) {
    assertFail(await call('POST', `/cards/${id}/actions/run`, { where }), 400, 1400, /where|没有这个动作/)
  }
  assertFail(await call('POST', `/cards/${id}/actions/run`, '[]'), 400, 1400)
  assertFail(await call('POST', `/cards/${id}/actions/run`), 400, 1400, /JSON/)
  assertFail(await call('POST', '/cards/c_missing/actions/run', { where: 'onClick' }), 404, 1404)
  assertFail(await call('GET', `/cards/${id}/actions/run`), 405, 1400)
})

test('routes：授权后 command 数据源立即执行，撤销后回到待授权；GET /authz 列出已授权的能力；试跑接口对 command 仍然拒绝', async () => {
  const { call, events } = setupFull()
  const made = (await call('POST', '/cards', sample({
    title: '命令卡',
    sources: [
      { id: 'main', type: 'static', config: { value: { price: 12 } } },
      { id: 'cmd', type: 'command', config: { command: 'node -e "process.stdout.write(String(6*7))"', timeoutMs: 20000 } }
    ],
    onClick: { type: 'webhook', url: 'https://example.com/hook' }
  }))).json.data
  const id = made.card.id
  assert.deepEqual(made.runtime.status.cmd, { ok: false, pending: true, error: '待授权' })
  assert.deepEqual(made.runtime.authorized, [])
  const [cmdItem, hookItem] = made.runtime.pendingAuth
  assert.deepEqual([cmdItem.kind, hookItem.kind], ['command', 'webhook'])

  let r = await call('POST', `/cards/${id}/authorize`, { fingerprints: [cmdItem.fingerprint] })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(Object.keys(r.json.data), ['runtime'])
  assert.equal(r.json.data.runtime.status.cmd.ok, true, '授权后立即执行了一次，结果已在返回的运行态里')
  assert.equal(r.json.data.runtime.data.cmd.text, '42')
  assert.deepEqual(r.json.data.runtime.pendingAuth.map(item => item.where), ['onClick'])
  assert.deepEqual(r.json.data.runtime.authorized.map(item => [item.kind, item.where, item.fingerprint]), [['command', 'sources.cmd', cmdItem.fingerprint]])

  r = await call('GET', '/authz')
  assert.equal(r.status, 200)
  assert.equal(r.json.data.list.length, 1)
  assert.deepEqual(Object.keys(r.json.data.list[0]), ['cardId', 'cardTitle', 'kind', 'where', 'value', 'grantedAt', 'fingerprint'])
  assert.deepEqual({ ...r.json.data.list[0], grantedAt: 'x' }, { cardId: id, cardTitle: '命令卡', kind: 'command', where: 'sources.cmd', value: 'node -e "process.stdout.write(String(6*7))"', grantedAt: 'x', fingerprint: cmdItem.fingerprint })
  assert.match(r.json.data.list[0].grantedAt, /^\d{4}-\d\d-\d\dT/)

  r = await call('POST', `/cards/${id}/authorize`, { fingerprints: 'all' })
  assert.deepEqual(r.json.data.runtime.pendingAuth, [])
  assert.equal((await call('GET', '/authz')).json.data.list.length, 2)

  // 按定位撤销 → 数据源回到待授权（保留上一次的数据）；按指纹撤销；不带请求体则全部撤销
  r = await call('POST', `/cards/${id}/revoke`, { where: 'sources.cmd' })
  assert.deepEqual(r.json.data.runtime.status.cmd, { ok: false, pending: true, error: '待授权' })
  assert.equal(r.json.data.runtime.data.cmd.text, '42')
  r = await call('POST', `/cards/${id}/revoke`, { fingerprint: hookItem.fingerprint })
  assert.equal(r.json.data.runtime.pendingAuth.length, 2)
  await call('POST', `/cards/${id}/authorize`, { fingerprints: 'all' })
  r = await call('POST', `/cards/${id}/revoke`)
  assert.equal(r.json.data.runtime.pendingAuth.length, 2)
  assert.deepEqual((await call('GET', '/authz')).json.data.list, [])

  // 改了命令：即使之前授权过，新内容也要重新确认
  await call('POST', `/cards/${id}/authorize`, { fingerprints: 'all' })
  r = await call('PUT', `/cards/${id}`, { sources: [{ id: 'cmd', type: 'command', config: { command: 'node -e "process.exit(1)"' } }] })
  assert.deepEqual(r.json.data.runtime.status.cmd, { ok: false, pending: true, error: '待授权' })
  assert.deepEqual(r.json.data.runtime.pendingAuth.map(item => item.where), ['sources.cmd'])

  assertFail(await call('POST', `/cards/${id}/authorize`, { fingerprints: 'everything' }), 400, 1400, /fingerprints/)
  assertFail(await call('POST', `/cards/${id}/authorize`, {}), 400, 1400, /fingerprints/)
  assertFail(await call('POST', `/cards/${id}/authorize`), 400, 1400, /JSON/)
  assertFail(await call('POST', '/cards/c_missing/authorize', { fingerprints: 'all' }), 404, 1404)
  assertFail(await call('POST', `/cards/${id}/revoke`, { where: 'rules.x.actions.0' }), 400, 1400, /没有这项内容/)
  assertFail(await call('POST', '/cards/c_missing/revoke'), 404, 1404)
  assertFail(await call('GET', `/cards/${id}/authorize`), 405, 1400)
  assertFail(await call('POST', '/authz', {}), 405, 1400)

  r = await call('POST', '/sources/test', { type: 'command', config: { command: 'whoami' } })
  assert.deepEqual({ ok: r.json.data.ok, error: r.json.data.error }, { ok: false, error: '该类型需要授权后才能运行' }, '试跑没有可核对的授权对象，一律拒绝')
  assert.ok(events.some(item => item.event === 'authz.grant') && events.some(item => item.event === 'authz.revoke'))
})

test('routes：PUT / DELETE /cards/:id/secrets/:key——填好后数据源立即重跑，真实值不出现在任何响应与日志里', async () => {
  const { requests, origin } = await echoServer()
  const { call, events, dir } = setupFull()
  const made = (await call('POST', '/cards', sample({
    title: '接口卡',
    params: { schema: [{ key: 'token', type: 'secret' }, { key: 'base', type: 'url' }], values: { base: origin } },
    sources: [{ id: 'main', type: 'http', config: { url: '{{params.base}}/v1', headers: { 'x-token': '{{secret.token}}' }, timeoutMs: 5000 }, schedule: { mode: 'manual' } }]
  }))).json.data
  const id = made.card.id
  assert.deepEqual(made.runtime.secrets, { token: false })
  const texts = []
  const tracked = async (...args) => { const r = await call(...args); texts.push(r.text); return r }

  let r = await tracked('POST', `/cards/${id}/refresh`)
  assert.deepEqual(r.json.data.runtime.status.main, { ok: false, needsSecret: 'token', error: '密钥「token」未设置' })
  assert.equal(requests.length, 0, '缺密钥时一个请求都没发')

  // 页面把展示给用户的密钥使用项的指纹一并交上来（confirm）：只有它们随这次填写授权
  const confirm = r.json.data.runtime.pendingAuth.filter(item => item.kind === 'secret').map(item => item.fingerprint)
  assert.equal(confirm.length, 1)
  r = await tracked('PUT', `/cards/${id}/secrets/token`, { value: SECRET, confirm })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(Object.keys(r.json.data), ['runtime'])
  assert.deepEqual(r.json.data.runtime.secrets, { token: true })
  assert.equal(r.json.data.runtime.status.main.ok, true, '填好后立即重跑，结果已在返回的运行态里')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].headers['x-token'], SECRET, '发出去的请求里是真实值')
  assert.equal(r.json.data.runtime.data.main.status, 200)
  assert.deepEqual(r.json.data.runtime.data.main.body, { price: 12, echo: REDACTED }, '接口回显的密钥被抹掉')

  // 各种对外的出口
  await tracked('GET', '/cards')
  await tracked('GET', `/export?ids=${id}`)
  await tracked('GET', `/cards/${id}/runs`)
  await tracked('POST', `/cards/${id}/refresh`)
  await tracked('POST', `/cards/${id}/duplicate`)
  await tracked('PUT', `/cards/${id}`, { title: '改名' })
  for (const text of texts) assert.equal(text.includes(SECRET), false)
  assert.equal(JSON.stringify(events).includes(SECRET), false, '日志里没有密钥值')
  assert.equal(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8').includes(SECRET), true, '文件后端：值只在 secrets.json 里')
  const exported = (await call('GET', `/export?ids=${id}`)).json.data
  assert.deepEqual(Object.keys(exported.cards[0]).includes('runtime'), false)
  assert.deepEqual(exported.cards[0].params.values, { base: origin }, '导出内容不含密钥')

  // 校验：只能填声明过的密钥参数；值必须是非空字符串
  assertFail(await call('PUT', `/cards/${id}/secrets/base`, { value: 'x' }), 400, 1400, /没有名为 base 的密钥参数/)
  assertFail(await call('PUT', `/cards/${id}/secrets/nope`, { value: 'x' }), 400, 1400)
  assertFail(await call('PUT', `/cards/${id}/secrets/token`, { value: '' }), 400, 1400, /非空字符串/)
  assertFail(await call('PUT', `/cards/${id}/secrets/token`, { value: 5 }), 400, 1400)
  assertFail(await call('PUT', `/cards/${id}/secrets/token`, {}), 400, 1400)
  assertFail(await call('PUT', `/cards/${id}/secrets/token`, '"x"'), 400, 1400, /对象/)
  assertFail(await call('PUT', '/cards/c_missing/secrets/token', { value: 'x' }), 404, 1404)
  assertFail(await call('DELETE', `/cards/${id}/secrets/base`), 400, 1400)
  assertFail(await call('POST', `/cards/${id}/secrets/token`, { value: 'x' }), 405, 1400)
  const long = await call('PUT', `/cards/${id}/secrets/token`, { value: `${SECRET}${'x'.repeat(9000)}` })
  assertFail(long, 400, 1400, /不能超过/)
  assert.equal(long.text.includes(SECRET), false, '报错里不回显值')

  r = await tracked('DELETE', `/cards/${id}/secrets/token`)
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.data.runtime.secrets, { token: false })
  assert.deepEqual(r.json.data.runtime.status.main, { ok: false, needsSecret: 'token', error: '密钥「token」未设置' }, '清除后数据源回到未设置，数据保留上一次的')
  assert.deepEqual(r.json.data.runtime.data.main.body, { price: 12, echo: REDACTED })
})

test('routes：GET /cards/:id/runs 返回数据源与动作的运行记录，新的在前；runtime.rules 给出规则状态', async () => {
  const { call, engine } = setupFull()
  const made = (await call('POST', '/cards', sample({
    title: '记录卡',
    sources: [
      { id: 'main', type: 'static', config: { value: { price: 12 } } },
      { id: 'bad', type: 'http', config: { url: 'ftp://example.com/x' }, schedule: { mode: 'manual' } },
      { id: 'cmd', type: 'command', config: { command: 'whoami' } }
    ],
    rules: [{ id: 'low', when: { field: 'main.price', op: 'lt', value: 100 }, actions: [{ type: 'notify', title: '低价', desktop: false }], cooldownMin: 600 }]
  }))).json.data
  const id = made.card.id
  // static 数据源建卡即有数据，规则当场求值并触发
  assert.equal(made.runtime.rules.low.matched, true)
  assert.match(made.runtime.rules.low.lastFiredAt, /^\d{4}-\d\d-\d\dT/)
  await call('POST', `/cards/${id}/refresh`)
  await engine.idle()

  let r = await call('GET', `/cards/${id}/runs`)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(Object.keys(r.json.data), ['list'])
  const list = r.json.data.list
  const byKey = key => list.find(entry => (entry.sourceId ?? entry.where) === key)
  assert.deepEqual({ kind: byKey('main').kind, ok: byKey('main').ok }, { kind: 'source', ok: true })
  assert.match(byKey('main').at, /^\d{4}-\d\d-\d\dT/)
  assert.equal(typeof byKey('main').ms, 'number')
  assert.deepEqual({ ok: byKey('bad').ok, error: byKey('bad').error }, { ok: false, error: '只支持 http / https 地址' })
  assert.deepEqual({ ok: byKey('cmd').ok, skipped: byKey('cmd').skipped }, { ok: false, skipped: '待授权' })
  const fired = byKey('rules.low.actions.0')
  assert.deepEqual({ kind: fired.kind, trigger: fired.trigger, ruleId: fired.ruleId, type: fired.type, ok: fired.ok, message: fired.message }, { kind: 'action', trigger: 'rule', ruleId: 'low', type: 'notify', ok: true, message: '已发送通知' })
  assert.deepEqual([...list].sort((a, b) => b.at.localeCompare(a.at)).map(entry => entry.at), list.map(entry => entry.at), '按时间从新到旧')

  r = await call('GET', '/cards')
  const { rules } = r.json.data.list[0].runtime
  assert.equal(rules.low.matched, true)
  assert.match(rules.low.lastFiredAt, /^\d{4}-\d\d-\d\dT/)

  assertFail(await call('GET', '/cards/c_missing/runs'), 404, 1404)
  assertFail(await call('POST', `/cards/${id}/runs`, {}), 405, 1400)
})

test('routes：通知中心——GET /notifications、POST /notifications/read、DELETE /notifications', async () => {
  const { call, notify } = setupFull()
  let r = await call('GET', '/notifications')
  assert.deepEqual(r.json, { code: 0, msg: 'success', data: { list: [], unread: 0 } })
  const ids = ['甲', '乙', '丙'].map(title => notify.push({ title, level: 'warn', cardId: 'c_1', cardTitle: '卡', desktop: false }).item.id)

  r = await call('GET', '/notifications')
  assert.equal(r.json.data.unread, 3)
  assert.deepEqual(r.json.data.list.map(item => item.title), ['丙', '乙', '甲'])
  assert.deepEqual(Object.keys(r.json.data.list[0]), ['id', 'at', 'title', 'level', 'read', 'cardId', 'cardTitle'])

  r = await call('POST', '/notifications/read', { ids: [ids[0], 'n_missing'] })
  assert.deepEqual(r.json.data, { unread: 2 })
  r = await call('POST', '/notifications/read', { all: true })
  assert.deepEqual(r.json.data, { unread: 0 })
  assert.ok((await call('GET', '/notifications')).json.data.list.every(item => item.read))
  assert.deepEqual((await call('POST', '/notifications/read', {})).json.data, { unread: 0 })
  assertFail(await call('POST', '/notifications/read', { ids: 'all' }), 400, 1400, /ids/)
  assertFail(await call('POST', '/notifications/read', { ids: [1] }), 400, 1400)
  assertFail(await call('POST', '/notifications/read', { all: 'yes' }), 400, 1400, /all/)
  assertFail(await call('POST', '/notifications/read'), 400, 1400, /JSON/)
  assertFail(await call('GET', '/notifications/read'), 405, 1400)

  r = await call('DELETE', '/notifications')
  assert.deepEqual(r.json.data, { unread: 0 })
  assert.deepEqual((await call('GET', '/notifications')).json.data, { list: [], unread: 0 })
  assertFail(await call('PUT', '/notifications', {}), 405, 1400)
})

test('routes：设置——读取、部分更新、SMTP 密码、测试邮件与测试通知', async () => {
  const { call, mails, desktopCalls, notify, settings } = setupFull()
  let r = await call('GET', '/settings')
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.data, {
    notify: { desktop: true, toast: true, desktopAppId: null },
    ai: { dailyLimit: 50, usedToday: 0 },
    smtp: { host: '', port: 465, secure: true, user: '', from: '' },
    smtpPasswordSet: false,
    platform: process.platform,
    browser: { egoPath: '', found: false, running: null },
    dev: { diagnostics: false, forced: false }
  })

  r = await call('PUT', '/settings', { notify: { toast: false }, ai: { dailyLimit: 3 }, smtp: { host: 'smtp.example.com', user: 'bot@example.com' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual({ notify: r.json.data.notify, ai: r.json.data.ai, host: r.json.data.smtp.host, port: r.json.data.smtp.port }, { notify: { desktop: true, toast: false, desktopAppId: null }, ai: { dailyLimit: 3, usedToday: 0 }, host: 'smtp.example.com', port: 465 })
  settings.consumeAi()
  assert.equal((await call('GET', '/settings')).json.data.ai.usedToday, 1)
  assertFail(await call('PUT', '/settings', { smtp: { port: 0 } }), 400, 1400, /smtp\.port/)
  assertFail(await call('PUT', '/settings', { ai: { dailyLimit: 'many' } }), 400, 1400, /ai\.dailyLimit/)
  assertFail(await call('PUT', '/settings', '[]'), 400, 1400)
  assertFail(await call('POST', '/settings', {}), 405, 1400)

  // SMTP 密码：只回是否已设置；空串表示清除
  r = await call('PUT', '/settings/smtp-password', { value: 'smtp-pass-123' })
  assert.deepEqual(r.json, { code: 0, msg: 'success', data: { smtpPasswordSet: true } })
  r = await call('GET', '/settings')
  assert.equal(r.json.data.smtpPasswordSet, true)
  assert.equal(r.text.includes('smtp-pass-123'), false, '读取设置时不回密码')
  assertFail(await call('PUT', '/settings/smtp-password', { value: 5 }), 400, 1400, /字符串/)
  assertFail(await call('PUT', '/settings/smtp-password', {}), 400, 1400)
  assertFail(await call('GET', '/settings/smtp-password'), 405, 1400)

  // 测试邮件：用的是设置里的账号与刚填的密码（nodemailer 是桩）
  r = await call('POST', '/settings/smtp-test', { to: 'me@example.com' })
  assert.deepEqual(r.json.data, { ok: true, message: '已发送给 me@example.com' })
  assert.deepEqual(mails[0].options.auth, { user: 'bot@example.com', pass: 'smtp-pass-123' })
  assert.deepEqual({ to: mails[0].mail.to, subject: mails[0].mail.subject }, { to: ['me@example.com'], subject: '魔法卡片测试邮件' })
  r = await call('POST', '/settings/smtp-test', { to: 'not-an-address' })
  assert.equal(r.status, 200, '发不出去是测试的正常结果')
  assert.equal(r.json.data.ok, false)
  assert.match(r.json.data.message, /收件人地址不合法/)
  r = await call('POST', '/settings/smtp-test', {})
  assert.match(r.json.data.message, /缺少收件人/)
  assertFail(await call('POST', '/settings/smtp-test'), 400, 1400, /JSON/)

  r = await call('PUT', '/settings/smtp-password', { value: '' })
  assert.deepEqual(r.json.data, { smtpPasswordSet: false })
  await call('PUT', '/settings', { smtp: { host: '' } })
  r = await call('POST', '/settings/smtp-test', { to: 'me@example.com' })
  assert.deepEqual({ ok: r.json.data.ok, configured: /SMTP 未配置/.test(r.json.data.message) }, { ok: false, configured: true })

  // 测试通知：通知中心 + 系统通知（桩）
  r = await call('POST', '/settings/notify-test')
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.data, { ok: true, message: '已写入通知中心，系统通知已发出', desktop: { ok: true } })
  assert.deepEqual(desktopCalls, [{ title: '测试通知', body: '这是一条来自魔法卡片的测试通知。', appId: null }])
  assert.equal(notify.list().list[0].title, '测试通知')
  await call('PUT', '/settings', { notify: { desktop: false } })
  r = await call('POST', '/settings/notify-test', {})
  assert.match(r.json.data.message, /系统通知没有发出：系统通知已在设置里关闭/)
  assert.equal(desktopCalls.length, 1)
  assertFail(await call('GET', '/settings/notify-test'), 405, 1400)
})

test('routes：没装配动作、授权、密钥、通知、设置等模块时，对应接口如实报 503', async () => {
  const { call } = setup()
  const id = (await call('POST', '/cards', sample())).json.data.card.id
  assertFail(await call('POST', `/cards/${id}/click`), 503, 1503, /动作功能未启用/)
  assertFail(await call('POST', `/cards/${id}/actions/run`, { where: 'onClick' }), 503, 1503)
  assertFail(await call('GET', `/cards/${id}/runs`), 503, 1503, /运行记录未启用/)
  assertFail(await call('GET', '/authz'), 503, 1503, /授权功能未启用/)
  assertFail(await call('GET', '/notifications'), 503, 1503, /通知中心未启用/)
  assertFail(await call('POST', '/notifications/read', { all: true }), 503, 1503)
  assertFail(await call('GET', '/settings'), 503, 1503, /设置功能未启用/)
  assertFail(await call('PUT', '/settings/smtp-password', { value: 'x' }), 503, 1503, /密钥功能未启用/)
  assertFail(await call('POST', '/settings/smtp-test', { to: 'a@b.com' }), 503, 1503, /邮件功能未启用/)
  assertFail(await call('POST', '/settings/notify-test'), 503, 1503)
  assertFail(await call('POST', `/cards/${id}/authorize`, { fingerprints: 'all' }), 400, 1400, /授权功能未启用/)
  assertFail(await call('PUT', `/cards/${id}/secrets/token`, { value: 'x' }), 400, 1400, /密钥功能未启用/)
})

test('host 入口：装配动作、规则、授权、密钥、通知——规则触发的通知经 WebSocket 推给没上报可见的页面，状态文件在卸载时落盘', async () => {
  const home = tmpDir()
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  const upgrades = new Map()
  const ctx = fakeCtx()
  ctx.webServer.registerUpgrade = route => { upgrades.set(route.path, route); return () => upgrades.delete(route.path) }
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
    const deadline = Date.now() + 5000
    while (!upgrades.has(WS_PATH) && Date.now() < deadline) await delay(10)
    const paths = resolvePaths()
    const applied = fs.readFileSync(paths.devLogFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(item => item.event === 'host.apply')
    assert.deepEqual(applied.data.secrets, { backend: 'file', buckets: 0 }, '宿主没有 credentials 服务时用文件后端，并记在日志里')
    assert.deepEqual(applied.data.authz, { cards: 0, grants: 0 })
    assert.equal(applied.data.services.credentials, false)

    // 连上但不上报可见（相当于看板没打开，只有侧栏角标）
    ws = new WebSocket(`ws://${origin}${WS_PATH}`)
    const messages = []
    ws.on('message', raw => messages.push(JSON.parse(raw.toString('utf8'))))
    ws.on('error', () => {})
    const waitFor = async (predicate, label) => {
      const until = Date.now() + 5000
      for (;;) {
        const hit = messages.find(predicate)
        if (hit) return hit
        if (Date.now() > until) throw new Error(`等待${label}超时：${JSON.stringify(messages)}`)
        await delay(5)
      }
    }
    await waitFor(message => message.type === 'hello', ' hello')

    const made = (await api('POST', '/cards', sample({
      title: '到手价',
      params: { schema: [{ key: 'token', type: 'secret' }], values: {} },
      sources: [
        { id: 'main', type: 'static', config: { value: { price: 12 } } },
        { id: 'cmd', type: 'command', config: { command: 'node -e "process.stdout.write(\'ok\')"', timeoutMs: 20000 } }
      ],
      rules: [{ id: 'low', when: { field: 'main.price', op: 'lt', value: 100 }, actions: [{ type: 'notify', title: '降到 ¥{{main.price}}' }, { type: 'command', command: 'shutdown /s /t 0' }], cooldownMin: 600 }]
    }))).data
    const id = made.card.id
    assert.deepEqual(made.runtime.pendingAuth.map(item => item.where), ['sources.cmd', 'rules.low.actions.1'])

    // 建卡时 static 数据源当场出结果 → 规则求值 → 通知
    const pushed = await waitFor(message => message.type === 'notify.new', '通知推送')
    assert.deepEqual({ title: pushed.item.title, cardId: pushed.item.cardId, cardTitle: pushed.item.cardTitle, level: pushed.item.level, read: pushed.item.read, unread: pushed.unread }, { title: '降到 ¥12', cardId: id, cardTitle: '到手价', level: 'info', read: false, unread: 1 })
    assert.equal(messages.some(message => message.type === 'card.data'), false, '没上报可见的页面收不到数据推送，但收得到通知')

    let listed = (await api('GET', '/notifications')).data
    assert.deepEqual({ unread: listed.unread, titles: listed.list.map(item => item.title) }, { unread: 1, titles: ['降到 ¥12'] })
    let runs = (await api('GET', `/cards/${id}/runs`)).data.list
    const blocked = runs.find(entry => entry.where === 'rules.low.actions.1')
    assert.deepEqual({ ok: blocked.ok, pending: blocked.pending, type: blocked.type, trigger: blocked.trigger }, { ok: false, pending: true, type: 'command', trigger: 'rule' }, '规则里未授权的命令没有执行')
    assert.deepEqual(runs.find(entry => entry.sourceId === 'cmd').skipped, '待授权')

    // 已读 → notify.state
    assert.deepEqual((await api('POST', '/notifications/read', { all: true })).data, { unread: 0 })
    assert.deepEqual(await waitFor(message => message.type === 'notify.state', '状态推送'), { type: 'notify.state', unread: 0 })

    // 只授权数据源那一条命令：立即执行；页面收到 cards.changed（reason: auth）
    const authorized = (await api('POST', `/cards/${id}/authorize`, { fingerprints: [made.runtime.pendingAuth[0].fingerprint] })).data
    assert.equal(authorized.runtime.data.cmd.text, 'ok')
    assert.deepEqual(authorized.runtime.pendingAuth.map(item => item.where), ['rules.low.actions.1'])
    assert.deepEqual(await waitFor(message => message.type === 'cards.changed' && message.reason === 'auth', '授权变更通知'), { type: 'cards.changed', reason: 'auth', ids: [id] })

    // 密钥：文件后端
    const withSecret = (await api('PUT', `/cards/${id}/secrets/token`, { value: SECRET })).data
    assert.deepEqual(withSecret.runtime.secrets, { token: true })
    assert.deepEqual(await waitFor(message => message.type === 'cards.changed' && message.reason === 'secret', '密钥变更通知'), { type: 'cards.changed', reason: 'secret', ids: [id] })
    assert.deepEqual(JSON.parse(fs.readFileSync(paths.secretsFile, 'utf8')).buckets, { [id]: { token: SECRET } })
    assert.equal((await api('GET', '/settings')).data.platform, process.platform)
    assert.equal((await api('GET', '/authz')).data.list.length, 1)
    assert.equal(JSON.stringify(await api('GET', `/export`)).includes(SECRET), false)

    // 卸载：节流中的状态文件同步落盘
    const closed = new Promise(resolve => ws.on('close', resolve))
    for (const dispose of ctx.effects) dispose()
    await closed
    assert.equal(JSON.parse(fs.readFileSync(paths.notificationsFile, 'utf8')).items.length, 1)
    assert.ok(JSON.parse(fs.readFileSync(paths.runsFile, 'utf8')).cards[id].length >= 3)
    assert.equal(typeof JSON.parse(fs.readFileSync(paths.rulesStateFile, 'utf8')).cards[id].rules.low.lastFiredAt, 'number')
    assert.equal(JSON.parse(fs.readFileSync(paths.authzFile, 'utf8')).cards[id].grants.length, 1)
    for (const file of [paths.notificationsFile, paths.runsFile, paths.rulesStateFile, paths.authzFile, paths.devLogFile]) {
      assert.equal(fs.readFileSync(file, 'utf8').includes(SECRET), false, `${path.basename(file)} 里不该有密钥值`)
    }
    while (!fs.existsSync(paths.cardsFile) && Date.now() < deadline + 5000) await delay(10)

    // 热加载：状态都读得回来——授权仍然有效、规则在冷却中不重复通知、密钥还在
    const again = fakeCtx()
    host.apply(again, {})
    const res = fakeRes()
    await again.routes.get(`prefix ${API_BASE}`).handler(fakeReq('GET', `${API_BASE}/cards`), res)
    const [entry] = res.json().data.list
    assert.deepEqual(entry.runtime.pendingAuth.map(item => item.where), ['rules.low.actions.1'])
    assert.deepEqual(entry.runtime.secrets, { token: true })
    assert.match(entry.runtime.rules.low.lastFiredAt, /^\d{4}-/)
    await delay(50)
    const res2 = fakeRes()
    await again.routes.get(`prefix ${API_BASE}`).handler(fakeReq('GET', `${API_BASE}/notifications`), res2)
    assert.equal(res2.json().data.list.length, 1, '冷却时间内重启不会再通知一次')
    for (const dispose of again.effects) dispose()
    const events = fs.readFileSync(paths.devLogFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(events.some(item => item.event === 'host.apply.failed'), false)
  } finally {
    try { ws?.terminate() } catch {}
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})
