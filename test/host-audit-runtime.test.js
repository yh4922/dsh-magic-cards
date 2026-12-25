/*
 * @Description: 审计修复（运行时）的回归测试：抓取的重定向策略、system 磁盘路径只认本机、卸载后旧实例不再写状态文件、时钟回拨后调度自愈、手动刷新的节流、删除后撤销保留趋势数据、提取规则的规模上限、开发日志不记查询串（HTTP 都是本地回环的临时服务）
 * @Author: Yohann
 * @Date: 2026-12-24 22:40:00
 * @FilePath: /test/host-audit-runtime.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { after, test } from 'node:test'
import { createActionRunner } from '../src/host/actions/index.js'
import { createAuthz } from '../src/host/authz.js'
import { createCardService } from '../src/host/cards.js'
import { createEngine } from '../src/host/engine.js'
import { fetchText, MAX_REDIRECTS } from '../src/host/fetching.js'
import { createHistory } from '../src/host/history.js'
import { createCardHooks } from '../src/host/hooks.js'
import { createJsonFile } from '../src/host/jsonfile.js'
import { createNotifyCenter } from '../src/host/notify.js'
import { createRegistry } from '../src/host/registry.js'
import { createApiDispatcher } from '../src/host/routes.js'
import { createRuns } from '../src/host/runs.js'
import { CLOCK_BACK_MS, createScheduler, MANUAL_THROTTLE_BY_TYPE, MANUAL_THROTTLE_MS, MAX_SLEEP_MS } from '../src/host/scheduler.js'
import { createSessionProjects } from '../src/host/sessionmap.js'
import { createSettings } from '../src/host/settings.js'
import { isLocalDiskPath } from '../src/host/sources/system.js'
import { createCardStore } from '../src/host/store.js'
import { DISK_PATHS_MAX } from '../src/shared/limits.js'
import { normalizeCard } from '../src/shared/spec.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-audit-runtime-'))
const cleanups = []
after(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})
let seq = 0
const tmpDir = () => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const settle = () => new Promise(resolve => setImmediate(resolve))

/** 起一个本地 HTTP 服务，记下收到的请求；respond 决定怎么回 */
async function localServer (respond) {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const entry = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') }
      requests.push(entry)
      respond(req, res, entry)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  })
  return { requests, origin: `http://127.0.0.1:${server.address().port}` }
}

const redirect = (res, status, location) => { res.writeHead(status, { location }); res.end() }
const reply = (res, text = 'ok') => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(text) }

test('fetchText：手动跟随重定向——同源保留请求头，跨源去掉自定义请求头与请求体并降为 GET，带密钥的请求不跨源', async () => {
  const other = await localServer((req, res) => reply(res, 'other-site'))
  const main = await localServer((req, res) => {
    if (req.url === '/same') return redirect(res, 302, '/landed?x=1')
    if (req.url === '/cross') return redirect(res, 307, `${other.origin}/collect`)
    if (req.url === '/see-other') return redirect(res, 303, '/landed')
    if (req.url === '/keep') return redirect(res, 307, '/landed')
    if (req.url.startsWith('/loop')) return redirect(res, 302, `/loop${Number(req.url.slice(5) || 0) + 1}`)
    if (req.url === '/to-file') return redirect(res, 302, 'file:///etc/passwd')
    if (req.url === '/to-js') return redirect(res, 302, 'javascript:alert(1)')
    if (req.url === '/hops') return redirect(res, 301, '/same')
    reply(res, `landed ${req.method}`)
  })
  const headers = { authorization: 'Bearer tok_123456', 'x-custom': 'v', cookie: 'sid=1' }

  // 同源：照常跟随，请求头还在
  let result = await fetchText({ url: `${main.origin}/same`, headers })
  assert.deepEqual([result.status, result.text, result.url], [200, 'landed GET', `${main.origin}/landed?x=1`])
  assert.deepEqual([main.requests.at(-1).url, main.requests.at(-1).headers.authorization, main.requests.at(-1).headers['x-custom']], ['/landed?x=1', 'Bearer tok_123456', 'v'])
  result = await fetchText({ url: `${main.origin}/hops`, headers })
  assert.equal(result.text, 'landed GET', '多跳也行')

  // 跨源：自定义请求头、请求体一样都不带过去，方法降为 GET
  result = await fetchText({ url: `${main.origin}/cross`, method: 'POST', headers, body: { secret: 'payload' } })
  assert.deepEqual([result.text, result.url], ['other-site', `${other.origin}/collect`])
  assert.equal(other.requests.length, 1)
  const leaked = other.requests[0]
  assert.deepEqual([leaked.method, leaked.body], ['GET', ''])
  for (const name of ['authorization', 'x-custom', 'cookie', 'content-type']) assert.equal(leaked.headers[name], undefined, `${name} 没有被带到另一个站点`)
  assert.match(leaked.headers['user-agent'], /DSH-Magic-Cards/, '只剩默认请求头')

  // 请求里用到了密钥：遇到跨源重定向直接失败，另一个站点一次都没请求到
  await assert.rejects(fetchText({ url: `${main.origin}/cross`, headers, secretBound: true, secretTarget: main.origin }), err => {
    assert.match(err.message, /带着密钥/)
    assert.match(err.message, /跳转到另一个站点/)
    assert.equal(err.message.includes('tok_123456'), false)
    return true
  })
  assert.equal(other.requests.length, 1)
  // 带密钥的同源重定向不受影响
  result = await fetchText({ url: `${main.origin}/same`, headers, secretBound: true, secretTarget: main.origin })
  assert.equal(main.requests.at(-1).headers.authorization, 'Bearer tok_123456')

  // 同源也按规范降级：303 改 GET、不带请求体；307 原样重发
  result = await fetchText({ url: `${main.origin}/see-other`, method: 'POST', headers, body: 'raw' })
  assert.deepEqual([result.text, main.requests.at(-1).body, main.requests.at(-1).headers['x-custom']], ['landed GET', '', 'v'])
  result = await fetchText({ url: `${main.origin}/keep`, method: 'PUT', headers, body: 'raw' })
  assert.deepEqual([result.text, main.requests.at(-1).body], ['landed PUT', 'raw'])

  // 上限 5 次；只允许跳到 http / https
  assert.equal(MAX_REDIRECTS, 5)
  const before = main.requests.length
  await assert.rejects(fetchText({ url: `${main.origin}/loop0` }), /重定向超过 5 次/)
  assert.equal(main.requests.length - before, 6, '原始请求 + 5 次跟随')
  await assert.rejects(fetchText({ url: `${main.origin}/to-file` }), /http \/ https 以外/)
  await assert.rejects(fetchText({ url: `${main.origin}/to-js` }), /http \/ https 以外/)

  // 经数据源：调度器给的 secretBound 与 secretTarget（用户确认过的源）传到了请求上
  const registry = createRegistry()
  const bound = { secretBound: true, secretTarget: main.origin }
  await assert.rejects(registry.run('http', { url: `${main.origin}/cross`, headers }, bound), /带着密钥，对方却要跳转到另一个站点/)
  assert.deepEqual(await registry.run('http', { url: `${main.origin}/cross`, headers, as: 'text' }, {}), { status: 200, body: 'other-site' })
  await assert.rejects(registry.run('rss', { url: `${main.origin}/cross` }, bound), /带着密钥，对方却要跳转到另一个站点/)
  await assert.rejects(registry.run('html', { url: `${main.origin}/cross`, extract: { t: 'h1' } }, bound), /带着密钥，对方却要跳转到另一个站点/)
})

test('system：磁盘路径只接受本机磁盘上的绝对路径，UNC 与设备前缀一律拒绝；条数上限 8', async () => {
  assert.equal(DISK_PATHS_MAX, 8)
  for (const bad of ['\\\\evil.example\\share', '\\\\10.0.0.9\\c$', '//evil.example/share', '\\\\?\\C:\\', '\\\\.\\PhysicalDrive0', '\\\\?\\UNC\\evil\\share', 'C:\\\\?\\x', '', null, 5]) {
    assert.equal(isLocalDiskPath(bad, 'win32'), false, String(bad))
    assert.equal(isLocalDiskPath(bad, 'linux'), false, String(bad))
  }
  for (const ok of ['C:\\', 'D:/data', 'c:\\Users\\me']) assert.equal(isLocalDiskPath(ok, 'win32'), true, ok)
  for (const bad of ['C:', 'C:relative', 'relative\\path', '/srv/data', '..\\x']) assert.equal(isLocalDiskPath(bad, 'win32'), false, bad)
  for (const ok of ['/', '/srv/data', '/mnt/c']) assert.equal(isLocalDiskPath(ok, 'linux'), true, ok)
  for (const bad of ['srv/data', './x', 'C:\\']) assert.equal(isLocalDiskPath(bad, 'linux'), false, bad)

  // 经数据源：网络路径不会被 statfs（那会让这台电脑去连那台主机），只回一条错误；本机路径照常
  const local = process.platform === 'win32' ? `${(process.env.SystemDrive || 'C:').slice(0, 2)}\\` : '/'
  const unc = ['\\\\127.0.0.1\\nope', '//127.0.0.1/nope', '\\\\?\\C:\\']
  const registry = createRegistry()
  const data = await registry.run('system', { metrics: ['disk'], paths: [...unc, local, ...Array.from({ length: 10 }, () => local)] }, {})
  assert.equal(data.disk.length, 8, '最多 8 个')
  for (const item of data.disk.slice(0, 3)) assert.deepEqual({ total: item.total, percent: item.percent, error: item.error }, { total: null, percent: null, error: '只支持本机磁盘上的绝对路径' })
  assert.equal(typeof data.disk[3].total, 'number')
  assert.equal(data.disk[3].error, undefined)
})

test('卸载后旧实例不再写状态文件：jsonfile 关闭后 touch / write / flushSync 都不落盘、不置脏、不起定时器', async () => {
  const dir = tmpDir()
  const file = path.join(dir, 'state.json')
  let value = { n: 1 }
  const store = createJsonFile({ file, snapshot: () => value, throttleMs: 20 })
  store.touch()
  assert.equal(store.close(), true, '关闭前把改动写完')
  assert.deepEqual(readJson(file), { n: 1 })
  // 热重载的新实例接手了这个文件
  fs.writeFileSync(file, JSON.stringify({ owner: 'new-instance' }))
  value = { n: 2 }
  store.touch()
  assert.equal(store.write(), false)
  assert.equal(store.write({ forced: true }), false)
  assert.equal(store.flushSync(), true)
  assert.equal(store.close(), true, '可重复调用')
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.deepEqual(readJson(file), { owner: 'new-instance' }, '文件内容不变')
  assert.deepEqual(store.stats(), { writes: 1, pending: false, closed: true })
})

test('卸载后旧实例不再写状态文件：卡片存储、运行记录、授权、通知、设置、规则状态、会话表', async () => {
  const dir = tmpDir()
  const marker = name => { const file = path.join(dir, name); fs.writeFileSync(file, JSON.stringify({ owner: 'new-instance', name })); return file }
  const untouched = (file, label) => assert.equal(readJson(file).owner, 'new-instance', `${label} 被旧实例覆盖了`)

  // 卡片存储：关闭时同步落盘，之后的增删改只停留在内存
  const cardsFile = path.join(dir, 'cards.json')
  const store = createCardStore({ file: cardsFile, debounceMs: 10 })
  store.load()
  store.insert(normalizeCard({ id: 'c_one', title: '一' }))
  assert.equal(store.close(), true)
  assert.deepEqual(readJson(cardsFile).cards.map(card => card.id), ['c_one'])
  marker('cards.json')
  store.insert(normalizeCard({ id: 'c_two', title: '二' }))
  store.remove('c_one')
  assert.equal(store.flushSync(), true)
  assert.equal(await store.flush(), true)
  await new Promise(resolve => setTimeout(resolve, 60))
  untouched(cardsFile, 'cards.json')
  assert.equal(store.stats().pending, false)
  assert.deepEqual(store.list().map(card => card.id), ['c_two'], '内存里的操作本身不报错')

  // 运行记录：审计点名的路径——卸载之后才结束的动作不再记
  const runsFile = path.join(dir, 'runs.json')
  const runs = createRuns({ file: runsFile })
  runs.load()
  let finishExec
  const runner = createActionRunner({ runs, exec: () => new Promise(resolve => { finishExec = resolve }) })
  const card = normalizeCard({ id: 'c_run', onClick: { type: 'command', command: 'slow.cmd' } })
  const inflight = runner.run(card, card.onClick, { where: 'onClick', bypassAuth: true })
  await settle()
  runner.dispose()
  runs.close()
  marker('runs.json')
  finishExec({ code: 0, stdout: Buffer.from('late'), stderr: Buffer.alloc(0), truncated: false, timedOut: false, aborted: true, ms: 5 })
  await inflight
  runs.recordAction({ cardId: 'c_run', trigger: 'click', where: 'onClick', type: 'command', ok: true, message: 'late' })
  runs.recordSource({ cardId: 'c_run', sourceId: 'main', ok: true, ms: 1 })
  runs.flushSync()
  assert.deepEqual(runs.list('c_run').filter(entry => entry.message !== 'late'), [{ kind: 'source', sourceId: 'main', ok: true, ms: 1, at: runs.list('c_run')[0].at, count: 1 }], '迟到的动作结果没有经执行器记进去')
  untouched(runsFile, 'runs.json')

  // 其余各个状态文件
  const authzFile = path.join(dir, 'authz.json')
  const authz = createAuthz({ file: authzFile })
  authz.load()
  const gated = normalizeCard({ id: 'c_gate', onClick: { type: 'command', command: 'whoami' } })
  authz.close()
  marker('authz.json')
  authz.grant(gated, 'all')
  authz.revoke('c_gate')
  untouched(authzFile, 'authz.json')

  const settingsFile = path.join(dir, 'settings.json')
  const settings = createSettings({ file: settingsFile })
  settings.load()
  settings.close()
  marker('settings.json')
  settings.update({ ai: { dailyLimit: 7 } })
  settings.consumeAi()
  untouched(settingsFile, 'settings.json')

  const notifyFile = path.join(dir, 'notifications.json')
  const notify = createNotifyCenter({ file: notifyFile, settings })
  notify.load()
  notify.close()
  marker('notifications.json')
  notify.push({ title: '迟到的通知' })
  notify.flushSync()
  untouched(notifyFile, 'notifications.json')

  const rulesFile = path.join(dir, 'rules-state.json')
  const ruled = normalizeCard({ id: 'c_rule', sources: [{ id: 'main', type: 'static', config: {} }], rules: [{ id: 'r1', when: { changed: 'main.v' }, actions: [{ type: 'notify', title: 't' }] }] })
  const engine = createEngine({ file: rulesFile, getCard: () => ruled, run: async () => ({ ok: true }) })
  engine.load()
  engine.handleResult({ cardId: 'c_rule', sourceId: 'main', ok: true, data: { v: 1 } })
  engine.dispose()
  assert.ok(readJson(rulesFile).cards.c_rule, '停止时落盘')
  marker('rules-state.json')
  engine.dropCard('c_rule')
  engine.syncCard({ ...ruled, rules: [] })
  engine.flushSync()
  untouched(rulesFile, 'rules-state.json')

  const mapFile = path.join(dir, 'session-projects.json')
  const sessions = createSessionProjects({ file: mapFile })
  sessions.load()
  sessions.set('s_1', 'ws_1')
  sessions.close()
  marker('session-projects.json')
  sessions.set('s_2', 'ws_2')
  untouched(mapFile, 'session-projects.json')
})

/** 假时钟：定时器按经过的时长触发（与真实的 setTimeout 一样不受系统时间影响），now 是可以被拨动的「系统时间」 */
function driftClock (start) {
  let mono = 0
  let offset = start
  let ids = 0
  const timers = new Map()
  return {
    now: () => mono + offset,
    /** 把系统时间拨动 ms（负数为回拨），定时器不受影响 */
    shift (ms) { offset += ms },
    setTimer (fn, ms) {
      const handle = { id: ++ids, at: mono + ms, ms, fn, unref () {} }
      timers.set(handle.id, handle)
      return handle
    },
    clearTimer (handle) { if (handle) timers.delete(handle.id) },
    delays: () => [...timers.values()].map(handle => handle.ms),
    async advance (ms) {
      const end = mono + ms
      await settle()
      for (;;) {
        let next = null
        for (const handle of timers.values()) {
          if (handle.at <= end && (next === null || handle.at < next.at)) next = handle
        }
        if (!next) break
        timers.delete(next.id)
        mono = Math.max(mono, next.at)
        next.fn()
        await settle()
      }
      mono = end
      await settle()
    }
  }
}

// 本地时间的整点：10 秒、1 分钟的整数倍，间隔对齐后的时刻好算
const T0 = new Date(2026, 11, 24, 8, 0, 0, 0).getTime()

/** 一套调度器 + 桩数据源（每次调用记下「系统时间」） */
function schedulerWith ({ impl = {}, history } = {}) {
  const clock = driftClock(T0)
  const calls = []
  const registry = createRegistry(['static', 'http', 'ai', 'browser', 'dsh', 'system'].map(type => ({
    type,
    describe: { summary: type, config: [], output: '' },
    run (config) {
      calls.push({ type, at: clock.now(), config })
      return impl[type] ? impl[type](config) : Promise.resolve({ n: calls.length })
    }
  })))
  const events = []
  const devlog = { write: (event, data) => { events.push({ event, data }) } }
  const authz = createAuthz()
  const scheduler = createScheduler({ registry, history, authz, devlog, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  cleanups.push(() => scheduler.dispose())
  const count = type => calls.filter(call => call.type === type).length
  return { clock, calls, scheduler, count, events, authz }
}

let cardSeq = 0
const cardOf = (sources, over = {}) => normalizeCard({
  id: `c_rt_${++cardSeq}`,
  title: '运行时',
  sources: sources.map((source, index) => ({ id: index === 0 ? 'main' : `s${index}`, config: {}, schedule: { mode: 'interval', every: 10, unit: 's' }, ...source })),
  ...over
})

test('scheduler：系统时钟被回拨后按当前时间重排，不会等到「原来的那个时刻」才恢复', async () => {
  assert.deepEqual([CLOCK_BACK_MS, MAX_SLEEP_MS], [60000, 60000])
  const { clock, scheduler, count, events } = schedulerWith()
  const item = cardOf([{ type: 'http', config: { url: 'https://a.test/' } }])
  scheduler.applyCard(item)
  await clock.advance(30000)
  assert.equal(count('http'), 4, '0、10、20、30 秒各一次')

  // 时间被往回拨了一小时：原先排好的到期时间落在一小时之后
  clock.shift(-3600000)
  await clock.advance(10000)
  assert.equal(count('http'), 5, '下一次唤醒就发现了，立即补一次')
  await clock.advance(30000)
  assert.equal(count('http'), 8, '之后回到每 10 秒一次的节奏，而不是停摆一小时')
  assert.ok(events.some(entry => entry.event === 'scheduler.clock.healed' && entry.data.back === true))
  assert.equal(scheduler.getRuntime(item.id).status.main.ok, true)

  // 回拨不到一分钟（够不上「时钟回拨」的判定）：靠「到期时间比现在 + 两倍间隔还晚」兜住
  const before = count('http')
  clock.shift(-50000)
  await clock.advance(10000)
  assert.equal(count('http'), before + 1)
  await clock.advance(20000)
  assert.equal(count('http'), before + 3)

  // 手动刷新的节流也不会因为「上一次刷新在未来」而一直拦着
  await scheduler.refresh(item.id)
  const manual = count('http')
  clock.shift(-600000)
  const runtime = await scheduler.refresh(item.id)
  assert.equal(count('http'), manual + 1)
  assert.equal(runtime.throttle, undefined)
})

test('scheduler：固定时刻的任务在时钟回拨后重新找「现在之后」最近的时刻；睡眠时长有上限', async () => {
  const { clock, scheduler, count } = schedulerWith()
  // 每天 09:00；现在是 08:00
  const item = cardOf([{ type: 'http', config: { url: 'https://a.test/' }, schedule: { mode: 'times', times: [{ days: 'daily', at: '09:00' }] } }])
  scheduler.applyCard(item)
  await clock.advance(0)
  assert.equal(count('http'), 1, '建好先取一次')
  assert.ok(clock.delays().every(ms => ms <= MAX_SLEEP_MS), `离下一次还有一小时，但最多睡 ${MAX_SLEEP_MS} 毫秒：${clock.delays()}`)

  // 系统时间被拨回两天前的 08:00：下一个 09:00 是一小时后，而不是原来排的那个（两天又一小时后）
  clock.shift(-2 * 86400000)
  await clock.advance(MAX_SLEEP_MS)
  assert.equal(count('http'), 1, '回拨本身不触发固定时刻的任务')
  await clock.advance(3600000)
  assert.equal(count('http'), 2, '到了（新的）09:00 就执行')
})

test('scheduler：时钟自愈不打乱失败退避——退避中的任务不会被提前拉回来', async () => {
  const { clock, scheduler, calls } = schedulerWith({ impl: { http: () => Promise.reject(new Error('boom')) } })
  const item = cardOf([{ type: 'http', config: { url: 'https://a.test/' } }])
  scheduler.applyCard(item)
  await clock.advance(400000)
  const gaps = calls.map((call, index) => (index === 0 ? 0 : call.at - calls[index - 1].at))
  // 退避按 2、4、8、10 倍放大后封顶：间隔一直在变长，没有哪一次被拉回到 10 秒
  assert.deepEqual(gaps.slice(1, 6), [20000, 40000, 80000, 100000, 100000])
  assert.equal(scheduler.getRuntime(item.id).status.main.failures, calls.length)
})

test('scheduler：手动刷新的节流按类型——ai 60 秒、browser 30 秒、其余 2 秒；被节流不算失败，并说明还要等多久', async () => {
  assert.deepEqual([MANUAL_THROTTLE_MS, { ...MANUAL_THROTTLE_BY_TYPE }], [2000, { ai: 60000, browser: 30000 }])
  const { clock, scheduler, count, authz } = schedulerWith()
  const manual = { mode: 'manual' }
  const item = cardOf([
    { id: 'sum', type: 'ai', config: { prompt: '总结' }, schedule: manual },
    { id: 'web', type: 'browser', config: { url: 'https://a.test/', extract: { t: 'h1' } }, schedule: manual },
    { id: 'api', type: 'http', config: { url: 'https://a.test/' }, schedule: manual }
  ])
  // 浏览器抓取的站点要用户确认过才会执行：这里测的是节流，先放行
  authz.grant(item, 'all')
  scheduler.applyCard(item)
  await clock.advance(0)
  assert.deepEqual([count('ai'), count('browser'), count('http')], [1, 1, 1], '建好各取一次')

  let runtime = await scheduler.refresh(item.id)
  assert.deepEqual([count('ai'), count('browser'), count('http')], [2, 2, 2], '第一次手动刷新不受限')
  assert.equal(runtime.throttle, undefined)

  // 3 秒后：http 可以再刷，ai 与 browser 被节流
  await clock.advance(3000)
  runtime = await scheduler.refresh(item.id)
  assert.deepEqual([count('ai'), count('browser'), count('http')], [2, 2, 3])
  assert.deepEqual(runtime.throttle, { retryAfterSec: 57, sources: ['sum', 'web'] }, '取其中最长的等待')
  assert.deepEqual(Object.keys(runtime.status).map(key => runtime.status[key].ok), [true, true, true], '状态不变，不是失败')
  assert.equal(scheduler.stats().failed, 0)

  // 单独刷新：各报各的等待秒数（向上取整）
  runtime = await scheduler.refresh(item.id, 'web')
  assert.deepEqual(runtime.throttle, { retryAfterSec: 27, sources: ['web'] })
  await clock.advance(500)
  runtime = await scheduler.refresh(item.id, 'api')
  assert.deepEqual(runtime.throttle, { retryAfterSec: 2, sources: ['api'] }, '其余类型仍是 2 秒')
  assert.equal(count('http'), 3)

  // browser 满 30 秒放行，ai 还得等
  await clock.advance(26500)
  runtime = await scheduler.refresh(item.id, 'web')
  assert.deepEqual([count('browser'), runtime.throttle], [3, undefined])
  runtime = await scheduler.refresh(item.id, 'sum')
  assert.deepEqual([count('ai'), runtime.throttle], [2, { retryAfterSec: 30, sources: ['sum'] }])
  await clock.advance(29999)
  assert.deepEqual((await scheduler.refresh(item.id, 'sum')).throttle, { retryAfterSec: 1, sources: ['sum'] })
  await clock.advance(1)
  runtime = await scheduler.refresh(item.id, 'sum')
  assert.deepEqual([count('ai'), runtime.throttle], [3, undefined], '满 60 秒放行')
})

test('cards.refresh 与接口：被节流时成功返回，data 里带 throttled、retryAfterSec、throttledSources 与说明', async () => {
  const { clock, scheduler, count } = schedulerWith()
  const dir = tmpDir()
  const store = createCardStore({ file: path.join(dir, 'cards.json'), debounceMs: 60000 })
  store.load()
  cleanups.push(() => store.flush())
  const logs = []
  const devlog = { write: (event, data) => { logs.push({ event, data }); return true } }
  const cards = createCardService({ store, scheduler, devlog })
  const made = cards.create({ title: '摘要', sources: [{ id: 'sum', type: 'ai', config: { prompt: '总结' }, schedule: { mode: 'manual' } }] })
  await clock.advance(0)
  const first = await cards.refresh(made.card.id)
  assert.deepEqual(Object.keys(first), ['runtime'], '没被节流时形态不变')
  await clock.advance(10000)
  const second = await cards.refresh(made.card.id, 'sum')
  assert.deepEqual({ ...second, runtime: undefined }, { runtime: undefined, throttled: true, retryAfterSec: 50, throttledSources: ['sum'], message: '刷新得太频繁，请 50 秒后再试' })
  assert.equal(second.runtime.status.sum.ok, true)
  assert.equal(Object.hasOwn(second.runtime, 'throttle'), false, '运行态本身不多字段')
  assert.equal(count('ai'), 2)

  // 经 HTTP 接口：200、code 0
  const dispatch = createApiDispatcher({ cards, scheduler, devlog })
  const call = async (method, url, body) => {
    const text = body === undefined ? '' : JSON.stringify(body)
    const req = Readable.from(text ? [Buffer.from(text)] : [])
    req.method = method
    req.url = url
    req.headers = body === undefined ? {} : { 'content-type': 'application/json' }
    const res = { status: 0, headersSent: false, text: '' }
    res.writeHead = status => { res.status = status; res.headersSent = true }
    res.end = (out = '') => { res.text = out }
    await dispatch(req, res)
    return { status: res.status, json: JSON.parse(res.text) }
  }
  const viaHttp = await call('POST', `/cards/${made.card.id}/refresh`, { sourceId: 'sum' })
  assert.deepEqual([viaHttp.status, viaHttp.json.code], [200, 0])
  assert.deepEqual({ throttled: viaHttp.json.data.throttled, retryAfterSec: viaHttp.json.data.retryAfterSec, throttledSources: viaHttp.json.data.throttledSources }, { throttled: true, retryAfterSec: 50, throttledSources: ['sum'] })
  assert.equal(typeof viaHttp.json.data.runtime, 'object')

  // 开发日志里的请求地址只留路径，不带查询串
  cards.exportCards = () => { throw new Error('boom') }
  const failed = await call('GET', '/api/dsh-magic-cards/export?ids=c_secret_id&sessionId=s_private#frag')
  assert.equal(failed.status, 500)
  const logged = logs.find(entry => entry.event === 'api.error')
  assert.deepEqual([logged.data.method, logged.data.url], ['GET', '/api/dsh-magic-cards/export'])
  assert.equal(JSON.stringify(logged.data.url).includes('c_secret_id'), false)
})

test('删除后撤销保留趋势数据：历史采样的清理并入宽限期，同 id 重建后还在；过期才清；启动时清孤儿', async () => {
  const dir = tmpDir()
  const history = createHistory({ file: path.join(dir, 'history.json') })
  history.load()
  let price = 10
  const { clock, scheduler } = schedulerWith({ history, impl: { http: () => Promise.resolve({ price: price++ }) } })
  const store = createCardStore({ file: path.join(dir, 'cards.json'), debounceMs: 60000 })
  store.load()
  cleanups.push(() => store.flush())
  const cards = createCardService({ store, scheduler })
  const hooks = createCardHooks({ exists: id => store.has(id), history, graceMs: 40 })
  cards.subscribe(hooks.handleChange)
  cleanups.push(() => hooks.dispose())

  const made = cards.create({ title: '价格', sources: [{ id: 'main', type: 'http', config: { url: 'https://a.test/' }, schedule: { mode: 'interval', every: 10, unit: 's' }, history: { field: 'price' } }] })
  await clock.advance(20000)
  const id = made.card.id
  assert.deepEqual(history.get(id)['main.price'].map(point => point[1]), [10, 11, 12])

  // 删除：宽限期内历史还在；撤销（带原 id 重建）后趋势图不是空的
  cards.remove(id)
  assert.deepEqual(history.get(id)['main.price'].length, 3, '删除当下不清')
  const back = cards.create(made.card)
  assert.equal(hooks.pending(), 0)
  assert.deepEqual(back.runtime.history['main.price'].map(point => point[1]), [10, 11, 12], '撤销回来的卡片带着原来的趋势')
  await new Promise(resolve => setTimeout(resolve, 90))
  await clock.advance(0)
  assert.ok(history.get(id)['main.price'].length >= 3, '宽限期过了也不清：卡片还在')

  // 真删：过了宽限期才清
  cards.remove(id)
  assert.equal(history.get(id)['main.price'].length >= 3, true)
  await new Promise(resolve => setTimeout(resolve, 90))
  assert.deepEqual(history.get(id), {}, '宽限期过后清掉')

  // 孤儿：上次删除后没等到清理就退出了
  history.record('c_ghost', 'main.v', 1)
  assert.deepEqual(history.cardIds(), ['c_ghost'])
  assert.equal(hooks.sweep(), 1)
  assert.deepEqual(history.cardIds(), [])
})

test('html：extract 超过 30 项或选择器超过 300 个字符时在发请求之前就拒绝', async () => {
  const site = await localServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<h1>标题</h1>') })
  const registry = createRegistry()
  const many = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`k${i}`, 'h1']))
  await assert.rejects(registry.run('html', { url: `${site.origin}/`, extract: many }, {}), /extract 最多 30 项/)
  await assert.rejects(registry.run('html', { url: `${site.origin}/`, extract: { t: 'h'.repeat(301) } }, {}), /extract\.t 的选择器超过 300 个字符/)
  await assert.rejects(registry.run('html', { url: `${site.origin}/`, extract: { t: { selector: `h1${', h1'.repeat(100)}` } } }, {}), /选择器超过 300 个字符/)
  assert.equal(site.requests.length, 0, '没有发出请求')
  assert.deepEqual(await registry.run('html', { url: `${site.origin}/`, extract: { t: 'h1' } }, {}), { t: '标题' })
})
