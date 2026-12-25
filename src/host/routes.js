/*
 * @Description: 宿主 HTTP 接口：健康检查、开发期客户端探测上报、卡片增删改查与导入导出、手动刷新、点击与动作试跑、授权、密钥、运行记录、通知中心、插件设置、数据源清单与试跑、调度统计、建卡会话与模板、项目列表、相册图片，响应体统一 { code, msg, data }（图片除外）
 * @Author: Yohann
 * @Date: 2026-12-24 15:00:00
 * @FilePath: /src/host/routes.js
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPlainObject } from '../shared/util.js'
import { findCardImage, sendImage } from './files.js'
import { API_BASE, PKG_NAME } from './meta.js'
import { SMTP_PASSWORD } from './secrets.js'
import { listTemplates } from './sessions.js'

export const MAX_HELLO_BYTES = 16384
/** 卡片接口的请求体上限（512KB） */
export const MAX_BODY_BYTES = 512 * 1024

// 业务码对应的 HTTP 状态码；不在表里的一律按 500 处理
const STATUS_BY_CODE = { 1001: 400, 1002: 409, 1400: 400, 1404: 404, 1409: 409, 1503: 503 }
const CODE_BAD_REQUEST = 1400
const CODE_NOT_FOUND = 1404
const CODE_INTERNAL = 1500
const CODE_UNAVAILABLE = 1503
/** 路由结果带这个键时不走统一的 JSON 响应，由它自己写响应（图片） */
const RAW = Symbol('raw-response')

/**
 * 写出统一结构的 JSON 响应
 * @param {import('node:http').ServerResponse} res
 * @param {number} status HTTP 状态码
 * @param {{ code: number, msg: string, data: unknown }} body
 */
function send (res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

const ok = (res, data) => send(res, 200, { code: 0, msg: 'success', data })
const fail = (res, status, msg) => send(res, status, { code: status, msg, data: null })

/** 带 HTTP 状态码的错误 */
function httpError (status, message) {
  const err = new Error(message)
  err.status = status
  return err
}

/**
 * 读取 JSON 请求体，超过上限时以 413 拒绝（不销毁连接，保证还能写出响应）
 * @param {import('node:http').IncomingMessage} req
 * @param {number} limit 字节上限
 * @returns {Promise<unknown>}
 */
export function readJsonBody (req, limit) {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length']) > limit) {
      req.resume()
      return reject(httpError(413, '请求体过大'))
    }
    let size = 0
    let over = false
    const chunks = []
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) { over = true; chunks.length = 0 } else if (!over) chunks.push(chunk)
    })
    req.on('end', () => {
      if (over) return reject(httpError(413, '请求体过大'))
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch {
        reject(httpError(400, 'JSON 解析失败'))
      }
    })
    req.on('error', err => reject(httpError(400, err?.message || '请求读取失败')))
  })
}

/**
 * 从解析到的入口文件向上查找指定包的 package.json 版本号
 * @param {string} entryFile 包入口文件绝对路径
 * @param {string} name 包名
 * @returns {string | null}
 */
function findPackageVersion (entryFile, name) {
  let dir = path.dirname(entryFile)
  for (let i = 0; i < 8; i++) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
      if (pkg.name === name) return String(pkg.version)
    } catch {}
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * 探测 cheerio 能否从本插件目录解析并正常工作（验证本地链接安装时自带依赖可用）
 * @returns {Promise<{ ok: boolean, version?: string | null, resolved?: string, error?: string }>}
 */
export async function probeCheerio () {
  try {
    const mod = await import('cheerio')
    const text = mod.load('<p><b>ok</b></p>')('b').text()
    if (text !== 'ok') throw new Error(`cheerio 解析结果异常：${text}`)
    let resolved = ''
    let version = null
    try {
      resolved = fileURLToPath(import.meta.resolve('cheerio'))
      version = findPackageVersion(resolved, 'cheerio')
    } catch {}
    return { ok: true, version, resolved }
  } catch (err) {
    return { ok: false, error: err?.message || String(err) }
  }
}

/**
 * 提取 peer 的基本信息（不含任何凭据）
 * @param {any} peer webServer 传入的 PeerScope，可能为空
 */
function peerInfo (peer) {
  if (!peer) return null
  return { id: peer.id ?? null, principal: peer.principal?.kind ?? null, interactions: peer.interactions ?? null }
}

/**
 * 创建各接口的处理函数（与注册分离，便于单元测试）
 * @param {{ version: string, paths: { dataDir: string }, devlog: { write: Function }, dataDirError?: string | null, cards?: ReturnType<typeof import('./cards.js').createCardService>, scheduler?: { stats: Function }, diagnostics?: () => { on: boolean } }} rt
 *   diagnostics 给出开发期诊断当前是否开启；没给就当关闭
 */
export function createHandlers (rt) {
  /** 开发期诊断是否开启 */
  const diagnosticsOn = () => {
    try { return rt.diagnostics?.().on === true } catch { return false }
  }

  /** GET /health：返回插件与运行环境的基本信息 */
  async function health (req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, '仅支持 GET')
    ok(res, {
      name: PKG_NAME,
      version: rt.version,
      dataDir: rt.paths.dataDir,
      dataDirError: rt.dataDirError || null,
      node: process.version,
      deps: { cheerio: await probeCheerio() },
      cards: rt.cards ? rt.cards.count() : 0,
      // 没装配调度器（降级）时为 null，页面据此判断数据是否会自动刷新
      scheduler: rt.scheduler ? rt.scheduler.stats() : null,
      // 页面据此决定要不要做加载探测：关闭时它一条开发期请求都不该发
      diagnostics: diagnosticsOn()
    })
  }

  /** POST /dev/client-hello：把客户端探测信息写入 dev.log。诊断关闭时照常回成功，但什么都不写 */
  async function clientHello (req, res, peer) {
    if (req.method !== 'POST') return fail(res, 405, '仅支持 POST')
    if (!diagnosticsOn()) {
      req.resume?.()
      return ok(res, { ok: true, diagnostics: false })
    }
    if (!String(req.headers['content-type'] || '').includes('application/json')) return fail(res, 415, '请求体必须是 JSON')
    const body = await readJsonBody(req, MAX_HELLO_BYTES)
    const written = rt.devlog.write('client.hello', { peer: peerInfo(peer), body })
    if (!written) return fail(res, 500, 'dev.log 写入失败')
    ok(res, { ok: true })
  }

  return { health, clientHello }
}

/**
 * 带业务码与 HTTP 状态码的接口错误
 * @param {number} status HTTP 状态码
 * @param {number} code 业务码
 * @param {string} message 中文原因
 */
function apiError (status, code, message) {
  const err = new Error(message)
  err.status = status
  err.code = code
  return err
}

/**
 * 把请求地址拆成路径段与查询参数。
 * 宿主的前缀路由是否会把前缀从 req.url 里去掉没有明文约定，所以两种形态都接受：
 * 带 /api/dsh-magic-cards 前缀的完整路径，或已去掉前缀的相对路径。
 * @param {unknown} rawUrl req.url
 * @returns {{ segments: string[], query: URLSearchParams }}
 */
export function parseTarget (rawUrl) {
  let url
  try {
    url = new URL(String(rawUrl ?? ''), 'http://local')
  } catch {
    throw apiError(400, CODE_BAD_REQUEST, '请求地址不合法')
  }
  let pathname = url.pathname
  if (pathname === API_BASE || pathname.startsWith(`${API_BASE}/`)) pathname = pathname.slice(API_BASE.length)
  const segments = pathname.split('/').filter(part => part !== '').map(part => {
    try {
      return decodeURIComponent(part)
    } catch {
      throw apiError(400, CODE_BAD_REQUEST, '请求地址编码不合法')
    }
  })
  return { segments, query: url.searchParams }
}

/**
 * 读取卡片接口的 JSON 请求体。要求 content-type 为 JSON：
 * 浏览器的跨站表单发不出这个类型，等于多一道跨站请求防线。
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<unknown>}
 */
function readApiBody (req) {
  if (!String(req.headers?.['content-type'] || '').includes('application/json')) {
    req.resume?.()
    throw apiError(400, CODE_BAD_REQUEST, '请求体必须是 JSON')
  }
  return readJsonBody(req, MAX_BODY_BYTES)
}

/**
 * 创建卡片接口的分发函数：一条前缀路由进来，按「方法 + 路径」分给业务层。
 * 业务层抛出的带 code 的错误在这里统一转成 { code, msg, data } 与对应的 HTTP 状态码。
 * @param {{
 *   cards: ReturnType<typeof import('./cards.js').createCardService>,
 *   devlog?: { write: Function },
 *   scheduler?: ReturnType<typeof import('./scheduler.js').createScheduler>,
 *   registry?: ReturnType<typeof import('./registry.js').createRegistry>,
 *   sessions?: ReturnType<typeof import('./sessions.js').createSessionLauncher>,
 *   actions?: ReturnType<typeof import('./actions/index.js').createActionRunner>,
 *   authz?: ReturnType<typeof import('./authz.js').createAuthz>,
 *   secrets?: ReturnType<typeof import('./secrets.js').createSecrets>,
 *   notify?: ReturnType<typeof import('./notify.js').createNotifyCenter>,
 *   settings?: ReturnType<typeof import('./settings.js').createSettings>,
 *   mailer?: ReturnType<typeof import('./mailer.js').createMailer>,
 *   runs?: ReturnType<typeof import('./runs.js').createRuns>,
 *   ego?: ReturnType<typeof import('./ego.js').createEgo>,
 *   projects?: ReturnType<typeof import('./projects.js').createProjects>,
 *   models?: ReturnType<typeof import('./models.js').createModelCatalog>,
 *   diagnostics?: () => { on: boolean, forced: boolean }
 * }} rt 除 cards 外都可缺省：缺哪个模块，对应的接口就如实报 503（ego、projects、diagnostics 缺省时分别按「没找到浏览器」「没有项目」「诊断关闭」处理）
 * @returns {(req: any, res: any, peer?: any) => Promise<void>}
 */
export function createApiDispatcher (rt) {
  const { cards } = rt

  /** 路径对得上但方法不对 */
  const badMethod = allowed => apiError(405, CODE_BAD_REQUEST, `仅支持 ${allowed}`)

  /** 取调度器；入口降级、没装配时这些接口如实报不可用，而不是装作成功 */
  const mustScheduler = () => {
    if (!rt.scheduler) throw apiError(503, CODE_UNAVAILABLE, '调度器未启用')
    return rt.scheduler
  }

  /** 取一个可选模块，没装配时报 503 */
  const must = (name, label) => {
    if (!rt[name]) throw apiError(503, CODE_UNAVAILABLE, `${label}未启用`)
    return rt[name]
  }

  /** 读取必须是对象的 JSON 请求体 */
  async function readObjectBody (req, hint) {
    const body = await readApiBody(req)
    if (!isPlainObject(body)) throw apiError(400, CODE_BAD_REQUEST, `请求体必须是 ${hint} 对象`)
    return body
  }

  /**
   * 执行卡片上某一处的动作并整理成给页面的结果：
   * 页面端动作（detail、link、refresh、popup、openSession）只回 { client }；宿主端动作回 { ok, message, … }，待授权时带 pending: true。
   * where 可以是 onClick、规则动作、正文或弹窗里任意组件上的动作、feed 的行级动作（见 authz.js 的 locate）。
   * 动作自身的失败是正常结果（HTTP 200、code 0），页面按 ok 提示。
   * @param {string} id
   * @param {unknown} where
   * @param {'click' | 'test'} trigger
   * @param {unknown} [rowId] 行级动作里被点那一行的 id
   */
  async function runActionAt (id, where, trigger, rowId) {
    const runner = must('actions', '动作功能')
    const target = cards.actionAt(id, where, rowId)
    // 点下去的那一刻数据已经换了一批：不去猜用户想点的是哪一行
    if (target.row === null) return { ok: false, message: '列表已更新，请再点一次' }
    const result = await runner.run(target.card, target.action, { trigger, ruleId: target.ruleId, where: target.where, data: target.data, row: target.row })
    return isPlainObject(result?.client) ? { client: result.client } : result
  }

  /** 给页面的设置：设置本身 + SMTP 密码是否已填 + 今天用掉的 AI 次数 + 宿主平台（页面据此决定显示哪些通知选项）+ 浏览器抓取后端的现状 + 开发期诊断 */
  async function settingsView () {
    const settings = must('settings', '设置功能')
    const current = settings.get()
    // 没装配抓取后端（降级、单元测试）时如实报「没找到、不知道在不在运行」
    let browser = { egoPath: current.browser?.egoPath ?? '', found: false, running: null }
    try { if (rt.ego) browser = await rt.ego.status() } catch {}
    let diagnostics = { on: current.dev?.diagnostics === true, forced: false }
    try { if (rt.diagnostics) diagnostics = rt.diagnostics() } catch {}
    return {
      notify: current.notify,
      ai: { dailyLimit: current.ai.dailyLimit, usedToday: settings.aiUsedToday() },
      smtp: current.smtp,
      smtpPasswordSet: rt.secrets?.has(null, SMTP_PASSWORD) === true,
      platform: process.platform,
      browser,
      // diagnostics 是设置里存的值；forced 表示数据目录下有 dev-diagnostics.on，此时无论设置如何都视为开启
      dev: { diagnostics: current.dev?.diagnostics === true, forced: diagnostics.forced === true }
    }
  }

  /**
   * 读取可以省略的 JSON 请求体：没带 content-type 也没带内容时当作空对象
   * @param {any} req
   * @returns {Promise<any>}
   */
  async function readOptionalBody (req) {
    const hasType = String(req.headers?.['content-type'] || '') !== ''
    const length = Number(req.headers?.['content-length'])
    if (!hasType && !(length > 0)) {
      req.resume?.()
      return {}
    }
    const body = await readApiBody(req)
    if (!isPlainObject(body)) throw apiError(400, CODE_BAD_REQUEST, '请求体必须是对象')
    return body
  }

  /**
   * @param {any} req
   * @param {string[]} segments
   * @param {URLSearchParams} query
   * @returns {Promise<unknown>} 响应里的 data
   */
  async function route (req, segments, query) {
    const method = req.method
    const [head, second, third, fourth] = segments

    if (head === 'cards' && segments.length === 1) {
      if (method === 'GET') {
        const all = cards.list()
        // 只按字符串相等过滤：项目（工作区）已经不存在的卡片照常返回，不在这里判断它还在不在
        const projectId = query.get('projectId')
        return { list: projectId ? all.filter(item => item.card.projectId === projectId) : all, softLimit: cards.softLimit }
      }
      if (method === 'POST') return cards.create(await readApiBody(req))
      throw badMethod('GET、POST')
    }
    // layout 只占用 POST；PUT / DELETE 仍按卡片 id 处理，不会误伤恰好叫 layout 的卡片
    if (head === 'cards' && segments.length === 2 && second === 'layout' && method === 'POST') {
      const body = await readApiBody(req)
      if (body === null || typeof body !== 'object' || Array.isArray(body)) throw apiError(400, CODE_BAD_REQUEST, '请求体必须是 { items } 对象')
      return cards.updateLayouts(body.items)
    }
    if (head === 'cards' && segments.length === 2) {
      if (method === 'PUT') return cards.update(second, await readApiBody(req))
      if (method === 'DELETE') return cards.remove(second)
      throw badMethod('PUT、DELETE')
    }
    if (head === 'cards' && segments.length === 3 && third === 'duplicate') {
      if (method === 'POST') return cards.duplicate(second)
      throw badMethod('POST')
    }
    if (head === 'cards' && segments.length === 3 && third === 'refresh') {
      if (method !== 'POST') throw badMethod('POST')
      const body = await readOptionalBody(req)
      return cards.refresh(second, body.sourceId)
    }
    if (head === 'cards' && segments.length === 3 && third === 'click') {
      if (method !== 'POST') throw badMethod('POST')
      await readOptionalBody(req)
      return runActionAt(second, 'onClick', 'click')
    }
    if (head === 'cards' && segments.length === 4 && third === 'actions' && fourth === 'run') {
      if (method !== 'POST') throw badMethod('POST')
      const body = await readObjectBody(req, '{ where, row? }')
      return runActionAt(second, body.where, 'test', body.row)
    }
    if (head === 'cards' && segments.length === 3 && third === 'authorize') {
      if (method !== 'POST') throw badMethod('POST')
      const body = await readObjectBody(req, '{ fingerprints }')
      const { runtime } = await cards.authorize(second, body.fingerprints)
      return { runtime }
    }
    if (head === 'cards' && segments.length === 3 && third === 'revoke') {
      if (method !== 'POST') throw badMethod('POST')
      const body = await readOptionalBody(req)
      const { runtime } = await cards.revoke(second, { fingerprint: body.fingerprint, where: body.where })
      return { runtime }
    }
    if (head === 'cards' && segments.length === 4 && third === 'secrets') {
      if (method === 'PUT') {
        // confirm：页面展示给用户的密钥使用项的指纹，只有它们会随这次填写一并授权
        const body = await readObjectBody(req, '{ value, confirm? }')
        return cards.setSecret(second, fourth, body.value, body.confirm)
      }
      if (method === 'DELETE') return cards.removeSecret(second, fourth)
      throw badMethod('PUT、DELETE')
    }
    if (head === 'cards' && segments.length === 3 && third === 'runs') {
      if (method !== 'GET') throw badMethod('GET')
      // 先确认卡片存在：不存在的 id 应该是 404，而不是一个空列表
      const { id } = cards.spec(second)
      return { list: must('runs', '运行记录').list(id) }
    }
    if (head === 'cards' && segments.length === 5 && third === 'files') {
      if (method !== 'GET' && method !== 'HEAD') throw badMethod('GET')
      // 卡片不存在、数据源不是已授权的相册、文件名不合规、文件不在目录里……一律 404，不透露是哪一步没过
      let card = null
      try { card = cards.spec(second) } catch {}
      const image = card ? await findCardImage({ card, sourceId: fourth, name: segments[4], authz: rt.authz }) : null
      if (!image) throw apiError(404, CODE_NOT_FOUND, '文件不存在')
      return { [RAW]: res => sendImage(res, image, { head: method === 'HEAD' }) }
    }
    if (head === 'projects' && segments.length === 1) {
      if (method !== 'GET') throw badMethod('GET')
      // 宿主没有工作区服务时就是空列表，页面据此不显示项目筛选
      return { list: rt.projects ? rt.projects.list() : [] }
    }
    if (head === 'projects' && segments.length === 2 && second === 'resolve') {
      if (method !== 'GET') throw badMethod('GET')
      const sessionId = query.get('sessionId')
      if (!sessionId) throw apiError(400, CODE_BAD_REQUEST, '缺少 sessionId')
      return { projectId: rt.projects ? rt.projects.resolve(sessionId) : null }
    }
    if (head === 'authz' && segments.length === 1) {
      if (method !== 'GET') throw badMethod('GET')
      const titles = new Map(cards.list().map(item => [item.card.id, item.card.title]))
      const list = must('authz', '授权功能').listGrants().map(grant => ({
        cardId: grant.cardId,
        cardTitle: titles.get(grant.cardId) ?? '',
        kind: grant.kind,
        where: grant.where,
        value: grant.value,
        grantedAt: grant.grantedAt,
        fingerprint: grant.fingerprint
      }))
      return { list }
    }
    if (head === 'notifications' && segments.length === 1) {
      const center = must('notify', '通知中心')
      if (method === 'GET') return center.list()
      if (method === 'DELETE') return center.clear()
      throw badMethod('GET、DELETE')
    }
    if (head === 'notifications' && segments.length === 2 && second === 'read') {
      if (method !== 'POST') throw badMethod('POST')
      const body = await readObjectBody(req, '{ ids?, all? }')
      if (body.ids !== undefined && !(Array.isArray(body.ids) && body.ids.every(id => typeof id === 'string'))) throw apiError(400, CODE_BAD_REQUEST, 'ids 必须是字符串数组')
      if (body.all !== undefined && typeof body.all !== 'boolean') throw apiError(400, CODE_BAD_REQUEST, 'all 必须是布尔值')
      return must('notify', '通知中心').markRead({ ids: body.ids, all: body.all })
    }
    if (head === 'settings' && segments.length === 1) {
      if (method === 'GET') return settingsView()
      if (method === 'PUT') {
        must('settings', '设置功能').update(await readApiBody(req))
        return settingsView()
      }
      throw badMethod('GET、PUT')
    }
    if (head === 'settings' && segments.length === 2 && second === 'smtp-password') {
      if (method !== 'PUT') throw badMethod('PUT')
      const secrets = must('secrets', '密钥功能')
      const body = await readObjectBody(req, '{ value }')
      if (typeof body.value !== 'string') throw apiError(400, CODE_BAD_REQUEST, 'value 必须是字符串（空串表示清除）')
      try {
        if (body.value === '') await secrets.remove(null, SMTP_PASSWORD)
        else await secrets.set(null, SMTP_PASSWORD, body.value)
      } catch (err) {
        throw apiError(400, CODE_BAD_REQUEST, err?.message || '密码保存失败')
      }
      return { smtpPasswordSet: secrets.has(null, SMTP_PASSWORD) }
    }
    if (head === 'settings' && segments.length === 2 && second === 'smtp-test') {
      if (method !== 'POST') throw badMethod('POST')
      const mailer = must('mailer', '邮件功能')
      const body = await readObjectBody(req, '{ to }')
      // 发不出去是测试的正常结果，放在 data.ok 里，页面直接把原因显示给用户
      try {
        const sent = await mailer.send({ to: body.to, subject: '魔法卡片测试邮件', text: '这是一封来自 DSH 魔法卡片的测试邮件。收到它说明 SMTP 设置可用。' })
        return { ok: true, message: `已发送给 ${sent.to.join('、')}` }
      } catch (err) {
        return { ok: false, message: err?.message || '发送失败' }
      }
    }
    if (head === 'settings' && segments.length === 2 && second === 'notify-test') {
      if (method !== 'POST') throw badMethod('POST')
      await readOptionalBody(req)
      const { sent } = must('notify', '通知中心').push({ title: '测试通知', body: '这是一条来自魔法卡片的测试通知。', level: 'info' })
      const desktop = await sent
      const tail = desktop.ok ? '系统通知已发出' : `系统通知没有发出：${desktop.skipped ?? desktop.error ?? '未知原因'}`
      return { ok: true, message: `已写入通知中心，${tail}`, desktop }
    }
    if (head === 'sources' && segments.length === 1) {
      if (method !== 'GET') throw badMethod('GET')
      if (!rt.registry) throw apiError(503, CODE_UNAVAILABLE, '数据源注册表未启用')
      return { list: rt.registry.list() }
    }
    if (head === 'sources' && segments.length === 2 && second === 'test') {
      if (method !== 'POST') throw badMethod('POST')
      const body = await readApiBody(req)
      if (!isPlainObject(body)) throw apiError(400, CODE_BAD_REQUEST, '请求体必须是 { type, config } 对象')
      if (typeof body.type !== 'string' || body.type === '') throw apiError(400, CODE_BAD_REQUEST, 'type 必须是字符串')
      // 数据源本身的失败（超时、接口报错等）是试跑的正常结果，放在 data.ok 里，不算接口错误
      // cardId 只对 browser 有意义：它带着用户的登录态，只有那张卡片上已确认过同一个站点才试跑（否则 data.pending 为 true）
      return mustScheduler().testRun({ type: body.type, config: body.config, params: body.params, cardId: body.cardId })
    }
    if (head === 'stats' && segments.length === 1) {
      if (method !== 'GET') throw badMethod('GET')
      return mustScheduler().stats()
    }
    if (head === 'dev' && segments.length === 2 && second === 'selftest') {
      if (method !== 'POST') throw badMethod('POST')
      // 开发期：让页面端的加载探测触发一次自检文件的读取（同一 nonce 只会跑一次）。诊断关闭时不执行
      let on = false
      try { on = rt.diagnostics?.().on === true } catch {}
      return { started: on && typeof rt.runSelfTest === 'function' ? rt.runSelfTest() : false }
    }
    if (head === 'templates' && segments.length === 1) {
      if (method !== 'GET') throw badMethod('GET')
      return { list: listTemplates() }
    }
    if (head === 'models' && segments.length === 1) {
      if (method !== 'GET') throw badMethod('GET')
      // 读不到模型列表是正常结果（available 为 false）：页面据此不显示模型选择，照常按默认模型建卡
      if (!rt.models) return { available: false, reason: '模型列表功能未启用', current: null, list: [] }
      return rt.models.listModels()
    }
    if (head === 'sessions' && segments.length === 1) {
      if (method !== 'POST') throw badMethod('POST')
      if (!rt.sessions) throw apiError(503, CODE_UNAVAILABLE, '会话功能未启用')
      const body = await readApiBody(req)
      if (!isPlainObject(body)) throw apiError(400, CODE_BAD_REQUEST, '请求体必须是 { kind, prompt?, template?, cardId?, projectId?, model? } 对象')
      // 宿主建不了会话、发不出消息都是正常结果（data.sent 为 false），页面会退回「填入草稿」；
      // 带了 model 却没能指定上也是正常结果（data.modelApplied 为 false）
      return rt.sessions.launchCardSession(body)
    }
    if (head === 'export' && segments.length === 1) {
      if (method !== 'GET') throw badMethod('GET')
      const ids = (query.get('ids') || '').split(',').map(id => id.trim()).filter(Boolean)
      // ids 为空等同于没传：导出全部
      return cards.exportCards(ids.length > 0 ? ids : undefined)
    }
    if (head === 'import' && segments.length === 1) {
      if (method === 'POST') return cards.importCards(await readApiBody(req))
      throw badMethod('POST')
    }
    throw apiError(404, CODE_NOT_FOUND, '接口不存在')
  }

  return async function dispatch (req, res) {
    try {
      const { segments, query } = parseTarget(req.url)
      const data = await route(req, segments, query)
      if (isPlainObject(data) && typeof data[RAW] === 'function') await data[RAW](res)
      else ok(res, data)
    } catch (err) {
      // 业务码是整数；Node 的系统错误 code 是字符串（如 ENOENT），不能当业务码用
      const known = Number.isInteger(err?.code)
      const status = Number.isInteger(err?.status) ? err.status : ((known && STATUS_BY_CODE[err.code]) || 500)
      const code = known ? err.code : (status < 500 ? CODE_BAD_REQUEST : CODE_INTERNAL)
      if (status >= 500) {
        // 只记路径：查询串里可能带着会话 id、导出的卡片 id 之类不该进日志的内容
        try { rt.devlog?.write('api.error', { method: req.method, url: String(req.url ?? '').split(/[?#]/)[0], message: err?.stack || String(err) }) } catch {}
      }
      const msg = status >= 500 ? `服务内部错误：${err?.message || String(err)}` : (err?.message || '请求不合法')
      try {
        if (!res.headersSent) send(res, status, { code, msg, data: Array.isArray(err?.errors) ? { errors: err.errors } : null })
        else res.end()
      } catch {}
    }
  }
}

/**
 * 包装处理函数：任何异常都转成统一结构的错误响应，不让异常逃逸到宿主
 * @param {(req: any, res: any, peer?: any) => Promise<void>} handler
 */
function guarded (handler) {
  return async (req, res, peer) => {
    try {
      await handler(req, res, peer)
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status : 500
      try {
        if (!res.headersSent) fail(res, status, err?.message || String(err))
        else res.end()
      } catch {}
    }
  }
}

/**
 * 注册全部接口。路由沿用 webServer 的默认鉴权（required：需要已登录的 Peer，来源校验由宿主 Connection 完成）
 * @param {any} ctx 已注入 webServer 的上下文
 * @param {Parameters<typeof createHandlers>[0]} rt
 * @returns {() => void} 注销全部路由
 */
export function registerRoutes (ctx, rt) {
  const handlers = createHandlers(rt)
  const disposers = []
  const dispose = () => {
    for (const d of disposers.splice(0)) { try { d() } catch {} }
  }
  const add = (pathname, handler) => {
    disposers.push(ctx.webServer.register({ kind: 'exact', path: `${API_BASE}${pathname}`, auth: 'required', handler: guarded(handler) }))
  }
  try {
    add('/health', handlers.health)
    add('/dev/client-hello', handlers.clientHello)
    // 卡片接口带动态路径段，统一走一条前缀路由再自行分发；宿主先匹配精确路由，上面两条不受影响。
    // 前缀不能带结尾斜杠：实测带斜杠时宿主匹配不到任何请求（同宿主里其他插件的前缀也都不带）
    if (rt.cards) {
      disposers.push(ctx.webServer.register({ kind: 'prefix', path: API_BASE, auth: 'required', handler: createApiDispatcher(rt) }))
    }
  } catch (err) {
    dispose()
    throw err
  }
  return dispose
}
