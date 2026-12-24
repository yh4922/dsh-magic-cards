/*
 * @Description: 开发期自检测试：形状压缩不泄露内容，触发文件同一 nonce 只跑一次，action 用例绕过授权执行一次动作
 * @Author: Yohann
 * @Date: 2026-12-24 18:30:00
 * @FilePath: /test/host-selftest.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test } from 'node:test'
import { createActionRunner } from '../src/host/actions/index.js'
import { createAuthz } from '../src/host/authz.js'
import { createNotifyCenter } from '../src/host/notify.js'
import { shapeOf, startSelfTest } from '../src/host/selftest.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-selftest-'))
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

test('shapeOf：只留键名、类型与长度，不带出字符串内容', () => {
  const shape = shapeOf({ title: '私密标题', n: 3.14159, list: [{ path: 'D:\\secret', ok: true }], empty: [], nil: null })
  assert.deepEqual(shape, { title: 'string(4)', n: 'number(3.14)', list: { 'array(1)': { path: 'string(9)', ok: 'boolean' } }, empty: 'array(0)', nil: 'null' })
  assert.equal(JSON.stringify(shape).includes('私密'), false)
  assert.equal(JSON.stringify(shape).includes('secret'), false)
})

test('startSelfTest：没有触发文件时什么都不做；有则逐个执行并记录，同一 nonce 只跑一次', async () => {
  const events = []
  const devlog = { write: (event, data) => { events.push({ event, data }); return true } }
  const calls = []
  const registry = {
    run: async (type, config) => {
      calls.push(type)
      if (type === 'bad') throw new Error('取不到')
      return { value: config.v, text: '内容' }
    }
  }
  const paths = { dataDir: tmpRoot }
  startSelfTest({ registry, devlog, ctx: {}, paths })()
  assert.equal(events.length, 0)

  fs.writeFileSync(path.join(tmpRoot, 'dev-selftest.json'), JSON.stringify({ nonce: 'n1', cases: [{ type: 'ok', config: { v: 1 }, repeat: 2, gapMs: 1 }, { type: 'bad' }] }))
  startSelfTest({ registry, devlog, ctx: {}, paths })
  await delay(80)
  assert.deepEqual(calls, ['ok', 'ok', 'bad'])
  assert.deepEqual(events.map(item => item.event), ['selftest.start', 'selftest.case', 'selftest.case', 'selftest.case', 'selftest.done'])
  assert.deepEqual(events[1].data.shape, { value: 'number(1)', text: 'string(2)' })
  assert.equal(events[3].data.ok, false)
  assert.equal(events[3].data.error, '取不到')

  startSelfTest({ registry, devlog, ctx: {}, paths })
  await delay(30)
  assert.equal(calls.length, 3, '同一 nonce 不会再跑')
})

test('startSelfTest：数据源用例带着注入的服务执行（browser 与 ai 经它们绕过限额），跳过与不可用单独标出', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'services-'))
  const events = []
  const devlog = { write: (event, data) => { events.push({ event, data }); return true } }
  const envs = []
  const skip = (message, unavailable) => Object.assign(new Error(message), { skipped: true, ...(unavailable ? { unavailable: true } : {}) })
  const registry = {
    run: async (type, config, env) => {
      envs.push({ type, env })
      if (config.mode === 'skip') throw skip('浏览器未运行，已跳过')
      if (config.mode === 'missing') throw skip('没有可用的默认模型', true)
      return { title: '标题' }
    }
  }
  const ego = { name: 'ego' }
  const airun = { name: 'airun' }
  fs.writeFileSync(path.join(dir, 'dev-selftest.json'), JSON.stringify({
    nonce: 's1',
    cases: [
      { type: 'browser', label: '抓标题', config: { url: 'https://example.com', extract: { title: 'h1' } } },
      { type: 'browser', config: { mode: 'skip' } },
      { type: 'ai', config: { mode: 'missing' } }
    ]
  }))
  startSelfTest({ registry, devlog, ctx: {}, paths: { dataDir: dir }, services: { ego, airun, bypassQuota: true } })
  await delay(80)
  assert.equal(envs.length, 3)
  for (const { env } of envs) {
    assert.equal(env.ego, ego)
    assert.equal(env.airun, airun)
    assert.equal(env.bypassQuota, true)
    assert.equal(env.task, undefined, '自检没有归属的卡片')
    assert.ok(env.signal instanceof AbortSignal)
  }
  const cases = events.filter(item => item.event === 'selftest.case').map(item => item.data)
  assert.deepEqual({ type: cases[0].type, label: cases[0].label, ok: cases[0].ok, shape: cases[0].shape }, { type: 'browser', label: '抓标题', ok: true, shape: { title: 'string(2)' } })
  assert.deepEqual({ ok: cases[1].ok, error: cases[1].error, skipped: cases[1].skipped, unavailable: cases[1].unavailable }, { ok: false, error: '浏览器未运行，已跳过', skipped: true, unavailable: undefined })
  assert.deepEqual({ ok: cases[2].ok, skipped: cases[2].skipped, unavailable: cases[2].unavailable }, { ok: false, skipped: true, unavailable: true })
})

test('startSelfTest：action 用例绕过授权直接执行一次动作，只记形状；notify 另记桌面通知的发送结果', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'action-'))
  const events = []
  const devlog = { write: (event, data) => { events.push({ event, data }); return true } }
  const desktopCalls = []
  const execs = []
  const notify = createNotifyCenter({ desktop: async input => { desktopCalls.push(input); return { ok: false, error: '退出码 1：没有通知权限' } } })
  const runner = createActionRunner({
    authz: createAuthz(),
    notify,
    exec: async options => { execs.push(options.file); return { code: 0, stdout: Buffer.from('私密输出'), stderr: Buffer.alloc(0), ms: 2 } }
  })
  fs.writeFileSync(path.join(dir, 'dev-selftest.json'), JSON.stringify({
    nonce: 'm6',
    cases: [
      { op: 'action', label: '通知', action: { type: 'notify', title: '自检 {{main.n}}', body: '正文' }, data: { main: { n: 7 } } },
      { op: 'action', label: '命令', action: { type: 'command', command: 'whoami' } },
      { op: 'action', label: '坏地址', action: { type: 'webhook', url: 'ftp://example.com/x' } },
      { op: 'action', label: '页面端', action: { type: 'detail' } }
    ]
  }))
  startSelfTest({ registry: { run: async () => ({}) }, devlog, ctx: {}, paths: { dataDir: dir }, actions: () => runner })
  await delay(120)
  const cases = events.filter(item => item.event === 'selftest.case').map(item => item.data)
  assert.deepEqual(cases.map(item => [item.op, item.type, item.label, item.ok]), [['action', 'notify', '通知', true], ['action', 'command', '命令', true], ['action', 'webhook', '坏地址', false], ['action', 'detail', '页面端', true]])
  assert.deepEqual(cases[0].desktop, { ok: false, error: '退出码 1：没有通知权限' }, '桌面通知的发送结果原样记下')
  assert.deepEqual(desktopCalls, [{ title: '开发期自检：自检 7', body: '正文', appId: null }])
  assert.deepEqual(execs, ['whoami'], '没有授权记录也执行了：自检绕过授权')
  assert.deepEqual(cases[1].shape, { ok: 'boolean', message: 'string(11)', output: 'string(4)' })
  assert.equal(JSON.stringify(cases[1]).includes('私密输出'), false, '命令输出只记形状')
  assert.match(cases[2].error, /只支持 http/)
  assert.deepEqual(cases[3].shape, { client: { type: 'string(6)' } })

  // 没装配动作执行器时如实记录
  fs.writeFileSync(path.join(dir, 'dev-selftest.json'), JSON.stringify({ nonce: 'm6-bare', cases: [{ op: 'action', action: { type: 'notify', title: 'x' } }] }))
  startSelfTest({ registry: { run: async () => ({}) }, devlog, ctx: {}, paths: { dataDir: dir } })
  await delay(60)
  assert.deepEqual({ ok: events.at(-2).data.ok, error: events.at(-2).data.error }, { ok: false, error: '动作功能未启用' })
})
