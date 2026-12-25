/*
 * @Description: shared/spec 的单元测试：归一化默认值与钳制、密钥剔除、各类校验错误、敏感内容提取
 * @Author: Yohann
 * @Date: 2026-12-24 15:40:00
 * @FilePath: /test/shared-spec.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ACTION_TYPES,
  CARD_VERSION,
  COLORS,
  PARAM_TYPES,
  SKINS,
  SOURCE_TYPES,
  WIDGET_TYPES,
  createId,
  normalizeCard,
  publicCard,
  sensitiveItems,
  validateCard
} from '../src/shared/spec.js'

const NOW = Date.UTC(2026, 11, 24, 3, 20, 0)

/** 开发计划第 3 节的示例卡片 */
const example = () => ({
  id: 'c_k3f9a2',
  version: 1,
  title: '显示器到手价',
  showTitle: true,
  icon: 'globe',
  tags: ['监控'],
  projectId: null,
  boardId: 'default',
  skin: 'plain',
  color: 'c3',
  layout: { x: 8, y: 3, w: 3, h: 3 },
  pinned: false,
  hidden: false,
  params: {
    schema: [
      { key: 'url', label: '商品页地址', type: 'url' },
      { key: 'token', label: '比价接口令牌', type: 'secret' }
    ],
    values: { url: 'https://shop.example.com/item/100012345' }
  },
  sources: [
    {
      id: 'main',
      type: 'browser',
      config: { url: '{{params.url}}', extract: { price: { selector: '.price .p-price' } } },
      schedule: { mode: 'interval', every: 6, unit: 'h' },
      history: { field: 'price', max: 500 }
    }
  ],
  view: {
    type: 'stack',
    children: [
      { type: 'metric', value: '{{main.price}}', prefix: '¥' },
      { type: 'line', series: [{ from: 'main.price' }], step: true }
    ]
  },
  popups: [],
  onClick: { type: 'detail' },
  rules: [
    {
      id: 'r1',
      when: { changed: 'main.price' },
      actions: [{ type: 'notify', title: '价格变化', body: '现在是 ¥{{main.price}}' }],
      cooldownMin: 720
    }
  ],
  createdAt: '2026-12-24T03:20:00.000Z',
  updatedAt: '2026-12-24T03:20:00.000Z',
  createdBy: 'ai'
})

/** 在合法卡片上做一处修改后校验，返回出错的 path 列表 */
const pathsOf = mutate => {
  const card = normalizeCard(example(), { now: NOW })
  mutate(card)
  const result = validateCard(card)
  assert.equal(result.ok, result.errors.length === 0)
  for (const error of result.errors) {
    assert.equal(typeof error.path, 'string')
    assert.match(error.message, /[\u4e00-\u9fa5]/, '错误消息用中文')
  }
  return result.errors.map(error => error.path)
}

test('常量：枚举与文档一致', () => {
  assert.equal(CARD_VERSION, 1)
  assert.deepEqual(SKINS, ['plain', 'tint', 'solid', 'image'])
  assert.deepEqual(COLORS, ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])
  assert.deepEqual(PARAM_TYPES, ['text', 'number', 'switch', 'select', 'secret', 'duration', 'url'])
  assert.deepEqual(SOURCE_TYPES, ['static', 'system', 'http', 'file', 'command', 'dsh', 'html', 'rss', 'browser', 'ai'])
  assert.equal(WIDGET_TYPES.length, 20)
  assert.equal(new Set(WIDGET_TYPES).size, 20)
  for (const type of ['metrics', 'caption', 'spacer']) assert.ok(WIDGET_TYPES.includes(type), `组件类型应包含 ${type}`)
  assert.deepEqual(ACTION_TYPES, ['detail', 'link', 'refresh', 'popup', 'openSession', 'session', 'notify', 'webhook', 'email', 'command'])
})

test('createId：前缀 + 下划线 + 8 位小写字母数字', () => {
  assert.match(createId(), /^c_[a-z0-9]{8}$/)
  assert.match(createId('r'), /^r_[a-z0-9]{8}$/)
  const ids = new Set(Array.from({ length: 200 }, () => createId()))
  assert.equal(ids.size, 200)
})

test('normalizeCard：空输入补全全部默认值', () => {
  const card = normalizeCard(undefined, { now: NOW })
  assert.match(card.id, /^c_[a-z0-9]{8}$/)
  const { id, ...rest } = card
  assert.deepEqual(rest, {
    version: 1,
    title: '',
    showTitle: true,
    icon: null,
    tags: [],
    projectId: null,
    boardId: 'default',
    skin: 'plain',
    color: 'c1',
    layout: { x: 1, y: 1, w: 3, h: 2 },
    pinned: false,
    hidden: false,
    params: { schema: [], values: {} },
    sources: [],
    view: { type: 'stack', children: [] },
    popups: [],
    onClick: { type: 'detail' },
    rules: [],
    createdAt: '2026-12-24T03:20:00.000Z',
    updatedAt: '2026-12-24T03:20:00.000Z',
    createdBy: 'user'
  })
  assert.deepEqual(validateCard(card), { ok: true, errors: [] })
  assert.equal(typeof normalizeCard({}).createdAt, 'string', 'now 缺省为当前时间')
})

test('normalizeCard：文档示例归一化后保持不变并通过校验，且不修改入参', () => {
  const input = example()
  const snapshot = JSON.stringify(input)
  const card = normalizeCard(input, { now: NOW })
  assert.deepEqual(card, example())
  assert.equal(JSON.stringify(input), snapshot)
  assert.notEqual(card.sources[0], input.sources[0], '返回的是深拷贝')
  assert.notEqual(card.rules[0].actions, input.rules[0].actions)
  assert.deepEqual(validateCard(card), { ok: true, errors: [] })
  assert.deepEqual(normalizeCard(card, { now: NOW + 1000 }), card, '归一化是幂等的')
})

test('normalizeCard：标题与标签整理、保留 boardId、丢弃未知顶层字段', () => {
  const card = normalizeCard({
    title: '  价格  ',
    tags: [' 监控 ', '', '监控', '  ', '工作', 7, null],
    icon: '  ',
    projectId: ' ws_1 ',
    showTitle: 'yes',
    pinned: true,
    boardId: 'b1',
    __secret: 'x'
  }, { now: NOW })
  assert.equal(card.title, '价格')
  assert.deepEqual(card.tags, ['监控', '工作', '7'])
  assert.equal(card.icon, null)
  assert.equal(card.projectId, 'ws_1')
  assert.equal(card.showTitle, true, '非布尔值回到默认')
  assert.equal(card.pinned, true)
  assert.equal(card.boardId, 'b1', '预留的多看板字段归一化时保留')
  assert.equal('__secret' in card, false)
})

test('normalizeCard：布局取整并钳制', () => {
  const layoutOf = layout => normalizeCard({ layout }, { now: NOW }).layout
  assert.deepEqual(layoutOf({ x: 11, y: 0, w: 4, h: 20 }), { x: 9, y: 1, w: 4, h: 12 })
  assert.deepEqual(layoutOf({ x: -5, y: 3.6, w: 99, h: 0 }), { x: 1, y: 4, w: 12, h: 1 })
  assert.deepEqual(layoutOf({ x: 2.4, y: 2, w: 2.5, h: 1.2 }), { x: 2, y: 2, w: 3, h: 1 })
  assert.deepEqual(layoutOf({ w: 6 }), { x: 1, y: 1, w: 6, h: 2 }, '缺的字段用默认值')
  assert.deepEqual(layoutOf('bad'), { x: 1, y: 1, w: 3, h: 2 })
  assert.deepEqual(layoutOf({ x: 13, y: 1, w: 1, h: 1, extra: true }), { x: 12, y: 1, w: 1, h: 1 }, '只保留 x y w h')
})

test('normalizeCard：secret 类型参数的值从 values 中剔除', () => {
  const card = normalizeCard({
    params: {
      schema: [
        { key: ' url ', type: 'url' },
        { key: 'token', type: 'secret' },
        { key: 'pwd', type: 'secret' }
      ],
      values: { url: 'https://a.example', token: 'sk-123', pwd: 'p', other: 1 }
    }
  }, { now: NOW })
  assert.deepEqual(card.params.values, { url: 'https://a.example', other: 1 })
  assert.equal(card.params.schema[0].key, 'url', 'key 去首尾空白')
  assert.equal(JSON.stringify(card).includes('sk-123'), false)
  assert.equal(validateCard(card).ok, true)
  assert.deepEqual(normalizeCard({ params: 'x' }, { now: NOW }).params, { schema: [], values: {} })
})

test('normalizeCard：数据源与规则补默认值', () => {
  const card = normalizeCard({
    sources: [
      { type: 'http', config: { url: 'https://a.example' } },
      { id: ' cpu ', type: 'system', schedule: { mode: 'interval', every: 2, unit: 's' }, history: { field: 'load' } },
      { type: 'static' }
    ],
    rules: [
      { when: { changed: 'main.x' }, actions: [{ type: 'notify', title: '变了' }] },
      { id: 'r1', when: { changed: 'main.y' } },
      { when: { changed: 'main.z' }, actions: [{ type: 'notify', title: '变了' }], cooldownMin: 0 }
    ]
  }, { now: NOW })
  assert.deepEqual(card.sources[0], { type: 'http', config: { url: 'https://a.example' }, id: 'main', schedule: { mode: 'manual' } })
  assert.equal(card.sources[1].id, 'cpu')
  assert.deepEqual(card.sources[1].history, { field: 'load', max: 500 })
  assert.deepEqual(card.sources[2], { type: 'static', id: 'main', config: {}, schedule: { mode: 'manual' } })
  assert.deepEqual(card.rules.map(rule => rule.id), ['r2', 'r1', 'r3'], '缺的 id 取未占用的最小编号')
  assert.deepEqual(card.rules.map(rule => rule.cooldownMin), [60, 60, 0])
  assert.deepEqual(card.rules[1].actions, [])

  // 两个数据源都缺 id 时都叫 main，由校验报重复；空 actions 也由校验报错
  const paths = validateCard(card).errors.map(error => error.path)
  assert.deepEqual(paths, ['sources.2.id', 'rules.1.actions'])

  // 通知没有标题、按钮上的动作不合法，都在保存时就拦住，而不是等到触发或点击时才失败
  const loose = normalizeCard({
    rules: [{ when: { changed: 'main.x' }, actions: [{ type: 'notify' }] }],
    view: { type: 'stack', children: [{ type: 'button', label: '运行', action: { type: 'webhook' } }, { type: 'button', label: '只是样子' }] }
  }, { now: NOW })
  assert.equal(validateCard(loose).errors.length, 2)
  assert.ok(validateCard(loose).errors.some(error => error.path.endsWith('actions.0.title')))
  assert.ok(validateCard(loose).errors.some(error => error.path === 'view.children.0.action.url'))

  // 按钮上的敏感动作与规则、点击事件一样要列出来授权，排在规则之后、自定义页面之前
  const gated = normalizeCard({
    rules: [{ id: 'r1', when: { changed: 'main.x' }, actions: [{ type: 'webhook', url: 'https://hook.example/a' }] }],
    view: { type: 'stack', children: [{ type: 'text', text: '说明' }, { type: 'button', label: '清理', action: { type: 'command', command: 'echo hi' } }] }
  }, { now: NOW })
  assert.deepEqual(sensitiveItems(gated).map(item => [item.kind, item.where]), [['webhook', 'rules.r1.actions.0'], ['command', 'view.children.1.action']])
})

test('validateCard：标题、外观与基础字段', () => {
  assert.deepEqual(pathsOf(() => {}), [])
  assert.deepEqual(pathsOf(card => { card.title = 'x'.repeat(60) }), [])
  assert.deepEqual(pathsOf(card => { card.title = 'x'.repeat(61) }), ['title'])
  assert.deepEqual(pathsOf(card => { card.title = 123 }), ['title'])
  assert.deepEqual(pathsOf(card => { card.skin = 'glass' }), ['skin'])
  assert.deepEqual(pathsOf(card => { card.color = 'c7' }), ['color'])
  assert.deepEqual(pathsOf(card => { card.version = 2 }), ['version'])
  assert.deepEqual(pathsOf(card => { card.id = '../etc/passwd' }), ['id'])
  assert.deepEqual(pathsOf(card => { card.tags = ['a', ''] }), ['tags'])
  assert.deepEqual(pathsOf(card => { card.layout = { x: 11, y: 1, w: 4, h: 2 } }), ['layout.x'])
  assert.deepEqual(pathsOf(card => { card.layout = { x: 1, y: 0, w: 13, h: 13 } }), ['layout.w', 'layout.h', 'layout.x', 'layout.y'])
  assert.deepEqual(pathsOf(card => { card.layout = { x: 1.5, y: 1, w: 3, h: 2 } }), ['layout'])
})

test('validateCard：对任意输入都不抛错', () => {
  for (const input of [null, undefined, 'card', 42, [], {}]) {
    const result = validateCard(input)
    assert.equal(result.ok, false)
    assert.ok(result.errors.length > 0)
  }
  const cyclic = normalizeCard(example(), { now: NOW })
  cyclic.view.children[0].self = cyclic
  assert.ok(validateCard(cyclic).errors.some(error => error.message.includes('无法序列化')))
})

test('validateCard：参数', () => {
  assert.deepEqual(pathsOf(card => { card.params.schema[0].key = '' }), ['params.schema.0.key'])
  assert.deepEqual(pathsOf(card => { card.params.schema[0].key = 'a.b' }), ['params.schema.0.key'])
  assert.deepEqual(pathsOf(card => { card.params.schema.push({ key: 'url', type: 'text' }) }), ['params.schema.2.key'], 'key 重复')
  assert.deepEqual(pathsOf(card => { card.params.schema[0].type = 'date' }), ['params.schema.0.type'])
  assert.deepEqual(pathsOf(card => { card.params.schema.push({ key: 'mode', type: 'select' }) }), ['params.schema.2.options'])
  assert.deepEqual(pathsOf(card => { card.params.schema.push({ key: 'mode', type: 'select', options: [] }) }), ['params.schema.2.options'])
  assert.deepEqual(pathsOf(card => { card.params.schema.push({ key: 'mode', type: 'select', options: ['a', 'b'] }) }), [])
  assert.deepEqual(pathsOf(card => { card.params.values.token = 'sk-123' }), ['params.values.token'], '密钥值不能出现在规格里')
  assert.deepEqual(pathsOf(card => { card.params.schema = null }), ['params.schema'])
  assert.deepEqual(pathsOf(card => { card.params = [] }), ['params'])
})

test('validateCard：数据源', () => {
  assert.deepEqual(pathsOf(card => { card.sources[0].id = 'Main' }), ['sources.0.id'])
  assert.deepEqual(pathsOf(card => { card.sources[0].id = 'a'.repeat(25) }), ['sources.0.id'])
  assert.deepEqual(pathsOf(card => { card.sources[0].id = 'a'.repeat(24) }), [])
  assert.deepEqual(pathsOf(card => { card.sources[0].id = 'params' }), ['sources.0.id'], '保留字')
  assert.deepEqual(pathsOf(card => { card.sources.push({ ...card.sources[0] }) }), ['sources.1.id'], 'id 重复')
  assert.deepEqual(pathsOf(card => { card.sources[0].type = 'ftp' }), ['sources.0.type'])
  assert.deepEqual(pathsOf(card => { card.sources[0].config = 'x' }), ['sources.0.config'])
  assert.deepEqual(pathsOf(card => { card.sources[0].schedule = { mode: 'interval', every: 1, unit: 'm' } }), ['sources.0.schedule'], '小于浏览器抓取的最小间隔')
  assert.deepEqual(pathsOf(card => { card.sources[0].schedule = { mode: 'interval', every: 5, unit: 'm' } }), [])
  assert.deepEqual(pathsOf(card => { card.sources[0].schedule = { mode: 'times', times: [{ days: [8], at: '9:00' }] } }), ['sources.0.schedule', 'sources.0.schedule'])
  assert.deepEqual(pathsOf(card => { card.sources[0].schedule = undefined }), ['sources.0.schedule'])
  assert.deepEqual(pathsOf(card => { card.sources[0].history.max = 0 }), ['sources.0.history.max'])
  assert.deepEqual(pathsOf(card => { card.sources[0].history.max = 5001 }), ['sources.0.history.max'])
  assert.deepEqual(pathsOf(card => { card.sources[0].history.max = 5000 }), [])
  assert.deepEqual(pathsOf(card => { card.sources[0].history.max = 1.5 }), ['sources.0.history.max'])
  assert.deepEqual(pathsOf(card => { delete card.sources[0].history }), [])
  assert.deepEqual(pathsOf(card => { card.sources.push({ id: 'sh', type: 'command', config: {}, schedule: { mode: 'manual' } }) }), ['sources.1.config.command'])
  assert.deepEqual(pathsOf(card => { card.sources.push({ id: 'log', type: 'file', config: { path: ' ' }, schedule: { mode: 'manual' } }) }), ['sources.1.config.path'])
  assert.deepEqual(pathsOf(card => { card.sources = {} }), ['sources'])
})

test('validateCard：视图', () => {
  const widget = { type: 'text', text: 'x' }
  assert.deepEqual(pathsOf(card => { card.view = { type: 'grid', children: [] } }), ['view.type'])
  assert.deepEqual(pathsOf(card => { card.view.children = Array.from({ length: 24 }, () => ({ ...widget })) }), [])
  assert.deepEqual(pathsOf(card => { card.view.children = Array.from({ length: 25 }, () => ({ ...widget })) }), ['view.children'])
  assert.deepEqual(pathsOf(card => { card.view.children[1].type = 'chart' }), ['view.children.1.type'])
  assert.deepEqual(pathsOf(card => { card.view.children.push('text') }), ['view.children.2'])
  assert.deepEqual(pathsOf(card => { card.view = { type: 'stack' } }), ['view.children'])
  assert.deepEqual(pathsOf(card => { card.view = { type: 'html', html: '<b>hi</b>' } }), [])
  assert.deepEqual(pathsOf(card => { card.view = { type: 'html' } }), ['view.html'])
  assert.deepEqual(pathsOf(card => { card.view = { type: 'html', html: 'x'.repeat(64 * 1024) } }), [])
  assert.deepEqual(pathsOf(card => { card.view = { type: 'html', html: 'x'.repeat(64 * 1024 + 1) } }), ['view.html'])
  assert.deepEqual(pathsOf(card => { card.view = null }), ['view'])
})

test('validateCard：告警规则与点击动作', () => {
  assert.deepEqual(pathsOf(card => { card.rules[0].when = { field: 'main.price', op: 'near', value: 1 } }), ['rules.0.when'])
  assert.deepEqual(pathsOf(card => { card.rules[0].when = undefined }), ['rules.0.when'])
  assert.deepEqual(pathsOf(card => { card.rules[0].when = { failures: { source: 'main', count: 3 } } }), [])
  assert.deepEqual(pathsOf(card => { card.rules[0].when = { any: [{ failures: { source: 'mian', count: 3 } }] } }), ['rules.0.when'], 'failures 指向不存在的数据源')
  assert.deepEqual(pathsOf(card => { card.rules[0].actions = [] }), ['rules.0.actions'])
  assert.deepEqual(pathsOf(card => { card.rules[0].actions = [{ type: 'sms' }] }), ['rules.0.actions.0.type'])
  assert.deepEqual(pathsOf(card => { card.rules[0].cooldownMin = -1 }), ['rules.0.cooldownMin'])
  assert.deepEqual(pathsOf(card => { card.rules[0].cooldownMin = 0 }), [])
  assert.deepEqual(pathsOf(card => { card.rules.push({ ...card.rules[0] }) }), ['rules.1.id'], '规则 id 重复')
  assert.deepEqual(pathsOf(card => { card.rules[0].actions = [{ type: 'webhook' }, { type: 'email', to: [] }, { type: 'command', command: '' }] }),
    ['rules.0.actions.0.url', 'rules.0.actions.1.to', 'rules.0.actions.2.command'])
  assert.deepEqual(pathsOf(card => { card.rules = 'x' }), ['rules'])

  assert.deepEqual(pathsOf(card => { card.onClick = { type: 'open' } }), ['onClick.type'])
  assert.deepEqual(pathsOf(card => { card.onClick = null }), ['onClick'])
  assert.deepEqual(pathsOf(card => { card.onClick = { type: 'link' } }), ['onClick.url'])
  assert.deepEqual(pathsOf(card => { card.onClick = { type: 'link', url: 'https://a.example' } }), [])
  assert.deepEqual(pathsOf(card => { card.onClick = { type: 'session', prompt: '分析一下' } }), [])
})

test('validateCard：整张卡片不超过 256KB', () => {
  const big = card => {
    // 用多个组件凑体积，避开单个 html 64KB 的限制
    card.view.children = Array.from({ length: 20 }, () => ({ type: 'text', text: 'x'.repeat(14000) }))
  }
  assert.deepEqual(pathsOf(big), [''])
  assert.deepEqual(pathsOf(card => { card.view.children = [{ type: 'text', text: 'x'.repeat(200000) }] }), [])
})

test('sensitiveItems：命令、文件、Webhook、邮件四种来源', () => {
  const card = normalizeCard({
    sources: [
      { id: 'disk', type: 'command', config: { command: 'df -h', cwd: '/srv' } },
      { id: 'ver', type: 'command', config: { command: 'node -v' } },
      { id: 'log', type: 'file', config: { path: '{{params.dir}}/app.log' } },
      { id: 'api', type: 'http', config: { url: 'https://a.example' } }
    ],
    onClick: { type: 'command', command: 'code .', cwd: 'D:\\Project' },
    rules: [
      {
        id: 'r1',
        when: { failures: { source: 'api', count: 3 } },
        actions: [
          { type: 'notify', title: '挂了' },
          { type: 'webhook', url: 'https://hooks.example/{{secret.key}}' },
          { type: 'email', to: ['b@example.com', 'a@example.com'], subject: '告警' }
        ]
      },
      {
        id: 'r2',
        when: { changed: 'api.status' },
        actions: [{ type: 'email', to: 'ops@example.com' }, { type: 'command', command: 'restart.cmd' }]
      }
    ]
  }, { now: NOW })
  assert.equal(validateCard(card).ok, true, JSON.stringify(validateCard(card).errors))
  assert.deepEqual(sensitiveItems(card), [
    { kind: 'command', where: 'sources.disk', value: 'df -h\n/srv' },
    { kind: 'command', where: 'sources.ver', value: 'node -v' },
    { kind: 'file', where: 'sources.log', value: '{{params.dir}}/app.log' },
    { kind: 'command', where: 'onClick', value: 'code .\nD:\\Project' },
    { kind: 'webhook', where: 'rules.r1.actions.1', value: 'https://hooks.example/{{secret.key}}' },
    { kind: 'email', where: 'rules.r1.actions.2', value: 'a@example.com,b@example.com' },
    { kind: 'email', where: 'rules.r2.actions.0', value: 'ops@example.com' },
    { kind: 'command', where: 'rules.r2.actions.1', value: 'restart.cmd' },
    // 密钥用在哪一次请求里也要确认：排在其余各项之后，带键与目标，文本写出方法与地址
    { kind: 'secret', where: 'rules.r1.actions.1', key: 'key', target: 'https://hooks.example', value: '密钥「key」 → POST https://hooks.example/{{secret.key}}' }
  ])
  assert.deepEqual(card.rules[0].actions[2].to, ['b@example.com', 'a@example.com'], '排序不改动规格本身')
})

test('sensitiveItems：没有敏感内容或输入异常时返回空数组', () => {
  // 文档示例用的是浏览器抓取：它带着用户的登录态，打开哪个站点要确认（源取自展开参数后的地址）
  assert.deepEqual(sensitiveItems(normalizeCard(example(), { now: NOW })), [{ kind: 'browser', where: 'sources.main', target: 'https://shop.example.com', value: '浏览器抓取 → https://shop.example.com' }])
  assert.deepEqual(sensitiveItems(normalizeCard({ ...example(), sources: [{ id: 'main', type: 'static', config: {} }] }, { now: NOW })), [])
  assert.deepEqual(sensitiveItems(null), [])
  assert.deepEqual(sensitiveItems({ sources: 'x', rules: [null, { actions: 'x' }], onClick: 'x' }), [])
  // 缺字段的不列出（校验会报错）；非字符串的命令不能借此绕开授权
  assert.deepEqual(sensitiveItems({
    sources: [{ type: 'command', config: {} }, { type: 'command', config: { command: ['rm', '-rf'] } }],
    onClick: { type: 'webhook' }
  }), [{ kind: 'command', where: 'sources.1', value: '["rm","-rf"]' }])
})

test('sensitiveItems：自定义 HTML 视图也要授权，排在最后，value 是页面原文', () => {
  const page = '<div id="app">{{main.text}}</div><script>document.title = 1</script>'
  const card = normalizeCard({
    sources: [{ id: 'log', type: 'file', config: { path: 'C:/logs/app.log' } }, { id: 'main', type: 'static', config: { value: { text: 'x' } } }],
    onClick: { type: 'webhook', url: 'https://hooks.example/a' },
    view: { type: 'html', html: page }
  }, { now: NOW })
  assert.equal(validateCard(card).ok, true, JSON.stringify(validateCard(card).errors))
  assert.deepEqual(sensitiveItems(card), [
    { kind: 'file', where: 'sources.log', value: 'C:/logs/app.log' },
    { kind: 'webhook', where: 'onClick', value: 'https://hooks.example/a' },
    { kind: 'html', where: 'view', value: page }
  ])
  // 空页面、不是字符串、stack 视图都没有这一项
  for (const view of [{ type: 'html', html: '' }, { type: 'html', html: ' \n ' }, { type: 'html' }, { type: 'html', html: 5 }, { type: 'stack', children: [], html: page }, 'html', null]) {
    assert.deepEqual(sensitiveItems({ view }), [], JSON.stringify(view))
  }
})

test('publicCard：返回深拷贝', () => {
  const card = normalizeCard(example(), { now: NOW })
  const copy = publicCard(card)
  assert.deepEqual(copy, card)
  assert.notEqual(copy, card)
  assert.notEqual(copy.sources[0].config, card.sources[0].config)
  copy.params.values.url = 'changed'
  assert.equal(card.params.values.url, 'https://shop.example.com/item/100012345')
})
