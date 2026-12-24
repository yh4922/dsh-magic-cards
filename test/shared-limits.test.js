/*
 * @Description: shared/limits 与 shared/util 的单元测试，并检查 shared 目录不依赖 Node / DOM
 * @Author: Yohann
 * @Date: 2026-12-24 15:40:00
 * @FilePath: /test/shared-limits.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as limits from '../src/shared/limits.js'
import { cloneJson, deepEqual, isPlainObject } from '../src/shared/util.js'

const sharedDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'shared')

test('limits：常量与需求文档的性能预算一致', () => {
  assert.equal(limits.GRID_COLS, 12)
  assert.equal(limits.PANEL_COLS, 6)
  assert.equal(limits.MAX_CONCURRENCY, 4)
  assert.equal(limits.HISTORY_DEFAULT, 500)
  assert.equal(limits.HISTORY_MAX, 5000)
  assert.equal(limits.CARD_SOFT_LIMIT, 100)
  assert.equal(limits.AI_DAILY_DEFAULT, 50)
  assert.equal(limits.NOTIFY_KEEP, 200)
  assert.deepEqual({ ...limits.MIN_INTERVAL_SEC }, {
    static: 1, system: 2, http: 10, file: 10, command: 10, dsh: 10, html: 60, rss: 60, browser: 300, ai: 1800
  })
  assert.equal(Object.isFrozen(limits.MIN_INTERVAL_SEC), true)
})

test('shared 目录：只用标准 ECMAScript，不引用 Node 内置模块、process、Buffer 或 DOM', () => {
  const files = fs.readdirSync(sharedDir).filter(name => name.endsWith('.js'))
  assert.deepEqual(files.sort(), ['layout.js', 'limits.js', 'rules.js', 'samples.js', 'schedule.js', 'spec.js', 'template.js', 'util.js'])
  for (const name of files) {
    // 去掉注释再检查，注释里提到这些词不算
    const code = fs.readFileSync(path.join(sharedDir, name), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
    assert.doesNotMatch(code, /from\s+['"]node:/, `${name} 引用了 Node 内置模块`)
    assert.doesNotMatch(code, /\brequire\s*\(/, `${name} 使用了 require`)
    assert.doesNotMatch(code, /\b(process|Buffer|window|document|globalThis|structuredClone)\b/, `${name} 使用了非标准全局对象`)
    for (const match of code.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      assert.match(match[1], /^\.\/[a-z]+\.js$/, `${name} 只能引用 shared 内的模块，实际引用了 ${match[1]}`)
    }
  }
})

test('util.cloneJson：深拷贝、丢弃函数与 __proto__，环引用不抛错', () => {
  const source = { a: [1, { b: 2 }], fn () {}, none: undefined, bad: NaN, list: [undefined, () => {}] }
  const copy = cloneJson(source)
  assert.deepEqual(copy, { a: [1, { b: 2 }], bad: null, list: [null, null] })
  assert.notEqual(copy.a, source.a)
  assert.notEqual(copy.a[1], source.a[1])

  const polluted = cloneJson(JSON.parse('{"__proto__":{"hacked":true},"ok":1}'))
  assert.deepEqual(Object.keys(polluted), ['ok'])
  assert.equal(polluted.hacked, undefined)

  const cyclic = { name: 'x' }
  cyclic.self = cyclic
  assert.doesNotThrow(() => JSON.stringify(cloneJson(cyclic)))
})

test('util.deepEqual / isPlainObject', () => {
  assert.equal(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] }), true)
  assert.equal(deepEqual({ a: 1 }, { a: 1, b: undefined }), false)
  assert.equal(deepEqual([1, 2], [2, 1]), false)
  assert.equal(deepEqual([], {}), false)
  assert.equal(deepEqual(null, {}), false)
  assert.equal(deepEqual(NaN, NaN), true)
  assert.equal(deepEqual('1', 1), false)
  assert.equal(isPlainObject({}), true)
  assert.equal(isPlainObject([]), false)
  assert.equal(isPlainObject(null), false)
})
