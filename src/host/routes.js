/*
 * @Description: 宿主 HTTP 接口：健康检查与开发期客户端探测上报，响应体统一 { code, msg, data }
 * @Author: Yohann
 * @Date: 2026-12-24 15:00:00
 * @FilePath: /src/host/routes.js
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { API_BASE, PKG_NAME } from './meta.js'

export const MAX_HELLO_BYTES = 16384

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
 * @param {{ version: string, paths: { dataDir: string }, devlog: { write: Function }, dataDirError?: string | null }} rt
 */
export function createHandlers (rt) {
  /** GET /health：返回插件与运行环境的基本信息 */
  async function health (req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, '仅支持 GET')
    ok(res, {
      name: PKG_NAME,
      version: rt.version,
      dataDir: rt.paths.dataDir,
      dataDirError: rt.dataDirError || null,
      node: process.version,
      deps: { cheerio: await probeCheerio() }
    })
  }

  /** POST /dev/client-hello：把客户端探测信息写入 dev.log */
  async function clientHello (req, res, peer) {
    if (req.method !== 'POST') return fail(res, 405, '仅支持 POST')
    if (!String(req.headers['content-type'] || '').includes('application/json')) return fail(res, 415, '请求体必须是 JSON')
    const body = await readJsonBody(req, MAX_HELLO_BYTES)
    const written = rt.devlog.write('client.hello', { peer: peerInfo(peer), body })
    if (!written) return fail(res, 500, 'dev.log 写入失败')
    ok(res, { ok: true })
  }

  return { health, clientHello }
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
  } catch (err) {
    dispose()
    throw err
  }
  return dispose
}
