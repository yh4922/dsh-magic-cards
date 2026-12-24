/*
 * @Description: 看板上的各种操作：点击卡片、刷新、复制、置顶、隐藏、删除与撤销、布局提交与回滚、一键排版、导入导出、保存设置、发起 AI 建卡 / 改卡会话
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/board/actions.js
 */
import { autoArrange, resizeItem } from '../../shared/layout.js'
import * as defaultApi from '../api.js'
import { downloadJson, exportFileName, importSummary, readJsonFile } from '../download.js'
import { hostBridge, planNavigation } from '../host.js'
import { t } from '../i18n.js'
import { normalizeTemplates, sessionBody } from '../overlays/sessionModel.js'
import { toErrorState, visibleLayouts } from '../store.js'
import { createUndoStack, UNDO_TTL_MS } from '../undo.js'
import { toText } from '../widgets/calc.js'
import { diffLayouts } from './drag.js'
import { clickAction } from './model.js'

/**
 * 把错误说成人话：接口不存在（宿主还没重载插件）和连不上宿主各有明确的提示
 * @param {{ message: string, kind: string, status: number } | null} error
 * @returns {string}
 */
export function describeError (error) {
  if (!error) return ''
  // 只有「响应不是约定结构的 404」才说明接口不存在；宿主明确返回的 404（比如卡片已被删除）用它自己的原因
  if (error.status === 404 && error.kind !== 'api') return t('errNotFound')
  if (error.kind === 'network') return t('errNetwork', { error: error.message })
  return t('errGeneric', { error: error.message })
}

/**
 * 卡片标题，没有标题时给一个代称，提示语里不会出现空的引号
 * @param {any} card
 * @returns {string}
 */
export function titleOf (card) {
  return toText(card?.title) || t('untitled')
}

/**
 * 创建看板操作集。所有操作自己消化错误并用轻提示告知，不向界面抛异常
 * @param {{ store: ReturnType<typeof import('../store.js').createBoardStore>, api?: typeof defaultApi, undo?: ReturnType<typeof createUndoStack>, env?: { open?: (url: string) => unknown, download?: (filename: string, data: unknown) => void, now?: () => number }, host?: ReturnType<typeof import('../host.js').createHostBridge> }} options
 * env 里是碰浏览器的几件事（开窗口、下载文件、取时间），host 是宿主服务桥（打开会话、切换主区），测试时替换
 */
export function createBoardActions ({ store, api = defaultApi, undo = createUndoStack(), env = {}, host = hostBridge }) {
  const openWindow = env.open ?? (url => window.open(url, '_blank', 'noopener'))
  const download = env.download ?? downloadJson
  const now = env.now ?? Date.now
  /** 宿主的模板列表，拿到一次就不再拉 */
  let templates = null

  const toast = (text, extra) => store.showToast({ text, ...extra })
  const errorText = err => describeError(toErrorState(err))
  /** 「某某失败：原因」 */
  const fail = (actionKey, err) => toast(t('opFailed', { action: t(actionKey), error: errorText(err) }))

  /**
   * 执行一次撤销
   * @param {{ id: number } | null} entry 指定条目（提示条上的按钮）；null 表示撤销最近的一条（Ctrl+Z）
   * @returns {Promise<boolean>} 是否撤销成功；没有可撤销的内容时为 false
   */
  async function runUndo (entry) {
    const taken = entry ? undo.take(entry.id) : undo.pop()
    if (!taken) return false
    store.dismissToast()
    try {
      await taken.undo()
      toast(t('undone'))
      return true
    } catch (err) {
      toast(t('undoFailed', { error: errorText(err) }))
      return false
    }
  }

  /** 显示带「撤销」按钮的提示，并把撤销动作记进撤销栈 */
  function offerUndo (text, run) {
    const entry = undo.push({ label: text, undo: run })
    toast(text, { actionLabel: t('undo'), duration: UNDO_TTL_MS, onAction: () => runUndo(entry) })
  }

  /**
   * 乐观提交一批布局改动：先在本地生效，宿主拒绝时改回去
   * @param {Array<{ id: string, x: number, y: number, w: number, h: number }>} changes
   * @returns {Promise<{ ok: boolean, before: Array<{ id: string, x: number, y: number, w: number, h: number }>, error?: unknown }>}
   */
  async function submitLayout (changes) {
    if (changes.length === 0) {
      store.setDraft(null)
      return { ok: true, before: [] }
    }
    const before = store.applyLayouts(changes)
    const ids = changes.map(item => item.id)
    store.markLayoutPending(ids, true)
    try {
      await api.saveLayout(changes)
      return { ok: true, before }
    } catch (error) {
      // 只把「仍停在这次改动结果上」的卡片改回去：请求在途时用户又拖过的卡片以后一次为准
      const applied = new Map(changes.map(item => [item.id, item]))
      const revert = before.filter(item => {
        const layout = store.getEntry(item.id)?.card.layout
        const mine = applied.get(item.id)
        return layout && mine && layout.x === mine.x && layout.y === mine.y && layout.w === mine.w && layout.h === mine.h
      })
      if (revert.length > 0) store.applyLayouts(revert)
      return { ok: false, before, error }
    } finally {
      store.markLayoutPending(ids, false)
    }
  }

  /**
   * 拖拽或缩放松手后提交
   * @param {Array<{ id: string, x: number, y: number, w: number, h: number }>} changes
   * @returns {Promise<boolean>}
   */
  async function commitLayout (changes) {
    const result = await submitLayout(changes)
    if (result.ok) return true
    toast(t('layoutFailed', { error: errorText(result.error) }))
    // 本地与宿主可能已经不一致（比如别处改过布局），重新拉一次对齐
    Promise.resolve(store.load()).catch(() => {})
    return false
  }

  /**
   * 一键排版：置顶在前，其余按阅读顺序紧凑填充；可撤销
   * @returns {Promise<boolean>} 是否有卡片被移动
   */
  async function arrange () {
    const items = visibleLayouts(store.getState().list)
    const changes = diffLayouts(items, autoArrange(items))
    if (changes.length === 0) {
      toast(t('arrangeNoop'))
      return false
    }
    const result = await submitLayout(changes)
    if (!result.ok) {
      toast(t('layoutFailed', { error: errorText(result.error) }))
      return false
    }
    offerUndo(t('arrangedToast'), async () => {
      const back = await submitLayout(result.before)
      if (!back.ok) throw back.error
    })
    return true
  }

  /**
   * 点击卡片
   * @param {string} id
   */
  function activate (id) {
    const entry = store.getEntry(id)
    if (!entry) return
    const action = clickAction(entry.card, entry.runtime)
    if (action.type === 'detail') store.openOverlay({ kind: 'detail', id })
    else if (action.type === 'link') openLink(action.url)
    else toast(t('clickUnsupported', { name: action.name }))
  }

  /**
   * 在新窗口打开链接
   * @param {string | null} url 已经过 safeHref 检查的地址
   */
  function openLink (url) {
    if (!url) {
      toast(t('linkInvalid'))
      return
    }
    try {
      openWindow(url)
    } catch (err) {
      fail('openLink', err)
    }
  }

  /**
   * 立即刷新
   * @param {string} id
   * @returns {Promise<boolean>}
   */
  async function refresh (id) {
    const entry = store.getEntry(id)
    if (!entry) return false
    try {
      const data = await api.refreshCard(id)
      if (data?.runtime) store.setRuntime(id, data.runtime)
      toast(t('refreshedToast', { title: titleOf(entry.card) }))
      return true
    } catch (err) {
      fail('menuRefresh', err)
      return false
    }
  }

  /**
   * 复制一张
   * @param {string} id
   * @returns {Promise<boolean>}
   */
  async function duplicate (id) {
    try {
      const entry = store.upsertEntry(await api.duplicateCard(id))
      toast(t('duplicatedToast', { title: titleOf(entry?.card) }))
      return true
    } catch (err) {
      fail('menuDuplicate', err)
      return false
    }
  }

  /**
   * 乐观地改卡片的一个开关字段，失败时改回去
   * @param {string} id
   * @param {object} patch
   * @param {string} actionKey 失败提示里的操作名
   * @returns {Promise<any | null>} 修改前的卡片规格；失败或卡片不存在时为 null
   */
  async function patchOptimistic (id, patch, actionKey) {
    const before = store.patchCard(id, patch)
    if (!before) return null
    try {
      store.upsertEntry(await api.updateCard(id, patch))
      return before
    } catch (err) {
      const revert = {}
      for (const key of Object.keys(patch)) revert[key] = before[key]
      store.patchCard(id, revert)
      fail(actionKey, err)
      return null
    }
  }

  /**
   * 置顶 / 取消置顶
   * @param {string} id
   * @returns {Promise<boolean>}
   */
  async function togglePin (id) {
    const pinned = store.getEntry(id)?.card.pinned !== true
    const before = await patchOptimistic(id, { pinned }, pinned ? 'menuPin' : 'menuUnpin')
    if (!before) return false
    toast(t(pinned ? 'pinnedToast' : 'unpinnedToast', { title: titleOf(before) }))
    return true
  }

  /**
   * 隐藏 / 恢复显示。隐藏后给一次撤销机会
   * @param {string} id
   * @param {boolean} hidden
   * @returns {Promise<boolean>}
   */
  async function setHidden (id, hidden) {
    const before = await patchOptimistic(id, { hidden }, hidden ? 'menuHide' : 'restore')
    if (!before) return false
    const title = titleOf(before)
    if (!hidden) {
      toast(t('restoredToast', { title }))
      return true
    }
    offerUndo(t('hiddenToast', { title }), async () => {
      // 只发 hidden：原位置还空着就回到原位置，被别的卡片占了就由宿主另找空位
      store.upsertEntry(await api.updateCard(id, { hidden: false }))
    })
    return true
  }

  /**
   * 请求删除：先弹确认
   * @param {string} id
   */
  function requestDelete (id) {
    if (store.getEntry(id)) store.openOverlay({ kind: 'confirmDelete', id })
  }

  /**
   * 确认删除。删除后给一次撤销机会，撤销即用原规格（含原 id）重建
   * @param {string} id
   * @returns {Promise<boolean>}
   */
  async function confirmDelete (id) {
    const entry = store.getEntry(id)
    store.closeOverlay()
    if (!entry) return false
    try {
      await api.deleteCard(id)
    } catch (err) {
      fail('menuDelete', err)
      return false
    }
    store.removeEntry(id)
    offerUndo(t('deletedToast', { title: titleOf(entry.card) }), async () => {
      store.upsertEntry(await api.createCard(entry.card))
    })
    return true
  }

  /**
   * 导出为 JSON 文件
   * @param {string} [id] 不给则导出整个看板
   * @returns {Promise<boolean>}
   */
  async function exportCards (id) {
    try {
      const entry = id ? store.getEntry(id) : null
      const data = await api.exportCards(id ? [id] : undefined)
      const count = Array.isArray(data?.cards) ? data.cards.length : 0
      if (count === 0) {
        toast(t('exportEmpty'))
        return false
      }
      download(exportFileName(id ? titleOf(entry?.card) : null, now()), data)
      toast(t('exportedToast', { n: count }))
      return true
    } catch (err) {
      fail('menuExport', err)
      return false
    }
  }

  /**
   * 导入用户选择的 JSON 文件，结果用轻提示说明导入几张、跳过几张
   * @param {{ size?: number, text: () => Promise<string> }} file
   * @returns {Promise<boolean>} 是否至少导入了一张
   */
  async function importFile (file) {
    let payload
    try {
      payload = await readJsonFile(file)
    } catch (err) {
      toast(t(err?.reason === 'tooLarge' ? 'importTooLarge' : 'importBadJson'))
      return false
    }
    try {
      const { imported, skipped } = importSummary(await api.importCards(payload))
      await store.load()
      if (imported === 0) toast(t(skipped > 0 ? 'importNoneSkipped' : 'importNone', { skipped }))
      else toast(t(skipped > 0 ? 'importDoneSkipped' : 'importDone', { imported, skipped }))
      return imported > 0
    } catch (err) {
      fail('importJson', err)
      return false
    }
  }

  /**
   * 保存卡片设置。尺寸单独走布局接口：改大了会挤到别的卡片，要连同被挤开的卡片一起提交
   * @param {string} id
   * @param {{ patch: object, size: { w: number, h: number } | null }} change settingsModel.formToPatch 的结果
   * @returns {Promise<{ ok: boolean, error?: { message: string, code: number | null }, errors?: Array<{ path: string, message: string }> }>}
   */
  async function saveSettings (id, { patch, size }) {
    try {
      if (Object.keys(patch).length > 0) store.upsertEntry(await api.updateCard(id, patch))
    } catch (err) {
      return { ok: false, error: toErrorState(err), errors: Array.isArray(err?.errors) ? err.errors : [] }
    }
    if (size) {
      const current = store.getEntry(id)
      if (current) {
        const items = visibleLayouts(store.getState().list)
        // 隐藏的卡片不占位，不会挤到谁，只改它自己
        const changes = current.card.hidden === true
          ? [{ id, ...current.card.layout, ...size }]
          : diffLayouts(items, resizeItem(items, id, size))
        const result = await submitLayout(changes)
        if (!result.ok) return { ok: false, error: toErrorState(result.error), errors: [{ path: 'layout', message: errorText(result.error) }] }
      }
    }
    toast(t('savedToast'))
    return { ok: true }
  }

  /**
   * 读取「新建卡片」里的模板
   * @returns {Promise<ReturnType<typeof normalizeTemplates>>} 宿主接口不可用或没有模板时为 null，界面改用内置的
   */
  async function loadTemplates () {
    if (templates !== null) return templates
    try {
      const list = normalizeTemplates(await api.listTemplates())
      // 只缓存拿到的结果：失败多半是宿主还没重载，下次打开对话框再试
      if (list !== null) templates = list
      return list
    } catch {
      return null
    }
  }

  /**
   * 发起一个 AI 建卡 / 改卡的会话并跳过去。
   * 宿主建好会话并发出首条消息时只需跳转；宿主没能发出时，尽量把首条消息填进输入框，
   * 实在不行就把原文交还给对话框，由用户自己复制
   * @param {{ kind: 'create' | 'modify', prompt?: string, template?: string | null, cardId?: string }} input
   * @returns {Promise<{ ok: true } | { ok: false, message?: string, manual?: { notice: string, reason: string, draft: string, sessionId: string | null, canOpen: boolean } }>}
   * ok 为真时对话框可以关了；message 是没能创建会话的原因；manual 表示需要用户手动发送（notice 是文案键）
   */
  async function startAiSession (input) {
    const body = sessionBody(input)
    let data
    try {
      data = await api.createSession(body)
    } catch (err) {
      return { ok: false, message: errorText(err) }
    }
    const result = data !== null && typeof data === 'object' ? { ...data } : {}
    // 宿主没给首条消息的原文时，至少把用户自己写的那句话保住
    if (typeof result.draft !== 'string' || result.draft.trim() === '') result.draft = body.prompt ?? ''
    let plan
    try {
      plan = await host.navigate(result)
    } catch {
      plan = planNavigation(result, {})
    }
    if (plan.status === 'failed') return { ok: false, message: t(plan.notice) }
    if (plan.status === 'manual') {
      toast(t(plan.notice), { duration: 8000 })
      return {
        ok: false,
        manual: { notice: plan.notice, reason: typeof result.reason === 'string' ? result.reason : '', draft: plan.draft, sessionId: plan.sessionId, canOpen: plan.canOpen }
      }
    }
    // 主区切到会话后看板随即卸载，提示会被一并收掉；只有还停在看板上（比如宿主其实没切过去）才看得到它。
    // 看板已经卸载时不再写入：仓库是单例，写进去的提示会在下次回到看板时冒出来
    if (plan.notice && store.isViewing()) toast(t(plan.notice), { duration: 6000 })
    return { ok: true }
  }

  /**
   * 复制没发出去的首条消息
   * @param {string} text
   * @returns {Promise<boolean>} 失败时界面要让用户能手动选中那段文字
   */
  async function copyFirstMessage (text) {
    let ok = false
    try { ok = await host.copyText(text) } catch {}
    toast(t(ok ? 'copiedToast' : 'copyFailed'))
    return ok
  }

  /**
   * 用户在对话框里点「打开会话」
   * @param {string | null} sessionId
   * @returns {boolean}
   */
  function openSession (sessionId) {
    let ok = false
    try {
      ok = host.openSession(sessionId)
      // 打开会话本身通常就会把主区切过去；多切一次是为了宿主不这样做时也不会停在看板上
      if (ok) host.showConversation()
    } catch {}
    if (!ok) toast(t('navOpenFailed'))
    return ok
  }

  /**
   * 请求「让 AI 修改」：弹出小输入框
   * @param {string} id
   */
  function requestAiModify (id) {
    if (store.getEntry(id)) store.openOverlay({ kind: 'aiModify', id })
  }

  return {
    activate,
    openLink,
    refresh,
    duplicate,
    togglePin,
    setHidden,
    requestDelete,
    confirmDelete,
    commitLayout,
    arrange,
    exportCards,
    importFile,
    saveSettings,
    loadTemplates,
    startAiSession,
    copyFirstMessage,
    openSession,
    requestAiModify,
    /** 撤销最近的一次操作（Ctrl+Z） */
    undoLast: () => runUndo(null),
    /** 还没做的功能：提示「暂未支持」 */
    unsupported: nameKey => { toast(t('notSupported', { name: t(nameKey) })) },
    /** 直接显示一条提示 */
    notify: text => { toast(text) },
    toggleLock: () => store.setLocked(!store.getState().locked)
  }
}
