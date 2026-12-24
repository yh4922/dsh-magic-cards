/*
 * @Description: 插件设置：通知开关、AI 每日次数上限与当日用量、SMTP 账号（密码走密钥模块）、EGO 浏览器命令行位置、开发期诊断开关，存 settings.json
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/settings.js
 */
import fs from 'node:fs'
import { AI_DAILY_DEFAULT } from '../shared/limits.js'
import { cloneJson, isPlainObject } from '../shared/util.js'
import { createJsonFile } from './jsonfile.js'

export const SETTINGS_VERSION = 1
/** AI 每日次数上限可设置的最大值 */
export const AI_DAILY_MAX = 1000
/** Windows 上系统通知缺省的来源应用：系统自带的 Windows PowerShell（通知的来源会显示成它） */
export const DEFAULT_TOAST_APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'

const TEXT_MAX = 255
const PATH_MAX = 1024
/** 设置里的各个段：读入与部分更新都按这份名单逐段处理 */
const SECTIONS = ['notify', 'ai', 'smtp', 'browser', 'dev']

/** 缺省设置 */
export function defaultSettings () {
  return {
    notify: { desktop: true, toast: true, desktopAppId: null },
    ai: { dailyLimit: AI_DAILY_DEFAULT },
    smtp: { host: '', port: 465, secure: true, user: '', from: '' },
    // egoPath 为空表示按默认位置找 EGO lite 的命令行
    browser: { egoPath: '' },
    // 开发期诊断（页面加载探测、自检）缺省关闭：正式使用时不该往日志里写这些
    dev: { diagnostics: false }
  }
}

/**
 * 带业务码的入参错误（接口层按码映射成 400）
 * @param {string} message
 */
function badRequest (message) {
  const err = new Error(message)
  err.code = 1400
  return err
}

/** 本地日期（YYYY-MM-DD）：每日次数按用户所在时区的自然日清零 */
function localDay (time) {
  const date = new Date(time)
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * 把一份部分更新合并进设置，逐项校验类型与范围。任何一项不合法都抛错，一项都不改
 * @param {ReturnType<typeof defaultSettings>} current
 * @param {unknown} patch
 * @returns {ReturnType<typeof defaultSettings>} 新的设置对象
 */
export function mergeSettings (current, patch) {
  if (!isPlainObject(patch)) throw badRequest('设置必须是对象')
  const next = cloneJson(current)
  const section = name => {
    if (patch[name] === undefined) return null
    if (!isPlainObject(patch[name])) throw badRequest(`${name} 必须是对象`)
    return patch[name]
  }
  const bool = (value, path) => {
    if (typeof value !== 'boolean') throw badRequest(`${path} 必须是布尔值`)
    return value
  }
  const text = (value, path, max = TEXT_MAX) => {
    if (typeof value !== 'string') throw badRequest(`${path} 必须是字符串`)
    const trimmed = value.trim()
    if (trimmed.length > max) throw badRequest(`${path} 不能超过 ${max} 个字符`)
    // 换行会被当成邮件头或命令行的分隔，一律不收
    if (/[\r\n]/.test(trimmed)) throw badRequest(`${path} 不能包含换行`)
    return trimmed
  }
  const int = (value, path, min, max) => {
    if (!Number.isInteger(value) || value < min || value > max) throw badRequest(`${path} 必须是 ${min}–${max} 的整数`)
    return value
  }

  const notify = section('notify')
  if (notify) {
    if (notify.desktop !== undefined) next.notify.desktop = bool(notify.desktop, 'notify.desktop')
    if (notify.toast !== undefined) next.notify.toast = bool(notify.toast, 'notify.toast')
    if (notify.desktopAppId !== undefined) {
      const appId = notify.desktopAppId === null ? '' : text(notify.desktopAppId, 'notify.desktopAppId')
      next.notify.desktopAppId = appId === '' ? null : appId
    }
  }
  const ai = section('ai')
  if (ai && ai.dailyLimit !== undefined) next.ai.dailyLimit = int(ai.dailyLimit, 'ai.dailyLimit', 0, AI_DAILY_MAX)
  const smtp = section('smtp')
  if (smtp) {
    if (smtp.host !== undefined) next.smtp.host = text(smtp.host, 'smtp.host')
    if (smtp.port !== undefined) next.smtp.port = int(smtp.port, 'smtp.port', 1, 65535)
    if (smtp.secure !== undefined) next.smtp.secure = bool(smtp.secure, 'smtp.secure')
    if (smtp.user !== undefined) next.smtp.user = text(smtp.user, 'smtp.user')
    if (smtp.from !== undefined) next.smtp.from = text(smtp.from, 'smtp.from')
  }
  const browser = section('browser')
  if (browser && browser.egoPath !== undefined) {
    // 这个值之后会被当作可执行文件去运行：只收绝对路径，免得按当前目录或 PATH 找到别的同名程序
    const egoPath = browser.egoPath === null ? '' : text(browser.egoPath, 'browser.egoPath', PATH_MAX)
    if (egoPath !== '' && !/^([a-zA-Z]:[\\/]|[\\/])/.test(egoPath)) throw badRequest('browser.egoPath 必须是绝对路径（留空表示按默认位置查找）')
    next.browser.egoPath = egoPath
  }
  const dev = section('dev')
  if (dev && dev.diagnostics !== undefined) next.dev.diagnostics = bool(dev.diagnostics, 'dev.diagnostics')
  return next
}

/**
 * 开发期诊断（页面加载探测上报、自检）当前是否开启。
 * 设置里的开关缺省关闭；数据目录下有标记文件时强制视为开启，开发机靠它保持开启而不必改设置文件
 * @param {{ get: () => { dev?: { diagnostics?: boolean } } } | null | undefined} settings
 * @param {string} [flagFile] 标记文件的绝对路径
 * @returns {{ on: boolean, forced: boolean }} forced 表示是标记文件让它开启的
 */
export function diagnosticsState (settings, flagFile) {
  let forced = false
  try { forced = typeof flagFile === 'string' && flagFile !== '' && fs.existsSync(flagFile) } catch {}
  let enabled = false
  try { enabled = settings?.get()?.dev?.diagnostics === true } catch {}
  return { on: forced || enabled, forced }
}

/**
 * 创建设置模块
 * @param {{ file?: string, devlog?: { write: Function }, now?: () => number }} [options] 不给 file 时只在内存里保存（单元测试用）
 */
export function createSettings ({ file, devlog, now = Date.now } = {}) {
  let settings = defaultSettings()
  let usage = { day: '', count: 0 }
  const store = file
    ? createJsonFile({ file, devlog, label: 'settings', snapshot: () => ({ version: SETTINGS_VERSION, settings, aiUsage: usage }) })
    : null

  /**
   * 从磁盘读入（同步，只在启动时调用）。文件里不合法的项丢弃，其余照用
   * @returns {ReturnType<typeof defaultSettings>}
   */
  function load () {
    settings = defaultSettings()
    usage = { day: '', count: 0 }
    const json = store?.read()
    if (isPlainObject(json) && isPlainObject(json.settings)) {
      // 逐段合并：某一段被手改坏了，不该连带丢掉其余设置
      for (const name of SECTIONS) {
        if (!isPlainObject(json.settings[name])) continue
        for (const key of Object.keys(json.settings[name])) {
          try { settings = mergeSettings(settings, { [name]: { [key]: json.settings[name][key] } }) } catch {}
        }
      }
    }
    if (isPlainObject(json?.aiUsage) && typeof json.aiUsage.day === 'string' && Number.isInteger(json.aiUsage.count) && json.aiUsage.count >= 0) {
      usage = { day: json.aiUsage.day, count: json.aiUsage.count }
    }
    return get()
  }

  /**
   * 当前设置（副本）
   * @returns {ReturnType<typeof defaultSettings>}
   */
  function get () {
    return cloneJson(settings)
  }

  /**
   * 部分更新。不合法时抛带业务码 1400 的错误，设置保持不变
   * @param {unknown} patch
   * @returns {ReturnType<typeof defaultSettings>} 更新后的设置
   */
  function update (patch) {
    settings = mergeSettings(settings, patch)
    store?.touch()
    return get()
  }

  /**
   * 今天已经用掉的 AI 次数
   * @returns {number}
   */
  function aiUsedToday () {
    return usage.day === localDay(now()) ? usage.count : 0
  }

  /**
   * 占用一次 AI 额度。达到每日上限时不占用并返回 false
   * @returns {boolean}
   */
  function consumeAi () {
    const day = localDay(now())
    if (usage.day !== day) usage = { day, count: 0 }
    if (usage.count >= settings.ai.dailyLimit) return false
    usage.count++
    store?.touch()
    return true
  }

  return { load, get, update, aiUsedToday, consumeAi, flushSync: () => store?.flushSync() ?? true, close: () => store?.close() ?? true }
}
