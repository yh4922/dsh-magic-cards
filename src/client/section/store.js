/*
 * @Description: 插件设置仓库（应用级，与看板仓库解耦）：读取与保存设置、发信密码只记「是否已设置」；看板从这里读「页面内轻提示」开关，设置分区在看板没挂载时也能用
 * @Author: Yohann
 * @Date: 2026-12-24 21:10:00
 * @FilePath: /src/client/section/store.js
 */
import * as defaultApi from '../api.js'
import { toErrorState } from '../store.js'
import { applyPatch, normalizeSettings } from './model.js'

/**
 * 创建设置仓库
 * @param {{ api?: { getSettings: Function, updateSettings: Function, setSmtpPassword: Function }, initial?: object }} [options]
 * api 可替换，便于测试；initial 用于注入初始状态（渲染测试不走网络）
 */
export function createPrefsStore ({ api = defaultApi, initial } = {}) {
  let state = {
    /** idle 还没读过 / loading 首次读取中 / ready 已有设置 / error 读取失败 */
    status: 'idle',
    error: null,
    data: normalizeSettings(null),
    ...initial
  }
  const listeners = new Set()
  // 只认最后一次发起的读取：慢的旧响应不能覆盖新的结果
  let loadSeq = 0
  /** 保存一个接一个地发：两次改动的响应乱序回来时，后发的不会被先发的结果盖掉 */
  let queue = Promise.resolve()

  const setState = patch => {
    state = { ...state, ...patch }
    for (const listener of [...listeners]) listener()
  }

  /**
   * 读取设置。已有设置时是静默刷新：失败只记录错误，不清空已有的内容
   * @returns {Promise<boolean>} 是否成功
   */
  async function load () {
    const seq = ++loadSeq
    const hadData = state.status === 'ready'
    if (!hadData) setState({ status: 'loading', error: null })
    try {
      const data = normalizeSettings(await api.getSettings())
      if (seq !== loadSeq) return false
      setState({ status: 'ready', error: null, data })
      return true
    } catch (err) {
      if (seq !== loadSeq) return false
      setState(hadData ? { error: toErrorState(err) } : { status: 'error', error: toErrorState(err) })
      return false
    }
  }

  /**
   * 保存一份部分更新：先在本地生效，宿主拒绝时改回去
   * @param {object} patch 如 { notify: { toast: false } }
   * @returns {Promise<{ ok: true } | { ok: false, error: ReturnType<typeof toErrorState> }>}
   */
  function save (patch) {
    const before = state.data
    setState({ data: applyPatch(before, patch) })
    const run = async () => {
      // 这之前发起的读取晚一步回来时带的还是旧值，不能让它把刚改的设置变回去
      loadSeq++
      try {
        const data = normalizeSettings(await api.updateSettings(patch))
        setState({ status: 'ready', error: null, data })
        return { ok: true }
      } catch (err) {
        // 只把这次改的那几项改回去：排在后面的保存可能已经在本地生效了
        const reverted = {}
        for (const section of Object.keys(patch ?? {})) {
          reverted[section] = {}
          for (const key of Object.keys(patch[section] ?? {})) reverted[section][key] = before[section]?.[key]
        }
        setState({ data: applyPatch(state.data, reverted) })
        return { ok: false, error: toErrorState(err) }
      }
    }
    const result = queue.then(run, run)
    queue = result.then(() => {}, () => {})
    return result
  }

  /**
   * 设置、更换或清除发信密码。值只经过这一次调用：不进仓库、不进日志，仓库里只记「是否已设置」
   * @param {string} value 空串表示清除
   * @returns {Promise<{ ok: true } | { ok: false, error: ReturnType<typeof toErrorState> }>}
   */
  async function setPassword (value) {
    try {
      const data = await api.setSmtpPassword(value)
      setState({ data: { ...state.data, smtpPasswordSet: data?.smtpPasswordSet === true } })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: toErrorState(err) }
    }
  }

  return {
    getState: () => state,
    /**
     * 订阅仓库变化
     * @param {() => void} listener
     * @returns {() => void} 取消订阅
     */
    subscribe (listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    load,
    save,
    setPassword,
    /** 新通知到达时要不要在页面里弹轻提示。设置还没读到时按开着算 */
    toastEnabled: () => state.data.notify.toast !== false
  }
}

/** 页面使用的设置仓库单例 */
export const prefsStore = createPrefsStore()
