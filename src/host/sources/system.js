/*
 * @Description: system 数据源：CPU、内存、磁盘、网络速率、运行时长、负载、进程内存排行。只采集卡片请求的指标
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/sources/system.js
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import { DISK_PATHS_MAX } from '../../shared/limits.js'
import { isPlainObject } from '../../shared/util.js'
import { decodeOutput, execCapture } from '../exec.js'
import { clampInt } from '../fetching.js'

export const METRICS = ['cpu', 'mem', 'disk', 'net', 'uptime', 'load', 'procs']
const DEFAULT_METRICS = ['cpu', 'mem']
// 两次采样挨得太近时差值没有意义（分母只有几个时钟滴答），直接沿用上一次的结果
const MIN_GAP_MS = 500
/** 进程列表在 Windows 上要起 tasklist（数百毫秒），结果至少缓存这么久 */
export const PROCS_CACHE_MS = 10000
const PROCS_KEEP = 20
const PROCS_DEFAULT = 5
const DISK_MAX = DISK_PATHS_MAX
const DISK_LOCAL_TEXT = '只支持本机磁盘上的绝对路径'
const TOOL_TIMEOUT_MS = 8000
const UINT32 = 2 ** 32

/**
 * 进程级的采样状态：CPU 使用率与网络速率都要靠「和上一次的差值」算出来。
 * 多张卡片共用同一份，采样间隔即相邻两次调用的间隔。
 */
const state = { cpu: null, net: null, netPending: null, procs: null, procsPending: null }
// 已经记过日志的指标：系统卡片每两秒采一次，同一个原因不重复写
const warned = new Set()

/** 清空采样状态（插件卸载时调用；测试里用来回到「首次采样」） */
export function resetSystemState () {
  state.cpu = null
  state.net = null
  state.netPending = null
  state.procs = null
  state.procsPending = null
  warned.clear()
}

const round = (value, digits = 1) => {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/**
 * CPU 总使用率（%）。首次采样没有可比较的基准，返回 null
 * @returns {number | null}
 */
function sampleCpu () {
  const now = Date.now()
  const prev = state.cpu
  if (prev && now - prev.at < MIN_GAP_MS) return prev.value
  let idle = 0
  let total = 0
  for (const cpu of os.cpus()) {
    for (const key of Object.keys(cpu.times)) total += cpu.times[key]
    idle += cpu.times.idle
  }
  let value = null
  if (prev && total > prev.total) {
    value = round(Math.min(100, Math.max(0, 100 * (1 - (idle - prev.idle) / (total - prev.total)))))
  }
  state.cpu = { idle, total, at: now, value }
  return value
}

/** 内存：已用 / 总量 / 百分比（字节） */
function sampleMem () {
  const total = os.totalmem()
  const free = os.freemem()
  const used = Math.max(0, total - free)
  return { total, free, used, percent: total > 0 ? round(100 * used / total) : null }
}

/**
 * 把盘符写法补成可以 statfs 的路径：'C'、'c:' 都当作 'C:\'
 * @param {string} raw
 * @returns {string}
 */
function diskPath (raw) {
  const text = raw.trim()
  if (process.platform === 'win32' && /^[A-Za-z]:?$/.test(text)) return `${text[0].toUpperCase()}:\\`
  return text
}

/**
 * 是否为本机磁盘上的绝对路径。
 * system 数据源不需要授权就会执行，路径又来自规格：放行 UNC（\\主机\共享）的话，
 * 一张卡片就能让这台电脑定时去连任意主机（Windows 还会带上当前用户的凭据去认证）。设备前缀（\\?\、\\.\）同理不接受
 * @param {string} target 已经过 diskPath 整理的路径
 * @param {string} [platform]
 * @returns {boolean}
 */
export function isLocalDiskPath (target, platform = process.platform) {
  if (typeof target !== 'string' || target === '') return false
  if (/^[\\/]{2}/.test(target) || target.includes('\\\\?\\') || target.includes('\\\\.\\')) return false
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(target)
  return target.startsWith('/')
}

/**
 * 磁盘用量。单个路径取不到只影响这一项
 * @param {unknown} paths
 * @returns {Promise<Array<{ path: string, total: number | null, free: number | null, used: number | null, percent: number | null, error?: string }>>}
 */
async function sampleDisk (paths) {
  const fallback = process.platform === 'win32' ? [`${(process.env.SystemDrive || 'C:').slice(0, 2)}\\`] : ['/']
  const wanted = (Array.isArray(paths) ? paths : (typeof paths === 'string' ? [paths] : []))
    .filter(item => typeof item === 'string' && item.trim() !== '')
    .slice(0, DISK_MAX)
  const list = wanted.length > 0 ? wanted : fallback
  return Promise.all(list.map(async raw => {
    const target = diskPath(raw)
    if (!isLocalDiskPath(target)) return { path: target, total: null, free: null, used: null, percent: null, error: DISK_LOCAL_TEXT }
    try {
      const stat = await fsp.statfs(target)
      const total = stat.blocks * stat.bsize
      // bavail 是普通用户可用的空间，比 bfree 更接近用户在资源管理器里看到的数字
      const free = stat.bavail * stat.bsize
      const used = Math.max(0, total - free)
      return { path: target, total, free, used, percent: total > 0 ? round(100 * used / total) : null }
    } catch (err) {
      return { path: target, total: null, free: null, used: null, percent: null, error: err?.code || err?.message || String(err) }
    }
  }))
}

/**
 * 读取网卡累计收发字节数
 * @returns {Promise<{ rx: number, tx: number } | null>} 当前平台取不到时为 null
 */
async function readNetCounters () {
  if (process.platform === 'linux') {
    const text = await fsp.readFile('/proc/net/dev', 'utf8')
    let rx = 0
    let tx = 0
    for (const line of text.split('\n').slice(2)) {
      const [name, rest] = line.split(':')
      if (!rest || name.trim() === 'lo') continue
      const cols = rest.trim().split(/\s+/)
      rx += Number(cols[0]) || 0
      tx += Number(cols[8]) || 0
    }
    return { rx, tx }
  }
  if (process.platform === 'win32') {
    // netstat -e 是系统自带工具里启动最快的（约 20–30 毫秒），远快于 PowerShell 与 wmic
    const result = await execCapture({ file: 'netstat', args: ['-e'], timeoutMs: TOOL_TIMEOUT_MS })
    if (result.code !== 0) return null
    // 输出随系统语言变化，不认行名：第一行「文字 + 两个整数」就是字节数
    for (const line of result.stdout.toString('latin1').split(/\r?\n/)) {
      const match = /\D\s+(\d+)\s+(\d+)\s*$/.exec(line)
      if (match) return { rx: Number(match[1]), tx: Number(match[2]) }
    }
    return null
  }
  if (process.platform === 'darwin') {
    const result = await execCapture({ file: 'netstat', args: ['-ib'], timeoutMs: TOOL_TIMEOUT_MS })
    if (result.code !== 0) return null
    let rx = 0
    let tx = 0
    let seen = false
    for (const line of result.stdout.toString('utf8').split('\n')) {
      // 每块网卡有多行，只有 <Link#n> 那行是链路层的总计
      if (!line.includes('<Link#') || line.startsWith('lo')) continue
      const cols = line.trim().split(/\s+/)
      // 没有 MAC 地址的网卡会少一列，从右往左数才稳定
      rx += Number(cols[cols.length - 5]) || 0
      tx += Number(cols[cols.length - 2]) || 0
      seen = true
    }
    return seen ? { rx, tx } : null
  }
  return null
}

/**
 * 计数器的增量。Windows 的 netstat -e 是 32 位计数器，到 4GB 会回绕
 * @param {number} current
 * @param {number} previous
 * @returns {number | null} 无法解释的回退（如网卡重置）返回 null
 */
function counterDelta (current, previous) {
  if (current >= previous) return current - previous
  return previous < UINT32 && current < UINT32 ? current + UINT32 - previous : null
}

/**
 * 网络上下行速率（字节/秒）。首次采样只有累计值，速率为 null
 * @returns {Promise<{ rx: number | null, tx: number | null, rxTotal: number, txTotal: number } | null>}
 */
async function sampleNet () {
  if (state.net && Date.now() - state.net.at < MIN_GAP_MS) return state.net.value
  // 同时到达的调用共用一次读取，否则后一个的时间差接近 0，速率会算飞
  if (!state.netPending) {
    state.netPending = (async () => {
      const counters = await readNetCounters()
      if (!counters) return null
      const now = Date.now()
      const prev = state.net
      const value = { rx: null, tx: null, rxTotal: counters.rx, txTotal: counters.tx }
      if (prev && now > prev.at) {
        const seconds = (now - prev.at) / 1000
        const rx = counterDelta(counters.rx, prev.rx)
        const tx = counterDelta(counters.tx, prev.tx)
        value.rx = rx === null ? null : Math.round(rx / seconds)
        value.tx = tx === null ? null : Math.round(tx / seconds)
      }
      state.net = { rx: counters.rx, tx: counters.tx, at: now, value }
      return value
    })().finally(() => { state.netPending = null })
  }
  return state.netPending
}

/**
 * 读取全部进程的名称与常驻内存
 * @returns {Promise<Array<{ name: string, pid: number, mem: number }> | null>}
 */
async function readProcs () {
  if (process.platform === 'win32') {
    // tasklist 比 PowerShell 的 Get-Process 启动快得多；CSV 无表头输出便于解析
    const result = await execCapture({ file: 'tasklist', args: ['/FO', 'CSV', '/NH'], timeoutMs: TOOL_TIMEOUT_MS, maxBytes: 1024 * 1024 })
    if (result.code !== 0) return null
    const list = []
    for (const line of decodeOutput(result.stdout).split(/\r?\n/)) {
      const cols = [...line.matchAll(/"([^"]*)"/g)].map(match => match[1])
      if (cols.length < 5) continue
      const pid = Number(cols[1])
      // 内存列形如 "12,345 K"，千分位符号随系统区域变化，只留数字
      const kb = Number(cols[4].replace(/\D/g, ''))
      if (!Number.isFinite(pid) || pid === 0 || !Number.isFinite(kb)) continue
      list.push({ name: cols[0], pid, mem: kb * 1024 })
    }
    return list
  }
  if (process.platform === 'linux') {
    const names = (await fsp.readdir('/proc')).filter(name => /^\d+$/.test(name))
    const list = await Promise.all(names.map(async pid => {
      try {
        const text = await fsp.readFile(`/proc/${pid}/status`, 'utf8')
        const rss = /^VmRSS:\s+(\d+)\s+kB/m.exec(text)
        // 内核线程没有 VmRSS，不占用户内存，不列
        if (!rss) return null
        return { name: (/^Name:\s+(.*)$/m.exec(text)?.[1] || '').trim(), pid: Number(pid), mem: Number(rss[1]) * 1024 }
      } catch {
        // 进程在枚举后退出了
        return null
      }
    }))
    return list.filter(Boolean)
  }
  if (process.platform === 'darwin') {
    const result = await execCapture({ file: 'ps', args: ['-axo', 'pid=,rss=,comm='], timeoutMs: TOOL_TIMEOUT_MS, maxBytes: 1024 * 1024 })
    if (result.code !== 0) return null
    const list = []
    for (const line of result.stdout.toString('utf8').split('\n')) {
      const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
      if (match) list.push({ name: match[3].trim().split('/').pop(), pid: Number(match[1]), mem: Number(match[2]) * 1024 })
    }
    return list
  }
  return null
}

/**
 * 内存占用最高的进程
 * @param {number} top 返回前几名
 * @returns {Promise<Array<{ name: string, pid: number, mem: number, percent: number | null }> | null>}
 */
async function sampleProcs (top) {
  if (!state.procs || Date.now() - state.procs.at >= PROCS_CACHE_MS) {
    if (!state.procsPending) {
      state.procsPending = (async () => {
        const all = await readProcs()
        if (!all) return null
        const total = os.totalmem()
        const list = all.sort((a, b) => b.mem - a.mem).slice(0, PROCS_KEEP)
          .map(item => ({ ...item, percent: total > 0 ? round(100 * item.mem / total) : null }))
        state.procs = { at: Date.now(), list }
        return list
      })().finally(() => { state.procsPending = null })
    }
    const fresh = await state.procsPending
    if (!fresh) return null
  }
  return state.procs.list.slice(0, top)
}

export default {
  type: 'system',
  describe: {
    summary: '本机系统信息：CPU、内存、磁盘、网络速率、运行时长、负载、进程内存排行。只采集 metrics 里列出的指标',
    config: [
      { key: 'metrics', type: 'string[]', required: false, description: "要采集的指标，可选 cpu、mem、disk、net、uptime、load、procs；缺省 ['cpu', 'mem']" },
      { key: 'paths', type: 'string[]', required: false, description: 'disk 指标要查看的盘符或路径（最多 8 个），只接受本机磁盘上的绝对路径，不接受网络路径（\\\\主机\\共享）；缺省为系统盘（Windows）或 /' },
      { key: 'top', type: 'number', required: false, description: 'procs 指标返回内存占用前几名，缺省 5，上限 20' }
    ],
    output: '{ cpu: 使用率百分比（首次采样为 null）, mem: { total, free, used, percent }, disk: [{ path, total, free, used, percent }], net: { rx, tx（字节/秒，首次采样为 null）, rxTotal, txTotal }, uptime: 秒, load: [1 分钟, 5 分钟, 15 分钟]（Windows 恒为 0）, procs: [{ name, pid, mem, percent }] }。容量单位均为字节；只包含请求的指标，当前平台取不到的指标为 null'
  },
  /**
   * @param {any} config
   * @param {{ devlog?: { write: Function } }} env
   * @returns {Promise<Record<string, unknown>>}
   */
  async run (config, { devlog } = {}) {
    const source = isPlainObject(config) ? config : {}
    const listed = Array.isArray(source.metrics) ? source.metrics : (typeof source.metrics === 'string' ? [source.metrics] : [])
    const metrics = listed.length > 0 ? [...new Set(listed)] : DEFAULT_METRICS
    const unknown = metrics.find(name => !METRICS.includes(name))
    if (unknown !== undefined) throw new Error(`不支持的指标：${String(unknown)}（可选 ${METRICS.join('、')}）`)

    const readers = {
      cpu: () => sampleCpu(),
      mem: () => sampleMem(),
      disk: () => sampleDisk(source.paths),
      net: () => sampleNet(),
      uptime: () => Math.floor(os.uptime()),
      load: () => os.loadavg().map(value => round(value, 2)),
      procs: () => sampleProcs(clampInt(source.top, { min: 1, max: PROCS_KEEP, fallback: PROCS_DEFAULT }))
    }
    const out = {}
    await Promise.all(metrics.map(async name => {
      try {
        out[name] = await readers[name]()
      } catch (err) {
        // 单个指标取不到不该让整张卡片报错
        out[name] = null
        if (!warned.has(name)) {
          warned.add(name)
          try { devlog?.write('source.system.metric.failed', { metric: name, message: err?.message || String(err) }) } catch {}
        }
      }
    }))
    // 按请求的顺序输出，结果稳定
    return Object.fromEntries(metrics.map(name => [name, out[name] ?? null]))
  }
}
