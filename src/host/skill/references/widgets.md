# 组件参考

卡片内容写在规格的 `view` 里。`view.type` 为 `stack` 时，`view.children` 是一个数组，里面每一项是一个组件，从上到下依次排列。弹窗（`popups[].view`）的写法完全相同，拿到的也是同一份数据。本文列出全部 20 种组件的属性。

## 通用约定

### 模板

组件里任何字符串属性都可以写模板，渲染前统一展开：

- `{{数据源id.字段}}`：取该数据源最近一次的数据，支持多级路径和数组下标，如 `{{main.items.0.title}}`。
- `{{params.参数key}}`：取卡片参数的值。
- 整个字符串就是一个引用时保留原始类型（数字、数组、对象），所以图表的数据可以直接写 `"values": "{{main.trend}}"`、`"items": "{{main.services}}"`。
- 字符串里夹着引用时做文本拼接，如 `"{{main.cores}} 核 · {{main.temp}} ℃"`；取不到的值显示为空。
- 组件的 `type` 不参与模板，必须写死。
- `{{secret.xxx}}` 只在宿主端展开，不能用在组件里。

### 颜色

所有组件都可以写 `color`，取值 `c1`–`c6`（蓝、绿、橙、红、紫、青），不写时用卡片的 `color`。带多个条目的组件（多指标、序列、环形图分段、进度条）可以给每个条目单独写 `color`。

卡片外观为「纯色」或「图片」时，图表统一用白色，卡片和组件上的 `color` 只影响单独指定了颜色的条目。

### 数据序列

走势类组件（`spark`、`line`）的每条序列有两种写法：

| 写法 | 含义 |
|---|---|
| `{ "values": [1, 2, 3] }` | 直接给数值，也可以是模板 `"{{main.trend}}"` |
| `{ "from": "main.price" }` | 取宿主记录的历史采样（数据源 `main` 的 `history.field` 为 `price`） |

不是数字的点会被丢弃。同一张图里的多条序列共用一个纵向比例尺。

### 布局

- 组件在卡片里纵向排列。`spark`、`line`、`bars`、`donut`、`status`、`uptime`、`feed`、`image`、`clock`（时钟模式）、`spacer` 会占满剩余高度，其余组件按内容高度。
- 想把说明文字或按钮压到卡片底部，在它前面放一个 `spacer`。
- 内容超出卡片高度时在卡片内滚动；仍请按卡片尺寸控制组件数量，让要紧的内容不用滚动就能看到（3×2 的卡片通常放 2–3 个组件）。

### 点击（`action`）

任何组件都可以多写一个 `action` 属性，值是一个动作对象，写法与卡片的 `onClick` 相同（十种动作都能用，见卡片规格的「动作」）：

```json
{ "type": "image", "items": "{{pics.items}}", "action": { "type": "popup", "popup": "big" } }
```

- 点带 `action` 的组件执行它的动作，不再触发卡片的 `onClick`；没带 `action` 的组件，点它等于点卡片。
- 常用的三种：`{ "type": "popup", "popup": "<弹窗 id>" }` 打开卡片自己定义的弹窗、`{ "type": "refresh" }` 立即刷新数据、`{ "type": "detail" }` 打开详情抽屉。
- `webhook`、`email`、`command` 写在组件上同样要用户授权后才会执行。
- 整个组件都是点击区域。`feed` 的条目、`text` 里的链接这类自带链接的内容，点链接仍然是打开链接。
- 例外：图片外观（`skin: "image"`）卡片里铺满的那张底图不会成为点击区域，写在它上面的 `action` 不生效，这种卡片要点击请用卡片的 `onClick`；已隐藏卡片上的组件也不可点。

### 安全与上限

- 文本一律按纯文本渲染，不会被当成 HTML。
- 链接只接受 `http://`、`https://`；图片地址只接受 `https://`、图片类型的 `data:` 地址，以及相册数据源给出的本插件图片地址（以 `/api/dsh-magic-cards/` 开头）。其余地址不生效，`http://` 的图片也不显示。
- 规格里出现不认识的组件类型时，该位置显示一行「不支持的组件」，其余内容照常显示。
- 一个视图（卡片正文，或一个弹窗）最多 24 个组件。

## 组件一览

| 类型 | 名称 | 用途 |
|---|---|---|
| `metric` | 数值指标 | 一个大数字，可带单位和涨跌 |
| `metrics` | 多指标 | 一行并排的几个小指标 |
| `spark` | 迷你走势 | 不带坐标轴的趋势线 |
| `line` | 折线 / 面积图 | 多条序列、网格线、阶梯线 |
| `bars` | 柱状图 | 按类别或时间段比较数量 |
| `donut` | 环形图 | 单个百分比，或占比构成 |
| `gauge` | 仪表盘 | 有上下限的读数 |
| `progress` | 进度条 | 完成度、配额 |
| `status` | 状态列表 | 多个对象各自的状态和读数 |
| `uptime` | 可用性条 | 最近若干次检查的成功与失败 |
| `feed` | 条目列表 | 订阅源、消息、待办 |
| `table` | 表格 | 多列数据 |
| `kv` | 键值对 | 几项固定属性 |
| `text` | 文本 | 便签、AI 摘要，支持 Markdown 子集 |
| `heatmap` | 日历热力图 | 按天统计的活跃度 |
| `clock` | 时钟 / 倒计时 | 当前时间，或距离某一刻还有多久 |
| `image` | 图片 | 一张图片，配合图片外观可铺满卡片 |
| `button` | 操作按钮 | 一个按钮，带 `action` 时点击执行该动作（别的组件也能带 `action`，见「点击」） |
| `caption` | 说明文字 | 底部小字或顶部引导语 |
| `spacer` | 占位 | 占满剩余空间 |

## metric 数值指标

一个大数字，是卡片最常用的主体。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `value` | 数字或字符串 | 是 | 主数字，原样显示（需要千分位请自己写成 `"2,899"`） |
| `unit` | 字符串 | 否 | 数字后面的小号单位，如 `%`、`GB 可用` |
| `prefix` | 字符串 | 否 | 数字前面的小号前缀，如 `¥` |
| `delta` | `{ text, tone }` | 否 | 数字旁的涨跌标签。`tone`：`ok` 绿、`warn` 橙、`err` 红、`neutral` 灰（缺省） |
| `aside` | 字符串 | 否 | 靠右的补充说明，如 `16 核 · 61 ℃` |
| `size` | `lg` \| `md` | 否 | 字号，缺省 `lg`（30px），`md` 为 24px |

```json
{ "type": "metric", "value": "{{main.price}}", "prefix": "¥", "delta": { "text": "↓ ¥200", "tone": "ok" } }
```

## metrics 多指标

一行并排的几个小指标，每个带色块图例，适合「下载 / 上传」「输入 / 输出」这类成对的数。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `items` | 数组 | 是 | 每项 `{ label, value, unit?, color? }`；建议 2–3 项 |

```json
{ "type": "metrics", "items": [{ "label": "下载", "value": "2.4", "unit": "MB/s", "color": "c2" }, { "label": "上传", "value": "312", "unit": "KB/s", "color": "c6" }] }
```

## spark 迷你走势

不带坐标轴的趋势线，通常放在 `metric` 下面。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `series` | 数组 | 是 | 每项是一条数据序列（见「数据序列」），可加 `color` |
| `area` | 布尔 | 否 | 是否在第一条序列下方填充，缺省 `true` |

```json
{ "type": "spark", "series": [{ "from": "main.cpu" }] }
```

## line 折线 / 面积图

比 `spark` 高一些，支持网格线、阶梯线和图例。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `series` | 数组 | 是 | 每项是一条数据序列，可加 `color`、`label`；任意一条写了 `label` 就在图下方显示图例 |
| `step` | 布尔 | 否 | 阶梯线：每个值保持到下一个采样点再跳变，适合价格这类离散变化的数据。缺省 `false` |
| `grid` | 布尔 | 否 | 在最大值、中间值、最小值处画三条虚线。缺省 `false` |
| `area` | 布尔 | 否 | 在第一条序列下方填充。缺省 `false` |

```json
{ "type": "line", "series": [{ "from": "main.price" }], "step": true, "grid": true, "area": true }
```

## bars 柱状图

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `items` | 数组 | 是 | 每项 `{ label, value, highlight?, empty? }`。`highlight` 为真时用实色突出（如「今天」）；`empty` 为真或 `value` 不是数字时画成一条底线（如还没到的日子） |
| `max` | 数字 | 否 | 满高对应的数值，缺省取 `items` 里的最大值 |

```json
{ "type": "bars", "items": [{ "label": "一", "value": 12 }, { "label": "二", "value": 9 }, { "label": "三", "value": 14, "highlight": true }, { "label": "四", "empty": true }] }
```

## donut 环形图

两种用法：单个百分比（写 `value`），或占比构成（写 `segments`）。圆环在左，右侧可放一个大数字标题和图例。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `value` | 数字 | 二选一 | 单段模式的数值 |
| `max` | 数字 | 否 | 单段模式的满值，缺省 100；多段模式下给一个比各段之和更大的值可以留出空缺 |
| `segments` | 数组 | 二选一 | 多段模式，每项 `{ label, value, color? }`；不写颜色时按 c1–c6 轮流取 |
| `center` | 字符串 | 否 | 圆心文字。单段模式缺省显示百分比，多段模式缺省留空 |
| `title` | 数字或字符串 | 否 | 右侧的大数字 |
| `titleSub` | 字符串 | 否 | 大数字后的小字，如 `/ 32 GB` |
| `legend` | 数组 | 否 | 右侧图例，每项 `{ label, value, color? }`。多段模式不写时自动用各段名称和百分比 |

```json
{ "type": "donut", "value": "{{main.percent}}", "title": "{{main.used}}", "titleSub": "/ 32 GB", "legend": [{ "label": "浏览器", "value": "2.3 GB", "color": "c5" }] }
```

```json
{ "type": "donut", "segments": [{ "label": "代码", "value": 52 }, { "label": "文档", "value": 30 }, { "label": "其他", "value": 18 }] }
```

## gauge 仪表盘

半圆表盘，适合温度、负载这类有上下限的读数。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `value` | 数字 | 是 | 读数，同时显示在表盘下方 |
| `min` | 数字 | 否 | 下限，缺省 0 |
| `max` | 数字 | 否 | 上限，缺省 100 |
| `unit` | 字符串 | 否 | 读数后的单位 |

```json
{ "type": "gauge", "value": "{{main.temp}}", "max": 100, "unit": "℃", "color": "c3" }
```

## progress 进度条

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `items` | 数组 | 是 | 每项 `{ value, max?, left?, right?, color? }`。`max` 缺省 100；`left`、`right` 是进度条上方左右两端的文字，都不写就只画进度条；只写 `left` 时右端自动显示百分比 |

```json
{ "type": "progress", "items": [{ "left": "迭代第 21 天", "right": "共 28 天", "value": 21, "max": 28 }] }
```

## status 状态列表

每行一个对象：状态点、名称、可选的可用性条、读数。列表里有 `err` 项时，卡片边框变红并在标题栏显示「N 项异常」。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `items` | 数组 | 是 | 每项 `{ name, state, text?, ticks? }` |

条目字段：

| 字段 | 说明 |
|---|---|
| `name` | 名称 |
| `state` | `ok` 正常（绿）、`warn` 注意（橙）、`err` 异常（红，读数同时标红）、`off` 停用（灰）。缺省 `ok` |
| `text` | 右侧读数，如 `42 ms`、`超时` |
| `ticks` | 最近若干次检查的结果，`1` 成功、`0` 失败，从旧到新；只显示最近 16 次。写了才画可用性条 |

```json
{ "type": "status", "items": [{ "name": "API 网关", "state": "ok", "text": "42 ms", "ticks": [1, 1, 1, 1] }, { "name": "构建机", "state": "err", "text": "超时", "ticks": [1, 1, 0, 0] }] }
```

## uptime 可用性条

与 `status` 类似，但没有状态点，重点是可用性条和可用率。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `items` | 数组 | 是 | 每项 `{ name, ticks, text?, state? }`。`text` 缺省显示可用率（如 `87.5%`）；`state` 缺省按最近一次检查推断，失败即标红 |

```json
{ "type": "uptime", "items": [{ "name": "网关", "ticks": [1, 1, 1, 1, 1, 1, 1, 1] }, { "name": "构建机", "ticks": [1, 1, 1, 1, 1, 1, 1, 0] }] }
```

## feed 条目列表

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `items` | 数组 | 是 | 每项 `{ title, time?, unread?, url?, id?, running? }` |
| `max` | 数字 | 否 | 最多显示几条，缺省 20 |
| `rowAction` | 动作对象 | 否 | 点某一行时执行，只能是 `openSession`，见下 |

条目字段：

| 字段 | 说明 |
|---|---|
| `title` | 标题，最多显示两行 |
| `time` | 字符串时原样显示（如 `10 分钟前`）；数字时当作毫秒时间戳，自动显示成「多久之前」 |
| `unread` | 为真时标题前有蓝点；否则标题变灰 |
| `url` | 写了之后标题可点击，在新窗口打开 |
| `id` | 这一行的标识，写了 `rowAction` 时必须有，同一列表里不能重复，最长 200 个字符 |
| `running` | 为 `true` 时显示「运行中」标记 |

```json
{ "type": "feed", "items": "{{main.items}}", "max": 5 }
```

**点一行打开会话（`rowAction`）**：

```json
{ "type": "feed", "items": "{{sessions.items}}", "max": 10, "rowAction": { "type": "openSession", "sessionId": "{{row.id}}" } }
```

- `{{row.字段}}` 指被点的那一行，只在 `rowAction` 里有意义。只有 `feed` 能写 `rowAction`，别的组件用 `action`。
- 没有 `id` 的行不可点；行可点时标题不再是链接。
- 点击时按 `id` 在最新数据里找这一行，列表重新排序也不会点错；这一行已经不在时提示再点一次。
- 完整的会话榜单写法（数据源加视图）见数据源参考的 `dsh`。

## table 表格

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `columns` | 数组 | 是 | 每项 `{ key, label?, align? }`。`key` 是行对象里的字段名；`label` 缺省用 `key`；`align` 为 `left` \| `center` \| `right`，不写时最后一列右对齐、其余左对齐 |
| `rows` | 数组 | 是 | 每项是一个对象，最多显示 50 行 |

```json
{ "type": "table", "columns": [{ "key": "name", "label": "进程" }, { "key": "mem", "label": "内存" }], "rows": "{{main.top}}" }
```

## kv 键值对

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `items` | 数组 | 是 | 每项 `{ k, v }`，`k` 是名称，`v` 是取值 |

```json
{ "type": "kv", "items": [{ "k": "版本", "v": "{{main.version}}" }, { "k": "运行时长", "v": "{{main.uptime}}" }] }
```

## text 文本

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `text` | 字符串 | 是 | 内容，最多 8000 个字符 |
| `list` | 布尔 | 否 | 为真时每个非空行都是一个列表项（行首的 `- ` 可有可无） |

支持的 Markdown 子集：

| 写法 | 效果 |
|---|---|
| `**文字**` | 加粗 |
| `` `文字` `` | 行内代码 |
| `[文字](https://…)` | 链接，新窗口打开 |
| 行首 `- ` 或 `* ` | 无序列表，每项只显示一行，超出截断 |
| 单独一行的 ```` ``` ```` 包起来的若干行 | 代码块（最多显示两行，适合展示一条命令） |
| 空行 | 分段 |

标题、表格、图片、有序列表、嵌套等其他语法不支持，会按原文显示。

```json
{ "type": "text", "text": "**今日值班**：后端组。交接文档在 `ops/handover.md`。" }
```

```json
{ "type": "text", "list": true, "text": "{{main.summary}}" }
```

## heatmap 日历热力图

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `values` | 数字数组 | 是 | 每格的强度，0–100，按从左到右、从上到下排列 |
| `cols` | 数字 | 否 | 每行几格，缺省 14 |

```json
{ "type": "heatmap", "values": "{{main.days}}", "cols": 14 }
```

## clock 时钟 / 倒计时

每秒更新；页面不可见时自动停表。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `mode` | `clock` \| `countdown` | 否 | 缺省 `clock`：显示当前时间和日期；`countdown`：显示距离 `target` 还有多久 |
| `target` | 字符串或数字 | 倒计时必填 | 目标时刻，ISO 时间字符串（如 `2027-01-01T00:00:00+08:00`）或毫秒时间戳 |
| `caption` | 字符串 | 否 | 倒计时：显示在数字上方的引导语；时钟：替换数字下方的日期 |

倒计时只显示最大的两个级别（`7 天 10 小时`、`10 小时 23 分`、`23 分 7 秒`），到点后显示 `0 秒`。

```json
{ "type": "clock", "mode": "countdown", "target": "2027-01-01T00:00:00+08:00", "caption": "距元旦发版 · 1 月 1 日 周五" }
```

## image 图片

卡片外观为「图片」（`skin: "image"`）时，卡片里的第一个 `image` 组件铺满整张卡片，说明文字压在底部的渐变上；其他外观下，图片占满卡片的剩余空间，说明文字在图片下方。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `src` | 字符串 | 二选一 | 单张图片的地址，见「安全与上限」 |
| `items` | 数组 | 二选一 | 多张图片轮播，每项 `{ url, name }`；相册数据源（`file` 的 `images` 模式）的 `items` 可以原样交给它 |
| `interval` | 数字 | 否 | 轮播时每张停留的秒数，缺省 8，最小 3 |
| `fit` | 字符串 | 否 | `cover` 裁切铺满（缺省）或 `contain` 完整显示 |
| `alt` | 字符串 | 否 | 图片的文字描述 |
| `caption` | 字符串 | 否 | 标题，如相册名 |
| `sub` | 字符串 | 否 | 副标题；不写且给了 `index`、`total` 时自动显示「第 N 张，共 M 张」 |
| `index` | 数字 | 否 | 当前是第几张（从 1 开始） |
| `total` | 数字 | 否 | 一共几张；与 `index` 一起决定底部的分页圆点（最多画 5 个） |

```json
{ "type": "image", "src": "{{main.url}}", "alt": "{{main.name}}", "caption": "周末出游", "index": 3, "total": 12 }
```

相册（数据源的写法见数据源参考的 `file` 一节）：

```json
{ "type": "image", "items": "{{pics.items}}", "interval": 10, "fit": "cover", "caption": "家庭相册" }
```

## button 操作按钮

一个靠右的按钮，左侧可放一句说明。带 `action` 时点击执行这个动作；不带时只是一个样子，不要用它承诺任何操作。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `label` | 字符串 | 是 | 按钮文字 |
| `aside` | 字符串 | 否 | 按钮左侧的小字说明 |
| `action` | 动作对象 | 否 | 点击时执行的动作，写法与 `onClick` 相同（见卡片规格的「动作」）；`webhook`、`email`、`command` 同样要用户授权后才会执行 |

```json
{ "type": "button", "label": "立即备份", "aside": "每天 03:00", "action": { "type": "command", "command": "D:/tools/backup.cmd" } }
```

## caption 说明文字

一行辅助文字，超长时以省略号截断。

| 属性 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `text` | 字符串 | 是 | 文字内容 |
| `tone` | 字符串 | 否 | `muted`（缺省）：卡片底部的灰色小字；`kicker`：放在大数字上方的引导语，字号大一号；`ok` \| `warn` \| `err`：用绿 / 橙 / 红色的小字 |

```json
{ "type": "caption", "text": "{{main.summary}} · 每 60 秒检查" }
```

## spacer 占位

没有属性。占满卡片里剩余的纵向空间，把它后面的组件推到底部。

```json
{ "type": "spacer" }
```

## 完整示例

一张 3×3 的价格监控卡片（数据放在 `static` 数据源里，实际使用时换成 `http`、`html` 等数据源，字段名保持一致即可）：

```json
{
  "title": "显示器到手价",
  "icon": "globe",
  "tags": ["监控"],
  "skin": "plain",
  "color": "c3",
  "layout": { "x": 8, "y": 3, "w": 3, "h": 3 },
  "sources": [
    { "id": "main", "type": "static", "config": { "value": { "price": "2,899", "drop": "↓ ¥200", "history": [3299, 3199, 3299, 3099, 2899] } } }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "metric", "prefix": "¥", "value": "{{main.price}}", "delta": { "text": "{{main.drop}}", "tone": "ok" } },
      { "type": "line", "series": [{ "values": "{{main.history}}" }], "step": true, "grid": true, "area": true },
      { "type": "caption", "text": "30 天最低价 · 每 6 小时" }
    ]
  }
}
```

卡片 `icon` 可用的名称：`cpu` `ram` `net` `timer` `pulse` `rss` `globe` `spark` `term` `chat` `api` `note` `photo` `folder` `bell` `lock` `pin` `link` `gear` `warn` `check` `refresh` `copy` `trash` `export` `plus` `arrange` `eyeoff` `canvas`；写了不认识的名称时显示 `note`。
