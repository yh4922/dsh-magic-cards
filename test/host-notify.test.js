/*
 * @Description: 通知中心测试：上限 200 条、已读与清空、落盘、推送帧发给包括不可见连接在内的所有页面、桌面通知发送函数的入参与开关、各平台的命令组装（全程用桩，不弹系统通知）
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /test/host-notify.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { after, test } from 'node:test'
import WebSocket, { WebSocketServer } from 'ws'
import { buildDesktopCommand, createDesktopNotifier, DESKTOP_BODY_MAX, DESKTOP_TIMEOUT_MS, DESKTOP_TITLE_MAX, WINDOWS_TOAST_SCRIPT } from '../src/host/desktop.js'
import { createNotifyCenter, NOTIFY_BODY_MAX, NOTIFY_LEVELS, NOTIFY_TITLE_MAX } from '../src/host/notify.js'
import { createRealtime, WS_PATH } from '../src/host/realtime.js'
import { createSettings, DEFAULT_TOAST_APP_ID } from '../src/host/settings.js'
import { NOTIFY_KEEP } from '../src/shared/limits.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-notify-'))
const cleanups = []
after(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})
let seq = 0
const tmpFile = name => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, name)
}

/** 桩：代替真正的系统通知发送函数，记下每次的入参 */
function stubDesktop (result = { ok: true }) {
  const calls = []
  const send = async input => { calls.push(input); if (result instanceof Error) throw result; return result }
  return { calls, send }
}

test('notify：push 写入通知中心并返回条目，字段整理、级别兜底、新的在前', async () => {
  let t = Date.parse('2026-12-24T08:00:00.000Z')
  const center = createNotifyCenter({ now: () => t })
  assert.deepEqual(center.list(), { list: [], unread: 0 })
  const frames = []
  const off = center.on(frame => frames.push(frame))

  const first = center.push({ title: '  价格变化 ', body: '现在是 ¥12', level: 'warn', cardId: 'c_1', cardTitle: '显示器' })
  assert.match(first.item.id, /^n_[0-9a-f-]{36}$/)
  assert.deepEqual({ ...first.item, id: 'x' }, { id: 'x', at: '2026-12-24T08:00:00.000Z', title: '价格变化', level: 'warn', read: false, cardId: 'c_1', cardTitle: '显示器', body: '现在是 ¥12' })
  assert.equal(first.unread, 1)
  assert.deepEqual(await first.sent, { ok: false, skipped: '系统通知不可用' }, '没给发送函数时不发系统通知')

  t += 1000
  const second = center.push({ title: '', level: 'fatal', body: '' })
  assert.deepEqual({ title: second.item.title, level: second.item.level }, { title: '（无标题）', level: 'info' })
  assert.equal(Object.hasOwn(second.item, 'body'), false, '空正文不带 body 字段')
  assert.equal(Object.hasOwn(second.item, 'cardId'), false)
  const long = center.push({ title: 'T'.repeat(NOTIFY_TITLE_MAX + 50), body: 'B'.repeat(NOTIFY_BODY_MAX + 50) })
  assert.equal(long.item.title.length, NOTIFY_TITLE_MAX)
  assert.equal(long.item.body.length, NOTIFY_BODY_MAX)
  assert.deepEqual([...NOTIFY_LEVELS], ['info', 'ok', 'warn', 'err'])

  const { list, unread } = center.list()
  assert.equal(unread, 3)
  assert.deepEqual(list.map(item => item.id), [long.item.id, second.item.id, first.item.id], '新的在前')
  list[0].title = '改不到里面'
  assert.notEqual(center.list().list[0].title, '改不到里面', '返回的是副本')
  assert.deepEqual(frames.map(frame => [frame.type, frame.unread, frame.item.id]), [['notify.new', 1, first.item.id], ['notify.new', 2, second.item.id], ['notify.new', 3, long.item.id]])
  off()
  center.push({ title: '退订之后' })
  assert.equal(frames.length, 3)
})

test('notify：只保留最近 200 条；已读（按 id / 全部）与清空，状态变化才发 notify.state', () => {
  const center = createNotifyCenter()
  assert.equal(NOTIFY_KEEP, 200)
  const ids = []
  for (let i = 0; i < NOTIFY_KEEP + 30; i++) ids.push(center.push({ title: `第 ${i} 条` }).item.id)
  let { list, unread } = center.list()
  assert.equal(list.length, NOTIFY_KEEP)
  assert.equal(unread, NOTIFY_KEEP)
  assert.equal(list[0].title, `第 ${NOTIFY_KEEP + 29} 条`)
  assert.equal(list.at(-1).title, '第 30 条', '超出的丢弃最旧的')

  const frames = []
  center.on(frame => frames.push(frame))
  assert.deepEqual(center.markRead({ ids: [ids.at(-1), ids.at(-2), ids[0], 'n_missing', 7] }), { unread: NOTIFY_KEEP - 2 }, '已被挤掉的与不存在的 id 忽略')
  assert.deepEqual(frames, [{ type: 'notify.state', unread: NOTIFY_KEEP - 2 }])
  assert.deepEqual(center.markRead({ ids: [ids.at(-1)] }), { unread: NOTIFY_KEEP - 2 })
  assert.deepEqual(center.markRead({}), { unread: NOTIFY_KEEP - 2 })
  assert.equal(frames.length, 1, '没有变化就不发帧')
  assert.deepEqual(center.list().list.slice(0, 3).map(item => item.read), [true, true, false])

  assert.deepEqual(center.markRead({ all: true }), { unread: 0 })
  assert.deepEqual(frames.at(-1), { type: 'notify.state', unread: 0 })
  center.push({ title: '新的' })
  assert.equal(center.unread(), 1)
  assert.deepEqual(center.clear(), { unread: 0 })
  assert.deepEqual(center.list(), { list: [], unread: 0 })
  assert.deepEqual(frames.at(-1), { type: 'notify.state', unread: 0 })
  const count = frames.length
  center.clear()
  assert.equal(frames.length, count, '本来就是空的，不再发帧')
  ;({ list, unread } = center.list())
  assert.equal(list.length + unread, 0)
})

test('notify：节流落盘到 notifications.json，卸载时同步落盘，重新读入后内容与已读状态都在', () => {
  const file = tmpFile('notifications.json')
  const center = createNotifyCenter({ file })
  assert.deepEqual(center.load(), { count: 0, unread: 0 })
  const a = center.push({ title: '甲', level: 'err', cardId: 'c_1' }).item
  center.push({ title: '乙', body: '正文' })
  center.markRead({ ids: [a.id] })
  assert.equal(fs.existsSync(file), false, '节流窗口内还没写')
  assert.equal(center.flushSync(), true)
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(saved.version, 1)
  assert.equal(saved.items.length, 2)

  const again = createNotifyCenter({ file })
  assert.deepEqual(again.load(), { count: 2, unread: 1 })
  assert.deepEqual(again.list().list, center.list().list)

  fs.writeFileSync(file, 'not json')
  const events = []
  const broken = createNotifyCenter({ file, devlog: { write: event => events.push(event) } })
  assert.deepEqual(broken.load(), { count: 0, unread: 0 })
  assert.deepEqual(events, ['notify.load.failed'])
})

test('notify：按设置调用桌面通知发送函数，入参为标题（带卡片名）、正文与来源应用；开关关闭或单条声明不发时跳过', async () => {
  const settings = createSettings()
  const desktop = stubDesktop({ ok: true, ms: 3 })
  const center = createNotifyCenter({ settings, desktop: desktop.send })

  let pushed = center.push({ title: '降价了', body: '现在是 ¥2999', cardId: 'c_1', cardTitle: '显示器到手价' })
  assert.deepEqual(await pushed.sent, { ok: true, ms: 3 })
  assert.deepEqual(desktop.calls, [{ title: '显示器到手价：降价了', body: '现在是 ¥2999', appId: null }])
  pushed = center.push({ title: '没有卡片的通知' })
  await pushed.sent
  assert.deepEqual(desktop.calls[1], { title: '没有卡片的通知', body: '', appId: null })

  settings.update({ notify: { desktopAppId: 'My.App' } })
  await center.push({ title: '换了来源' }).sent
  assert.equal(desktop.calls[2].appId, 'My.App')

  // 单条声明不发
  pushed = center.push({ title: '只进通知中心', desktop: false })
  assert.deepEqual(await pushed.sent, { ok: false, skipped: '这条通知不发系统通知' })
  // 设置里关掉
  settings.update({ notify: { desktop: false } })
  pushed = center.push({ title: '关掉之后' })
  assert.deepEqual(await pushed.sent, { ok: false, skipped: '系统通知已在设置里关闭' })
  assert.equal(desktop.calls.length, 3)
  assert.equal(center.list().list.length, 5, '不发系统通知不影响通知中心')
})

test('notify：桌面通知发送失败或抛错只记日志，通知中心照常', async () => {
  const events = []
  const devlog = { write: (event, data) => events.push({ event, data }) }
  const failing = createNotifyCenter({ devlog, desktop: stubDesktop(new Error('powershell 不见了')).send })
  const pushed = failing.push({ title: '照常进通知中心' })
  assert.deepEqual(await pushed.sent, { ok: false, error: 'powershell 不见了' })
  assert.equal(failing.list().list.length, 1)
  assert.deepEqual(events.map(item => item.event), ['notify.desktop.failed'])
  const odd = createNotifyCenter({ desktop: async () => undefined })
  assert.deepEqual(await odd.push({ title: 'x' }).sent, { ok: false, error: '发送函数没有返回结果' })
})

test('desktop：Windows 用系统自带的 PowerShell 5.1 绝对路径与编码后的静态脚本，文字只经环境变量传入', () => {
  const nasty = '"; Remove-Item C:\\ -Recurse; $(calc) `whoami` <b>&\'x'
  const command = buildDesktopCommand({ title: nasty, body: `第一行\n${nasty}`, appId: null }, { platform: 'win32', env: { SystemRoot: 'D:\\WinNT' } })
  assert.equal(command.file, 'D:\\WinNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  assert.deepEqual(command.args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand'])
  const script = Buffer.from(command.args[5], 'base64').toString('utf16le')
  assert.equal(script, WINDOWS_TOAST_SCRIPT)
  assert.match(script, /^[\x20-\x7E\n]+$/, '脚本是纯 ASCII 的静态文本')
  assert.equal(script.includes('Remove-Item'), false, '用户文本没有拼进脚本')
  assert.match(script, /CreateTextNode\(\$title\)/)
  assert.match(script, /\$env:MCX_TOAST_TITLE/)
  assert.match(script, /ToastGeneric/)
  assert.deepEqual(command.env, { MCX_TOAST_TITLE: nasty, MCX_TOAST_BODY: `第一行\n${nasty}`, MCX_TOAST_APPID: DEFAULT_TOAST_APP_ID })
  assert.match(DEFAULT_TOAST_APP_ID, /WindowsPowerShell\\v1\.0\\powershell\.exe$/)

  // 来源应用可配置；没有 SystemRoot 时退回缺省目录；标题为空时用插件名；超长截断、控制字符去掉
  const custom = buildDesktopCommand({ title: '', body: 'B'.repeat(DESKTOP_BODY_MAX + 10), appId: ' Contoso.App ' }, { platform: 'win32', env: {} })
  assert.equal(custom.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  assert.equal(custom.env.MCX_TOAST_APPID, 'Contoso.App')
  assert.equal(custom.env.MCX_TOAST_TITLE, '魔法卡片')
  assert.equal(custom.env.MCX_TOAST_BODY.length, DESKTOP_BODY_MAX)
  assert.equal(buildDesktopCommand({ title: 'a\u0000b\u0007c' + 'T'.repeat(DESKTOP_TITLE_MAX) }, { platform: 'win32', env: {} }).env.MCX_TOAST_TITLE.startsWith('abcT'), true)
})

test('desktop：macOS 与 Linux 把文字作为 argv 传入，脚本源码里没有用户文本；其他平台不支持', () => {
  const nasty = '" & do shell script "rm -rf ~" & "'
  const mac = buildDesktopCommand({ title: nasty, body: '正文' }, { platform: 'darwin' })
  assert.equal(mac.file, 'osascript')
  assert.deepEqual(mac.args, ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', '--', nasty, '正文'])
  assert.equal(mac.env, undefined)

  const linux = buildDesktopCommand({ title: '-h 像选项的标题', body: '' }, { platform: 'linux' })
  assert.equal(linux.file, 'notify-send')
  assert.deepEqual(linux.args, ['--app-name=DSH', '--', '-h 像选项的标题'], '标题放在 -- 之后；没有正文就不传')
  assert.deepEqual(buildDesktopCommand({ title: 't', body: 'b' }, { platform: 'linux' }).args.slice(-2), ['t', 'b'])
  assert.equal(buildDesktopCommand({ title: 't' }, { platform: 'aix' }), null)
})

test('desktop：发送器把命令交给可注入的执行函数（超时 10 秒），成功、非零退出、超时、起不来都不抛错', async () => {
  const calls = []
  const events = []
  const devlog = { write: (event, data) => events.push({ event, data }) }
  const make = exec => createDesktopNotifier({ exec: async options => { calls.push(options); return exec(options) }, platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, devlog })
  const done = extra => ({ code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), timedOut: false, aborted: false, truncated: false, ms: 1, ...extra })

  let result = await make(() => done())({ title: '标题', body: '正文', appId: null })
  assert.equal(result.ok, true)
  assert.equal(typeof result.ms, 'number')
  assert.equal(calls[0].file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  assert.equal(calls[0].timeoutMs, DESKTOP_TIMEOUT_MS)
  assert.equal(DESKTOP_TIMEOUT_MS, 10000)
  assert.deepEqual(calls[0].env, { MCX_TOAST_TITLE: '标题', MCX_TOAST_BODY: '正文', MCX_TOAST_APPID: DEFAULT_TOAST_APP_ID })
  assert.equal(calls[0].shell, undefined, '不经 shell')

  result = await make(() => done({ code: 1, stderr: Buffer.from('Exception calling "Show"') }))({ title: 't' })
  assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: '退出码 1：Exception calling "Show"' })
  result = await make(() => done({ code: null, timedOut: true }))({ title: 't' })
  assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: '发送超时' })
  result = await make(() => { throw new Error('进程启动失败：ENOENT') })({ title: 't' })
  assert.deepEqual({ ok: result.ok, error: result.error }, { ok: false, error: '进程启动失败：ENOENT' })
  assert.equal(events.filter(item => item.event === 'notify.desktop.failed').length, 3, '失败只记日志')

  const unsupported = await createDesktopNotifier({ exec: async () => { throw new Error('不该被调用') }, platform: 'sunos' })({ title: 't' })
  assert.equal(unsupported.ok, false)
  assert.match(unsupported.error, /不支持桌面通知/)
})

test('notify + realtime：notify.new 与 notify.state 发给所有连接，包括上报了 visible: false 的', async () => {
  const center = createNotifyCenter()
  const realtime = createRealtime({ WebSocketServer, notify: center, devlog: { write: () => true } })
  const server = http.createServer((req, res) => { res.writeHead(404); res.end() })
  server.on('upgrade', (req, socket, head) => realtime.handleUpgrade(req, socket, head))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const sockets = []
  cleanups.push(async () => {
    for (const ws of sockets) { try { ws.terminate() } catch {} }
    realtime.dispose()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  })
  const connect = async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}${WS_PATH}`)
    sockets.push(ws)
    const messages = []
    ws.on('message', raw => messages.push(JSON.parse(raw.toString('utf8'))))
    ws.on('error', () => {})
    const waitFor = async (predicate, label) => {
      const deadline = Date.now() + 3000
      for (;;) {
        const hit = messages.find(predicate)
        if (hit) return hit
        if (Date.now() > deadline) throw new Error(`等待${label}超时：${JSON.stringify(messages)}`)
        await delay(5)
      }
    }
    await waitFor(message => message.type === 'hello', ' hello')
    return { ws, messages, waitFor }
  }
  const visible = await connect()
  const hidden = await connect()
  const silent = await connect()
  visible.ws.send(JSON.stringify({ type: 'view', visible: true, ids: ['c_1'] }))
  hidden.ws.send(JSON.stringify({ type: 'view', visible: false, ids: [] }))
  // 发一个 ping 并等到 pong：保证前面的 view 帧已经被服务端处理
  for (const client of [visible, hidden]) {
    client.ws.send(JSON.stringify({ type: 'ping' }))
    await client.waitFor(message => message.type === 'pong', ' pong')
  }

  const { item } = center.push({ title: '规则触发', level: 'warn', cardId: 'c_9', cardTitle: '别的卡片' })
  for (const client of [visible, hidden, silent]) {
    const frame = await client.waitFor(message => message.type === 'notify.new', '通知帧')
    assert.deepEqual(frame, { type: 'notify.new', item, unread: 1 })
  }
  center.markRead({ all: true })
  for (const client of [visible, hidden, silent]) {
    assert.deepEqual(await client.waitFor(message => message.type === 'notify.state', '状态帧'), { type: 'notify.state', unread: 0 })
  }
  center.push({ title: '第二条' })
  center.clear()
  await hidden.waitFor(message => message.type === 'notify.state' && hidden.messages.filter(entry => entry.type === 'notify.state').length === 2, '清空后的状态帧')
  assert.deepEqual(hidden.messages.filter(message => message.type.startsWith('notify.')).map(message => message.type), ['notify.new', 'notify.state', 'notify.new', 'notify.state'])

  // 卸载后退订：再有通知也不会往已关闭的通道里发
  realtime.dispose()
  assert.doesNotThrow(() => center.push({ title: '卸载之后' }))
})
