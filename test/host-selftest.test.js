/*
 * @Description: 开发期自检测试：形状压缩不泄露内容，触发文件同一 nonce 只跑一次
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
