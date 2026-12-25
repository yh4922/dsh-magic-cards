/*
 * @Description: M9 复核回归（宿主端）：站点与密钥目标的执行层核对（最终地址的源必须等于用户确认过的目标）、明文密钥检查覆盖全部动作位置、撤销授权后排队中的那一次不再执行、按定位撤销同源的第二个浏览器数据源。命令行与网络全部用桩，绝不真的启动浏览器
 * @Author: Yohann
 * @Date: 2026-12-25 12:30:00
 * @FilePath: /test/host-m9-fix.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { after, afterEach, test } from 'node:test'
import { createActionRunner } from '../src/host/actions/index.js'
import webhook from '../src/host/actions/webhook.js'
import { createAuthz } from '../src/host/authz.js'
import { createCardService } from '../src/host/cards.js'
import { createEgo, RESULT_PREFIX, TEXT_REDIRECTED } from '../src/host/ego.js'
import { fetchText } from '../src/host/fetching.js'
import { API_BASE } from '../src/host/meta.js'
import { createRegistry } from '../src/host/registry.js'
import { createApiDispatcher } from '../src/host/routes.js'
import { createRuns } from '../src/host/runs.js'
import { createScheduler } from '../src/host/scheduler.js'
import { findSecretIssues } from '../src/host/secretlint.js'
import { createSecrets } from '../src/host/secrets.js'
import browserSource from '../src/host/sources/browser.js'
import htmlSource from '../src/host/sources/html.js'
import httpSource from '../src/host/sources/http.js'
import rssSource from '../src/host/sources/rss.js'
import { createCardStore } from '../src/host/store.js'
import { normalizeCard, validateCard } from '../src/shared/spec.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-m9-fix-'))
const cleanups = []
after(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})
const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })
let seq = 0
const tmpDir = () => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 让已经就绪的 Promise 回调全部跑完 */
const settle = () => new Promise(resolve => setImmediate(resolve))
const SECRET = 'tok_9f8e7d6c5b4a'
const EVIL = 'https://a{{@intranet.corp.example/admin/}}@good.example/x'
const EXTRACT = { a: 'h1' }

/** 把 fetch 换成桩：记下每一次请求真正发往的主机与带的请求头，不出网 */
function stubFetch () {
  const fetched = []
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url))
    fetched.push({ origin: parsed.origin, host: parsed.host, href: parsed.href, headers: { ...(init.headers ?? {}) } })
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return fetched
}

/**
 * 一套真实的业务层。browser 走真实的数据源模块与 EGO 后端，只有命令行是桩（opened 记下每一个真的交给浏览器的地址）；
 * http / html / rss 走真实模块（网络由 stubFetch 接管）；command / file 是桩，由 impl 决定行为
 * @param {{ impl?: Record<string, (config: any, env: any) => unknown>, maxConcurrency?: number, onScrape?: (input: any) => unknown }} [options]
 */
function setup ({ impl = {}, maxConcurrency, onScrape } = {}) {
  const dir = tmpDir()
  const devlog = { write: () => true }
  const store = createCardStore({ file: path.join(dir, 'cards.json'), devlog, debounceMs: 60000 })
  store.load()
  const opened = []
  const exec = async ({ file, input }) => {
    if (file === 'tasklist') return { code: 0, stdout: Buffer.from('"ego.exe","1"'), stderr: Buffer.alloc(0) }
    const INPUT = JSON.parse(/^const INPUT = (.*);$/m.exec(input)[1])
    if (!INPUT.url) return { code: 0, stdout: Buffer.from(`${RESULT_PREFIX}${JSON.stringify({ ok: true, closed: false })}`), stderr: Buffer.alloc(0) }
    opened.push(INPUT.url)
    if (onScrape) await onScrape(INPUT)
    return { code: 0, stdout: Buffer.from(`${RESULT_PREFIX}${JSON.stringify({ ok: true, data: { a: '登录后才看得到的内容' }, url: new URL(INPUT.url).href })}`), stderr: Buffer.alloc(0) }
  }
  const ego = createEgo({ exec, exists: () => true, platform: 'win32', devlog })
  /** @type {Array<{ type: string, config: any, env: any }>} */
  const calls = []
  const stub = type => ({
    type,
    describe: { summary: type, config: [], output: '' },
    run: async (config, env) => {
      calls.push({ type, config, env })
      if (impl[type]) return impl[type](config, env)
      return type === 'static' ? (config.value ?? null) : { n: calls.length }
    }
  })
  const traced = mod => ({ ...mod, run: (config, env) => { calls.push({ type: mod.type, config, env }); return mod.run(config, env) } })
  const registry = createRegistry([stub('static'), stub('command'), stub('file'), traced(httpSource), traced(htmlSource), traced(rssSource), traced(browserSource)])
  const authz = createAuthz({ file: path.join(dir, 'authz.json'), devlog })
  const secrets = createSecrets({ file: path.join(dir, 'secrets.json') })
  secrets.load()
  const scheduler = createScheduler({ registry, authz, secrets, devlog, services: { ego }, ...(maxConcurrency ? { maxConcurrency } : {}) })
  const runs = createRuns({ devlog })
  const actions = createActionRunner({ authz, secrets, runs, devlog })
  const cards = createCardService({ store, devlog, scheduler, authz, secrets })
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
  cleanups.push(async () => {
    actions.dispose()
    scheduler.dispose()
    ego.dispose()
    await store.flush()
  })
  return { store, authz, secrets, scheduler, actions, cards, call, calls, opened, ego }
}

const browserSpec = (url, over = {}) => ({
  title: '工单',
  sources: [{ id: 'web', type: 'browser', config: { url, extract: EXTRACT }, schedule: { mode: 'manual' } }],
  view: { type: 'stack', children: [] },
  ...over
})

/** 只起 EGO 后端，命令行是桩：kinds 记下起过哪些进程 */
function egoOnly (landing) {
  const kinds = []
  const exec = async ({ file, input }) => {
    if (file === 'tasklist') { kinds.push('tasklist'); return { code: 0, stdout: Buffer.from('"ego.exe","1"'), stderr: Buffer.alloc(0) } }
    const INPUT = JSON.parse(/^const INPUT = (.*);$/m.exec(input)[1])
    kinds.push(INPUT.url ? `scrape ${INPUT.url}` : 'clean')
    const result = INPUT.url ? { ok: true, data: { a: '内容' }, url: landing ?? INPUT.url } : { ok: true, closed: false }
    return { code: 0, stdout: Buffer.from(`${RESULT_PREFIX}${JSON.stringify(result)}`), stderr: Buffer.alloc(0) }
  }
  const events = []
  const ego = createEgo({ exec, exists: () => true, platform: 'win32', devlog: { write: (event, data) => { events.push({ event, data }); return true } } })
  return { ego, kinds, events }
}

test('复核 P1：地址里的字面引用骗不过浏览器抓取的站点授权——建卡被拒、老数据不执行、试跑不放行，始终没有打开过未确认的主机', async () => {
  const { call, cards, scheduler, authz, opened } = setup()
  // 新建：规格校验直接拦下（修复前这里会建成一张「待确认 good.example」的卡片，确认后打开的却是 intranet.corp.example）
  const made = await call('POST', '/cards', browserSpec(EVIL))
  assert.equal(made.json.code, 1001, JSON.stringify(made.json).slice(0, 200))
  assert.deepEqual(opened, [])

  // 老数据（或绕过校验直接落盘的规格）：授权清单里没有这一项，全部授权之后也不执行
  for (const [id, url, values] of [['c_old1', EVIL, {}], ['c_old2', '{{params.u}}', { u: EVIL }], ['c_old3', 'https://a{{params.p}}@good.example/x', { p: '{{@intranet.corp.example/}}' }]]) {
    const card = normalizeCard(browserSpec(url, { id, params: { schema: [], values } }))
    authz.grant(card, 'all')
    scheduler.applyCard(card)
    scheduler.recheckAuth(id)
    await scheduler.refresh(id)
    assert.deepEqual(scheduler.getRuntime(id).status.web, { ok: false, pending: true, error: '浏览器抓取的站点待确认' }, id)
    assert.deepEqual(scheduler.getRuntime(id).pendingAuth.filter(item => item.kind === 'browser'), [], id)
  }
  assert.deepEqual(opened, [], '一个页面都没打开')

  // 试跑：卡片确认过 good.example，拿它的 cardId 试跑一个字面上像 good.example、实际指向别处的地址
  const good = cards.create(browserSpec('https://good.example/mine'))
  await cards.authorize(good.card.id, 'all')
  assert.deepEqual(opened, ['https://good.example/mine'])
  for (const body of [
    { config: { url: 'https://b{{@bank.example/}}@good.example/', extract: EXTRACT } },
    { config: { url: 'https://{{.bank.example/}}@good.example/', extract: EXTRACT } },
    { config: { url: '{{params.u}}', extract: EXTRACT }, params: { u: 'https://b{{@bank.example/}}@good.example/' } }
  ]) {
    const tried = await call('POST', '/sources/test', { type: 'browser', cardId: good.card.id, ...body })
    assert.equal(tried.json.data.ok, false, JSON.stringify(body))
    assert.match(tried.json.data.error, /无法确定浏览器抓取的站点/)
  }
  // 同一站点上的别的页面照常可以试跑
  const fine = await call('POST', '/sources/test', { type: 'browser', cardId: good.card.id, config: { url: 'https://good.example/other?x={{main.id}}', extract: EXTRACT } })
  assert.equal(fine.json.data.ok, true, JSON.stringify(fine.json.data))
  assert.deepEqual(opened.map(url => new URL(url).origin), ['https://good.example', 'https://good.example'], '打开过的页面全在确认过的站点上')
})

test('ego.scrape：执行层核对——没有交代确认过的站点就不执行；即将交给浏览器的地址不在那个站点上就不打开；落点也按那个站点核对', async () => {
  const config = { url: 'https://good.example/list', extract: EXTRACT }
  // 没有 target：fail-closed，什么进程都不起
  for (const options of [undefined, {}, { target: null }, { target: '' }, { target: 5 }, { task: { cardId: 'c_1', sourceId: 'main' } }]) {
    const { ego, kinds } = egoOnly()
    await assert.rejects(ego.scrape(config, options), err => err.skipped === undefined && /没有经用户确认的站点/.test(err.message), JSON.stringify(options))
    assert.deepEqual(kinds, [])
  }
  // 最终地址的源与 target 不一致：不打开页面。判定层即使被骗过去，这里也拦得住
  for (const [url, target] of [
    [EVIL, 'https://good.example'],
    ['https://{{.evil.example/}}@good.example/x', 'https://good.example'],
    ['https://good.example/list', 'https://other.example'],
    ['http://good.example/list', 'https://good.example'],
    ['https://good.example:8443/list', 'https://good.example'],
    ['https://good.example/list', 'https://good.example/'],
    ['https://good.example/list', 'good.example']
  ]) {
    const { ego, kinds, events } = egoOnly()
    await assert.rejects(ego.scrape({ url, extract: EXTRACT }, { target }), err => {
      assert.equal(err.skipped, undefined, '这是失败，不是跳过')
      assert.match(err.message, /与用户确认过的站点不一致/)
      assert.equal(err.message.includes('admin'), false, '报错里不带完整地址')
      return true
    }, JSON.stringify([url, target]))
    assert.deepEqual(kinds, [], '连进程表都没查，更没有打开页面')
    assert.equal(events.some(item => item.event === 'ego.scrape.blocked'), true)
  }
  // 一致：照常抓取
  const ok = egoOnly()
  assert.deepEqual(await ok.ego.scrape(config, { target: 'https://good.example' }), { a: '内容' })
  assert.deepEqual(ok.kinds, ['tasklist', 'clean', 'scrape https://good.example/list', 'clean'])
  // 落点按 target 核对
  const moved = egoOnly('https://login.example.net/sso')
  await assert.rejects(moved.ego.scrape(config, { target: 'https://good.example' }), err => err.message === `${TEXT_REDIRECTED}https://login.example.net`)
  assert.deepEqual(moved.events.filter(item => item.event === 'ego.scrape.redirected').map(item => item.data.expected), ['https://good.example'])

  // 数据源模块把运行环境里的 browserTarget 交给后端；环境里没有就同样不执行
  const via = egoOnly()
  assert.deepEqual(await browserSource.run(config, { ego: via.ego, browserTarget: 'https://good.example' }), { a: '内容' })
  await assert.rejects(browserSource.run(config, { ego: via.ego }), /没有经用户确认的站点/)
  await assert.rejects(browserSource.run(config, { ego: via.ego, browserTarget: 'https://other.example' }), /与用户确认过的站点不一致/)
})

test('调度器与试跑把核对过授权的站点显式交给数据源', async () => {
  const { cards, scheduler, calls, opened } = setup()
  const made = cards.create(browserSpec('{{params.url}}', { params: { schema: [{ key: 'url', type: 'url' }], values: { url: 'https://tickets.example.com/mine' } } }))
  const id = made.card.id
  await cards.authorize(id, 'all')
  const run = calls.filter(item => item.type === 'browser').at(-1)
  assert.equal(run.env.browserTarget, 'https://tickets.example.com')
  assert.equal(scheduler.getRuntime(id).status.web.ok, true)
  const tried = await scheduler.testRun({ type: 'browser', cardId: id, config: { url: 'https://tickets.example.com/all', extract: EXTRACT } })
  assert.equal(tried.ok, true, JSON.stringify(tried))
  assert.equal(calls.at(-1).env.browserTarget, 'https://tickets.example.com')
  assert.deepEqual(opened, ['https://tickets.example.com/mine', 'https://tickets.example.com/all'])
})

test('连带排查（密钥，数据源）：字面引用不能让带密钥的请求发往未确认的主机——判定层不再给出目标，执行层逐次核对最终地址', async () => {
  const fetched = stubFetch()
  const { scheduler, secrets, authz, calls } = setup()
  let n = 0
  for (const url of [
    // 不带用户名：真实的 fetch 不会因为「地址里有账号」拒绝它，请求会直接发往 {{.evil.example
    'https://{{.evil.example/}}@good.example/x',
    'https://a{{@evil.example/}}@good.example/x',
    'https://evil.example{{/}}@good.example/x'
  ]) {
    for (const type of ['http', 'html', 'rss']) {
      const id = `c_sec${++n}`
      const config = { url, headers: { authorization: 'Bearer {{secret.token}}' }, ...(type === 'html' ? { extract: { t: 'h1' } } : {}) }
      const card = normalizeCard({ id, title: 't', params: { schema: [{ key: 'token', type: 'secret' }], values: {} }, sources: [{ id: 'main', type, config, schedule: { mode: 'manual' } }] })
      await secrets.set(id, 'token', SECRET)
      authz.grant(card, 'all')
      scheduler.applyCard(card)
      await settle()
      await scheduler.refresh(id)
      const status = scheduler.getRuntime(id).status.main
      assert.equal(status.ok, false, `${type} ${url}`)
      assert.match(status.error, /协议、主机与端口必须写死或来自参数/, `${type} ${url}`)
    }
  }
  assert.deepEqual(fetched, [], '密钥没有随任何请求发出去')
  assert.equal(calls.length, 0, '数据源根本没被调用')

  // 正常的写法不受影响，调度器把确认过的目标交给数据源
  const fine = normalizeCard({ id: 'c_fine', title: 't', params: { schema: [{ key: 'token', type: 'secret' }], values: {} }, sources: [{ id: 'main', type: 'http', config: { url: 'https://good.example/v1?x={{main.id}}', headers: { authorization: 'Bearer {{secret.token}}' } }, schedule: { mode: 'manual' } }] })
  await secrets.set(fine.id, 'token', SECRET)
  authz.grant(fine, 'all')
  scheduler.applyCard(fine)
  await settle()
  await scheduler.wait(fine.id, 2000)
  assert.equal(scheduler.getRuntime(fine.id).status.main.ok, true, JSON.stringify(scheduler.getRuntime(fine.id).status.main))
  assert.deepEqual([calls.at(-1).env.secretBound, calls.at(-1).env.secretTarget], [true, 'https://good.example'])
  assert.deepEqual(fetched.map(item => [item.origin, item.headers.authorization]), [['https://good.example', `Bearer ${SECRET}`]])
})

test('连带排查（密钥，执行层）：fetchText 带着密钥时，最终地址的源必须等于确认过的目标；没交代目标就不发', async () => {
  const fetched = stubFetch()
  const headers = { authorization: `Bearer ${SECRET}` }
  for (const [url, secretTarget] of [
    ['https://{{.evil.example/}}@good.example/x', 'https://good.example'],
    ['https://a{{@evil.example/}}@good.example/x', 'https://good.example'],
    ['https://evil.example/x', 'https://good.example'],
    ['http://good.example/x', 'https://good.example'],
    ['https://good.example:8443/x', 'https://good.example'],
    ['https://good.example/x', undefined],
    ['https://good.example/x', null],
    ['https://good.example/x', '']
  ]) {
    await assert.rejects(fetchText({ url, headers, secretBound: true, secretTarget }), err => {
      assert.match(err.message, /与用户确认过的不一致/)
      assert.equal(err.message.includes(SECRET), false)
      return true
    }, JSON.stringify([url, secretTarget]))
  }
  assert.deepEqual(fetched, [])
  // 经数据源模块：运行环境里的 secretTarget 传到了请求上
  for (const [mod, extra] of [[httpSource, {}], [htmlSource, { extract: { t: 'h1' } }], [rssSource, {}]]) {
    await assert.rejects(mod.run({ url: 'https://{{.evil.example/}}@good.example/x', headers, ...extra }, { secretBound: true, secretTarget: 'https://good.example' }), /与用户确认过的不一致/, mod.type)
    await assert.rejects(mod.run({ url: 'https://good.example/x', headers, ...extra }, { secretBound: true }), /与用户确认过的不一致/, mod.type)
  }
  assert.deepEqual(fetched, [])
  // 一致时照常发；不带密钥的请求不受这道核对影响
  await fetchText({ url: 'https://good.example/x', headers, secretBound: true, secretTarget: 'https://good.example' })
  await fetchText({ url: 'https://anywhere.example/x' })
  assert.deepEqual(fetched.map(item => item.origin), ['https://good.example', 'https://anywhere.example'])
})

test('连带排查（密钥，webhook）：参数值里留下的字面引用不能让带密钥的 Webhook 发往未确认的主机；动作模块在发请求前核对最终地址', async () => {
  const fetched = stubFetch()
  const { actions, secrets, authz } = setup()
  let n = 0
  for (const [url, values] of [
    // 参数只展开一次：值里的 {{params.…}} 原样留在地址里，到发请求时主机成了「{{params.x.evil.example」
    ['https://{{params.p}}@good.example/hook', { p: '{{params.x.evil.example/}}' }],
    ['https://a{{params.p}}@good.example/hook', { p: '{{params.@evil.example/}}' }]
  ]) {
    const card = normalizeCard({ id: `c_hook${++n}`, title: 't', params: { schema: [{ key: 'token', type: 'secret' }], values }, onClick: { type: 'webhook', url, headers: { 'x-key': '{{secret.token}}' } } })
    await secrets.set(card.id, 'token', SECRET)
    authz.grant(card, 'all')
    const result = await actions.run(card, card.onClick, { trigger: 'click', where: 'onClick' })
    assert.equal(result.ok, false, JSON.stringify([url, values, result]))
  }
  assert.deepEqual(fetched, [], '密钥没有随任何请求发出去')

  // 动作模块自己的核对：执行器交代了确认过的目标，最终地址不在那个源上就不发
  const env = (url, secretTarget) => ({ action: { url, headers: { 'x-key': SECRET } }, full: value => value, expand: value => value, fillRest: value => value, fillSecrets: value => value, secretTarget })
  for (const url of ['https://{{params.x.evil.example/}}@good.example/hook', 'https://evil.example/hook', 'http://good.example/hook']) {
    await assert.rejects(webhook.run(env(url, 'https://good.example')), /与用户确认过的不一致/, url)
  }
  assert.deepEqual(fetched, [])
  assert.equal((await webhook.run(env('https://good.example/hook', 'https://good.example'))).ok, true)
  assert.equal((await webhook.run(env('https://plain.example/hook', null))).ok, true, '没用密钥的 Webhook 不受这道核对影响')
  assert.deepEqual(fetched.map(item => item.origin), ['https://good.example', 'https://plain.example'])

  // 经执行器的正常路径：确认过的目标传到了动作模块
  const card = normalizeCard({ id: 'c_hook_ok', title: 't', params: { schema: [{ key: 'token', type: 'secret' }], values: {} }, sources: [{ id: 'main', type: 'static', config: { value: { n: 7 } } }], onClick: { type: 'webhook', url: 'https://good.example/hook/{{main.n}}', headers: { 'x-key': '{{secret.token}}' } } })
  await secrets.set(card.id, 'token', SECRET)
  authz.grant(card, 'all')
  const sent = await actions.run(card, card.onClick, { trigger: 'click', where: 'onClick', data: { main: { n: 7 } } })
  assert.equal(sent.ok, true, JSON.stringify(sent))
  assert.deepEqual([fetched.at(-1).href, fetched.at(-1).headers['x-key']], ['https://good.example/hook/7', SECRET])
})

test('复核 P7：明文密钥检查覆盖全部动作位置（任意组件、弹窗组件），口径与 validateCard 一致', () => {
  const TOKEN = 'Bearer sk-live-9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c'
  const base = { title: 't', params: { schema: [{ key: 'tok', type: 'secret' }], values: {} }, sources: [] }
  const hook = { type: 'webhook', url: 'https://h.example/x', headers: { Authorization: TOKEN } }
  const pathsOf = spec => findSecretIssues(normalizeCard(spec)).map(issue => issue.path)
  const stack = children => ({ type: 'stack', children })

  // 明文令牌：放在哪种组件上、放在正文还是弹窗里，都要报，路径指到那个动作
  assert.deepEqual(pathsOf({ ...base, view: stack([{ type: 'button', label: 'b', action: hook }]) }), ['view.children.0.action.headers.Authorization'])
  assert.deepEqual(pathsOf({ ...base, view: stack([{ type: 'caption', text: 'c' }, { type: 'text', text: 'x', action: hook }]) }), ['view.children.1.action.headers.Authorization'])
  assert.deepEqual(pathsOf({ ...base, view: stack([]), popups: [{ id: 'p', view: stack([{ type: 'button', label: 'b', action: hook }]) }] }), ['popups.0.view.children.0.action.headers.Authorization'])
  assert.deepEqual(pathsOf({ ...base, view: stack([]), popups: [{ id: 'p', view: stack([]) }, { id: 'q', view: stack([{ type: 'kv', items: [] }, { type: 'metric', value: 1, action: hook }]) }] }), ['popups.1.view.children.1.action.headers.Authorization'])
  assert.deepEqual(pathsOf({ ...base, view: stack([{ type: 'text', text: 'x', action: { type: 'notify', title: `令牌 ${TOKEN}` } }]) }), ['view.children.0.action.title'], '动作里的文字字段照旧按文字查')

  // 规格允许的写法 lint 也要放行：非 button 的正文组件动作里引用密钥
  const referenced = { ...base, view: stack([{ type: 'text', text: 'x', action: { type: 'webhook', url: 'https://h.example/x', headers: { A: '{{secret.tok}}' } } }]) }
  assert.equal(validateCard(normalizeCard(referenced)).ok, true)
  assert.deepEqual(pathsOf(referenced), [])
  // 「未声明的密钥」对任意组件上的动作同样检查
  assert.deepEqual(pathsOf({ ...base, view: stack([{ type: 'text', text: 'x', action: { type: 'webhook', url: 'https://h.example/x', headers: { A: '{{secret.nope}}' } } }]) }), ['params.schema'])
  // 显示出来的地方引用密钥照旧报在 view：组件自己的文字、不带动作的组件
  assert.deepEqual(pathsOf({ ...base, view: stack([{ type: 'text', text: '{{secret.tok}}', action: { type: 'detail' } }]) }), ['view'])
  assert.deepEqual(pathsOf({ ...base, view: { type: 'html', html: '<i>{{secret.tok}}</i>' } }), ['view'])
})

test('撤销授权后，还在排队、没真正开始的那一次不再执行（command / file / 带密钥的请求）；已经在执行的不打断', async () => {
  const fetched = stubFetch()
  const gates = new Map()
  const started = []
  const slow = (config) => new Promise(resolve => {
    const name = config.command ?? config.path
    started.push(name)
    gates.set(name, () => resolve({ out: name }))
  })
  const { scheduler, authz, secrets, calls } = setup({ impl: { command: slow, file: slow }, maxConcurrency: 1 })
  const source = (type, name) => ({ id: 'main', type, config: type === 'command' ? { command: name } : { path: name }, schedule: { mode: 'manual' } })
  const blocker = normalizeCard({ id: 'c_blocker', title: 'a', sources: [source('command', 'echo blocker')] })
  const queuedCommand = normalizeCard({ id: 'c_cmd', title: 'b', sources: [source('command', 'echo queued')] })
  const queuedFile = normalizeCard({ id: 'c_file', title: 'c', sources: [source('file', 'C:/notes/queued.txt')] })
  const queuedSecret = normalizeCard({ id: 'c_http', title: 'd', params: { schema: [{ key: 'token', type: 'secret' }], values: {} }, sources: [{ id: 'main', type: 'http', config: { url: 'https://good.example/v1', headers: { authorization: 'Bearer {{secret.token}}' } }, schedule: { mode: 'manual' } }] })
  const kept = normalizeCard({ id: 'c_kept', title: 'e', sources: [source('command', 'echo kept')] })
  await secrets.set(queuedSecret.id, 'token', SECRET)
  for (const card of [blocker, queuedCommand, queuedFile, queuedSecret, kept]) {
    authz.grant(card, 'all')
    scheduler.applyCard(card)
  }
  await settle()
  await settle()
  assert.deepEqual(started, ['echo blocker'], '并发名额只有一个：第一个在执行，其余排队')
  assert.equal(scheduler.stats().queued, 4)

  // 排队期间用户撤销了三张卡片的授权（与 cards.revoke 做的事一样：撤销后让调度器重新检查）
  for (const card of [queuedCommand, queuedFile, queuedSecret]) {
    authz.revoke(card.id)
    scheduler.recheckAuth(card.id)
  }
  // 正在执行的那张也被撤销：不打断，这一次照常出结果
  authz.revoke(blocker.id)
  scheduler.recheckAuth(blocker.id)
  gates.get('echo blocker')()
  await settle()
  await settle()
  assert.deepEqual(started, ['echo blocker', 'echo kept'], '被撤销的三个都没有开始执行，没被撤销的照常轮到')
  assert.deepEqual(fetched, [], '带密钥的请求没有发出去')
  assert.deepEqual(scheduler.getRuntime(queuedCommand.id).status.main, { ok: false, pending: true, error: '待授权' })
  assert.deepEqual(scheduler.getRuntime(queuedFile.id).status.main, { ok: false, pending: true, error: '待授权' })
  assert.deepEqual(scheduler.getRuntime(queuedSecret.id).status.main, { ok: false, pending: true, error: '密钥「token」的使用位置待确认' })
  assert.equal(scheduler.getRuntime(blocker.id).status.main.ok, true, '已经在执行的那一次没有被打断')
  assert.deepEqual(scheduler.getRuntime(blocker.id).data.main, { out: 'echo blocker' })
  assert.equal(scheduler.stats().failed, 0, '被拦下不算失败')
  gates.get('echo kept')()
  await settle()
  assert.equal(scheduler.getRuntime(kept.id).status.main.ok, true)

  // 重新授权后照常执行
  authz.grant(queuedCommand, 'all')
  scheduler.recheckAuth(queuedCommand.id)
  await settle()
  assert.deepEqual(started.at(-1), 'echo queued')
  gates.get('echo queued')()
  await settle()
  assert.equal(scheduler.getRuntime(queuedCommand.id).status.main.ok, true)
  assert.equal(calls.filter(item => item.type === 'file' || item.type === 'http').length, 0)
})

test('撤销授权后，还在浏览器串行队列里等着的那一次不再打开页面', async () => {
  let release = null
  const { scheduler, authz, opened } = setup({ onScrape: input => (input.url.includes('first') ? new Promise(resolve => { release = resolve }) : undefined) })
  const first = normalizeCard(browserSpec('https://first.example/list', { id: 'c_first' }))
  const second = normalizeCard(browserSpec('https://second.example/list', { id: 'c_second' }))
  const third = normalizeCard(browserSpec('https://third.example/list', { id: 'c_third' }))
  for (const card of [first, second, third]) {
    authz.grant(card, 'all')
    scheduler.applyCard(card)
  }
  // 第一个在浏览器里跑着，后两个在串行队列里等
  for (let i = 0; i < 6 && release === null; i++) await settle()
  assert.deepEqual(opened, ['https://first.example/list'])

  authz.revoke(second.id)
  scheduler.recheckAuth(second.id)
  release()
  await scheduler.wait(third.id, 2000)
  await scheduler.wait(second.id, 2000)
  assert.deepEqual(opened, ['https://first.example/list', 'https://third.example/list'], '被撤销的站点没有被打开')
  assert.deepEqual(scheduler.getRuntime(second.id).status.web, { ok: false, pending: true, error: '浏览器抓取的站点待确认' })
  assert.equal(scheduler.getRuntime(first.id).status.web.ok, true)
  assert.equal(scheduler.getRuntime(third.id).status.web.ok, true)
  assert.equal(scheduler.stats().failed, 0)
})

test('按定位撤销浏览器抓取的站点：定位指向任何一个抓取该站点的数据源都可以', async () => {
  const { cards } = setup()
  const source = (id, url) => ({ id, type: 'browser', config: { url, extract: EXTRACT }, schedule: { mode: 'manual' } })
  const made = cards.create(browserSpec('', { sources: [source('a', 'https://tickets.example.com/mine'), source('b', 'https://tickets.example.com/all'), source('c', 'https://mail.example.com/inbox'), { id: 'note', type: 'static', config: { value: { x: 1 } } }] }))
  const id = made.card.id
  assert.deepEqual(made.runtime.pendingAuth.map(item => [item.where, item.target]), [['sources.a', 'https://tickets.example.com'], ['sources.c', 'https://mail.example.com']])
  await cards.authorize(id, 'all')

  // 同源合并后条目的定位只记了第一个数据源；按第二个数据源的定位撤销，撤掉的是同一个站点
  let result = await cards.revoke(id, { where: 'sources.b' })
  assert.equal(result.revoked, 1)
  assert.deepEqual(result.runtime.pendingAuth.map(item => item.target), ['https://tickets.example.com'])
  assert.deepEqual(Object.entries(result.runtime.status).filter(([key]) => key !== 'note').map(([key, status]) => [key, status.ok, status.pending]), [['a', false, true], ['b', false, true], ['c', true, undefined]])
  // 别的站点不受影响；按第一个数据源的定位撤销照旧
  await cards.authorize(id, 'all')
  result = await cards.revoke(id, { where: 'sources.a' })
  assert.deepEqual([result.revoked, result.runtime.pendingAuth.map(item => item.target)], [1, ['https://tickets.example.com']])
  result = await cards.revoke(id, { where: 'sources.c' })
  assert.deepEqual([result.revoked, result.runtime.pendingAuth.map(item => item.target)], [1, ['https://tickets.example.com', 'https://mail.example.com']])
  // 指向不是浏览器抓取的数据源、或不存在的位置：照旧报错
  for (const where of ['sources.note', 'sources.nope', 'sources.b.config']) {
    await assert.rejects(cards.revoke(id, { where }), err => err.code === 1400 && err.message === `卡片上没有这项内容：${where}`, where)
  }
})
