/*
 * @Description: 卡片变更的后续处理：修改后作废对不上的授权、AI 引入新的待授权项（含弹窗里的动作与自定义页面、浏览器抓取的站点）时提醒用户、删除后延迟清理这张卡片的密钥 / 授权 / 规则状态 / 运行记录 / 历史采样，启动时清掉孤儿数据
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/hooks.js
 */
import { isPlainObject } from '../shared/util.js'

/**
 * 删除卡片后隔这么久才清它的密钥、授权与历史采样（毫秒）。
 * 看板上删除后有几秒的「撤销」机会，撤销是带着原 id 重建：立刻清掉的话，撤销回来的卡片就丢了密钥、要重新授权，趋势图也成了空的。
 */
export const PURGE_GRACE_MS = 30000

/**
 * 创建卡片变更的后续处理
 * @param {{
 *   exists: (cardId: string) => boolean,
 *   authz?: { prune: Function, takeNotice: Function, removeCard: Function, cardIds: Function },
 *   secrets?: { removeCard: Function, cardIds: Function },
 *   engine?: { syncCard: Function, dropCard: Function, cardIds: Function },
 *   runs?: { dropCard: Function, cardIds: Function },
 *   history?: { dropCard: Function, cardIds?: Function },
 *   notify?: { push: Function },
 *   devlog?: { write: Function },
 *   graceMs?: number
 * }} deps exists 用来确认卡片此刻是否还在（撤销删除后就又在了）
 */
export function createCardHooks ({ exists, authz, secrets, engine, runs, history, notify, devlog, graceMs = PURGE_GRACE_MS }) {
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }
  /** @type {Map<string, any>} 卡片 id → 等待清理的定时器 */
  const timers = new Map()

  /** 清掉一张已经不存在的卡片留下的全部数据 */
  function purge (cardId) {
    timers.delete(cardId)
    if (exists(cardId)) return
    try { authz?.removeCard(cardId) } catch {}
    try { engine?.dropCard(cardId) } catch {}
    try { runs?.dropCard(cardId) } catch {}
    try { history?.dropCard(cardId) } catch {}
    // 密钥的清除是异步的（可能要写 credentials 服务），失败只记日志：留下的是孤儿数据，下次启动还会再清
    Promise.resolve().then(() => secrets?.removeCard(cardId)).catch(err => log('hooks.purge.failed', { cardId, message: err?.message || String(err) }))
  }

  /**
   * 卡片变更通知的处理函数，交给卡片业务层的订阅接口。不抛错
   * @param {{ reason: string, ids?: string[], cards?: any[], by?: string }} event
   */
  function handleChange (event) {
    if (!isPlainObject(event)) return
    if (event.reason === 'remove') {
      for (const id of Array.isArray(event.ids) ? event.ids : []) {
        if (timers.has(id)) continue
        const timer = setTimeout(() => purge(id), graceMs)
        // 只是善后，不该为它让进程保持存活
        timer.unref?.()
        timers.set(id, timer)
      }
      return
    }
    if (!['create', 'update', 'duplicate', 'import'].includes(event.reason)) return
    for (const card of Array.isArray(event.cards) ? event.cards : []) {
      if (!isPlainObject(card) || typeof card.id !== 'string') continue
      // 撤销删除：卡片带着原 id 回来了，取消清理
      const timer = timers.get(card.id)
      if (timer !== undefined) {
        clearTimeout(timer)
        timers.delete(card.id)
      }
      try { authz?.prune(card) } catch (err) { log('hooks.prune.failed', { message: err?.message || String(err) }) }
      try { engine?.syncCard(card) } catch {}
      // 只在 AI 动手时提醒：用户自己在设置面板里改的，他就在看板前，待授权标记已经在眼前
      if (event.by !== 'ai') continue
      try {
        // 密钥还没填的不算在「等待授权」里：用户去填写时页面会把这些用法逐条列出来，随填写一并确认，不需要另外提醒一次
        const count = authz?.takeNotice(card, item => !(item.kind === 'secret' && secrets?.has?.(card.id, item.key) !== true)) ?? 0
        if (count > 0) {
          notify?.push({ title: `「${card.title || '未命名卡片'}」有 ${count} 项能力等待授权`, body: '本机命令、本地文件、Webhook 地址、邮件收件人、浏览器抓取的站点、密钥的使用位置要你确认后才会执行，自定义页面（卡片里的与弹窗里的）要你确认后才会显示，请在看板上查看。', level: 'warn', cardId: card.id, cardTitle: card.title })
        } else if (event.reason === 'create') {
          // AI 是在会话里建卡的，用户此刻不在看板上：发一条通知，侧栏入口的角标会亮起，点通知能定位到新卡片
          notify?.push({ title: `新卡片「${card.title || '未命名卡片'}」已创建`, body: '在左侧「魔法卡片」里查看。', level: 'ok', cardId: card.id, cardTitle: card.title })
        }
      } catch (err) {
        log('hooks.notice.failed', { message: err?.message || String(err) })
      }
    }
  }

  /**
   * 启动时清掉已不存在的卡片留下的数据（上次删除后没等到清理就退出了，或者数据文件被手工改过）
   * @returns {number} 清理的卡片数
   */
  function sweep () {
    const ids = new Set()
    for (const source of [authz, secrets, engine, runs, history]) {
      try { for (const id of source?.cardIds?.() ?? []) ids.add(id) } catch {}
    }
    let count = 0
    for (const id of ids) {
      if (exists(id)) continue
      purge(id)
      count++
    }
    if (count > 0) log('hooks.sweep', { cards: count })
    return count
  }

  /** 取消还没到点的清理（卸载时调用；没清掉的留给下次启动的 sweep） */
  function dispose () {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }

  return { handleChange, sweep, dispose, pending: () => timers.size }
}
