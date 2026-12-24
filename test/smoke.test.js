/*
 * @Description: 宿主端最小单元测试：路径计算、开发日志截断、接口处理函数与入口降级
 * @Author: Yohann
 * @Date: 2026-12-24 15:15:00
 * @FilePath: /test/smoke.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createDevLog } from '../src/host/devlog.js'
import * as host from '../src/host/index.js'
import { API_BASE, PKG_NAME, readPackageVersion } from '../src/host/meta.js'
import { ensureDataDirs, resolveDshHome, resolvePaths } from '../src/host/paths.js'
import { MAX_HELLO_BYTES, registerRoutes } from '../src/host/routes.js'

// 临时目录放在项目自己的 node_modules/.cache 下（已被 .gitignore 忽略），测试结束后删除
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmpRoot = path.join(root, 'node_modules', '.cache', `mcx-test-${process.pid}`)
fs.mkdirSync(tmpRoot, { recursive: true })
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

let seq = 0
const tmpDir = () => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 伪造请求：可读流 + method / headers */
function fakeReq (method, headers = {}, body = '') {
  const req = Readable.from(body ? [Buffer.from(body)] : [])
  req.method = method
  req.headers = headers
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

/** 伪造 webServer：按 path 保存路由并支持注销 */
function fakeCtx () {
  const routes = new Map()
  const effects = []
  return {
    routes,
    effects,
    webServer: {
      register (route) {
        if (routes.has(route.path)) throw new Error(`duplicate route ${route.path}`)
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      }
    },
    effect (callback) {
      const dispose = callback()
      effects.push(dispose)
      return dispose
    }
  }
}

test('paths：DSH_HOME 缺省为 ~/.dsh，数据目录为 <home>/dsh-magic-cards', () => {
  assert.equal(resolveDshHome({}), path.join(os.homedir(), '.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: '  ' }), path.join(os.homedir(), '.dsh'))
  const home = tmpDir()
  const paths = resolvePaths({ DSH_HOME: home })
  assert.equal(paths.home, home)
  assert.equal(paths.dataDir, path.join(home, 'dsh-magic-cards'))
  assert.equal(paths.devLogFile, path.join(home, 'dsh-magic-cards', 'logs', 'dev.log'))
  assert.equal(fs.existsSync(paths.dataDir), false, 'resolvePaths 不应创建目录')
  ensureDataDirs({ DSH_HOME: home })
  assert.equal(fs.statSync(paths.logsDir).isDirectory(), true)
})

test('devlog：追加 JSON 行，超过上限时截断重写', () => {
  const file = path.join(tmpDir(), 'logs', 'dev.log')
  const log = createDevLog(file, { maxBytes: 300 })
  assert.equal(log.write('a', { n: 1 }), true)
  assert.equal(log.write('b', { n: 2 }), true)
  let lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(lines.map(line => line.event), ['a', 'b'])
  assert.equal(typeof lines[0].time, 'string')
  assert.deepEqual(lines[1].data, { n: 2 })
  assert.equal(log.write('c', { pad: 'x'.repeat(200) }), true)
  lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(lines.map(line => line.event), ['c'])
  const cyclic = {}
  cyclic.self = cyclic
  assert.equal(log.write('bad', cyclic), false, '无法序列化时返回 false 而不是抛错')
})

test('routes：health 返回统一结构且 cheerio 可解析；诊断开启时 client-hello 写入 dev.log，关闭时照常成功但不写', async () => {
  const home = tmpDir()
  const paths = ensureDataDirs({ DSH_HOME: home })
  const devlog = createDevLog(paths.devLogFile)
  const ctx = fakeCtx()
  const diag = { on: false }
  const dispose = registerRoutes(ctx, { version: '9.9.9', paths, devlog, diagnostics: () => ({ on: diag.on, forced: false }) })
  assert.deepEqual([...ctx.routes.keys()].sort(), [`${API_BASE}/dev/client-hello`, `${API_BASE}/health`])
  for (const route of ctx.routes.values()) {
    assert.equal(route.kind, 'exact')
    assert.equal(route.auth, 'required')
  }

  const health = ctx.routes.get(`${API_BASE}/health`).handler
  let res = fakeRes()
  await health(fakeReq('GET'), res)
  assert.equal(res.status, 200)
  let json = res.json()
  assert.equal(json.code, 0)
  assert.equal(json.msg, 'success')
  assert.equal(json.data.name, PKG_NAME)
  assert.equal(json.data.version, '9.9.9')
  assert.equal(json.data.dataDir, paths.dataDir)
  assert.equal(json.data.node, process.version)
  assert.equal(json.data.deps.cheerio.ok, true, JSON.stringify(json.data.deps.cheerio))
  assert.match(json.data.deps.cheerio.version, /^\d+\.\d+\.\d+/)
  assert.equal(json.data.diagnostics, false, '诊断缺省关闭，页面据此不做加载探测')

  res = fakeRes()
  await health(fakeReq('POST'), res)
  assert.equal(res.status, 405)
  assert.equal(res.json().code, 405)

  const hello = ctx.routes.get(`${API_BASE}/dev/client-hello`).handler
  const jsonHeaders = { 'content-type': 'application/json' }
  // 诊断关闭：照常回成功，但一个字都不写
  res = fakeRes()
  await hello(fakeReq('POST', jsonHeaders, JSON.stringify({ event: 'client.apply' })), res)
  assert.equal(res.status, 200)
  assert.deepEqual(res.json(), { code: 0, msg: 'success', data: { ok: true, diagnostics: false } })
  assert.equal(fs.existsSync(paths.devLogFile), false, '诊断关闭时不写 dev.log')
  res = fakeRes()
  await hello(fakeReq('POST', { 'content-type': 'text/plain' }, 'x'), res)
  assert.equal(res.status, 200, '关闭时连请求体都不看')

  diag.on = true
  res = fakeRes()
  await health(fakeReq('GET'), res)
  assert.equal(res.json().data.diagnostics, true)
  res = fakeRes()
  await hello(fakeReq('POST', jsonHeaders, JSON.stringify({ event: 'client.apply', slots: ['main'] })), res, { id: 'peer-1', principal: { kind: 'owner' }, interactions: 'answer' })
  assert.equal(res.status, 200)
  assert.deepEqual(res.json(), { code: 0, msg: 'success', data: { ok: true } })
  const last = JSON.parse(fs.readFileSync(paths.devLogFile, 'utf8').trim().split('\n').pop())
  assert.equal(last.event, 'client.hello')
  assert.deepEqual(last.data.peer, { id: 'peer-1', principal: 'owner', interactions: 'answer' })
  assert.equal(last.data.body.event, 'client.apply')

  res = fakeRes()
  await hello(fakeReq('POST', jsonHeaders, JSON.stringify({ pad: 'x'.repeat(MAX_HELLO_BYTES) })), res)
  assert.equal(res.status, 413)
  assert.notEqual(res.json().code, 0)

  res = fakeRes()
  await hello(fakeReq('POST', jsonHeaders, '{not json'), res)
  assert.equal(res.status, 400)

  res = fakeRes()
  await hello(fakeReq('POST', { 'content-type': 'text/plain' }, '{}'), res)
  assert.equal(res.status, 415)

  res = fakeRes()
  await hello(fakeReq('GET'), res)
  assert.equal(res.status, 405)

  dispose()
  assert.equal(ctx.routes.size, 0)
})

test('host 入口：导出形态正确，apply 注册路由并写 host.apply，出错时不抛异常', () => {
  assert.equal(host.name, 'magic-cards')
  assert.deepEqual(host.inject, ['webServer'])
  assert.equal(typeof host.apply, 'function')
  assert.match(readPackageVersion(), /^\d+\.\d+\.\d+/)

  const home = tmpDir()
  const saved = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const ctx = fakeCtx()
    host.apply(ctx, {})
    for (const pathname of ['/health', '/dev/client-hello']) {
      assert.equal(ctx.routes.get(`${API_BASE}${pathname}`)?.kind, 'exact', `缺少精确路由 ${pathname}`)
    }
    const logFile = resolvePaths().devLogFile
    const events = fs.readFileSync(logFile, 'utf8').trim().split('\n').map(line => JSON.parse(line).event)
    assert.deepEqual(events, ['host.apply'])
    for (const dispose of ctx.effects) dispose()
    assert.equal(ctx.routes.size, 0)

    const broken = { effect () { throw new Error('boom') } }
    const error = console.error
    console.error = () => {}
    try {
      assert.doesNotThrow(() => host.apply(broken, {}))
    } finally {
      console.error = error
    }
    const tail = JSON.parse(fs.readFileSync(logFile, 'utf8').trim().split('\n').pop())
    assert.equal(tail.event, 'host.apply.failed')
  } finally {
    if (saved === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = saved
  }
})
