# 卡片规格（v1）

一张卡片是一个 JSON 对象。只写用得到的字段，其余由宿主补默认值。`id`、`version`、`createdAt`、`updatedAt`、`createdBy` 由宿主生成，写了也会被忽略。

## 顶层字段

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `title` | 字符串 | `""` | 卡片标题，最长 60 个字符 |
| `showTitle` | 布尔 | `true` | `false` 时不显示标题栏，适合相册、倒计时这类只看内容的卡片 |
| `icon` | 字符串 | 无 | 标题栏图标名，可用名称见组件参考末尾 |
| `tags` | 字符串数组 | `[]` | 看板按标签筛选，常用「监控」「资讯」「工作」 |
| `projectId` | 字符串或 `null` | `null` | 关联的项目（DSH 工作区 id）。关联后卡片除了在看板上，还会出现在该项目会话的右侧栏「魔法卡片」面板里，看板也能按项目筛选；一张卡片只能关联一个项目。只在任务说明里给了项目 id 时原样填写，不要自己编 |
| `boardId` | 字符串 | `default` | 所属看板，为多看板预留。目前只有一块看板，不用写 |
| `skin` | 字符串 | `plain` | 外观：`plain` 白底细边、`tint` 浅色底、`solid` 纯色底（白字）、`image` 图片铺满 |
| `color` | 字符串 | `c1` | 主题色：`c1` 蓝、`c2` 绿、`c3` 橙、`c4` 红、`c5` 紫、`c6` 青；决定图表颜色和 `tint` / `solid` 的底色 |
| `layout` | `{ x, y, w, h }` | 3×2，自动找空位 | 见「布局与尺寸」 |
| `pinned` | 布尔 | `false` | 置顶：一键排版时排在最前 |
| `hidden` | 布尔 | `false` | 隐藏：移出看板并停止它的定时任务 |
| `params` | `{ schema, values }` | 空 | 见「参数」 |
| `sources` | 数组 | `[]` | 数据源，见数据源参考 |
| `view` | 对象 | 空的 `stack` | 见「视图」与组件参考 |
| `popups` | 数组 | `[]` | 卡片自己定义的弹窗，最多 6 个，见「弹窗」 |
| `onClick` | 动作 | `{ "type": "detail" }` | 点击卡片时做什么，见「点击」与「动作」 |
| `rules` | 数组 | `[]` | 告警规则，见「告警规则」 |

整张卡片序列化后不能超过 256KB。

## 布局与尺寸

看板是 12 列网格。`w` 为宽（1–12 格），`h` 为高（1–12 格），`x` 为起始列（从 1 开始，`x + w - 1` 不能超过 12），`y` 为起始行（从 1 开始）。

新建时只写 `w`、`h`，不写 `x`、`y`：宿主会自动找空位。修改时只想改大小也只传 `{ "layout": { "w": 4, "h": 3 } }`；明确指定的位置与别的卡片重叠会被拒绝。

| 尺寸（宽×高） | 适合的内容 |
|---|---|
| 3×2 | 一个指标加一条迷你走势；倒计时；一个进度条 |
| 3×3、4×3 | 指标 + 折线图 + 说明；4–5 行的状态列表或条目列表 |
| 6×2 | 一段文本摘要；并排的多个指标 |
| 6×3、6×4 | 表格、较长的列表、多条序列的折线图 |
| 2×3 | 竖图相册 |

内容超出卡片高度的部分会被裁掉：3×2 的卡片放 2–3 个组件，再多就加高。

## 参数

把用户以后可能想改的值（地址、阈值、城市名）做成参数，用户在卡片设置里改，不必再找 AI。

```json
{
  "schema": [
    { "key": "url", "label": "商品页地址", "type": "url" },
    { "key": "limit", "label": "低于多少提醒", "type": "number" },
    { "key": "token", "label": "接口令牌", "type": "secret" }
  ],
  "values": { "url": "https://shop.example.com/item/1", "limit": 3000 }
}
```

`schema` 每项：`key`（字母、数字、下划线、连字符，不以数字开头，最长 32 个字符，不能重复）、`label`（表单上显示的名称）、`type`。

| `type` | 表单 | `values` 里的值 |
|---|---|---|
| `text` | 单行文本 | 字符串 |
| `url` | 地址输入框 | 字符串 |
| `number` | 数字输入框 | 数字 |
| `switch` | 开关 | 布尔 |
| `select` | 下拉框，必须带非空的 `options`（字符串数组，或 `{ value, label }` 数组） | 选中项的 `value` |
| `duration` | 数字 + 单位（秒 / 分 / 时） | 秒数 |
| `secret` | 密码框，只显示「已设置 / 未设置」 | **不写**：密钥的值不进规格，写进 `values` 会校验失败 |

`values` 里的值不能再引用参数：参数只展开一次，值里写的 `{{params.x}}` 不会被换成另一个参数的值，校验会拒绝。需要组合时直接写出最终的值，或在用到的地方分别引用两个参数。

## 模板

规格里的字符串可以引用数据和参数：

| 写法 | 取到什么 | 能用在哪 |
|---|---|---|
| `{{数据源id.字段}}` | 该数据源最近一次的数据，支持多级路径与数组下标，如 `{{main.items.0.title}}` | 视图组件 |
| `{{params.参数key}}` | 参数的值 | 视图组件、弹窗的标题与组件、数据源的 `config`、动作 |
| `{{secret.参数key}}` | `secret` 类型参数的真实值，只在宿主端取数、执行动作时展开 | 仅 `http` / `html` / `rss` 数据源与 `webhook` 动作的 `url`、`headers`、`body`，以及 `command`（数据源与动作）的 `command`；写在别处校验失败 |
| `{{card.title}}`、`{{card.id}}` | 卡片的标题与 id | 仅动作 |

动作里的 `{{数据源id.字段}}` 取的是触发那一刻各数据源的数据，例如通知正文写 `现在是 ¥{{main.price}}`。

引用必须带字段：无字段的 `{{params}}`、`{{secret}}`、`{{card}}` 会校验失败（`{{数据源id}}` 整体引用一个数据源的数据是可以的）。

整个字符串就是一个引用时保留原始类型（数字、数组、对象），所以可以写 `"items": "{{main.items}}"`；夹在文字里时做文本拼接，取不到显示为空。组件的 `type`、数据源的 `type` 与 `schedule` 不参与模板，必须写死。

## 视图

```json
{ "type": "stack", "children": [ { "type": "metric", "value": "{{main.price}}" }, { "type": "caption", "text": "每 10 分钟" } ] }
```

`view.type` 为 `stack` 时 `children` 里的组件从上到下排列，最多 24 个，每个组件的属性见组件参考。

### 点击

点击分三层，里层处理了，外层就不再触发：

1. **卡片的 `onClick`**：点在卡片上没有自己动作的地方时执行，缺省是打开详情（`{ "type": "detail" }`）。
2. **组件上的 `action`**：`children` 里任何组件（不只是 `button`）都可以带 `action`，写法与 `onClick` 相同，十种动作都能用。点这个组件执行它的 `action`，不再触发卡片的 `onClick`。`feed` 还可以写 `rowAction`，让每一行各自可点（见组件参考的 `feed`）。`webhook`、`email`、`command` 同样要用户授权后才会执行。例外：图片外观（`skin: "image"`）卡片里铺满的那张底图不会成为点击区域，写在它上面的 `action` 不生效，这种卡片要点击请用卡片的 `onClick`；已隐藏卡片上的组件也不可点。
3. **自定义 HTML 里的元素**：只能触发刷新、详情、弹窗、关闭四个动词，写法见「自定义页面」。

```json
{
  "type": "stack",
  "children": [
    { "type": "metric", "value": "{{main.price}}", "action": { "type": "refresh" } },
    { "type": "image", "items": "{{pics.items}}", "action": { "type": "popup", "popup": "big" } },
    { "type": "caption", "text": "点数字刷新，点图片看大图" }
  ]
}
```

### 弹窗（`popups`）

卡片可以自带最多 6 个弹窗，用 `popup` 动作打开（放在 `onClick`、任何组件的 `action` 上，或从自定义 HTML 里触发）。适合「点开看大图」「点开看完整列表」这类卡片上放不下的内容；只是想看完整数据与历史趋势，用缺省的详情抽屉（`detail`）就够了，不必写弹窗。

```json
{
  "popups": [
    {
      "id": "big",
      "title": "{{main.name}}",
      "size": "lg",
      "view": { "type": "stack", "children": [ { "type": "image", "items": "{{pics.items}}", "fit": "contain" } ] }
    }
  ],
  "onClick": { "type": "popup", "popup": "big" }
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | 字符串 | 是 | 小写字母开头，只含小写字母、数字、下划线、连字符，最长 32 个字符，卡片内不能重复。`popup` 动作与 HTML 里的 `popup:<id>` 靠它指向弹窗 |
| `title` | 字符串 | 否 | 弹窗标题，可含模板，最长 60 个字符 |
| `size` | 字符串 | 否 | `sm` 小、`md` 中（缺省）、`lg` 大。大图、表格用 `lg` |
| `view` | 对象 | 是 | 与卡片的 `view` 写法完全相同：`stack` + `children`（最多 24 个组件），或 `html` 自定义页面（最多 64KB） |

- 弹窗里的内容与卡片拿到**同一份数据**：模板照常写 `{{数据源id.字段}}`、`{{params.x}}`，数据刷新时弹窗跟着更新。弹窗没有自己的数据源。
- 弹窗里的组件同样可以带 `action`（包括再打开另一个弹窗）。
- `popup` 动作的 `popup` 必须是 `popups` 里存在的 `id`，写死、不参与模板，否则校验失败。
- 弹窗里任何位置都不能引用 `{{secret.x}}`；需要带密钥的 `webhook` / `command` 放在卡片正文的组件、`onClick` 或规则里。
- 弹窗的 `view` 是 `html` 时，和卡片的自定义页面一样要用户确认一次才显示，每个弹窗各自确认（`pendingAuth` 里 `kind` 为 `html`、`where` 为 `popups.<id>.view`）。

### 自定义页面（`html` 视图）

`view.type` 也可以是 `html`（`{ "type": "html", "html": "…" }`，最多 64KB）：整张卡片的内容区（或一个弹窗的内容区）交给一段自定义 HTML。**能用内置组件拼出来就不要用它**——它要用户在看板上确认一次才会显示（创建结果的 `pendingAuth` 里有一项 `kind` 为 `html`），页面内容每改一次都要重新确认。

页面在沙箱里运行：不能访问 DSH 和本机接口，也不能发起普通的网络请求。写页面时要知道：

- **数据**：`html` 里不做 `{{…}}` 模板展开，原样执行。数据在全局对象 `window.mcx = { data, params, history, theme }` 里：`data` 按数据源 id 分组（`mcx.data.main.price`），`params` 是卡片参数的值（不含密钥参数），`history` 是 `{ "数据源id.字段": [[时间戳, 数值], …] }`，`theme.dark` 表示是否深色。
- **刷新**：数据更新时页面不重建，而是在 `window` 上收到 `mcx:data` 事件（`event.detail` 就是 `window.mcx`，每秒最多一次）。第一份数据在文档解析完之后才到，所以脚本要先按空数据画一遍，再监听事件重画。卡片滚出视口会卸载，滚回来重建，脚本里的状态不保留。
- **尺寸与主题**：整个文档就是内容区，`html`、`body` 已经是 100% 高、无外边距、不滚动、背景透明，默认字号 14px；用 `100%`、`vw`、`vh` 适应卡片大小，不要写死像素宽高。颜色用 CSS 变量：`--mcx-fg` 文字、`--mcx-sub` 次要文字、`--mcx-bg` 卡片背景、`--mcx-line` 边框、`--mcx-accent` 强调色、`--mcx-k` 卡片主题色、`--mcx-c1` 到 `--mcx-c6` 六个数据色，深浅色切换时自动更新。
- **可用**：内联的 `<script>` 与 `<style>`、canvas、SVG、`data:` 地址的图片与字体。
- **不可用**：任何外链资源（外部脚本、样式、图片、字体、CDN）、`fetch` / XHR / WebSocket、表单提交、`alert` / `window.open` 这类浏览器弹窗、链接跳转、iframe、localStorage 与 cookie。

**页面里的点击**：页面只能让看板做四件事——

| 动词 | 元素属性 | 脚本调用 | 作用 |
|---|---|---|---|
| 刷新 | `data-mcx-action="refresh"` | `mcx.refresh()` | 立即刷新这张卡片的全部数据源（与手动刷新相同，受节流限制） |
| 详情 | `data-mcx-action="detail"` | `mcx.detail()` | 打开详情抽屉 |
| 弹窗 | `data-mcx-action="popup:<弹窗 id>"` | `mcx.popup('<弹窗 id>')` | 打开卡片 `popups` 里的这个弹窗 |
| 关闭 | `data-mcx-action="close"` | `mcx.close()` | 关闭当前弹窗（只在弹窗的页面里有意义） |

- 给元素加上 `data-mcx-action` 属性就行，不用写脚本；需要在自己的逻辑里触发时调用 `mcx.*()`。
- 这些只在用户刚点过（或按键操作过）这张卡片的页面后的几秒内生效；不能用定时器或页面加载时自动调用——定时刷新请用数据源的刷新计划。
- 沙箱里**只能**触发这四个。打开链接、本机命令、Webhook、邮件、AI 会话都不能从 HTML 里触发：看板能判断用户最近是否确实操作过这张卡片的页面，但分辨不了某一条具体的请求是不是那次点击发出的，所以对外的动作永远不放开。需要这些能力时，用内置组件上的 `action` 或卡片的 `onClick`。
- 点到没有标记的空白处时，执行卡片的 `onClick`——仅当它是 `detail`、`popup` 或 `refresh`；别的类型在自定义页面的卡片上点空白没有反应。
- 有自己点击逻辑的元素（翻页、切换标签）用原生的 `<button>`、`<a>` 等交互元素，或在处理函数里调用 `event.preventDefault()`，就不会被当成「点空白」。

```json
{
  "type": "html",
  "html": "<style>.v{font-size:12vw;font-weight:600;color:var(--mcx-k)}.s{color:var(--mcx-sub)}button{border:0;background:none;color:var(--mcx-accent);cursor:pointer}</style><div class=\"v\" id=\"v\">–</div><div class=\"s\" id=\"s\"></div><button data-mcx-action=\"refresh\">刷新</button><script>function draw(){var d=(window.mcx&&window.mcx.data&&window.mcx.data.main)||{};document.getElementById('v').textContent=d.price==null?'–':d.price;document.getElementById('s').textContent=d.name||''}window.addEventListener('mcx:data',draw);draw()</script>"
}
```

## 定时

写在每个数据源的 `schedule` 里。不写时，`ai` 数据源缺省为每天 09:00（`{ "mode": "times", "times": [{ "days": "daily", "at": "09:00" }] }`），其他类型等同 `manual`。任何模式下，卡片建好后都会先取一次数据。

| `mode` | 写法 | 含义 |
|---|---|---|
| `interval` | `{ "mode": "interval", "every": 5, "unit": "m" }` | 每隔一段时间。`unit`：`s` 秒、`m` 分、`h` 时 |
| `times` | `{ "mode": "times", "times": [{ "days": "daily", "at": "09:00" }, { "days": [1, 5], "at": "18:30" }] }` | 固定时刻（本地时间，`HH:mm`）。`days` 为 `"daily"` 或星期数组，1 = 周一 … 7 = 周日。最多 24 个时刻 |
| `manual` | `{ "mode": "manual" }` | 只在用户点刷新时执行 |

各类型的最小间隔见数据源参考；`interval` 小于最小间隔会校验失败。`times` 也受它约束：把所有时刻按一周展开后，相邻两次之间不能小于该类型的最小间隔（例如 `ai` 的两个时刻至少隔 30 分钟，`browser` 至少隔 5 分钟）。

## 动作

点击事件（`onClick`）、组件上的 `action`（卡片正文与弹窗里的任何组件）、告警规则的 `actions` 共用同一套动作，都会真的执行。

| `type` | 字段 | 作用 | 需要授权 |
|---|---|---|---|
| `detail` | — | 打开详情抽屉：完整数据、历史趋势、运行记录 | 否 |
| `link` | `url`（必填）、`target`（`browser` 系统浏览器，缺省；`sidebar` DSH 右侧栏） | 打开链接，只接受 http / https | 否 |
| `refresh` | — | 立即刷新这张卡片的全部数据源，与用户点刷新相同（受节流限制：`ai` 60 秒、`browser` 30 秒、其余 2 秒） | 否 |
| `popup` | `popup`（必填，弹窗 id） | 打开卡片 `popups` 里的这个弹窗 | 否 |
| `openSession` | `sessionId`（必填，可引用数据） | 在 DSH 里打开一个已有的会话。多用在 `feed` 的 `rowAction` 上，写 `{{row.id}}` | 否 |
| `session` | `prompt` | 发起一个 AI 会话，首条消息为 `prompt` 加卡片标题与当前数据 | 否 |
| `notify` | `title`（必填）、`body`、`level`（`info` 缺省、`ok`、`warn`、`err`）、`desktop`（`false` 表示这一条不发系统桌面通知） | 写入通知中心，并按用户的设置发系统桌面通知 | 否 |
| `webhook` | `url`（必填）、`method`（缺省 `POST`）、`headers`、`body`（对象按 JSON 发）、`timeoutMs`（缺省 10000，上限 30000） | 向指定地址发 HTTP 请求，不跟随重定向 | 是（按地址） |
| `email` | `to`（必填，字符串或数组）、`subject`、`text` | 发纯文本邮件，发件账号由用户在插件设置里统一配置 | 是（按收件人） |
| `command` | `command`（必填）、`cwd`、`timeoutMs`（缺省 10000，上限 60000）、`stdin`（只能是 `"data"`，见下） | 经系统 shell 执行本机命令 | 是（按命令、工作目录、`stdin` 等全部字段） |

写动作时要守的几条（违反时动作执行失败，原因记在运行记录里）：

- `command` 的 `command`、`cwd` 与 `email` 的 `to` 只能写死或引用 `{{params.x}}`（`command` 里还可以引用 `{{secret.x}}`），不能引用数据源的数据或卡片标题：它们就是用户授权的内容，不能被取到的数据改写。
- 命令缺省拿不到卡片数据（标准输入是关着的）。命令需要数据时写 `"stdin": "data"`：数据以 JSON 形式从标准输入传入，形如 `{ "card": { "id", "title" }, "data": { 数据源id: 数据 }, "trigger": "click" | "rule" | "test", "ruleId": 规则 id 或 null }`；不经过环境变量，也不会拼进命令行。`stdin` 只接受 `"data"` 这一个取值，它是命令配置的一部分，打开或关掉都要用户重新授权。只在命令确实按数据去读标准输入时才写：不带脚本参数的解释器（`python`、`node`、`sh` 等）会把标准输入当脚本执行，这类命令不要写。
- `webhook` 的 `url` 可以在路径与查询串里引用数据与密钥，但协议、主机与端口必须写死或来自参数：带密钥的 Webhook 地址写成 `https://hooks.example.com/services/{{secret.hook}}`，不能把整条地址做成一个密钥。带密钥时，协议、用户名、密码、主机、端口这一段（`://` 之后到第一个 `/`、`?`、`#` 之前）里不能出现任何 `{{…}}` 引用：`https://user:{{secret.pw}}@hooks.example.com/x` 会校验失败。
- `detail`、`link`、`refresh`、`popup`、`openSession` 要有人在页面前才有意义：只能用在 `onClick` 与组件的 `action` 上，写在规则的 `actions` 里会校验失败。`feed` 的 `rowAction` 只能用 `openSession`。
- 规则触发的 `session` 每次都会消耗模型额度，计入 AI 每日次数上限（默认 50 次）；配这类规则时冷却时间要给足。

## 告警规则

```json
{
  "id": "r1",
  "when": { "field": "main.price", "op": "lt", "value": "{{params.limit}}" },
  "actions": [{ "type": "notify", "title": "降价了", "body": "现在是 ¥{{main.price}}" }],
  "cooldownMin": 720
}
```

`id` 可以不写（自动取 `r1`、`r2`…）；`actions` 至少一个；`cooldownMin` 为冷却分钟数，缺省 60，触发后这段时间内不重复触发。

规则在卡片的任一数据源出结果（成功或失败）后求值；条件成立且已过冷却时间就依次执行 `actions`，某个动作失败不影响后面的。隐藏的卡片不取数，规则也不求值。修改规则的条件、动作或冷却时间会清掉它的触发记录与「持续满足」的计时。

`when` 必须是下面恰好一种形态，嵌套最多 4 层：

| 形态 | 写法 | 何时成立 |
|---|---|---|
| 字段比较 | `{ "field": "main.price", "op": "lt", "value": 3000 }` | `field` 是「数据源id.字段路径」。数值比较的阈值可以写成 `"{{params.x}}"` |
| 全部成立 | `{ "all": [条件, 条件] }` | 每个子条件都成立 |
| 任一成立 | `{ "any": [条件, 条件] }` | 至少一个子条件成立 |
| 内容变化 | `{ "changed": "main.price" }` | 该字段与上一次取到的值不同（首次取数不算） |
| 连续失败 | `{ "failures": { "source": "main", "count": 3 } }` | 该数据源连续失败达到次数 |
| 持续满足 | `{ "sustained": { "cond": 条件, "minutes": 10 } }` | 内层条件连续成立满这么多分钟 |

`op` 的取值：

| `op` | 含义 |
|---|---|
| `eq` / `ne` | 等于 / 不等于（数字与数字字符串按数值比较） |
| `gt` / `gte` / `lt` / `lte` | 大于 / 大于等于 / 小于 / 小于等于（两边都必须能转成数字，否则不成立） |
| `contains` / `notContains` | 字符串包含 / 不包含，或数组里有 / 没有这个值 |
| `exists` | 字段有值；`"value": false` 表示字段没有值 |

## 密钥与授权

这两件事都只能由用户本人在看板上完成，没有对应的工具。你要做的是把规格写对，然后如实告诉用户还差什么。

- **密钥**（令牌、密码、带密钥的 Webhook 地址）：在 `params.schema` 里声明 `type` 为 `secret` 的参数，在允许的位置写 `{{secret.参数key}}`——`http` / `html` / `rss` 数据源与 `webhook` 动作的 `url`、`headers`、`body`，以及 `command` 的 `command`；通知、邮件、提问、链接、AI 提示词、浏览器地址、文件路径、静态内容、视图、标题、参数取值里都不行，弹窗里的任何位置（含弹窗组件上的动作）也不行。用到密钥的请求，地址的协议、主机与端口必须写死或来自参数：决定站点的那一段（协议、用户名、密码、主机、端口，即 `://` 之后到第一个 `/`、`?`、`#` 之前）展开参数后不能再出现任何 `{{…}}` 引用。`https://user:{{secret.pw}}@a.example/v1` 会被拒绝（报错里有「协议、主机与端口必须写死或来自参数」），要写成 `https://a.example/v1?token={{secret.pw}}`，或把密钥放进请求头、请求体；路径与查询串里放引用不受影响。真实值由用户在卡片设置里填写，不经过对话，也不随导出带走；你只看得到「已设置 / 未设置」。规格里出现明文密钥（请求头、地址、请求体、命令、参数取值，以及通知、邮件、提示词的文字里）、或引用了没声明的密钥参数，创建会被拒绝。密钥没填时，引用它的数据源与动作不执行，状态为 `密钥「参数名」未设置`；用户填好后数据源立即重跑。
- **授权**：`command` 数据源与动作、`file` 数据源的路径（相册是目录路径）、`webhook` 的地址、`email` 的收件人，在用户确认之前不会执行，卡片上显示「待授权」；`browser` 数据源要打开的站点在用户确认之前不会抓取；`html` 视图（卡片正文的与各弹窗的，各算一项）在用户确认之前不会显示。动作不论写在 `onClick`、规则里，还是卡片正文、弹窗里某个组件的 `action` 上，都按它所在的位置逐条确认。授权按展开 `{{params.x}}` 之后的实际内容记录（自定义页面按全文，浏览器抓取按站点）：改了规格里的这些内容，或改了它们引用的参数，都要重新确认。创建与修改工具返回的 `pendingAuth` 列出了这张卡片上待确认的内容（`value` 就是用户将看到的原文），请逐条转告用户；自定义页面只需说明「需要确认后才会显示」，不必复述全文。复制、导入得到的卡片一律要重新确认，导出的内容里不带授权状态。
- **浏览器抓取的站点**：`pendingAuth` 里 `kind` 为 `browser`，带 `target`（站点的「协议 + 主机 + 端口」），`value` 写作 `浏览器抓取 → https://tickets.example.com`；同一站点的多个 `browser` 数据源合并成一项。浏览器里是用户真实的登录态，所以打开哪个站点必须由用户点头：确认前数据源的状态为 `{ ok: false, pending: true, error: '浏览器抓取的站点待确认' }`，也不能试跑。详见数据源参考的 `browser` 一节。
- **密钥的使用位置**：密钥用在哪一次请求里也是一项授权，逐个位置确认。`pendingAuth` 里 `kind` 为 `secret`，带 `key` 与 `target`（目标站点的「协议 + 主机 + 端口」，如 `https://api.example.com`；用在命令里时为 `local-command`），`value` 是给用户看的说明：发请求的位置写作 `密钥「参数名」 → 方法 地址`（如 `密钥「接口令牌」 → GET https://api.example.com/v1/usage`，`html` / `rss` 一律是 GET，`webhook` 缺省 POST），用在命令里的写作 `密钥「参数名」 → 本机命令`。每个用到密钥的 `http` / `html` / `rss` 数据源、`webhook` 动作各是一项，同一个站点上的两个位置也是两项；用在命令里的合并成一项（命令本身另有授权）。确认的是这一次请求的完整内容——方法、地址、请求头、请求体（展开 `{{params.x}}` 之后）：其中任何一处改了，或改了它们引用的参数，这一项都回到待确认，哪怕站点没变。用户填写密钥时，页面会列出这些用法并随填写一并确认列出的那几项；密钥已经填过之后你再改带密钥的请求，在用户重新确认之前相关的数据源与动作不执行，状态为 `{ ok: false, pending: true, error: '密钥「参数名」的使用位置待确认' }`。你无法代为确认，请把 `value` 原文转告用户，并尽量一次把带密钥的请求写对，少让用户反复确认。
