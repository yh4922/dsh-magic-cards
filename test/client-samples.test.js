/*
 * @Description: 示例卡片测试：全部通过规格校验、布局无重叠、与设计稿的数量和标签一致、不含敏感内容
 * @Author: Yohann
 * @Date: 2026-12-24 16:55:00
 * @FilePath: /test/client-samples.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boardHeight, hasOverlap } from '../src/shared/layout.js'
import { GRID_COLS } from '../src/shared/limits.js'
import { sampleCards } from '../src/shared/samples.js'
import { normalizeCard, sensitiveItems, validateCard, WIDGET_TYPES } from '../src/shared/spec.js'
import { collectRefs } from '../src/shared/template.js'

const NOW = Date.parse('2026-12-24T14:00:00+08:00')
const cards = sampleCards({ now: NOW })
const visible = cards.filter(card => !card.hidden)
const hidden = cards.filter(card => card.hidden)
const byTitle = title => cards.find(card => card.title === title)

test('示例卡片：每一张都能通过 validateCard，且已经是归一化后的形态', () => {
  assert.ok(cards.length > 0)
  for (const card of cards) {
    const result = validateCard(card)
    assert.deepEqual(result.errors, [], `「${card.title}」应通过校验`)
    assert.equal(result.ok, true)
    assert.deepEqual(normalizeCard(card, { now: NOW }), card, `「${card.title}」再归一化一次不应有变化`)
    assert.doesNotThrow(() => JSON.stringify(card))
  }
})

test('示例卡片：数量、标题开关、外观与设计稿看板一致', () => {
  // 设计稿 board.html 的可见网格里实际画了 11 张卡片（副标题写的 10 是漏数了无标签的相册），另有 2 张已隐藏
  assert.equal(visible.length, 11)
  assert.equal(hidden.length, 2)
  assert.deepEqual(visible.map(card => card.title), [
    'CPU 使用率', '内存', '网络流量', '元旦发版', '服务可用性', '前端周刊', '显示器到手价', '相册', '仓库动态摘要', '清理构建缓存', '本周会话'
  ])
  assert.deepEqual(hidden.map(card => card.title), ['美元兑人民币', 'D 盘空间'])
  assert.deepEqual(cards.filter(card => !card.showTitle).map(card => card.title), ['元旦发版', '相册'])
  assert.deepEqual(Object.fromEntries(visible.map(card => [card.title, card.skin])), {
    'CPU 使用率': 'plain',
    内存: 'plain',
    网络流量: 'plain',
    元旦发版: 'solid',
    服务可用性: 'plain',
    前端周刊: 'plain',
    显示器到手价: 'plain',
    相册: 'image',
    仓库动态摘要: 'tint',
    清理构建缓存: 'plain',
    本周会话: 'tint'
  })
  assert.equal(byTitle('CPU 使用率').pinned, true)
  assert.equal(new Set(cards.map(card => card.id)).size, cards.length, '卡片 id 不重复')
  assert.notDeepEqual(sampleCards({ now: NOW }).map(card => card.id), cards.map(card => card.id), '每次调用生成新的 id')
})

test('示例卡片：标签计数与设计稿筛选栏一致（监控 5、资讯 2、工作 3）', () => {
  const counts = {}
  for (const card of visible) for (const tag of card.tags) counts[tag] = (counts[tag] ?? 0) + 1
  assert.deepEqual(counts, { 监控: 5, 工作: 3, 资讯: 2 })
})

test('示例卡片：布局与设计稿一致，互不重叠且不留空洞', () => {
  assert.deepEqual(Object.fromEntries(visible.map(card => [card.title, card.layout])), {
    'CPU 使用率': { x: 1, y: 1, w: 3, h: 2 },
    内存: { x: 4, y: 1, w: 3, h: 2 },
    网络流量: { x: 7, y: 1, w: 3, h: 2 },
    元旦发版: { x: 10, y: 1, w: 3, h: 2 },
    服务可用性: { x: 1, y: 3, w: 4, h: 3 },
    前端周刊: { x: 5, y: 3, w: 3, h: 3 },
    显示器到手价: { x: 8, y: 3, w: 3, h: 3 },
    相册: { x: 11, y: 3, w: 2, h: 3 },
    仓库动态摘要: { x: 1, y: 6, w: 6, h: 2 },
    清理构建缓存: { x: 7, y: 6, w: 3, h: 2 },
    本周会话: { x: 10, y: 6, w: 3, h: 2 }
  })
  assert.equal(hasOverlap(visible.map(card => card.layout)), false, '可见卡片不重叠')
  assert.equal(hasOverlap(cards.map(card => card.layout)), false, '连同已隐藏的卡片也不重叠')
  const area = visible.reduce((sum, card) => sum + card.layout.w * card.layout.h, 0)
  assert.equal(area, GRID_COLS * boardHeight(visible.map(card => card.layout)), '可见卡片正好铺满 7 行')
})

test('示例卡片：只用内联数值或 static 数据源，不带规则和需要授权的内容', () => {
  for (const card of cards) {
    assert.ok(card.sources.every(source => source.type === 'static' && source.schedule.mode === 'manual'), `「${card.title}」只能用 static 数据源`)
    assert.deepEqual(card.rules, [])
    assert.deepEqual(card.onClick, { type: 'detail' })
    assert.deepEqual(sensitiveItems(card), [], `「${card.title}」不应包含需要授权的内容`)
    assert.equal(card.projectId, null)
    assert.equal(card.view.type, 'stack')
    for (const child of card.view.children) assert.ok(WIDGET_TYPES.includes(child.type), `未知组件类型 ${child.type}`)
    // 模板引用必须能在自己的 static 数据里取到，否则卡片上会出现空白
    const data = Object.fromEntries(card.sources.map(source => [source.id, source.config.value]))
    for (const ref of collectRefs(card.view)) {
      const value = ref.split('.').reduce((node, key) => (node === undefined || node === null ? undefined : node[key]), data)
      assert.notEqual(value, undefined, `「${card.title}」的模板 {{${ref}}} 取不到值`)
    }
  }
})

test('示例卡片：相册用内联 SVG 占位图，倒计时指向下一个元旦', () => {
  const photo = byTitle('相册').view.children.find(child => child.type === 'image')
  assert.match(photo.src, /^data:image\/svg\+xml,/)
  assert.ok(decodeURIComponent(photo.src).includes('<linearGradient'))
  assert.equal(/href|url\(\s*['"]?https?:/.test(decodeURIComponent(photo.src)), false, '占位图不引用外部资源')

  const clock = byTitle('元旦发版').view.children.find(child => child.type === 'clock')
  assert.equal(clock.mode, 'countdown')
  const target = new Date(clock.target)
  assert.deepEqual([target.getFullYear(), target.getMonth(), target.getDate(), target.getHours()], [2027, 0, 1, 0])
  assert.equal(clock.caption, '距元旦发版 · 1 月 1 日 周五')
  const later = sampleCards({ now: new Date(2027, 5, 1).getTime() }).find(card => card.title === '元旦发版')
  assert.equal(new Date(later.view.children[0].target).getFullYear(), 2028, '示例里的倒计时永远指向未来')
})
