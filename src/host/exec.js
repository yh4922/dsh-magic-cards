/*
 * @Description: 子进程执行的公共封装：输出上限、超时与取消时杀进程树、Windows 控制台编码兜底、卸载时统一清理
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/exec.js
 */
import { spawn } from 'node:child_process'

export const MAX_OUTPUT_BYTES = 256 * 1024
const MAX_STDERR_BYTES = 8192
// 杀掉进程树后最多再等这么久：孙进程若还攥着管道，close 事件可能迟迟不来
const KILL_GRACE_MS = 500

/** @type {Set<import('node:child_process').ChildProcess>} 还活着的子进程，卸载时统一清理 */
const live = new Set()

/**
 * 把子进程输出解码成字符串。
 * Windows 的 cmd 与系统工具按 OEM 代码页输出（中文系统是 GBK），直接当 UTF-8 解会乱码，
 * 所以先按严格 UTF-8 试，不合法再退到 GBK。
 * @param {Uint8Array} buffer
 * @returns {string}
 */
export function decodeOutput (buffer) {
  // 输出被截断时末尾可能是半个多字节字符，最多回退 3 个字节再试
  for (let cut = 0; cut <= 3 && cut <= buffer.length; cut++) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, buffer.length - cut))
    } catch {}
  }
  if (process.platform === 'win32') {
    try { return new TextDecoder('gbk').decode(buffer) } catch {}
  }
  return Buffer.from(buffer).toString('utf8')
}

/**
 * 杀掉子进程及其后代。
 * Windows 上必须用 taskkill /T：先杀掉外层的 cmd，内层进程就成了孤儿，再也找不回来。
 * @param {import('node:child_process').ChildProcess} child
 */
export function killTree (child) {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      killer.on('error', () => { try { child.kill() } catch {} })
      killer.unref()
    } catch {
      try { child.kill() } catch {}
    }
    return
  }
  // POSIX 下子进程以独立进程组启动，负的 pid 表示整个组
  try { process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch {} }
}

/**
 * 杀掉所有还在运行的子进程（插件卸载时调用）
 * @returns {number} 处理的进程数
 */
export function killAllChildren () {
  const count = live.size
  for (const child of live) killTree(child)
  live.clear()
  return count
}

/**
 * 运行一个子进程并收集输出。正常结束、超时、被取消、输出超限都会 resolve，由调用方按标记决定怎么报错；
 * 只有进程起不来（命令不存在等）才 reject。
 * @param {{ file: string, args?: string[], shell?: boolean, cwd?: string, env?: Record<string, string>, timeoutMs: number, maxBytes?: number, maxErrBytes?: number, input?: string, signal?: AbortSignal }} options
 *   shell 为 true 时 file 是整条命令行，交给系统 shell 解释；env 是在当前进程环境之上追加的变量；
 *   input 给了就写进标准输入后关闭（不给则标准输入直接关闭）；maxErrBytes 是标准错误保留的字节数，超出的部分丢弃、不结束进程
 * @returns {Promise<{ code: number | null, stdout: Buffer, stderr: Buffer, truncated: boolean, timedOut: boolean, aborted: boolean, ms: number }>}
 */
export function execCapture ({ file, args = [], shell = false, cwd, env, timeoutMs, maxBytes = MAX_OUTPUT_BYTES, maxErrBytes = MAX_STDERR_BYTES, input, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('已取消'))
    const started = Date.now()
    let child
    try {
      child = spawn(file, shell ? [] : args, {
        shell,
        cwd: cwd || undefined,
        env: env ? { ...process.env, ...env } : undefined,
        windowsHide: true,
        stdio: [typeof input === 'string' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32'
      })
    } catch (err) {
      return reject(new Error(`进程启动失败：${err?.message || String(err)}`))
    }
    live.add(child)
    if (typeof input === 'string' && child.stdin) {
      // 进程提前退出时写入会报 EPIPE：结果由 close / error 事件决定，这里不能让它变成未处理的异常
      child.stdin.on('error', () => {})
      try { child.stdin.end(input, 'utf8') } catch {}
    }
    const out = []
    const errs = []
    let size = 0
    let errSize = 0
    let truncated = false
    let timedOut = false
    let aborted = false
    let settled = false
    let graceTimer = null

    const cleanup = () => {
      clearTimeout(timer)
      clearTimeout(graceTimer)
      signal?.removeEventListener('abort', onAbort)
    }
    const done = code => {
      if (settled) return
      settled = true
      cleanup()
      resolve({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(errs), truncated, timedOut, aborted, ms: Date.now() - started })
    }
    const stop = () => {
      killTree(child)
      if (graceTimer) return
      graceTimer = setTimeout(() => done(null), KILL_GRACE_MS)
      graceTimer.unref?.()
    }
    const timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
    timer.unref?.()
    const onAbort = () => { aborted = true; stop() }
    signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout.on('data', chunk => {
      if (truncated) return
      const room = maxBytes - size
      if (chunk.length > room) {
        out.push(chunk.subarray(0, room))
        size = maxBytes
        truncated = true
        stop()
      } else {
        out.push(chunk)
        size += chunk.length
      }
    })
    child.stderr.on('data', chunk => {
      const room = maxErrBytes - errSize
      if (room <= 0) return
      errs.push(chunk.subarray(0, room))
      errSize += Math.min(room, chunk.length)
    })
    child.on('exit', () => live.delete(child))
    child.on('error', err => {
      live.delete(child)
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(`进程启动失败：${err?.message || String(err)}`))
    })
    child.on('close', code => done(code))
  })
}
