/*
 * @Description: 给 AI 的 magic_cards_* 工具：参考资料、试跑数据源、卡片的建改查删。执行体只是薄封装，业务逻辑全部复用卡片业务层与调度器；默认只对魔法卡片会话里的 Agent 可见
 * @Author: Yohann
 * @Date: 2026-12-24 18:40:00
 * @FilePath: /src/host/tools.js
 */
import fs from 'node:fs'
import path from 'node:path'
import { SOURCE_TYPES } from '../shared/spec.js'
import { isPlainObject } from '../shared/util.js'
import { GATED_SOURCE_TYPES } from './authz.js'
import { ERR } from './cards.js'
import { findSecretIssues } from './secretlint.js'
import { REFERENCE_TOPICS, SKILL_NAME, readReference } from './skill.js'

export const TOOL_PREFIX = 'magic_cards_'
/** 试跑结果与运行态数据交给模型时的字符上限：够看清字段结构，又不至于把一整页订阅源塞进上下文 */
export const DATA_MAX_CHARS = 6000
/** 列表工具最多返回的卡片数 */
export const LIST_MAX = 200

/** 由宿主生成或只属于用户的字段，AI 提交的规格里一律忽略 */
const HOST_FIELDS = ['id', 'version', 'createdAt', 'updatedAt', 'createdBy']

const ERROR_NAMES = {
  [ERR.VALIDATION]: 'validation',
  [ERR.LAYOUT_CONFLICT]: 'layout-conflict',
  [ERR.BAD_REQUEST]: 'bad-request',
  [ERR.NOT_FOUND]: 'not-found',
  [ERR.ID_EXISTS]: 'id-exists'
}

const GATED_TEXT = 'command 与 file 数据源涉及本机命令和本地文件，必须由用户在看板上授权后才会执行，不能试跑。可以直接把它写进卡片规格，创建后把待授权的内容告诉用户。'
const AI_TEXT = 'ai 数据源每次执行都会消耗模型额度并计入每日次数上限，不能试跑。可以直接把它写进卡片规格，创建后请用户在卡片上手动刷新一次来验证。'
const SESSION_PROMPT = `这是魔法卡片会话：用户在这里新建或修改 DSH 魔法卡片。动手前先加载 ${SKILL_NAME} 技能（加载不了就用 ${TOOL_PREFIX}reference 取参考资料），按其中的流程使用 ${TOOL_PREFIX}* 工具。`

const fail = (error, message, extra) => ({ ok: false, error, message, ...extra })
const renderJson = (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 1) }]
const jsonOutput = description => ({ schema: { type: 'object', description }, render: renderJson })

/**
 * 逐级收紧地压缩数据：数组只留前几项、长字符串截短，直到序列化后不超过上限。
 * 保留结构而不是直接截断 JSON 文本，是因为模型要靠它确认字段路径。
 * @param {unknown} data
 * @param {number} [maxChars]
 * @returns {{ data: unknown, truncated: boolean }}
 */
export function shrinkData (data, maxChars = DATA_MAX_CHARS) {
  const size = value => { try { return JSON.stringify(value)?.length ?? 0 } catch { return Infinity } }
  if (size(data) <= maxChars) return { data, truncated: false }
  const cut = (value, arrayMax, textMax, depth) => {
    if (typeof value === 'string') return value.length > textMax ? `${value.slice(0, textMax)}…（共 ${value.length} 字）` : value
    if (Array.isArray(value)) {
      const head = value.slice(0, arrayMax).map(item => cut(item, arrayMax, textMax, depth + 1))
      if (value.length > arrayMax) head.push(`…（共 ${value.length} 项，其余省略）`)
      return head
    }
    if (isPlainObject(value)) {
      if (depth >= 8) return '…（层级过深，已省略）'
      const out = {}
      for (const key of Object.keys(value)) out[key] = cut(value[key], arrayMax, textMax, depth + 1)
      return out
    }
    return value
  }
  for (const [arrayMax, textMax] of [[10, 400], [5, 200], [3, 100], [2, 40], [1, 20]]) {
    const next = cut(data, arrayMax, textMax, 0)
    if (size(next) <= maxChars) return { data: next, truncated: true }
  }
  // 键太多的大对象怎么收紧都放不下，只能给一段开头
  let text = ''
  try { text = JSON.stringify(data) ?? '' } catch {}
  return { data: `${text.slice(0, maxChars)}…（内容过大，只显示开头；请用 extract 只取需要的字段）`, truncated: true }
}

/**
 * 把业务层抛出的带码错误转成工具结果；工具不向模型抛异常，失败原因就是结果的一部分
 * @param {any} err
 * @returns {{ ok: false, error: string, message: string, errors?: object[] }}
 */
function fromError (err) {
  const name = Number.isInteger(err?.code) ? ERROR_NAMES[err.code] : undefined
  const message = err?.message || String(err)
  if (name === 'validation') {
    return fail(name, '卡片规格校验失败，请按 errors 逐项修改后重试', { errors: Array.isArray(err.errors) ? err.errors : [] })
  }
  return fail(name ?? 'failed', message)
}

/**
 * 去掉规格里不该由 AI 决定的字段
 * @param {Record<string, unknown>} input
 * @returns {Record<string, unknown>}
 */
function stripHostFields (input) {
  const out = { ...input }
  for (const key of HOST_FIELDS) delete out[key]
  return out
}

/**
 * 创建 / 修改成功后的结果：只带模型接下来要用的东西，完整规格用 get 取
 * @param {{ card: any, runtime: any }} entry
 * @param {string} verb 「创建」或「修改」
 */
function savedResult (entry, verb) {
  const { card, runtime } = entry
  const pendingAuth = Array.isArray(runtime?.pendingAuth) ? runtime.pendingAuth : []
  const secrets = Object.keys(isPlainObject(runtime?.secrets) ? runtime.secrets : {}).filter(key => runtime.secrets[key] !== true)
  const notes = [`卡片已${verb}，可在左侧「魔法卡片」看板查看。数据源在后台取数，用 ${TOOL_PREFIX}get 可以看到运行状态。`]
  // 授权与填密钥只能由用户本人在看板上完成，这里没有、也不会有对应的工具：如实告诉模型，免得它去找别的办法
  const html = pendingAuth.filter(item => item?.kind === 'html')
  const browser = pendingAuth.filter(item => item?.kind === 'browser')
  // 密钥的使用位置：密钥还没填的，用户填写时页面会把清单摆在眼前、连同填写一并确认；
  // 已经填过的（多半是这次修改换了目标，或改了带密钥的请求的方法、地址、请求头、请求体）要用户另外确认一次
  const secretUses = pendingAuth.filter(item => item?.kind === 'secret' && !secrets.includes(item.key))
  const others = pendingAuth.filter(item => !['html', 'secret', 'browser'].includes(item?.kind))
  if (others.length > 0) notes.push(`有 ${others.length} 项内容要用户本人在看板上授权后才会执行（你无法代为授权），请把 pendingAuth 里这些项的 value 原文告诉用户。`)
  // 浏览器抓取用的是用户浏览器里的真实登录态：打开哪个站点必须由用户点头，确认之前连试跑都不放行
  if (browser.length > 0) notes.push(`浏览器抓取会带着用户浏览器里的登录态打开 ${browser.map(item => item.target).join('、')}：要用户本人在看板上确认站点之后才会抓取（你无法代为确认），确认之前这些数据源显示「待确认」、也不能试跑。请如实告诉用户会打开哪个站点；之后换了站点（协议、主机或端口）要重新确认。`)
  if (secretUses.length > 0) notes.push(`有 ${secretUses.length} 项密钥的使用位置要用户本人在看板上确认（你无法代为确认）：${secretUses.map(item => item.value).join('；')}。确认之前，用到这些密钥的数据源与动作不会执行，请如实告诉用户密钥会被用在哪里。带密钥的请求每改一次方法、地址、请求头或请求体，都要用户重新确认。`)
  // 自定义页面的全文很长，不必复述，但必须说清它现在还不会显示；弹窗里的页面同理，每个页面各自确认
  if (html.length > 0) {
    const inCard = html.some(item => item.where === 'view')
    const popups = html.filter(item => item.where !== 'view').map(item => String(item.where).split('.')[1])
    const what = popups.length === 0 ? '这张卡片' : `${inCard ? '这张卡片的正文与' : ''}弹窗 ${popups.join('、')} `
    notes.push(`${what}用的是自定义 HTML 视图：要用户本人在看板上确认一次之后才会显示（你无法代为确认），请明确告诉用户；${html.length > 1 ? '每个页面各自确认，' : ''}页面内容每次改动都要重新确认。`)
  }
  if (secrets.length > 0) notes.push(`密钥参数 ${secrets.join('、')} 还没有填写，请告诉用户到卡片设置里填（不要让用户把密钥发到对话里）；填写时会列出它将被用在哪里，填写即视为确认列出的这些用法。`)
  return { ok: true, id: card.id, title: card.title, layout: card.layout, pendingAuth, secrets, note: notes.join('') }
}

/**
 * 运行态摘要：状态原样给，数据压缩到上限以内，历史只报点数
 * @param {any} runtime
 */
function runtimeSummary (runtime) {
  const history = {}
  for (const [key, points] of Object.entries(isPlainObject(runtime?.history) ? runtime.history : {})) {
    history[key] = Array.isArray(points) ? points.length : 0
  }
  const { data, truncated } = shrinkData(runtime?.data ?? {})
  return {
    status: runtime?.status ?? {},
    data,
    ...(truncated ? { dataTruncated: true } : {}),
    historyPoints: history,
    pendingAuth: runtime?.pendingAuth ?? [],
    secrets: runtime?.secrets ?? {},
    rules: runtime?.rules ?? {}
  }
}

/**
 * 这次工具调用发生在哪个会话里。
 * 按会话挂载时由挂载处绑定（bound.sessionId，最可靠）；全局注册时没有绑定，只能从宿主传来的执行上下文里碰运气——
 * 那个对象的形状没有明文约定，所以几种常见的写法都试一下，取不到就是 null
 * @param {any} exec 宿主传给 execute 的第二个参数
 * @param {{ sessionId?: string }} [bound] 挂载时绑定的信息
 * @returns {string | null}
 */
export function sessionIdOf (exec, bound) {
  const candidates = [bound?.sessionId]
  try { candidates.push(exec?.sessionId, exec?.session?.id, exec?.agent?.id, exec?.agentId) } catch {}
  for (const value of candidates) {
    if (typeof value === 'string' && value !== '') return value
  }
  return null
}

/**
 * 创建全部工具定义（与注册分离：自检和单元测试直接调用 execute）。
 * 定义是普通对象而不是宿主包里的 defineTool 产物：本地链接安装时宿主的包从插件目录解析不到，
 * 而 tools 服务接受符合 ToolDefinition 形状的普通对象。
 * @param {{ cards: ReturnType<typeof import('./cards.js').createCardService>, scheduler?: { testRun: Function }, sessionProjects?: { get: (sessionId: string) => string | null } }} rt
 *   sessionProjects 记着「建卡会话 → 所属项目」，创建工具据此给没写 projectId 的规格补上
 * @returns {Array<{ name: string, description: string, parameters: object, output: object, execute: (args: any, exec?: any, bound?: { sessionId?: string }) => Promise<any> }>}
 *   execute 的第三个参数由按会话挂载时绑定（见 registerTools），宿主自己不会传
 */
export function createTools (rt) {
  const { cards } = rt

  /** 执行体统一兜底：参数不是对象、业务层抛错，都变成 { ok: false } */
  const tool = (name, description, parameters, output, run) => ({
    name: `${TOOL_PREFIX}${name}`,
    description,
    parameters: { type: 'object', additionalProperties: false, ...parameters },
    output,
    async execute (args, exec, bound) {
      try {
        return await run(isPlainObject(args) ? args : {}, exec, bound)
      } catch (err) {
        return fromError(err)
      }
    }
  })

  /** 明文密钥检查不过就不落库，错误形态与规格校验一致，模型按同一种方式修 */
  const secretGate = spec => {
    const errors = findSecretIssues(spec)
    return errors.length > 0 ? fail('plain-secret', '规格里有疑似明文密钥或对不上的密钥引用，没有保存。请按 errors 逐项修改后重试', { errors }) : null
  }

  return [
    tool('reference', '按主题返回魔法卡片的参考文本。写卡片规格之前先读要用到的主题。', {
      required: ['topic'],
      properties: {
        topic: {
          type: 'string',
          enum: [...REFERENCE_TOPICS],
          description: 'card：卡片规格（字段、布局、参数、模板、视图与弹窗、定时、动作、告警规则）；widgets：全部组件的属性与图标名；sources：各数据源的配置、输出与最小间隔；examples：可直接改的完整卡片'
        }
      }
    }, {
      schema: { type: 'object', description: '{ ok, topic, text }，text 为 Markdown' },
      render: (_args, value) => [{ type: 'text', text: value?.ok === true ? String(value.text) : JSON.stringify(value) }]
    }, async args => {
      if (!REFERENCE_TOPICS.includes(args.topic)) return fail('bad-request', `topic 必须是 ${REFERENCE_TOPICS.join('、')} 之一`)
      return { ok: true, topic: args.topic, text: readReference(args.topic) }
    }),

    tool('test_source', '试跑一次数据源并返回取到的数据，用来在建卡前确认地址和提取路径是对的。不保存、不进定时，也不会展开 {{secret.x}}。返回 { ok, data?, error?, ms }；数据较大时只保留前几项并带 truncated: true，字段路径不变。system 的 cpu、net 会采两次样（约多等 0.6 秒）以给出真实读数。browser 带着用户的登录态，要先建卡、等用户在看板上确认站点，再带 cardId 试跑，否则拒绝；它会真的在用户的浏览器里打开一次页面（排队执行，可能要等几十秒），浏览器没开或没安装时返回 skipped: true，这不是配置有错。', {
      required: ['type', 'config'],
      properties: {
        type: { type: 'string', enum: [...SOURCE_TYPES], description: `数据源类型。${GATED_SOURCE_TYPES.join('、')} 要用户授权后才会执行，不能试跑；ai 会消耗模型额度，也不能试跑` },
        config: { type: 'object', description: `该类型的 config，写法见 ${TOOL_PREFIX}reference 的 sources 主题；可以含 {{params.x}}` },
        params: { type: 'object', description: 'config 里 {{params.x}} 的取值，如 { "url": "https://…" }' },
        cardId: { type: 'string', description: '只有 browser 需要、且必填：一张已创建的卡片的 id。用户已在看板上确认过这张卡片对同一个站点（地址的协议 + 主机 + 端口）的浏览器抓取时才会执行，否则返回 needs-authorization' }
      }
    }, jsonOutput('{ ok, data?, error?, ms, truncated?, skipped?, unavailable? }；被拒绝时为 { ok: false, error, message }'), async args => {
      if (typeof args.type !== 'string' || args.type === '') return fail('bad-request', 'type 必须是字符串')
      if (GATED_SOURCE_TYPES.includes(args.type)) return fail('needs-authorization', GATED_TEXT)
      if (args.type === 'ai') return fail('not-testable', AI_TEXT)
      if (!rt.scheduler) return fail('unavailable', '调度器未启用，暂时不能试跑')
      const result = await rt.scheduler.testRun({ type: args.type, config: args.config, params: args.params, cardId: args.cardId })
      // 浏览器抓取的站点还没被用户确认（或没指明卡片）：和 command / file 一样报「要授权」，原因里写着下一步该怎么做
      if (result?.ok !== true && result?.pending === true) return fail('needs-authorization', result.error)
      if (result?.ok !== true) {
        const failed = { ok: false, error: result?.error ?? '试跑失败', ms: result?.ms ?? 0 }
        // 被跳过（浏览器没开）与不可用（没安装）不是配置的问题：标出来，免得模型去改一份本来没错的配置
        if (result?.skipped === true) failed.skipped = true
        if (result?.unavailable === true) failed.unavailable = true
        return failed
      }
      const { data, truncated } = shrinkData(result.data)
      return { ok: true, data, ms: result.ms, ...(truncated ? { truncated: true } : {}) }
    }),

    tool('create', '创建一张魔法卡片并放到看板上。成功返回 { ok: true, id, title, layout, pendingAuth, secrets, note }：pendingAuth 是要用户在看板上授权后才会执行的内容，secrets 是要用户到卡片设置里填写的密钥参数。规格不合格时返回 { ok: false, errors: [{ path, message }] }，什么都不会保存。', {
      required: ['card'],
      properties: {
        card: { type: 'object', description: `卡片规格，字段见 ${TOOL_PREFIX}reference 的 card 主题。id、创建时间等由宿主生成，不用写。密钥只能声明成 secret 类型的参数并用 {{secret.参数key}} 引用，写明文会被拒绝` }
      }
    }, jsonOutput('{ ok, id, title, layout, pendingAuth, secrets, note } 或 { ok: false, error, message, errors? }'), async (args, exec, bound) => {
      if (!isPlainObject(args.card)) return fail('bad-request', 'card 必须是卡片规格对象')
      const spec = stripHostFields(args.card)
      // 这个会话是从某个项目里发起的：规格里没提 projectId 就替它关联上。明确写了的（包括写成 null：不关联）不动
      if (!Object.hasOwn(spec, 'projectId')) {
        let projectId = null
        try { projectId = rt.sessionProjects?.get(sessionIdOf(exec, bound)) ?? null } catch {}
        if (projectId) spec.projectId = projectId
      }
      return secretGate(spec) ?? savedResult(cards.create(spec, { createdBy: 'ai' }), '创建')
    }),

    tool('update', `修改一张已有的魔法卡片，返回值与 ${TOOL_PREFIX}create 相同。`, {
      required: ['id', 'patch'],
      properties: {
        id: { type: 'string', description: '卡片 id' },
        patch: { type: 'object', description: '要改的顶层字段。给出的字段整体替换原值（params、sources、view、rules 要给完整的新值）；layout 例外，可以只给要改的键，明确指定的位置与其他卡片重叠会被拒绝' }
      }
    }, jsonOutput('{ ok, id, title, layout, pendingAuth, secrets, note } 或 { ok: false, error, message, errors? }'), async args => {
      if (typeof args.id !== 'string' || args.id === '') return fail('bad-request', 'id 必须是字符串')
      if (!isPlainObject(args.patch)) return fail('bad-request', 'patch 必须是对象')
      const patch = stripHostFields(args.patch)
      // 密钥检查要看改完之后的整张卡片：只改 sources 时，密钥参数的声明在原规格的 params 里
      const current = cards.get(args.id).card
      return secretGate({ ...current, ...patch }) ?? savedResult(cards.update(args.id, patch, { by: 'ai' }), '修改')
    }),

    tool('get', '返回一张卡片的完整规格与运行状态：各数据源最近一次是否成功及失败原因、当前数据（较大时压缩）、历史采样点数、待授权内容、密钥参数是否已填写（只有是 / 否，取不到真实值）、各条规则上次触发的时间与当前是否成立。', {
      required: ['id'],
      properties: { id: { type: 'string', description: '卡片 id' } }
    }, jsonOutput('{ ok, card, runtime: { status, data, historyPoints, pendingAuth, secrets, rules } }'), async args => {
      const entry = cards.get(args.id)
      return { ok: true, card: entry.card, runtime: runtimeSummary(entry.runtime) }
    }),

    tool('list', '列出看板上的全部卡片（含已隐藏的）：id、标题、标签、数据源类型、是否隐藏、关联的项目。', {
      properties: {}
    }, jsonOutput('{ ok, total, cards: [{ id, title, tags, sourceTypes, hidden, projectId }] }'), async () => {
      const all = cards.list()
      const list = all.slice(0, LIST_MAX).map(({ card }) => ({
        id: card.id,
        title: card.title,
        tags: card.tags,
        sourceTypes: [...new Set(card.sources.map(source => source?.type).filter(type => typeof type === 'string'))],
        hidden: card.hidden,
        projectId: card.projectId
      }))
      return { ok: true, total: all.length, cards: list, ...(all.length > LIST_MAX ? { truncated: true } : {}) }
    }),

    tool('delete', '删除一张魔法卡片，连同它的定时任务与历史数据。不可恢复，调用前要得到用户明确同意。', {
      required: ['id'],
      properties: { id: { type: 'string', description: '卡片 id' } }
    }, jsonOutput('{ ok, id, title }'), async args => {
      const title = cards.get(args.id).card.title
      return { ok: true, ...cards.remove(args.id), title }
    })
  ]
}

/**
 * 路径归一：尽量取真实路径（工作区注册表里存的是解析过符号链接的路径），Windows 上不分大小写
 * @param {unknown} dir
 * @returns {string | null}
 */
function canonical (dir) {
  if (typeof dir !== 'string' || dir.trim() === '') return null
  let full = path.resolve(dir)
  try { full = fs.realpathSync.native(full) } catch {}
  return process.platform === 'win32' ? full.toLowerCase() : full
}

/**
 * dir 是否就是 root 或在它里面
 * @param {unknown} dir
 * @param {string} root
 * @returns {boolean}
 */
export function isInsideDir (dir, root) {
  const a = canonical(dir)
  const b = canonical(root)
  if (!a || !b) return false
  return a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep)
}

/**
 * 把工具注册进宿主。
 * scope 为 session（缺省）时只注册到「魔法卡片会话」的 Agent 上：工作目录在建卡专用目录里的会话，以及由本插件发起、经 markSession 登记的会话。
 * 按目录的判断只认建卡专用目录（workspaceDir）：提问会话与后台 AI 刷新会话都建在它之外，插件重载后补挂时也不会误挂上；
 * excludeSession 是第二道，只在内存里，挡的是按会话 id 登记这条路。
 * 这样用户的其他会话不会平白多出 7 个工具的上下文开销。按会话注册所需的宿主能力不齐、或注册时出错，就退回全局注册，保证功能可用。
 * @param {any} ctx 能取到 tools 服务的上下文
 * @param {{ tools: ReturnType<typeof createTools>, devlog?: { write: Function }, workspaceDir: string, scope?: 'session' | 'global' }} options
 * @returns {{ mode: () => 'session' | 'global' | 'none', count: number, markSession: (sessionId: string) => void, dispose: () => void }}
 */
export function registerTools (ctx, { tools, devlog, workspaceDir, scope = 'session' }) {
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  const service = (() => { try { return ctx.get?.('tools') } catch { return undefined } })()
  if (!service || typeof service.register !== 'function') {
    log('tools.unavailable', { reason: '宿主未提供 tools 服务' })
    return { mode: () => 'none', count: 0, markSession: () => {}, dispose: () => {} }
  }

  /** 一次注册全部工具；中途失败就把已注册的撤掉，不留半套 */
  const registerAll = (target, defs = tools) => {
    const offs = []
    try {
      for (const def of defs) offs.push(target.register(def))
    } catch (err) {
      for (const off of offs.reverse()) { try { off?.() } catch {} }
      throw err
    }
    return () => { for (const off of offs.splice(0).reverse()) { try { off?.() } catch {} } }
  }

  let mode = 'none'
  let globalOff = null
  let offCreated = null
  let offDisposed = null
  /** @type {Map<string, () => void>} 会话 id → 撤销该 Agent 上的注册 */
  const attached = new Map()
  const marked = new Set()
  /** 明确不挂工具的会话（提问会话） */
  const excluded = new Set()

  const goGlobal = reason => {
    if (globalOff) return
    try {
      globalOff = registerAll(service)
      mode = 'global'
      log('tools.registered', { count: tools.length, scope: 'global', reason })
    } catch (err) {
      mode = attached.size > 0 ? 'session' : 'none'
      log('tools.unavailable', { reason: `全局注册失败：${err?.message || String(err)}` })
    }
  }

  /** Agent 的工作目录：优先问宿主的工作目录服务（会话中途切换目录也准），退回会话头里记的初始目录 */
  const cwdOf = agent => {
    try {
      const dir = ctx.get?.('workingDirectory')?.get?.(agent.session)
      if (typeof dir === 'string' && dir) return dir
    } catch {}
    for (const dir of [agent?.session?.header?.cwd, agent?.session?.cwd, agent?.cwd]) {
      if (typeof dir === 'string' && dir) return dir
    }
    return null
  }

  /**
   * 给一个 Agent 挂上工具与一段说明。注册在 Agent 自己的上下文里，Agent 销毁时随之清理；
   * 撤销函数同时留在本插件手里，插件卸载时也能清掉（两个所有者，任一方收尾都要生效）。
   */
  const attach = (agent, by) => {
    const id = String(agent?.id ?? '')
    if (!id || attached.has(id)) return
    const actx = agent.ctx
    // 用 Agent 的上下文取服务，注册才会落在这个 Agent 的作用域里
    const pick = name => {
      try { return actx?.get?.(name) ?? undefined } catch { return undefined }
    }
    const target = pick('tools')
    if (!target || typeof target.register !== 'function') throw new Error('取不到 Agent 上下文里的 tools 服务')
    // 挂在这个 Agent 上的工具知道自己在哪个会话里（创建卡片时要据此关联项目）
    const bound = { sessionId: id }
    const defs = tools.map(def => ({ ...def, execute: (args, exec) => def.execute(args, exec, bound) }))
    const setup = () => {
      const off = registerAll(target, defs)
      let offPrompt = null
      try {
        const prompt = pick('systemPrompt')
        if (prompt && typeof prompt.section === 'function') {
          let order = 1000
          try { order = prompt.getSectionOrder('WEB_SURFACE') + 1 } catch {}
          offPrompt = prompt.section({ name: 'magic-cards', order, text: SESSION_PROMPT })
        }
      } catch (err) {
        // 说明段只是帮模型更快进入流程，加不上不影响工具可用
        log('tools.prompt.failed', { message: err?.message || String(err) })
      }
      return () => {
        try { if (typeof offPrompt === 'function') offPrompt() } catch {}
        off()
      }
    }
    const off = typeof actx.effect === 'function' ? actx.effect(setup, 'magic-cards: tools') : setup()
    attached.set(id, () => { try { if (typeof off === 'function') off() } catch {} })
    log('tools.attached', { sessionId: id, by })
  }

  /** 判断并挂载；任何异常都不外抛（agent/created 的监听抛错会让会话创建失败），改为退回全局注册 */
  const consider = agent => {
    try {
      if (!agent || mode !== 'session') return
      const id = String(agent.id ?? '')
      if (excluded.has(id)) return
      if (marked.has(id)) attach(agent, 'id')
      else if (isInsideDir(cwdOf(agent), workspaceDir)) attach(agent, 'cwd')
    } catch (err) {
      goGlobal(`按会话注册失败：${err?.message || String(err)}`)
    }
  }

  if (scope === 'global') {
    goGlobal('配置指定')
  } else if (typeof ctx.on !== 'function') {
    goGlobal('宿主上下文不支持事件监听')
  } else {
    try {
      offCreated = ctx.on('agent/created', payload => { consider(payload?.agent) })
      offDisposed = ctx.on('agent/disposed', payload => { attached.delete(String(payload?.agent?.id ?? '')) })
      mode = 'session'
      log('tools.registered', { count: tools.length, scope: 'session', workspaceDir })
      // 热加载时已经在跑的魔法卡片会话不会再触发 agent/created，要主动补挂
      let live = []
      try { live = ctx.get?.('agents')?.list?.() ?? [] } catch {}
      for (const agent of live) consider(agent)
    } catch (err) {
      goGlobal(`事件监听失败：${err?.message || String(err)}`)
    }
  }

  /**
   * 登记一个由本插件发起的会话。它的 Agent 若已存在就立刻挂上工具，
   * 否则等 agent/created：即使宿主没把工作目录暴露给我们，按会话 id 也认得出来。
   * @param {string} sessionId
   */
  function markSession (sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    marked.add(sessionId)
    if (mode !== 'session') return
    let agent
    try { agent = ctx.get?.('agents')?.get?.(sessionId) } catch {}
    if (agent) consider(agent)
  }

  /**
   * 把一个会话排除在外：不给它挂卡片工具，已经挂上的立刻撤掉。
   * 用于规则或点击触发的「提问」会话：它的首条消息里带着抓取来的外部内容，
   * 不能让这些内容有机会指使模型去改卡片。必须在首条消息发出之前调用。
   * @param {string} sessionId
   */
  function excludeSession (sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    excluded.add(sessionId)
    marked.delete(sessionId)
    const off = attached.get(sessionId)
    if (off) {
      attached.delete(sessionId)
      off()
      log('tools.detached', { sessionId, by: 'exclude' })
    }
  }

  function dispose () {
    for (const off of [offCreated, offDisposed]) { try { if (typeof off === 'function') off() } catch {} }
    offCreated = offDisposed = null
    for (const off of [...attached.values()]) off()
    attached.clear()
    marked.clear()
    excluded.clear()
    try { globalOff?.() } catch {}
    globalOff = null
    mode = 'none'
  }

  return { mode: () => mode, count: tools.length, markSession, excludeSession, dispose }
}
