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
- `config`：见下文各类型。其中的 `{{params.x}}` 在执行前由宿主展开；`{{secret.x}}` 引用 `secret` 类型的参数，真实值由用户在卡片设置里填写。
- `schedule`：`interval`（`every` + `unit`：`s` / `m` / `h`）、`times`（`[{ days: 'daily' | [1..7], at: 'HH:mm' }]`）、`manual`。任何模式下，卡片建好后都会先取一次数据。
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
| `browser` | 5 分钟 | 尚未提供 |
| `ai` | 30 分钟 | 尚未提供 |

### 运行状态

每个数据源有一条状态，随卡片的 `runtime.status[数据源id]` 返回：

| 情况 | 形态 |
|---|---|
| 成功 | `{ ok: true, at, ms }`（`static` 没有 `ms`） |
| 失败 | `{ ok: false, at, error, failures, okAt? }`，`failures` 为连续失败次数；数据保留上一次成功的结果 |
| 待授权 | `{ ok: false, pending: true, error: '待授权' }`，不执行 |
| 缺密钥 | `{ ok: false, error: '密钥「参数key」未设置' }`，不执行；用户填好后立即重跑 |

连续失败时下一次间隔按 2 倍、4 倍、8 倍放大，最多 10 倍且不超过 1 小时（自身间隔更长的按自身间隔）。

### 需要授权的类型

`command` 与 `file` 属于敏感能力：用户确认前不执行，卡片显示「待授权」；用户在看板上授权后立即执行一次，之后按定时执行。试跑工具对这两类一律拒绝，写进规格后要告诉用户去看板上确认。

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

当前平台取不到的指标值为 `null`，不报错。`net` 与 `procs` 在 Windows 上要起系统工具（`netstat -e` 约 30 毫秒，`tasklist` 约 0.7 秒），不需要就不要列。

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

用途：抓取不需要执行脚本的网页，按 CSS 选择器提取。需要执行脚本才有内容的页面用不了这个类型（留给之后的 `browser`）。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `url` | 字符串 | 是 | 只支持 http / https |
| `headers` | 对象 | 否 | 请求头 |
| `timeoutMs` | 数字 | 否 | 缺省 15000，上限 30000 |
| `extract` | 对象 | 是 | `{ 键: { selector, attr?, all?, limit? } }`，也可直接写选择器字符串 |

`extract` 每一项：`selector` 为 CSS 选择器；`attr` 缺省 `text`（合并多余空白后的文本），可为 `html` 或属性名（`href`、`src` 会补成绝对地址）；`all: true` 返回所有匹配项的数组，`limit` 缺省 50、上限 200。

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

用途：读取日志尾部、文本、JSON、CSV。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `path` | 字符串 | 是 | 绝对路径，可用 `~` 表示用户目录 |
| `mode` | `tail` / `text` / `json` / `csv` | 否 | 缺省 `text` |
| `lines` | 数字 | 否 | `tail`：取最后几行，缺省 20，上限 500；`csv`：最多返回几行，缺省 200，上限 1000 |
| `maxBytes` | 数字 | 否 | 最多读取的字节数，缺省与上限均为 262144 |

输出：

| 模式 | 形态 |
|---|---|
| `tail` | `{ lines: [字符串], text, size, mtime }` |
| `text` | `{ text, size, mtime, truncated }` |
| `json` | 解析后的 JSON 值本身（用 `{{id.字段}}` 直接取） |
| `csv` | `{ columns, rows: [{ 列名: 值 }], count, truncated }`，第一行当表头，值都是字符串 |

`json` / `csv` 模式下文件超过 `maxBytes` 会报错（截断后无法解析）。文件按 UTF-8 读取。

```json
{ "id": "log", "type": "file", "config": { "path": "D:/logs/app.log", "mode": "tail", "lines": 10 }, "schedule": { "mode": "interval", "every": 30, "unit": "s" } }
```

## 8. command 本机命令（需授权）

用途：执行命令或脚本，把标准输出作为数据。

| 配置 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `command` | 字符串 | 是 | 完整的命令行，交给系统 shell 解释（Windows 为 `cmd`，其他系统为 `sh`） |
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

输出（时间均为 ISO 串，取不到的字段为 `null`）：

| `kind` | 形态 |
|---|---|
| `schedules` | `{ items: [{ id, title, kind, status, scheduledAt, lastDeliveredAt, running }], total, active, paused, ended, running }`，按下次执行时间从近到远 |
| `workspaces` | `{ items: [{ id, title, path, createdAt, updatedAt, sessions }], total }`，按最近更新 |
| `sessions` | `{ items: [{ id, title, cwd, updatedAt, running, blank, origin }], total, running, blank }`，不含子代理会话，按最近更新 |
| `plugins` | `{ plugins: [{ id, name, version, enabled }], bundles: [...], pluginCount, bundleCount, enabled }` |

```json
{ "id": "tasks", "type": "dsh", "config": { "kind": "schedules", "limit": 5 }, "schedule": { "mode": "interval", "every": 1, "unit": "m" } }
```

## 10. browser 与 ai（尚未提供）

两种类型已登记，规格校验能通过，但执行时一律失败，错误为「该数据源将在后续版本提供」。建卡时不要使用：需要执行脚本才有内容的网页、需要 AI 定时总结的内容，目前都做不了，要如实告诉用户。

## 11. 试跑

写进规格之前先用 `magic_cards_test_source` 试一次，确认配置与提取路径是对的：

```json
{ "type": "http", "config": { "url": "{{params.url}}", "extract": { "price": "json.data.price" } }, "params": { "url": "https://api.example.com/item/1" } }
```

返回 `{ ok, data?, error?, ms }`：`ok` 为 `false` 时 `error` 是失败原因；数据较大时只返回前几项并标注 `truncated`，字段路径不受影响。试跑超时 30 秒，不记历史、不进调度，也不会展开 `{{secret.x}}`（需要密钥的接口只能建卡后由用户填好密钥再看结果）。试跑 `system` 的 `cpu`、`net` 时会隔约 0.6 秒采两次样，返回的是真实读数而不是首次采样的 `null`。
