/*
 * @Description: shared/template 的单元测试：路径取值、引用收集、类型保留与密钥保留
 * @Author: Yohann
 * @Date: 2026-12-24 15:40:00
 * @FilePath: /test/shared-template.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectRefs, getPath, renderDeep, renderTemplate } from '../src/shared/template.js'

const scope = {
  main: { price: 1299.5, ok: false, zero: 0, items: [{ title: '第一条' }, { title: '第二条' }], meta: { a: 1 } },
  params: { url: 'https://example.com', name: '显示器' }
}

test('getPath：点号路径与数组下标，中途为空返回 undefined', () => {
  assert.equal(getPath(scope, 'main.price'), 1299.5)
  assert.equal(getPath(scope, 'main.items.1.title'), '第二条')
  assert.equal(getPath(scope, 'main.items.length'), 2)
  assert.equal(getPath(scope, 'main.zero'), 0)
  assert.equal(getPath(scope, 'main.none.deep'), undefined)
  assert.equal(getPath(scope, 'main.price.deep'), undefined)
  assert.equal(getPath(null, 'a'), undefined)
  assert.equal(getPath(scope, ''), undefined)
  assert.equal(getPath(scope, 42), undefined)
  // 不泄露原型链上的属性
  assert.equal(getPath(scope, 'main.constructor'), undefined)
  assert.equal(getPath(scope, '__proto__'), undefined)
})

test('collectRefs：深度遍历、去重并保持出现顺序', () => {
  const refs = collectRefs({
    url: '{{params.url}}/api?name={{ params.name }}',
    list: ['{{main.price}}', { deep: '价格 {{main.price}}，令牌 {{secret.token}}' }],
    n: 3,
    off: null
  })
  assert.deepEqual(refs, ['params.url', 'params.name', 'main.price', 'secret.token'])
  assert.deepEqual(collectRefs('没有引用 { {a} } {{ a b }}'), [])
  assert.deepEqual(collectRefs(undefined), [])
})

test('renderTemplate：整串是单个引用时保留原始类型', () => {
  assert.equal(renderTemplate('{{main.price}}', scope), 1299.5)
  assert.equal(renderTemplate('  {{ main.ok }}  ', scope), false)
  assert.equal(renderTemplate('{{main.zero}}', scope), 0)
  assert.deepEqual(renderTemplate('{{main.items}}', scope), scope.main.items)
  assert.equal(renderTemplate('{{main.none}}', scope), undefined)
  assert.equal(renderTemplate('纯文本', scope), '纯文本')
  assert.equal(renderTemplate(12, scope), 12)
})

test('renderTemplate：字符串插值，缺失为空串，对象与数组用 JSON', () => {
  assert.equal(renderTemplate('现在是 ¥{{main.price}}', scope), '现在是 ¥1299.5')
  assert.equal(renderTemplate('{{params.name}}：{{main.none}}。', scope), '显示器：。')
  assert.equal(renderTemplate('meta={{main.meta}} ok={{main.ok}} zero={{main.zero}}', scope), 'meta={"a":1} ok=false zero=0')
  assert.equal(renderTemplate('{{main.price}}{{main.zero}}', scope), '1299.50')
})

test('renderTemplate：密钥引用只在 scope.secret 存在时展开', () => {
  assert.equal(renderTemplate('{{secret.token}}', scope), '{{secret.token}}')
  assert.equal(renderTemplate('Bearer {{ secret.token }} / {{params.name}}', scope), 'Bearer {{ secret.token }} / 显示器')
  const host = { ...scope, secret: { token: 'abc' } }
  assert.equal(renderTemplate('{{secret.token}}', host), 'abc')
  assert.equal(renderTemplate('Bearer {{secret.token}}', host), 'Bearer abc')
  assert.equal(renderTemplate('Bearer {{secret.none}}', host), 'Bearer ')
  // 名字只是以 secret 开头的数据源不受影响
  assert.equal(renderTemplate('{{secrets.x}}', { secrets: { x: 1 } }), 1)
})

test('renderDeep：递归渲染且不修改入参', () => {
  const config = {
    url: '{{params.url}}/item',
    headers: { Authorization: 'Bearer {{secret.token}}' },
    series: [{ value: '{{main.price}}' }, 7, null]
  }
  const snapshot = JSON.stringify(config)
  const out = renderDeep(config, scope)
  assert.deepEqual(out, {
    url: 'https://example.com/item',
    headers: { Authorization: 'Bearer {{secret.token}}' },
    series: [{ value: 1299.5 }, 7, null]
  })
  assert.equal(JSON.stringify(config), snapshot)
  assert.notEqual(out.series, config.series)
})
