/*
 * @Description: 性能预算与规格上限常量（前后端共用，页面表单与宿主调度读同一份数字）
 * @Author: Yohann
 * @Date: 2026-12-24 15:30:00
 * @FilePath: /src/shared/limits.js
 */

/** 看板网格列数 */
export const GRID_COLS = 12

/** 会话右侧栏窄栏的列数 */
export const PANEL_COLS = 6

/** 抓取并发上限 */
export const MAX_CONCURRENCY = 4

/** 每卡历史采样点的默认上限与可配置的最大上限 */
export const HISTORY_DEFAULT = 500
export const HISTORY_MAX = 5000

/** 卡片数量超过该值时提示可能影响性能（软上限，不阻止创建） */
export const CARD_SOFT_LIMIT = 100

/** AI 刷新的全局每日次数默认上限 */
export const AI_DAILY_DEFAULT = 50

/** 通知中心保留的条数 */
export const NOTIFY_KEEP = 200

/**
 * 各数据源类型允许的最小刷新间隔（秒）。
 * 键同时也是数据源类型的枚举来源，新增类型时只改这里。
 */
export const MIN_INTERVAL_SEC = Object.freeze({
  static: 1,
  system: 2,
  http: 10,
  file: 10,
  command: 10,
  dsh: 10,
  html: 60,
  rss: 60,
  browser: 300,
  ai: 1800
})

/** 卡片高度上限（格）；宽度上限即 GRID_COLS */
export const CARD_MAX_H = 12

/** 新卡片缺省的位置与尺寸 */
export const DEFAULT_LAYOUT = Object.freeze({ x: 1, y: 1, w: 3, h: 2 })

/** 标题最大字符数 */
export const TITLE_MAX = 60

/** stack 视图最多容纳的组件数 */
export const VIEW_CHILDREN_MAX = 24

/** 一张卡片最多定义的自定义弹窗数 */
export const POPUPS_MAX = 6

/** 点列表某一行时，请求里带的行 id 最长多少个字符 */
export const ROW_ID_MAX = 200

/** html 视图内容上限（按字符数计，64KB） */
export const HTML_MAX_CHARS = 64 * 1024

/** 整张卡片序列化后的上限（按字符数计，256KB） */
export const CARD_MAX_CHARS = 256 * 1024

/** 告警条件的最大嵌套深度 */
export const RULE_DEPTH_MAX = 4

/** times 定时最多写多少个时刻 */
export const TIMES_MAX = 24

/** html / browser 数据源 extract 的键数上限与单个 CSS 选择器的长度上限 */
export const EXTRACT_KEYS_MAX = 30
export const SELECTOR_MAX = 300

/** system 数据源一次最多查询的磁盘路径数 */
export const DISK_PATHS_MAX = 8
