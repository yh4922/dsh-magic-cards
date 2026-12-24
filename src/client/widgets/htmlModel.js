/*
 * @Description: 自定义 HTML 视图的纯函数：组装沙箱文档（srcdoc）、组装发给沙箱的数据、校验沙箱发回的消息、主题变量
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /src/client/widgets/htmlModel.js
 */

/*
 * 安全模型（改这里之前先读完）：
 * 1. 卡片的 html 原样放进沙箱文档，不做任何「清洗」。字符串过滤挡不住 HTML，安全性完全来自下面两样：
 *    - iframe 的 sandbox 属性只有 allow-scripts：没有 allow-same-origin，文档是不透明来源，
 *      拿不到 DSH 页面的 DOM、存储和登录凭据，发往宿主接口的请求也会被宿主拒绝；也不能弹窗、提交表单、导航顶层页面。
 *    - 文档 <head> 的第一项是 CSP：除了内联脚本、内联样式和 data: / blob: 资源，什么都不许加载或连接。
 * 2. 沙箱套了两层。CSP 管不住「文档把自己导航到外部地址」（<a> 点击、location.href、meta refresh 都算），
 *    单层沙箱里的内容可以把数据拼在地址里带出去。所以外层 iframe 只放我们自己的中转脚本，卡片内容放在内层 iframe：
 *    内层的导航要过外层文档的 frame-src 'none'，会被拦下。
 * 3. 仍然堵不住的旁路（浏览器没有给页面留开关）：WebRTC 的 STUN / TURN 请求、<link rel="preconnect"> 一类的资源提示。
 *    引导脚本删掉 RTCPeerConnection 只是挡住误用，不是安全边界。别把这个沙箱当成「绝对不能联网」来设计功能。
 */

/** 两层 iframe 的 sandbox 属性值：只有这一个令牌 */
export const SANDBOX = 'allow-scripts'

/** 两层文档共用的内容安全策略 */
export const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"

/** 同一张卡片的数据最多隔这么久往沙箱里发一次 */
export const PUSH_INTERVAL_MS = 1000

/** 沙箱里可用的主题变量（--mcx-<名字>）：前景、背景、次要文字、边框、强调色、卡片主题色与六个数据色 */
export const THEME_KEYS = Object.freeze(['fg', 'bg', 'sub', 'line', 'accent', 'k', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6'])

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
/** 主题值来自看板的计算样式，要写进 <style>：只接受颜色写法里会出现的字符，其余的不要 */
const COLOR_VALUE_RE = /^[\w\s#%.,()/+-]{1,160}$/
const META = `<meta http-equiv="Content-Security-Policy" content="${CSP}"><meta charset="utf-8">`
const BASE_CSS = '*{box-sizing:border-box}html,body{height:100%}body{margin:0;overflow:hidden;background:transparent;color:var(--mcx-fg,#0f1115);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}a{color:var(--mcx-accent,#4176e6)}'

/*
 * 内层的引导脚本：接收数据放到 window.mcx 并派发 mcx:data 事件；主题变了就改根节点上的变量。
 * 只认上一层（外层中转）发来的消息。就绪通知等文档解析完再发，卡片自己的脚本这时已经挂好监听。
 */
const BOOT = "(function(){var w=window,d=document;try{delete w.RTCPeerConnection;delete w.webkitRTCPeerConnection}catch(e){}w.mcx={data:{},params:{},history:{},theme:{}};w.addEventListener('message',function(e){var m=e.data;if(e.source!==w.parent||!m||m.type!=='mcx:data')return;var t=m.theme||{},s=d.documentElement.style,v=t.vars||{};s.colorScheme=t.dark?'dark':'light';for(var k in v)s.setProperty('--mcx-'+k,v[k]);w.mcx={data:m.data||{},params:m.params||{},history:m.history||{},theme:t};w.dispatchEvent(new CustomEvent('mcx:data',{detail:w.mcx}))});function r(){w.parent.postMessage({type:'mcx:ready'},'*')}if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',r);else r()})()"

/*
 * 外层的中转脚本：父页面来的数据转给内层，内层来的就绪 / 尺寸通知转给父页面（只带类型和一个数字，不透传内容）。
 */
const RELAY = "(function(){var w=window,f=document.getElementById('f');w.addEventListener('message',function(e){var m=e.data;if(!m||typeof m.type!=='string')return;if(e.source===w.parent){if(m.type==='mcx:data'){document.documentElement.style.colorScheme=m.theme&&m.theme.dark?'dark':'light';f.contentWindow.postMessage(m,'*')}}else if(e.source===f.contentWindow&&(m.type==='mcx:ready'||m.type==='mcx:resize'))w.parent.postMessage({type:m.type,height:+m.height||0},'*')})})()"

/**
 * 整理主题：只留认识的变量名和看起来像颜色的值
 * @param {{ dark?: unknown, vars?: Record<string, unknown> } | null | undefined} raw
 * @returns {{ dark: boolean, vars: Record<string, string> }}
 */
export function makeTheme (raw) {
  const vars = {}
  const source = isObject(raw?.vars) ? raw.vars : {}
  for (const key of THEME_KEYS) {
    const value = typeof source[key] === 'string' ? source[key].trim() : ''
    if (value && COLOR_VALUE_RE.test(value)) vars[key] = value
  }
  return { dark: raw?.dark === true, vars }
}

/**
 * 主题写成样式表里的一条规则
 * @param {ReturnType<typeof makeTheme>} theme
 * @returns {string}
 */
function themeCss (theme) {
  const safe = makeTheme(theme)
  return `:root{color-scheme:${safe.dark ? 'dark' : 'light'};${Object.keys(safe.vars).map(key => `--mcx-${key}:${safe.vars[key]}`).join(';')}}`
}

/** 放进双引号属性值里要转义的只有这两个字符；浏览器解析时原样还原，不是清洗 */
const escapeAttr = text => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

/**
 * 内层文档：固定的外壳（CSP、主题变量、基础排版、引导脚本）后面原样接上卡片的 html
 * @param {unknown} html 卡片规格里的 view.html
 * @param {ReturnType<typeof makeTheme>} [theme]
 * @returns {string}
 */
export function buildInnerDoc (html, theme) {
  return `<!doctype html><html><head>${META}<style>${themeCss(theme)}${BASE_CSS}</style><script>${BOOT}</script></head><body>${typeof html === 'string' ? html : ''}`
}

/**
 * 交给 iframe srcdoc 的外层文档：同样的 CSP，里面只有内层 iframe 和中转脚本
 * @param {unknown} html 卡片规格里的 view.html
 * @param {ReturnType<typeof makeTheme>} [theme]
 * @returns {string}
 */
export function buildSrcdoc (html, theme) {
  const scheme = makeTheme(theme).dark ? 'dark' : 'light'
  return `<!doctype html><html><head>${META}<style>:root{color-scheme:${scheme}}html,body{height:100%;margin:0;overflow:hidden;background:transparent}iframe{display:block;width:100%;height:100%;border:0}</style></head><body><iframe id="f" sandbox="${SANDBOX}" srcdoc="${escapeAttr(buildInnerDoc(html, theme))}"></iframe><script>${RELAY}</script></body></html>`
}

/**
 * 发给沙箱的数据：只有这张卡片自己的数据、参数和历史。密钥参数不带（规格里本来也只有占位，这里再挡一层）
 * @param {any} card
 * @param {any} runtime
 * @param {ReturnType<typeof makeTheme>} [theme]
 * @returns {{ type: 'mcx:data', data: object, params: object, history: object, theme: ReturnType<typeof makeTheme> }}
 */
export function buildMessage (card, runtime, theme) {
  const values = isObject(card?.params?.values) ? card.params.values : {}
  const schema = Array.isArray(card?.params?.schema) ? card.params.schema : []
  const secrets = new Set(schema.filter(def => isObject(def) && def.type === 'secret').map(def => def.key))
  const params = {}
  for (const key of Object.keys(values)) if (!secrets.has(key)) params[key] = values[key]
  return {
    type: 'mcx:data',
    data: isObject(runtime?.data) ? runtime.data : {},
    params,
    history: isObject(runtime?.history) ? runtime.history : {},
    theme: makeTheme(theme)
  }
}

/**
 * 校验一条 message 事件是不是这个沙箱发来的、形状是不是认识的。沙箱里的内容不可信：
 * 来源不是这个 iframe 的窗口、类型不在白名单里的一律丢弃，认识的也只取类型和一个数字
 * @param {{ source?: unknown, data?: unknown } | null | undefined} event
 * @param {unknown} frameWindow 这个 iframe 的 contentWindow
 * @returns {{ type: 'ready' } | { type: 'resize', height: number } | null}
 */
export function frameMessage (event, frameWindow) {
  if (!frameWindow || !event || event.source !== frameWindow) return null
  const data = event.data
  if (!isObject(data)) return null
  if (data.type === 'mcx:ready') return { type: 'ready' }
  if (data.type === 'mcx:resize') {
    const height = typeof data.height === 'number' && Number.isFinite(data.height) && data.height > 0 ? Math.min(Math.round(data.height), 10000) : 0
    return { type: 'resize', height }
  }
  return null
}

/**
 * 距离下一次可以往沙箱里发数据还要等多久
 * @param {number} last 上次发送的时刻，没发过是 0
 * @param {number} now
 * @returns {number} 毫秒，0 表示现在就能发
 */
export function pushDelay (last, now) {
  return Math.max(0, Math.min(PUSH_INTERVAL_MS, last + PUSH_INTERVAL_MS - now))
}
