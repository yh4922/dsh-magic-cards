/*
 * @Description: EGO 抓取后端测试（命令行调用全部用桩，绝不真的启动浏览器或 ego-browser）：脚本组装与参数内嵌、输出解析、未运行跳过、找不到命令行、超时后仍清理、串行与队列上限、任务空间命名
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /test/host-ego.test.js
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import {
  buildScript,
  createEgo,
  defaultEgoPath,
  EGO_CLEAN_TIMEOUT_MS,
  EGO_QUEUE_MAX,
  EGO_RUN_TIMEOUT_MS,
  EGO_RUNNING_CACHE_MS,
  normalizeScrapeConfig,
  parseResult,
  RESULT_PREFIX,
  spaceName,
  TEXT_NEED_INSTALL,
  TEXT_NOT_RUNNING,
  TEXT_QUEUE_FULL,
  TEXT_RUNNING_UNKNOWN
} from '../src/host/ego.js'

const EXE = 'C:\\ego\\ego-browser.exe'
const CONFIG = { url: 'https://example.com/list', waitFor: '.item', extract: { title: 'h1', names: { selector: '.item', all: true, limit: 2 }, link: { selector: 'a.more', attr: 'href' } } }

/** 让已经就绪的 Promise 回调全部跑完 */
const settle = () => new Promise(resolve => setImmediate(resolve))

/** 一次进程调用的结果；命令行的全部输出都在标准错误里 */
const outcome = (over = {}) => ({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), truncated: false, timedOut: false, aborted: false, ms: 1, ...over })
const resultLine = value => Buffer.from(`some log\n${RESULT_PREFIX}${JSON.stringify(value)}\n[19 "空间" ready: p1 "标题"]\n`)

/**
 * 一套后端 + 桩。tasklist 的输出由 state.running 决定；ego-browser 的行为由 state.onScript 决定
 * @param {{ running?: boolean | null, found?: boolean, egoPath?: string, onScript?: Function }} [options]
 */
function setup ({ running = true, found = true, egoPath = EXE, onScript, ...rest } = {}) {
  const state = { running, found, egoPath, onScript, t: 1000 }
  /** @type {Array<{ file: string, args: string[], input?: string, timeoutMs: number, signal?: AbortSignal, kind?: string, space?: string }>} */
  const calls = []
  const events = []
  const exec = async options => {
    const call = { ...options }
    if (options.file === 'tasklist') {
      calls.push({ ...call, kind: 'tasklist' })
      if (state.running === null) throw new Error('spawn tasklist ENOENT')
      return outcome({ stdout: Buffer.from(state.running ? '"ego.exe","4242","Console","1","180,000 K"\r\n' : 'INFO: No tasks are running which match the specified criteria.\r\n') })
    }
    const input = JSON.parse(/^const INPUT = (.*);$/m.exec(options.input)[1])
    call.kind = options.input.includes('createTaskSpace') ? 'scrape' : 'clean'
    call.space = input.space
    call.parsed = input
    calls.push(call)
    if (call.kind === 'clean') return state.onClean ? state.onClean(call) : outcome({ stderr: resultLine({ ok: true, closed: false }) })
    return state.onScript ? state.onScript(call) : outcome({ stderr: resultLine({ ok: true, data: { title: '标题', names: ['a', 'b', 'c'], link: '/more' }, url: input.url, title: 't', ms: 5 }) })
  }
  const ego = createEgo({
    settings: { get: () => ({ browser: { egoPath: state.egoPath } }) },
    devlog: { write: (event, data) => { events.push({ event, data }); return true } },
    exec,
    exists: () => state.found,
    now: () => state.t,
    platform: 'win32',
    home: 'C:\\Users\\tester',
    ...rest
  })
  const kinds = () => calls.map(call => call.kind)
  return { ego, calls, events, state, kinds }
}

const rejectsSkip = (promise, message, unavailable) => assert.rejects(promise, err => {
  assert.equal(err.message, message)
  assert.equal(err.skipped, true)
  assert.equal(err.unavailable, unavailable ? true : undefined)
  return true
})

test('ego：默认位置、任务空间命名与配置校验', () => {
  assert.equal(defaultEgoPath({ home: 'C:\\Users\\u', platform: 'win32' }), path.join('C:\\Users\\u', '.local', 'share', 'ego', 'active_version_dir', 'ego-browser.exe'))
  assert.ok(defaultEgoPath({ home: '/home/u', platform: 'linux' }).endsWith('ego-browser'))

  assert.equal(spaceName({ cardId: 'c_abc123', sourceId: 'main' }), 'dsh-magic-cards:c_abc123:main')
  assert.equal(spaceName({ cardId: 'c 1"; drop', sourceId: 'a/b' }), 'dsh-magic-cards:c_1___drop:a_b', '名字里只留安全字符')
  assert.equal(spaceName(undefined), 'dsh-magic-cards:test:probe', '没有归属的执行用固定的名字')
  assert.equal(spaceName({ cardId: 'c_1' }), 'dsh-magic-cards:test:probe')

  const { input, limits } = normalizeScrapeConfig({ ...CONFIG, gotoTimeoutMs: 999999, waitTimeoutMs: '2000', script: 'alert(1)', extract: { ...CONFIG.extract, html: { selector: ' #box ', attr: 'html', evil: 'x' } } })
  assert.deepEqual(input, {
    url: 'https://example.com/list',
    extract: { title: { selector: 'h1' }, names: { selector: '.item', all: true }, link: { selector: 'a.more', attr: 'href' }, html: { selector: '#box', attr: 'html' } },
    gotoTimeoutMs: 30000,
    waitTimeoutMs: 2000,
    waitFor: '.item'
  }, '只留认识的字段：配置里没有任何地方能带进脚本代码')
  assert.deepEqual(limits, { names: 2 })
  assert.deepEqual(normalizeScrapeConfig({ url: 'http://a.cn', extract: { all: { selector: 'li', all: true } } }).limits, { all: 50 })

  for (const [config, pattern] of [
    [null, /配置必须是对象/],
    [{ extract: { a: 'b' } }, /缺少 url/],
    [{ url: 'file:///C:/Windows/win.ini', extract: { a: 'b' } }, /只支持 http/],
    [{ url: 'javascript:alert(1)', extract: { a: 'b' } }, /只支持 http/],
    [{ url: 'https://a.cn' }, /缺少 extract/],
    [{ url: 'https://a.cn', extract: {} }, /至少要有一项/],
    [{ url: 'https://a.cn', extract: { a: 5 } }, /extract\.a/],
    [{ url: 'https://a.cn', extract: { a: { selector: '' } } }, /缺少 selector/],
    [{ url: 'https://a.cn', extract: { a: { selector: 'x', attr: 5 } } }, /attr/],
    [{ url: 'https://a.cn', extract: { a: 'b' }, waitFor: 7 }, /waitFor/],
    [{ url: 'https://a.cn', extract: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, 'p'])) }, /最多 50 项/]
  ]) assert.throws(() => normalizeScrapeConfig(config), pattern, JSON.stringify(config))
})

test('ego：脚本开头注入 INPUT，参数只以 JSON 字面量出现；输出取最后一条前缀行', () => {
  const nasty = { space: 'dsh-magic-cards:c_1:main', url: 'https://a.cn/?q=";process.exit(1);//', waitFor: '`${x}`\n</script>\u2028' }
  const script = buildScript('scrape', nasty)
  const first = script.split('\n')[0]
  assert.ok(first.startsWith('const INPUT = {') && first.endsWith('};'), '参数整体在第一行')
  assert.deepEqual(JSON.parse(first.slice('const INPUT = '.length, -1)), nasty, '还原出来与原值一致，说明引号与换行都被转义了')
  assert.equal(first.includes('\u2028'), false)
  assert.ok(script.includes('createTaskSpace(INPUT.space)') && script.includes('page.goto(INPUT.url'))
  assert.ok(script.includes(`"${RESULT_PREFIX}"`))
  const clean = buildScript('clean', { space: 'x' })
  assert.ok(clean.includes('listTaskSpaces()') && clean.includes('task.finish({ keep: [] })') && clean.includes('ownership !== "agent"'))
  assert.equal(clean.includes('createTaskSpace'), false)
  // 固定脚本不随参数变化
  assert.equal(buildScript('scrape', { a: 1 }).split('\n').slice(1).join('\n'), script.split('\n').slice(1).join('\n'))

  assert.deepEqual(parseResult('', `[error] warn\n${RESULT_PREFIX}{"ok":false}\r\n${RESULT_PREFIX}{"ok":true,"data":{"a":1}}\r\n[19 "s" ready: p1 "t"]\n`), { ok: true, data: { a: 1 } }, '多条时取最后一条')
  assert.deepEqual(parseResult(`${RESULT_PREFIX}{"ok":true}`, ''), { ok: true }, '标准输出里的也认')
  assert.equal(parseResult('', `log ${RESULT_PREFIX}{"ok":true}\n`), null, '前缀不在行首不算')
  assert.equal(parseResult('', `[error] ${RESULT_PREFIX}{"ok":true}\n`), null)
  assert.equal(parseResult('', `${RESULT_PREFIX}{oops\n`), null)
  assert.equal(parseResult('', `${RESULT_PREFIX}[1]\n`), null)
  assert.equal(parseResult('', ''), null)
})

test('ego：清理 → 抓取 → 再清理，任务空间名带卡片 id；all 字段按 limit 截取', async () => {
  const { ego, calls, kinds } = setup()
  const data = await ego.scrape(CONFIG, { task: { cardId: 'c_1', sourceId: 'main' } })
  assert.deepEqual(data, { title: '标题', names: ['a', 'b'], link: '/more' })
  assert.deepEqual(kinds(), ['tasklist', 'clean', 'scrape', 'clean'])
  assert.deepEqual(calls[0].args, ['/FI', 'IMAGENAME eq ego.exe', '/FO', 'CSV', '/NH'])
  for (const call of calls.slice(1)) {
    assert.equal(call.file, EXE)
    assert.deepEqual(call.args, ['nodejs'])
    assert.equal(call.space, 'dsh-magic-cards:c_1:main')
  }
  assert.deepEqual([calls[1].timeoutMs, calls[2].timeoutMs, calls[3].timeoutMs], [EGO_CLEAN_TIMEOUT_MS, EGO_RUN_TIMEOUT_MS, EGO_CLEAN_TIMEOUT_MS])
  assert.equal(EGO_RUN_TIMEOUT_MS, 45000)
  assert.equal(calls[1].signal, undefined, '清理轮不带取消信号')
  assert.deepEqual(calls[2].parsed, { url: 'https://example.com/list', extract: { title: { selector: 'h1' }, names: { selector: '.item', all: true }, link: { selector: 'a.more', attr: 'href' } }, gotoTimeoutMs: 20000, waitTimeoutMs: 10000, waitFor: '.item', space: 'dsh-magic-cards:c_1:main' })

  await ego.scrape(CONFIG)
  assert.equal(calls.at(-1).space, 'dsh-magic-cards:test:probe')
})

test('ego：浏览器未运行时跳过，不调用命令行；查不出来也跳过；结果缓存 5 秒', async () => {
  const { ego, kinds, state } = setup({ running: false })
  await rejectsSkip(ego.scrape(CONFIG, { task: { cardId: 'c_1', sourceId: 'main' } }), TEXT_NOT_RUNNING)
  await rejectsSkip(ego.scrape(CONFIG), '浏览器未运行，已跳过')
  assert.deepEqual(kinds(), ['tasklist'], '只查了一次进程表，没有碰 ego-browser')

  // 缓存过期后重新查
  state.running = true
  state.t += EGO_RUNNING_CACHE_MS - 1
  assert.equal(await ego.isRunning(), false, '缓存期内还是旧结果')
  state.t += 2
  assert.equal(await ego.isRunning(), true)
  assert.equal(await ego.isRunning({ fresh: true }), true)
  assert.equal(kinds().filter(kind => kind === 'tasklist').length, 3)

  const unknown = setup({ running: null })
  await rejectsSkip(unknown.ego.scrape(CONFIG), TEXT_RUNNING_UNKNOWN)
  assert.deepEqual(unknown.kinds(), ['tasklist'])
  assert.ok(unknown.events.some(item => item.event === 'ego.probe.failed'))
})

test('ego：找不到命令行报「需要安装」（不可用），什么进程都不起；设置里的位置优先', async () => {
  const { ego, kinds, state } = setup({ found: false, egoPath: '' })
  await rejectsSkip(ego.scrape(CONFIG), TEXT_NEED_INSTALL, true)
  assert.equal(TEXT_NEED_INSTALL, '需要安装 EGO lite')
  assert.deepEqual(kinds(), [])
  assert.deepEqual(ego.locate(), { path: defaultEgoPath({ home: 'C:\\Users\\tester', platform: 'win32' }), found: false, custom: false })
  assert.deepEqual(await ego.status(), { egoPath: '', path: ego.locate().path, found: false, running: true })

  state.egoPath = 'D:\\portable\\ego-browser.exe'
  state.found = true
  assert.deepEqual(ego.locate(), { path: 'D:\\portable\\ego-browser.exe', found: true, custom: true })
  const status = await ego.status()
  assert.deepEqual({ egoPath: status.egoPath, found: status.found, running: status.running }, { egoPath: 'D:\\portable\\ego-browser.exe', found: true, running: true })

  // 配置不对是真正的失败，先于一切检查
  await assert.rejects(ego.scrape({ url: 'ftp://x', extract: { a: 'b' } }), err => err.skipped === undefined && /只支持 http/.test(err.message))

  // 停用（单元测试装配入口时）：不查进程表，也不起任何进程
  const off = setup({ disabled: true })
  await rejectsSkip(off.ego.scrape(CONFIG), '浏览器抓取在当前环境已停用', true)
  assert.equal(await off.ego.isRunning(), null)
  assert.deepEqual(off.kinds(), [])
})

test('ego：抓取失败、没有结果行、超时、被取消都算失败，且之后仍跑清理轮', async () => {
  const failed = setup({ onScript: () => outcome({ stderr: resultLine({ ok: false, error: { message: 'Timeout 20000ms exceeded' } }) }) })
  await assert.rejects(failed.ego.scrape(CONFIG), err => err.skipped === undefined && err.message === '浏览器抓取失败：Timeout 20000ms exceeded')
  assert.deepEqual(failed.kinds(), ['tasklist', 'clean', 'scrape', 'clean'])

  const silent = setup({ onScript: () => outcome({ code: 1, stderr: Buffer.from('[error] ReferenceError: x is not defined\n') }) })
  await assert.rejects(silent.ego.scrape(CONFIG), /浏览器没有返回结果（退出码 1）：\[error\] ReferenceError/)
  assert.deepEqual(silent.kinds(), ['tasklist', 'clean', 'scrape', 'clean'])

  const slow = setup({ onScript: () => outcome({ code: null, timedOut: true }) })
  await assert.rejects(slow.ego.scrape(CONFIG), /浏览器抓取超时（45 秒）/)
  assert.deepEqual(slow.kinds(), ['tasklist', 'clean', 'scrape', 'clean'], '超时杀掉进程之后仍然清理')

  const controller = new AbortController()
  const aborted = setup({ onScript: () => { controller.abort(); return outcome({ code: null, aborted: true }) } })
  await assert.rejects(aborted.ego.scrape(CONFIG, { signal: controller.signal }), /已取消/)
  assert.deepEqual(aborted.kinds(), ['tasklist', 'clean', 'scrape', 'clean'])
  assert.equal(aborted.calls[2].signal, controller.signal)

  const broken = setup({ onScript: () => { throw new Error('进程启动失败：spawn EACCES') } })
  await assert.rejects(broken.ego.scrape(CONFIG), /进程启动失败/)
  assert.deepEqual(broken.kinds(), ['tasklist', 'clean', 'scrape', 'clean'])

  // 清理自己失败只记日志，不影响抓取的结果
  const dirty = setup()
  dirty.state.onClean = call => (dirty.calls.filter(item => item.kind === 'clean').length === 1 ? outcome({ code: null, timedOut: true }) : outcome({ stderr: resultLine({ ok: false, error: { message: 'not agent-owned: user' } }) }))
  assert.equal((await dirty.ego.scrape(CONFIG)).title, '标题')
  assert.deepEqual(dirty.events.filter(item => item.event === 'ego.clean.failed').map(item => [item.data.stage, item.data.message]), [['before', '清理超时'], ['after', 'not agent-owned: user']])
})

test('ego：全局串行——同一时间只跑一个，其余排队；排队到上限后直接跳过；排队中被取消就出队', async () => {
  const gates = []
  let live = 0
  let peak = 0
  const { ego, calls } = setup({
    onScript: () => new Promise(resolve => {
      live++
      peak = Math.max(peak, live)
      gates.push(() => { live--; resolve(outcome({ stderr: resultLine({ ok: true, data: { title: `第 ${gates.length} 个` } }) })) })
    })
  })
  const config = { url: 'https://example.com', extract: { title: 'h1' } }
  const first = ego.scrape(config, { task: { cardId: 'c_0', sourceId: 'main' } })
  await settle()
  assert.deepEqual(ego.stats(), { busy: true, waiting: 0 })

  const controller = new AbortController()
  const queued = []
  for (let i = 1; i <= EGO_QUEUE_MAX; i++) queued.push(ego.scrape(config, { task: { cardId: `c_${i}`, sourceId: 'main' }, signal: i === 3 ? controller.signal : undefined }))
  for (const item of queued) item.catch(() => {})
  await settle()
  assert.equal(EGO_QUEUE_MAX, 20)
  assert.deepEqual(ego.stats(), { busy: true, waiting: 20 })
  await rejectsSkip(ego.scrape(config), TEXT_QUEUE_FULL)
  assert.equal(calls.filter(call => call.kind === 'scrape').length, 1, '排队的都还没开始')

  controller.abort()
  await assert.rejects(queued[2], /已取消/)
  assert.equal(ego.stats().waiting, 19)

  // 逐个放行：任何时刻都只有一个在跑，顺序与入队一致
  gates.shift()()
  await first
  for (let i = 0; i < 19; i++) {
    await settle()
    await settle()
    assert.equal(live, 1)
    gates.shift()()
    await settle()
  }
  await Promise.all(queued.filter((_, index) => index !== 2))
  assert.equal(peak, 1)
  const order = calls.filter(call => call.kind === 'scrape').map(call => call.space)
  assert.deepEqual(order.slice(0, 4), ['dsh-magic-cards:c_0:main', 'dsh-magic-cards:c_1:main', 'dsh-magic-cards:c_2:main', 'dsh-magic-cards:c_4:main'])
  assert.equal(order.length, 20)
  assert.deepEqual(ego.stats(), { busy: false, waiting: 0 })
})

test('ego：卸载时放行还在排队的调用，之后不再接新的', async () => {
  let release
  const { ego } = setup({ onScript: () => new Promise(resolve => { release = () => resolve(outcome({ stderr: resultLine({ ok: true, data: {} }) })) }) })
  const config = { url: 'https://example.com', extract: { title: 'h1' } }
  const running = ego.scrape(config)
  const waiting = ego.scrape(config)
  waiting.catch(() => {})
  await settle()
  ego.dispose()
  await assert.rejects(waiting, /插件正在卸载/)
  await assert.rejects(ego.scrape(config), /插件正在卸载/)
  release()
  assert.deepEqual(await running, {})
  assert.equal(await ego.isRunning({ fresh: true }), null)
})
