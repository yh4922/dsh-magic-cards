/*
 * @Description: 审计修复（共用逻辑）的回归测试：只展开 params / secret 的模板函数、无字段引用与密钥位置的校验、密钥使用目标、times 定时的间距、AI 缺省定时、boardId、规则里的页面端动作、提取规则的规模上限
 * @Author: Yohann
 * @Date: 2026-12-24 22:40:00
 * @FilePath: /test/shared-audit.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EXTRACT_KEYS_MAX, MIN_INTERVAL_SEC, SELECTOR_MAX, TIMES_MAX } from '../src/shared/limits.js'
import { validateSchedule } from '../src/shared/schedule.js'
import {
  ACTION_TYPES,
  AI_DEFAULT_SCHEDULE,
  DEFAULT_BOARD_ID,
  RULE_ACTION_TYPES,
  SECRET_FIELDS,
  SECRET_KIND,
  SECRET_LOCAL_TARGET,
  normalizeCard,
  pinnedOrigin,
  secretUsage,
  secretUses,
  secretUseText,
  sensitiveItems,
  validateCard
} from '../src/shared/spec.js'
import { expandParams, expandSecrets, renderDeep } from '../src/shared/template.js'

const NOW = Date.UTC(2026, 11, 24, 3, 20, 0)

/** 一张合法的基础卡片：一个密钥参数、一个普通参数、一个静态数据源 */
const base = (over = {}) => normalizeCard({
  id: 'c_audit',
  title: '审计',
  params: { schema: [{ key: 'token', label: '接口令牌', type: 'secret' }, { key: 'host', type: 'text' }], values: { host: 'api.example.com' } },
  sources: [{ id: 'main', type: 'static', config: { value: { price: 1 } } }],
  ...over
}, { now: NOW })

/** 校验并返回 [path, message] 列表 */
const errorsOf = card => validateCard(card).errors.map(error => [error.path, error.message])
const pathsOf = card => validateCard(card).errors.map(error => error.path)

test('expandParams：只展开带字段的 params 引用，无字段的 {{params}} 与其余引用保持字面', () => {
  const params = { a: 'A', n: 3, obj: { k: 1 }, tpl: '{{params.a}}|{{secret.t}}|{{main.x}}' }
  assert.equal(expandParams('{{params.a}}-{{ params.n }}-{{params.missing}}-{{params.obj}}', params), 'A-3--{"k":1}')
  assert.equal(expandParams('{{params}}', params), '{{params}}', '无字段的引用不展开：不会变成整个参数对象')
  assert.equal(expandParams('x {{params}} y {{secret}} {{card}} {{secret.t}} {{main.x}} {{card.title}}', params), 'x {{params}} y {{secret}} {{card}} {{secret.t}} {{main.x}} {{card.title}}')
  assert.deepEqual(expandParams({ cmd: '{{params.obj}}', n: '{{params.n}}', none: '{{params.missing}}' }, params), { cmd: { k: 1 }, n: 3, none: null }, '整串引用保留类型，取不到为 null')
  assert.equal(expandParams('{{params.tpl}}', params), '{{params.a}}|{{secret.t}}|{{main.x}}', '只展开一遍：参数值里的花括号原样留下')
  // 与整体渲染的区别正是这次修的问题：renderDeep 会把 {{params}} 渲染成整个对象
  assert.deepEqual(renderDeep('{{params}}', { params }), params)
  // 超过深度上限的子树整体换成 null，不原样放行
  let deep = '{{params.a}}'
  for (let i = 0; i < 40; i++) deep = [deep]
  let node = expandParams(deep, params)
  let depth = 0
  while (Array.isArray(node)) { node = node[0]; depth++ }
  assert.deepEqual([node, depth < 40], [null, true])
  assert.deepEqual(expandParams({ ['__proto__']: 1, ok: '{{params.a}}' }, params), { ok: 'A' })
})

test('expandSecrets：只展开 secret 引用，其余一个字节都不动', () => {
  const secret = { token: 'tok_123456' }
  assert.equal(expandSecrets('Bearer {{secret.token}} {{params.a}} {{main.x}} {{secret}} {{secret.missing}}', secret), 'Bearer tok_123456 {{params.a}} {{main.x}} {{secret}} ')
  assert.equal(expandSecrets('{{ secret.token }}', secret), 'tok_123456')
  assert.deepEqual(expandSecrets({ headers: { a: '{{secret.token}}' }, n: 5 }, secret), { headers: { a: 'tok_123456' }, n: 5 })
  assert.equal(expandSecrets('{{secret.token}}', undefined), null, '没有密钥可用时不会留下原文以外的东西')
})

test('validateCard：拒绝无字段的 {{params}} / {{secret}} / {{card}}，带字段的与整体引用数据源的不受影响', () => {
  assert.deepEqual(validateCard(base()), { ok: true, errors: [] })
  const command = text => base({ sources: [{ id: 'main', type: 'command', config: { command: text } }] })
  assert.deepEqual(errorsOf(command('echo {{params}}')), [['sources', '不能写无字段的 {{params}}：引用必须带字段，如 {{params.键}}']])
  assert.deepEqual(pathsOf(command('echo {{ params }}')), ['sources'])
  assert.deepEqual(pathsOf(base({ onClick: { type: 'command', command: 'echo {{params}}' } })), ['onClick'])
  assert.deepEqual(pathsOf(base({ rules: [{ when: { changed: 'main.price' }, actions: [{ type: 'notify', title: '{{card}}' }] }] })), ['rules'])
  assert.deepEqual(pathsOf(base({ title: '{{params}}' })), ['title'])
  assert.deepEqual(pathsOf(base({ view: { type: 'stack', children: [{ type: 'text', text: '{{card}}' }] } })), ['view'])
  // {{secret}} 无字段：既不是合法引用，也不在允许的位置
  assert.ok(pathsOf(base({ sources: [{ id: 'main', type: 'http', config: { url: 'https://a.example/', headers: { x: '{{secret}}' } } }] })).includes('sources'))

  // 不受影响的写法
  assert.equal(validateCard(command('echo {{params.host}}')).ok, true)
  assert.equal(validateCard(base({ view: { type: 'stack', children: [{ type: 'text', text: '{{main}} {{card.title}} {{params.host}}' }] } })).ok, true, '整体引用一个数据源是现有的合法写法')
  assert.equal(validateCard(base({ view: { type: 'stack', children: [{ type: 'text', text: '{{nope}}' }] } })).ok, true, '引用不存在的数据源按现有规则处理，不在这里报')
  // 数据源真的叫 card 时，{{card}} 就是它的整体数据
  assert.equal(validateCard(base({ sources: [{ id: 'card', type: 'static', config: { value: 1 } }], view: { type: 'stack', children: [{ type: 'text', text: '{{card}}' }] } })).ok, true)
  // 自定义页面的正文是任意的 HTML 与脚本，不查 params / card；密钥引用照样不行
  assert.equal(validateCard(base({ view: { type: 'html', html: '<script>const t = "{{params}} {{card}}"</script>' } })).ok, true)
  assert.deepEqual(pathsOf(base({ view: { type: 'html', html: '<p>{{secret.token}}</p>' } })), ['view'])
})

test('validateCard：{{secret.x}} 只允许出现在 http / html / rss 与 webhook 的地址、请求头、请求体，以及 command 的命令里', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(SECRET_FIELDS)), {
    source: { http: ['url', 'headers', 'body'], html: ['url', 'headers', 'body'], rss: ['url', 'headers', 'body'], command: ['command'] },
    action: { webhook: ['url', 'headers', 'body'], command: ['command'] }
  })
  const ref = '{{secret.token}}'
  const allowed = base({
    sources: [
      { id: 'api', type: 'http', config: { url: `https://{{params.host}}/v1?k=${ref}`, headers: { authorization: `Bearer ${ref}` }, body: { key: ref }, method: 'POST' } },
      { id: 'page', type: 'html', config: { url: 'https://a.example/', headers: { cookie: `sid=${ref}` }, extract: { t: 'h1' } } },
      { id: 'feed', type: 'rss', config: { url: `https://a.example/feed?token=${ref}` } },
      { id: 'sh', type: 'command', config: { command: `curl -H "x: ${ref}" https://a.example/` } }
    ],
    onClick: { type: 'webhook', url: `https://hooks.example/services/${ref}`, headers: { 'x-key': ref }, body: { k: ref } },
    rules: [{ when: { changed: 'api.x' }, actions: [{ type: 'command', command: `notify.cmd ${ref}` }] }]
  })
  assert.deepEqual(errorsOf(allowed), [])

  const source = (type, config) => base({ sources: [{ id: 'main', type, config }] })
  const action = item => base({ onClick: item })
  /** @type {Array<[string, any, string]>} 说明、卡片、出错的路径 */
  const denied = [
    ['link 动作', action({ type: 'link', url: `https://a.example/?k=${ref}` }), 'onClick.url'],
    ['notify 动作', action({ type: 'notify', title: 't', body: ref }), 'onClick.body'],
    ['email 动作', action({ type: 'email', to: 'a@example.com', text: ref }), 'onClick.text'],
    ['session 动作', action({ type: 'session', prompt: `用 ${ref} 查一下` }), 'onClick.prompt'],
    ['command 动作的 cwd', action({ type: 'command', command: 'dir', cwd: ref }), 'onClick.cwd'],
    ['webhook 动作的 method', action({ type: 'webhook', url: 'https://a.example/', method: ref }), 'onClick.method'],
    ['ai 数据源', source('ai', { prompt: `令牌是 ${ref}` }), 'sources.0.config.prompt'],
    ['browser 数据源', source('browser', { url: `https://a.example/?k=${ref}`, extract: { t: 'h1' } }), 'sources.0.config.url'],
    ['file 数据源', source('file', { path: `C:/${ref}.txt` }), 'sources.0.config.path'],
    ['static 数据源', source('static', { value: { text: ref } }), 'sources.0.config.value'],
    ['http 数据源的 extract', source('http', { url: 'https://a.example/', extract: { a: ref } }), 'sources.0.config.extract'],
    ['command 数据源的 cwd', source('command', { command: 'dir', cwd: ref }), 'sources.0.config.cwd'],
    ['视图里的文字', base({ view: { type: 'stack', children: [{ type: 'text', text: ref }] } }), 'view'],
    ['按钮上的 notify', base({ view: { type: 'stack', children: [{ type: 'button', label: 'x', action: { type: 'notify', title: ref } }] } }), 'view.children.0.action.title'],
    ['规则里的 notify', base({ rules: [{ when: { changed: 'main.price' }, actions: [{ type: 'notify', title: 't', body: ref }] }] }), 'rules.0.actions.0.body'],
    ['标题', base({ title: `x ${ref}` }), 'title'],
    ['参数取值', base({ params: { schema: [{ key: 'token', type: 'secret' }, { key: 'note', type: 'text' }], values: { note: ref } } }), 'params']
  ]
  for (const [label, card, path] of denied) {
    const errors = errorsOf(card)
    assert.deepEqual(errors.map(error => error[0]), [path], `${label}：${JSON.stringify(errors)}`)
    assert.match(errors[0][1], /不能引用 \{\{secret\.…\}\}/, label)
    assert.match(errors[0][1], /密钥只(能|在)/, `${label}：错误信息说明原因`)
  }
  // 参数值也是规格的一部分：把密钥引用藏在参数里再带进通知，一样拦得住（按展开参数后的内容查）
  const smuggled = base({ params: { schema: [{ key: 'token', type: 'secret' }, { key: 'note', type: 'text' }], values: { note: ref } }, onClick: { type: 'notify', title: '{{params.note}}' } })
  assert.deepEqual(pathsOf(smuggled).sort(), ['onClick.title', 'params'])
})

test('validateCard：用到密钥的请求，地址的源必须能确定——不能来自密钥或数据源的数据', () => {
  const http = url => base({ sources: [{ id: 'api', type: 'http', config: { url, headers: { authorization: 'Bearer {{secret.token}}' } } }] })
  const hook = url => base({ onClick: { type: 'webhook', url, headers: { 'x-key': '{{secret.token}}' } } })
  for (const url of ['{{secret.token}}', 'https://{{secret.token}}/x', 'https://a.example{{main.tail}}', 'https://{{main.host}}/x', 'https://a.example:{{secret.token}}/', 'ftp://a.example/', 'not a url']) {
    assert.deepEqual(pathsOf(http(url)), ['sources.0.config.url'], url)
    assert.deepEqual(pathsOf(hook(url)), ['onClick.url'], url)
  }
  assert.match(errorsOf(http('{{secret.token}}'))[0][1], /协议、主机与端口必须写死或来自参数/)
  for (const url of ['https://a.example/x/{{secret.token}}', 'https://a.example/?k={{secret.token}}&p={{main.price}}', 'https://{{params.host}}:8443/{{main.id}}', 'http://127.0.0.1:8080/#{{secret.token}}']) {
    assert.deepEqual(pathsOf(http(url)), [], url)
    assert.deepEqual(pathsOf(hook(url)), [], url)
  }
  // 没用密钥的请求不受这条限制（webhook 的源另有执行时的检查）
  assert.equal(validateCard(base({ sources: [{ id: 'api', type: 'http', config: { url: 'https://{{main.host}}/x' } }] })).ok, true)
})

test('pinnedOrigin / secretUsage：目标是展开参数后地址的「协议 + 主机 + 端口」，命令记为 local-command', () => {
  assert.equal(pinnedOrigin('https://api.example.com/v1?k={{secret.t}}'), 'https://api.example.com')
  assert.equal(pinnedOrigin('  http://10.0.0.2:8080/x/{{main.id}}  '), 'http://10.0.0.2:8080')
  assert.equal(pinnedOrigin('https://API.Example.com:443/'), 'https://api.example.com', '默认端口省略、主机名小写')
  // M9 复核后收紧：用户名、密码也在「决定源的那一段」里，那里留着引用就判为无法确定（原先这一条的期望是 https://a.example）。
  // 地址里带账号的请求 fetch 本来就不发，这个写法从来没有真的工作过
  assert.equal(pinnedOrigin('https://user:{{secret.pw}}@a.example/'), null)
  for (const bad of ['{{secret.u}}', 'https://{{secret.h}}/', 'https://a.example{{main.x}}', 'https://a.example@{{main.h}}/', '', 5, null, 'file:///etc/passwd']) assert.equal(pinnedOrigin(bad), null, String(bad))

  const params = { host: 'api.example.com' }
  const headers = { a: '{{secret.token}}', b: '{{secret.other.x}}' }
  assert.deepEqual(secretUsage('source', 'http', { url: ' https://{{params.host}}/v1 ', headers }, params), { keys: ['token', 'other'], target: 'https://api.example.com', request: { type: 'http', method: 'GET', url: 'https://api.example.com/v1', headers, body: null }, errors: [] })
  assert.deepEqual(secretUsage('action', 'command', { type: 'command', command: 'x {{secret.token}}' }, params), { keys: ['token'], target: SECRET_LOCAL_TARGET, request: null, errors: [] })
  assert.deepEqual(secretUsage('source', 'http', { url: 'https://a.example/' }, params), { keys: [], target: null, request: null, errors: [] }, '没用密钥就没有目标')
  assert.deepEqual(secretUsage('source', 'http', null, params), { keys: [], target: null, request: null, errors: [] })
  // 请求的形态：方法取大写，缺省 http 为 GET、webhook 为 POST；html / rss 只会发 GET，写了别的也不作数
  const shape = (scope, type, target) => secretUsage(scope, type, { url: 'https://a.example/?k={{secret.token}}', ...target }, params).request
  assert.deepEqual(shape('source', 'http', { method: ' patch ', body: { n: '{{main.n}}' } }), { type: 'http', method: 'PATCH', url: 'https://a.example/?k={{secret.token}}', headers: null, body: { n: '{{main.n}}' } })
  assert.equal(shape('action', 'webhook', { type: 'webhook' }).method, 'POST')
  assert.equal(shape('action', 'webhook', { type: 'webhook', method: 'get' }).method, 'GET')
  assert.deepEqual(['html', 'rss'].map(type => shape('source', type, { method: 'POST' }).method), ['GET', 'GET'])
  assert.equal(shape('source', 'http', { method: 5 }).method, 'GET', '不是字符串的方法执行时也按缺省处理')
  const denied = secretUsage('action', 'notify', { type: 'notify', title: '{{secret.token}}' }, params)
  assert.deepEqual([denied.keys, denied.target, denied.request, denied.errors.map(error => error.field)], [[], null, null, ['title']])
})

test('secretUses / sensitiveItems：发请求的位置逐条列出（同源也不合并），本机命令合并为一项、where 取第一个位置；密钥项排在 html 之前', () => {
  const ref = '{{secret.token}}'
  const card = base({
    params: { schema: [{ key: 'token', label: ' 接口令牌 ', type: 'secret' }, { key: 'other', type: 'secret' }, { key: 'host', type: 'text' }], values: { host: 'api.example.com' } },
    sources: [
      { id: 'a', type: 'http', config: { url: 'https://{{params.host}}/v1', headers: { authorization: `Bearer ${ref}` } } },
      { id: 'b', type: 'http', config: { url: 'https://api.example.com/v2?k={{secret.other}}', headers: { authorization: `Bearer ${ref}` } } },
      { id: 'c', type: 'rss', config: { url: `http://10.0.0.2:8080/feed?t=${ref}` } },
      { id: 'd', type: 'command', config: { command: `tool --key ${ref}` } }
    ],
    onClick: { type: 'webhook', url: 'https://api.example.com/hook', headers: { 'x-key': ref } },
    rules: [{ id: 'r1', when: { changed: 'a.x' }, actions: [{ type: 'command', command: `say ${ref}` }, { type: 'webhook', url: `https://hooks.example/${ref}` }] }],
    view: { type: 'html', html: '<p>x</p>' }
  })
  assert.deepEqual(errorsOf(card), [])
  assert.deepEqual(secretUses(card).map(({ request, ...rest }) => ({ ...rest, request: request && `${request.type} ${request.method} ${request.url}` })), [
    { key: 'token', target: 'https://api.example.com', where: 'sources.a', label: '接口令牌', request: 'http GET https://api.example.com/v1' },
    // 同一个密钥、同一个源、另一个位置：各是各的一项
    { key: 'other', target: 'https://api.example.com', where: 'sources.b', label: 'other', request: 'http GET https://api.example.com/v2?k={{secret.other}}' },
    { key: 'token', target: 'https://api.example.com', where: 'sources.b', label: '接口令牌', request: 'http GET https://api.example.com/v2?k={{secret.other}}' },
    { key: 'token', target: 'http://10.0.0.2:8080', where: 'sources.c', label: '接口令牌', request: 'rss GET http://10.0.0.2:8080/feed?t={{secret.token}}' },
    { key: 'token', target: 'local-command', where: 'sources.d', label: '接口令牌', request: null },
    { key: 'token', target: 'https://api.example.com', where: 'onClick', label: '接口令牌', request: 'webhook POST https://api.example.com/hook' },
    // 规则里的命令也用了这个密钥：并在上面「本机命令」那一项里
    { key: 'token', target: 'https://hooks.example', where: 'rules.r1.actions.1', label: '接口令牌', request: 'webhook POST https://hooks.example/{{secret.token}}' }
  ])
  assert.deepEqual(secretUses(card)[0].request, { type: 'http', method: 'GET', url: 'https://api.example.com/v1', headers: { authorization: `Bearer ${ref}` }, body: null })
  const items = sensitiveItems(card)
  assert.deepEqual(items.map(item => item.kind), ['command', 'webhook', 'command', 'webhook', 'secret', 'secret', 'secret', 'secret', 'secret', 'secret', 'secret', 'html'])
  assert.deepEqual(items.filter(item => item.kind === SECRET_KIND)[0], { kind: 'secret', where: 'sources.a', key: 'token', target: 'https://api.example.com', value: '密钥「接口令牌」 → GET https://api.example.com/v1' })
  assert.equal(secretUseText('令牌', SECRET_LOCAL_TARGET), '密钥「令牌」 → 本机命令')
  assert.equal(secretUseText('令牌', 'https://a.example', { method: 'PUT', url: 'https://a.example/x' }), '密钥「令牌」 → PUT https://a.example/x')
  assert.equal(secretUseText('令牌', 'https://a.example'), '密钥「令牌」 → https://a.example')
  // 改参数就换了目标；用法不合规的位置不产生条目
  card.params.values.host = 'evil.example'
  assert.equal(secretUses(card)[0].target, 'https://evil.example')
  assert.deepEqual(secretUses(base({ onClick: { type: 'notify', title: ref } })), [])
  assert.deepEqual(secretUses(base({ onClick: { type: 'webhook', url: ref } })), [], '目标无法确定的不产生条目（校验会拦住）')
  assert.deepEqual(secretUses(null), [])
})

test('validateSchedule：times 最多 24 个时刻，按一周展开后相邻两次的间距不得小于该类型的最小间隔', () => {
  const times = list => ({ mode: 'times', times: list })
  const daily = at => ({ days: 'daily', at })
  assert.equal(TIMES_MAX, 24)
  assert.deepEqual(validateSchedule(times(Array.from({ length: 25 }, (_, i) => daily(`${String(i % 24).padStart(2, '0')}:00`))), 'http'), ['times 最多写 24 个时刻'])
  assert.deepEqual(validateSchedule(times(Array.from({ length: 24 }, (_, i) => daily(`${String(i).padStart(2, '0')}:00`))), 'ai'), [], '每小时一次，24 个')

  // ai 最短 30 分钟：以前把时刻挤在一起就绕过去了
  assert.equal(MIN_INTERVAL_SEC.ai, 1800)
  assert.deepEqual(validateSchedule(times([daily('09:00'), daily('09:10')]), 'ai'), ['相邻两次定时之间不能小于 30 分钟（数据源类型 ai）'])
  assert.deepEqual(validateSchedule(times([daily('09:00'), daily('09:30')]), 'ai'), [])
  assert.deepEqual(validateSchedule(times([daily('09:00'), daily('09:29')]), 'ai').length, 1)
  // 跨天、跨周的回绕也算：23:50 与次日 00:05 只隔 15 分钟
  assert.equal(validateSchedule(times([daily('23:50'), daily('00:05')]), 'ai').length, 1)
  assert.equal(validateSchedule(times([{ days: [7], at: '23:50' }, { days: [1], at: '00:05' }]), 'ai').length, 1, '周日深夜到周一凌晨')
  assert.deepEqual(validateSchedule(times([{ days: [1], at: '09:00' }, { days: [2], at: '09:05' }]), 'ai'), [], '不在同一天的不算挨着')
  // 不同写法落在同一时刻的算一次
  assert.deepEqual(validateSchedule(times([daily('09:00'), { days: [1, 2], at: '09:00' }]), 'ai'), [])
  // browser 最短 5 分钟；最小间隔不到一分钟的类型不可能违反
  assert.equal(validateSchedule(times([daily('08:00'), daily('08:04')]), 'browser').length, 1)
  assert.deepEqual(validateSchedule(times([daily('08:00'), daily('08:05')]), 'browser'), [])
  assert.deepEqual(validateSchedule(times([daily('08:00'), daily('08:01')]), 'http'), [])
  assert.deepEqual(validateSchedule(times([daily('08:00'), daily('08:01')])), [], '类型未知时不查间距')
  // 格式错误优先报，不叠加间距错误
  assert.deepEqual(validateSchedule(times([daily('9:00'), daily('09:01')]), 'ai'), ['times.0.at 必须是 HH:mm 格式的合法时刻'])
  // 经卡片校验报在 schedule 上
  const card = base({ sources: [{ id: 'main', type: 'ai', config: { prompt: '总结' }, schedule: times([daily('09:00'), daily('09:10')]) }] })
  assert.deepEqual(pathsOf(card), ['sources.0.schedule'])
})

test('normalizeCard：ai 数据源缺省每天 09:00，其他类型缺省仅手动；写了定时的不动', () => {
  const card = base({
    sources: [
      { id: 'sum', type: 'ai', config: { prompt: '总结' } },
      { id: 'api', type: 'http', config: { url: 'https://a.example/' } },
      { id: 'own', type: 'ai', config: { prompt: 'x' }, schedule: { mode: 'manual' } }
    ]
  })
  assert.deepEqual(card.sources.map(source => source.schedule), [{ mode: 'times', times: [{ days: 'daily', at: '09:00' }] }, { mode: 'manual' }, { mode: 'manual' }])
  assert.deepEqual(JSON.parse(JSON.stringify(AI_DEFAULT_SCHEDULE)), { mode: 'times', times: [{ days: 'daily', at: '09:00' }] })
  assert.notEqual(card.sources[0].schedule, AI_DEFAULT_SCHEDULE, '每张卡片拿到的是自己的副本')
  assert.deepEqual(validateCard(card), { ok: true, errors: [] })
  assert.deepEqual(normalizeCard(card, { now: NOW }), card, '归一化仍然幂等')
})

test('normalizeCard / validateCard：boardId 缺省 default，归一化时保留，字符集与卡片 id 相同、最长 40', () => {
  assert.equal(DEFAULT_BOARD_ID, 'default')
  assert.equal(base().boardId, 'default')
  assert.equal(base({ boardId: '  work_2-b ' }).boardId, 'work_2-b')
  assert.equal(base({ boardId: '   ' }).boardId, 'default')
  assert.equal(base({ boardId: null }).boardId, 'default')
  assert.deepEqual(Object.keys(base()).slice(6, 9), ['projectId', 'boardId', 'skin'], '位置固定在 projectId 之后')
  for (const bad of ['a b', '看板', 'x'.repeat(41), 'a/b', 7, ['x']]) {
    assert.deepEqual(pathsOf(base({ boardId: bad })), ['boardId'], JSON.stringify(bad))
  }
  assert.equal(validateCard(base({ boardId: 'x'.repeat(40) })).ok, true)
  const legacy = base()
  delete legacy.boardId
  assert.equal(validateCard(legacy).ok, true, '没经归一化的老规格缺这个字段不算错')
})

test('validateCard：规则的动作不能是 detail / link；onClick 与按钮不受影响', () => {
  assert.deepEqual(RULE_ACTION_TYPES, ['session', 'notify', 'webhook', 'email', 'command'])
  assert.deepEqual(ACTION_TYPES.filter(type => !RULE_ACTION_TYPES.includes(type)), ['detail', 'link', 'refresh', 'popup', 'openSession'])
  const rule = actions => base({ rules: [{ when: { changed: 'main.price' }, actions }] })
  const errors = errorsOf(rule([{ type: 'notify', title: 't' }, { type: 'detail' }, { type: 'link', url: 'https://a.example/' }]))
  assert.deepEqual(errors.map(error => error[0]), ['rules.0.actions.1.type', 'rules.0.actions.2.type'])
  assert.match(errors[0][1], /不能是 detail/)
  assert.match(errors[0][1], /要有人在页面前/, '错误信息说明原因')
  assert.match(errors[1][1], /session、notify、webhook、email、command/)
  assert.equal(validateCard(rule([{ type: 'notify', title: 't' }])).ok, true)
  const elsewhere = base({
    onClick: { type: 'link', url: 'https://a.example/' },
    view: { type: 'stack', children: [{ type: 'button', label: '看', action: { type: 'detail' } }, { type: 'button', label: '开', action: { type: 'link', url: 'https://a.example/' } }] }
  })
  assert.deepEqual(validateCard(elsewhere), { ok: true, errors: [] })
})

test('validateCard：html / browser 的 extract 最多 30 项，选择器最长 300 个字符', () => {
  assert.deepEqual([EXTRACT_KEYS_MAX, SELECTOR_MAX], [30, 300])
  const many = count => Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, 'h1']))
  for (const type of ['html', 'browser']) {
    const card = extract => base({ sources: [{ id: 'main', type, config: { url: 'https://a.example/', extract } }] })
    assert.equal(validateCard(card(many(30))).ok, true, type)
    assert.deepEqual(errorsOf(card(many(31))), [['sources.0.config.extract', 'extract 最多 30 项']], type)
    assert.equal(validateCard(card({ a: 'x'.repeat(300), b: { selector: 'y'.repeat(300), all: true } })).ok, true, type)
    assert.deepEqual(errorsOf(card({ a: 'x'.repeat(301), b: { selector: 'y'.repeat(301) }, c: 'ok' })), [
      ['sources.0.config.extract.a', '选择器不能超过 300 个字符'],
      ['sources.0.config.extract.b', '选择器不能超过 300 个字符']
    ], type)
  }
  // http 的 extract 是取值路径，不是选择器，不受这条限制
  assert.equal(validateCard(base({ sources: [{ id: 'main', type: 'http', config: { url: 'https://a.example/', extract: many(40) } }] })).ok, true)
})
