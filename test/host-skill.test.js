/*
 * @Description: 建卡 skill 测试：SKILL.md 可加载、参考文本与代码里的枚举不漂移、文档里的 JSON 都能解析、完整示例逐个通过校验并能真的建出卡片、注册与降级
 * @Author: Yohann
 * @Date: 2026-12-24 18:40:00
 * @FilePath: /test/host-skill.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { normalizeAiConfig } from '../src/host/airun.js'
import { createCardService } from '../src/host/cards.js'
import { normalizeScrapeConfig, TEXT_REDIRECTED } from '../src/host/ego.js'
import { BROWSER_PENDING_TEXT } from '../src/host/scheduler.js'
import { findSecretIssues } from '../src/host/secretlint.js'
import { REFERENCE_TOPICS, SKILL_NAME, loadSkill, parseSkillFile, readReference, registerSkill, skillDir } from '../src/host/skill.js'
import { createCardStore } from '../src/host/store.js'
import { createTools } from '../src/host/tools.js'
import { CARD_MAX_H, GRID_COLS, HISTORY_DEFAULT, HISTORY_MAX, MIN_INTERVAL_SEC, POPUPS_MAX, RULE_DEPTH_MAX, TITLE_MAX, VIEW_CHILDREN_MAX } from '../src/shared/limits.js'
import { CONDITION_OPS } from '../src/shared/rules.js'
import { ACTION_TYPES, COLORS, PARAM_TYPES, SKINS, SOURCE_TYPES, WIDGET_TYPES, normalizeCard, validateCard } from '../src/shared/spec.js'
import { collectRefs, renderDeep } from '../src/shared/template.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-skill-'))
const stores = []
after(async () => {
  await Promise.all(stores.map(store => store.flush()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

/** 取出 Markdown 里所有 json 代码块的原文 */
const jsonBlocks = text => [...text.matchAll(/```json\r?\n([\s\S]*?)```/g)].map(match => match[1])
/** 文档里是否以行内代码的形式提到了某个值 */
const mentions = (text, value) => text.includes(`\`${value}\``)

const examples = () => jsonBlocks(readReference('examples')).map(block => JSON.parse(block))

test('skill：SKILL.md 能加载，名称与描述符合技能目录的要求', () => {
  const skill = loadSkill()
  assert.equal(skill.name, SKILL_NAME)
  assert.equal(skill.name, 'magic-cards')
  assert.ok(skill.description.length >= 30 && skill.description.length <= 1024, '描述是技能目录里唯一可见的内容，不能空也不能超长')
  assert.match(skill.description, /新建|创建/)
  assert.match(skill.description, /修改/)
  assert.ok(!skill.content.startsWith('---'), '正文不带元信息')
  assert.ok(skill.content.split('\n').length <= 100, 'SKILL.md 正文保持在 100 行以内，细节放参考资料')
  assert.equal(skill.dir, skillDir())
  assert.ok(fs.existsSync(path.join(skill.dir, 'SKILL.md')))

  // 必须写明的硬规则
  for (const keyword of ['{{secret.', 'secret', '授权', '最小间隔', '先问', 'pendingAuth', '左侧「魔法卡片」']) {
    assert.ok(skill.content.includes(keyword), `SKILL.md 缺少关于「${keyword}」的说明`)
  }
})

test('skill：parseSkillFile 拆出元信息与正文，没有元信息时整篇都是正文', () => {
  assert.deepEqual(parseSkillFile('---\nname: a-b\ndescription: 说明：带冒号\n---\n\n# 标题\n正文\n'), {
    meta: { name: 'a-b', description: '说明：带冒号' },
    body: '# 标题\n正文'
  })
  assert.deepEqual(parseSkillFile('\uFEFF---\r\nname: x\r\n---\r\n正文'), { meta: { name: 'x' }, body: '正文' })
  assert.deepEqual(parseSkillFile('# 只有正文'), { meta: {}, body: '# 只有正文' })
})

test('skill：文档里提到的工具都真实存在，提到的参考主题都能取到', () => {
  const names = createTools({ cards: {} }).map(tool => tool.name)
  const texts = [loadSkill().content, ...REFERENCE_TOPICS.map(readReference)]
  for (const text of texts) {
    for (const [name] of text.matchAll(/magic_cards_[a-z_]+/g)) {
      assert.ok(names.includes(name), `文档提到了不存在的工具 ${name}`)
    }
  }
  const skill = loadSkill().content
  for (const topic of REFERENCE_TOPICS) {
    assert.ok(mentions(skill, topic), `SKILL.md 没有指向参考主题 ${topic}`)
    assert.ok(readReference(topic).length > 500, `参考主题 ${topic} 内容过少`)
  }
  assert.throws(() => readReference('nope'), /没有这个主题/)
  assert.throws(() => readReference('../SKILL'), /没有这个主题/)
})

test('skill：参考文本覆盖代码里的全部枚举与上限（防止文档与代码漂移）', () => {
  const card = readReference('card')
  const widgets = readReference('widgets')
  const sources = readReference('sources')

  for (const type of WIDGET_TYPES) {
    assert.ok(mentions(widgets, type), `组件参考缺少组件类型 ${type}`)
    assert.match(widgets, new RegExp(`^## ${type} `, 'm'), `组件参考缺少 ${type} 的属性小节`)
  }
  for (const type of SOURCE_TYPES) assert.ok(mentions(sources, type), `数据源参考缺少类型 ${type}`)
  for (const skin of SKINS) assert.ok(mentions(card, skin), `卡片规格缺少外观 ${skin}`)
  for (const color of COLORS) assert.ok(mentions(card, color), `卡片规格缺少颜色 ${color}`)
  for (const type of PARAM_TYPES) assert.ok(mentions(card, type), `卡片规格缺少参数类型 ${type}`)
  for (const type of ACTION_TYPES) assert.ok(mentions(card, type), `卡片规格缺少动作类型 ${type}`)
  for (const op of CONDITION_OPS) assert.ok(mentions(card, op), `卡片规格缺少比较运算 ${op}`)
  for (const mode of ['interval', 'times', 'manual']) assert.ok(mentions(card, mode), `卡片规格缺少定时模式 ${mode}`)
  for (const unit of ['s', 'm', 'h']) assert.ok(mentions(card, unit), `卡片规格缺少间隔单位 ${unit}`)
  for (const kind of ['all', 'any', 'changed', 'failures', 'sustained']) assert.ok(card.includes(`"${kind}"`), `卡片规格缺少条件形态 ${kind}`)
  for (const view of ['stack', 'html']) assert.ok(mentions(card, view), `卡片规格缺少视图类型 ${view}`)

  // 数字写死在文档里，改了常量就该在这里失败，提醒同步文档
  assert.ok(card.includes(`最长 ${TITLE_MAX} 个字符`))
  assert.ok(card.includes(`${GRID_COLS} 列网格`))
  assert.ok(card.includes(`1–${CARD_MAX_H} 格`))
  assert.ok(card.includes(`最多 ${VIEW_CHILDREN_MAX} 个`))
  assert.ok(card.includes(`嵌套最多 ${RULE_DEPTH_MAX} 层`))
  assert.ok(sources.includes(`缺省 ${HISTORY_DEFAULT}，最大 ${HISTORY_MAX}`))
  const spoken = { 2: '2 秒', 10: '10 秒', 60: '60 秒', 300: '5 分钟', 1800: '30 分钟' }
  for (const [type, seconds] of Object.entries(MIN_INTERVAL_SEC)) {
    if (type === 'static') continue
    const row = sources.split('\n').find(line => line.startsWith('|') && line.includes(`\`${type}\``) && line.includes(spoken[seconds]))
    assert.ok(row, `数据源参考里 ${type} 的最小间隔应为 ${spoken[seconds]}`)
  }
})

test('skill：参考资料里的每个 JSON 代码块都能解析', () => {
  for (const topic of REFERENCE_TOPICS) {
    const blocks = jsonBlocks(readReference(topic))
    assert.ok(blocks.length > 0, `${topic} 里应该有 JSON 示例`)
    blocks.forEach((block, index) => {
      assert.doesNotThrow(() => JSON.parse(block), `${topic} 的第 ${index + 1} 个 JSON 代码块不是合法 JSON`)
    })
  }
})

test('skill：完整示例逐个通过规格校验与明文密钥检查，引用都指向存在的数据源与参数', () => {
  const list = examples()
  assert.equal(list.length, 12, 'SKILL.md 里写的是十二张完整卡片，增减示例时两边一起改')
  assert.ok(loadSkill().content.includes('十二张完整卡片'))
  for (const spec of list) {
    const label = `示例「${spec.title}」`
    const card = normalizeCard(spec)
    const { ok, errors } = validateCard(card)
    assert.ok(ok, `${label} 校验失败：${JSON.stringify(errors)}`)
    assert.deepEqual(findSecretIssues(spec), [], `${label} 没通过明文密钥检查`)
    for (const field of ['id', 'version', 'createdAt', 'updatedAt', 'createdBy']) {
      assert.equal(Object.hasOwn(spec, field), false, `${label} 不该写宿主生成的字段 ${field}`)
    }
    assert.equal(Object.hasOwn(spec.layout ?? {}, 'x'), false, `${label} 不该指定位置，让宿主自动找空位`)

    const sourceIds = card.sources.map(source => source.id)
    const paramKeys = card.params.schema.map(item => item.key)
    for (const ref of collectRefs({ view: card.view, popups: card.popups, sources: card.sources, onClick: card.onClick, rules: card.rules })) {
      const [root, key] = ref.split('.')
      if (root === 'params' || root === 'secret') assert.ok(paramKeys.includes(key), `${label} 引用了未声明的参数 ${ref}`)
      else assert.ok(sourceIds.includes(root), `${label} 引用了不存在的数据源 ${ref}`)
    }
    // 图表读历史的序列，对应的数据源必须声明了要记录这个字段（卡片正文与弹窗里的组件都查；自定义页面没有组件）
    for (const child of [card.view, ...card.popups.map(popup => popup.view)].flatMap(view => view.children ?? [])) {
      for (const series of Array.isArray(child.series) ? child.series : []) {
        if (typeof series.from !== 'string') continue
        const [id, ...rest] = series.from.split('.')
        const history = card.sources.find(source => source.id === id)?.history
        const fields = [history?.field, ...(history?.fields ?? [])].filter(Boolean)
        assert.ok(fields.includes(rest.join('.')), `${label} 的序列 ${series.from} 没有对应的 history 声明`)
      }
    }
    // 数据源配置本身也要过各自的校验：示例是给模型照抄的，写错一个字段名就会批量出错
    for (const source of card.sources) {
      const config = renderDeep(source.config, { params: card.params.values })
      if (source.type === 'browser') assert.doesNotThrow(() => normalizeScrapeConfig(config), `${label} 的 browser 配置不合法`)
      if (source.type === 'ai') {
        assert.doesNotThrow(() => normalizeAiConfig(config), `${label} 的 ai 配置不合法`)
        assert.notEqual(source.schedule.mode, 'interval', `${label}：AI 刷新示例应按固定时刻每天一次`)
      }
    }
  }

  // 要求覆盖的几类卡片
  const has = predicate => list.some(predicate)
  const children = spec => spec.view?.children ?? []
  assert.ok(has(spec => spec.sources?.some(source => source.type === 'system' && source.history)), '缺少带历史曲线的系统监控示例')
  assert.ok(has(spec => spec.sources?.some(source => ['http', 'html'].includes(source.type)) && spec.rules?.some(rule => rule.when.changed)), '缺少带变化告警的网页或接口监控示例')
  assert.ok(has(spec => spec.sources?.some(source => source.type === 'rss') && children(spec).some(child => child.type === 'feed')), '缺少 RSS 列表示例')
  assert.ok(has(spec => children(spec).some(child => child.type === 'clock' && child.mode === 'countdown')), '缺少倒计时示例')
  assert.ok(has(spec => spec.sources?.some(source => source.type === 'static') && children(spec).some(child => child.type === 'text')), '缺少便签示例')
  assert.ok(has(spec => spec.params?.schema?.some(item => item.type === 'secret')), '缺少演示密钥参数的示例')
  assert.ok(has(spec => spec.sources?.some(source => source.type === 'file' && source.config.mode === 'images') && spec.skin === 'image' && children(spec).some(child => child.type === 'image')), '缺少相册示例')
  assert.ok(has(spec => spec.sources?.some(source => source.type === 'browser' && source.config.waitFor)), '缺少浏览器抓取示例')
  assert.ok(has(spec => spec.sources?.some(source => source.type === 'ai' && Array.isArray(source.config.fields))), '缺少 AI 摘要示例')
  // 相册 + 弹窗：点击打开大尺寸弹窗，弹窗里用同一份数据轮播完整的图片
  assert.ok(has(spec => spec.onClick?.type === 'popup' && spec.popups?.some(popup => popup.id === spec.onClick.popup && popup.size === 'lg' &&
    popup.view.children.some(child => child.type === 'image' && child.fit === 'contain' && child.items === children(spec).find(item => item.type === 'image')?.items))), '缺少点击打开弹窗看大图的相册示例')
  // 自定义页面：带一个只靠属性就能触发刷新的图标
  assert.ok(has(spec => spec.view?.type === 'html' && spec.view.html.includes('data-mcx-action="refresh"') && spec.view.html.includes("addEventListener('mcx:data'")), '缺少带刷新图标的自定义页面示例')
})

test('skill：文档写清了点击的三层、弹窗与自定义页面里能触发的四个动词，以及浏览器抓取按站点授权', () => {
  const card = readReference('card')
  const widgets = readReference('widgets')
  const sources = readReference('sources')
  const skill = loadSkill().content
  // 点击的三层与弹窗
  for (const keyword of ['卡片的 `onClick`', '组件上的 `action`', '自定义 HTML 里的元素', '`popups`', '同一份数据', '`sm`', '`md`', '`lg`', `最多 ${POPUPS_MAX} 个`]) {
    assert.ok(card.includes(keyword), `卡片规格缺少关于「${keyword}」的说明`)
  }
  assert.ok(widgets.includes('任何组件都可以多写一个 `action` 属性'))
  // 自定义页面里的点击写法：属性与脚本两种，四个动词一个不少，并说明为什么别的不行
  for (const text of [card, skill]) {
    for (const keyword of ['data-mcx-action', 'popup:<弹窗 id>', 'mcx.refresh()', 'mcx.detail()', 'mcx.close()']) assert.ok(text.includes(keyword), `缺少 ${keyword}`)
    assert.match(text, /mcx\.popup\('<(弹窗 )?id>'\)/)
  }
  for (const verb of ['refresh', 'detail', 'close']) assert.ok(card.includes(`data-mcx-action="${verb}"`), `卡片规格缺少 data-mcx-action="${verb}"`)
  assert.ok(card.includes('data-mcx-action="popup:<弹窗 id>"'))
  assert.match(card, /分辨不了某一条具体的请求是不是那次点击发出的/)
  assert.match(card, /event\.preventDefault\(\)/)
  assert.match(card, /点到没有标记的空白处时，执行卡片的 `onClick`/)
  // 浏览器抓取按站点授权：状态文本、落点校验的报错、试跑要带 cardId
  for (const keyword of ['浏览器抓取的站点待确认', '页面跳转到了未确认的站点', '`cardId`', 'needs-authorization', '浏览器抓取 → ']) {
    assert.ok(sources.includes(keyword), `数据源参考缺少关于「${keyword}」的说明`)
  }
  assert.ok(sources.includes(BROWSER_PENDING_TEXT) && sources.includes(TEXT_REDIRECTED), '文档里的状态文本与代码一致')
  assert.match(skill, /`browser`.*登录态.*确认/s)
  assert.match(skill, /带 `cardId` 试跑/)
})

test('skill：组件参考末尾的完整示例也是合法卡片', () => {
  const full = jsonBlocks(readReference('widgets')).map(block => JSON.parse(block)).filter(value => value.view && value.title)
  assert.equal(full.length, 1)
  assert.deepEqual(validateCard(normalizeCard(full[0])).errors, [])
})

test('skill：示例经创建工具都能真的建出卡片，互不重叠', async () => {
  const dir = path.join(tmpRoot, 'create')
  fs.mkdirSync(dir, { recursive: true })
  const store = createCardStore({ file: path.join(dir, 'cards.json'), debounceMs: 60000 })
  store.load()
  stores.push(store)
  const cards = createCardService({ store })
  const create = createTools({ cards }).find(tool => tool.name === 'magic_cards_create')
  for (const spec of examples()) {
    const result = await create.execute({ card: spec })
    assert.equal(result.ok, true, `示例「${spec.title}」创建失败：${JSON.stringify(result)}`)
    assert.equal(result.title, spec.title)
  }
  const all = cards.list()
  assert.equal(all.length, 12)
  assert.ok(all.every(item => item.card.createdBy === 'ai'))
  const command = all.find(item => item.card.sources.some(source => source.type === 'command'))
  assert.equal(command.runtime.pendingAuth[0].kind, 'command', '本机命令示例建好后处于待授权')
  const album = all.find(item => item.card.sources.some(source => source.config.mode === 'images'))
  assert.deepEqual(album.runtime.pendingAuth.map(item => [item.kind, item.where, item.value]), [['file', 'sources.pics', 'D:/Pictures/family']], '相册示例建好后目录待授权')
  const site = all.find(item => item.card.sources.some(source => source.type === 'browser'))
  assert.deepEqual(site.runtime.pendingAuth.map(item => [item.kind, item.where, item.target]), [['browser', 'sources.page', 'https://tickets.example.com']], '浏览器抓取示例建好后站点待确认')
  const page = all.find(item => item.card.view.type === 'html')
  assert.deepEqual(page.runtime.pendingAuth.map(item => [item.kind, item.where]), [['html', 'view']], '自定义页面示例建好后待确认')
  const popup = all.find(item => item.card.popups.length > 0)
  assert.deepEqual([popup.card.onClick, popup.card.popups.map(item => [item.id, item.size])], [{ type: 'popup', popup: 'big' }, [['big', 'lg']]])
})

test('skill：registerSkill 把名称、描述、正文与资源目录交给宿主，卸载时注销', () => {
  const registered = []
  let disposed = 0
  const events = []
  const ctx = { get: name => (name === 'skills' ? { register: skill => { registered.push(skill); return () => { disposed++ } } } : undefined) }
  const result = registerSkill(ctx, { devlog: { write: (event, data) => events.push({ event, data }) } })
  assert.equal(result.ok, true)
  assert.equal(registered.length, 1)
  const [skill] = registered
  assert.equal(skill.name, 'magic-cards')
  assert.equal(skill.description, loadSkill().description)
  assert.equal(skill.content, loadSkill().content)
  assert.deepEqual(skill.invocation, { modelInvocable: true, userInvocable: true })
  assert.deepEqual(skill.resourceBase, { kind: 'directory', path: skillDir() })
  assert.deepEqual(events.map(item => item.event), ['skill.registered'])
  result.dispose()
  assert.equal(disposed, 1)
})

test('skill：skills 服务缺失或注册出错时降级，不抛异常并记下原因', () => {
  const events = []
  const devlog = { write: (event, data) => events.push({ event, data }) }
  for (const ctx of [{}, { get: () => undefined }, { get: () => ({}) }, { get: () => { throw new Error('x') } }]) {
    const result = registerSkill(ctx, { devlog })
    assert.equal(result.ok, false)
    assert.match(result.reason, /未提供 skills 服务/)
    assert.doesNotThrow(() => result.dispose())
  }
  const broken = { get: () => ({ register: () => { throw new Error('名称冲突') } }) }
  const result = registerSkill(broken, { devlog })
  assert.equal(result.ok, false)
  assert.equal(result.reason, '名称冲突')
  assert.equal(events.length, 5)
  assert.ok(events.every(item => item.event === 'skill.unavailable'))
  assert.doesNotThrow(() => registerSkill(broken))
})
