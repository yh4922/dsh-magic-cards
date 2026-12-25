/*
 * @Description: M9 复核回归：站点判定（pinnedOrigin）不能被留在地址里的字面引用骗过——授权清单上显示的站点必须就是真正会被访问的站点
 * @Author: Yohann
 * @Date: 2026-12-25 12:30:00
 * @FilePath: /test/shared-m9-origin.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserTarget, normalizeCard, pinnedOrigin, secretUsage, sensitiveItems, validateCard } from '../src/shared/spec.js'
import { expandParams } from '../src/shared/template.js'

/** 解析器眼里这个地址的源：执行时（checkUrl、浏览器）就是这么解析的 */
const literalOrigin = url => {
  try {
    const parsed = new URL(url.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : null
  } catch {
    return null
  }
}

const REF = /\{\{\s*[^{}\s]+\s*\}\}/g

test('pinnedOrigin：留在协议与主机那一段里的字面引用一律判为无法确定站点（复核 P1）', () => {
  // 复核者的原例：占位符替换后主机是 good.example，原文按 WHATWG 解析主机却是 intranet.corp.example
  const evil = 'https://a{{@intranet.corp.example/admin/}}@good.example/x'
  assert.equal(literalOrigin(evil), 'https://intranet.corp.example', '前提：原文真正指向的是内网主机')
  assert.equal(pinnedOrigin(evil), null)

  for (const url of [
    'https://a{{@evil.example/}}@good.example',
    'https://{{@evil.example/}}@good.example/',
    // 不带用户名的写法：原文的主机是「{{.evil.example」，fetch 不会因为地址里有账号而拒绝
    'https://{{.evil.example/}}@good.example/x',
    'https://evil.example{{/}}@good.example/x',
    'https://evil.example{{?}}@good.example/x',
    'https://evil.example{{#}}@good.example/x',
    // \ 在 http / https 里等同 /
    'https://u{{:p@evil.example\\}}@good.example/',
    'https://evil.example{{\\}}@good.example/',
    // 协议后面斜杠的个数、方向都不影响解析
    'https:{{/evil.example/}}@good.example',
    'https:/{{@evil.example/}}@good.example',
    'https:\\\\a{{@evil.example/}}@good.example/',
    'https:////a{{@evil.example/}}@good.example/',
    // 制表符与换行符会被解析器剥掉：剥掉之后才凑成的 {{ 同样不行
    'https://a{\t{@evil.example/}\n}@good.example/x',
    'https://a{\r\n{@evil.example/}}@good.example/x',
    'ht\ttps://a{{@evil.example/}}@good.example/x',
    'https:/\t/a{{@evil.example/}}@good.example/x',
    // 用户名、密码、端口里的引用：同样在决定站点的那一段里
    'https://user:{{secret.pw}}@a.example/',
    'https://{{secret.user}}@a.example/',
    'https://a.example:{{params.port}}/',
    'https://a.example:8{{main.n}}/',
    'https://{{secret.h}}/',
    'https://a.example{{main.x}}',
    'https://a.example@{{main.h}}/',
    'https://{{main.sub}}.a.example/x',
    '{{secret.u}}',
    '{{params.u}}'
  ]) assert.equal(pinnedOrigin(url), null, JSON.stringify(url))
})

test('pinnedOrigin：引用只出现在路径、查询串、锚点里时照常给出源，且就是解析器眼里的那个源', () => {
  for (const [url, origin] of [
    ['https://api.example.com/v1?k={{secret.t}}', 'https://api.example.com'],
    ['  http://10.0.0.2:8080/x/{{main.id}}  ', 'http://10.0.0.2:8080'],
    ['HTTPS://Good.Example:443/{{a.b}}', 'https://good.example'],
    ['https://good.example/{{@evil.example/}}@x', 'https://good.example'],
    ['https://good.example?{{@evil.example/}}', 'https://good.example'],
    ['https://good.example#{{@evil.example/}}', 'https://good.example'],
    ['https://good.example\\{{@evil.example/}}', 'https://good.example'],
    ['https://good.example\t/{{a.b}}', 'https://good.example'],
    ['https:\\\\good.example/{{a.b}}', 'https://good.example'],
    ['https://user:pw@good.example/{{a.b}}', 'https://good.example'],
    ['https://good.example', 'https://good.example']
  ]) {
    assert.equal(pinnedOrigin(url), origin, JSON.stringify(url))
    assert.equal(literalOrigin(url), origin, JSON.stringify(url))
  }
  for (const bad of ['', '   ', 5, null, undefined, 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', '//good.example/', 'good.example']) assert.equal(pinnedOrigin(bad), null, String(bad))
})

test('pinnedOrigin：给出源的地址，无论剩下的引用被换成什么，真正访问的都是那个源（随机拼接的地址逐个验证）', () => {
  // 固定种子的伪随机：失败时可以原样复现
  let seed = 20261225
  const next = max => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed % max
  }
  // 按「协议 / 主机前 / 引用 / 分隔 / 主机 / 尾巴」六段拼，每段从各自的候选里取 0–2 片：纯随机拼接几乎碰不到要紧的形态
  const slots = [
    ['https://', 'https:', 'http://', 'https:\\\\', 'https:/', 'ht\ttps://', 'https:/\n/'],
    ['', 'a', 'u:p', 'evil.example', 'good.example', '\t', '{', '@', '.'],
    ['{{r.x}}', '{{@evil.example/}}', '{{.evil.example/}}', '{{/}}', '{{\\}}', '{{?}}', '{{#}}', '{{secret.t}}', '{{ secret.t }}', '{{', '}}', '{\t{', '}\n}', ''],
    ['@', '', ':', '/', '\\', '?', '#', '.', ':8443', '\t'],
    ['good.example', 'good.example:8443', 'evil.example', 'x', ''],
    ['', '/', '/x', '?q={{secret.t}}', '#{{r.x}}', '/{{@evil.example/}}', '\\{{r.x}}@evil.example']
  ]
  // 引用最终可能被换成的内容：密钥的值、空串、带着各种分隔符的恶意值
  const hostile = ['', 'v', '@evil.example/', '.evil.example/', '/', '\\', '?', '#', ':1', '@', 'evil.example', '\t', '%2f', '{{', '}}@evil.example/']
  let pinned = 0
  for (let round = 0; round < 20000; round++) {
    let url = ''
    slots.forEach((pool, index) => {
      const count = index === 0 ? 1 : next(3)
      for (let i = 0; i < count; i++) url += pool[next(pool.length)]
    })
    const origin = pinnedOrigin(url)
    if (origin === null) continue
    pinned++
    assert.equal(literalOrigin(url), origin, `原文的源：${JSON.stringify(url)}`)
    for (const value of hostile) {
      const final = url.replace(REF, value)
      const actual = literalOrigin(final)
      // 解析不了的地址发不出请求，不算漏
      if (actual !== null) assert.equal(actual, origin, `${JSON.stringify(url)} 的引用换成 ${JSON.stringify(value)} 后指向了 ${actual}`)
    }
  }
  assert.ok(pinned > 200, `随机地址里应有相当一部分能确定站点（实际 ${pinned}）`)
})

test('browserTarget / validateCard：展开参数之后再判定——参数值里带着引用、@、/，或者 {{ 被拆在参数前后，都骗不过去', () => {
  const evil = 'https://a{{@evil.example/}}@good.example/x'
  for (const [url, params] of [
    [evil, {}],
    ['{{params.u}}', { u: evil }],
    ['https://a{{params.p}}@good.example/x', { p: '{{@evil.example/}}' }],
    // {{ 的两个花括号一个在规格里、一个在参数值里
    ['https://a{{{params.p}}evil.example/}}@good.example/x', { p: '{@' }],
    ['https://a{{params.a}}{{params.b}}@evil.example/}}@good.example/x', { a: '{', b: '{' }],
    ['https://a{{params.open}}@evil.example/{{params.close}}@good.example/x', { open: '{{', close: '}}' }],
    ['https://{{params.h}}/x', { h: '{{.evil.example/}}@good.example' }]
  ]) {
    const expanded = expandParams(url, params)
    assert.notEqual(literalOrigin(expanded), 'https://good.example', `前提：${JSON.stringify(expanded)} 真正指向的不是 good.example`)
    assert.equal(browserTarget({ url }, params), null, JSON.stringify([url, params]))
  }
  // 参数值把主机整个换掉：站点就是换掉之后的那个，如实显示
  assert.equal(browserTarget({ url: 'https://good.example{{params.p}}' }, { p: '@evil.example/' }), 'https://evil.example')
  assert.equal(browserTarget({ url: 'https://{{params.h}}/x' }, { h: 'evil.example' }), 'https://evil.example')
  assert.equal(browserTarget({ url: '{{params.u}}' }, { u: 'https://good.example/a?b={{main.c}}' }), 'https://good.example')

  // 规格校验拦住；授权清单里不会出现一个「看起来是 good.example」的站点
  const card = normalizeCard({ title: 't', sources: [{ id: 'main', type: 'browser', config: { url: evil, extract: { a: 'h1' } }, schedule: { mode: 'manual' } }], view: { type: 'stack', children: [] } })
  const checked = validateCard(card)
  assert.equal(checked.ok, false)
  assert.deepEqual(checked.errors.map(error => error.path), ['sources.0.config.url'])
  assert.deepEqual(sensitiveItems(card).filter(item => item.kind === 'browser'), [])
})

test('secretUsage：带密钥的请求同样不能靠字面引用把目标说成另一个主机', () => {
  for (const url of ['https://a{{@evil.example/}}@good.example/x', 'https://{{.evil.example/}}@good.example/x', 'https://{{secret.t}}@good.example/x', 'https://u:{{secret.t}}@good.example/x']) {
    for (const [scope, type] of [['source', 'http'], ['source', 'html'], ['source', 'rss'], ['action', 'webhook']]) {
      const usage = secretUsage(scope, type, { url, headers: { authorization: 'Bearer {{secret.t}}' } }, {})
      assert.deepEqual([usage.target, usage.request, usage.errors.map(error => error.field)], [null, null, ['url']], JSON.stringify([type, url]))
    }
  }
  const fine = secretUsage('source', 'http', { url: 'https://good.example/{{main.id}}?k={{secret.t}}' }, {})
  assert.deepEqual([fine.target, fine.errors], ['https://good.example', []])
})
