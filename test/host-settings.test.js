/*
 * @Description: 设置模块与邮件发送器测试：缺省值、部分更新与逐项校验、落盘与读入、AI 每日次数、浏览器命令行位置、开发期诊断开关、SMTP 发送（nodemailer 用桩，不连任何服务器）
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /test/host-settings.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createMailer, normalizeRecipients, RECIPIENTS_MAX } from '../src/host/mailer.js'
import { createSecrets, SMTP_PASSWORD } from '../src/host/secrets.js'
import { AI_DAILY_MAX, createSettings, defaultSettings, diagnosticsState, mergeSettings } from '../src/host/settings.js'
import { AI_DAILY_DEFAULT } from '../src/shared/limits.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-settings-'))
after(() => { fs.rmSync(tmpRoot, { recursive: true, force: true }) })
let seq = 0
const tmpFile = name => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, name)
}
const bad = pattern => err => { assert.equal(err.code, 1400, err.message); assert.match(err.message, pattern); return true }

test('settings：缺省值', () => {
  const settings = createSettings()
  assert.deepEqual(settings.get(), {
    notify: { desktop: true, toast: true, desktopAppId: null },
    ai: { dailyLimit: 50 },
    smtp: { host: '', port: 465, secure: true, user: '', from: '' },
    browser: { egoPath: '' },
    dev: { diagnostics: false }
  })
  assert.equal(AI_DAILY_DEFAULT, 50)
  assert.deepEqual(defaultSettings(), settings.get())
  settings.get().notify.desktop = false
  assert.equal(settings.get().notify.desktop, true, 'get 返回的是副本')
})

test('settings：部分更新只动给出的项，逐项校验类型与范围，不合法时一项都不改', () => {
  const settings = createSettings()
  let next = settings.update({ notify: { desktop: false }, smtp: { host: ' smtp.example.com ', port: 587, secure: false, user: 'bot@example.com' } })
  assert.deepEqual(next.notify, { desktop: false, toast: true, desktopAppId: null })
  assert.deepEqual(next.smtp, { host: 'smtp.example.com', port: 587, secure: false, user: 'bot@example.com', from: '' })
  next = settings.update({ ai: { dailyLimit: 0 }, notify: { desktopAppId: '  Contoso.App  ' }, unknown: { x: 1 } })
  assert.equal(next.ai.dailyLimit, 0)
  assert.equal(next.notify.desktopAppId, 'Contoso.App')
  assert.equal(Object.hasOwn(next, 'unknown'), false, '不认识的段忽略')
  assert.equal(settings.update({ notify: { desktopAppId: '' } }).notify.desktopAppId, null, '空串等于清除')
  assert.equal(settings.update({ notify: { desktopAppId: null } }).notify.desktopAppId, null)
  assert.deepEqual(settings.update({}), settings.get())

  const before = settings.get()
  const cases = [
    [null, /设置必须是对象/],
    [[], /设置必须是对象/],
    [{ notify: true }, /notify 必须是对象/],
    [{ notify: { desktop: 'yes' } }, /notify\.desktop 必须是布尔值/],
    [{ notify: { toast: 1 } }, /notify\.toast/],
    [{ notify: { desktopAppId: 5 } }, /notify\.desktopAppId 必须是字符串/],
    [{ ai: { dailyLimit: -1 } }, new RegExp(`ai\\.dailyLimit 必须是 0–${AI_DAILY_MAX} 的整数`)],
    [{ ai: { dailyLimit: AI_DAILY_MAX + 1 } }, /ai\.dailyLimit/],
    [{ ai: { dailyLimit: 1.5 } }, /ai\.dailyLimit/],
    [{ ai: { dailyLimit: '50' } }, /ai\.dailyLimit/],
    [{ smtp: { port: 0 } }, /smtp\.port 必须是 1–65535 的整数/],
    [{ smtp: { port: 70000 } }, /smtp\.port/],
    [{ smtp: { secure: 'true' } }, /smtp\.secure/],
    [{ smtp: { host: 'a'.repeat(300) } }, /smtp\.host 不能超过/],
    [{ smtp: { from: 'a@b.com\r\nBcc: x@y.com' } }, /smtp\.from 不能包含换行/],
    [{ browser: 'ego' }, /browser 必须是对象/],
    [{ browser: { egoPath: 5 } }, /browser\.egoPath 必须是字符串/],
    [{ browser: { egoPath: 'ego-browser.exe' } }, /browser\.egoPath 必须是绝对路径/],
    [{ browser: { egoPath: '..\\ego-browser.exe' } }, /绝对路径/],
    [{ browser: { egoPath: `C:\\${'a'.repeat(1100)}` } }, /browser\.egoPath 不能超过/],
    [{ dev: { diagnostics: 'on' } }, /dev\.diagnostics 必须是布尔值/],
    // 前面的项合法、后面的不合法：整体拒绝
    [{ notify: { toast: false }, smtp: { port: 'x' } }, /smtp\.port/]
  ]
  for (const [patch, pattern] of cases) assert.throws(() => settings.update(patch), bad(pattern), JSON.stringify(patch))
  assert.deepEqual(settings.get(), before)
  assert.deepEqual(mergeSettings(defaultSettings(), { smtp: { from: 'x@y.com' } }).smtp.from, 'x@y.com')
})

test('settings：浏览器命令行位置只收绝对路径，留空回到默认位置；诊断开关缺省关闭，标记文件存在时强制开启', () => {
  const file = tmpFile('settings.json')
  const settings = createSettings({ file })
  settings.load()
  assert.equal(settings.update({ browser: { egoPath: '  D:\\Tools\\ego\\ego-browser.exe ' } }).browser.egoPath, 'D:\\Tools\\ego\\ego-browser.exe')
  assert.equal(settings.update({ browser: { egoPath: '/opt/ego/ego-browser' } }).browser.egoPath, '/opt/ego/ego-browser')
  assert.equal(createSettings({ file }).load().browser.egoPath, '/opt/ego/ego-browser', '落盘后能读回')
  assert.equal(settings.update({ browser: { egoPath: '' } }).browser.egoPath, '')
  assert.equal(settings.update({ browser: { egoPath: null } }).browser.egoPath, '')

  const flag = path.join(path.dirname(file), 'dev-diagnostics.on')
  assert.deepEqual(diagnosticsState(settings, flag), { on: false, forced: false })
  settings.update({ dev: { diagnostics: true } })
  assert.deepEqual(diagnosticsState(settings, flag), { on: true, forced: false })
  assert.equal(createSettings({ file }).load().dev.diagnostics, true)
  settings.update({ dev: { diagnostics: false } })
  fs.writeFileSync(flag, '')
  assert.deepEqual(diagnosticsState(settings, flag), { on: true, forced: true }, '标记文件强制开启，不改设置')
  assert.equal(settings.get().dev.diagnostics, false)
  assert.deepEqual(diagnosticsState(null, undefined), { on: false, forced: false })
  assert.deepEqual(diagnosticsState({ get () { throw new Error('boom') } }, ''), { on: false, forced: false })
})

test('settings：每次改动立即落盘，重新读入后一致；文件里被改坏的项丢弃，其余照用', () => {
  const file = tmpFile('settings.json')
  const settings = createSettings({ file })
  settings.load()
  settings.update({ notify: { toast: false }, ai: { dailyLimit: 5 }, smtp: { host: 'smtp.example.com', from: 'bot@example.com' } })
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(saved.version, 1)
  assert.equal(saved.settings.ai.dailyLimit, 5)
  assert.equal(JSON.stringify(saved).includes('password'), false, '密码不在设置文件里')

  const again = createSettings({ file })
  assert.deepEqual(again.load(), settings.get())

  fs.writeFileSync(file, JSON.stringify({ version: 1, settings: { notify: { desktop: 'x', toast: false }, ai: { dailyLimit: 99999 }, smtp: 'oops' }, aiUsage: { day: 'x', count: -3 } }))
  const mended = createSettings({ file })
  assert.deepEqual(mended.load(), { ...defaultSettings(), notify: { desktop: true, toast: false, desktopAppId: null } })
  assert.equal(mended.aiUsedToday(), 0)

  fs.writeFileSync(file, '{')
  assert.deepEqual(createSettings({ file }).load(), defaultSettings())
})

test('settings：AI 每日次数按本地自然日计，达到上限后当天不再放行，次日清零，重启后不丢', () => {
  const file = tmpFile('settings.json')
  let t = new Date(2026, 11, 24, 23, 59, 0).getTime()
  const settings = createSettings({ file, now: () => t })
  settings.load()
  settings.update({ ai: { dailyLimit: 2 } })
  assert.equal(settings.aiUsedToday(), 0)
  assert.equal(settings.consumeAi(), true)
  assert.equal(settings.consumeAi(), true)
  assert.equal(settings.consumeAi(), false, '第三次超限')
  assert.equal(settings.aiUsedToday(), 2)

  const reloaded = createSettings({ file, now: () => t })
  reloaded.load()
  assert.equal(reloaded.aiUsedToday(), 2, '用量落了盘')
  assert.equal(reloaded.consumeAi(), false)

  t += 2 * 60000 // 过了零点
  assert.equal(settings.aiUsedToday(), 0)
  assert.equal(settings.consumeAi(), true)
  assert.equal(settings.aiUsedToday(), 1)
  settings.update({ ai: { dailyLimit: 0 } })
  assert.equal(settings.consumeAi(), false, '上限为 0 表示不允许')
})

test('mailer：normalizeRecipients 接受字符串或数组，去重去空，拒绝不合法的地址', () => {
  assert.deepEqual(normalizeRecipients('a@example.com'), ['a@example.com'])
  assert.deepEqual(normalizeRecipients(' a@example.com , b@example.com;a@example.com ; '), ['a@example.com', 'b@example.com'])
  assert.deepEqual(normalizeRecipients(['a@example.com', ' b@example.com ']), ['a@example.com', 'b@example.com'])
  for (const value of ['', [], undefined, null, 5, {}]) assert.throws(() => normalizeRecipients(value), /缺少收件人/)
  assert.throws(() => normalizeRecipients(['a@example.com', 5]), /收件人必须是字符串/)
  for (const value of ['not-an-address', 'a@b.com\nBcc: x@y.com', 'A <a@b.com>', 'a b@c.com', '@example.com']) {
    assert.throws(() => normalizeRecipients([value]), /收件人地址不合法|缺少收件人/, value)
  }
  assert.throws(() => normalizeRecipients(Array.from({ length: RECIPIENTS_MAX + 1 }, (_, i) => `u${i}@example.com`)), /不能超过/)
})

/** 桩 nodemailer：记下建连接与发信的入参，不连任何服务器 */
function fakeNodemailer (behavior = {}) {
  const transports = []
  const mails = []
  let closed = 0
  return {
    transports,
    mails,
    closed: () => closed,
    module: {
      createTransport (options) {
        transports.push(options)
        return {
          async sendMail (mail) {
            mails.push(mail)
            if (behavior.fail) throw new Error(behavior.fail)
            return { messageId: '<id-1@example.com>' }
          },
          close () { closed++ }
        }
      }
    }
  }
}

test('mailer：用设置里的 SMTP 账号与密钥模块里的密码发纯文本邮件', async () => {
  const settings = createSettings()
  const secrets = createSecrets({ file: tmpFile('secrets.json') })
  secrets.load()
  const fake = fakeNodemailer()
  const mailer = createMailer({ settings, secrets, load: async () => ({ default: fake.module }) })

  assert.equal(mailer.isConfigured(), false)
  await assert.rejects(mailer.send({ to: 'a@example.com', subject: 's', text: 't' }), /SMTP 未配置/)
  settings.update({ smtp: { host: 'smtp.example.com', port: 587, secure: false, user: 'bot@example.com' } })
  await secrets.set(null, SMTP_PASSWORD, 'smtp-pass-123')
  assert.equal(mailer.isConfigured(), true)

  const sent = await mailer.send({ to: ['a@example.com', 'b@example.com'], subject: '主题\r\nBcc: evil@example.com', text: '正文' })
  assert.deepEqual(sent, { to: ['a@example.com', 'b@example.com'], messageId: '<id-1@example.com>' })
  assert.deepEqual(fake.transports[0], { host: 'smtp.example.com', port: 587, secure: false, auth: { user: 'bot@example.com', pass: 'smtp-pass-123' }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000 })
  assert.deepEqual(fake.mails[0], { from: 'bot@example.com', to: ['a@example.com', 'b@example.com'], subject: '主题 Bcc: evil@example.com', text: '正文' }, '发件人缺省用账号；主题里的换行压成空格，不会变成邮件头')
  assert.equal(fake.closed(), 1)

  settings.update({ smtp: { from: 'DSH <noreply@example.com>' } })
  await mailer.send({ to: 'a@example.com' })
  assert.deepEqual({ from: fake.mails[1].from, subject: fake.mails[1].subject, text: fake.mails[1].text }, { from: 'DSH <noreply@example.com>', subject: '魔法卡片通知', text: '' })

  // 不需要认证的服务器：没有账号就不带 auth
  settings.update({ smtp: { user: '' } })
  await mailer.send({ to: 'a@example.com' })
  assert.equal(fake.transports[2].auth, undefined)
  settings.update({ smtp: { from: '' } })
  await assert.rejects(mailer.send({ to: 'a@example.com' }), /未配置发件人/)
  await assert.rejects(mailer.send({ to: 'nope' }), /收件人地址不合法/)
})

test('mailer：nodemailer 加载不到时报「邮件功能不可用」；发送失败的报错里不带密码', async () => {
  const settings = createSettings()
  settings.update({ smtp: { host: 'smtp.example.com', user: 'bot@example.com' } })
  const secrets = createSecrets({ file: tmpFile('secrets.json') })
  secrets.load()
  await secrets.set(null, SMTP_PASSWORD, 'smtp-pass-123')

  const missing = createMailer({ settings, secrets, load: async () => { throw new Error("Cannot find package 'nodemailer'") } })
  await assert.rejects(missing.send({ to: 'a@example.com' }), /邮件功能不可用：nodemailer 加载失败/)
  const empty = createMailer({ settings, secrets, load: async () => ({}) })
  await assert.rejects(empty.send({ to: 'a@example.com' }), /邮件功能不可用/)

  const fake = fakeNodemailer({ fail: '535 Authentication failed for bot@example.com:smtp-pass-123' })
  const failing = createMailer({ settings, secrets, load: async () => fake.module })
  await assert.rejects(failing.send({ to: 'a@example.com' }), err => /邮件发送失败：535 Authentication failed/.test(err.message) && !err.message.includes('smtp-pass-123'))
  assert.equal(fake.closed(), 1, '失败也关闭连接')
})

test('mailer：真实的 nodemailer 能从本插件目录加载（只验证加载，不发信）', async () => {
  const mod = await import('nodemailer')
  assert.equal(typeof (mod.createTransport ?? mod.default?.createTransport), 'function')
})
