/*
 * @Description: 系统桌面通知：Windows 经系统自带的 Windows PowerShell 调 WinRT 发 Toast，macOS 用 osascript，Linux 用 notify-send。用户文本一律经环境变量或 argv 传入，不拼进脚本
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/desktop.js
 */
import path from 'node:path'
import { decodeOutput, execCapture } from './exec.js'
import { DEFAULT_TOAST_APP_ID } from './settings.js'

/** 发通知的子进程最多跑这么久（正常约 0.2 秒） */
export const DESKTOP_TIMEOUT_MS = 10000
export const DESKTOP_TITLE_MAX = 120
export const DESKTOP_BODY_MAX = 400

const ERROR_TAIL = 300

/**
 * Windows 上执行的脚本。纯 ASCII 的静态文本：标题、正文、来源应用 id 都从环境变量读，
 * 文字经 XML DOM 的 CreateTextNode 写入，所以无论通知内容里有什么字符，都不会被当成脚本或标记解释。
 * 先用 .NET 的 XmlDocument 拼好再交给 WinRT：PowerShell 调 WinRT DOM 对象的方法并不可靠。
 */
export const WINDOWS_TOAST_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
  '[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]',
  '$title = [string]$env:MCX_TOAST_TITLE',
  '$body = [string]$env:MCX_TOAST_BODY',
  '$doc = New-Object System.Xml.XmlDocument',
  "$doc.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text/></binding></visual></toast>')",
  "$binding = $doc.SelectSingleNode('/toast/visual/binding')",
  '[void]$binding.FirstChild.AppendChild($doc.CreateTextNode($title))',
  'if ($body.Length -gt 0) {',
  "  $line = $doc.CreateElement('text')",
  '  [void]$line.AppendChild($doc.CreateTextNode($body))',
  '  [void]$binding.AppendChild($line)',
  '}',
  '$xml = New-Object Windows.Data.Xml.Dom.XmlDocument',
  '$xml.LoadXml($doc.OuterXml)',
  '$toast = New-Object Windows.UI.Notifications.ToastNotification $xml',
  '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier([string]$env:MCX_TOAST_APPID).Show($toast)'
].join('\n')

/** macOS 的脚本同样是静态的：标题与正文作为 argv 传给 on run */
const MAC_SCRIPT = ['on run argv', 'display notification (item 2 of argv) with title (item 1 of argv)', 'end run']

/**
 * 整理成一行可显示的文字：去掉控制字符（XML 不接受，也没法显示）、压掉首尾空白、截到上限
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
function clean (value, max) {
  const text = String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/**
 * 组装发通知要执行的命令（与执行分开，便于测试核对入参）
 * @param {{ title: unknown, body?: unknown, appId?: unknown }} input
 * @param {{ platform?: string, env?: Record<string, string | undefined> }} [options]
 * @returns {{ file: string, args: string[], env?: Record<string, string> } | null} 当前平台不支持时返回 null
 */
export function buildDesktopCommand (input, { platform = process.platform, env = process.env } = {}) {
  const title = clean(input?.title, DESKTOP_TITLE_MAX) || '魔法卡片'
  const body = clean(input?.body, DESKTOP_BODY_MAX)
  if (platform === 'win32') {
    const root = env.SystemRoot || env.windir || 'C:\\Windows'
    const appId = typeof input?.appId === 'string' && input.appId.trim() !== '' ? input.appId.trim() : DEFAULT_TOAST_APP_ID
    return {
      // 必须是系统自带的 Windows PowerShell 5.1：pwsh 7 加载不了这些 WinRT 类型。用绝对路径，不受 PATH 影响
      file: path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WINDOWS_TOAST_SCRIPT, 'utf16le').toString('base64')],
      env: { MCX_TOAST_TITLE: title, MCX_TOAST_BODY: body, MCX_TOAST_APPID: appId }
    }
  }
  if (platform === 'darwin') {
    return { file: 'osascript', args: [...MAC_SCRIPT.flatMap(line => ['-e', line]), '--', title, body] }
  }
  if (platform === 'linux') {
    // -- 之后的内容不再当选项解析，标题以连字符开头也没关系
    return { file: 'notify-send', args: ['--app-name=DSH', '--', title, ...(body ? [body] : [])] }
  }
  return null
}

/**
 * 创建桌面通知发送器
 * @param {{ exec?: typeof execCapture, platform?: string, env?: Record<string, string | undefined>, devlog?: { write: Function } }} [options]
 *   exec 可注入：单元测试用桩代替，绝不真的弹系统通知
 * @returns {(input: { title: string, body?: string, appId?: string | null }) => Promise<{ ok: boolean, ms?: number, error?: string }>}
 *   不抛错：拿不到点击回调，也无从知道用户是否看到，ok 只表示系统接受了这条通知
 */
export function createDesktopNotifier ({ exec = execCapture, platform = process.platform, env = process.env, devlog } = {}) {
  return async function sendDesktop (input) {
    const started = Date.now()
    const command = buildDesktopCommand(input, { platform, env })
    let result
    if (!command) {
      result = { ok: false, error: `当前系统（${platform}）不支持桌面通知` }
    } else {
      try {
        const done = await exec({ file: command.file, args: command.args, env: command.env, timeoutMs: DESKTOP_TIMEOUT_MS })
        if (done.timedOut) result = { ok: false, error: '发送超时' }
        else if (done.code !== 0) result = { ok: false, error: `退出码 ${done.code ?? '未知'}：${decodeOutput(done.stderr).trim().slice(-ERROR_TAIL)}` }
        else result = { ok: true }
      } catch (err) {
        result = { ok: false, error: String(err?.message || err).slice(0, ERROR_TAIL) }
      }
    }
    result.ms = Date.now() - started
    // 失败只记日志：通知中心里已经有这一条，系统通知发不出去不该影响别的
    if (!result.ok) { try { devlog?.write('notify.desktop.failed', { platform, error: result.error }) } catch {} }
    return result
  }
}
