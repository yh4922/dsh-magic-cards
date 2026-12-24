/*
 * @Description: 设置表单的纯逻辑测试：规格 ⇄ 表单值的转换、就地校验、只提交改动、保存前的本地规格校验、校验错误到字段的映射
 * @Author: Yohann
 * @Date: 2026-12-24 17:25:00
 * @FilePath: /test/client-settings.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addTag,
  checkPatch,
  formToParam,
  formToPatch,
  formToSchedule,
  isDirty,
  mapServerErrors,
  paramToForm,
  parseNumber,
  scheduleError,
  scheduleToForm,
  selectOptions,
  SIZE_PRESETS,
  specToForm,
  splitSeconds,
  validateForm
} from '../src/client/overlays/settingsModel.js'
import { actionToForm, emptyActionForm, ruleToForm } from '../src/client/overlays/ruleModel.js'
import { MIN_INTERVAL_SEC } from '../src/shared/limits.js'
import { validateSchedule } from '../src/shared/schedule.js'
import { normalizeCard, validateCard } from '../src/shared/spec.js'

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

/** 一张带各种参数类型、两个数据源和一条规则的卡片 */
const sampleCard = (extra = {}) => normalizeCard({
  id: 'c_price',
  title: '显示器到手价',
  icon: 'globe',
  tags: ['监控'],
  skin: 'plain',
  color: 'c3',
  layout: { x: 8, y: 3, w: 3, h: 3 },
  params: {
    schema: [
      { key: 'url', label: '商品页地址', type: 'url' },
      { key: 'selector', label: '价格选择器', type: 'text' },
      { key: 'mode', label: '抓取方式', type: 'select', options: [{ value: 'browser', label: '浏览器抓取' }, { value: 'html', label: '静态抓取' }] },
      { key: 'retries', label: '重试次数', type: 'number' },
      { key: 'notify', label: '降价时通知', type: 'switch' },
      { key: 'timeout', label: '超时', type: 'duration' },
      { key: 'token', label: '比价接口令牌', type: 'secret' }
    ],
    values: { url: 'https://shop.example.com/item/100012345', selector: '.price .p-price', mode: 'browser', retries: 2, notify: true, timeout: 30 }
  },
  sources: [
    { id: 'main', type: 'browser', config: { url: '{{params.url}}' }, schedule: { mode: 'interval', every: 6, unit: 'h' }, history: { field: 'price', max: 500 } },
    { id: 'rate', type: 'http', config: { url: 'https://api.example.com/rate' }, schedule: { mode: 'times', times: [{ days: 'daily', at: '09:00' }, { days: [5, 1], at: '18:30' }] } }
  ],
  view: { type: 'stack', children: [{ type: 'metric', value: '{{main.price}}', prefix: '¥' }] },
  onClick: { type: 'detail' },
  rules: [{ id: 'r1', when: { changed: 'main.price' }, actions: [{ type: 'notify', title: '价格变化' }], cooldownMin: 720 }],
  ...extra
}, { now: Date.parse('2026-12-24T03:20:00.000Z') })

test('splitSeconds / parseNumber：秒数取能整除的最大单位；数字只认十进制写法', () => {
  assert.deepEqual(splitSeconds(1800), { n: '30', unit: 'm' })
  assert.deepEqual(splitSeconds(7200), { n: '2', unit: 'h' })
  assert.deepEqual(splitSeconds(90), { n: '90', unit: 's' })
  assert.deepEqual(splitSeconds(2), { n: '2', unit: 's' })
  assert.deepEqual(splitSeconds(0), { n: '0', unit: 's' })
  assert.equal(parseNumber(' 2.5 '), 2.5)
  assert.equal(parseNumber('-3'), -3)
  assert.equal(parseNumber('.5'), 0.5)
  for (const bad of ['', '  ', 'abc', '1e3', '0x10', '1,000', '1 2', null, undefined, 5]) assert.ok(Number.isNaN(parseNumber(bad)), `${String(bad)} 不算数字`)
})

test('scheduleToForm ⇄ formToSchedule：三种方式来回转换不走样', () => {
  const interval = scheduleToForm({ mode: 'interval', every: 6, unit: 'h' }, 'browser')
  assert.deepEqual(interval, { mode: 'interval', every: '6', unit: 'h', times: [] })
  assert.deepEqual(formToSchedule(interval), { mode: 'interval', every: 6, unit: 'h' })

  const manual = scheduleToForm({ mode: 'manual' }, 'browser')
  assert.deepEqual(manual, { mode: 'manual', every: '5', unit: 'm', times: [] }, '切到「按间隔」时的默认值是该类型的最小间隔')
  assert.deepEqual(formToSchedule(manual), { mode: 'manual' })
  assert.deepEqual(scheduleToForm(undefined, 'ai'), { mode: 'manual', every: '30', unit: 'm', times: [] })
  assert.deepEqual(scheduleToForm(null, '未知类型'), { mode: 'manual', every: '1', unit: 'm', times: [] })

  const times = scheduleToForm({ mode: 'times', times: [{ days: 'daily', at: '09:00' }, { days: [5, 1], at: '18:30' }] }, 'http')
  assert.deepEqual(times.times, [{ day: 'daily', at: '09:00' }, { day: '1', at: '18:30' }, { day: '5', at: '18:30' }], '一条里的多个星期几拆成一行一个')
  assert.deepEqual(formToSchedule(times), { mode: 'times', times: [{ days: 'daily', at: '09:00' }, { days: [1, 5], at: '18:30' }] }, '同一时刻的星期几合并回一条')

  // 重复的行去重；合并结果能通过共用的校验
  const dup = { mode: 'times', every: '1', unit: 'm', times: [{ day: '3', at: '08:00' }, { day: 'daily', at: '08:00' }, { day: '3', at: '08:00' }, { day: 'daily', at: '08:00' }, { day: '7', at: '08:00' }] }
  assert.deepEqual(formToSchedule(dup), { mode: 'times', times: [{ days: [3, 7], at: '08:00' }, { days: 'daily', at: '08:00' }] })
  assert.deepEqual(validateSchedule(formToSchedule(dup), 'http'), [])
})

test('scheduleError：间隔小于该类型的最小间隔时就地拦住', () => {
  const form = (every, unit) => ({ mode: 'interval', every, unit, times: [] })
  assert.equal(scheduleError(form('6', 'h'), 'browser'), null)
  assert.equal(scheduleError(form('5', 'm'), 'browser'), null, '刚好等于最小间隔可以保存')
  assert.equal(scheduleError(form('4', 'm'), 'browser'), '这类数据源的刷新间隔不能小于 5 分钟')
  assert.equal(scheduleError(form('1', 's'), 'system'), '这类数据源的刷新间隔不能小于 2 秒')
  assert.equal(scheduleError(form('2', 's'), 'system'), null)
  assert.equal(scheduleError(form('20', 'm'), 'ai'), '这类数据源的刷新间隔不能小于 30 分钟')
  assert.equal(scheduleError(form('59', 's'), 'html'), '这类数据源的刷新间隔不能小于 1 分钟')
  for (const bad of ['', '0', '-1', 'abc']) assert.equal(scheduleError(form(bad, 'm'), 'http'), '间隔要填大于 0 的数字')
  assert.equal(scheduleError(form('1', 's'), '未知类型'), null, '不认识的类型不做下限约束（与宿主一致）')

  assert.equal(scheduleError({ mode: 'times', every: '1', unit: 'm', times: [] }, 'http'), '至少添加一个时刻')
  assert.equal(scheduleError({ mode: 'times', every: '1', unit: 'm', times: [{ day: 'daily', at: '' }] }, 'http'), '时刻要写成 时:分，例如 09:00')
  assert.equal(scheduleError({ mode: 'times', every: '1', unit: 'm', times: [{ day: '2', at: '25:00' }] }, 'http'), '时刻要写成 时:分，例如 09:00')
  assert.equal(scheduleError({ mode: 'times', every: '1', unit: 'm', times: [{ day: '2', at: '07:05' }] }, 'http'), null)
  assert.equal(scheduleError({ mode: 'manual', every: '', unit: 'm', times: [] }, 'ai'), null, '仅手动时不看间隔输入框里的内容')

  // 页面的结论与共用校验一致：每种数据源类型的最小间隔都能保存，再小 1 秒都不能
  for (const [type, min] of Object.entries(MIN_INTERVAL_SEC)) {
    assert.equal(scheduleError(form(String(min), 's'), type), null, `${type} 的最小间隔 ${min} 秒`)
    if (min > 1) assert.notEqual(scheduleError(form(String(min - 1), 's'), type), null)
  }
})

test('参数：每种类型的 规格值 ⇄ 表单值', () => {
  const defs = Object.fromEntries(sampleCard().params.schema.map(def => [def.key, def]))
  assert.equal(paramToForm(defs.url, 'https://a.b'), 'https://a.b')
  assert.equal(formToParam(defs.url, '  https://a.b  '), 'https://a.b', '地址去掉首尾空白')
  assert.equal(formToParam(defs.selector, '  .a  '), '  .a  ', '普通文本原样保留')
  assert.equal(paramToForm(defs.selector, undefined), '')

  assert.equal(paramToForm(defs.retries, 2), '2')
  assert.equal(formToParam(defs.retries, ' 3 '), 3)
  assert.equal(formToParam(defs.retries, ''), undefined, '数字留空就不写进 values')
  assert.equal(formToParam(defs.retries, 'x'), undefined)

  assert.equal(paramToForm(defs.notify, true), true)
  assert.equal(paramToForm(defs.notify, 'true'), false, '只有布尔真才算开')
  assert.equal(formToParam(defs.notify, false), false)

  assert.deepEqual(selectOptions(defs.mode), [{ key: 'browser', value: 'browser', label: '浏览器抓取' }, { key: 'html', value: 'html', label: '静态抓取' }])
  assert.deepEqual(selectOptions({ options: [1, 'two', { value: 3 }] }), [{ key: '1', value: 1, label: '1' }, { key: 'two', value: 'two', label: 'two' }, { key: '3', value: 3, label: '3' }])
  assert.equal(paramToForm(defs.mode, 'html'), 'html')
  assert.equal(formToParam(defs.mode, 'html'), 'html')
  assert.equal(formToParam({ type: 'select', options: [1, 2] }, '2'), 2, '选项是数字时保存回数字')
  assert.equal(formToParam(defs.mode, '不存在'), undefined)

  assert.deepEqual(paramToForm(defs.timeout, 30), { n: '30', unit: 's' })
  assert.deepEqual(paramToForm(defs.timeout, 300), { n: '5', unit: 'm' })
  assert.deepEqual(paramToForm(defs.timeout, '2h'), { n: '2', unit: 'h' }, '兼容手写的时长字符串')
  assert.deepEqual(paramToForm(defs.timeout, undefined), { n: '', unit: 'm' })
  assert.equal(formToParam(defs.timeout, { n: '5', unit: 'm' }), 300, '时长按秒保存')
  assert.equal(formToParam(defs.timeout, { n: '', unit: 'm' }), undefined)

  assert.equal(paramToForm(defs.token, '不该出现的值'), null, '密钥不进表单')
})

test('specToForm：把规格整理成表单值', () => {
  const form = specToForm(sampleCard())
  assert.deepEqual(form, {
    title: '显示器到手价',
    showTitle: true,
    projectId: '',
    click: emptyActionForm('detail'),
    tags: ['监控'],
    skin: 'plain',
    color: 'c3',
    w: 3,
    h: 3,
    sources: [
      { id: 'main', type: 'browser', mode: 'interval', every: '6', unit: 'h', times: [] },
      { id: 'rate', type: 'http', mode: 'times', every: '10', unit: 's', times: [{ day: 'daily', at: '09:00' }, { day: '1', at: '18:30' }, { day: '5', at: '18:30' }] }
    ],
    params: { url: 'https://shop.example.com/item/100012345', selector: '.price .p-price', mode: 'browser', retries: '2', notify: true, timeout: { n: '30', unit: 's' }, token: null },
    rules: [{ origin: 0, id: 'r1', when: { kind: 'changed', field: 'main.price' }, actions: [{ ...emptyActionForm('notify'), title: '价格变化' }], cooldown: '720' }]
  })
  const link = specToForm(sampleCard({ onClick: { type: 'link', url: 'https://example.com' } }))
  assert.equal(link.click.type, 'link')
  assert.equal(link.click.url, 'https://example.com')
  assert.deepEqual(specToForm(sampleCard({ onClick: { type: 'session', prompt: '看看' } })).click, { ...emptyActionForm('session'), prompt: '看看' }, '七种动作都能编辑')
  assert.doesNotThrow(() => specToForm(undefined))
  assert.deepEqual(specToForm({}).sources, [])
  assert.deepEqual(specToForm({}).rules, [])
  assert.deepEqual(SIZE_PRESETS.map(preset => `${preset.key} ${preset.w}×${preset.h}`), ['small 3×2', 'medium 3×3', 'wide 6×2', 'large 6×4'])
})

test('formToPatch：没改动时什么都不提交', () => {
  const card = sampleCard()
  const form = specToForm(card)
  assert.equal(isDirty(card, form), false)
  assert.deepEqual(formToPatch(card, form), { patch: {}, size: null })
  assert.deepEqual(validateForm(card, form), {})
})

test('formToPatch：只带改过的字段，结果能通过宿主的校验', () => {
  const card = sampleCard()
  const form = specToForm(card)
  form.title = '  显示器价格  '
  form.showTitle = false
  form.click = { ...form.click, type: 'link', url: ' https://shop.example.com/item/1 ' }
  form.tags = addTag(addTag(addTag(form.tags, ' 购物 '), '监控'), '   ')
  form.skin = 'tint'
  form.color = 'c5'
  form.w = 6
  form.h = 2
  form.sources = form.sources.map(source => (source.id === 'main' ? { ...source, every: '30', unit: 'm' } : source))
  form.params = { ...form.params, retries: '', notify: false, timeout: { n: '2', unit: 'm' }, mode: 'html' }
  assert.equal(isDirty(card, form), true)
  assert.deepEqual(validateForm(card, form), {})

  const { patch, size } = formToPatch(card, form)
  assert.deepEqual(Object.keys(patch).sort(), ['color', 'onClick', 'params', 'showTitle', 'skin', 'sources', 'tags', 'title'])
  assert.equal(patch.title, '显示器价格')
  assert.equal(patch.showTitle, false)
  assert.deepEqual(patch.onClick, { type: 'link', url: 'https://shop.example.com/item/1' })
  assert.deepEqual(patch.tags, ['监控', '购物'], '标签去空白、去重、去空')
  assert.equal(patch.skin, 'tint')
  assert.equal(patch.color, 'c5')
  assert.deepEqual(size, { w: 6, h: 2 }, '尺寸单独交给布局接口')
  assert.equal('layout' in patch, false)

  assert.deepEqual(patch.sources[0].schedule, { mode: 'interval', every: 30, unit: 'm' })
  assert.deepEqual(patch.sources[0].config, card.sources[0].config, '数据源的其余内容原样保留')
  assert.deepEqual(patch.sources[0].history, card.sources[0].history)
  assert.equal(patch.sources[1], card.sources[1], '没碰过的数据源原样带回，不被表单的拆行合并改写')

  assert.deepEqual(patch.params.values, { url: 'https://shop.example.com/item/100012345', selector: '.price .p-price', mode: 'html', notify: false, timeout: 120 })
  assert.equal('retries' in patch.params.values, false, '清空的数字参数从 values 里拿掉')
  assert.equal('token' in patch.params.values, false, '密钥的值永远不进规格')
  assert.equal(patch.params.schema, card.params.schema)

  const merged = normalizeCard({ ...card, ...patch, layout: { ...card.layout, ...size } })
  assert.deepEqual(validateCard(merged), { ok: true, errors: [] })
  assert.deepEqual(specToForm(merged), { ...form, title: '显示器价格', click: { ...form.click, url: 'https://shop.example.com/item/1' } }, '保存后再打开，表单与刚才填的一致')
})

test('formToPatch：点击动作与单项改动', () => {
  const linked = sampleCard({ onClick: { type: 'link', url: 'https://a.example.com', target: 'side', note: '表单不认识的字段' } })
  const form = specToForm(linked)
  form.click = { ...form.click, url: 'https://b.example.com' }
  assert.deepEqual(formToPatch(linked, form).patch, { onClick: { type: 'link', url: 'https://b.example.com', target: 'side', note: '表单不认识的字段' } }, '只改地址时保留动作上的其他字段，不认识的打开位置也不动')
  form.click = { ...form.click, target: 'sidebar' }
  assert.equal(formToPatch(linked, form).patch.onClick.target, 'sidebar')
  form.click = { ...form.click, type: 'detail' }
  assert.deepEqual(formToPatch(linked, form).patch, { onClick: { type: 'detail' } })
  // 换成别的类型再换回来：别的类型的输入框里留着内容，但动作其实没变
  const back = specToForm(linked)
  back.click = { ...back.click, command: 'echo 1' }
  assert.equal(isDirty(linked, back), true)
  assert.deepEqual(formToPatch(linked, back).patch, {}, '动作没变就不提交 onClick')

  const session = sampleCard({ onClick: { type: 'session', prompt: '看看' } })
  const keep = specToForm(session)
  keep.title = '改个标题'
  assert.deepEqual(formToPatch(session, keep).patch, { title: '改个标题' }, '没动点击动作时不提交 onClick，原来的动作不丢')
  keep.click = { ...emptyActionForm('command'), command: 'git pull', cwd: ' D:\\repo ', timeoutSec: '30' }
  assert.deepEqual(formToPatch(session, keep).patch.onClick, { type: 'command', command: 'git pull', cwd: 'D:\\repo', timeoutMs: 30000 }, '换了类型就不带原来那种动作的字段')

  const card = sampleCard()
  const sized = specToForm(card)
  sized.h = 4
  assert.deepEqual(formToPatch(card, sized), { patch: {}, size: { w: 3, h: 4 } }, '只改尺寸时不发规格修改')

  const timed = specToForm(card)
  timed.sources = timed.sources.map(source => (source.id === 'rate' ? { ...source, times: [...source.times, { day: '7', at: '18:30' }] } : source))
  const { patch } = formToPatch(card, timed)
  assert.equal(patch.sources[0], card.sources[0])
  assert.deepEqual(patch.sources[1].schedule, { mode: 'times', times: [{ days: 'daily', at: '09:00' }, { days: [1, 5, 7], at: '18:30' }] })
})

test('validateForm：就地校验并标到对应字段', () => {
  const card = sampleCard()
  const form = specToForm(card)
  form.title = 'x'.repeat(61)
  form.click = { ...form.click, type: 'link', url: '   ' }
  form.sources = form.sources.map(source => (source.id === 'main' ? { ...source, every: '1', unit: 'm' } : { ...source, times: [] }))
  form.params = { ...form.params, retries: '两次', url: 'ftp://example.com/a', timeout: { n: '-5', unit: 'm' } }
  assert.deepEqual(validateForm(card, form), {
    title: '标题不能超过 60 个字符',
    'click.url': '请填写链接地址',
    'source:main': '这类数据源的刷新间隔不能小于 5 分钟',
    'source:rate': '至少添加一个时刻',
    'param:retries': '请填写数字',
    'param:url': '地址要以 http:// 或 https:// 开头',
    'param:timeout': '请填写数字'
  })
  form.params = { ...form.params, retries: '', url: '', timeout: { n: '', unit: 'm' } }
  const rest = validateForm(card, form)
  assert.equal('param:retries' in rest || 'param:url' in rest || 'param:timeout' in rest, false, '留空不算错')

  // 各类动作的必填项
  const check = click => validateForm(card, { ...specToForm(card), click: { ...emptyActionForm(click.type), ...click } })
  assert.deepEqual(check({ type: 'link', url: 'ftp://x' }), { 'click.url': '地址要以 http:// 或 https:// 开头' })
  assert.deepEqual(check({ type: 'link', url: '{{main.url}}' }), {}, '地址可以整个是模板')
  assert.deepEqual(check({ type: 'notify' }), { 'click.title': '请填写通知标题' })
  assert.deepEqual(check({ type: 'webhook', url: 'https://hooks.example.com/x', headers: '没有冒号' }), { 'click.headers': '请求头每行写成「名称: 值」' })
  assert.deepEqual(check({ type: 'email' }), { 'click.to': '请填写收件人' })
  assert.deepEqual(check({ type: 'command', timeoutSec: '-1' }), { 'click.command': '请填写命令', 'click.timeoutSec': '超时要填大于 0 的数字' })
  assert.deepEqual(check({ type: 'session' }), {}, '提示词可以留空')

  // 规则：只查改过的和新加的
  const odd = sampleCard({ rules: [{ id: 'r1', when: { field: '', op: 'gt', value: 1 }, actions: [{ type: 'notify' }], cooldownMin: 5 }] })
  assert.deepEqual(validateForm(odd, specToForm(odd)), {}, '规格里原来就有的写法不拦着保存别的改动')
  const edited = specToForm(odd)
  edited.rules = [{ ...edited.rules[0], cooldown: '-1' }, { origin: -1, id: 'r2', when: { kind: 'group', mode: 'any', items: [{ kind: 'compare', field: 'main.price', op: 'lt', value: '' }, { kind: 'failures', source: '', count: '0' }] }, actions: [], cooldown: '60' }]
  assert.deepEqual(validateForm(odd, edited), {
    'rules.0.when': '请填写字段，写成「数据源.字段」',
    'rules.0.actions.0.title': '请填写通知标题',
    'rules.0.cooldown': '冷却时间要填不小于 0 的数字',
    'rules.1.when.0': '请填写阈值',
    'rules.1.when.1': '请选择数据源',
    'rules.1.actions': '规则至少要有一个动作'
  })
})

test('formToPatch / checkPatch：规则只重写改过的，保存前用同一套规格校验先查一遍', () => {
  const card = sampleCard({
    rules: [
      { id: 'r1', when: { changed: 'main.price' }, actions: [{ type: 'notify', title: '价格变化' }, { type: 'webhook', url: 'https://hooks.example.com/x', note: '保留' }], cooldownMin: 720, extra: '表单不认识的字段' },
      { id: 'deep', when: { all: [{ any: [{ field: 'main.price', op: 'lt', value: 100 }, { changed: 'main.price' }] }, { failures: { source: 'rate', count: 3 } }] }, actions: [{ type: 'notify', title: '深层条件' }], cooldownMin: 0 }
    ]
  })
  const form = specToForm(card)
  assert.equal(form.rules[1].when.kind, 'raw', '嵌套超过一层的条件只读保留')
  // 改第一条的冷却时间、调换动作顺序，第二条不动，再加一条
  form.rules = [
    { ...form.rules[0], cooldown: '30', actions: [form.rules[0].actions[1], form.rules[0].actions[0]] },
    form.rules[1],
    ruleToForm({ id: 'r2', when: { sustained: { cond: { field: 'main.price', op: 'lte', value: 2500 }, minutes: 10 } }, actions: [{ type: 'command', command: 'echo low' }], cooldownMin: 60 }, -1)
  ]
  const { patch } = formToPatch(card, form)
  assert.deepEqual(Object.keys(patch), ['rules'])
  assert.deepEqual(patch.rules[0], { id: 'r1', when: { changed: 'main.price' }, actions: [card.rules[0].actions[1], card.rules[0].actions[0]], cooldownMin: 30, extra: '表单不认识的字段' })
  assert.equal(patch.rules[0].actions[0], card.rules[0].actions[1], '只是调了顺序的动作原样带回')
  assert.equal(patch.rules[1], card.rules[1], '没改过的规则原样带回')
  assert.deepEqual(patch.rules[2], { id: 'r2', when: { sustained: { cond: { field: 'main.price', op: 'lte', value: 2500 }, minutes: 10 } }, actions: [{ type: 'command', command: 'echo low' }], cooldownMin: 60 })
  assert.deepEqual(checkPatch(card, patch), [], '改动后的规格合格')
  assert.deepEqual(validateCard(normalizeCard({ ...card, ...patch })), { ok: true, errors: [] })

  // 删掉一条
  const removed = specToForm(card)
  removed.rules = [removed.rules[1]]
  assert.deepEqual(formToPatch(card, removed).patch, { rules: [card.rules[1]] })

  // 本地校验拦住不合格的改动，并定位到字段
  const bad = { rules: [{ id: 'r1', when: { failures: { source: 'nope', count: 2 } }, actions: [{ type: 'webhook', url: '' }], cooldownMin: -1 }], onClick: { type: 'command', command: '' } }
  const problems = checkPatch(card, bad)
  assert.deepEqual(problems.map(item => item.path), ['onClick.command', 'rules.0.when', 'rules.0.actions.0.url', 'rules.0.cooldownMin'])
  assert.deepEqual(mapServerErrors(problems, card).fields, {
    'click.command': 'command 动作必须填写 command',
    'rules.0.when': 'failures 引用的数据源「nope」不存在',
    'rules.0.actions.0.url': 'webhook 动作必须填写 url',
    'rules.0.cooldown': '冷却时间必须是不小于 0 的数字（分钟）'
  })
  assert.deepEqual(checkPatch(card, {}), [], '没有改动时不查')
  // 规格里原来就有的问题不算在这次改动头上
  const legacy = { ...card, color: 'c9' }
  assert.deepEqual(checkPatch(legacy, { title: '新标题' }), [])
  assert.equal(actionToForm(card.rules[0].actions[1]).url, 'https://hooks.example.com/x')
})

test('mapServerErrors：宿主的校验错误分到字段上，分不到的放顶部', () => {
  const card = sampleCard()
  const { fields, rest } = mapServerErrors([
    { path: 'title', message: '标题不能超过 60 个字符' },
    { path: 'sources.0.schedule', message: '刷新间隔不能小于 5 分钟（数据源类型 browser）' },
    { path: 'sources.0.schedule', message: '同一字段的第二条' },
    { path: 'sources.1.schedule', message: 'times 必须是非空数组' },
    { path: 'sources.9.schedule', message: '下标对不上数据源' },
    { path: 'params.values.token', message: '密钥参数的值不能写在规格里，请在卡片设置中填写' },
    { path: 'onClick.url', message: 'link 动作必须填写 url' },
    { path: 'onClick.type', message: '动作类型不对' },
    { path: 'rules.1.actions', message: '规则至少要有一个动作' },
    { path: 'rules.0.actions.2.headers', message: '请求头不对' },
    { path: 'rules.3.id', message: '规则 id 重复' },
    { path: 'layout.w', message: '宽度必须在 1–12 格之间' },
    { path: 'tags', message: '标签必须是非空字符串组成的数组' },
    { path: 'view.children.0.type', message: '组件类型不对' },
    { path: '', message: '卡片规格不能超过 256KB' },
    null
  ], card)
  assert.deepEqual(fields, {
    title: '标题不能超过 60 个字符',
    'source:main': '刷新间隔不能小于 5 分钟（数据源类型 browser）',
    'source:rate': 'times 必须是非空数组',
    'param:token': '密钥参数的值不能写在规格里，请在卡片设置中填写',
    'click.url': 'link 动作必须填写 url',
    'click.type': '动作类型不对',
    'rules.1.actions': '规则至少要有一个动作',
    'rules.0.actions.2.type': '请求头不对',
    size: '宽度必须在 1–12 格之间',
    tags: '标签必须是非空字符串组成的数组'
  })
  assert.deepEqual(rest, ['sources.9.schedule：下标对不上数据源', 'rules.3.id：规则 id 重复', 'view.children.0.type：组件类型不对', '卡片规格不能超过 256KB'], '不是对象的项直接跳过')
  assert.deepEqual(mapServerErrors(undefined, card), { fields: {}, rest: [] })
})
