/*
 * @Description: 自定义 HTML 视图的纯函数：组装沙箱文档（srcdoc，含点击通道的引导与中转脚本）、组装发给沙箱的数据、校验沙箱发回的消息（就绪 / 尺寸 / 动作请求的白名单、用户手势与限流）、主题变量
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /src/client/widgets/htmlModel.js
 */
import { POPUP_ID_RE } from '../../shared/spec.js'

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
 * 4. 点击通道（mcx:act）。iframe 会吃掉指针事件，沙箱里的点击要靠消息告诉父页面：内层 → 外层中转 → 父页面。
 *    沙箱里的脚本随时可以自己发这种消息，所以有两条限制。
 *    其一，要有真实的用户手势：外层中转与父页面各查一次 navigator.userActivation.isActive（浏览器维护，脚本伪造不了）。
 *    用户在内层沙箱里点击或按键时，激活状态会传给所有祖先框架，所以外层中转看得到；用户点在父页面别处并不会激活外层 iframe。
 *    因此中转这一层能判断「用户最近确实操作过这张卡片的页面」，没有手势的请求（定时器、页面加载时自动调用）到不了父页面。
 *    但这只说明「最近有过手势」：激活状态会保持几秒，窗口之内页面脚本仍然可以自己发消息，
 *    谁也分辨不了某一条具体的消息是不是那次点击发的。
 *    其二，正因为如此，这条通道只能表达五个动词（refresh / detail / popup / close / click），而且永远不放开：
 *    父页面据此最多做三件不出本机、不带出数据的事：刷新这张卡片、打开它的详情、
 *    打开或关闭它自己的弹窗。link、session、notify、webhook、email、command 永远不经这条通道触发：
 *    一旦允许，AI 写的页面就能搭着用户的一次点击把数据带出去或执行命令。执行规则见 board/model.js 的 sandboxPlan。
 *    三处各校验一遍：内层只在点击委托与 mcx.* 方法里发；
 *    外层只转发来自内层窗口、形状合法、且这个框架里有用户手势的消息，并重新组装（不透传多余字段）；
 *    父页面只认外层 iframe 的 contentWindow 发来的消息，再过一遍白名单（frameAct）、用户手势（gestureActive）与限流（actGate）。
 */

/** 两层 iframe 的 sandbox 属性值：只有这一个令牌 */
export const SANDBOX = 'allow-scripts'

/** 两层文档共用的内容安全策略 */
export const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"

/** 同一张卡片的数据最多隔这么久往沙箱里发一次 */
export const PUSH_INTERVAL_MS = 1000

/** 沙箱能通过点击通道表达的全部动词。这里没有、也永远不该有 link / session / notify / webhook / email / command */
export const ACT_VERBS = Object.freeze(['refresh', 'detail', 'popup', 'close', 'click'])

/** 同一个沙箱两次动作之间至少隔这么久，更密的丢弃：沙箱里的脚本可以无限快地发消息，父页面不能跟着空转 */
export const ACT_MIN_GAP_MS = 400

/** 沙箱里可用的主题变量（--mcx-<名字>）：前景、背景、次要文字、边框、强调色、卡片主题色与六个数据色 */
export const THEME_KEYS = Object.freeze(['fg', 'bg', 'sub', 'line', 'accent', 'k', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6'])

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
/** 主题值来自看板的计算样式，要写进 <style>：只接受颜色写法里会出现的字符，其余的不要 */
const COLOR_VALUE_RE = /^[\w\s#%.,()/+-]{1,160}$/
const META = `<meta http-equiv="Content-Security-Policy" content="${CSP}"><meta charset="utf-8">`
const BASE_CSS = '*{box-sizing:border-box}html,body{height:100%}body{margin:0;overflow:hidden;background:transparent;color:var(--mcx-fg,#0f1115);font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}a{color:var(--mcx-accent,#4176e6)}[data-mcx-action]{cursor:pointer}'
/** 引导与中转脚本里用的弹窗 id 写法：与 shared/spec.js 的 POPUP_ID_RE 是同一条（测试里有对照） */
const ID_RE_SOURCE = POPUP_ID_RE.source

/*
 * 内层的引导脚本：接收数据放到 window.mcx 并派发 mcx:data 事件；主题变了就改根节点上的变量。
 * 只认上一层（外层中转）发来的消息。就绪通知等文档解析完再发，卡片自己的脚本这时已经挂好监听。
 *
 * 点击通道：
 * - mcx.refresh() / mcx.detail() / mcx.popup(id) / mcx.close() 挂在 mcx 的原型上（Object.keys(mcx) 仍只有四个数据字段）；
 * - 文档上的点击委托：点到带 data-mcx-action 的元素（refresh / detail / popup:<id> / close）就发对应的动词；
 *   点到没标记的地方，事件已被 preventDefault 或落在原生交互元素里就什么都不发，否则发一个 click（由父页面决定算不算点击卡片）。
 *   判断放到这次事件派发完之后（setTimeout 0）：卡片自己的监听不管挂在哪一层、先后如何，它的 preventDefault 都算数。
 * 这里的检查只是让规矩的页面少发无用的消息，不是安全边界：页面脚本可以绕过它直接向上一层发消息，真正的限制在外层中转（用户手势）与父页面。
 */
const BOOT = "(function(){var w=window,d=document;try{delete w.RTCPeerConnection;delete w.webkitRTCPeerConnection}catch(e){}" +
  `var R=/${ID_RE_SOURCE}/;` +
  "function act(v,i){var o={type:'mcx:act',verb:v};if(v==='popup'){if(typeof i!=='string'||!R.test(i))return;o.id=i}try{w.parent.postMessage(o,'*')}catch(e){}}" +
  "var P={refresh:function(){act('refresh')},detail:function(){act('detail')},popup:function(i){act('popup',i)},close:function(){act('close')}};" +
  "function mk(a,p,h,t){var x=Object.create(P);x.data=a||{};x.params=p||{};x.history=h||{};x.theme=t||{};return x}" +
  "w.mcx=mk();" +
  "w.addEventListener('message',function(e){var m=e.data;if(e.source!==w.parent||!m||m.type!=='mcx:data')return;var t=m.theme||{},s=d.documentElement.style,v=t.vars||{};s.colorScheme=t.dark?'dark':'light';for(var k in v)s.setProperty('--mcx-'+k,v[k]);w.mcx=mk(m.data,m.params,m.history,t);w.dispatchEvent(new CustomEvent('mcx:data',{detail:w.mcx}))});" +
  "w.addEventListener('click',function(e){var g=e.target;if(!g||!g.closest)return;var el=g.closest('[data-mcx-action]');if(el){var a=String(el.getAttribute('data-mcx-action')||'');if(a==='refresh'||a==='detail'||a==='close')act(a);else if(a.slice(0,6)==='popup:')act('popup',a.slice(6));return}setTimeout(function(){if(e.defaultPrevented||g.closest('a,button,input,select,textarea,label,summary,[contenteditable]'))return;act('click')},0)});" +
  "function r(){w.parent.postMessage({type:'mcx:ready'},'*')}if(d.readyState==='loading')d.addEventListener('DOMContentLoaded',r);else r()})()"

/*
 * 外层的中转脚本：父页面来的数据转给内层，内层来的就绪 / 尺寸通知转给父页面（只带类型和一个数字，不透传内容）。
 * 内层来的动作请求（mcx:act）同样只转发形状合法的：动词在白名单里，popup 带着写法合格的 id；
 * 转发的是这里重新组装的对象，消息里多出来的字段到不了父页面。来源不是内层窗口的（内层里再嵌的子框架、别的窗口）一律不理。
 *
 * 动作请求还要过用户手势这一关：这个框架的 navigator.userActivation.isActive 不为 true 就不转发（取不到也按拒绝）。
 * 这是三层里最精确的一层——用户在内层沙箱里点击或按键，激活状态会传到这里；用户点在父页面别处、点在别的卡片上都不会。
 * 所以页面脚本不经用户操作自己发的请求（定时器、加载时自动调用）在这里就被丢掉。就绪 / 尺寸通知不是用户操作，不受这一条限制
 */
const RELAY = "(function(){var w=window,f=document.getElementById('f')," +
  `V=${JSON.stringify(ACT_VERBS).replace(/"/g, "'")},R=/${ID_RE_SOURCE}/;` +
  "w.addEventListener('message',function(e){var m=e.data;if(!m||typeof m.type!=='string')return;if(e.source===w.parent){if(m.type==='mcx:data'){document.documentElement.style.colorScheme=m.theme&&m.theme.dark?'dark':'light';f.contentWindow.postMessage(m,'*')}}else if(e.source===f.contentWindow){if(m.type==='mcx:ready'||m.type==='mcx:resize')w.parent.postMessage({type:m.type,height:+m.height||0},'*');else if(m.type==='mcx:act'&&typeof m.verb==='string'&&V.indexOf(m.verb)>-1){var n=w.navigator,u=n&&n.userActivation;if(!u||u.isActive!==true)return;var o={type:'mcx:act',verb:m.verb};if(m.verb==='popup'){if(typeof m.id!=='string'||!R.test(m.id))return;o.id=m.id}w.parent.postMessage(o,'*')}}})})()"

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
 * 校验一条 message 事件是不是这个沙箱发来的动作请求（mcx:act），并整理成只有白名单字段的对象。
 * 沙箱里的内容不可信：来源不是这个 iframe 的窗口、动词不在白名单里、形状不对的一律丢弃；
 * id 只在 popup 时读取，写法要合格、而且得是这张卡片确实有的弹窗；消息里的其他字段一个都不带出来
 * @param {{ source?: unknown, data?: unknown } | null | undefined} event
 * @param {unknown} frameWindow 这个 iframe 的 contentWindow
 * @param {unknown} popupIds 这张卡片现有的弹窗 id
 * @returns {{ verb: 'refresh' | 'detail' | 'close' | 'click' } | { verb: 'popup', id: string } | null}
 */
export function frameAct (event, frameWindow, popupIds) {
  if (!frameWindow || !event || event.source !== frameWindow) return null
  const data = event.data
  if (!isObject(data) || data.type !== 'mcx:act') return null
  if (typeof data.verb !== 'string' || !ACT_VERBS.includes(data.verb)) return null
  if (data.verb !== 'popup') return { verb: data.verb }
  if (typeof data.id !== 'string' || !POPUP_ID_RE.test(data.id)) return null
  if (!Array.isArray(popupIds) || !popupIds.includes(data.id)) return null
  return { verb: 'popup', id: data.id }
}

/**
 * 父页面此刻有没有真实的用户手势（navigator.userActivation.isActive，由浏览器维护，脚本伪造不了）。
 * 这一层单独并不精确：用户点在父页面的任何地方（别的卡片、工具栏）都会让它为真，所以它只是纵深防御；
 * 精确的判断在外层中转脚本里（那个框架只有用户操作过这张卡片的页面才会被激活）。
 * 两层都只能说明「最近几秒内有过手势」，分辨不了某一条消息是不是那次点击发的
 * @param {unknown} nav 父页面的 navigator
 * @returns {boolean} 取不到、读取出错、不是严格的 true 都按没有
 */
export function gestureActive (nav) {
  try {
    return nav !== null && typeof nav === 'object' && nav.userActivation !== null && typeof nav.userActivation === 'object' && nav.userActivation.isActive === true
  } catch {
    return false
  }
}

/**
 * 这个沙箱现在能不能再执行一个动作：页面不可见时一律不行（没有人在看，更谈不上点击）；离上一个被接受的动作不到 400 毫秒也不行。
 * 有用户手势（gestureActive）之后仍要过这一关：激活状态会保持几秒，窗口之内页面脚本可以搭便车连发
 * @param {number} last 上一个被接受的动作的时刻，没有过是 0
 * @param {number} now 与 last 同一个时钟
 * @param {boolean} hidden 页面此刻是否不可见（document.hidden）
 * @returns {boolean}
 */
export function actGate (last, now, hidden) {
  if (hidden !== false) return false
  if (typeof now !== 'number' || !Number.isFinite(now)) return false
  if (typeof last !== 'number' || !(last > 0)) return true
  // 时钟往回拨了（now < last）不算「隔够了」：宁可多挡一下
  return now - last >= ACT_MIN_GAP_MS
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
