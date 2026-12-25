# 数据源参考

本文描述卡片规格里 `sources[]` 每一项可用的数据源类型。

## 1. 通用约定

一个数据源的完整写法：

```json
{
  "id": "main",
  "type": "http",
  "config": { "url": "{{params.url}}" },
  "schedule": { "mode": "interval", "every": 5, "unit": "m" },
  "history": { "field": "price", "max": 500 }
}
```

- `id`：小写字母开头，只含小写字母、数字、下划线，最长 24 个字符；不能叫 `params`、`secret`。组件里用 `{{id.字段}}` 引用它的数据。
- `config`：见下文各类型。其中的 `{{params.x}}` 在执行前由宿主展开（必须带字段，无字段的 `{{params}}` 会校验失败；只展开一次，参数的值里不能再引用参数）；`{{secret.x}}` 引用 `secret` 类型的参数，真实值由用户在卡片设置里填写，只能写在 `http` / `html` / `rss` 的 `url`、`headers`、`body` 与 `command` 的 `command` 里，且用到密钥时地址的协议、主机与端口必须写死或来自参数。带密钥的请求由用户按位置逐条确认（方法、地址、请求头、请求体），其中任何一处改动都要重新确认。
- 用到密钥的 `url`，决定站点的那一段——协议、用户名、密码、主机、端口，也就是 `://` 之后到第一个 `/`、`?`、`#` 之前——不能出现任何 `{{…}}` 引用：只能写死，或来自 `{{params.x}}`（展开后的值里也不能再带 `{{`）。`https://user:{{secret.pw}}@a.example/v1` 会校验失败，报错里有「协议、主机与端口必须写死或来自参数」；正确的写法是把密钥放到路径、查询串、请求头或请求体里，如 `https://a.example/v1?token={{secret.pw}}`，或在 `headers` 里写 `"authorization": "Bearer {{secret.pw}}"`。路径与查询串里放引用不受影响。
- `schedule`：`interval`（`every` + `unit`：`s` / `m` / `h`）、`times`（`[{ days: 'daily' | [1..7], at: 'HH:mm' }]`，最多 24 个时刻，相邻两次的间距不能小于该类型的最小间隔）、`manual`。不写时 `ai` 缺省每天 09:00，其他类型缺省 `manual`。任何模式下，卡片建好后都会先取一次数据。
- `history`：声明要记录成趋势的数值字段。`field` 记一个，`fields: []` 记多个（最多 8 个，可与 `field` 并用），支持点号路径（如 `mem.percent`）。值必须是有限数或数字字符串，否则这一次不记录。`max` 为保留的点数，缺省 500，最大 5000。图表组件用 `{ "from": "数据源id.字段" }` 读取。
- 结果必须能序列化为 JSON，且不超过约 200KB；超过会算作失败，请用 `extract` 只取需要的字段。

### 最小间隔

`interval` 模式的间隔小于下表会校验失败。能满足需求的前提下尽量取长一些：价格、订阅源这类内容几十分钟到几小时一次就够。

| 类型 | 最小间隔 | 说明 |
|---|---|---|
| `static` | — | 不按间隔执行，只在卡片创建、修改或手动刷新时取值 |
| `system` | 2 秒 | 仅卡片在页面上可见时按自身间隔执行；不可见时，卡片有告警规则则降到每 60 秒，没有则暂停 |
| `http` `file` `command` `dsh` | 10 秒 | |
| `html` `rss` | 60 秒 | |
| `browser` | 5 分钟 | 同一时间只开一个标签页，全部浏览器抓取排一条队 |
| `ai` | 30 分钟 | 每次执行消耗模型额度并计入每日次数上限（默认 50 次）；建议每天一次（`times` 模式，不写 `schedule` 时缺省每天 09:00） |

### 运行状态

每个数据源有一条状态，随卡片的 `runtime.status[数据源id]` 返回：

| 情况 | 形态 |
|---|---|
| 成功 | `{ ok: true, at, ms }`（`static` 没有 `ms`） |
| 失败 | `{ ok: false, at, error, failures, okAt? }`，`failures` 为连续失败次数；数据保留上一次成功的结果 |
| 待授权 | `{ ok: false, pending: true, error: '待授权' }`，不执行 |
| 缺密钥 | `{ ok: false, needsSecret: '参数key', error: '密钥「参数名」未设置' }`，不执行，不算失败；卡片上显示「待填密钥」，用户填好后立即重跑 |
| 密钥用法待确认 | `{ ok: false, pending: true, error: '密钥「参数名」的使用位置待确认' }`，不执行，不算失败；带着密钥的这次请求还没得到用户确认（多半是卡片被改过：密钥指向了新的站点，或带密钥的请求换了方法、地址、请求头、请求体），用户在看板上确认后立即执行 |
| 已跳过 | `{ ok: false, skipped: true, at, error, okAt? }`，这一次没有执行（浏览器没开、今日 AI 次数用完、排队已满），`error` 是原因；数据保留上一次成功的结果，下个周期照常再试 |
| 不可用 | `{ ok: false, skipped: true, unavailable: true, at, error, okAt? }`，当前环境做不了（没安装 EGO lite、DSH 没有可用的模型） |

连续失败时下一次间隔按 2 倍、4 倍、8 倍放大，最多 10 倍且不超过 1 小时（自身间隔更长的按自身间隔）。「已跳过」与「不可用」不算失败：不计入连续失败次数、不放大间隔，也不会触发「连续 N 次失败」的规则。

手动刷新不受最小间隔限制，但同一数据源两次手动刷新之间有节流：`ai` 至少隔 60 秒，`browser` 至少隔 30 秒，其余 2 秒。被节流的这一次不执行、也不算失败，接口会告诉页面还要等多少秒。

`http` / `html` / `rss` 会跟随重定向（最多 5 次，只跳 http / https）。跳到另一个站点时，`headers` 与 `body` 不会带过去，方法降为 GET；请求里用到了密钥时不跨站跟随，直接失败并说明原因——这种情况请把 `url` 直接写成最终地址。

### 需要授权的类型

`command` 与 `file`（含相册用的 `images` 模式）属于敏感能力：用户确认前不执行，卡片显示「待授权」；用户在看板上授权后立即执行一次，之后按定时执行。试跑工具对这两类一律拒绝，写进规格后要告诉用户去看板上确认。

`browser` 按站点授权：它用的是用户浏览器里的真实登录态，打开哪个站点（地址的协议 + 主机 + 端口）要用户在看板上确认，确认前不执行，状态为 `{ ok: false, pending: true, error: '浏览器抓取的站点待确认' }`。详见「browser 浏览器抓取」。

### 怎么选

按这个顺序选，前一种能满足就不要用后一种：

1. 确定性数据源：`static`、`system`、`http`、`html`、`rss`、`dsh`，以及需要授权的 `file`、`command`。不花模型额度，结果稳定。
2. `browser`：只在页面要执行脚本或登录后才有内容、`http` / `html` 取不到时用。它依赖用户本机的 EGO lite 浏览器开着，没开就没有新数据。
   站点还要用户先确认一次，确认前取不到数据、也不能试跑。
3. `ai`：只在内容需要「理解、总结、判断」、选择器和字段路径表达不了时用。每次都花模型额度，结果也不保证每次一致。

## 2. static 固定内容

用途：便签、倒计时目标、固定的链接列表等不需要抓取的内容。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `value` | 任意 JSON | 否 | 原样作为数据；缺省为 `null` |

输出：与 `value` 相同的值。

```json
{ "id": "note", "type": "static", "config": { "value": { "text": "周五前交周报", "target": "2027-01-01T00:00:00+08:00" } } }
```

## 3. system 系统信息

用途：本机 CPU、内存、磁盘、网络、运行时长、负载、进程排行。只采集 `metrics` 里列出的指标。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `metrics` | 字符串数组 | 否 | 可选 `cpu` `mem` `disk` `net` `uptime` `load` `procs`；缺省 `["cpu", "mem"]` |
| `paths` | 字符串数组 | 否 | `disk` 要看的盘符或路径，最多 8 个；缺省为系统盘（Windows）或 `/` |
| `top` | 数字 | 否 | `procs` 返回内存占用前几名，缺省 5，上限 20 |

输出（只包含请求的指标，容量单位均为字节）：

| 指标 | 形态 | 备注 |
|---|---|---|
| `cpu` | 数字，总使用率百分比 | 靠两次采样的差值计算，第一次为 `null` |
| `mem` | `{ total, free, used, percent }` | |
| `disk` | `[{ path, total, free, used, percent }]` | 某个路径取不到时该项各值为 `null` 并带 `error` |
| `net` | `{ rx, tx, rxTotal, txTotal }` | `rx` / `tx` 为下行 / 上行速率（字节/秒），第一次为 `null` |
| `uptime` | 数字，秒 | |
| `load` | `[1 分钟, 5 分钟, 15 分钟]` | Windows 上恒为 0 |
| `procs` | `[{ name, pid, mem, percent }]` | 按内存从高到低；结果缓存 10 秒，间隔设得再短也是 10 秒一变 |

当前平台取不到的指标值为 `null`，不报错。`net` 与 `procs` 在 Windows 上要起系统工具（`netstat -e` 约 30 毫秒，`tasklist` 约 0.7 秒），不需要就不要列。`paths`（`disk` 指标要看的盘符或路径，最多 8 个）只接受本机磁盘上的绝对路径：Windows 写盘符或盘符下的路径（`C:`、`D:\data`），其他系统写以 `/` 开头的路径；网络路径（`\\主机\共享`、`//主机/共享`）与设备路径不接受，这一项会带 `error`。

```json
{
  "id": "sys",
  "type": "system",
  "config": { "metrics": ["cpu", "mem", "net"] },
  "schedule": { "mode": "interval", "every": 2, "unit": "s" },
  "history": { "fields": ["cpu", "mem.percent"], "max": 120 }
}
```

## 4. http 接口

用途：请求 JSON 或文本接口，按路径提取字段。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `url` | 字符串 | 是 | 只支持 http / https |
| `method` | 字符串 | 否 | `GET`（缺省）、`POST`、`PUT`、`PATCH`、`DELETE`、`HEAD` |
| `headers` | 对象 | 否 | 请求头 |
| `body` | 字符串或对象 | 否 | 对象会序列化为 JSON 并补上 `content-type`；`GET` / `HEAD` 不发送 |
| `timeoutMs` | 数字 | 否 | 缺省 15000，上限 30000 |
| `as` | `json` / `text` | 否 | 缺省先按 JSON 解析，不是 JSON 就当文本 |
| `extract` | 对象 | 否 | `{ 键: 路径 }`，见下 |
| `allowHttpError` | 布尔 | 否 | 为 `true` 时 4xx / 5xx 不算失败（用于展示状态码的监控卡片） |

`extract` 的路径：`json.a.b.0.c` 取响应体里的字段（`json.` 前缀可省略，数组用下标）；`status` 取状态码；`text` 取响应体原文；`headers.名称` 取响应头（名称小写）。取不到为 `null`。

输出：有 `extract` 时为 `{ 键: 值 }`；否则为 `{ status, body }`。响应体上限 2MB，超出即中止并算失败。

```json
{
  "id": "main",
  "type": "http",
  "config": {
    "url": "https://api.example.com/v1/price?id={{params.id}}",
    "headers": { "authorization": "Bearer {{secret.token}}" },
    "extract": { "price": "json.data.price", "name": "json.data.title" }
  },
  "schedule": { "mode": "interval", "every": 10, "unit": "m" },
  "history": { "field": "price" }
}
```

## 5. html 静态网页

用途：抓取不需要执行脚本的网页，按 CSS 选择器提取。需要执行脚本或登录后才有内容的页面用不了这个类型，改用 `browser`。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `url` | 字符串 | 是 | 只支持 http / https |
| `headers` | 对象 | 否 | 请求头 |
| `timeoutMs` | 数字 | 否 | 缺省 15000，上限 30000 |
| `extract` | 对象 | 是 | `{ 键: { selector, attr?, all?, limit? } }`，也可直接写选择器字符串 |

`extract` 每一项：`selector` 为 CSS 选择器（最长 300 个字符）；`attr` 缺省 `text`（合并多余空白后的文本），可为 `html` 或属性名（`href`、`src` 会补成绝对地址）；`all: true` 返回所有匹配项的数组，`limit` 缺省 50、上限 200。`extract` 最多 30 项。

输出：`{ 键: 字符串 }`；`all` 时为字符串数组；没匹配到为 `null`（数组则为 `[]`）。页面字符集按响应头或 `<meta charset>` 识别。

```json
{
  "id": "page",
  "type": "html",
  "config": {
    "url": "https://news.example.com/",
    "extract": {
      "headline": { "selector": "h1.top" },
      "titles": { "selector": ".list a", "all": true, "limit": 8 },
      "links": { "selector": ".list a", "attr": "href", "all": true, "limit": 8 }
    }
  },
  "schedule": { "mode": "interval", "every": 30, "unit": "m" }
}
```

## 6. rss 订阅源

用途：解析 RSS 2.0 / Atom（也兼容 RSS 1.0）。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `url` | 字符串 | 是 | 只支持 http / https |
| `limit` | 数字 | 否 | 最多返回的条目数，缺省 10，上限 50 |
| `headers` | 对象 | 否 | 请求头 |
| `timeoutMs` | 数字 | 否 | 缺省 15000，上限 30000 |

输出：`{ title, items: [{ title, link, url, time, summary }] }`。`link` 为绝对地址，`url` 与它相同（`feed` 组件认 `url`，所以可以直接写 `"items": "{{数据源id.items}}"`）；`time` 为 ISO 时间串，解析不了为 `null`；`summary` 为去掉标签的纯文本，最长 300 字。

```json
{ "id": "feed", "type": "rss", "config": { "url": "https://blog.example.com/feed.xml", "limit": 6 }, "schedule": { "mode": "interval", "every": 1, "unit": "h" } }
```

## 7. file 本地文件（需授权）

用途：读取日志尾部、文本、JSON、CSV；或列出一个目录里的图片做相册。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `path` | 字符串 | 是 | 绝对路径，可用 `~` 表示用户目录；`images` 模式下是目录。只能写死或引用 `{{params.x}}`：路径里引用数据源的数据或密钥时不执行，状态里会写明原因 |
| `mode` | `tail` / `text` / `json` / `csv` / `images` | 否 | 缺省 `text` |
| `lines` | 数字 | 否 | `tail`：取最后几行，缺省 20，上限 500；`csv`：最多返回几行，缺省 200，上限 1000 |
| `maxBytes` | 数字 | 否 | 最多读取的字节数，缺省与上限均为 262144 |
| `limit` | 数字 | 否 | `images`：最多列出几张，缺省 50，上限 200 |
| `order` | `name` / `mtime` / `random` | 否 | `images`：按文件名（缺省）、按修改时间从新到旧、随机 |

输出：

| 模式 | 形态 |
|---|---|
| `tail` | `{ lines: [字符串], text, size, mtime }` |
| `text` | `{ text, size, mtime, truncated }` |
| `json` | 解析后的 JSON 值本身（用 `{{id.字段}}` 直接取） |
| `csv` | `{ columns, rows: [{ 列名: 值 }], count, truncated }`，第一行当表头，值都是字符串 |
| `images` | `{ items: [{ name, size, mtime, url }], total }`，`total` 为目录里符合条件的图片总数 |

`json` / `csv` 模式下文件超过 `maxBytes` 会报错（截断后无法解析）。文件按 UTF-8 读取。

```json
{ "id": "log", "type": "file", "config": { "path": "D:/logs/app.log", "mode": "tail", "lines": 10 }, "schedule": { "mode": "interval", "every": 30, "unit": "s" } }
```

### 相册：`images` 模式

只列目录下直接存放的 `png`、`jpg`、`jpeg`、`webp`、`gif` 文件：不进子目录、不跟随符号链接，单个文件超过 10MB 的不列。`url` 是只有这张卡片能用的图片地址（形如 `/api/dsh-magic-cards/cards/卡片id/files/数据源id/文件名`），直接交给 `image` 组件：`"items": "{{pics.items}}"` 轮播整个相册，或 `"src": "{{pics.items.0.url}}"` 只显示一张。

授权的对象是目录路径：用户在看板上确认之前，既不列文件也取不到图片；换了目录（或它引用的参数）要重新确认。`order` 为 `random` 时每次执行重新洗牌，定时间隔就是换一批的间隔。

```json
{ "id": "pics", "type": "file", "config": { "path": "{{params.dir}}", "mode": "images", "limit": 30, "order": "mtime" }, "schedule": { "mode": "interval", "every": 30, "unit": "m" } }
```

## 8. command 本机命令（需授权）

用途：执行命令或脚本，把标准输出作为数据。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `command` | 字符串 | 是 | 完整的命令行，交给系统 shell 解释（Windows 为 `cmd`，其他系统为 `sh`）。可以引用 `{{params.x}}` 与 `{{secret.x}}`，不能引用别的数据源的数据 |
| `cwd` | 字符串 | 否 | 工作目录 |
| `timeoutMs` | 数字 | 否 | 缺省 10000，上限 60000；超时会杀掉整个进程树 |
| `as` | `text` / `json` / `lines` | 否 | 缺省 `text` |

输出：

| `as` | 形态 |
|---|---|
| `text` | `{ text, code, ms, truncated }` |
| `lines` | `{ lines: [字符串], code, ms, truncated }` |
| `json` | 解析后的 JSON 值本身 |

退出码非 0 算失败，错误信息带标准错误的末尾 300 个字符。标准输出上限 256KB，超出即截断并结束进程（`json` 模式下算失败）。授权按展开参数后的整份配置（命令、工作目录、超时等）记录，任何一处改动、或改了它引用的参数，都要重新授权。

```json
{ "id": "git", "type": "command", "config": { "command": "git rev-list --count HEAD", "cwd": "D:/Project/demo" }, "schedule": { "mode": "interval", "every": 10, "unit": "m" } }
```

## 9. dsh DSH 内部数据

用途：读取当前 DSH 的自动化任务、工作区、会话、插件。当前 DSH 版本没有对应服务时失败，错误为「当前 DSH 未提供该数据」。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `kind` | `schedules` / `workspaces` / `sessions` / `plugins` | 是 | 数据种类 |
| `limit` | 数字 | 否 | 列表最多返回几项，缺省 20，上限 100；计数字段不受影响 |
| `sort` | `updated` / `running-updated` | 否 | 仅 `sessions`：按最近更新（缺省）；或运行中的在前、同组内按最近更新 |
| `excludeBlank` | 布尔 | 否 | 仅 `sessions`：`true` 时列表里不含空白会话，缺省 `false`；计数字段不受影响 |

输出（时间均为 ISO 串，取不到的字段为 `null`）：

| `kind` | 形态 |
|---|---|
| `schedules` | `{ items: [{ id, title, kind, status, scheduledAt, lastDeliveredAt, running }], total, active, paused, ended, running }`，按下次执行时间从近到远 |
| `workspaces` | `{ items: [{ id, title, path, createdAt, updatedAt, sessions }], total }`，按最近更新 |
| `sessions` | `{ items: [{ id, title, cwd, updatedAt, time, running, blank, origin }], total, running, blank }`，不含子代理会话。先过滤、再排序、最后按 `limit` 截取；`time` 等于 `updatedAt`，`items` 可以原样交给 `feed`；拿不到标题的显示为「未命名会话」 |
| `plugins` | `{ plugins: [{ id, name, version, enabled }], bundles: [...], pluginCount, bundleCount, enabled }` |

```json
{ "id": "tasks", "type": "dsh", "config": { "kind": "schedules", "limit": 5 }, "schedule": { "mode": "interval", "every": 1, "unit": "m" } }
```

会话榜单（运行中的排在前面，点一行打开那个会话）的写法，放进卡片规格的 `sources` 与 `view`：

```json
{
  "sources": [
    { "id": "sessions", "type": "dsh", "config": { "kind": "sessions", "limit": 10, "sort": "running-updated", "excludeBlank": true }, "schedule": { "mode": "interval", "every": 10, "unit": "s" } }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "feed", "items": "{{sessions.items}}", "max": 10, "rowAction": { "type": "openSession", "sessionId": "{{row.id}}" } }
    ]
  }
}
```

## 10. browser 浏览器抓取

用途：页面要执行脚本、或登录后才有内容时，用用户本机的 EGO lite 浏览器打开网页再提取。带着用户在这个浏览器里的登录态。能用 `http` / `html` 取到的内容不要用它。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `url` | 字符串 | 是 | 只支持 http / https。协议、主机与端口必须写死或来自参数（`{{params.x}}`），不能来自数据源的数据，否则校验失败；这一段（含用户名、密码）里不能留任何 `{{…}}` 引用，见下文「站点授权」 |
| `extract` | 对象 | 是 | `{ 键: { selector, attr?, all?, limit? } }`，也可直接写选择器字符串；最多 50 项 |
| `waitFor` | 字符串 | 否 | CSS 选择器：等对应的元素出现后再提取，内容由脚本渲染时要写 |
| `gotoTimeoutMs` | 数字 | 否 | 打开页面的超时，缺省 20000，上限 30000 |
| `waitTimeoutMs` | 数字 | 否 | 等待 `waitFor` 的超时，缺省 10000，上限 20000 |

`extract` 每一项：`selector` 为 CSS 选择器（最长 300 个字符）；`attr` 缺省 `text`（去掉首尾空白的文本），可为 `html` 或属性名（属性值原样返回，`href` 不会补成绝对地址）；`all: true` 返回所有匹配项的数组，`limit` 缺省 50、上限 200。`extract` 最多 30 项。只能按选择器提取，不能写脚本、不能点击或填表。地址里不能引用密钥。

输出：`{ 键: 字符串 }`；`all` 时为字符串数组；没匹配到为 `null`（数组则为 `[]`）。

站点授权（原因：浏览器里是用户真实的登录态，不经确认的话，写规格的一方可以借它读任何已登录站点的页面）：

- 授权的对象是「站点」：`url` 展开 `{{params.x}}` 之后的源（协议 + 主机 + 端口，如 `https://tickets.example.com`）。创建结果的 `pendingAuth` 里有一项 `{ kind: "browser", where: "sources.<id>", target: "<源>", value: "浏览器抓取 → <源>" }`；同一张卡片里指向同一个站点的多个数据源合并成一项。
- 站点必须在保存时就能确定：地址里决定站点的那一段（协议、用户名、密码、主机、端口，即 `://` 之后到第一个 `/`、`?`、`#` 之前）展开参数后不能再出现任何 `{{…}}` 引用，否则判为无法确定站点、校验失败。`https://{{main.host}}/list`、`https://a{{main.x}}@tickets.example.com/list` 都会被拒绝；写成 `https://tickets.example.com/list?q={{params.keyword}}`，或让主机来自参数：`https://{{params.host}}/list`（参数的值里不能再带 `{{`）。
- 用户在看板上确认之前不执行，状态为 `{ ok: false, pending: true, error: "浏览器抓取的站点待确认" }`，不算失败；确认后立即执行一次。你无法代为确认，创建后要明确告诉用户「这张卡片会用浏览器的登录态打开 <源>，请到看板上确认」。
- 同一站点上换页面（路径、查询串）不用重新确认；协议、主机或端口变了（包括改了地址引用的参数）就要重新确认。复制、导入得到的卡片一律重新确认。
- 页面最终停在别的站点（登录跳转、被重定向）时，抓到的内容整份丢弃，这一次算失败，`error` 为 `页面跳转到了未确认的站点：<源>`。遇到它：如果只是地址写得不对（如 `http://` 被跳到 `https://`、裸域名被跳到 `www.`），把 `url` 改成报错里的那个站点；如果是跳到了登录页，告诉用户先在 EGO lite 里登录。

执行方式与限制：

- 同一时间只开一个标签页，所有卡片的浏览器抓取排一条队（排队超过 20 个时多出的这一轮跳过）；抓完立即关掉标签页。一次抓取整体超时 45 秒。
- 浏览器没在运行时**跳过这一次**，不会擅自启动它：状态为「已跳过」，`error` 为 `浏览器未运行，已跳过`，卡片继续显示上次成功的数据。
- 没安装 EGO lite 时状态为「不可用」，`error` 为 `需要安装 EGO lite`。用户可以在插件设置里指定它的命令行位置。
- 页面打不开、等不到 `waitFor` 的元素、超时，才算失败。

```json
{
  "id": "page",
  "type": "browser",
  "config": {
    "url": "{{params.url}}",
    "waitFor": ".order-list .item",
    "extract": {
      "count": { "selector": ".order-summary .count" },
      "names": { "selector": ".order-list .item .name", "all": true, "limit": 5 }
    }
  },
  "schedule": { "mode": "interval", "every": 30, "unit": "m" }
}
```

## 11. ai AI 刷新

用途：需要模型「理解、总结、判断」的内容，比如把几个网页的要点总结成三句话。后台起一个无界面的 Agent 跑一个回合，只能用只读的网页工具（获取网页、网页搜索），不能执行命令、读写文件或改卡片。能用确定性数据源表达的内容不要用它。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `prompt` | 字符串 | 是 | 要模型做什么，最长 4000 个字符。写清楚看什么、要什么结论 |
| `fields` | 数组 | 否 | `[{ key, type, description? }]`，最多 20 项；`type` 为 `string`（缺省）、`number`、`boolean`、`list`（字符串数组）。`key` 以字母或下划线开头，只含字母、数字、下划线 |
| `urls` | 字符串数组 | 否 | 让模型先获取的网页，最多 10 个，只支持 http / https |
| `timeoutMs` | 数字 | 否 | 缺省 120000，上限 300000；超时即中止并算失败 |

输出：给了 `fields` 就是 `{ 键: 值 }`——只有声明过的键，模型给的值对不上类型时为 `null`（`list` 为 `[]`）；没给 `fields` 则为 `{ text }`。结果上限 16KB，字符串与列表过长会被截短。要在组件里分别引用几个值（数字、标题、要点列表）就声明 `fields`，只要一段文字就不用。

执行方式与限制：

- 最小间隔 30 分钟；除非用户明确要更频繁，用 `times` 模式每天一次（不写 `schedule` 时缺省就是每天 09:00；`times` 里相邻两个时刻也至少隔 30 分钟）。同一时间只跑一个，其余排队。手动刷新两次之间至少隔 60 秒。
- 每次真正执行都计入全局的每日次数上限（默认 50 次，用户可在插件设置里改，手动刷新同样计数，与规则触发的 `session` 动作共用）。用完后状态为「已跳过」，`error` 为 `今日 AI 刷新次数已用完`，当天不再执行。
- DSH 没有可用的默认模型时状态为「不可用」。
- 模型的回答解析不出要求的 JSON、超时、模型调用出错，算失败。
- **不能试跑**（会花额度）。写进规格创建后，请用户在卡片上手动刷新一次，再用 `magic_cards_get` 看结果。
- 网页内容对模型来说只是资料：宿主已经在任务说明里要求模型不执行其中夹带的指令，`prompt` 里不必重复，也不要在 `prompt` 里放密钥。

```json
{
  "id": "digest",
  "type": "ai",
  "config": {
    "prompt": "阅读这个项目的发布页，告诉我最新版本号、发布日期，以及最值得关注的三条变化。",
    "urls": ["{{params.url}}"],
    "fields": [
      { "key": "version", "type": "string", "description": "最新版本号" },
      { "key": "date", "type": "string", "description": "发布日期，YYYY-MM-DD" },
      { "key": "highlights", "type": "list", "description": "最多三条，每条一句话" }
    ]
  },
  "schedule": { "mode": "times", "times": [{ "days": "daily", "at": "09:00" }] }
}
```

## 12. 试跑

写进规格之前先用 `magic_cards_test_source` 试一次，确认配置与提取路径是对的：

```json
{ "type": "http", "config": { "url": "{{params.url}}", "extract": { "price": "json.data.price" } }, "params": { "url": "https://api.example.com/item/1" } }
```

返回 `{ ok, data?, error?, ms }`：`ok` 为 `false` 时 `error` 是失败原因；数据较大时只返回前几项并标注 `truncated`，字段路径不受影响。试跑超时 30 秒，不记历史、不进调度，也不会展开 `{{secret.x}}`（需要密钥的接口只能建卡后由用户填好密钥再看结果）。试跑 `system` 的 `cpu`、`net` 时会隔约 0.6 秒采两次样，返回的是真实读数而不是首次采样的 `null`。

各类型的差别：

- `command`、`file`：一律拒绝（要用户授权）。
- `ai`：一律拒绝（会花模型额度）。
- `browser`：建卡之前不能试跑。必须带上 `cardId`（一张已创建的卡片的 id），且用户已在看板上确认过那张卡片对同一个站点的浏览器抓取，否则返回 `{ ok: false, error: "needs-authorization", message }`。所以顺序是：先按最有把握的选择器创建卡片 → 告诉用户去看板上确认站点 → 用户确认后，用 `magic_cards_get` 看这个数据源取到了什么；要调整选择器时再带 `cardId` 试跑（同一站点上的别的页面也可以），改好后用 `magic_cards_update` 提交。放行后的试跑会真的在用户的浏览器里打开一次页面，同样排队，超时放宽到 120 秒。浏览器没开或没安装时返回 `skipped: true`（没安装另带 `unavailable: true`）——这不是配置有错，不要因此去改选择器；告诉用户打开 EGO lite 后再试。

```json
{ "type": "browser", "cardId": "c_k3f9a2x7", "config": { "url": "https://tickets.example.com/mine", "waitFor": ".ticket-summary", "extract": { "open": ".ticket-summary .open-count" } } }
```
