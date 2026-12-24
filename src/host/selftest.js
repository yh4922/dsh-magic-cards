/*
 * @Description: 开发期自检：由数据目录里的 dev-selftest.json 触发，在真实宿主里直接跑数据源并把结果的形状记入 dev.log
 * @Author: Yohann
 * @Date: 2026-12-24 18:30:00
 * @FilePath: /src/host/selftest.js
 */
import fs from 'node:fs'
import path from 'node:path'

const TIMEOUT_MS = 20000

/**
 * 把任意数据压成「形状」：只留键名、类型与数组长度，不把用户的真实内容写进日志
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
export function shapeOf (value, depth = 0) {
  if (value === null) return 'null'
  if (Array.isArray(value)) {
    if (depth >= 3 || value.length === 0) return `array(${value.length})`
    return { [`array(${value.length})`]: shapeOf(value[0], depth + 1) }
  }
  if (typeof value === 'object') {
    if (depth >= 3) return 'object'
    const out = {}
    for (const key of Object.keys(value).slice(0, 24)) out[key] = shapeOf(value[key], depth + 1)
    return out
  }
  if (typeof value === 'number') return Number.isFinite(value) ? `number(${Math.round(value * 100) / 100})` : 'number(NaN)'
  if (typeof value === 'string') return `string(${value.length})`
  return typeof value
}

/**
 * 读取触发文件。格式：{ "nonce": "任意串", "cases": [{ "type": "system", "config": {...}, "repeat": 2, "gapMs": 1500 }] }
 * 同一个 nonce 只跑一次：跑完把 nonce 记到同目录的 dev-selftest.done，热加载不会反复执行
 * @param {string} dataDir
 * @returns {{ nonce: string, cases: any[] } | null}
 */
function readPlan (dataDir) {
  try {
    const plan = JSON.parse(fs.readFileSync(path.join(dataDir, 'dev-selftest.json'), 'utf8'))
    if (!plan || typeof plan.nonce !== 'string' || !Array.isArray(plan.cases)) return null
    let done = ''
    try { done = fs.readFileSync(path.join(dataDir, 'dev-selftest.done'), 'utf8').trim() } catch {}
    if (done === plan.nonce) return null
    return plan
  } catch {
    return null
  }
}

/**
 * 有新的触发文件就跑一遍自检，没有就什么都不做
 * @param {{ registry: { run: Function }, devlog: { write: Function }, ctx: any, paths: { dataDir: string } }} deps
 * @returns {() => void} 清理函数：中止还没跑完的用例
 */
export function startSelfTest ({ registry, devlog, ctx, paths }) {
  const plan = readPlan(paths.dataDir)
  if (!plan) return () => {}
  const controller = new AbortController()
  const sleep = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.() })
  ;(async () => {
    try { fs.writeFileSync(path.join(paths.dataDir, 'dev-selftest.done'), plan.nonce, 'utf8') } catch {}
    devlog.write('selftest.start', { nonce: plan.nonce, cases: plan.cases.length })
    for (const item of plan.cases.slice(0, 30)) {
      const repeat = Math.min(Math.max(Number(item?.repeat) || 1, 1), 5)
      for (let round = 1; round <= repeat; round++) {
        if (controller.signal.aborted) return
        const startedAt = Date.now()
        const timeout = AbortSignal.timeout(TIMEOUT_MS)
        const signal = AbortSignal.any([controller.signal, timeout])
        try {
          const data = await registry.run(item.type, item.config ?? {}, { signal, devlog, ctx, paths })
          devlog.write('selftest.case', { type: item.type, label: item.label ?? null, round, ok: true, ms: Date.now() - startedAt, shape: shapeOf(data) })
        } catch (err) {
          devlog.write('selftest.case', { type: item.type, label: item.label ?? null, round, ok: false, ms: Date.now() - startedAt, error: String(err?.message ?? err).slice(0, 300) })
        }
        if (round < repeat) await sleep(Math.min(Number(item?.gapMs) || 1000, 5000))
      }
    }
    devlog.write('selftest.done', { nonce: plan.nonce })
  })().catch(err => { try { devlog.write('selftest.failed', { message: String(err?.message ?? err) }) } catch {} })
  return () => controller.abort()
}
