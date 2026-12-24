/*
 * @Description: AI 工具测试：定义的形态、各工具的成功与失败结果、明文密钥拦截、试跑的拒绝与压缩，以及按会话 / 全局两种注册方式与降级
 * @Author: Yohann
 * @Date: 2026-12-24 18:40:00
 * @FilePath: /test/host-tools.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createAuthz } from '../src/host/authz.js'
import { createCardService } from '../src/host/cards.js'
import { createHistory } from '../src/host/history.js'
import { createRegistry } from '../src/host/registry.js'
import { createScheduler } from '../src/host/scheduler.js'
import { findSecretIssues, isSecretName } from '../src/host/secretlint.js'
import { REFERENCE_TOPICS, readReference } from '../src/host/skill.js'
import { createCardStore } from '../src/host/store.js'
import { DATA_MAX_CHARS, TOOL_PREFIX, createTools, isInsideDir, registerTools, shrinkData } from '../src/host/tools.js'
import { SOURCE_TYPES } from '../src/shared/spec.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-tools-'))
const stores = []
const schedulers = []
after(async () => {
  for (const scheduler of schedulers) scheduler.dispose()
  await Promise.all(stores.map(store => store.flush()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

let seq = 0
const tmpDir = () => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 桩数据源：big 返回一大堆条目，boom 一律失败 */
const stubSources = [
  { type: 'static', describe: {}, run: async config => config.value ?? null },
  { type: 'http', describe: {}, run: async config => ({ url: config.url, price: 12 }) },
  { type: 'rss', describe: {}, run: async () => ({ title: '订阅', items: Array.from({ length: 50 }, (_, i) => ({ title: `第 ${i} 篇`, summary: 'x'.repeat(300) })) }) },
  { type: 'html', describe: {}, run: async () => { throw new Error('请求超时') } },
  { type: 'command', describe: {}, run: async () => { throw new Error('不该被执行') } },
  { type: 'file', describe: {}, run: async () => { throw new Error('不该被执行') } }
]

/** 真实的存储、业务层、调度器与授权闸门，数据源用桩；call 按名字调用工具 */
function setup ({ withScheduler = true } = {}) {
  const dir = tmpDir()
  const devlog = { write: () => true }
  const store = createCardStore({ file: path.join(dir, 'cards.json'), devlog, debounceMs: 60000 })
  store.load()
  stores.push(store)
  let scheduler
  if (withScheduler) {
    const history = createHistory({ file: path.join(dir, 'history.json'), devlog })
    scheduler = createScheduler({ registry: createRegistry(stubSources), history, authz: createAuthz(), devlog })
    schedulers.push(scheduler)
  }
  const cards = createCardService({ store, devlog, scheduler })
  const tools = createTools({ cards, scheduler })
  const call = (name, args, exec) => tools.find(tool => tool.name === `${TOOL_PREFIX}${name}`).execute(args, exec)
  return { cards, scheduler, tools, call }
}

const sample = (over = {}) => ({
  title: '示例',
  tags: ['监控'],
  sources: [{ id: 'main', type: 'static', config: { value: { price: 12 } } }],
  view: { type: 'stack', children: [{ type: 'metric', value: '{{main.price}}' }] },
  ...over
})

test('tools：七个工具，名称带前缀，定义是宿主能直接接受的普通对象', () => {
  const { tools } = setup()
  assert.deepEqual(tools.map(tool => tool.name), ['reference', 'test_source', 'create', 'update', 'get', 'list', 'delete'].map(name => `magic_cards_${name}`))
  for (const tool of tools) {
    assert.ok(tool.description.length >= 10 && tool.description.length <= 400, `${tool.name} 的描述要简洁`)
    assert.equal(tool.parameters.type, 'object')
    assert.equal(tool.parameters.additionalProperties, false)
    assert.equal(typeof tool.parameters.properties, 'object')
    for (const key of tool.parameters.required ?? []) assert.ok(tool.parameters.properties[key], `${tool.name} 的必填参数 ${key} 没有定义`)
    for (const [key, schema] of Object.entries(tool.parameters.properties)) {
      assert.ok(typeof schema.description === 'string' && schema.description.length > 0, `${tool.name}.${key} 缺少说明`)
    }
    assert.equal(typeof tool.output.schema, 'object')
    assert.equal(typeof tool.execute, 'function')
    const blocks = tool.output.render({}, { ok: false, error: 'x', message: 'y' })
    assert.ok(Array.isArray(blocks) && blocks[0].type === 'text' && typeof blocks[0].text === 'string')
  }
  const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]))
  assert.deepEqual(byName.magic_cards_reference.parameters.properties.topic.enum, [...REFERENCE_TOPICS])
  assert.deepEqual(byName.magic_cards_test_source.parameters.properties.type.enum, SOURCE_TYPES)
  assert.match(byName.magic_cards_delete.description, /不可恢复/)
})

test('tools：reference 按主题返回参考文本，渲染给模型的是原文而不是转义后的 JSON', async () => {
  const { call, tools } = setup()
  for (const topic of REFERENCE_TOPICS) {
    const result = await call('reference', { topic })
    assert.deepEqual(result, { ok: true, topic, text: readReference(topic) })
  }
  const reference = tools[0]
  const text = reference.output.render({}, await call('reference', { topic: 'card' }))[0].text
  assert.ok(text.startsWith('# 卡片规格'))
  const bad = await call('reference', { topic: 'nope' })
  assert.equal(bad.ok, false)
  assert.equal(bad.error, 'bad-request')
  assert.match(reference.output.render({}, bad)[0].text, /bad-request/)
  assert.equal((await call('reference')).ok, false, '不带参数也不抛')
})

test('tools：test_source 返回数据与耗时，失败原因如实带回，大结果压缩后仍看得出结构', async () => {
  const { call } = setup()
  const ok = await call('test_source', { type: 'http', config: { url: '{{params.url}}' }, params: { url: 'https://api.example.com/x' } })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.data, { url: 'https://api.example.com/x', price: 12 }, 'params 会展开进 config')
  assert.equal(typeof ok.ms, 'number')
  assert.equal(ok.truncated, undefined)

  const failed = await call('test_source', { type: 'html', config: { url: 'https://example.com' } })
  assert.equal(failed.ok, false)
  assert.equal(failed.error, '请求超时')

  const big = await call('test_source', { type: 'rss', config: { url: 'https://example.com/feed' } })
  assert.equal(big.ok, true)
  assert.equal(big.truncated, true)
  assert.ok(JSON.stringify(big.data).length <= DATA_MAX_CHARS)
  assert.equal(big.data.title, '订阅')
  assert.equal(big.data.items[0].title, '第 0 篇', '保留前几项，字段路径不变')
  assert.match(big.data.items.at(-1), /共 50 项/)

  assert.equal((await call('test_source', { type: 'nope', config: {} })).ok, false)
  assert.equal((await call('test_source', { config: {} })).error, 'bad-request')
})

test('tools：test_source 对 command 与 file 一律拒绝并说明原因，数据源不会被执行', async () => {
  const { call } = setup()
  for (const type of ['command', 'file']) {
    const result = await call('test_source', { type, config: { command: 'whoami', path: 'C:/a.txt' } })
    assert.equal(result.ok, false)
    assert.equal(result.error, 'needs-authorization')
    assert.match(result.message, /授权/)
    assert.match(result.message, /不能试跑/)
  }
  const bare = setup({ withScheduler: false })
  const result = await bare.call('test_source', { type: 'http', config: {} })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'unavailable')
})

test('tools：test_source 拒绝 ai（会消耗额度）；browser 被跳过或不可用时如实标出', async () => {
  const { call } = setup()
  const ai = await call('test_source', { type: 'ai', config: { prompt: '总结' } })
  assert.deepEqual({ ok: ai.ok, error: ai.error }, { ok: false, error: 'not-testable' })
  assert.match(ai.message, /消耗模型额度/)
  assert.match(ai.message, /手动刷新/)

  const outcomes = [
    { ok: false, error: '浏览器未运行，已跳过', skipped: true, ms: 3 },
    { ok: false, error: '需要安装 EGO lite', skipped: true, unavailable: true, ms: 1 },
    { ok: false, error: '浏览器抓取失败：Timeout', ms: 9 }
  ]
  const stub = createTools({ cards: {}, scheduler: { testRun: async () => outcomes.shift() } }).find(tool => tool.name === `${TOOL_PREFIX}test_source`)
  const args = { type: 'browser', config: { url: 'https://a.test/', extract: { t: 'h1' } } }
  assert.deepEqual(await stub.execute(args), { ok: false, error: '浏览器未运行，已跳过', ms: 3, skipped: true })
  assert.deepEqual(await stub.execute(args), { ok: false, error: '需要安装 EGO lite', ms: 1, skipped: true, unavailable: true })
  assert.deepEqual(await stub.execute(args), { ok: false, error: '浏览器抓取失败：Timeout', ms: 9 }, '真正的失败不带这两个标记')
  assert.match(stub.description, /skipped: true/)
})

test('tools：自定义 HTML 视图创建后如实说明要用户在看板上确认一次才会显示', async () => {
  const { call } = setup()
  const page = '<p>{{main.price}}</p>'
  const made = await call('create', { card: sample({ title: '自定义', view: { type: 'html', html: page } }) })
  assert.equal(made.ok, true, JSON.stringify(made))
  assert.deepEqual(made.pendingAuth.map(({ fingerprint, ...rest }) => rest), [{ kind: 'html', where: 'view', value: page }])
  assert.match(made.note, /自定义 HTML 视图/)
  assert.match(made.note, /确认一次之后才会显示/)
  assert.match(made.note, /无法代为确认/)
  assert.equal(/项内容要用户本人在看板上授权/.test(made.note), false, '只有自定义页面时不说「有 N 项内容要授权后才会执行」')

  const both = await call('update', { id: made.id, patch: { sources: [{ id: 'main', type: 'command', config: { command: 'whoami' } }] } })
  assert.equal(both.ok, true, JSON.stringify(both))
  assert.deepEqual(both.pendingAuth.map(item => item.kind), ['command', 'html'])
  assert.match(both.note, /有 1 项内容要用户本人在看板上授权/)
  assert.match(both.note, /自定义 HTML 视图/)
})

test('tools：create 成功返回 id、标题、待授权与待填密钥，创建者强制为 ai', async () => {
  const { call, cards } = setup()
  const plain = await call('create', { card: sample({ id: 'c_fake', createdBy: 'user', createdAt: '2020-01-01T00:00:00.000Z', version: 9 }) })
  assert.equal(plain.ok, true)
  assert.match(plain.id, /^c_[a-z0-9]{8}$/, '规格里的 id 被忽略，由宿主生成')
  assert.equal(plain.title, '示例')
  assert.deepEqual(plain.layout, { x: 1, y: 1, w: 3, h: 2 })
  assert.deepEqual(plain.pendingAuth, [])
  assert.deepEqual(plain.secrets, [])
  assert.match(plain.note, /左侧「魔法卡片」/)
  const saved = cards.get(plain.id).card
  assert.equal(saved.createdBy, 'ai')
  assert.equal(saved.version, 1)
  assert.notEqual(saved.createdAt, '2020-01-01T00:00:00.000Z')

  const gated = await call('create', {
    card: sample({
      title: '带敏感内容',
      params: { schema: [{ key: 'token', label: '令牌', type: 'secret' }], values: {} },
      sources: [
        { id: 'main', type: 'http', config: { url: 'https://api.example.com/x', headers: { Authorization: 'Bearer {{secret.token}}' } }, schedule: { mode: 'interval', every: 10, unit: 'm' } },
        { id: 'cmd', type: 'command', config: { command: 'git status', cwd: 'D:/repo' } }
      ],
      rules: [{ when: { changed: 'main.price' }, actions: [{ type: 'webhook', url: 'https://example.com/hook' }] }]
    })
  })
  assert.equal(gated.ok, true, JSON.stringify(gated))
  assert.deepEqual(gated.pendingAuth.map(({ fingerprint, ...rest }) => rest), [
    { kind: 'command', where: 'sources.cmd', value: 'git status\nD:/repo' },
    { kind: 'webhook', where: 'rules.r1.actions.0', value: 'https://example.com/hook' },
    // 密钥会被用在哪一次请求里如实列出；AI 无法代为确认
    { kind: 'secret', where: 'sources.main', key: 'token', target: 'https://api.example.com', value: '密钥「令牌」 → GET https://api.example.com/x' }
  ])
  assert.deepEqual(gated.secrets, ['token'])
  assert.match(gated.note, /填写即视为确认/)
  assert.equal(/项密钥的使用位置要用户本人在看板上确认/.test(gated.note), false, '密钥还没填时不另外要求确认：填写的那一刻就确认了')
  assert.match(gated.note, /2 项内容要用户本人在看板上授权/)
  assert.match(gated.note, /无法代为授权/)
  assert.match(gated.note, /密钥参数 token/)
})

test('tools：create 校验失败时返回逐项错误（路径 + 中文原因），不抛异常也不落库', async () => {
  const { call, cards } = setup()
  const result = await call('create', {
    card: {
      title: 'x'.repeat(80),
      skin: 'neon',
      sources: [{ id: 'Main', type: 'http', config: {}, schedule: { mode: 'interval', every: 1, unit: 's' } }],
      view: { type: 'stack', children: [{ type: 'pie' }] }
    }
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'validation')
  assert.match(result.message, /逐项修改/)
  const paths = result.errors.map(item => item.path)
  for (const expected of ['title', 'skin', 'sources.0.id', 'sources.0.schedule', 'view.children.0.type']) {
    assert.ok(paths.includes(expected), `缺少 ${expected} 的错误：${JSON.stringify(result.errors)}`)
  }
  assert.ok(result.errors.every(item => typeof item.message === 'string' && /[\u4e00-\u9fa5]/.test(item.message)))
  assert.equal(cards.count(), 0)

  for (const args of [undefined, null, {}, { card: 'x' }, { card: [] }]) {
    const bad = await call('create', args)
    assert.equal(bad.ok, false)
    assert.equal(bad.error, 'bad-request')
  }
})

test('tools：create 拒绝明文密钥，并提示改用密钥参数', async () => {
  const { call, cards } = setup()
  const http = (config, over = {}) => sample({ sources: [{ id: 'main', type: 'http', config: { url: 'https://api.example.com/x', ...config }, schedule: { mode: 'manual' } }], ...over })
  const cases = [
    ['请求头字面量', http({ headers: { Authorization: 'Bearer abcdef1234567890' } }), 'sources.0.config.headers.Authorization'],
    ['请求头引用普通参数', http({ headers: { 'X-Api-Key': '{{params.apikey}}' } }), 'sources.0.config.headers.X-Api-Key'],
    ['地址参数', http({ url: 'https://api.example.com/x?access_token=abc123' }), 'sources.0.config.url'],
    ['地址里的账号密码', http({ url: 'https://user:hunter2@api.example.com/x' }), 'sources.0.config.url'],
    ['请求体字段', http({ method: 'POST', body: { user: 'a', password: 'hunter2' } }), 'sources.0.config.body.password'],
    ['不叫密钥名但一眼能认出', http({ headers: { 'X-Custom': 'sk-abcdefghijklmnopqrstuv' } }), 'sources.0.config.headers.X-Custom'],
    ['Webhook 地址本身是密钥', sample({ rules: [{ when: { changed: 'main.price' }, actions: [{ type: 'webhook', url: 'https://hooks.slack.com/services/T000/B000/XXXXXXXX' }] }] }), 'rules.0.actions.0.url'],
    ['参数该是密钥却声明成文本', sample({ params: { schema: [{ key: 'apiToken', label: '令牌', type: 'text' }], values: {} } }), 'params.schema.0.type'],
    ['引用了没声明的密钥', http({ headers: { Authorization: 'Bearer {{secret.token}}' } }), 'params.schema'],
    ['密钥写进视图', sample({ params: { schema: [{ key: 'token', type: 'secret' }], values: {} }, view: { type: 'stack', children: [{ type: 'text', text: '{{secret.token}}' }] } }), 'view']
  ]
  for (const [label, card, where] of cases) {
    const result = await call('create', { card })
    assert.equal(result.ok, false, `${label} 应该被拒绝`)
    assert.equal(result.error, 'plain-secret', label)
    assert.ok(result.errors.some(item => item.path === where), `${label}：期望在 ${where} 报错，实际 ${JSON.stringify(result.errors)}`)
  }
  const headerCase = await call('create', { card: cases[0][1] })
  assert.match(headerCase.errors[0].message, /secret/)
  assert.match(headerCase.errors[0].message, /\{\{secret\.参数键\}\}/)
  assert.equal(cards.count(), 0, '被拒绝的规格不落库')

  // 写法正确的不误伤：密钥都走引用，名字里带 key / token 的普通内容照常通过
  const fine = await call('create', {
    card: http({
      url: 'https://api.example.com/x?id={{params.id}}&key=word&token={{secret.token}}',
      headers: { Authorization: 'Bearer {{secret.token}}', Accept: 'application/json' },
      extract: { token: 'json.data.token' }
    }, { params: { schema: [{ key: 'id', type: 'text' }, { key: 'token', type: 'secret' }], values: { id: '7' } } })
  })
  assert.equal(fine.ok, true, JSON.stringify(fine))
  assert.deepEqual(fine.secrets, ['token'])
})

test('secretlint：合法写法不误报，static 内容与提取路径不在检查范围', () => {
  const card = {
    title: '合法',
    params: {
      schema: [{ key: 'id', type: 'text' }, { key: 'user', type: 'secret' }, { key: 'pass', type: 'secret' }, { key: 'token', type: 'secret' }, { key: 'hook', type: 'secret' }],
      values: { id: '7' }
    },
    sources: [
      {
        id: 'main',
        type: 'http',
        config: {
          url: 'https://{{secret.user}}:{{secret.pass}}@api.example.com/x?id={{params.id}}&key=word&token={{secret.token}}',
          headers: { Authorization: 'Bearer {{secret.token}}', Accept: 'application/json', 'X-Trace': 'Basic information only' },
          method: 'POST',
          body: { password: '{{secret.pass}}', note: 'token 一词出现在正文里没关系' },
          extract: { token: 'json.data.token', secret: 'json.secret' }
        }
      },
      { id: 'note', type: 'static', config: { value: { password: 'hunter2', text: 'Bearer abcdef1234567890' } } },
      { id: 'cmd', type: 'command', config: { command: 'git log -1 --format=%H' } }
    ],
    view: { type: 'stack', children: [{ type: 'text', text: '{{note.text}} {{main.token}}' }] },
    onClick: { type: 'link', url: 'https://example.com/page?id=3&sign=short' },
    rules: [{ when: { changed: 'main.token' }, actions: [{ type: 'webhook', url: '{{secret.hook}}' }, { type: 'webhook', url: 'https://example.com/hook?from=card' }] }]
  }
  assert.deepEqual(findSecretIssues(card), [])
  assert.deepEqual(findSecretIssues(null), [])
  assert.deepEqual(findSecretIssues({ sources: 'x', rules: [null, { actions: 'y' }], params: { schema: [1, null] } }), [], '结构不对的规格不抛错')
  assert.equal(findSecretIssues({ sources: [{ id: 'c', type: 'command', config: { command: 'curl -H "Authorization: Bearer abcdef1234567890" https://x' } }] })[0].path, 'sources.0.config.command')

  for (const name of ['Authorization', 'proxy-authorization', 'Cookie', 'X-Api-Key', 'apiKey', 'access_token', 'appSecret', 'PASSWORD', 'x-auth-token', 'secretKey']) {
    assert.equal(isSecretName(name), true, name)
  }
  for (const name of ['id', 'itemId', 'keyword', 'tokens_used', 'author', 'monkey', 'url', '']) {
    assert.equal(isSecretName(name), false, name)
  }
})

test('tools：update 只改给出的字段，同样拦明文密钥，失败原因分得清', async () => {
  const { call, cards } = setup()
  const made = await call('create', { card: sample({ params: { schema: [{ key: 'token', type: 'secret' }], values: {} } }) })
  const other = await call('create', { card: sample({ title: '另一张' }) })

  const renamed = await call('update', { id: made.id, patch: { title: '改名', color: 'c3', id: 'c_hack', createdBy: 'user' } })
  assert.equal(renamed.ok, true)
  assert.equal(renamed.id, made.id)
  assert.equal(renamed.title, '改名')
  assert.match(renamed.note, /已修改/)
  assert.equal(cards.get(made.id).card.createdBy, 'ai', '创建者不随修改变化')
  assert.equal(cards.get(made.id).card.sources.length, 1, '没提到的字段不变')

  // 只改 sources 时，密钥参数的声明在原规格里，引用仍然算数
  const withSecret = await call('update', { id: made.id, patch: { sources: [{ id: 'main', type: 'http', config: { url: 'https://api.example.com/x', headers: { Authorization: 'Bearer {{secret.token}}' } } }] } })
  assert.equal(withSecret.ok, true, JSON.stringify(withSecret))
  assert.deepEqual(withSecret.secrets, ['token'])

  const leaked = await call('update', { id: made.id, patch: { sources: [{ id: 'main', type: 'http', config: { url: 'https://api.example.com/x', headers: { Authorization: 'Bearer abcdef1234567890' } } }] } })
  assert.equal(leaked.error, 'plain-secret')
  assert.equal(cards.get(made.id).card.sources[0].config.headers.Authorization, 'Bearer {{secret.token}}', '被拒绝的修改不落库')

  assert.equal((await call('update', { id: made.id, patch: { skin: 'neon' } })).error, 'validation')
  assert.equal((await call('update', { id: made.id, patch: { layout: cards.get(other.id).card.layout } })).error, 'layout-conflict')
  assert.equal((await call('update', { id: 'c_missing', patch: { title: 'x' } })).error, 'not-found')
  assert.equal((await call('update', { id: made.id })).error, 'bad-request')
  assert.equal((await call('update', { patch: {} })).error, 'bad-request')
})

test('tools：get 返回规格与运行态摘要，list 返回精简列表，delete 删除并报出标题', async () => {
  const { call, scheduler } = setup()
  const a = await call('create', {
    card: sample({
      title: '甲',
      sources: [
        { id: 'main', type: 'static', config: { value: { price: 12 } } },
        { id: 'api', type: 'http', config: { url: 'https://api.example.com/x' }, schedule: { mode: 'manual' }, history: { field: 'price' } },
        { id: 'cmd', type: 'command', config: { command: 'whoami' } }
      ]
    })
  })
  const b = await call('create', { card: sample({ title: '乙', tags: ['资讯'], hidden: true, projectId: 'ws_1' }) })
  await scheduler.refresh(a.id)

  const got = await call('get', { id: a.id })
  assert.equal(got.ok, true)
  assert.equal(got.card.id, a.id)
  assert.equal(got.card.title, '甲')
  assert.deepEqual(Object.keys(got.runtime), ['status', 'data', 'historyPoints', 'pendingAuth', 'secrets', 'rules'])
  assert.deepEqual(got.runtime.data.main, { price: 12 })
  assert.equal(got.runtime.status.api.ok, true)
  assert.deepEqual(got.runtime.status.cmd, { ok: false, pending: true, error: '待授权' })
  // 建卡时取一次、手动刷新一次；历史只报点数，不带出整条序列
  assert.equal(got.runtime.historyPoints['api.price'], 2)
  assert.equal(got.runtime.pendingAuth[0].kind, 'command')
  assert.equal((await call('get', { id: 'c_missing' })).error, 'not-found')
  assert.equal((await call('get', {})).error, 'not-found')

  const listed = await call('list', {})
  assert.deepEqual(listed, {
    ok: true,
    total: 2,
    cards: [
      { id: a.id, title: '甲', tags: ['监控'], sourceTypes: ['static', 'http', 'command'], hidden: false, projectId: null },
      { id: b.id, title: '乙', tags: ['资讯'], sourceTypes: ['static'], hidden: true, projectId: 'ws_1' }
    ]
  })

  assert.deepEqual(await call('delete', { id: b.id }), { ok: true, id: b.id, title: '乙' })
  assert.equal((await call('delete', { id: b.id })).error, 'not-found')
  assert.equal((await call('list')).total, 1)
})

test('tools：shrinkData 小数据原样返回，大数据逐级收紧，怎么都放不下时给开头', () => {
  const small = { a: 1, list: [1, 2, 3] }
  assert.deepEqual(shrinkData(small), { data: small, truncated: false })
  const long = shrinkData({ text: 'x'.repeat(20000), n: 1 })
  assert.equal(long.truncated, true)
  assert.equal(long.data.n, 1)
  assert.match(long.data.text, /共 20000 字/)
  const wide = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`key${i}`, i]))
  const cut = shrinkData(wide, 500)
  assert.equal(cut.truncated, true)
  assert.equal(typeof cut.data, 'string')
  assert.match(cut.data, /只显示开头/)
  assert.deepEqual(shrinkData(null), { data: null, truncated: false })
})

/** 伪造宿主：tools 服务按上下文记录注册，事件可手动触发；agent 各自带一个上下文 */
function fakeHost ({ agents = [], workingDirectory = true } = {}) {
  const listeners = new Map()
  const makeRegistry = () => {
    const names = new Set()
    return {
      names,
      register (def) {
        if (names.has(def.name)) throw new Error(`duplicate tool ${def.name}`)
        names.add(def.name)
        return () => names.delete(def.name)
      }
    }
  }
  const global = makeRegistry()
  const host = {
    global,
    listeners,
    live: agents,
    emit: (name, payload) => { for (const listener of listeners.get(name) ?? []) listener(payload) },
    makeAgent (id, cwd, { broken = false } = {}) {
      const registry = makeRegistry()
      const sections = []
      const effects = []
      const services = {
        tools: broken ? undefined : registry,
        systemPrompt: { getSectionOrder: () => 500, section: section => { sections.push(section); return () => sections.splice(sections.indexOf(section), 1) } }
      }
      return {
        id,
        session: { header: { cwd }, liveCwd: cwd },
        registry,
        sections,
        effects,
        ctx: {
          get: name => services[name],
          effect (callback, label) {
            const dispose = callback()
            effects.push(label)
            return dispose
          }
        }
      }
    },
    ctx: {
      get (name) {
        if (name === 'tools') return global
        if (name === 'agents') return { list: () => host.live, get: id => host.live.find(agent => agent.id === id) }
        if (name === 'workingDirectory') return workingDirectory ? { get: session => session.liveCwd } : undefined
        return undefined
      },
      on (name, listener) {
        if (!listeners.has(name)) listeners.set(name, new Set())
        listeners.get(name).add(listener)
        return () => listeners.get(name).delete(listener)
      }
    }
  }
  return host
}

const toolNames = tools => tools.map(tool => tool.name).sort()

test('registerTools：默认只挂到魔法卡片会话的 Agent 上，其他会话与全局都看不到', () => {
  const { tools } = setup()
  const workspaceDir = tmpDir()
  const host = fakeHost()
  const events = []
  const scope = registerTools(host.ctx, { tools, workspaceDir, devlog: { write: (event, data) => events.push({ event, data }) } })
  assert.equal(scope.mode(), 'session')
  assert.equal(scope.count, 7)
  assert.equal(host.global.names.size, 0, '全局不注册')

  const cardAgent = host.makeAgent('s_card', workspaceDir)
  const subAgent = host.makeAgent('s_sub', path.join(workspaceDir, 'nested'))
  const other = host.makeAgent('s_other', path.dirname(workspaceDir))
  for (const agent of [cardAgent, subAgent, other]) {
    host.live.push(agent)
    host.emit('agent/created', { agent, source: 'startup' })
  }
  assert.deepEqual([...cardAgent.registry.names].sort(), toolNames(tools))
  assert.equal(subAgent.registry.names.size, 7, '专用目录的子目录也算')
  assert.equal(other.registry.names.size, 0)
  assert.deepEqual(cardAgent.effects, ['magic-cards: tools'], '经 Agent 自己的 effect 注册，Agent 销毁时随之清理')
  assert.equal(cardAgent.sections.length, 1)
  assert.equal(cardAgent.sections[0].order, 501)
  assert.match(cardAgent.sections[0].text, /magic-cards/)
  assert.equal(other.sections.length, 0)

  // 同一个 Agent 再来一次事件（resume）不会重复注册
  assert.doesNotThrow(() => host.emit('agent/created', { agent: cardAgent, source: 'resume' }))
  assert.equal(cardAgent.registry.names.size, 7)
  assert.doesNotThrow(() => host.emit('agent/created', {}))
  assert.equal(scope.mode(), 'session')

  // Agent 销毁后记录清掉（它上下文里的注册由宿主随上下文一起清理），同一会话重新创建时能再挂上
  cardAgent.registry.names.clear()
  cardAgent.sections.length = 0
  host.emit('agent/disposed', { agent: cardAgent })
  host.emit('agent/created', { agent: cardAgent, source: 'resume' })
  assert.equal(cardAgent.registry.names.size, 7)

  assert.deepEqual(events.filter(item => item.event === 'tools.attached').map(item => [item.data.sessionId, item.data.by]), [['s_card', 'cwd'], ['s_sub', 'cwd'], ['s_card', 'cwd']])
  assert.deepEqual(events[0], { event: 'tools.registered', data: { count: 7, scope: 'session', workspaceDir } })

  scope.dispose()
  assert.equal(cardAgent.registry.names.size, 0, '插件卸载时撤掉各 Agent 上的注册')
  assert.equal(subAgent.registry.names.size, 0)
  assert.equal(cardAgent.sections.length, 0)
  assert.equal(host.listeners.get('agent/created').size, 0)
  assert.equal(scope.mode(), 'none')
})

test('registerTools：已在运行的魔法卡片会话在注册时补挂；markSession 登记的会话按 id 认', () => {
  const { tools } = setup()
  const workspaceDir = tmpDir()
  // 宿主不提供工作目录服务时退回会话头里的目录
  const host = fakeHost({ workingDirectory: false })
  const running = host.makeAgent('s_running', workspaceDir)
  host.live.push(running)
  const scope = registerTools(host.ctx, { tools, workspaceDir })
  assert.equal(running.registry.names.size, 7, '热加载后不会再有 agent/created，要主动补挂')

  // 目录对不上（或宿主没暴露目录）的会话：先登记，Agent 出现时按 id 挂
  const later = host.makeAgent('s_later', undefined)
  scope.markSession('s_later')
  host.live.push(later)
  host.emit('agent/created', { agent: later, source: 'startup' })
  assert.equal(later.registry.names.size, 7)

  // Agent 已经存在时，登记的同时就挂上
  const existing = host.makeAgent('s_existing', undefined)
  host.live.push(existing)
  host.emit('agent/created', { agent: existing, source: 'startup' })
  assert.equal(existing.registry.names.size, 0)
  scope.markSession('s_existing')
  assert.equal(existing.registry.names.size, 7)
  assert.doesNotThrow(() => scope.markSession(''))
  assert.doesNotThrow(() => scope.markSession(null))
  scope.dispose()
})

test('registerTools：excludeSession 撤掉已挂的工具与说明段，之后同一会话不再挂上', () => {
  const { tools } = setup()
  const workspaceDir = tmpDir()
  const host = fakeHost()
  const scope = registerTools(host.ctx, { tools, workspaceDir })

  // 提问会话和建卡会话同在专用目录下，Agent 一创建就会被按目录挂上
  const ask = host.makeAgent('s_ask', workspaceDir)
  host.emit('agent/created', { agent: ask, source: 'startup' })
  assert.equal(ask.registry.names.size, 7)

  scope.excludeSession('s_ask')
  assert.equal(ask.registry.names.size, 0, '已挂的工具立刻撤掉')
  assert.equal(ask.sections.length, 0, '说明段一并撤掉')

  // 之后再来事件（恢复、重建）或被登记，都不会再挂上
  host.emit('agent/created', { agent: ask, source: 'resume' })
  assert.equal(ask.registry.names.size, 0)

  // 先排除、Agent 后出现的顺序同样有效
  scope.excludeSession('s_ask2')
  const ask2 = host.makeAgent('s_ask2', workspaceDir)
  host.emit('agent/created', { agent: ask2, source: 'startup' })
  assert.equal(ask2.registry.names.size, 0)

  assert.doesNotThrow(() => scope.excludeSession(''))
  assert.doesNotThrow(() => scope.excludeSession(null))
  scope.dispose()
})

test('registerTools：按会话注册走不通时退回全局注册，监听里的异常不外抛', () => {
  const { tools } = setup()
  const workspaceDir = tmpDir()
  const events = []
  const devlog = { write: (event, data) => events.push({ event, data }) }

  // Agent 上下文里取不到 tools：这个会话挂不上，改为全局可见
  const host = fakeHost()
  const scope = registerTools(host.ctx, { tools, workspaceDir, devlog })
  const broken = host.makeAgent('s_broken', workspaceDir, { broken: true })
  assert.doesNotThrow(() => host.emit('agent/created', { agent: broken, source: 'startup' }))
  assert.equal(scope.mode(), 'global')
  assert.deepEqual([...host.global.names].sort(), toolNames(tools))
  assert.match(events.at(-1).data.reason, /按会话注册失败/)
  scope.dispose()
  assert.equal(host.global.names.size, 0)

  // 宿主上下文不支持事件监听
  const noEvents = fakeHost()
  delete noEvents.ctx.on
  const second = registerTools(noEvents.ctx, { tools, workspaceDir, devlog })
  assert.equal(second.mode(), 'global')
  assert.equal(noEvents.global.names.size, 7)
  second.dispose()

  // 配置指定全局
  const forced = fakeHost()
  const third = registerTools(forced.ctx, { tools, workspaceDir, scope: 'global', devlog })
  assert.equal(third.mode(), 'global')
  assert.equal(forced.listeners.size, 0, '全局模式不监听 Agent 事件')
  third.dispose()
  assert.equal(forced.global.names.size, 0)
})

test('registerTools：tools 服务缺失或全局注册失败时降级为不注册，不抛异常', () => {
  const { tools } = setup()
  const events = []
  const devlog = { write: (event, data) => events.push({ event, data }) }
  for (const ctx of [{}, { get: () => undefined }, { get: () => ({}) }, { get: () => { throw new Error('x') } }]) {
    const scope = registerTools(ctx, { tools, workspaceDir: tmpRoot, devlog })
    assert.equal(scope.mode(), 'none')
    assert.equal(scope.count, 0)
    assert.doesNotThrow(() => { scope.markSession('s'); scope.dispose() })
  }
  assert.equal(events.filter(item => item.event === 'tools.unavailable').length, 4)

  // 注册到一半失败：已注册的要撤掉，不留半套
  const names = new Set()
  const half = {
    get: () => ({
      register (def) {
        if (names.size === 3) throw new Error('名称冲突')
        names.add(def.name)
        return () => names.delete(def.name)
      }
    })
  }
  const scope = registerTools(half, { tools, workspaceDir: tmpRoot, scope: 'global', devlog })
  assert.equal(scope.mode(), 'none')
  assert.equal(names.size, 0)
  assert.match(events.at(-1).data.reason, /名称冲突/)
})

test('isInsideDir：同一目录或其子目录才算，相邻的同名前缀目录不算', () => {
  const root = tmpDir()
  assert.equal(isInsideDir(root, root), true)
  assert.equal(isInsideDir(path.join(root, 'a', 'b'), root), true)
  assert.equal(isInsideDir(`${root}-other`, root), false)
  assert.equal(isInsideDir(path.dirname(root), root), false)
  assert.equal(isInsideDir(null, root), false)
  assert.equal(isInsideDir('', root), false)
  if (process.platform === 'win32') assert.equal(isInsideDir(root.toUpperCase(), root.toLowerCase()), true)
})
