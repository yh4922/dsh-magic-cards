/*
 * @Description: 组件库的纯函数换算：把规格里的取值换成可以直接画的坐标、弧长、百分比和文案片段
 * @Author: Yohann
 * @Date: 2026-12-24 15:55:00
 * @FilePath: /src/client/widgets/calc.js
 */

const COLOR_RE = /^c[1-6]$/
const SAFE_LINK_RE = /^https?:\/\//i
const DATA_IMAGE_RE = /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i
/** 插件自己的接口前缀：相册图片由宿主从本机读出来，走这个前缀下的同源地址 */
const API_IMAGE_PREFIX = '/api/dsh-magic-cards/'
/**
 * 空白、控制字符、反斜杠：浏览器解析地址时会悄悄处理掉它们（制表符与换行被删、首尾空白被去掉、反斜杠当成斜杠），
 * 按字面检查过的地址交到浏览器手里就成了另一个地址。正常的图片地址里不会有这些字符，见到就拒绝
 */
const URL_NOISE_RE = /[\s\u0000-\u001f\u007f\\]/
/** 路径里的 . 与 .. 段（含转义写法）、转义的斜杠与反斜杠：浏览器或宿主会把它们规整掉，地址就指到别的接口上去了 */
const PATH_ESCAPE_RE = /(^|\/)(\.|%2e){1,2}(\/|$)|%2f|%5c/i
/** 取不到页面的源（测试环境、不透明的源）时解析相对地址用的占位；.invalid 是保留域名，不会和真实地址撞上 */
const NO_ORIGIN = 'http://mcx.invalid'

/** 可用性条最多画多少根：设计稿里是 16 根（78px 宽） */
export const TICKS_MAX = 16
/** 相册自动换图的间隔（秒）：缺省值与下限 */
export const ALBUM_INTERVAL_SEC = 8
export const ALBUM_INTERVAL_MIN_SEC = 3

/**
 * 转成有限数字。接受数字和形如 "2,899"、" 37 " 的数字字符串，其余返回 null
 * @param {unknown} value
 * @returns {number | null}
 */
export function toNumber (value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const text = value.trim().replace(/,/g, '')
  if (text === '' || !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) return null
  const num = Number(text)
  return Number.isFinite(num) ? num : null
}

/**
 * 转成展示用的文本。模板取不到值时是 undefined / null，显示为空串而不是 "undefined"
 * @param {unknown} value
 * @returns {string}
 */
export function toText (value) {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : ''
  if (typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

/**
 * 任意值转数组：模板渲染后原本的数组可能变成 undefined 或单个值
 * @param {unknown} value
 * @returns {any[]}
 */
export function toList (value) {
  return Array.isArray(value) ? value : []
}

/**
 * 把比例钳制到 0–1；非数字按 0 处理
 * @param {unknown} ratio
 * @returns {number}
 */
export function clampRatio (ratio) {
  return typeof ratio === 'number' && Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0
}

/**
 * 保留有限位小数并去掉多余的 0，避免 SVG 属性里出现 59.199999999
 * @param {number} value
 * @param {number} [digits]
 * @returns {number}
 */
export function round (value, digits = 2) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/**
 * 主题色名转 CSS 变量；不是 c1–c6 时返回 undefined（沿用外层颜色）
 * @param {unknown} color
 * @returns {string | undefined}
 */
export function colorVar (color) {
  return typeof color === 'string' && COLOR_RE.test(color) ? `var(--mc-${color})` : undefined
}

/**
 * 组件根节点的内联样式：只在指定了合法颜色时覆盖 --k
 * @param {unknown} color
 * @returns {Record<string, string> | undefined}
 */
export function colorStyle (color) {
  const value = colorVar(color)
  return value ? { '--k': value } : undefined
}

/**
 * 链接只放行 http / https，其余（javascript:、file: 等）一律不生成链接
 * @param {unknown} url
 * @returns {string | null}
 */
export function safeHref (url) {
  return typeof url === 'string' && SAFE_LINK_RE.test(url.trim()) ? url.trim() : null
}

/** 页面的源；取不到或不是 http(s) 时给占位 */
function pageOrigin () {
  const origin = globalThis.location?.origin
  return typeof origin === 'string' && /^https?:\/\/[^/]+$/i.test(origin) ? origin : NO_ORIGIN
}

/** 是不是带协议的完整地址（不依赖基准地址就能解析） */
function isAbsoluteUrl (text) {
  try {
    return Boolean(new URL(text))
  } catch {
    return false
  }
}

/**
 * 图片地址本身合不合格。放行三种：插件自己的同源接口地址、图片类型的 data URL，以及调用方明确允许时的 https 远程图片。
 * 其余一律不渲染：http 是明文，blob: 和别的同源路径没有正当来源。
 * 远程图片能不能放行不由这里决定——那要看规格原文里地址是怎么来的（见 imageModel.js），这里只管地址长得对不对。
 * 同源与否按浏览器解析之后的结果判断，不按字符串前缀：前缀对得上的字符串，解析出来未必还是那个地址
 * @param {unknown} src
 * @param {boolean} [remote] 是否允许 https 远程图片，缺省不允许
 * @returns {string | null} 合格时原样返回
 */
export function safeImageSrc (src, remote = false) {
  if (typeof src !== 'string' || src === '') return null
  // 图片的 data URL 不联网，里面的空白只是内容（内联 SVG 常带空格）；协议与类型必须从第一个字符起就对得上
  if (DATA_IMAGE_RE.test(src)) return src
  // // 开头是「协议相对地址」，指向别的主机
  if (URL_NOISE_RE.test(src) || src.startsWith('//')) return null
  const origin = pageOrigin()
  const absolute = isAbsoluteUrl(src)
  // 不以 / 开头的相对地址是相对当前页面路径解析的，落在哪儿说不准
  if (!absolute && !src.startsWith('/')) return null
  let url
  try {
    url = new URL(src, origin)
  } catch {
    return null
  }
  // blob: 的 origin 也可能与页面相同，协议要一并对上；页面的源取不到时，完整地址无从认定是同源
  if (url.origin === origin && /^https?:$/.test(url.protocol) && !(absolute && origin === NO_ORIGIN)) {
    if (!url.pathname.startsWith(API_IMAGE_PREFIX)) return null
    // 解析时 . 与 .. 段已经被规整掉了；这里拒绝的是「规整之后仍在前缀里」的写法，它指向的不是字面上的那个接口
    return PATH_ESCAPE_RE.test(src.split(/[?#]/)[0]) ? null : src
  }
  return remote === true && url.protocol === 'https:' ? src : null
}

/**
 * 相册换图的间隔（毫秒）：缺省 8 秒，最短 3 秒
 * @param {unknown} seconds
 * @returns {number}
 */
export function albumIntervalMs (seconds) {
  const value = toNumber(seconds)
  return Math.max(ALBUM_INTERVAL_MIN_SEC, value === null ? ALBUM_INTERVAL_SEC : value) * 1000
}

/**
 * 轮播到第几张（从 0 开始），两头回绕。张数变少（文件被删）时原来的位置可能越界，同样在这里收回来
 * @param {number} index 当前位置
 * @param {number} count 总张数
 * @param {number} [step] 往后（正）或往前（负）走几张
 * @returns {number} 没有图片时为 0
 */
export function slideIndex (index, count, step = 0) {
  if (!Number.isInteger(count) || count < 1) return 0
  const at = (Number.isInteger(index) ? index : 0) + (Number.isInteger(step) ? step : 0)
  return ((at % count) + count) % count
}

/**
 * 取一条数据序列的数值。
 * 写法一 { values: [数字...] }；写法二 { from: 'sourceId.field' }，从宿主记录的历史里取 [[时间戳, 数值], ...]。
 * 取不到或不是数字的点直接丢弃，保证后面的换算拿到的都是有限数字。
 * @param {unknown} series
 * @param {Record<string, unknown>} [history]
 * @returns {number[]}
 */
export function resolveSeries (series, history) {
  if (series === null || typeof series !== 'object') return []
  let raw = []
  if (Array.isArray(series.values)) {
    raw = series.values
  } else if (typeof series.from === 'string' && history !== null && typeof history === 'object' && Object.hasOwn(history, series.from)) {
    const points = history[series.from]
    raw = Array.isArray(points) ? points.map(point => (Array.isArray(point) ? point[1] : point)) : []
  }
  const out = []
  for (const item of raw) {
    const num = toNumber(item)
    if (num !== null) out.push(num)
  }
  return out
}

/**
 * 多条序列共用的取值范围
 * @param {number[][]} list
 * @returns {{ min: number, max: number } | null} 没有任何数据点时返回 null
 */
export function seriesBounds (list) {
  let min = Infinity
  let max = -Infinity
  for (const values of list) {
    for (const value of values) {
      if (value < min) min = value
      if (value > max) max = value
    }
  }
  return min === Infinity ? null : { min, max }
}

/**
 * 把若干条序列换算成画布坐标。所有序列共用一个纵向比例尺（同一张图里才能比较高低），
 * 各自按点数均匀铺满横向。只有一个点时补成一条水平线；所有值相等时画在纵向中间。
 * @param {number[][]} list
 * @param {{ width: number, height: number, top?: number, bottom?: number }} box 画布尺寸与上下留白
 * @returns {Array<Array<[number, number]>>} 与 list 等长，空序列对应空数组
 */
export function chartPoints (list, { width, height, top = 0, bottom = 0 }) {
  const bounds = seriesBounds(list)
  if (!bounds) return list.map(() => [])
  const span = bounds.max - bounds.min
  const usable = Math.max(0, height - top - bottom)
  const yOf = value => (span === 0 ? top + usable / 2 : top + (1 - (value - bounds.min) / span) * usable)
  return list.map(values => {
    if (values.length === 0) return []
    if (values.length === 1) {
      const y = round(yOf(values[0]))
      return [[0, y], [width, y]]
    }
    const step = width / (values.length - 1)
    return values.map((value, index) => [round(index * step), round(yOf(value))])
  })
}

/**
 * 坐标转 polyline 的 points 属性
 * @param {Array<[number, number]>} points
 * @returns {string}
 */
export function polylinePoints (points) {
  return points.map(([x, y]) => `${x},${y}`).join(' ')
}

/**
 * 折线下方的填充区域（polygon 的 points）：沿折线走一遍，再从右下角回到左下角
 * @param {Array<[number, number]>} points
 * @param {number} height 画布高度
 * @returns {string}
 */
export function areaPoints (points, height) {
  if (points.length === 0) return ''
  const first = points[0]
  const last = points[points.length - 1]
  return `${polylinePoints(points)} ${last[0]},${height} ${first[0]},${height}`
}

/**
 * 折线路径（path 的 d）。step 为真时画阶梯线：每个值保持到下一个采样点再跳变，适合价格这类离散变化的数据
 * @param {Array<[number, number]>} points
 * @param {boolean} [step]
 * @returns {string}
 */
export function linePath (points, step = false) {
  if (points.length === 0) return ''
  let d = `M${points[0][0]} ${points[0][1]}`
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i]
    if (!step) d += `L${x} ${y}`
    else if (y === points[i - 1][1]) d += `H${x}`
    else d += `H${x}V${y}`
  }
  return d
}

/**
 * 折线下方填充区域的路径：在折线路径后接上右下角、左下角并闭合
 * @param {Array<[number, number]>} points
 * @param {number} height 画布高度
 * @param {boolean} [step]
 * @returns {string}
 */
export function areaPath (points, height, step = false) {
  if (points.length === 0) return ''
  return `${linePath(points, step)}V${height}H${points[0][0]}Z`
}

/**
 * 柱状图的柱高。高度是相对 max 的百分比；max 缺省取数据里的最大值。
 * 非空的柱子至少 4%，否则数值很小时看起来像没有数据。
 * @param {unknown} items [{ label, value, highlight?, empty? }]
 * @param {unknown} [max]
 * @returns {Array<{ label: string, value: number | null, percent: number, highlight: boolean, empty: boolean }>}
 */
export function barHeights (items, max) {
  const rows = toList(items).filter(item => item !== null && typeof item === 'object').map(item => {
    const value = toNumber(item.value)
    return { label: toText(item.label), value, highlight: item.highlight === true, empty: item.empty === true || value === null }
  })
  const limit = toNumber(max)
  const peak = limit !== null && limit > 0 ? limit : rows.reduce((top, row) => (row.empty ? top : Math.max(top, row.value)), 0)
  return rows.map(row => {
    if (row.empty) return { ...row, percent: 0 }
    const ratio = peak > 0 ? clampRatio(row.value / peak) : 0
    return { ...row, percent: Math.max(4, Math.round(ratio * 100)) }
  })
}

/**
 * 进度百分比（0–100 的整数）
 * @param {unknown} value
 * @param {unknown} [max] 缺省 100
 * @returns {number}
 */
export function progressPercent (value, max) {
  const num = toNumber(value)
  const limit = toNumber(max)
  const total = limit !== null && limit > 0 ? limit : 100
  return num === null ? 0 : Math.round(clampRatio(num / total) * 100)
}

/**
 * 环形图的弧段。用 stroke-dasharray 画弧：dash 是弧长，gap 填整圈周长保证只出现一段，offset 是起点的负偏移。
 * 有 segments 时按各段占比分圈（给了 max 就按 max 算，留出空缺）；否则画 value / max 的单段。
 * @param {{ value?: unknown, max?: unknown, segments?: unknown }} spec
 * @param {number} [radius] 设计稿里是 26
 * @returns {{ circumference: number, ratio: number, arcs: Array<{ dash: number, gap: number, offset: number, color?: string, label: string, value: number, percent: number }> }}
 */
export function donutArcs (spec, radius = 26) {
  const circumference = round(2 * Math.PI * radius, 1)
  const source = spec !== null && typeof spec === 'object' ? spec : {}
  const segments = toList(source.segments)
    .filter(item => item !== null && typeof item === 'object')
    .map(item => ({ label: toText(item.label), value: toNumber(item.value), color: item.color }))
    .filter(item => item.value !== null && item.value > 0)
  const limit = toNumber(source.max)
  if (segments.length > 0) {
    const sum = segments.reduce((total, item) => total + item.value, 0)
    const total = limit !== null && limit >= sum ? limit : sum
    let used = 0
    const arcs = segments.map(item => {
      const share = item.value / total
      const arc = {
        dash: round(share * circumference, 1),
        gap: circumference,
        offset: used === 0 ? 0 : -round(used * circumference, 1),
        color: item.color,
        label: item.label,
        value: item.value,
        percent: Math.round(share * 100)
      }
      used += share
      return arc
    })
    return { circumference, ratio: clampRatio(used), arcs }
  }
  const value = toNumber(source.value)
  const total = limit !== null && limit > 0 ? limit : 100
  const ratio = value === null ? 0 : clampRatio(value / total)
  const arcs = ratio > 0
    ? [{ dash: round(ratio * circumference, 1), gap: circumference, offset: 0, label: '', value: value ?? 0, percent: Math.round(ratio * 100) }]
    : []
  return { circumference, ratio, arcs }
}

/**
 * 仪表盘的弧长。表盘是半径 44 的半圆，读数在 min–max 之间的位置决定点亮多长
 * @param {unknown} value
 * @param {unknown} [min] 缺省 0
 * @param {unknown} [max] 缺省 100
 * @param {number} [radius]
 * @returns {{ ratio: number, dash: number, length: number }}
 */
export function gaugeArc (value, min, max, radius = 44) {
  const length = round(Math.PI * radius, 1)
  const low = toNumber(min) ?? 0
  const high = toNumber(max) ?? 100
  const num = toNumber(value)
  const ratio = num === null || high <= low ? 0 : clampRatio((num - low) / (high - low))
  return { ratio, dash: round(ratio * length, 1), length }
}

/**
 * 可用性条：只保留最近的 max 次检查，1 / true 为成功，其余为失败
 * @param {unknown} ticks
 * @param {number} [max]
 * @returns {boolean[]} true 表示成功
 */
export function normalizeTicks (ticks, max = TICKS_MAX) {
  return toList(ticks).slice(-max).map(tick => tick === 1 || tick === true || tick === '1')
}

/**
 * 可用率文案，如 "87.5%"、"100%"；没有检查记录时返回空串
 * @param {boolean[]} ticks normalizeTicks 的结果
 * @returns {string}
 */
export function uptimeText (ticks) {
  if (ticks.length === 0) return ''
  const ok = ticks.filter(Boolean).length
  return `${round((ok / ticks.length) * 100, 1)}%`
}

/**
 * 热力图格子的强度（0–100 的整数）
 * @param {unknown} values
 * @returns {number[]}
 */
export function heatLevels (values) {
  return toList(values).map(value => {
    const num = toNumber(value)
    return num === null ? 0 : Math.round(clampRatio(num / 100) * 100)
  })
}

/**
 * 相册底部的分页圆点。张数多于 max 时只画 max 个，当前张靠近两端时贴边，其余时候停在中间
 * @param {unknown} index 当前第几张（从 1 开始）
 * @param {unknown} total 总张数
 * @param {number} [max]
 * @returns {{ count: number, active: number }} active 是点亮的圆点下标（从 0 开始），没有可画的返回 count 0
 */
export function carouselDots (index, total, max = 5) {
  const all = toNumber(total)
  const current = toNumber(index)
  if (all === null || current === null || all < 2) return { count: 0, active: -1 }
  const size = Math.floor(all)
  const at = Math.min(size, Math.max(1, Math.floor(current)))
  if (size <= max) return { count: size, active: at - 1 }
  const middle = Math.floor(max / 2)
  if (at <= middle + 1) return { count: max, active: at - 1 }
  if (at > size - middle) return { count: max, active: max - 1 - (size - at) }
  return { count: max, active: middle }
}

/**
 * 解析时间：接受毫秒时间戳、Date、日期字符串
 * @param {unknown} value
 * @returns {number | null} 毫秒时间戳
 */
export function toTime (value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const stamp = Date.parse(value)
  return Number.isFinite(stamp) ? stamp : null
}

/**
 * 倒计时拆分：只显示最大的两个非零级别（7 天 10 小时 / 10 小时 23 分 / 23 分 07 秒），卡片上放不下更多
 * @param {unknown} target 目标时刻
 * @param {number} now 当前毫秒时间戳
 * @returns {{ valid: boolean, done: boolean, parts: Array<{ value: number, unit: 'd' | 'h' | 'm' | 's' }> }}
 */
export function countdownParts (target, now) {
  const end = toTime(target)
  if (end === null) return { valid: false, done: false, parts: [] }
  const left = Math.floor((end - now) / 1000)
  if (left <= 0) return { valid: true, done: true, parts: [{ value: 0, unit: 's' }] }
  const all = [
    { value: Math.floor(left / 86400), unit: 'd' },
    { value: Math.floor((left % 86400) / 3600), unit: 'h' },
    { value: Math.floor((left % 3600) / 60), unit: 'm' },
    { value: left % 60, unit: 's' }
  ]
  const first = all.findIndex(part => part.value > 0)
  return { valid: true, done: false, parts: all.slice(first, first + 2) }
}

const pad2 = value => String(value).padStart(2, '0')

/**
 * 「月-日 时:分」形式的时刻（本地时区），用于「停在 12-20 18:00」
 * @param {unknown} at
 * @returns {string} 解析不了时返回空串
 */
export function dateTimeText (at) {
  const stamp = toTime(at)
  if (stamp === null) return ''
  const date = new Date(stamp)
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/**
 * 时钟读数（本地时区）
 * @param {number} now 毫秒时间戳
 * @returns {{ time: string, month: number, day: number, weekday: number }} weekday 0 为周日
 */
export function clockParts (now) {
  const date = new Date(now)
  return {
    time: `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`,
    month: date.getMonth() + 1,
    day: date.getDate(),
    weekday: date.getDay()
  }
}

/**
 * 「多久之前」的结构化结果，文案由调用方按语言拼：
 * 1 分钟内按秒，1 小时内按分钟，同一天给时刻，更早给日期加时刻
 * @param {unknown} at 发生时刻
 * @param {number} now 当前毫秒时间戳
 * @returns {{ kind: 'sec' | 'min' | 'today' | 'date', n?: number, time?: string, date?: string } | null}
 */
export function agoParts (at, now) {
  const stamp = toTime(at)
  if (stamp === null) return null
  const seconds = Math.max(0, Math.floor((now - stamp) / 1000))
  if (seconds < 60) return { kind: 'sec', n: seconds }
  if (seconds < 3600) return { kind: 'min', n: Math.floor(seconds / 60) }
  const then = new Date(stamp)
  const today = new Date(now)
  const time = `${pad2(then.getHours())}:${pad2(then.getMinutes())}`
  const sameDay = then.getFullYear() === today.getFullYear() && then.getMonth() === today.getMonth() && then.getDate() === today.getDate()
  if (sameDay) return { kind: 'today', time }
  return { kind: 'date', date: `${pad2(then.getMonth() + 1)}-${pad2(then.getDate())}`, time }
}
