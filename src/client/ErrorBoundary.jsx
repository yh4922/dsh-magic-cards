/*
 * @Description: React 错误边界：子树渲染出错时显示一行提示，不让宿主的槽位变成空白
 * @Author: Yohann
 * @Date: 2026-12-24 16:05:00
 * @FilePath: /src/client/ErrorBoundary.jsx
 */
import { Component } from 'react'

/**
 * 从任意抛出物里取一句可读的说明
 * @param {unknown} error
 * @returns {string}
 */
export function errorMessage (error) {
  if (error && typeof error === 'object' && typeof error.message === 'string' && error.message) return error.message
  try {
    return String(error)
  } catch {
    return 'unknown error'
  }
}

/**
 * 错误边界。看板根节点包一层（整页兜底），每张卡片再各包一层（一张卡片出错不影响其他卡片）。
 * 这个插件装在用户正在用的界面里，渲染异常必须就地消化，不能向上抛给宿主。
 * @extends {Component<{ fallback: (message: string) => any, resetKey?: unknown, children?: any }, { failed: boolean, error: unknown, resetKey: unknown }>}
 */
export class ErrorBoundary extends Component {
  constructor (props) {
    super(props)
    this.state = { failed: false, error: null, resetKey: props.resetKey }
  }

  static getDerivedStateFromError (error) {
    // 用单独的标记而不是判断 error 是否为空：被抛出的值本身可以是 null / undefined
    return { failed: true, error }
  }

  // resetKey 变了说明输入已经换了（比如卡片数据刷新），给子树一次重新渲染的机会，而不是永远停在错误提示上
  static getDerivedStateFromProps (props, state) {
    if (props.resetKey !== state.resetKey) return { failed: false, error: null, resetKey: props.resetKey }
    return null
  }

  componentDidCatch (error) {
    try { console.error('[magic-cards] render failed:', error) } catch {}
  }

  render () {
    if (!this.state.failed) return this.props.children
    const message = errorMessage(this.state.error)
    try {
      return this.props.fallback(message)
    } catch {
      // 连提示都渲染失败时退到最朴素的一行文字
      return <p className='mc-crash'>{message}</p>
    }
  }
}
