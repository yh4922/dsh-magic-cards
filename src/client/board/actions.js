/*
 * @Description: 看板上的各种操作：点击卡片与组件、执行动作、打开卡片弹窗、沙箱动作请求、授权与撤销、密钥、通知、刷新、复制、置顶、隐藏、关联项目、删除与撤销、布局提交与回滚、一键排版、导入导出、保存设置、发起 AI 建卡 / 改卡会话
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/board/actions.js
 */
import { autoArrange, resizeItem } from '../../shared/layout.js'
import * as defaultApi from '../api.js'
import { downloadJson, exportFileName, importSummary, readJsonFile } from '../download.js'
import { hostBridge, linkOpenMode, planNavigation } from '../host.js'
import { t } from '../i18n.js'
import { notifyStore } from '../notify.js'
import { pendingItems, revokeBody } from '../overlays/authModel.js'
import { modelNotice } from '../overlays/modelPickerModel.js'
import { normalizeTemplates, sessionBody } from '../overlays/sessionModel.js'
import { prefsStore } from '../section/store.js'
import { isTempView, toErrorState, visibleLayouts } from '../store.js'
import { createUndoStack, UNDO_TTL_MS } from '../undo.js'
import { toText } from '../widgets/calc.js'
import { diffLayouts } from './drag.js'
import { cardFlags, clickAction, clickOutcome, hasAiSource, localAction, sandboxPlan, secretNeeds } from './model.js'
import { actionAt, findPopup, VIEW_BASE, widgetWhere } from './popupModel.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
/** 页面自己就能执行、不必请求宿主的动作 */
const LOCAL_TYPES = ['detail', 'refresh', 'popup']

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
 * @param {{ store: ReturnType<typeof import('../store.js').createBoardStore>, api?: typeof defaultApi, undo?: ReturnType<typeof createUndoStack>, env?: { open?: (url: string) => unknown, download?: (filename: string, data: unknown) => void, now?: () => number }, host?: ReturnType<typeof import('../host.js').createHostBridge>, notify?: ReturnType<typeof import('../notify.js').createNotifyStore>, prefs?: { toastEnabled: () => boolean }, surface?: 'board' | 'panel' }} options
 * env 里是碰浏览器的几件事（开窗口、下载文件、取时间），host 是宿主服务桥（打开会话、切换主区），notify 是通知仓库，测试时替换；
 * prefs 是插件设置仓库（只读「页面内轻提示」开关）；surface 是这套操作用在哪个界面上（主区看板，或会话右侧栏的面板），决定链接在哪儿打开
 */
export function createBoardActions ({ store, api = defaultApi, undo = createUndoStack(), env = {}, host = hostBridge, notify = notifyStore, prefs = prefsStore, surface = 'board' }) {
  const openWindow = env.open ?? (url => window.open(url, '_blank', 'noopener'))
  const download = env.download ?? downloadJson
  const now = env.now ?? Date.now
  /** 宿主的模板列表，拿到一次就不再拉 */
  let templates = null
  /** 正在等宿主执行动作的卡片：同一张卡片上一次点击没回来之前，再点不重复发 */
  const running = new Set()

  const toast = (text, extra) => store.showToast({ text, ...extra })
  /** 带原因的失败提示：一句话往往不短，停留得久一些（时长由仓库按 error 标记决定） */
  const toastError = text => toast(text, { error: true })
  const errorText = err => describeError(toErrorState(err))
  /** 「某某失败：原因」 */
  const fail = (actionKey, err) => toastError(t('opFailed', { action: t(actionKey), error: errorText(err) }))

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
      toastError(t('undoFailed', { error: errorText(err) }))
      return false
    }
  }

  /** 显示带「撤销」按钮的提示，并把撤销动作记进撤销栈 */
  function offerUndo (text, run) {
    const entry = undo.push({ label: text, undo: run })
    toast(text, { actionLabel: t('undo'), duration: UNDO_TTL_MS, undo: true, onAction: () => runUndo(entry) })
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
    toastError(t('layoutFailed', { error: errorText(result.error) }))
    // 本地与宿主可能已经不一致（比如别处改过布局），重新拉一次对齐
    Promise.resolve(store.load()).catch(() => {})
    return false
  }

  /**
   * 一键排版：置顶在前，其余按阅读顺序紧凑填充；可撤销
   * @returns {Promise<boolean>} 是否有卡片被移动
   */
  async function arrange () {
    // 排版改的是全部未隐藏卡片保存的位置；在按标签 / 按项目的临时视图里做，被筛掉的卡片会被看不见的改动挪走
    if (isTempView(store.getState())) {
      toast(t('dragFiltered'))
      return false
    }
    const items = visibleLayouts(store.getState().list)
    const changes = diffLayouts(items, autoArrange(items))
    if (changes.length === 0) {
      toast(t('arrangeNoop'))
      return false
    }
    const result = await submitLayout(changes)
    if (!result.ok) {
      toastError(t('layoutFailed', { error: errorText(result.error) }))
      return false
    }
    offerUndo(t('arrangedToast'), async () => {
      const back = await submitLayout(result.before)
      if (!back.ok) throw back.error
    })
    return true
  }

  /**
   * 把宿主为某个动作开的会话交到用户手里：能跳就跳过去，首条消息没发出去时填进输入框，实在不行让用户自己复制
   * @param {string} id 卡片 id
   * @param {object} session 宿主返回的 { sessionId, sent, draft, workspaceId, cwd, reason? }
   * @param {string} message 宿主对这次动作的说明
   * @returns {Promise<boolean>} 是否已经跳到会话
   */
  async function followSession (id, session, message) {
    let plan
    try {
      plan = await host.navigate(session)
    } catch {
      plan = planNavigation(session, {})
    }
    if (plan.status === 'failed') {
      toastError(t('actionFailed', { error: message || t(plan.notice) }))
      return false
    }
    if (plan.status === 'manual') {
      // 复用「让 AI 修改」对话框里「请手动复制首条消息」的那一屏
      store.openOverlay({
        kind: 'aiModify',
        id,
        initial: { manual: { notice: plan.notice, reason: typeof session.reason === 'string' ? session.reason : '', draft: plan.draft, sessionId: plan.sessionId, canOpen: plan.canOpen } }
      })
      return false
    }
    // 已经切到会话时看板随即卸载，这条提示只有还停在看板上才看得到
    if (plan.notice && store.isViewing()) toast(t(plan.notice), { duration: 6000 })
    return plan.status === 'navigated'
  }

  /**
   * 按宿主返回的结果收尾：页面端动作在这里执行，宿主端动作显示结果，待授权则打开授权对话框
   * @param {string} id
   * @param {ReturnType<typeof clickOutcome>} outcome
   * @returns {Promise<boolean>} 动作是否完成
   */
  async function settle (id, outcome) {
    switch (outcome.do) {
      case 'detail':
        store.openOverlay({ kind: 'detail', id })
        return true
      case 'refresh':
        return refresh(id)
      case 'popup':
        return openPopup(id, outcome.id)
      case 'open-session':
        return openExistingSession(outcome.sessionId)
      case 'link': {
        let inSidebar = false
        // 看板里一律开新窗口；面板里动作写明 sidebar 才用右侧栏的浏览器
        if (linkOpenMode({ surface, target: outcome.target }) === 'sidebar') {
          try { inSidebar = host.openInSidebar(outcome.url) === true } catch {}
        }
        // 右侧栏的浏览器用不了（宿主没有这个服务、没有浏览器页签）时退回新窗口
        if (!inSidebar) openLink(outcome.url)
        return true
      }
      case 'auth':
        if (!openAuth(id)) toast(outcome.message || t('authNeeded'))
        return false
      case 'session':
        return followSession(id, outcome.session, outcome.message)
      case 'result':
        if (outcome.ok) toast(outcome.message || t('actionDone'))
        else toastError(t('actionFailed', { error: outcome.message || t('runFailed') }))
        return outcome.ok
      default:
        toast(t(outcome.reason === 'link' ? 'linkInvalid' : 'actionUnknown'))
        return false
    }
  }

  /**
   * 请宿主执行一个动作并收尾。同一张卡片同时只发一个请求
   * @param {string} id
   * @param {() => Promise<unknown>} call 发请求的函数
   * @param {(err: unknown) => boolean} [fallback] 请求失败时的退路，处理掉了返回 true
   * @returns {Promise<boolean>} 动作是否完成；被防连点挡掉时为 false
   */
  async function execute (id, call, fallback) {
    if (running.has(id)) return false
    running.add(id)
    let data
    try {
      data = await call()
    } catch (err) {
      running.delete(id)
      if (fallback?.(err)) return true
      fail('runActionOp', err)
      return false
    }
    running.delete(id)
    return settle(id, clickOutcome(data))
  }

  /**
   * 点击卡片。打开详情不问宿主；其余动作交给宿主的点击接口，返回的 Promise 在动作收尾后才结束（界面据此显示忙碌状态）
   * @param {string} id
   * @returns {Promise<boolean>} 动作是否完成
   */
  async function activate (id) {
    const entry = store.getEntry(id)
    if (!entry) return false
    const action = clickAction(entry.card, entry.runtime)
    if (LOCAL_TYPES.includes(action.type)) return runLocal(id, action)
    return execute(id, () => api.clickCard(id), err => {
      // 宿主还没有点击接口（旧版本）时，打开链接这一种页面自己也能做
      if (action.type !== 'link' || !(err?.status === 404 && err?.kind !== 'api')) return false
      openLink(action.url)
      return true
    })
  }

  /**
   * 执行一个页面自己就能做的动作：打开详情、刷新这张卡片（与菜单里的「立即刷新」同一条路径：忙碌标记、节流提示、AI 刷新前的确认）、打开它的弹窗
   * @param {string} id
   * @param {{ type: 'detail' } | { type: 'refresh' } | { type: 'popup', id: string | null }} action localAction 的结果
   * @returns {boolean | Promise<boolean>}
   */
  function runLocal (id, action) {
    if (action.type === 'refresh') return refresh(id)
    if (action.type === 'popup') return openPopup(id, action.id)
    store.openOverlay({ kind: 'detail', id })
    return true
  }

  /**
   * 打开一张卡片的弹窗（点击卡片、组件动作、设置里的「预览」、沙箱的请求都走这里）。同一时间只开一个：打开新的就换掉当前的浮层
   * @param {string} id 卡片 id
   * @param {string | null} popupId
   * @returns {boolean} 卡片或这个弹窗不存在（规格被改过、动作里写错了 id）时提示一声，什么都不做，返回 false
   */
  function openPopup (id, popupId) {
    const entry = store.getEntry(id)
    if (!entry) return false
    const popup = findPopup(entry.card, popupId)
    if (!popup) {
      toast(t('popupMissing'))
      return false
    }
    store.openOverlay({ kind: 'popup', id, popup: popup.id })
    return true
  }

  /**
   * 点击一个带动作的组件（卡片正文或弹窗里的，按钮组件也走这里）。页面端动作直接执行，其余的走与卡片点击相同的执行路径：
   * 只把位置告诉宿主，由它按位置找到动作并执行，页面不执行规格里写的任何内容
   * @param {string} id
   * @param {string} where 动作的位置：view.children.<下标>.action 或 popups.<弹窗id>.view.children.<下标>.action
   * @returns {Promise<boolean>}
   */
  async function pressWidget (id, where) {
    const entry = store.getEntry(id)
    if (!entry) return false
    const found = actionAt(entry.card, where)
    if (!found?.action) {
      // 没配动作的按钮：卡片有内容等着授权时它就是「查看并授权」的入口，否则说明一下
      if (!openAuth(id)) toast(t('buttonNoAction'))
      return false
    }
    const action = localAction(found.action, entry.card, entry.runtime)
    if (LOCAL_TYPES.includes(action.type)) return runLocal(id, action)
    return execute(id, () => api.runAction(id, where))
  }

  /**
   * 点击列表里的一行（feed 的行级动作）。与点击组件是同一条执行路径，只是多告诉宿主是哪一行；
   * 跳去哪个会话由宿主按当前数据展开后给出，页面不自己拼
   * @param {string} id
   * @param {string} where 行级动作的位置：view.children.<下标>.rowAction 或 popups.<弹窗id>.view.children.<下标>.rowAction
   * @param {string} row 这一行的 id
   * @returns {Promise<boolean>}
   */
  async function pressRow (id, where, row) {
    const entry = store.getEntry(id)
    // 规格刚被改过、这个位置上已经没有行级动作了：什么都不做，界面随后会更新
    if (!entry || !actionAt(entry.card, where)?.action) return false
    return execute(id, () => api.runAction(id, where, row))
  }

  /**
   * 点击卡片正文里的组件
   * @param {string} id
   * @param {number} index 组件在 view.children 里的下标
   * @returns {Promise<boolean>}
   */
  function pressButton (id, index) {
    return pressWidget(id, widgetWhere(VIEW_BASE, index))
  }

  /**
   * 沙箱里发来的动作请求（已经过白名单校验与限流）。执行规则见 model.js 的 sandboxPlan：
   * 这里只可能刷新这张卡片、打开它的详情、打开或关闭它的弹窗——永远不会走到宿主的点击 / 执行动作接口，
   * 所以沙箱触发不了 link、session、notify、webhook、email、command。
   * 所在的界面此刻没在被人看时一律不执行：右侧栏面板的页签没被选中、侧栏收起之后，面板里的沙箱 iframe 还挂着、脚本还在跑，
   * 不挡的话页面可以在没人看的时候反复刷新卡片，或者先把抽屉、弹窗打开等用户切回来
   * @param {string} id 沙箱所属的卡片
   * @param {{ verb: string, id?: string }} act widgets/htmlModel.js 的 frameAct 的结果
   * @param {'card' | 'popup'} origin 消息来自卡片正文的沙箱还是弹窗里的沙箱
   * @returns {boolean} 是否执行了什么
   */
  function sandboxAct (id, act, origin) {
    // 判断不了（仓库没有这个方法）也按没在看：宁可不执行
    if (typeof store.isViewing !== 'function' || store.isViewing() !== true) return false
    const entry = store.getEntry(id)
    if (!entry) return false
    const plan = sandboxPlan(act, { origin, card: entry.card, overlay: store.getState().overlay })
    switch (plan.do) {
      case 'refresh':
        Promise.resolve(refresh(id)).catch(() => {})
        return true
      case 'detail':
        store.openOverlay({ kind: 'detail', id })
        return true
      case 'popup':
        return openPopup(id, plan.id)
      case 'close':
        store.closeOverlay()
        return true
      default:
        return false
    }
  }

  /**
   * 试跑的结果会不会换掉当前开着的浮层：打开详情、打开弹窗、跳去会话（或弹出「手动复制首条消息」），
   * 以及含 AI 数据源的卡片刷新前的确认框。普通刷新、打开链接、宿主已经执行完的结果都留在原地
   * @param {string} id
   * @param {ReturnType<typeof clickOutcome>} outcome
   * @returns {boolean}
   */
  function replacesOverlay (id, outcome) {
    if (['detail', 'popup', 'session', 'open-session'].includes(outcome.do)) return true
    return outcome.do === 'refresh' && hasAiSource(store.getEntry(id)?.card)
  }

  /**
   * 试跑一个已保存的动作（设置抽屉里的「测试」）。结果交还给调用方就地显示，页面端动作照常执行。
   * 页面端动作里有几种会换掉当前的浮层（见 replacesOverlay）：设置抽屉里可能有没保存的改动，
   * 所以执行之前先问调用方（leave），它说不行就不执行——与抽屉里「预览」「让 AI 修改」是同一套确认
   * @param {string} id
   * @param {string} where 动作的位置，如 onClick、rules.r1.actions.0
   * @param {(outcome: ReturnType<typeof clickOutcome>) => boolean | Promise<boolean>} [leave] 结果会换掉当前浮层时先问它；不给就直接执行
   * @returns {Promise<{ ok: boolean, pending?: boolean, cancelled?: boolean, message: string }>} cancelled 表示调用方没同意离开，动作没有执行
   */
  async function testAction (id, where, leave) {
    let data
    try {
      data = await api.runAction(id, where)
    } catch (err) {
      return { ok: false, message: errorText(err) }
    }
    const outcome = clickOutcome(data)
    if (outcome.do === 'result') return { ok: outcome.ok, message: outcome.message || t(outcome.ok ? 'actionDone' : 'runFailed') }
    if (outcome.do === 'auth') return { ok: false, pending: true, message: outcome.message || t('authNeeded') }
    if (outcome.do === 'invalid') return { ok: false, message: t(outcome.reason === 'link' ? 'linkInvalid' : 'actionUnknown') }
    if (typeof leave === 'function' && replacesOverlay(id, outcome)) {
      let agreed = false
      try { agreed = (await leave(outcome)) === true } catch {}
      if (!agreed) return { ok: false, cancelled: true, message: t('testCancelled') }
    }
    const ok = await settle(id, outcome)
    return { ok, message: t(ok ? 'actionDone' : 'runFailed') }
  }

  /**
   * 打开授权确认对话框
   * @param {string} id
   * @returns {boolean} 这张卡片没有待授权的内容时不打开，返回 false
   */
  function openAuth (id) {
    const entry = store.getEntry(id)
    if (!entry || pendingItems(entry.runtime).length === 0) return false
    const overlay = store.getState().overlay
    // 这张卡片的弹窗开着时把授权对话框叠在弹窗上面：授权完回到弹窗，内容原地出现，不用重新找入口
    if (overlay?.kind === 'popup' && overlay.id === id) store.openOverlay({ ...overlay, auth: true })
    else store.openOverlay({ kind: 'auth', id })
    return true
  }

  /**
   * 打开卡片设置并停在某个密钥参数上（卡片上的「待填密钥」标签、详情里的「去填写」）
   * @param {string} id
   * @param {string} [key] 参数键；不给就只打开设置
   * @returns {boolean} 卡片不存在时不打开，返回 false
   */
  function openSecret (id, key) {
    if (!store.getEntry(id)) return false
    store.openOverlay(typeof key === 'string' && key ? { kind: 'settings', id, initial: { focusSecret: key } } : { kind: 'settings', id })
    return true
  }

  /** 授权 / 撤销之后用宿主返回的运行时信息更新这张卡片；没带回来就整表重拉 */
  async function adoptRuntime (id, data) {
    if (isObject(data?.runtime)) store.setRuntime(id, data.runtime)
    else await Promise.resolve(store.load()).catch(() => {})
  }

  /**
   * 授权
   * @param {string} id
   * @param {{ fingerprints: string[] }} body authModel.authorizeBody 的结果
   * @returns {Promise<{ ok: boolean, message?: string }>}
   */
  async function authorize (id, body) {
    try {
      await adoptRuntime(id, await api.authorizeCard(id, body.fingerprints))
      toast(t('authorizedToast'))
      return { ok: true }
    } catch (err) {
      return { ok: false, message: errorText(err) }
    }
  }

  /**
   * 撤销一项授权
   * @param {string} id
   * @param {{ where: string, fingerprint: string }} item
   * @returns {Promise<boolean>}
   */
  async function revokeAuth (id, item) {
    try {
      await adoptRuntime(id, await api.revokeCard(id, revokeBody(item)))
      toast(t('revokedToast'))
      return true
    } catch (err) {
      fail('revokeAuth', err)
      return false
    }
  }

  /**
   * 设置或更换一个密钥参数。值只经过这一次调用，不进仓库、不进提示、不进日志。
   * confirm 是设置抽屉里展示给用户的待确认密钥使用项的指纹，随这次填写一并确认；别处调用不带它，就只保存密钥
   * @param {string} id
   * @param {string} key 参数键
   * @param {string} value
   * @param {string[]} [confirm]
   * @returns {Promise<{ ok: boolean, message?: string }>}
   */
  async function setSecret (id, key, value, confirm) {
    try {
      const data = await api.setSecret(id, key, value, Array.isArray(confirm) ? confirm.filter(item => typeof item === 'string' && item !== '') : [])
      if (isObject(data?.runtime)) store.setRuntime(id, data.runtime)
      else store.setSecretFlag(id, key, true)
      toast(t('secretSavedToast'))
      return { ok: true }
    } catch (err) {
      return { ok: false, message: errorText(err) }
    }
  }

  /**
   * 清除一个密钥参数
   * @param {string} id
   * @param {string} key
   * @returns {Promise<{ ok: boolean, message?: string }>}
   */
  async function clearSecret (id, key) {
    try {
      const data = await api.clearSecret(id, key)
      if (isObject(data?.runtime)) store.setRuntime(id, data.runtime)
      else store.setSecretFlag(id, key, false)
      toast(t('secretClearedToast'))
      return { ok: true }
    } catch (err) {
      return { ok: false, message: errorText(err) }
    }
  }

  /**
   * 读取一张卡片的运行记录
   * @param {string} id
   * @returns {Promise<{ ok: true, list: unknown[] } | { ok: false, message: string }>}
   */
  async function loadRuns (id) {
    try {
      const data = await api.listRuns(id)
      return { ok: true, list: Array.isArray(data?.list) ? data.list : [] }
    } catch (err) {
      return { ok: false, message: errorText(err) }
    }
  }

  /** 打开通知弹层，顺带把列表拉成最新的 */
  function openNotifications () {
    store.openOverlay({ kind: 'notify' })
    Promise.resolve(notify.load()).catch(() => {})
  }

  /**
   * 点一条通知：标为已读，并定位到对应的卡片。卡片已经被删除时说一声，不然点了像没反应
   * @param {{ id: string, cardId: string | null }} item
   * @returns {'shown' | 'hidden' | 'gone' | 'none'} gone 表示卡片已经被删除（只标已读），none 表示这条通知不对应卡片
   */
  function openNotification (item) {
    Promise.resolve(notify.markRead([item.id])).catch(() => {})
    if (!item.cardId) return 'none'
    if (!store.getEntry(item.cardId)) {
      toast(t('notifyCardGone'))
      return 'gone'
    }
    // 先收起弹层再定位：卡片要滚动到可见并高亮，不能被弹层挡着
    store.closeOverlay()
    const where = store.locateCard(item.cardId)
    if (where === null) toast(t('notifyCardGone'))
    return where ?? 'gone'
  }

  /**
   * 看板显示期间来了新通知：弹一条轻提示，点它打开通知弹层
   * @param {{ title: string, body: string, cardTitle: string }} item
   */
  function notifyArrived (item) {
    // 用户在设置里关掉了「页面内轻提示」：通知照样进铃铛和角标，只是不弹出来打断
    let wanted = true
    try { wanted = prefs.toastEnabled() !== false } catch {}
    if (!wanted) return
    // 弹层开着时新通知直接出现在列表里，不用再提示一遍
    if (store.getState().overlay?.kind === 'notify') return
    // 正显示着带「撤销」的提示时不顶替它：撤销只有那几秒的机会，被挤掉就没了。
    // 这条新通知不再排队补弹——它已经进了铃铛和角标，等撤销提示消失后再弹一条过时的反而打扰
    if (store.getState().toast?.undo === true) return
    toast(item.title || item.body || item.cardTitle || t('notifications'), { actionLabel: t('view'), duration: 6000, onAction: openNotifications })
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
   * 立即刷新。含 AI 刷新数据源的卡片每次刷新都消耗模型额度，先弹一次确认。
   * 请求进行期间这张卡片带着忙碌标记，菜单里的「立即刷新」不可用；请求怎么结束（成功、失败、超时）都会摘掉。
   * 浏览器抓取与 AI 刷新可能要等很久才返回：等的只是这一个请求，页面其余部分照常可用。
   * 手动刷新得太勤时宿主会挡掉一部分数据源（throttled）：这不是失败，说明还要等多久即可
   * @param {string} id
   * @param {{ confirmed?: boolean }} [options] confirmed 为真表示用户已经在确认框里点了「刷新」
   * @returns {Promise<boolean>} 已经在刷新时不重复发请求，返回 false
   */
  async function refresh (id, { confirmed = false } = {}) {
    const entry = store.getEntry(id)
    if (!entry || store.isBusy(id)) return false
    if (!confirmed && hasAiSource(entry.card)) {
      store.openOverlay({ kind: 'confirmRefresh', id })
      return false
    }
    store.setBusy(id, true)
    try {
      const data = await api.refreshCard(id)
      if (data?.runtime) store.setRuntime(id, data.runtime)
      if (data?.throttled === true) {
        // 被节流的数据源这次没有去取：照实说要等多久，不报「已刷新」，也不当成失败（没被节流的数据源已经照常刷新了）
        const wait = Number(data.retryAfterSec)
        toast(Number.isFinite(wait) && wait > 0 ? t('refreshThrottled', { n: Math.ceil(wait) }) : t('refreshThrottledSoon'))
        return true
      }
      // 没真的刷新（浏览器没开、今天的 AI 次数用完、数据源用不了、密钥没填）时照实说，不报「已刷新」
      const flags = cardFlags(entry.card, data?.runtime, [])
      const secret = secretNeeds(store.getEntry(id)?.runtime ?? data?.runtime)[0]
      const reason = flags.unavailable ?? flags.skipped ?? (secret ? (secret.reason || t('needsSecret')) : null)
      toast(reason === null ? t('refreshedToast', { title: titleOf(entry.card) }) : t('refreshSkipped', { reason: reason || t('runSkipped') }))
      return true
    } catch (err) {
      fail('menuRefresh', err)
      return false
    } finally {
      store.setBusy(id, false)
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
   * 关联到项目 / 取消关联
   * @param {string} id
   * @param {string | null} projectId null 表示不关联
   * @returns {Promise<boolean>}
   */
  async function setProject (id, projectId) {
    const next = typeof projectId === 'string' && projectId ? projectId : null
    const entry = store.getEntry(id)
    if (!entry) return false
    if ((entry.card.projectId ?? null) === next) return true
    const before = await patchOptimistic(id, { projectId: next }, 'menuProject')
    if (!before) return false
    const project = store.getState().projects.list.find(item => item.id === next)
    toast(next === null ? t('projectClearedToast', { title: titleOf(before) }) : t('projectSetToast', { title: titleOf(before), name: project ? project.title : next }))
    return true
  }

  /**
   * 读取 AI 刷新今天的用量（设置抽屉里提示用）
   * @returns {Promise<{ usedToday: number, dailyLimit: number } | null>} 读不到时为 null，界面就不显示用量
   */
  async function loadAiUsage () {
    try {
      const ai = (await api.getSettings())?.ai
      const ok = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
      return isObject(ai) && ok(ai.usedToday) && ok(ai.dailyLimit) ? { usedToday: ai.usedToday, dailyLimit: ai.dailyLimit } : null
    } catch {
      return null
    }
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
   * @param {{ kind: 'create' | 'modify', prompt?: string, template?: string | null, cardId?: string, projectId?: string | null }} input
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
    // 选了模型却没能用上（宿主没指定上，或走了填草稿的退路）时要如实说一声；没选模型时为 null
    const modelWarning = modelNotice(body, result)
    let plan
    try {
      plan = await host.navigate(result)
    } catch {
      plan = planNavigation(result, {})
    }
    if (plan.status === 'failed') return { ok: false, message: t(plan.notice) }
    if (plan.status === 'manual') {
      toast([t(plan.notice), modelWarning].filter(Boolean).join(' '), { duration: 8000 })
      return {
        ok: false,
        manual: { notice: plan.notice, reason: typeof result.reason === 'string' ? result.reason : '', draft: plan.draft, sessionId: plan.sessionId, canOpen: plan.canOpen }
      }
    }
    // 主区切到会话后看板随即卸载，提示会被一并收掉；只有还停在看板上（比如宿主其实没切过去）才看得到它。
    // 看板已经卸载时不再写入：仓库是单例，写进去的提示会在下次回到看板时冒出来
    const notices = [plan.notice ? t(plan.notice) : null, modelWarning].filter(Boolean)
    if (notices.length > 0 && store.isViewing()) toast(notices.join(' '), { duration: modelWarning ? 8000 : 6000 })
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
   * 打开一个已有的会话（openSession 动作）。先看它还在不在：已归档或不存在时说明一声，留在看板上，不切走主区。
   * 判断不了时照常尝试打开
   * @param {string} sessionId
   * @returns {Promise<boolean>}
   */
  async function openExistingSession (sessionId) {
    let state = 'unknown'
    try { state = await host.sessionState(sessionId) } catch {}
    if (state === 'archived' || state === 'missing') {
      toast(t(state === 'archived' ? 'sessionArchived' : 'sessionMissing'))
      return false
    }
    return openSession(sessionId)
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
    pressButton,
    pressWidget,
    pressRow,
    openPopup,
    sandboxAct,
    testAction,
    openAuth,
    openSecret,
    authorize,
    revokeAuth,
    setSecret,
    clearSecret,
    loadRuns,
    openNotifications,
    openNotification,
    notifyArrived,
    markAllNotificationsRead: () => notify.markAllRead(),
    reloadNotifications: () => notify.load(),
    openLink,
    refresh,
    duplicate,
    togglePin,
    setHidden,
    setProject,
    loadAiUsage,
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
    /** 直接显示一条提示；extra.error 为真表示这是带原因的失败提示，停留得久一些 */
    notify: (text, extra) => { toast(text, extra?.error === true ? { error: true } : undefined) },
    toggleLock: () => store.setLocked(!store.getState().locked)
  }
}
