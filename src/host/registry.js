/*
 * @Description: 数据源注册表：按类型登记数据源模块，提供能力清单与统一的执行入口。新增类型只需加一个模块并在这里登记
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/host/registry.js
 */
import { cloneJson } from '../shared/util.js'
import ai from './sources/ai.js'
import browser from './sources/browser.js'
import command from './sources/command.js'
import dsh from './sources/dsh.js'
import file from './sources/file.js'
import html from './sources/html.js'
import http from './sources/http.js'
import rss from './sources/rss.js'
import staticSource from './sources/static.js'
import system from './sources/system.js'

/** 内置数据源，顺序即能力清单里的顺序 */
export const BUILTIN_SOURCES = [staticSource, system, http, html, rss, file, command, dsh, browser, ai]

/**
 * 创建数据源注册表
 * @param {Array<{ type: string, describe: object, run: Function }>} [modules] 缺省为内置数据源；测试可传入桩模块
 * @returns {{
 *   has: (type: string) => boolean,
 *   get: (type: string) => { type: string, describe: object, run: Function } | null,
 *   list: () => Array<{ type: string, describe: object }>,
 *   run: (type: string, config: unknown, env?: object) => Promise<unknown>
 * }}
 */
export function createRegistry (modules = BUILTIN_SOURCES) {
  /** @type {Map<string, { type: string, describe: object, run: Function }>} */
  const byType = new Map()
  for (const mod of modules) {
    if (!mod || typeof mod.type !== 'string' || typeof mod.run !== 'function') throw new Error('数据源模块必须有 type 与 run')
    if (byType.has(mod.type)) throw new Error(`数据源类型 ${mod.type} 重复注册`)
    byType.set(mod.type, mod)
  }

  /**
   * 执行一次数据源。总是返回 Promise：模块同步抛出的错也会变成 rejected，调用方只需处理一种失败形态
   * @param {string} type
   * @param {unknown} config 已展开模板的配置
   * @param {{ signal?: AbortSignal, secrets?: object, devlog?: object, ctx?: any, paths?: object }} [env]
   * @returns {Promise<unknown>}
   */
  async function run (type, config, env = {}) {
    const mod = byType.get(type)
    if (!mod) throw new Error(`未知的数据源类型：${String(type)}`)
    return mod.run(config, env)
  }

  return {
    has: type => byType.has(type),
    get: type => byType.get(type) ?? null,
    list: () => [...byType.values()].map(mod => ({ type: mod.type, describe: cloneJson(mod.describe) })),
    run
  }
}
