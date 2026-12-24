/*
 * @Description: 右侧栏面板用的仓库外观：卡片、项目、实时状态都来自看板仓库（同一份数据），浮层与轻提示各面板自己一份，互不串台
 * @Author: Yohann
 * @Date: 2026-12-24 21:10:00
 * @FilePath: /src/client/panel/panelStore.js
 */

/**
 * 给一个面板实例包一层仓库外观。接口与看板仓库相同，所以卡片、菜单、对话框、抽屉这些组件和看板操作集都能原样复用。
 * 为什么不直接共用看板仓库：浮层和轻提示是「哪个界面上正开着什么」，分栏时同一个会话可以同时开着两个面板，
 * 共用的话在一个面板里点开菜单，另一个面板（以及看板）也会跟着弹出来
 * @param {ReturnType<typeof import('../store.js').createBoardStore>} base 看板仓库
 */
export function createPanelStore (base) {
  /** 这个面板自己的界面状态 */
  let ui = { overlay: null, toast: null }
  let toastSeq = 0
  /** 面板此刻是否显示着 */
  let viewing = false
  const listeners = new Set()
  /** 合成快照的缓存：看板仓库的快照和自己的界面状态都没换时返回同一个对象，useSyncExternalStore 才不会空转 */
  const cache = { board: { from: null, ui: null, value: null }, full: { from: null, ui: null, value: null } }

  function compose (slot, from) {
    if (slot.from !== from || slot.ui !== ui || slot.value === null) {
      slot.from = from
      slot.ui = ui
      // 面板不拖拽、不高亮新卡片：这两项固定为空，免得看板上的拖拽预览漏到面板里
      slot.value = { ...from, overlay: ui.overlay, toast: ui.toast, draft: null, spotlight: null }
    }
    return slot.value
  }

  const setUi = patch => {
    ui = { ...ui, ...patch }
    for (const listener of [...listeners]) listener()
  }

  /** 同时订阅看板仓库与自己的界面状态 */
  const subscribeWith = baseSubscribe => listener => {
    const off = baseSubscribe(listener)
    listeners.add(listener)
    return () => {
      off()
      listeners.delete(listener)
    }
  }

  return {
    ...base,
    getState: () => compose(cache.full, base.getState()),
    subscribe: subscribeWith(base.subscribe),
    getBoardState: () => compose(cache.board, base.getBoardState()),
    subscribeBoard: subscribeWith(base.subscribeBoard),
    /**
     * 打开一个浮层（替换这个面板当前的）
     * @param {{ kind: string, id?: string, anchor?: object } | null} overlay
     */
    openOverlay (overlay) {
      setUi({ overlay: overlay ?? null })
    },
    /** 关闭这个面板当前的浮层 */
    closeOverlay () {
      if (ui.overlay !== null) setUi({ overlay: null })
    },
    /**
     * 在这个面板里显示一条轻提示
     * @param {{ text: string, actionLabel?: string, onAction?: () => unknown, duration?: number }} toast
     * @returns {number} 提示的 id
     */
    showToast (toast) {
      const id = ++toastSeq
      setUi({ toast: { duration: 4000, ...toast, id } })
      return id
    },
    /**
     * 收起轻提示
     * @param {number} [id] 给了就只收起这一条
     */
    dismissToast (id) {
      if (ui.toast === null) return
      if (id !== undefined && ui.toast.id !== id) return
      setUi({ toast: null })
    },
    /**
     * 从列表里移除一张卡片，这张卡片在面板里开着的浮层一并关掉
     * @param {string} id
     */
    removeEntry (id) {
      const removed = base.removeEntry(id)
      if (ui.overlay?.id === id) setUi({ overlay: null })
      return removed
    },
    /**
     * 面板显示 / 隐藏时登记。隐藏后浮层与提示一并收掉：它们的位置、定时器只对这一次显示有意义
     * @param {number | null} since 非空表示正显示着
     */
    setViewing (since) {
      viewing = since !== null && since !== undefined
      if (!viewing && (ui.overlay !== null || ui.toast !== null)) setUi({ overlay: null, toast: null })
    },
    /** 面板此刻是否正显示着 */
    isViewing: () => viewing,
    // 以下几项是看板专有的（拖拽预览、新卡片高亮、布局锁定），面板里一律不生效
    setDraft () {},
    clearSpotlight () {},
    locateCard: () => null
  }
}
