/*
 * @Description: 示例卡片：与设计稿看板一致的一组卡片规格，用于空看板的「填充示例卡片」和渲染测试
 * @Author: Yohann
 * @Date: 2026-12-24 16:00:00
 * @FilePath: /src/shared/samples.js
 */
import { normalizeCard } from './spec.js'

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

/**
 * 相册的占位图：内联 SVG 渐变。示例不能依赖本机图片文件夹（那需要授权），也不应该去联网取图
 * @returns {string} data URL
 */
function placeholderPhoto () {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 360" preserveAspectRatio="none">' +
    '<defs>' +
    '<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#27456b"/><stop offset=".46" stop-color="#d98f6a"/><stop offset=".62" stop-color="#f3c98b"/><stop offset="1" stop-color="#1d3a4f"/>' +
    '</linearGradient>' +
    '<linearGradient id="lake" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#c98a6d" stop-opacity=".85"/><stop offset="1" stop-color="#16303f"/>' +
    '</linearGradient>' +
    '</defs>' +
    '<rect width="240" height="360" fill="url(#sky)"/>' +
    '<path d="M0 214l38-34 30 20 44-46 40 38 34-22 54 44v14H0z" fill="#22384d"/>' +
    '<rect y="226" width="240" height="134" fill="url(#lake)"/>' +
    '<path d="M92 262h58l-8 10h-42z" fill="#12202b"/>' +
    '</svg>'
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/**
 * 下一个元旦（本地时区）。示例里的倒计时永远指向未来，不会装上去就显示「已到」
 * @param {number} now
 * @returns {Date}
 */
function nextNewYear (now) {
  return new Date(new Date(now).getFullYear() + 1, 0, 1, 0, 0, 0, 0)
}

/** 16 次检查全部成功 / 最近 3 次失败，对应设计稿里的可用性条 */
const TICKS_OK = Array.from({ length: 16 }, () => 1)
const TICKS_BAD = [...Array.from({ length: 13 }, () => 1), 0, 0, 0]

/**
 * 30 天的价格走势：7 天 3299 → 8 天 3199 → 3 天 3299 → 11 天 3099 → 最后一天 2899
 * @returns {number[]}
 */
function priceHistory () {
  const runs = [[7, 3299], [8, 3199], [3, 3299], [11, 3099], [1, 2899]]
  return runs.flatMap(([days, price]) => Array.from({ length: days }, () => price))
}

/**
 * 与设计稿看板一致的示例卡片：11 张可见 + 2 张已隐藏。
 * 数据要么内联在组件里，要么放在 static 数据源里用 {{main.xxx}} 引用（顺带演示模板写法）；
 * 不带会联网的数据源、告警规则和需要授权的内容，写入后不会触发任何抓取或外发。
 * 每次调用都生成新的卡片 id。
 * @param {{ now?: number }} [options] now 用于创建时间与倒计时目标
 * @returns {object[]} 已归一化、可以直接通过 validateCard 的卡片规格
 */
export function sampleCards ({ now = Date.now() } = {}) {
  const newYear = nextNewYear(now)
  const specs = [
    {
      title: 'CPU 使用率',
      icon: 'cpu',
      tags: ['监控'],
      color: 'c1',
      pinned: true,
      layout: { x: 1, y: 1, w: 3, h: 2 },
      sources: [{
        id: 'main',
        type: 'static',
        config: {
          value: {
            usage: 37,
            cores: 16,
            temp: 61,
            trend: [30, 35, 28, 40, 36, 50, 44, 56, 47, 53, 40, 45, 62, 52, 58, 45, 50, 39, 47, 43, 50]
          }
        }
      }],
      view: {
        type: 'stack',
        children: [
          { type: 'metric', value: '{{main.usage}}', unit: '%', aside: '{{main.cores}} 核 · {{main.temp}} ℃' },
          { type: 'spark', series: [{ values: '{{main.trend}}' }], area: true }
        ]
      }
    },
    {
      title: '内存',
      icon: 'ram',
      tags: ['监控'],
      color: 'c5',
      layout: { x: 4, y: 1, w: 3, h: 2 },
      view: {
        type: 'stack',
        children: [
          {
            type: 'donut',
            value: 36,
            max: 100,
            center: '36%',
            title: '11.6',
            titleSub: '/ 32 GB',
            legend: [
              { label: '浏览器', value: '2.3 GB', color: 'c5' },
              { label: 'DSH', value: '1.8 GB', color: 'c6' }
            ]
          }
        ]
      }
    },
    {
      title: '网络流量',
      icon: 'net',
      tags: ['监控'],
      layout: { x: 7, y: 1, w: 3, h: 2 },
      view: {
        type: 'stack',
        children: [
          {
            type: 'metrics',
            items: [
              { label: '下载', value: '2.4', unit: 'MB/s', color: 'c2' },
              { label: '上传', value: '312', unit: 'KB/s', color: 'c6' }
            ]
          },
          {
            type: 'spark',
            area: true,
            series: [
              { color: 'c2', values: [1.4, 1.6, 1.2, 2.0, 1.8, 2.5, 2.1, 2.7, 2.3, 1.9, 2.4, 1.7, 2.1, 1.5, 2.3, 1.9, 2.6, 2.4] },
              { color: 'c6', values: [0.45, 0.6, 0.4, 0.7, 0.5, 0.8, 0.65, 0.75, 0.45, 0.6, 0.85, 0.65, 0.5, 0.7, 0.45, 0.65, 0.75, 0.6] }
            ]
          }
        ]
      }
    },
    {
      title: '元旦发版',
      showTitle: false,
      icon: 'timer',
      skin: 'solid',
      color: 'c1',
      layout: { x: 10, y: 1, w: 3, h: 2 },
      view: {
        type: 'stack',
        children: [
          {
            type: 'clock',
            mode: 'countdown',
            target: newYear.toISOString(),
            caption: `距元旦发版 · 1 月 1 日 周${WEEKDAYS[newYear.getDay()]}`
          },
          { type: 'spacer' },
          { type: 'progress', items: [{ left: '迭代第 21 天', right: '共 28 天', value: 73, max: 100 }] }
        ]
      }
    },
    {
      title: '服务可用性',
      icon: 'pulse',
      tags: ['监控'],
      layout: { x: 1, y: 3, w: 4, h: 3 },
      sources: [{
        id: 'main',
        type: 'static',
        config: {
          value: {
            summary: '4 / 5 正常',
            services: [
              { name: 'API 网关', state: 'ok', text: '42 ms', ticks: TICKS_OK },
              { name: '对象存储', state: 'ok', text: '88 ms', ticks: TICKS_OK },
              { name: '设备隧道', state: 'ok', text: '131 ms', ticks: TICKS_OK },
              { name: '构建机', state: 'err', text: '超时', ticks: TICKS_BAD },
              { name: '文档站', state: 'ok', text: '23 ms', ticks: TICKS_OK }
            ]
          }
        }
      }],
      view: {
        type: 'stack',
        children: [
          { type: 'status', items: '{{main.services}}' },
          { type: 'caption', text: '{{main.summary}} · 每 60 秒检查' }
        ]
      }
    },
    {
      title: '前端周刊',
      icon: 'rss',
      tags: ['资讯'],
      layout: { x: 5, y: 3, w: 3, h: 3 },
      view: {
        type: 'stack',
        children: [
          {
            type: 'feed',
            items: [
              { title: 'CSS 锚点定位落地记录：下拉菜单不再需要计算坐标', unread: true },
              { title: '把 12 万行表格的滚动做到 60 帧，我们改了哪三处', unread: true },
              { title: '视图过渡实战：从列表到详情的共享元素动画' }
            ]
          },
          { type: 'caption', text: '2 篇未读 · 每 30 分钟' }
        ]
      }
    },
    {
      title: '显示器到手价',
      icon: 'globe',
      tags: ['监控'],
      color: 'c3',
      layout: { x: 8, y: 3, w: 3, h: 3 },
      sources: [{
        id: 'main',
        type: 'static',
        config: { value: { price: '2,899', drop: '↓ ¥200', history: priceHistory() } }
      }],
      view: {
        type: 'stack',
        children: [
          { type: 'metric', prefix: '¥', value: '{{main.price}}', delta: { text: '{{main.drop}}', tone: 'ok' } },
          { type: 'line', series: [{ values: '{{main.history}}' }], step: true, grid: true, area: true },
          { type: 'caption', text: '30 天最低价 · 每 6 小时' }
        ]
      }
    },
    {
      title: '相册',
      showTitle: false,
      icon: 'photo',
      skin: 'image',
      layout: { x: 11, y: 3, w: 2, h: 3 },
      view: {
        type: 'stack',
        children: [
          { type: 'image', src: placeholderPhoto(), alt: '湖面与远山的渐变占位图', caption: '周末出游', index: 3, total: 12 }
        ]
      }
    },
    {
      title: '仓库动态摘要',
      icon: 'spark',
      // 标签的先后决定筛选栏里的顺序（按首次出现排）：监控、资讯、工作，与设计稿一致
      tags: ['资讯', '工作'],
      skin: 'tint',
      color: 'c5',
      layout: { x: 1, y: 6, w: 6, h: 2 },
      view: {
        type: 'stack',
        children: [
          {
            type: 'text',
            list: true,
            text: [
              '**dsh-workspace** 新增 3 个问题，其中 1 个是远程主机断线后会话卡住',
              '**dsh-cli-bridge** 有人请求支持自定义超时，与 #41 重复',
              '本周共合并 7 个合并请求，没有破坏性变更'
            ].join('\n')
          },
          { type: 'spacer' },
          { type: 'caption', text: '来源 2 个仓库 · 每天 09:00 · 今日 AI 刷新 12 / 50 次' }
        ]
      }
    },
    {
      // 只展示命令文本，不带真正的命令数据源或动作：示例卡片不应该给用户的机器带来可执行的删除命令
      title: '清理构建缓存',
      icon: 'term',
      tags: ['工作'],
      layout: { x: 7, y: 6, w: 3, h: 2 },
      view: {
        type: 'stack',
        children: [
          { type: 'text', text: "```\nRemove-Item 'D:\\build\\.cache' -Recurse -Force\n```" },
          { type: 'spacer' },
          { type: 'button', label: '查看并授权', aside: '每天 03:00' }
        ]
      }
    },
    {
      title: '本周会话',
      icon: 'chat',
      tags: ['工作'],
      skin: 'tint',
      color: 'c6',
      layout: { x: 10, y: 6, w: 3, h: 2 },
      view: {
        type: 'stack',
        children: [
          { type: 'metric', value: 46, delta: { text: '较上周 +9', tone: 'ok' } },
          {
            type: 'bars',
            max: 18,
            items: [
              { label: '一', value: 12 },
              { label: '二', value: 9 },
              { label: '三', value: 14 },
              { label: '四', value: 11, highlight: true },
              { label: '五', empty: true },
              { label: '六', empty: true },
              { label: '日', empty: true }
            ]
          }
        ]
      }
    },
    {
      title: '美元兑人民币',
      icon: 'api',
      tags: ['监控'],
      hidden: true,
      layout: { x: 1, y: 8, w: 3, h: 2 },
      view: { type: 'stack', children: [{ type: 'metric', value: '7.0486' }] }
    },
    {
      title: 'D 盘空间',
      icon: 'ram',
      tags: ['监控'],
      color: 'c6',
      hidden: true,
      layout: { x: 4, y: 8, w: 3, h: 2 },
      view: {
        type: 'stack',
        children: [
          { type: 'metric', value: 412, unit: 'GB 可用' },
          { type: 'spacer' },
          { type: 'progress', items: [{ value: 56 }] }
        ]
      }
    }
  ]
  return specs.map(spec => normalizeCard(spec, { now }))
}
