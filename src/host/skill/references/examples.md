# 完整示例

下面每个 JSON 都是可以直接交给 `magic_cards_create` 的卡片规格（`{ "card": … }` 里的 `card`）。地址都是占位的，照抄前换成真实地址并先试跑。

## 系统监控：CPU 与内存，带历史曲线

`history` 让宿主把数值记成趋势，图表用 `{ "from": "数据源id.字段" }` 读取。

```json
{
  "title": "CPU 与内存",
  "icon": "cpu",
  "tags": ["监控"],
  "color": "c1",
  "layout": { "w": 3, "h": 3 },
  "sources": [
    {
      "id": "sys",
      "type": "system",
      "config": { "metrics": ["cpu", "mem"] },
      "schedule": { "mode": "interval", "every": 2, "unit": "s" },
      "history": { "fields": ["cpu", "mem.percent"], "max": 120 }
    }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "metric", "value": "{{sys.cpu}}", "unit": "%", "aside": "内存 {{sys.mem.percent}}%" },
      {
        "type": "line",
        "series": [
          { "from": "sys.cpu", "label": "CPU" },
          { "from": "sys.mem.percent", "label": "内存", "color": "c5" }
        ],
        "area": true
      },
      { "type": "caption", "text": "每 2 秒 · 保留最近 120 个点" }
    ]
  }
}
```

## 接口监控：价格变化与低价告警，令牌走密钥参数

令牌声明成 `secret` 参数，请求头里只写 `{{secret.token}}`。三条规则分别演示内容变化、阈值比较（阈值取自参数）和连续失败。

```json
{
  "title": "显示器到手价",
  "icon": "api",
  "tags": ["监控"],
  "color": "c3",
  "layout": { "w": 3, "h": 3 },
  "params": {
    "schema": [
      { "key": "itemId", "label": "商品编号", "type": "text" },
      { "key": "limit", "label": "低于多少提醒", "type": "number" },
      { "key": "token", "label": "比价接口令牌", "type": "secret" }
    ],
    "values": { "itemId": "100012345", "limit": 3000 }
  },
  "sources": [
    {
      "id": "main",
      "type": "http",
      "config": {
        "url": "https://api.example.com/v1/price?id={{params.itemId}}",
        "headers": { "authorization": "Bearer {{secret.token}}" },
        "extract": { "price": "json.data.price", "name": "json.data.title" }
      },
      "schedule": { "mode": "interval", "every": 30, "unit": "m" },
      "history": { "field": "price", "max": 500 }
    }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "metric", "prefix": "¥", "value": "{{main.price}}" },
      { "type": "line", "series": [{ "from": "main.price" }], "step": true, "grid": true, "area": true },
      { "type": "caption", "text": "{{main.name}} · 每 30 分钟" }
    ]
  },
  "rules": [
    {
      "id": "changed",
      "when": { "changed": "main.price" },
      "actions": [{ "type": "notify", "title": "价格变了", "body": "现在是 ¥{{main.price}}" }],
      "cooldownMin": 60
    },
    {
      "id": "low",
      "when": { "field": "main.price", "op": "lt", "value": "{{params.limit}}" },
      "actions": [{ "type": "notify", "title": "到心理价位了", "body": "¥{{main.price}}，低于 ¥{{params.limit}}" }],
      "cooldownMin": 720
    },
    {
      "id": "down",
      "when": { "failures": { "source": "main", "count": 3 } },
      "actions": [{ "type": "notify", "title": "价格接口连续失败", "body": "已连续 3 次取不到数据" }],
      "cooldownMin": 180
    }
  ]
}
```

## 网页监控：页面上某处文字变化时提醒，点击打开页面

静态网页用 `html` 数据源按 CSS 选择器提取；地址做成参数，点击动作复用同一个参数。

```json
{
  "title": "最新发布版本",
  "icon": "globe",
  "tags": ["监控"],
  "color": "c2",
  "layout": { "w": 3, "h": 2 },
  "params": {
    "schema": [{ "key": "url", "label": "页面地址", "type": "url" }],
    "values": { "url": "https://example.com/releases" }
  },
  "sources": [
    {
      "id": "page",
      "type": "html",
      "config": {
        "url": "{{params.url}}",
        "extract": {
          "version": { "selector": ".release .version" },
          "date": { "selector": ".release time" }
        }
      },
      "schedule": { "mode": "interval", "every": 1, "unit": "h" }
    }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "metric", "value": "{{page.version}}", "size": "md" },
      { "type": "spacer" },
      { "type": "caption", "text": "发布于 {{page.date}} · 每小时检查" }
    ]
  },
  "onClick": { "type": "link", "url": "{{params.url}}" },
  "rules": [
    {
      "when": { "changed": "page.version" },
      "actions": [{ "type": "notify", "title": "有新版本", "body": "{{page.version}}" }],
      "cooldownMin": 0
    }
  ]
}
```

## 订阅源：RSS 条目列表

`rss` 数据源的 `items` 可以原样交给 `feed` 组件。

```json
{
  "title": "前端周刊",
  "icon": "rss",
  "tags": ["资讯"],
  "layout": { "w": 3, "h": 3 },
  "params": {
    "schema": [{ "key": "feed", "label": "订阅地址", "type": "url" }],
    "values": { "feed": "https://blog.example.com/feed.xml" }
  },
  "sources": [
    {
      "id": "feed",
      "type": "rss",
      "config": { "url": "{{params.feed}}", "limit": 6 },
      "schedule": { "mode": "interval", "every": 30, "unit": "m" }
    }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "feed", "items": "{{feed.items}}", "max": 5 },
      { "type": "caption", "text": "{{feed.title}} · 每 30 分钟" }
    ]
  }
}
```

## 倒计时：不需要数据源

目标时刻做成参数，用户以后可以自己改。时间写带时区的 ISO 字符串。

```json
{
  "title": "元旦发版",
  "showTitle": false,
  "icon": "timer",
  "skin": "solid",
  "color": "c1",
  "layout": { "w": 3, "h": 2 },
  "params": {
    "schema": [
      { "key": "name", "label": "事件名称", "type": "text" },
      { "key": "target", "label": "目标时刻", "type": "text" }
    ],
    "values": { "name": "元旦发版", "target": "2027-01-01T00:00:00+08:00" }
  },
  "view": {
    "type": "stack",
    "children": [
      { "type": "clock", "mode": "countdown", "target": "{{params.target}}", "caption": "距{{params.name}}" }
    ]
  }
}
```

## 便签：固定文字

正文放在 `static` 数据源里，`text` 组件支持加粗、行内代码、链接和列表。

```json
{
  "title": "本周待办",
  "icon": "note",
  "tags": ["工作"],
  "skin": "tint",
  "color": "c3",
  "layout": { "w": 3, "h": 2 },
  "sources": [
    {
      "id": "note",
      "type": "static",
      "config": { "value": { "text": "**周三** 评审设计稿\n**周五** 交周报\n有空时整理 `ops/handover.md`" } }
    }
  ],
  "view": {
    "type": "stack",
    "children": [{ "type": "text", "list": true, "text": "{{note.text}}" }]
  }
}
```

## 本机命令：需要用户授权

`command` 数据源建好后不会立刻执行：创建结果的 `pendingAuth` 会列出这条命令，要告诉用户去看板上确认。

```json
{
  "title": "仓库提交数",
  "icon": "term",
  "tags": ["工作"],
  "layout": { "w": 3, "h": 2 },
  "params": {
    "schema": [{ "key": "repo", "label": "仓库目录", "type": "text" }],
    "values": { "repo": "D:/Project/demo" }
  },
  "sources": [
    {
      "id": "git",
      "type": "command",
      "config": { "command": "git rev-list --count HEAD", "cwd": "{{params.repo}}", "as": "text" },
      "schedule": { "mode": "interval", "every": 10, "unit": "m" }
    }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "metric", "value": "{{git.text}}", "unit": "次提交" },
      { "type": "spacer" },
      { "type": "caption", "text": "{{params.repo}} · 每 10 分钟" }
    ]
  }
}
```

## 相册：轮播一个本机目录里的图片，需要用户授权

`file` 数据源的 `images` 模式列出目录里的图片，`items` 原样交给 `image` 组件轮播。目录要用户在看板上授权后才会读取，创建后要告诉用户去确认。图片外观配合关掉标题栏，图片铺满整张卡片。

```json
{
  "title": "家庭相册",
  "showTitle": false,
  "skin": "image",
  "tags": ["生活"],
  "layout": { "w": 4, "h": 4 },
  "params": {
    "schema": [{ "key": "dir", "label": "图片目录", "type": "text" }],
    "values": { "dir": "D:/Pictures/family" }
  },
  "sources": [
    {
      "id": "pics",
      "type": "file",
      "config": { "path": "{{params.dir}}", "mode": "images", "limit": 30, "order": "random" },
      "schedule": { "mode": "interval", "every": 1, "unit": "h" }
    }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "image", "items": "{{pics.items}}", "interval": 10, "caption": "家庭相册" }
    ]
  }
}
```

## 相册 + 弹窗：点卡片打开大图

卡片上是裁切铺满的小图，点一下打开一个大尺寸弹窗，弹窗里用同一份数据（`{{pics.items}}`）轮播完整的图片（`fit` 为 `contain`）。弹窗写在 `popups` 里，用 `popup` 动作打开；这里把它放在卡片的 `onClick` 上，也可以放在某个组件的 `action` 上。目录同样要用户授权。

```json
{
  "title": "旅行相册",
  "showTitle": false,
  "skin": "image",
  "tags": ["生活"],
  "layout": { "w": 3, "h": 3 },
  "params": {
    "schema": [{ "key": "dir", "label": "图片目录", "type": "text" }],
    "values": { "dir": "D:/Pictures/travel" }
  },
  "sources": [
    {
      "id": "pics",
      "type": "file",
      "config": { "path": "{{params.dir}}", "mode": "images", "limit": 60, "order": "mtime" },
      "schedule": { "mode": "interval", "every": 1, "unit": "h" }
    }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "image", "items": "{{pics.items}}", "interval": 8, "caption": "旅行相册", "sub": "点击看大图" }
    ]
  },
  "popups": [
    {
      "id": "big",
      "title": "旅行相册 · 共 {{pics.total}} 张",
      "size": "lg",
      "view": {
        "type": "stack",
        "children": [
          { "type": "image", "items": "{{pics.items}}", "fit": "contain", "interval": 6 }
        ]
      }
    }
  ],
  "onClick": { "type": "popup", "popup": "big" }
}
```

## 浏览器抓取：登录后才看得到的页面

页面要登录或执行脚本才有内容、`html` 数据源取不到时，用 `browser`：它在用户本机的 EGO lite 浏览器里打开页面，带着用户的登录态。`waitFor` 等内容渲染出来再提取。正因为带着登录态，站点要用户确认：创建结果的 `pendingAuth` 里会有一项 `浏览器抓取 → https://tickets.example.com`，要告诉用户去看板上确认，确认之前不抓取、也不能试跑。浏览器没开时这一次会跳过，卡片继续显示上次的数据，这一点也要告诉用户。

```json
{
  "title": "待处理工单",
  "icon": "globe",
  "tags": ["工作"],
  "color": "c3",
  "layout": { "w": 3, "h": 2 },
  "params": {
    "schema": [{ "key": "url", "label": "工单页面地址", "type": "url" }],
    "values": { "url": "https://tickets.example.com/mine" }
  },
  "sources": [
    {
      "id": "page",
      "type": "browser",
      "config": {
        "url": "{{params.url}}",
        "waitFor": ".ticket-summary",
        "extract": {
          "open": { "selector": ".ticket-summary .open-count" },
          "latest": { "selector": ".ticket-list .ticket:first-child .title" }
        }
      },
      "schedule": { "mode": "interval", "every": 15, "unit": "m" }
    }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "metric", "value": "{{page.open}}", "unit": "个待处理" },
      { "type": "spacer" },
      { "type": "caption", "text": "最新：{{page.latest}}" }
    ]
  },
  "onClick": { "type": "link", "url": "{{params.url}}" }
}
```

## 自定义页面：带刷新图标的汇率卡片

内置组件拼不出想要的版式时才用 `html` 视图：它要用户在看板上确认一次才会显示。数据从 `window.mcx.data` 读，监听 `mcx:data` 重画。右上角的刷新图标只加了一个属性 `data-mcx-action="refresh"`，不用写脚本；页面里能触发的只有 `refresh`、`detail`、`popup:<弹窗 id>`、`close` 这四个。它们只在用户刚点过（或用键盘操作过）这张卡片的页面后的几秒内生效，不能用定时器或在页面加载时自动调用；要支持键盘，就像这里一样用原生的 `<button>`（焦点在 `<div tabindex="0">` 上按回车不会触发）。点到页面的空白处时执行卡片的 `onClick`（这里是缺省的打开详情）。

```json
{
  "title": "美元兑人民币",
  "icon": "api",
  "tags": ["资讯"],
  "color": "c2",
  "layout": { "w": 3, "h": 2 },
  "params": {
    "schema": [{ "key": "base", "label": "基准货币", "type": "text" }],
    "values": { "base": "USD" }
  },
  "sources": [
    {
      "id": "fx",
      "type": "http",
      "config": {
        "url": "https://api.example.com/v1/rates?base={{params.base}}",
        "extract": { "rate": "json.rates.CNY", "date": "json.date" }
      },
      "schedule": { "mode": "interval", "every": 1, "unit": "h" }
    }
  ],
  "view": {
    "type": "html",
    "html": "<style>.w{display:flex;flex-direction:column;justify-content:center;height:100%}.v{font-size:14vw;font-weight:600;line-height:1.1;color:var(--mcx-k)}.s{margin-top:4px;font-size:12px;color:var(--mcx-sub)}.f{position:absolute;top:0;right:0;border:0;background:none;padding:2px;color:var(--mcx-sub);cursor:pointer}.f:hover{color:var(--mcx-accent)}</style><div class=\"w\"><div class=\"v\" id=\"v\">–</div><div class=\"s\" id=\"s\"></div></div><button class=\"f\" data-mcx-action=\"refresh\" title=\"刷新\" aria-label=\"刷新\"><svg width=\"14\" height=\"14\" viewBox=\"0 0 24 24\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M21 12a9 9 0 1 1-3-6.7\"/><path d=\"M21 4v5h-5\"/></svg></button><script>function draw(){var d=(window.mcx&&window.mcx.data&&window.mcx.data.fx)||{};var n=Number(d.rate);document.getElementById('v').textContent=d.rate==null||isNaN(n)?'–':n.toFixed(4);document.getElementById('s').textContent=d.date?'更新于 '+d.date:''}window.addEventListener('mcx:data',draw);draw()</script>"
  }
}
```

## AI 摘要：每天让模型总结一次

内容需要模型阅读、归纳时才用 `ai` 数据源。它每次执行都消耗模型额度并计入每日次数上限，所以用 `times` 模式每天一次；不能试跑，创建后请用户在卡片上手动刷新一次来验证。`fields` 声明要哪些值，组件里就能分别引用。

```json
{
  "title": "发布动态摘要",
  "icon": "spark",
  "tags": ["资讯"],
  "skin": "tint",
  "color": "c5",
  "layout": { "w": 4, "h": 3 },
  "params": {
    "schema": [{ "key": "url", "label": "要总结的页面", "type": "url" }],
    "values": { "url": "https://example.com/releases" }
  },
  "sources": [
    {
      "id": "digest",
      "type": "ai",
      "config": {
        "prompt": "阅读这个项目的发布页，告诉我最新版本号，并用不超过三句话概括最近一次发布里最值得关注的变化。",
        "urls": ["{{params.url}}"],
        "fields": [
          { "key": "version", "type": "string", "description": "最新版本号" },
          { "key": "summary", "type": "string", "description": "不超过三句话的概括" }
        ]
      },
      "schedule": { "mode": "times", "times": [{ "days": "daily", "at": "09:00" }] }
    }
  ],
  "view": {
    "type": "stack",
    "children": [
      { "type": "metric", "value": "{{digest.version}}", "size": "md" },
      { "type": "text", "text": "{{digest.summary}}" },
      { "type": "spacer" },
      { "type": "caption", "text": "AI 每天 09:00 总结一次" }
    ]
  },
  "onClick": { "type": "link", "url": "{{params.url}}" }
}
```
