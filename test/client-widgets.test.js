/*
 * @Description: 组件库纯函数测试：数值与序列换算、弧长、柱高、可用性条、倒计时、Markdown 子集，以及卡片展示模型
 * @Author: Yohann
 * @Date: 2026-12-24 16:50:00
 * @FilePath: /test/client-widgets.test.js
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardClassName, cardFlags, cardScope, cardStyle, countAlerts, latestAt, renderChildren, secretNeeds, statusKind } from '../src/client/board/model.js'
import {
  agoParts,
  areaPath,
  areaPoints,
  barHeights,
  carouselDots,
  chartPoints,
  clampRatio,
  clockParts,
  colorStyle,
  colorVar,
  countdownParts,
  dateTimeText,
  donutArcs,
  gaugeArc,
  heatLevels,
  linePath,
  normalizeTicks,
  polylinePoints,
  progressPercent,
  resolveSeries,
  safeHref,
  safeImageSrc,
  seriesBounds,
  toList,
  toNumber,
  toText,
  uptimeText
} from '../src/client/widgets/calc.js'
import { parseInline, parseMarkdown } from '../src/client/widgets/markdown.js'

test('toNumber / toText / toList：模板取不到值时不产生 NaN 或 "undefined"', () => {
  assert.equal(toNumber(37), 37)
  assert.equal(toNumber(' 37.5 '), 37.5)
  assert.equal(toNumber('2,899'), 2899)
  assert.equal(toNumber('-1e3'), -1000)
  for (const bad of [undefined, null, '', 'abc', '12px', NaN, Infinity, {}, [], true]) assert.equal(toNumber(bad), null)
  assert.equal(toText(undefined), '')
  assert.equal(toText(null), '')
  assert.equal(toText(0), '0')
  assert.equal(toText(NaN), '')
  assert.equal(toText('a'), 'a')
  assert.equal(toText({ a: 1 }), '{"a":1}')
  assert.deepEqual(toList(undefined), [])
  assert.deepEqual(toList('x'), [])
  assert.deepEqual(toList([1]), [1])
  assert.equal(clampRatio(1.5), 1)
  assert.equal(clampRatio(-1), 0)
  assert.equal(clampRatio(NaN), 0)
})

test('colorVar / colorStyle：只认 c1–c6', () => {
  assert.equal(colorVar('c3'), 'var(--mc-c3)')
  assert.equal(colorVar('c7'), undefined)
  assert.equal(colorVar('red;background:url(x)'), undefined)
  assert.deepEqual(colorStyle('c1'), { '--k': 'var(--mc-c1)' })
  assert.equal(colorStyle(undefined), undefined)
})

test('safeHref / safeImageSrc：只放行安全的协议；远程图片要调用方明确允许', () => {
  assert.equal(safeHref('https://example.com/a'), 'https://example.com/a')
  assert.equal(safeHref(' http://example.com '), 'http://example.com')
  for (const bad of ['javascript:alert(1)', 'file:///c:/x', 'data:text/html,<b>', '//example.com', '', null, 1]) assert.equal(safeHref(bad), null)
  assert.ok(safeImageSrc('data:image/svg+xml,%3Csvg%3E'))
  assert.ok(safeImageSrc('data:image/png;base64,AAAA'))
  assert.equal(safeImageSrc('https://example.com/a.jpg'), null, '缺省不放行远程图片：能不能放行要看规格原文')
  assert.ok(safeImageSrc('https://example.com/a.jpg', true))
  for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', 'file:///c:/a.png', 'C:\\a.png', null]) assert.equal(safeImageSrc(bad, true), null)
})

test('resolveSeries：values 直接取，from 取历史，非数字的点丢弃', () => {
  assert.deepEqual(resolveSeries({ values: [1, '2', 'x', null, 3.5] }), [1, 2, 3.5])
  const history = { 'main.price': [[1000, 10], [2000, '11'], [3000, null], [4000, 12]] }
  assert.deepEqual(resolveSeries({ from: 'main.price' }, history), [10, 11, 12])
  assert.deepEqual(resolveSeries({ from: 'main.none' }, history), [])
  assert.deepEqual(resolveSeries({ from: 'toString' }, history), [], '不能取到原型上的属性')
  assert.deepEqual(resolveSeries({ from: 'main.price' }), [])
  assert.deepEqual(resolveSeries({ values: 'oops' }), [])
  for (const bad of [null, undefined, 'x', 1]) assert.deepEqual(resolveSeries(bad, history), [])
})

test('seriesBounds / chartPoints：多条序列共用纵向比例尺', () => {
  assert.equal(seriesBounds([[], []]), null)
  assert.deepEqual(seriesBounds([[3, 1], [7]]), { min: 1, max: 7 })
  const box = { width: 200, height: 52, top: 8, bottom: 8 }
  const [a, b] = chartPoints([[0, 10, 5], [0, 0]], box)
  assert.deepEqual(a, [[0, 44], [100, 8], [200, 26]])
  assert.deepEqual(b, [[0, 44], [200, 44]], '第二条序列用的是同一个比例尺，所以贴在底部')
  assert.deepEqual(chartPoints([[5]], box), [[[0, 26], [200, 26]]], '单点补成水平线，值全相等时画在中间')
  assert.deepEqual(chartPoints([[2, 2, 2]], box)[0].map(point => point[1]), [26, 26, 26])
  assert.deepEqual(chartPoints([[], [1, 2]], box)[0], [])
  assert.deepEqual(chartPoints([], box), [])
  for (const [x, y] of chartPoints([[1.234, 9.87, 3.3333]], box)[0]) {
    assert.ok(Number.isFinite(x) && Number.isFinite(y))
    assert.ok(String(y).length <= 6, '坐标保留两位小数')
  }
})

test('polylinePoints / areaPoints / linePath / areaPath', () => {
  const points = [[0, 10], [50, 10], [100, 30]]
  assert.equal(polylinePoints(points), '0,10 50,10 100,30')
  assert.equal(areaPoints(points, 52), '0,10 50,10 100,30 100,52 0,52')
  assert.equal(areaPoints([], 52), '')
  assert.equal(linePath(points), 'M0 10L50 10L100 30')
  assert.equal(linePath(points, true), 'M0 10H50H100V30', '阶梯线：值不变只画横线，变了才加竖线')
  assert.equal(areaPath(points, 84, true), 'M0 10H50H100V30V84H0Z')
  assert.equal(linePath([]), '')
  assert.equal(areaPath([], 84), '')
})

test('barHeights：按最大值或给定上限归一化', () => {
  const bars = barHeights([{ label: '一', value: 12 }, { label: '二', value: 9 }, { label: '三', value: 14, highlight: true }, { label: '四', empty: true }], 18)
  assert.deepEqual(bars.map(bar => bar.percent), [67, 50, 78, 0], '与设计稿「本周会话」的柱高一致')
  assert.deepEqual(bars.map(bar => bar.empty), [false, false, false, true])
  assert.equal(bars[2].highlight, true)
  assert.deepEqual(barHeights([{ value: 5 }, { value: 10 }]).map(bar => bar.percent), [50, 100])
  assert.deepEqual(barHeights([{ value: 0.01 }, { value: 100 }]).map(bar => bar.percent), [4, 100], '非空的柱子至少 4%')
  assert.deepEqual(barHeights([{ value: 50 }], 10).map(bar => bar.percent), [100], '超过上限时封顶')
  assert.deepEqual(barHeights([{ label: 'x', value: 'abc' }])[0], { label: 'x', value: null, highlight: false, empty: true, percent: 0 })
  assert.deepEqual(barHeights([{ value: 0 }, { value: 0 }]).map(bar => bar.percent), [4, 4])
  assert.deepEqual(barHeights(undefined), [])
  assert.deepEqual(barHeights([null, 'x', 3]), [])
})

test('progressPercent', () => {
  assert.equal(progressPercent(82), 82)
  assert.equal(progressPercent(21, 28), 75)
  assert.equal(progressPercent(150), 100)
  assert.equal(progressPercent(-5), 0)
  assert.equal(progressPercent('45'), 45)
  assert.equal(progressPercent(undefined), 0)
  assert.equal(progressPercent(5, 0), 5, '上限非法时按 100 算')
})

test('donutArcs：单段与多段的弧长', () => {
  const single = donutArcs({ value: 36, max: 100 })
  assert.equal(single.circumference, 163.4)
  assert.equal(single.arcs.length, 1)
  assert.deepEqual({ dash: single.arcs[0].dash, gap: single.arcs[0].gap, offset: single.arcs[0].offset, percent: single.arcs[0].percent }, { dash: 58.8, gap: 163.4, offset: 0, percent: 36 })
  assert.deepEqual(donutArcs({ value: 0 }).arcs, [], '0 不画弧，避免圆头线帽留下一个点')
  assert.equal(donutArcs({ value: 500 }).arcs[0].dash, 163.4)
  assert.deepEqual(donutArcs({}).arcs, [])
  assert.deepEqual(donutArcs(null).arcs, [])

  const multi = donutArcs({ segments: [{ label: '代码', value: 52, color: 'c1' }, { label: '文档', value: 30 }, { label: '其他', value: 18 }, { label: '空', value: 0 }] })
  assert.deepEqual(multi.arcs.map(arc => arc.dash), [85, 49, 29.4], '与设计稿样张里的三段弧长一致')
  assert.deepEqual(multi.arcs.map(arc => arc.offset), [0, -85, -134])
  assert.deepEqual(multi.arcs.map(arc => arc.percent), [52, 30, 18])
  assert.equal(multi.arcs[0].color, 'c1')
  assert.equal(multi.ratio, 1)
  const partial = donutArcs({ max: 200, segments: [{ value: 50 }, { value: 50 }] })
  assert.deepEqual(partial.arcs.map(arc => arc.percent), [25, 25], '给了更大的 max 时留出空缺')
  assert.equal(partial.ratio, 0.5)
})

test('gaugeArc：半圆弧长', () => {
  assert.deepEqual(gaugeArc(68), { ratio: 0.68, dash: 94, length: 138.2 })
  assert.equal(gaugeArc(30, 20, 40).ratio, 0.5)
  assert.equal(gaugeArc(999).ratio, 1)
  assert.equal(gaugeArc(-5).dash, 0)
  assert.equal(gaugeArc(undefined).dash, 0)
  assert.equal(gaugeArc(5, 10, 10).ratio, 0, '上下限相等时不除以 0')
})

test('normalizeTicks / uptimeText', () => {
  const ticks = normalizeTicks([...Array.from({ length: 20 }, () => 1), 0, 0])
  assert.equal(ticks.length, 16, '只保留最近 16 次')
  assert.deepEqual(ticks.slice(-3), [true, false, false])
  assert.deepEqual(normalizeTicks([1, true, '1', 0, false, null, 'x']), [true, true, true, false, false, false, false])
  assert.deepEqual(normalizeTicks(undefined), [])
  assert.equal(uptimeText(normalizeTicks([1, 1, 1, 1, 1, 1, 1, 0])), '87.5%')
  assert.equal(uptimeText(normalizeTicks([1, 1])), '100%')
  assert.equal(uptimeText([]), '')
})

test('heatLevels / carouselDots', () => {
  assert.deepEqual(heatLevels([0, 45.4, 100, 150, -3, 'x', '20']), [0, 45, 100, 100, 0, 0, 20])
  assert.deepEqual(heatLevels(null), [])
  assert.deepEqual(carouselDots(3, 12), { count: 5, active: 2 }, '与设计稿相册的圆点一致')
  assert.deepEqual(carouselDots(1, 12), { count: 5, active: 0 })
  assert.deepEqual(carouselDots(6, 12), { count: 5, active: 2 })
  assert.deepEqual(carouselDots(11, 12), { count: 5, active: 3 })
  assert.deepEqual(carouselDots(12, 12), { count: 5, active: 4 })
  assert.deepEqual(carouselDots(2, 3), { count: 3, active: 1 })
  assert.deepEqual(carouselDots(99, 3), { count: 3, active: 2 })
  assert.deepEqual(carouselDots(1, 1), { count: 0, active: -1 })
  assert.deepEqual(carouselDots(undefined, undefined), { count: 0, active: -1 })
})

test('countdownParts：只显示最大的两个级别', () => {
  const now = Date.parse('2026-12-24T14:00:00+08:00')
  assert.deepEqual(countdownParts('2027-01-01T00:00:00+08:00', now).parts, [{ value: 7, unit: 'd' }, { value: 10, unit: 'h' }])
  assert.deepEqual(countdownParts(now + 3723000, now).parts, [{ value: 1, unit: 'h' }, { value: 2, unit: 'm' }])
  assert.deepEqual(countdownParts(now + 65000, now).parts, [{ value: 1, unit: 'm' }, { value: 5, unit: 's' }])
  assert.deepEqual(countdownParts(now + 9000, now).parts, [{ value: 9, unit: 's' }])
  assert.deepEqual(countdownParts(now + 86400000, now).parts, [{ value: 1, unit: 'd' }, { value: 0, unit: 'h' }])
  assert.deepEqual(countdownParts(now - 1, now), { valid: true, done: true, parts: [{ value: 0, unit: 's' }] })
  assert.deepEqual(countdownParts('不是时间', now), { valid: false, done: false, parts: [] })
  assert.equal(countdownParts(undefined, now).valid, false)
})

test('clockParts / agoParts / dateTimeText', () => {
  const now = new Date(2026, 11, 24, 13, 58, 7).getTime()
  assert.deepEqual(clockParts(now), { time: '13:58:07', month: 12, day: 24, weekday: 4 })
  assert.deepEqual(agoParts(now - 2000, now), { kind: 'sec', n: 2 })
  assert.deepEqual(agoParts(now + 5000, now), { kind: 'sec', n: 0 }, '宿主时钟略快时不显示负数')
  assert.deepEqual(agoParts(now - 12 * 60000, now), { kind: 'min', n: 12 })
  assert.deepEqual(agoParts(new Date(2026, 11, 24, 9, 0, 0).getTime(), now), { kind: 'today', time: '09:00' })
  assert.deepEqual(agoParts(new Date(2026, 11, 20, 18, 0, 0).toISOString(), now), { kind: 'date', date: '12-20', time: '18:00' })
  assert.equal(agoParts('x', now), null)
  assert.equal(dateTimeText(new Date(2026, 11, 20, 18, 0, 0).toISOString()), '12-20 18:00')
  assert.equal(dateTimeText(undefined), '')
})

test('parseInline：加粗、行内代码、链接；不安全的链接只留文字', () => {
  assert.deepEqual(parseInline('**今日值班**：后端组。见 `ops/handover.md`'), [
    { type: 'strong', text: '今日值班' },
    { type: 'text', text: '：后端组。见 ' },
    { type: 'code', text: 'ops/handover.md' }
  ])
  assert.deepEqual(parseInline('看 [文档](https://example.com/a) 和 [坏链接](javascript:alert(1))'), [
    { type: 'text', text: '看 ' },
    { type: 'link', text: '文档', href: 'https://example.com/a' },
    { type: 'text', text: ' 和 坏链接)' }
  ])
  assert.deepEqual(parseInline('<img src=x onerror=alert(1)>'), [{ type: 'text', text: '<img src=x onerror=alert(1)>' }], '标签只是普通文字')
  assert.deepEqual(parseInline(''), [])
  assert.deepEqual(parseInline('2 * 3 * 4 和 `未闭合'), [{ type: 'text', text: '2 * 3 * 4 和 `未闭合' }])
})

test('parseMarkdown：段落、无序列表、代码块', () => {
  const blocks = parseMarkdown('第一段\n\n- 甲\n* **乙**\n\n```\nRemove-Item x\n第二行\n```\n尾巴')
  assert.deepEqual(blocks.map(block => block.type), ['p', 'ul', 'code', 'p'])
  assert.equal(blocks[1].items.length, 2)
  assert.deepEqual(blocks[1].items[1], [{ type: 'strong', text: '乙' }])
  assert.equal(blocks[2].text, 'Remove-Item x\n第二行')
  assert.deepEqual(parseMarkdown('甲\n- 乙\n\n丙', { list: true }), [
    { type: 'ul', items: [[{ type: 'text', text: '甲' }], [{ type: 'text', text: '乙' }]] },
    { type: 'ul', items: [[{ type: 'text', text: '丙' }]] }
  ])
  assert.deepEqual(parseMarkdown('```\n没有结束围栏'), [{ type: 'code', text: '没有结束围栏' }], '缺结束围栏也不丢内容')
  assert.deepEqual(parseMarkdown(undefined), [])
  assert.deepEqual(parseMarkdown(42), [{ type: 'p', inline: [{ type: 'text', text: '42' }] }])
  assert.equal(parseMarkdown('x'.repeat(20000))[0].inline[0].text.length, 8000, '超长文本被截断')
})

test('model.cardScope / renderChildren：展开模板，组件类型不参与模板', () => {
  const card = {
    params: { values: { city: '杭州' } },
    view: {
      type: 'stack',
      children: [
        { type: 'metric', value: '{{main.cpu}}', aside: '{{params.city}} · {{main.temp}} ℃' },
        { type: 'spark', series: [{ values: '{{main.trend}}' }] },
        { type: '{{main.kind}}', text: 'x' },
        'not-an-object',
        { type: 'caption', text: '{{main.missing}}' }
      ]
    }
  }
  const runtime = { data: { main: { cpu: 37, temp: 61, trend: [1, 2, 3], kind: 'text' }, params: { city: '被覆盖' } } }
  assert.deepEqual(cardScope(card, runtime).params, { city: '杭州' }, '参数不会被同名数据覆盖')
  const children = renderChildren(card, runtime)
  assert.deepEqual(children[0], { type: 'metric', value: 37, aside: '杭州 · 61 ℃' })
  assert.deepEqual(children[1].series[0].values, [1, 2, 3], '整串引用保留数组类型')
  assert.equal(children[2].type, '{{main.kind}}', '类型保持规格原文，不能由数据决定')
  assert.deepEqual(children[3], { type: undefined })
  assert.equal(children[4].text, undefined)
  assert.deepEqual(renderChildren({ view: { type: 'html', html: '<b>x</b>' } }, runtime), [])
  assert.deepEqual(renderChildren(null, null), [])
  assert.deepEqual(renderChildren({ view: { type: 'stack', children: 'x' } }, {}), [])
})

test('model.countAlerts / latestAt / cardFlags / cardClassName / cardStyle', () => {
  const children = [
    { type: 'status', items: [{ state: 'ok' }, { state: 'err' }, null] },
    { type: 'uptime', items: [{ state: 'err' }] },
    { type: 'feed', items: [{ state: 'err' }] }
  ]
  const runtime = {
    status: { a: { ok: true, at: '2026-12-24T06:00:00.000Z' }, b: { ok: false, at: '2026-12-24T06:00:38.000Z' } },
    pendingAuth: [{ kind: 'command', where: 'onClick', value: 'x' }]
  }
  assert.equal(countAlerts(children, runtime), 3)
  assert.equal(countAlerts([], {}), 0)
  assert.equal(latestAt(runtime), Date.parse('2026-12-24T06:00:38.000Z'))
  assert.equal(latestAt({}), null)

  const flags = cardFlags({ skin: 'tint', color: 'c5', showTitle: false, sources: [{ type: 'ai' }] }, runtime, children)
  assert.deepEqual(flags, { skin: 'tint', color: 'c5', showTitle: false, hidden: false, pending: true, needsSecret: null, secretReason: '', alerts: 3, ai: true, skipped: null, unavailable: null })
  assert.equal(cardClassName(flags), 'mc-card sk-tint no-h is-alert is-pending')
  assert.deepEqual(cardStyle(flags, { x: 1, y: 6, w: 6, h: 2 }), { '--x': 1, '--y': 6, '--w': 6, '--h': 2, '--sk': 'var(--mc-c5)' })

  const plain = cardFlags({ hidden: true, skin: 'nope', color: 'zz' }, runtime, children)
  assert.deepEqual(plain, { skin: 'plain', color: 'c1', showTitle: true, hidden: true, pending: true, needsSecret: null, secretReason: '', alerts: 0, ai: false, skipped: null, unavailable: null }, '非法外观与颜色回到默认值，隐藏的卡片不提示异常')
  assert.equal(cardClassName(plain), 'mc-card is-pending is-off')
  assert.equal(cardStyle(plain, { x: 2, y: 1, w: 3, h: 2 })['--k'], 'var(--mc-c1)')
  const solid = cardFlags({ skin: 'solid', color: 'c2' }, {}, [])
  assert.equal(cardStyle(solid, { x: 1, y: 1, w: 3, h: 2 })['--sk'], 'var(--mc-s2)')
  assert.equal(Object.hasOwn(cardStyle(solid, { x: 1, y: 1, w: 3, h: 2 }), '--k'), false, '纯色外观的图表色由样式表决定')
  const image = cardFlags({ skin: 'image' }, {}, [])
  assert.deepEqual(Object.keys(cardStyle(image, { x: 1, y: 1, w: 2, h: 3 })), ['--x', '--y', '--w', '--h'])
})

test('model：缺密钥的数据源是「待填密钥」而不是异常——不计入异常数、不变红，填好后不再提示', () => {
  const missing = { ok: false, needsSecret: 'token', error: '密钥「比价接口令牌」未设置' }
  assert.equal(statusKind(missing), 'secret')
  assert.equal(statusKind({ ok: false, error: '密钥「token」未设置' }), 'err', '宿主较旧、没带 needsSecret 时仍按失败（没有依据就不改判）')
  assert.equal(statusKind({ ok: false, pending: true, needsSecret: 'token', error: '待授权' }), 'pending', '待授权优先：先授权才轮得到密钥')
  assert.equal(statusKind({ ok: false, needsSecret: '' }), 'err')

  const runtime = { status: { main: missing, other: { ok: true, at: '2026-12-24T06:00:00.000Z' }, twin: missing, more: { ok: false, needsSecret: 'pass', error: '密钥「pass」未设置' } }, secrets: { token: false, pass: false } }
  assert.equal(countAlerts([], runtime), 0, '等着填密钥的数据源不算异常')
  assert.deepEqual(secretNeeds(runtime), [{ key: 'token', reason: '密钥「比价接口令牌」未设置' }, { key: 'pass', reason: '密钥「pass」未设置' }], '同一个密钥只列一次')
  const flags = cardFlags({ sources: [] }, runtime, [])
  assert.deepEqual([flags.needsSecret, flags.secretReason, flags.alerts], ['token', '密钥「比价接口令牌」未设置', 0])
  assert.equal(cardClassName(flags), 'mc-card', '不带异常的红框')
  assert.equal(cardFlags({ hidden: true }, runtime, []).needsSecret, null, '隐藏的卡片不刷新，也不提示')

  // 密钥刚填好、数据源还没重跑出结果：状态还是旧的，但已经没有东西要填，标签随之消失
  const filled = { ...runtime, secrets: { token: true, pass: false } }
  assert.deepEqual(secretNeeds(filled).map(item => item.key), ['pass'], '填完一个提示下一个')
  assert.equal(cardFlags({}, { ...runtime, secrets: { token: true, pass: true } }, []).needsSecret, null)
  // 重跑出了结果：状态里不再有 needsSecret
  assert.equal(cardFlags({}, { status: { main: { ok: true, at: '2026-12-24T06:00:00.000Z' } }, secrets: { token: true } }, []).needsSecret, null)
  assert.deepEqual(secretNeeds(undefined), [])
})
