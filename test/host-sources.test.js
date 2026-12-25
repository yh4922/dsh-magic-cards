/*
 * @Description: 数据源测试：注册表、static、http / html / rss（本地临时服务器）、file 各模式、command 输出与超时、system 各指标形状、dsh（桩 ctx）、占位类型
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /test/host-sources.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { decodeOutput, killAllChildren } from '../src/host/exec.js'
import { checkUrl, clampInt, cleanHeaders, MAX_RESPONSE_BYTES } from '../src/host/fetching.js'
import { BUILTIN_SOURCES, createRegistry } from '../src/host/registry.js'
import { MAX_FILE_BYTES, parseCsv } from '../src/host/sources/file.js'
import { PROCS_CACHE_MS, resetSystemState } from '../src/host/sources/system.js'
import { MIN_INTERVAL_SEC } from '../src/shared/limits.js'

const registry = createRegistry()
const run = (type, config, env) => registry.run(type, config, env)
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-sources-'))

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title> 示例博客 </title>
    <link>https://blog.example.com/</link>
    <item>
      <title>第一篇 &amp; 开始</title>
      <link>/posts/1</link>
      <pubDate>Thu, 24 Dec 2026 08:00:00 +0800</pubDate>
      <description><![CDATA[<p>这是 <b>摘要</b>，
      带换行。</p>]]></description>
    </item>
    <item>
      <title>第二篇</title>
      <guid>https://blog.example.com/posts/2</guid>
      <dc:date>2026-12-23T10:30:00Z</dc:date>
      <content:encoded><![CDATA[<div>正文内容</div>]]></content:encoded>
    </item>
    <item><title>第三篇</title><link>https://blog.example.com/posts/3</link><pubDate>不是时间</pubDate></item>
  </channel>
</rss>`

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom 示例</title>
  <link href="https://atom.example.com/"/>
  <entry>
    <title>条目甲</title>
    <link rel="replies" href="https://atom.example.com/a/comments"/>
    <link rel="alternate" href="https://atom.example.com/a"/>
    <updated>2026-12-24T01:02:03Z</updated>
    <summary type="html">&lt;p&gt;甲的摘要&lt;/p&gt;</summary>
  </entry>
  <entry>
    <title>条目乙</title>
    <link href="b"/>
    <published>2026-12-20T00:00:00+08:00</published>
    <content>${'长'.repeat(400)}</content>
  </entry>
</feed>`

const PAGE = `<!doctype html><html><head><title>商品页</title></head><body>
  <h1 class="name">  显示器
     27 寸 </h1>
  <div class="price"><span class="p-price">1299.00</span></div>
  <a id="buy" href="/buy?id=1">购买</a>
  <img class="cover" src="img/cover.png" alt="封面">
  <ul><li>一</li><li>二</li><li>三</li><li>四</li></ul>
  <div class="rich"><b>加粗</b></div>
</body></html>`

/** @type {http.Server} */
let server
let base = ''
/** 记录每个请求，供断言请求头与请求体 */
const seen = []

before(async () => {
  server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      seen.push({ method: req.method, url: req.url, headers: req.headers, body })
      const send = (status, type, payload) => {
        res.writeHead(status, { 'content-type': type })
        res.end(payload)
      }
      if (req.url === '/json') return send(200, 'application/json', JSON.stringify({ data: { price: 12.5, list: [{ name: 'a' }, { name: 'b' }] }, ok: true, text: '响应里的字段' }))
      if (req.url === '/text') return send(200, 'text/plain; charset=utf-8', '纯文本 ok')
      if (req.url === '/echo') return send(200, 'application/json', JSON.stringify({ method: req.method, token: req.headers['x-token'] ?? null, type: req.headers['content-type'] ?? null, body }))
      if (req.url === '/missing') return send(404, 'application/json', JSON.stringify({ error: 'not found' }))
      if (req.url === '/slow') return void setTimeout(() => send(200, 'text/plain', 'late'), 3000).unref()
      if (req.url === '/big') return send(200, 'text/plain', 'x'.repeat(MAX_RESPONSE_BYTES + 10))
      if (req.url === '/big-stream') {
        // 不带 content-length，边发边超限
        res.writeHead(200, { 'content-type': 'text/plain' })
        const piece = 'y'.repeat(256 * 1024)
        let sent = 0
        const pump = () => {
          if (res.destroyed) return
          if (sent++ > 12) return res.end()
          res.write(piece, () => setImmediate(pump))
        }
        return pump()
      }
      if (req.url === '/page') return send(200, 'text/html; charset=utf-8', PAGE)
      if (req.url === '/gbk') {
        // 「价格：九十九元」的 GBK 编码，字符集只写在 meta 里
        const gbk = Buffer.from([0xbc, 0xdb, 0xb8, 0xf1, 0xa3, 0xba, 0xbe, 0xc5, 0xca, 0xae, 0xbe, 0xc5, 0xd4, 0xaa])
        return send(200, 'text/html', Buffer.concat([Buffer.from('<html><head><meta charset="gbk"></head><body><p id="t">'), gbk, Buffer.from('</p></body></html>')]))
      }
      if (req.url === '/rss') return send(200, 'application/rss+xml; charset=utf-8', RSS)
      if (req.url === '/atom') return send(200, 'application/atom+xml', ATOM)
      if (req.url === '/not-feed') return send(200, 'text/html', PAGE)
      send(500, 'text/plain', 'unexpected')
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  killAllChildren()
  resetSystemState()
  server.closeAllConnections?.()
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

/** 断言 Promise 以带中文说明的 Error 失败 */
const rejectsWith = (promise, pattern) => assert.rejects(promise, err => {
  assert.ok(err instanceof Error)
  assert.match(err.message, pattern)
  return true
})

test('registry：内置数据源齐全，清单带 describe；重复或不完整的模块被拒绝', async () => {
  const list = registry.list()
  assert.deepEqual(list.map(item => item.type), ['static', 'system', 'http', 'html', 'rss', 'file', 'command', 'dsh', 'browser', 'ai'])
  assert.deepEqual(list.map(item => item.type).sort(), Object.keys(MIN_INTERVAL_SEC).sort(), '与规格里的数据源类型一一对应')
  for (const item of list) {
    assert.equal(typeof item.describe.summary, 'string', item.type)
    assert.ok(item.describe.summary.length > 0)
    assert.ok(Array.isArray(item.describe.config), item.type)
    assert.equal(typeof item.describe.output, 'string')
    for (const field of item.describe.config) {
      assert.deepEqual(Object.keys(field), ['key', 'type', 'required', 'description'], `${item.type}.${field.key}`)
      assert.equal(typeof field.required, 'boolean')
    }
    assert.equal(item.run, undefined, '清单不带函数，可以直接序列化')
  }
  // 返回的是副本，改了不影响注册表
  list[0].describe.summary = 'hacked'
  assert.notEqual(registry.list()[0].describe.summary, 'hacked')
  assert.equal(registry.has('http'), true)
  assert.equal(registry.has('teleport'), false)
  assert.equal(registry.get('teleport'), null)
  await rejectsWith(run('teleport', {}), /未知的数据源类型/)
  assert.throws(() => createRegistry([BUILTIN_SOURCES[0], BUILTIN_SOURCES[0]]), /重复注册/)
  assert.throws(() => createRegistry([{ type: 'x' }]), /type 与 run/)
})

test('static：返回 config.value，缺省为 null', async () => {
  assert.deepEqual(await run('static', { value: { a: [1, 2], b: '文本' } }), { a: [1, 2], b: '文本' })
  assert.equal(await run('static', { value: 0 }), 0)
  assert.equal(await run('static', {}), null)
  assert.equal(await run('static', null), null)
  const value = { nested: { n: 1 } }
  const out = await run('static', { value })
  out.nested.n = 2
  assert.equal(value.nested.n, 1, '返回的是副本')
})

test('browser 与 ai：运行环境里没有对应的后端时报「不可用」（不算失败），有则转交给后端', async () => {
  for (const [type, config, pattern] of [['browser', { url: 'https://example.com' }, /浏览器抓取未启用/], ['ai', { prompt: '总结' }, /AI 刷新未启用/]]) {
    await assert.rejects(run(type, config), err => {
      assert.match(err.message, pattern)
      assert.deepEqual({ skipped: err.skipped, unavailable: err.unavailable }, { skipped: true, unavailable: true })
      return true
    })
  }
  const seen = []
  const ego = { scrape: async (config, options) => { seen.push(['ego', config, options.task]); return { title: 'ok' } } }
  const airun = { run: async (config, options) => { seen.push(['ai', config, options]); return { text: 'ok' } } }
  const signal = new AbortController().signal
  assert.deepEqual(await registry.run('browser', { url: 'https://example.com' }, { ego, signal, task: { cardId: 'c_1', sourceId: 'main' } }), { title: 'ok' })
  assert.deepEqual(await registry.run('ai', { prompt: '总结' }, { airun, signal, task: { reason: 'manual', maxAgeMs: 1000 }, bypassQuota: true }), { text: 'ok' })
  assert.deepEqual(seen, [
    ['ego', { url: 'https://example.com' }, { cardId: 'c_1', sourceId: 'main' }],
    ['ai', { prompt: '总结' }, { signal, reason: 'manual', maxAgeMs: 1000, bypassQuota: true }]
  ])
})

test('fetching：地址、请求头与数字的整理', () => {
  assert.equal(checkUrl(' https://example.com/a ').href, 'https://example.com/a')
  assert.throws(() => checkUrl('file:///etc/passwd'), /只支持 http/)
  assert.throws(() => checkUrl('javascript:alert(1)'), /只支持 http/)
  assert.throws(() => checkUrl('not a url'), /不合法/)
  assert.throws(() => checkUrl(''), /缺少 url/)
  assert.throws(() => checkUrl(null), /缺少 url/)
  const headers = cleanHeaders({ 'X-Token': 'abc', n: 5, bad: 'a\r\nInjected: 1', 'bad name': 'x', skip: null, obj: {} })
  assert.equal(headers['x-token'], 'abc')
  assert.equal(headers.n, '5')
  assert.ok(headers['user-agent'])
  assert.deepEqual(Object.keys(headers).sort(), ['accept', 'n', 'user-agent', 'x-token'])
  assert.equal(clampInt(5, { min: 1, max: 10, fallback: 3 }), 5)
  assert.equal(clampInt('7', { min: 1, max: 10, fallback: 3 }), 7)
  assert.equal(clampInt(99, { min: 1, max: 10, fallback: 3 }), 10)
  assert.equal(clampInt(-4, { min: 1, max: 10, fallback: 3 }), 1)
  assert.equal(clampInt('abc', { min: 1, max: 10, fallback: 3 }), 3)
  assert.equal(clampInt(null, { min: 1, max: 10, fallback: 3 }), 3)
})

test('http：不带 extract 返回 { status, body }，JSON 自动解析', async () => {
  assert.deepEqual(await run('http', { url: `${base}/json` }), {
    status: 200,
    body: { data: { price: 12.5, list: [{ name: 'a' }, { name: 'b' }] }, ok: true, text: '响应里的字段' }
  })
  assert.deepEqual(await run('http', { url: `${base}/text` }), { status: 200, body: '纯文本 ok' }, '不是 JSON 就当文本')
  const raw = await run('http', { url: `${base}/json`, as: 'text' })
  assert.equal(typeof raw.body, 'string')
  await rejectsWith(run('http', { url: `${base}/text`, as: 'json' }), /不是合法的 JSON/)
})

test('http：extract 按路径提取，取不到为 null', async () => {
  const out = await run('http', {
    url: `${base}/json`,
    extract: { price: 'json.data.price', second: 'json.data.list.1.name', short: 'data.price', code: 'status', type: 'headers.content-type', raw: 'text', field: 'json.text', none: 'json.data.nope', bad: 5 }
  })
  assert.equal(out.price, 12.5)
  assert.equal(out.second, 'b')
  assert.equal(out.short, 12.5, 'json. 前缀可以省略')
  assert.equal(out.code, 200)
  assert.equal(out.type, 'application/json')
  assert.ok(out.raw.startsWith('{"data"'), 'text 取整个响应体')
  assert.equal(out.field, '响应里的字段', '响应里恰好叫 text 的字段用 json.text 取')
  assert.equal(out.none, null)
  assert.equal(out.bad, null)
  assert.deepEqual(Object.keys(out), ['price', 'second', 'short', 'code', 'type', 'raw', 'field', 'none', 'bad'])
})

test('http：方法、请求头与请求体', async () => {
  let out = await run('http', { url: `${base}/echo`, method: 'post', headers: { 'X-Token': 't-1' }, body: { q: '查询' } })
  assert.deepEqual(out.body, { method: 'POST', token: 't-1', type: 'application/json', body: '{"q":"查询"}' })
  out = await run('http', { url: `${base}/echo`, method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'raw text' })
  assert.deepEqual(out.body, { method: 'PUT', token: null, type: 'text/plain', body: 'raw text' })
  out = await run('http', { url: `${base}/echo`, body: { ignored: true } })
  assert.deepEqual(out.body, { method: 'GET', token: null, type: null, body: '' }, 'GET 不带请求体')
  await rejectsWith(run('http', { url: `${base}/echo`, method: 'TRACE' }), /不支持的请求方法/)
})

test('http：错误状态、非法地址、超时与超限', async () => {
  await rejectsWith(run('http', { url: `${base}/missing` }), /HTTP 404/)
  assert.deepEqual(await run('http', { url: `${base}/missing`, allowHttpError: true, extract: { code: 'status', error: 'json.error' } }), { code: 404, error: 'not found' })
  await rejectsWith(run('http', { url: 'ftp://example.com/file' }), /只支持 http/)
  await rejectsWith(run('http', {}), /缺少 url/)
  await rejectsWith(run('http', null), /配置必须是对象/)
  await rejectsWith(run('http', { url: 'http://127.0.0.1:1/' }), /请求失败/)

  const started = Date.now()
  await rejectsWith(run('http', { url: `${base}/slow`, timeoutMs: 200 }), /请求超时（200 毫秒）/)
  assert.ok(Date.now() - started < 2000, '超时后立即返回，不等服务端')

  await rejectsWith(run('http', { url: `${base}/big` }), /超过 2048KB 上限/)
  await rejectsWith(run('http', { url: `${base}/big-stream` }), /超过 2048KB 上限/)

  const controller = new AbortController()
  const pending = run('http', { url: `${base}/slow` }, { signal: controller.signal })
  setTimeout(() => controller.abort(), 50)
  await rejectsWith(pending, /请求已取消/)
})

test('html：按选择器提取文本、属性、列表与 HTML', async () => {
  const out = await run('html', {
    url: `${base}/page`,
    extract: {
      name: { selector: 'h1.name' },
      price: { selector: '.price .p-price', attr: 'text' },
      link: { selector: '#buy', attr: 'href' },
      cover: { selector: 'img.cover', attr: 'src' },
      alt: { selector: 'img.cover', attr: 'alt' },
      items: { selector: 'li', all: true },
      top2: { selector: 'li', all: true, limit: 2 },
      rich: { selector: '.rich', attr: 'html' },
      title: 'title',
      none: { selector: '.nothing' },
      noneList: { selector: '.nothing', all: true },
      noAttr: { selector: 'h1', attr: 'data-x' }
    }
  })
  assert.deepEqual(out, {
    name: '显示器 27 寸',
    price: '1299.00',
    link: `${base}/buy?id=1`,
    cover: `${base}/img/cover.png`,
    alt: '封面',
    items: ['一', '二', '三', '四'],
    top2: ['一', '二'],
    rich: '<b>加粗</b>',
    title: '商品页',
    none: null,
    noneList: [],
    noAttr: null
  })
})

test('html：按 meta 声明的字符集解码；配置不全与错误状态报错', async () => {
  assert.deepEqual(await run('html', { url: `${base}/gbk`, extract: { t: { selector: '#t' } } }), { t: '价格：九十九元' })
  await rejectsWith(run('html', { url: `${base}/page` }), /必须填写 extract/)
  await rejectsWith(run('html', { url: `${base}/page`, extract: {} }), /必须填写 extract/)
  await rejectsWith(run('html', { url: `${base}/page`, extract: { a: {} } }), /extract\.a 缺少 selector/)
  await rejectsWith(run('html', { url: `${base}/page`, extract: { a: { selector: 'div[[' } } }), /选择器不合法/)
  await rejectsWith(run('html', { url: `${base}/missing`, extract: { a: 'p' } }), /HTTP 404/)
  await rejectsWith(run('html', { url: `${base}/slow`, timeoutMs: 150, extract: { a: 'p' } }), /请求超时/)
})

test('rss：解析 RSS 2.0，时间归一成 ISO，摘要去标签', async () => {
  const out = await run('rss', { url: `${base}/rss` })
  assert.equal(out.title, '示例博客')
  assert.deepEqual(out.items, [
    { title: '第一篇 & 开始', link: `${base}/posts/1`, url: `${base}/posts/1`, time: '2026-12-24T00:00:00.000Z', summary: '这是 摘要， 带换行。' },
    { title: '第二篇', link: 'https://blog.example.com/posts/2', url: 'https://blog.example.com/posts/2', time: '2026-12-23T10:30:00.000Z', summary: '正文内容' },
    { title: '第三篇', link: 'https://blog.example.com/posts/3', url: 'https://blog.example.com/posts/3', time: null, summary: '' }
  ])
  assert.equal((await run('rss', { url: `${base}/rss`, limit: 2 })).items.length, 2)
  assert.equal((await run('rss', { url: `${base}/rss`, limit: 0 })).items.length, 1, 'limit 至少为 1')
})

test('rss：解析 Atom，取正文链接，过长的摘要截短', async () => {
  const out = await run('rss', { url: `${base}/atom`, limit: 5 })
  assert.equal(out.title, 'Atom 示例')
  assert.equal(out.items.length, 2)
  assert.deepEqual(out.items[0], { title: '条目甲', link: 'https://atom.example.com/a', url: 'https://atom.example.com/a', time: '2026-12-24T01:02:03.000Z', summary: '甲的摘要' })
  assert.equal(out.items[1].link, `${base}/b`, '相对链接按订阅源地址补全')
  assert.equal(out.items[1].time, '2026-12-19T16:00:00.000Z')
  assert.equal(out.items[1].summary.length, 301)
  assert.ok(out.items[1].summary.endsWith('…'))
  await rejectsWith(run('rss', { url: `${base}/not-feed` }), /不是可识别的 RSS \/ Atom 订阅源/)
  await rejectsWith(run('rss', { url: `${base}/missing` }), /HTTP 404/)
  await rejectsWith(run('rss', { url: 'file:///c:/feed.xml' }), /只支持 http/)
})

test('file：tail 取最后几行', async () => {
  const file = path.join(tmpRoot, 'app.log')
  fs.writeFileSync(file, Array.from({ length: 50 }, (_, index) => `第 ${index + 1} 行`).join('\r\n') + '\r\n', 'utf8')
  let out = await run('file', { path: file, mode: 'tail' })
  assert.equal(out.lines.length, 20, '缺省 20 行')
  assert.equal(out.lines[0], '第 31 行')
  assert.equal(out.lines.at(-1), '第 50 行')
  assert.equal(out.text, out.lines.join('\n'))
  assert.equal(out.size, fs.statSync(file).size)
  assert.match(out.mtime, /^\d{4}-\d{2}-\d{2}T/)
  out = await run('file', { path: file, mode: 'tail', lines: 3 })
  assert.deepEqual(out.lines, ['第 48 行', '第 49 行', '第 50 行'])

  // 只读末尾一小段：开头那行多半残缺，丢掉
  out = await run('file', { path: file, mode: 'tail', lines: 100, maxBytes: 40 })
  assert.ok(out.lines.length >= 1 && out.lines.length < 5)
  assert.ok(out.lines.every(line => /^第 \d+ 行$/.test(line)), JSON.stringify(out.lines))
  assert.equal(out.lines.at(-1), '第 50 行')

  const empty = path.join(tmpRoot, 'empty.log')
  fs.writeFileSync(empty, '')
  assert.deepEqual((await run('file', { path: empty, mode: 'tail' })).lines, [])
})

test('file：text、json、csv 三种模式', async () => {
  const text = path.join(tmpRoot, 'note.txt')
  fs.writeFileSync(text, '\uFEFF便签内容\n第二行', 'utf8')
  let out = await run('file', { path: text })
  assert.equal(out.text, '便签内容\n第二行', '缺省 text 模式，去掉 BOM')
  assert.equal(out.truncated, false)
  out = await run('file', { path: text, mode: 'text', maxBytes: 9 })
  assert.equal(out.truncated, true)
  assert.ok(out.text.length < 8)

  const json = path.join(tmpRoot, 'data.json')
  fs.writeFileSync(json, '\uFEFF{"price": 12, "list": [1, 2]}', 'utf8')
  assert.deepEqual(await run('file', { path: json, mode: 'json' }), { price: 12, list: [1, 2] })
  fs.writeFileSync(json, '{broken', 'utf8')
  await rejectsWith(run('file', { path: json, mode: 'json' }), /不是合法的 JSON/)

  const csv = path.join(tmpRoot, 'table.csv')
  fs.writeFileSync(csv, '名称,数量,\r\n"苹果, 红",3,x\r\n"带""引号""",4\r\n\r\n"多\n行",5,y\r\n', 'utf8')
  out = await run('file', { path: csv, mode: 'csv' })
  assert.deepEqual(out.columns, ['名称', '数量', 'col3'])
  assert.deepEqual(out.rows, [
    { 名称: '苹果, 红', 数量: '3', col3: 'x' },
    { 名称: '带"引号"', 数量: '4', col3: '' },
    { 名称: '多\n行', 数量: '5', col3: 'y' }
  ])
  assert.deepEqual({ count: out.count, truncated: out.truncated }, { count: 3, truncated: false })
  out = await run('file', { path: csv, mode: 'csv', lines: 2 })
  assert.deepEqual({ rows: out.rows.length, count: out.count, truncated: out.truncated }, { rows: 2, count: 3, truncated: true })
  assert.deepEqual(parseCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']])
  assert.deepEqual(parseCsv(''), [])
})

test('file：路径与大小的限制', async () => {
  await rejectsWith(run('file', {}), /缺少 path/)
  await rejectsWith(run('file', { path: 'relative/file.txt' }), /必须是绝对路径/)
  await rejectsWith(run('file', { path: path.join(tmpRoot, 'nope.txt') }), /文件不存在/)
  await rejectsWith(run('file', { path: tmpRoot }), /不是文件/)
  await rejectsWith(run('file', { path: path.join(tmpRoot, 'note.txt'), mode: 'binary' }), /mode 必须是/)

  const big = path.join(tmpRoot, 'big.json')
  fs.writeFileSync(big, JSON.stringify({ pad: 'x'.repeat(MAX_FILE_BYTES) }), 'utf8')
  assert.equal(MAX_FILE_BYTES, 262144)
  await rejectsWith(run('file', { path: big, mode: 'json' }), /超过 262144 字节上限/)
  await rejectsWith(run('file', { path: big, mode: 'csv', maxBytes: 99999999 }), /超过 262144 字节上限/, 'maxBytes 不能调到上限以上')
  const out = await run('file', { path: big, mode: 'text' })
  assert.equal(out.truncated, true)
  assert.equal(Buffer.byteLength(out.text), MAX_FILE_BYTES)
})

const node = `"${process.execPath}"`

test('command：text、lines、json 三种输出', async () => {
  let out = await run('command', { command: `${node} -e "console.log('第一行');console.log('second')"` })
  assert.equal(out.text, '第一行\nsecond')
  assert.equal(out.code, 0)
  assert.equal(out.truncated, false)
  assert.equal(typeof out.ms, 'number')

  out = await run('command', { command: `${node} -e "console.log('a');console.log('');console.log('c')"`, as: 'lines' })
  assert.deepEqual(out.lines, ['a', '', 'c'])

  out = await run('command', { command: `${node} -e "console.log(JSON.stringify({cpu:12,list:[1,2]}))"`, as: 'json' })
  assert.deepEqual(out, { cpu: 12, list: [1, 2] })
  await rejectsWith(run('command', { command: `${node} -e "console.log('not json')"`, as: 'json' }), /不是合法的 JSON/)

  out = await run('command', { command: `${node} -e "console.log(process.cwd())"`, cwd: tmpRoot })
  assert.equal(fs.realpathSync(out.text), fs.realpathSync(tmpRoot))
  // 走系统 shell：管道与内建命令可用
  out = await run('command', { command: 'echo shell-ok' })
  assert.equal(out.text.trim(), 'shell-ok')
})

test('command：退出码非 0、配置不对、输出超限', async () => {
  await rejectsWith(run('command', { command: `${node} -e "console.error('出错了');process.exit(3)"` }), /命令退出码 3：出错了/)
  await rejectsWith(run('command', {}), /缺少 command/)
  await rejectsWith(run('command', { command: '   ' }), /缺少 command/)
  await rejectsWith(run('command', { command: 'echo 1', as: 'xml' }), /as 必须是/)
  await rejectsWith(run('command', null), /配置必须是对象/)

  const out = await run('command', { command: `${node} -e "process.stdout.write('z'.repeat(400000))"` })
  assert.equal(out.truncated, true)
  assert.equal(out.text.length, 256 * 1024, '输出截在 256KB')
  await rejectsWith(run('command', { command: `${node} -e "process.stdout.write('[' + '1,'.repeat(200000) + '1]')"`, as: 'json' }), /超过 256KB 上限/)
})

test('command：超时后杀掉进程树并报错；可被取消', async () => {
  const marker = path.join(tmpRoot, 'still-alive.txt')
  // 子进程 1.5 秒后写文件：进程树真被杀掉的话文件不会出现
  const script = `setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(marker.replaceAll('\\', '/'))},'x'),1500)`
  const started = Date.now()
  await rejectsWith(run('command', { command: `${node} -e "${script.replaceAll('"', '\\"')}"`, timeoutMs: 300 }), /命令执行超时（300 毫秒）/)
  assert.ok(Date.now() - started < 1400, `超时后应尽快返回，实际 ${Date.now() - started} 毫秒`)

  const controller = new AbortController()
  const pending = run('command', { command: `${node} -e "setTimeout(()=>{},20000)"` }, { signal: controller.signal })
  setTimeout(() => controller.abort(), 150)
  await rejectsWith(pending, /命令已取消/)

  await new Promise(resolve => setTimeout(resolve, 1700))
  assert.equal(fs.existsSync(marker), false, '超时的进程已被杀掉，没能活到写文件')
})

test('exec：输出解码兼容 UTF-8 与被截断的多字节字符', () => {
  assert.equal(decodeOutput(Buffer.from('中文 ok')), '中文 ok')
  const cut = Buffer.from('中文')
  assert.equal(decodeOutput(cut.subarray(0, cut.length - 1)), '中', '末尾半个字符被丢掉而不是整段乱码')
  assert.equal(decodeOutput(Buffer.alloc(0)), '')
})

test('system：只返回请求的指标，各指标形状正确', async () => {
  resetSystemState()
  assert.deepEqual(Object.keys(await run('system', {})), ['cpu', 'mem'], '缺省 cpu 与 mem')
  const out = await run('system', { metrics: ['uptime', 'mem', 'load', 'disk', 'mem'] })
  assert.deepEqual(Object.keys(out), ['uptime', 'mem', 'load', 'disk'], '按请求顺序输出并去重')

  assert.ok(Number.isInteger(out.uptime) && out.uptime > 0)
  assert.deepEqual(Object.keys(out.mem), ['total', 'free', 'used', 'percent'])
  assert.ok(out.mem.total > 0 && out.mem.used > 0 && out.mem.used <= out.mem.total)
  assert.ok(out.mem.percent > 0 && out.mem.percent <= 100)
  assert.equal(out.mem.total, os.totalmem())
  assert.equal(out.load.length, 3)
  assert.ok(out.load.every(value => typeof value === 'number'))

  assert.equal(out.disk.length, 1, '缺省查看系统盘')
  const disk = out.disk[0]
  assert.deepEqual(Object.keys(disk), ['path', 'total', 'free', 'used', 'percent'])
  assert.ok(disk.total > 0 && disk.free >= 0 && disk.used >= 0 && disk.percent >= 0 && disk.percent <= 100)

  const multi = await run('system', { metrics: ['disk'], paths: [os.tmpdir(), path.join(tmpRoot, 'no-such-dir', 'x')] })
  assert.equal(multi.disk.length, 2)
  assert.ok(multi.disk[0].total > 0)
  assert.deepEqual({ total: multi.disk[1].total, percent: multi.disk[1].percent }, { total: null, percent: null }, '单个路径取不到只影响这一项')
  assert.equal(typeof multi.disk[1].error, 'string')

  await rejectsWith(run('system', { metrics: ['cpu', 'gpu'] }), /不支持的指标：gpu/)
})

test('system：cpu 首次采样为 null，之后是 0–100 的百分比', async () => {
  resetSystemState()
  assert.equal((await run('system', { metrics: ['cpu'] })).cpu, null)
  assert.equal((await run('system', { metrics: ['cpu'] })).cpu, null, '两次采样挨得太近：沿用上一次的结果')
  await new Promise(resolve => setTimeout(resolve, 650))
  const { cpu } = await run('system', { metrics: ['cpu'] })
  assert.equal(typeof cpu, 'number')
  assert.ok(cpu >= 0 && cpu <= 100, String(cpu))
})

test('system：net 首次只有累计值，之后给出字节/秒的速率', async t => {
  resetSystemState()
  const started = Date.now()
  const first = (await run('system', { metrics: ['net'] })).net
  const cost = Date.now() - started
  if (first === null) return t.skip('当前平台取不到网络计数')
  t.diagnostic(`首次采集网络计数耗时 ${cost} 毫秒`)
  assert.deepEqual(Object.keys(first), ['rx', 'tx', 'rxTotal', 'txTotal'])
  assert.deepEqual([first.rx, first.tx], [null, null])
  assert.ok(Number.isFinite(first.rxTotal) && first.rxTotal >= 0)
  assert.ok(Number.isFinite(first.txTotal) && first.txTotal >= 0)

  // 同时到达的两次调用共用一次读取，结果一致
  await new Promise(resolve => setTimeout(resolve, 650))
  const [a, b] = await Promise.all([run('system', { metrics: ['net'] }), run('system', { metrics: ['net'] })])
  assert.deepEqual(a.net, b.net)
  assert.ok(Number.isInteger(a.net.rx) && a.net.rx >= 0, JSON.stringify(a.net))
  assert.ok(Number.isInteger(a.net.tx) && a.net.tx >= 0)
  // 速率是按间隔折算的，不会是累计值那个量级
  assert.ok(a.net.rx < 10 * 1024 ** 3)
})

test('system：procs 返回内存占用最高的进程，结果至少缓存 10 秒', async t => {
  resetSystemState()
  let started = Date.now()
  const first = (await run('system', { metrics: ['procs'] })).procs
  const cold = Date.now() - started
  if (first === null) return t.skip('当前平台取不到进程列表')
  t.diagnostic(`首次采集进程列表耗时 ${cold} 毫秒`)
  assert.equal(first.length, 5, '缺省前 5 名')
  for (const item of first) {
    assert.deepEqual(Object.keys(item), ['name', 'pid', 'mem', 'percent'])
    assert.ok(typeof item.name === 'string' && item.name.length > 0)
    assert.ok(Number.isInteger(item.pid) && item.pid > 0)
    assert.ok(item.mem > 0 && item.percent >= 0 && item.percent <= 100)
  }
  assert.deepEqual(first.map(item => item.mem), [...first.map(item => item.mem)].sort((a, b) => b - a), '按内存从高到低')

  assert.ok(PROCS_CACHE_MS >= 10000)
  started = Date.now()
  const again = await run('system', { metrics: ['procs'], top: 3 })
  const warm = Date.now() - started
  assert.deepEqual(again.procs, first.slice(0, 3), '缓存期内直接取上一次的结果')
  assert.ok(warm < 50, `缓存命中应当几乎不耗时，实际 ${warm} 毫秒`)
  assert.equal((await run('system', { metrics: ['procs'], top: 99 })).procs.length, 20, 'top 上限 20')
})

/** 桩 ctx：只提供列出的服务 */
const stubCtx = services => ({ get: name => services[name] })

test('dsh：自动化任务', async () => {
  const items = [
    { id: 't1', title: '晨报', kind: 'cron', status: 'active', scheduledAt: '2026-12-25T00:00:00.000Z', lastDelivery: { deliveredAt: 1798070400000 }, executionActive: true, prompt: '不该出现在结果里' },
    { id: 't2', title: '周报', kind: 'cron', status: 'paused', scheduledAt: null },
    { id: 't3', title: '更早的', kind: 'once', status: 'active', scheduledAt: new Date('2026-12-24T12:00:00.000Z') },
    { id: 't4', status: 'ended' },
    'garbage',
    null
  ]
  let received
  const ctx = stubCtx({ schedule: { list: async query => { received = query; return { items, total: 9 } } } })
  const out = await run('dsh', { kind: 'schedules' }, { ctx })
  assert.deepEqual(received, { limit: 500, offset: 0 })
  assert.deepEqual(out.items.map(item => item.id), ['t3', 't1', 't2', 't4'], '快要执行的排前面')
  assert.deepEqual(out.items[1], { id: 't1', title: '晨报', kind: 'cron', status: 'active', scheduledAt: '2026-12-25T00:00:00.000Z', lastDeliveredAt: new Date(1798070400000).toISOString(), running: true })
  assert.deepEqual(out.items[3], { id: 't4', title: '', kind: null, status: 'ended', scheduledAt: null, lastDeliveredAt: null, running: false })
  assert.deepEqual({ total: out.total, active: out.active, paused: out.paused, ended: out.ended, running: out.running }, { total: 9, active: 2, paused: 1, ended: 1, running: 1 })
  assert.equal((await run('dsh', { kind: 'schedules', limit: 1 }, { ctx })).items.length, 1)

  // 只有 catalog()、直接返回数组的形态
  const alt = await run('dsh', { kind: 'schedules' }, { ctx: stubCtx({ schedule: { catalog: () => items.slice(0, 2) } }) })
  assert.deepEqual({ ids: alt.items.map(item => item.id), total: alt.total }, { ids: ['t1', 't2'], total: 2 })
})

test('dsh：工作区、会话、插件', async () => {
  const ctx = stubCtx({
    workspaceRegistry: {
      list: () => [
        { id: 'w1', path: 'D:/a', title: '甲', createdAt: 1, updatedAt: '2026-12-01T00:00:00Z', sessionIds: ['s1', 's2'] },
        { id: 'w2', path: 'D:/b', title: '乙', updatedAt: '2026-12-20T00:00:00Z' }
      ]
    },
    sessionController: {
      list: async (query, signal) => {
        assert.deepEqual(query, {})
        assert.ok(signal instanceof AbortSignal)
        return {
          items: [
            { sessionId: 's1', updatedAt: '2026-12-24T01:00:00Z', running: true, blank: false, origin: 'user', cwd: 'D:/a', title: '会话一' },
            { sessionId: 's2', updatedAt: '2026-12-24T02:00:00Z', running: false, blank: true, origin: { kind: 'user' }, cwd: 'D:/a' },
            { sessionId: 's3', updatedAt: '2026-12-24T03:00:00Z', running: true, origin: 'subagent', cwd: 'D:/a' },
            { sessionId: 's4', updatedAt: '2026-12-24T03:30:00Z', running: true, origin: { kind: 'subagent' } }
          ]
        }
      }
    },
    pluginManager: {
      listPlugins: () => ({ items: [{ id: 'p1', name: '插件一', version: '1.0.0', enabled: true }, { id: 'p2', name: '插件二', enabled: false }, { name: 'p3', active: true }] }),
      listBundles: () => [{ name: '@x/bundle', version: '0.1.0' }]
    }
  })
  const workspaces = await run('dsh', { kind: 'workspaces' }, { ctx })
  assert.deepEqual(workspaces, {
    items: [
      { id: 'w2', title: '乙', path: 'D:/b', createdAt: null, updatedAt: '2026-12-20T00:00:00.000Z', sessions: 0 },
      { id: 'w1', title: '甲', path: 'D:/a', createdAt: '1970-01-01T00:00:00.001Z', updatedAt: '2026-12-01T00:00:00.000Z', sessions: 2 }
    ],
    total: 2
  })

  const sessions = await run('dsh', { kind: 'sessions' }, { ctx, signal: new AbortController().signal })
  assert.deepEqual(sessions.items.map(item => item.id), ['s2', 's1'], '排除子代理会话，最近更新的在前')
  assert.deepEqual(sessions.items[1], { id: 's1', title: '会话一', cwd: 'D:/a', updatedAt: '2026-12-24T01:00:00.000Z', time: '2026-12-24T01:00:00.000Z', running: true, blank: false, origin: 'user' })
  assert.deepEqual({ total: sessions.total, running: sessions.running, blank: sessions.blank }, { total: 2, running: 1, blank: 1 })

  const plugins = await run('dsh', { kind: 'plugins' }, { ctx })
  assert.deepEqual(plugins.plugins, [
    { id: 'p1', name: '插件一', version: '1.0.0', enabled: true },
    { id: 'p2', name: '插件二', version: null, enabled: false },
    { id: 'p3', name: 'p3', version: null, enabled: true }
  ])
  assert.deepEqual(plugins.bundles, [{ id: '@x/bundle', name: '@x/bundle', version: '0.1.0', enabled: null }])
  assert.deepEqual({ pluginCount: plugins.pluginCount, bundleCount: plugins.bundleCount, enabled: plugins.enabled }, { pluginCount: 3, bundleCount: 1, enabled: 2 })
})

/** 只提供会话列表的 ctx */
const sessionCtx = items => stubCtx({ sessionController: { list: async () => ({ items }) } })

test('dsh：会话标题取列表项的投影，取不到依次退回 title 与「未命名会话」', async () => {
  const at = '2026-12-24T01:00:00Z'
  const titleOf = async item => (await run('dsh', { kind: 'sessions' }, { ctx: sessionCtx([{ sessionId: 's', updatedAt: at, ...item }]) })).items[0].title
  const hints = title => ({ kind: 'cached', asOfSeq: 3, values: { title } })
  assert.equal(await titleOf({ projections: hints('投影标题'), title: '旧字段' }), '投影标题')
  assert.equal(await titleOf({ projections: hints(null), title: '旧字段' }), '旧字段', '还没有标题时投影是 null')
  assert.equal(await titleOf({ projections: { kind: 'cached', asOfSeq: 0, values: {} }, title: '旧字段' }), '旧字段')
  for (const projections of [undefined, null, 'x', {}, { values: null }, hints(null), hints('   '), hints({ title: '对象' })]) {
    assert.equal(await titleOf({ projections }), '未命名会话', JSON.stringify(projections))
  }
})

test('dsh：会话先过滤、再排序、最后截取；计数按过滤前的全量；取值不对时报错', async () => {
  const day = n => `2026-12-${String(n).padStart(2, '0')}T00:00:00Z`
  const ctx = sessionCtx([
    { sessionId: 'old-run', updatedAt: day(1), running: true },
    { sessionId: 'new', updatedAt: day(20) },
    { sessionId: 'blank-new', updatedAt: day(22), blank: true },
    { sessionId: 'mid-run', updatedAt: day(5), running: true },
    { sessionId: 'mid', updatedAt: day(10) },
    { sessionId: 'child', updatedAt: day(23), running: true, origin: 'subagent' }
  ])
  const read = async config => {
    const out = await run('dsh', { kind: 'sessions', ...config }, { ctx })
    assert.deepEqual([out.total, out.running, out.blank], [5, 2, 1], '计数不随配置变化')
    return out.items.map(item => item.id)
  }
  const byTime = ['blank-new', 'new', 'mid', 'mid-run', 'old-run']
  assert.deepEqual(await read({}), byTime, '缺省保持旧行为：只按最近更新，含空白会话')
  assert.deepEqual(await read({ sort: 'updated', excludeBlank: false }), byTime)
  assert.deepEqual(await read({ sort: 'running-updated' }), ['mid-run', 'old-run', 'blank-new', 'new', 'mid'])
  assert.deepEqual(await read({ sort: 'running-updated', excludeBlank: true, limit: 3 }), ['mid-run', 'old-run', 'new'], '先排后截：最旧的运行中会话不会被截掉')
  assert.deepEqual(await read({ excludeBlank: true, limit: 1 }), ['new'], '先过滤后截：空白会话不占名额')
  for (const sort of ['', 'running', 1, ['updated']]) await rejectsWith(run('dsh', { kind: 'sessions', sort }, { ctx }), /sort 必须是 updated、running-updated 之一/)
  for (const excludeBlank of ['true', 1, {}]) await rejectsWith(run('dsh', { kind: 'sessions', excludeBlank }, { ctx }), /excludeBlank 必须是/)
})

test('dsh：服务缺失、形状不对或调用出错时给出明确的错误', async () => {
  const missing = /当前 DSH 未提供该数据/
  for (const kind of ['schedules', 'workspaces', 'sessions', 'plugins']) {
    await rejectsWith(run('dsh', { kind }, { ctx: stubCtx({}) }), missing)
    await rejectsWith(run('dsh', { kind }, { ctx: {} }), missing)
    await rejectsWith(run('dsh', { kind }, {}), missing)
  }
  await rejectsWith(run('dsh', { kind: 'sessions' }, { ctx: { get () { throw new Error('service not found') } } }), missing)
  await rejectsWith(run('dsh', { kind: 'workspaces' }, { ctx: stubCtx({ workspaceRegistry: {} }) }), missing)
  await rejectsWith(run('dsh', { kind: 'workspaces' }, { ctx: stubCtx({ workspaceRegistry: { list () { throw new Error('内部错误') } } }) }), /读取 DSH 数据失败：内部错误/)
  await rejectsWith(run('dsh', { kind: 'everything' }, { ctx: stubCtx({}) }), /kind 必须是/)
  await rejectsWith(run('dsh', null, { ctx: stubCtx({}) }), /kind 必须是/)

  // 返回值不是预期形状：当作空列表，不抛错
  const odd = await run('dsh', { kind: 'workspaces' }, { ctx: stubCtx({ workspaceRegistry: { list: () => 'nope' } }) })
  assert.deepEqual(odd, { items: [], total: 0 })
  // 插件包列表取不到不影响插件列表
  const partial = await run('dsh', { kind: 'plugins' }, { ctx: stubCtx({ pluginManager: { listPlugins: () => [{ id: 'p1' }] } }) })
  assert.deepEqual({ pluginCount: partial.pluginCount, bundleCount: partial.bundleCount }, { pluginCount: 1, bundleCount: 0 })
})
