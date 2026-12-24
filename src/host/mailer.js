/*
 * @Description: 邮件发送：用全局 SMTP 设置与 nodemailer 发纯文本邮件。nodemailer 动态加载，加载不到时只是邮件功能不可用
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/mailer.js
 */
import { scrubText, SMTP_PASSWORD } from './secrets.js'

/** 一封邮件最多的收件人数 */
export const RECIPIENTS_MAX = 20
export const SUBJECT_MAX = 200
export const TEXT_MAX = 20000
const CONNECT_TIMEOUT_MS = 10000
const SOCKET_TIMEOUT_MS = 20000
// 只做形状检查：一个 @、两边非空、不含空白与会被当成列表分隔或邮件头的字符
const ADDRESS_RE = /^[^\s@<>,;:"]+@[^\s@<>,;:"]+$/

/**
 * 整理收件人：接受字符串（逗号或分号分隔）或字符串数组，逐个检查形状
 * @param {unknown} to
 * @returns {string[]}
 * @throws 没有收件人、地址不合法或数量超限时抛带中文原因的错误
 */
export function normalizeRecipients (to) {
  const raw = Array.isArray(to) ? to : (typeof to === 'string' ? to.split(/[,;]/) : [])
  const list = []
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error('收件人必须是字符串')
    const address = item.trim()
    if (address === '') continue
    if (!ADDRESS_RE.test(address)) throw new Error(`收件人地址不合法：${address.slice(0, 80)}`)
    if (!list.includes(address)) list.push(address)
  }
  if (list.length === 0) throw new Error('缺少收件人')
  if (list.length > RECIPIENTS_MAX) throw new Error(`收件人不能超过 ${RECIPIENTS_MAX} 个`)
  return list
}

/**
 * 创建邮件发送器
 * @param {{
 *   settings: { get: () => { smtp: { host: string, port: number, secure: boolean, user: string, from: string } } },
 *   secrets?: { get: (cardId: null, key: string) => string | undefined },
 *   load?: () => Promise<any>
 * }} deps load 可注入：单元测试用桩代替 nodemailer，绝不真的连 SMTP 服务器
 */
export function createMailer ({ settings, secrets, load = () => import('nodemailer') }) {
  /**
   * SMTP 是否已配置（至少要有服务器地址）
   * @returns {boolean}
   */
  function isConfigured () {
    return settings.get().smtp.host !== ''
  }

  /**
   * 发一封纯文本邮件
   * @param {{ to: unknown, subject?: unknown, text?: unknown }} mail
   * @returns {Promise<{ to: string[], messageId: string | null }>}
   * @throws 未配置、nodemailer 加载不到、地址不合法、发送失败时抛带中文原因的错误（不含密码）
   */
  async function send (mail) {
    const to = normalizeRecipients(mail?.to)
    const { smtp } = settings.get()
    if (smtp.host === '') throw new Error('SMTP 未配置，请先在插件设置里填写发件服务器')
    const from = smtp.from || smtp.user
    if (from === '') throw new Error('SMTP 未配置发件人地址')
    let nodemailer
    try {
      const mod = await load()
      nodemailer = typeof mod?.createTransport === 'function' ? mod : mod?.default
      if (typeof nodemailer?.createTransport !== 'function') throw new Error('模块里没有 createTransport')
    } catch (err) {
      throw new Error(`邮件功能不可用：nodemailer 加载失败（${String(err?.message || err).slice(0, 120)}）`)
    }
    const password = secrets?.get(null, SMTP_PASSWORD)
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: smtp.user ? { user: smtp.user, pass: password ?? '' } : undefined,
      connectionTimeout: CONNECT_TIMEOUT_MS,
      greetingTimeout: CONNECT_TIMEOUT_MS,
      socketTimeout: SOCKET_TIMEOUT_MS
    })
    try {
      const info = await transport.sendMail({
        from,
        to,
        subject: String(mail?.subject ?? '').replace(/[\r\n]+/g, ' ').slice(0, SUBJECT_MAX) || '魔法卡片通知',
        text: String(mail?.text ?? '').slice(0, TEXT_MAX)
      })
      return { to, messageId: typeof info?.messageId === 'string' ? info.messageId : null }
    } catch (err) {
      // 服务器的报错里可能回显认证串，先抹掉密码再往外传
      throw new Error(`邮件发送失败：${scrubText(String(err?.message || err).slice(0, 300), [password])}`)
    } finally {
      try { transport.close?.() } catch {}
    }
  }

  return { isConfigured, send }
}
