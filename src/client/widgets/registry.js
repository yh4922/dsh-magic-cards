/*
 * @Description: 组件注册表：卡片规格里的组件类型到 React 组件的映射
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/widgets/registry.js
 */
import { Bars } from './Bars.jsx'
import { Button } from './Button.jsx'
import { Caption } from './Caption.jsx'
import { Clock } from './Clock.jsx'
import { Donut } from './Donut.jsx'
import { Feed } from './Feed.jsx'
import { Gauge } from './Gauge.jsx'
import { Heatmap } from './Heatmap.jsx'
import { Image } from './Image.jsx'
import { Kv } from './Kv.jsx'
import { Line } from './Line.jsx'
import { Metric } from './Metric.jsx'
import { Metrics } from './Metrics.jsx'
import { Progress } from './Progress.jsx'
import { Spacer } from './Spacer.jsx'
import { Spark } from './Spark.jsx'
import { Status } from './Status.jsx'
import { Table } from './Table.jsx'
import { Text } from './Text.jsx'
import { Unknown } from './Unknown.jsx'
import { Uptime } from './Uptime.jsx'

/** 类型名与 shared/spec.js 的 WIDGET_TYPES 一一对应（测试里有对照检查） */
export const WIDGETS = Object.freeze({
  metric: Metric,
  metrics: Metrics,
  spark: Spark,
  line: Line,
  bars: Bars,
  donut: Donut,
  gauge: Gauge,
  progress: Progress,
  status: Status,
  uptime: Uptime,
  feed: Feed,
  table: Table,
  kv: Kv,
  text: Text,
  heatmap: Heatmap,
  clock: Clock,
  image: Image,
  button: Button,
  caption: Caption,
  spacer: Spacer
})

/**
 * 按类型取组件；不认识的类型返回兜底组件，保证渲染不抛错
 * @param {unknown} type
 * @returns {(props: { item: any, ctx?: any }) => any}
 */
export function resolveWidget (type) {
  // 只认自有属性：类型名来自规格，不能让 'constructor' 这类名字取到原型上的东西
  return typeof type === 'string' && Object.hasOwn(WIDGETS, type) ? WIDGETS[type] : Unknown
}
