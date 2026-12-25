/*
 * @Description: EGO lite 浏览器抓取后端：定位命令行、判断浏览器是否在运行、组装固定脚本、全局串行队列、整体超时与任务空间清理、站点核对（打开前：要打开的地址必须在调用方交代的、用户确认过的站点上；打开后：页面最终停在别的站点时丢弃数据）。只跑内置的两段脚本，选择器是数据不是代码
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /src/host/ego.js
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EXTRACT_KEYS_MAX, SELECTOR_MAX } from '../shared/limits.js'
import { isPlainObject } from '../shared/util.js'
import { decodeOutput, execCapture } from './exec.js'
import { checkUrl, clampInt } from './fetching.js'
import { skipError, unavailableError } from './skip.js'

/** 脚本用这个前缀输出结果行：命令行自己还会打印状态行，靠前缀把结果认出来 */
export const RESULT_PREFIX = '__MC_RESULT__'
/** 任务空间名的前缀：浏览器里还有用户和别的代理的空间，只按全名认自己的 */
export const SPACE_PREFIX = 'dsh-magic-cards'
/** 排队等待的抓取上限，超出的这一轮直接跳过 */
export const EGO_QUEUE_MAX = 20
/** 一次抓取的整体超时（毫秒），到点杀进程树 */
export const EGO_RUN_TIMEOUT_MS = 45000
/** 清理轮自身的超时（毫秒） */
export const EGO_CLEAN_TIMEOUT_MS = 10000
/** 「浏览器是否在运行」的缓存时长（毫秒） */
export const EGO_RUNNING_CACHE_MS = 5000
/** 命令行输出保留的字节数：脚本的全部输出都在标准错误里，结果行在最后，截断了就拿不到结果 */
export const EGO_OUTPUT_MAX = 512 * 1024

export const TEXT_NEED_INSTALL = '需要安装 EGO lite'
export const TEXT_NOT_RUNNING = '浏览器未运行，已跳过'
export const TEXT_RUNNING_UNKNOWN = '无法确认浏览器是否在运行，已跳过'
export const TEXT_QUEUE_FULL = '浏览器抓取排队已满，已跳过本次'
/** 落点校验没过时的报错前缀，后面跟着页面最终所在的源 */
export const TEXT_REDIRECTED = '页面跳转到了未确认的站点：'
export const TEXT_LANDING_UNKNOWN = '无法确认页面最终停在哪个站点，已丢弃抓到的数据'
/** 调用方没有交代用户确认过的站点：不知道该核对什么，就不打开 */
export const TEXT_NO_TARGET = '没有经用户确认的站点，已拒绝打开页面'
/** 即将交给浏览器的地址不在用户确认过的站点上 */
export const TEXT_TARGET_MISMATCH = '要打开的地址与用户确认过的站点不一致，已拒绝打开页面'
/** 在串行队列里等着的时候，站点的确认被撤销了 */
export const TEXT_REVOKED = '站点的确认已被撤销，已跳过'

const PROBE_TIMEOUT_MS = 5000
const LIST_DEFAULT = 50
const LIST_MAX = 200
const ERROR_TAIL = 300

// 这两段脚本已在真实环境（ego lite 0.6.5）验证过，宿主只在开头注入 INPUT，不拼接任何来自卡片的代码
const SCRAPE_SCRIPT = [
  'const out = (o) => console.log("' + RESULT_PREFIX + '" + JSON.stringify(o));',
  'const t0 = Date.now(); let result;',
  'try {',
  '  const task = await createTaskSpace(INPUT.space);',
  '  const page = task.page("p1");',
  '  await page.goto(INPUT.url, { timeout: INPUT.gotoTimeoutMs ?? 20000 });',
  '  if (INPUT.waitFor) await page.waitForFunction((sel) => !!document.querySelector(sel), INPUT.waitFor, { timeout: INPUT.waitTimeoutMs ?? 10000 });',
  '  const data = await page.evaluate((fields) => {',
  '    const read = (el, attr) => attr === "html" ? el.innerHTML : !attr || attr === "text" ? (el.textContent ?? "").trim() : el.getAttribute(attr);',
  '    const res = {};',
  '    for (const [key, spec] of Object.entries(fields)) {',
  '      const els = [...document.querySelectorAll(spec.selector)];',
  '      res[key] = spec.all ? els.map((el) => read(el, spec.attr)) : els[0] ? read(els[0], spec.attr) : null;',
  '    }',
  '    return res;',
  '  }, INPUT.extract);',
  '  result = { ok: true, data, url: await page.url(), title: await page.title(), ms: Date.now() - t0 };',
  '} catch (e) {',
  '  result = { ok: false, error: { message: String(e?.message ?? e) }, ms: Date.now() - t0 };',
  '}',
  'out(result);'
].join('\n')

const CLEAN_SCRIPT = [
  'const out = (o) => console.log("' + RESULT_PREFIX + '" + JSON.stringify(o));',
  'try {',
  '  const entry = (await listTaskSpaces()).find((s) => s.name === INPUT.space);',
  '  if (!entry) out({ ok: true, closed: false });',
  '  else if (entry.ownership !== "agent") out({ ok: false, error: { message: "not agent-owned: " + entry.ownership } });',
  '  else { const task = await useTaskSpace(INPUT.space); await task.finish({ keep: [] }); out({ ok: true, closed: true }); }',
  '} catch (e) { out({ ok: false, error: { message: String(e?.message ?? e) } }); }'
].join('\n')

/**
 * EGO lite 命令行的默认位置
 * @param {{ home?: string, platform?: string }} [options]
 * @returns {string}
 */
export function defaultEgoPath ({ home = os.homedir(), platform = process.platform } = {}) {
  return path.join(home, '.local', 'share', 'ego', 'active_version_dir', platform === 'win32' ? 'ego-browser.exe' : 'ego-browser')
}

/**
 * 组装交给 `ego-browser nodejs` 的脚本：开头注入 INPUT，后面是固定脚本。
 * 脚本不继承调用方的环境变量，参数只能内嵌进脚本文本；JSON 本身就是合法的 JS 字面量，卡片里的任何内容都只会是数据。
 * @param {'scrape' | 'clean'} kind
 * @param {Record<string, unknown>} input
 * @returns {string}
 */
export function buildScript (kind, input) {
  // U+2028 / U+2029 在旧引擎的字符串字面量里算换行，转义掉以防万一
  const json = JSON.stringify(input).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  return `const INPUT = ${json};\n${kind === 'clean' ? CLEAN_SCRIPT : SCRAPE_SCRIPT}\n`
}

/**
 * 从命令行输出里取结果：标准输出与标准错误拼起来按行切，取最后一条以前缀开头的行
 * @param {string} stdout
 * @param {string} stderr
 * @returns {any | null} 解析不出时为 null
 */
export function parseResult (stdout, stderr) {
  const lines = `${stdout ?? ''}\n${stderr ?? ''}`.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith(RESULT_PREFIX)) continue
    try {
      const value = JSON.parse(lines[i].slice(RESULT_PREFIX.length))
      return isPlainObject(value) ? value : null
    } catch {
      return null
    }
  }
  return null
}

/**
 * 任务空间名：固定带插件前缀与卡片 id、数据源 id。名字固定，上一次没清干净的残留下一次就能按名字清掉
 * @param {{ cardId?: string, sourceId?: string } | null | undefined} task 没有归属的执行（试跑、自检）用固定的 test:probe
 * @returns {string}
 */
export function spaceName (task) {
  const clean = value => String(value ?? '').replace(/[^\w.-]/g, '_').slice(0, 60)
  const card = clean(task?.cardId)
  const source = clean(task?.sourceId)
  return card && source ? `${SPACE_PREFIX}:${card}:${source}` : `${SPACE_PREFIX}:test:probe`
}

/**
 * 校验并整理 browser 数据源的配置
 * @param {unknown} config { url, waitFor?, extract, gotoTimeoutMs?, waitTimeoutMs? }
 * @returns {{ input: { url: string, waitFor?: string, extract: Record<string, { selector: string, attr?: string, all?: boolean }>, gotoTimeoutMs: number, waitTimeoutMs: number }, limits: Record<string, number> }}
 *   input 原样内嵌进脚本；limits 是各个 all 字段保留的条数，由宿主在拿到结果后截取
 */
export function normalizeScrapeConfig (config) {
  if (!isPlainObject(config)) throw new Error('browser 数据源的配置必须是对象')
  const url = checkUrl(config.url).href
  if (!isPlainObject(config.extract)) throw new Error('缺少 extract')
  const keys = Object.keys(config.extract).filter(key => key !== '__proto__')
  if (keys.length === 0) throw new Error('extract 至少要有一项')
  if (keys.length > EXTRACT_KEYS_MAX) throw new Error(`extract 最多 ${EXTRACT_KEYS_MAX} 项`)
  const selectorOf = (value, where) => {
    if (typeof value !== 'string' || value.trim() === '') throw new Error(`${where} 缺少 selector`)
    if (value.length > SELECTOR_MAX) throw new Error(`${where} 的 selector 过长`)
    return value.trim()
  }
  const extract = {}
  const limits = {}
  for (const key of keys) {
    const raw = config.extract[key]
    const spec = typeof raw === 'string' ? { selector: raw } : raw
    if (!isPlainObject(spec)) throw new Error(`extract.${key} 必须是选择器字符串或 { selector, attr?, all? }`)
    const item = { selector: selectorOf(spec.selector, `extract.${key}`) }
    if (spec.attr !== undefined && spec.attr !== null) {
      if (typeof spec.attr !== 'string' || spec.attr.length > 100) throw new Error(`extract.${key}.attr 必须是字符串`)
      if (spec.attr.trim() !== '') item.attr = spec.attr.trim()
    }
    if (spec.all === true) {
      item.all = true
      limits[key] = clampInt(spec.limit, { min: 1, max: LIST_MAX, fallback: LIST_DEFAULT })
    }
    extract[key] = item
  }
  const input = {
    url,
    extract,
    gotoTimeoutMs: clampInt(config.gotoTimeoutMs, { min: 1000, max: 30000, fallback: 20000 }),
    waitTimeoutMs: clampInt(config.waitTimeoutMs, { min: 500, max: 20000, fallback: 10000 })
  }
  if (config.waitFor !== undefined && config.waitFor !== null && config.waitFor !== '') input.waitFor = selectorOf(config.waitFor, 'waitFor')
  return { input, limits }
}

/**
 * 一个页面地址的源（协议 + 主机 + 端口）
 * @param {unknown} url
 * @returns {string | null} 不是 http / https 地址（about:blank、浏览器的错误页……）时为 null
 */
export function originOf (url) {
  try {
    const parsed = new URL(String(url ?? ''))
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null
  } catch {
    return null
  }
}

/** 文件是否存在且是普通文件 */
function isFile (file) {
  try { return fs.statSync(file).isFile() } catch { return false }
}

/**
 * 创建 EGO 抓取后端
 * @param {{
 *   settings?: { get: () => { browser?: { egoPath?: string } } },
 *   devlog?: { write: Function },
 *   exec?: typeof execCapture,
 *   exists?: (file: string) => boolean,
 *   now?: () => number,
 *   platform?: string,
 *   home?: string,
 *   disabled?: boolean,
 *   runTimeoutMs?: number,
 *   cleanTimeoutMs?: number
 * }} [options] exec / exists / now 可注入，测试用桩；disabled 为 true 时永不起任何进程（单元测试装配入口时用）
 */
export function createEgo ({
  settings,
  devlog,
  exec = execCapture,
  exists = isFile,
  now = Date.now,
  platform = process.platform,
  home = os.homedir(),
  disabled = false,
  runTimeoutMs = EGO_RUN_TIMEOUT_MS,
  cleanTimeoutMs = EGO_CLEAN_TIMEOUT_MS
} = {}) {
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  const messageOf = err => String(err?.message ?? err).slice(0, ERROR_TAIL)
  /** @type {Array<{ job: () => Promise<unknown>, resolve: Function, reject: Function, signal?: AbortSignal, onAbort?: () => void }>} */
  const waiting = []
  let busy = false
  let disposed = false
  let cache = null
  let probing = null

  /**
   * 命令行的位置：设置里填了就用它，否则按默认位置找
   * @returns {{ path: string, found: boolean, custom: boolean }}
   */
  function locate () {
    let custom = ''
    try { custom = String(settings?.get()?.browser?.egoPath ?? '').trim() } catch {}
    const file = custom || defaultEgoPath({ home, platform })
    let found = false
    try { found = exists(file) === true } catch {}
    return { path: file, found, custom: custom !== '' }
  }

  /**
   * 浏览器是否在运行。只看进程表，不调用 EGO 的命令行：它没有查询状态的子命令，未运行时调用它的行为也未知
   * @param {{ fresh?: boolean }} [options] fresh 为 true 时不用缓存
   * @returns {Promise<boolean | null>} null 表示查不出来
   */
  async function isRunning ({ fresh = false } = {}) {
    if (disabled || disposed) return null
    if (!fresh && cache && now() - cache.at < EGO_RUNNING_CACHE_MS) return cache.value
    if (probing) return probing
    probing = (async () => {
      let value = null
      try {
        if (platform === 'win32') {
          const result = await exec({ file: 'tasklist', args: ['/FI', 'IMAGENAME eq ego.exe', '/FO', 'CSV', '/NH'], timeoutMs: PROBE_TIMEOUT_MS })
          if (!result.timedOut && !result.aborted && result.code === 0) value = decodeOutput(result.stdout).toLowerCase().includes('"ego.exe"')
        } else {
          const result = await exec({ file: 'pgrep', args: ['-x', 'ego'], timeoutMs: PROBE_TIMEOUT_MS })
          if (!result.timedOut && !result.aborted && (result.code === 0 || result.code === 1)) value = result.code === 0
        }
      } catch (err) {
        log('ego.probe.failed', { message: messageOf(err) })
      }
      cache = { at: now(), value }
      probing = null
      return value
    })()
    return probing
  }

  /** 版本号：默认位置是指向具体版本目录的链接，解析出真实目录名；认不出就不给 */
  function versionOf (file) {
    try {
      const name = path.basename(fs.realpathSync(path.dirname(file)))
      return /^v?\d+\.\d+/.test(name) ? name.replace(/^v/, '') : undefined
    } catch {
      return undefined
    }
  }

  /**
   * 给设置页的状态
   * @returns {Promise<{ egoPath: string, path: string, found: boolean, running: boolean | null, version?: string }>}
   *   egoPath 是设置里填的值（没填为空串），path 是实际使用的位置
   */
  async function status () {
    const exe = locate()
    let custom = ''
    try { custom = String(settings?.get()?.browser?.egoPath ?? '') } catch {}
    const info = { egoPath: custom, path: exe.path, found: exe.found, running: await isRunning() }
    const version = exe.found ? versionOf(exe.path) : undefined
    if (version) info.version = version
    return info
  }

  /** 跑一段脚本，返回进程结果与解析出的结果行 */
  async function runScript (file, kind, input, timeoutMs, signal) {
    const outcome = await exec({ file, args: ['nodejs'], input: buildScript(kind, input), timeoutMs, maxBytes: EGO_OUTPUT_MAX, maxErrBytes: EGO_OUTPUT_MAX, signal })
    const stdout = decodeOutput(outcome.stdout)
    const stderr = decodeOutput(outcome.stderr)
    return { ...outcome, text: `${stdout}\n${stderr}`, result: parseResult(stdout, stderr) }
  }

  /** 清理轮：关掉同名任务空间。失败只记日志——抓取的结果不该因为清理没成而作废 */
  async function clean (file, space, stage) {
    try {
      // 不带取消信号：抓取被取消、超时之后也必须把标签页关掉
      const outcome = await runScript(file, 'clean', { space }, cleanTimeoutMs)
      if (outcome.timedOut) log('ego.clean.failed', { space, stage, message: '清理超时' })
      else if (outcome.result?.ok !== true) log('ego.clean.failed', { space, stage, message: messageOf(outcome.result?.error?.message ?? `退出码 ${outcome.code}`) })
    } catch (err) {
      log('ego.clean.failed', { space, stage, message: messageOf(err) })
    }
  }

  /** 串行队列：同一时间只跑一个 */
  function pump () {
    if (busy || waiting.length === 0) return
    const item = waiting.shift()
    if (item.onAbort) item.signal?.removeEventListener('abort', item.onAbort)
    busy = true
    let promise
    try { promise = Promise.resolve(item.job()) } catch (err) { promise = Promise.reject(err) }
    promise.then(item.resolve, item.reject).finally(() => {
      busy = false
      pump()
    })
  }

  /**
   * 排队执行。排队的已到上限时这一次直接跳过
   * @param {() => Promise<unknown>} job
   * @param {AbortSignal} [signal] 还在排队时被取消就直接出队
   * @returns {Promise<unknown>}
   */
  function enqueue (job, signal) {
    if (disposed) return Promise.reject(new Error('插件正在卸载'))
    if (signal?.aborted) return Promise.reject(new Error('已取消'))
    if (waiting.length >= EGO_QUEUE_MAX) return Promise.reject(skipError(TEXT_QUEUE_FULL))
    return new Promise((resolve, reject) => {
      const item = { job, resolve, reject, signal }
      if (signal) {
        item.onAbort = () => {
          const index = waiting.indexOf(item)
          if (index === -1) return
          waiting.splice(index, 1)
          reject(new Error('已取消'))
        }
        signal.addEventListener('abort', item.onAbort, { once: true })
      }
      waiting.push(item)
      pump()
    })
  }

  /**
   * 抓取一次：清残留 → 抓取 → 无论成败再清理。
   * 找不到命令行抛「不可用」，浏览器没开、排队已满抛「跳过」，这两类都不算失败；页面打不开、等不到元素、超时才是失败。
   * 站点核对：target 是调用方（调度器、试跑）核对过授权的那个站点，必须显式给出，这里不从地址自己推一个出来——
   * 推出来的永远和地址「一致」，判定站点的逻辑一旦被骗过去，这里就什么都拦不住。
   * 打开之前，即将交给浏览器的那个地址字符串的源必须等于 target，不等就不打开；没给 target 同样不打开。
   * 落点校验：用户确认过的是「打开这个站点」。页面最终停在了别的源上（登录跳转、被重定向到别处）时，
   * 抓到的内容属于那个没被确认的站点，整份丢弃并报错；报错里只带那个站点的源，不带完整地址（查询串里可能有令牌）
   * @param {unknown} config browser 数据源的配置
   * @param {{ signal?: AbortSignal, task?: { cardId?: string, sourceId?: string }, target?: string, permit?: () => boolean }} [options]
   *   target 为用户确认过的站点（源字符串）；permit 在轮到这一次、真正打开页面之前再问一遍「还允许吗」，返回的不是 true 就跳过
   * @returns {Promise<Record<string, unknown>>} 按 extract 的键给出的数据
   */
  async function scrape (config, { signal, task, target, permit } = {}) {
    const { input, limits } = normalizeScrapeConfig(config)
    if (typeof target !== 'string' || target === '') throw new Error(TEXT_NO_TARGET)
    // input.url 就是原样内嵌进脚本、交给 page.goto 的那个字符串：按浏览器的解析方式取它的源
    const heading = originOf(input.url)
    if (heading !== target) {
      log('ego.scrape.blocked', { space: spaceName(task), expected: target, heading })
      throw new Error(TEXT_TARGET_MISMATCH)
    }
    if (disabled) throw unavailableError('浏览器抓取在当前环境已停用')
    if (!locate().found) throw unavailableError(TEXT_NEED_INSTALL)
    const space = spaceName(task)
    return enqueue(async () => {
      if (signal?.aborted) throw new Error('已取消')
      // 排队可能等上几分钟：这期间用户撤销了这个站点的确认，就不该再带着他的登录态去打开它
      if (typeof permit === 'function' && permit() !== true) throw skipError(TEXT_REVOKED)
      // 轮到自己时再定位一次：排队期间用户可能改了设置
      const exe = locate()
      if (!exe.found) throw unavailableError(TEXT_NEED_INSTALL)
      const alive = await isRunning()
      if (alive !== true) throw skipError(alive === false ? TEXT_NOT_RUNNING : TEXT_RUNNING_UNKNOWN)
      const started = now()
      await clean(exe.path, space, 'before')
      let outcome = null
      let failure = null
      try {
        outcome = await runScript(exe.path, 'scrape', { ...input, space }, runTimeoutMs, signal)
      } catch (err) {
        failure = err
      }
      await clean(exe.path, space, 'after')
      if (failure) throw failure
      if (outcome.aborted) throw new Error('已取消')
      if (outcome.timedOut) throw new Error(`浏览器抓取超时（${Math.round(runTimeoutMs / 1000)} 秒）`)
      const result = outcome.result
      if (!result) {
        const tail = outcome.text.trim().slice(-ERROR_TAIL)
        throw new Error(`浏览器没有返回结果（退出码 ${outcome.code ?? '未知'}）${tail ? `：${tail}` : ''}`)
      }
      if (result.ok !== true) throw new Error(`浏览器抓取失败：${messageOf(result.error?.message ?? '未知错误')}`)
      const landed = originOf(result.url)
      if (landed === null || landed !== target) {
        log('ego.scrape.redirected', { space, expected: target, landed })
        throw new Error(landed === null ? TEXT_LANDING_UNKNOWN : `${TEXT_REDIRECTED}${landed}`)
      }
      const data = isPlainObject(result.data) ? result.data : {}
      for (const key of Object.keys(limits)) {
        if (Array.isArray(data[key]) && data[key].length > limits[key]) data[key] = data[key].slice(0, limits[key])
      }
      log('ego.scrape', { space, ms: now() - started })
      return data
    }, signal)
  }

  /** 卸载：放行所有还在排队的调用。正在跑的那个由调度器的取消信号与子进程统一清理收尾 */
  function dispose () {
    disposed = true
    for (const item of waiting.splice(0)) {
      if (item.onAbort) item.signal?.removeEventListener('abort', item.onAbort)
      item.reject(new Error('插件正在卸载'))
    }
  }

  return { locate, isRunning, status, scrape, dispose, stats: () => ({ busy, waiting: waiting.length }) }
}
