/*
 * @Description: 文本组件用的 Markdown 子集解析：加粗、行内代码、链接、无序列表、围栏代码块，输出结构化片段
 * @Author: Yohann
 * @Date: 2026-12-24 15:55:00
 * @FilePath: /src/client/widgets/markdown.js
 */
import { safeHref, toText } from './calc.js'

// 卡片内容来自 AI 或外部数据源，这里只产出结构化片段，由组件转成 React 节点，全程不拼 HTML
const INLINE_SOURCE = '\\*\\*([^*\\n]+)\\*\\*|`([^`\\n]+)`|\\[([^\\]\\n]+)\\]\\(([^)\\s]+)\\)'
const BULLET_RE = /^\s*[-*•]\s+(.*)$/
const FENCE_RE = /^\s*```/

/** 单段文本的长度上限：防止异常数据源把几兆字节的内容塞进卡片 */
const TEXT_MAX = 8000

/**
 * 解析一行里的行内标记
 * @param {string} line
 * @returns {Array<{ type: 'text' | 'strong' | 'code' | 'link', text: string, href?: string }>}
 */
export function parseInline (line) {
  const out = []
  const push = text => {
    if (!text) return
    const last = out[out.length - 1]
    if (last && last.type === 'text') last.text += text
    else out.push({ type: 'text', text })
  }
  let cursor = 0
  // 每次新建带 g 标志的正则，避免 lastIndex 在调用之间串状态
  for (const match of line.matchAll(new RegExp(INLINE_SOURCE, 'g'))) {
    push(line.slice(cursor, match.index))
    cursor = match.index + match[0].length
    if (match[1] !== undefined) {
      out.push({ type: 'strong', text: match[1] })
    } else if (match[2] !== undefined) {
      out.push({ type: 'code', text: match[2] })
    } else {
      const href = safeHref(match[4])
      // 不是 http(s) 的链接只保留文字，不生成可点击的地址
      if (href) out.push({ type: 'link', text: match[3], href })
      else push(match[3])
    }
  }
  push(line.slice(cursor))
  return out
}

/**
 * 把文本解析成块：段落、无序列表、代码块
 * @param {unknown} input
 * @param {{ list?: boolean }} [options] list 为真时每个非空行都当作一个列表项（行首的 "- " 可有可无）
 * @returns {Array<{ type: 'p', inline: any[] } | { type: 'ul', items: any[][] } | { type: 'code', text: string }>}
 */
export function parseMarkdown (input, { list = false } = {}) {
  const text = toText(input).slice(0, TEXT_MAX).replace(/\r\n?/g, '\n')
  const blocks = []
  let items = null
  let code = null
  const closeList = () => {
    if (items) blocks.push({ type: 'ul', items })
    items = null
  }
  for (const line of text.split('\n')) {
    if (code !== null) {
      if (FENCE_RE.test(line)) {
        blocks.push({ type: 'code', text: code.join('\n') })
        code = null
      } else {
        code.push(line)
      }
      continue
    }
    if (!list && FENCE_RE.test(line)) {
      closeList()
      code = []
      continue
    }
    if (line.trim() === '') {
      closeList()
      continue
    }
    const bullet = BULLET_RE.exec(line)
    if (bullet || list) {
      items = items ?? []
      items.push(parseInline(bullet ? bullet[1] : line.trim()))
      continue
    }
    closeList()
    blocks.push({ type: 'p', inline: parseInline(line.trim()) })
  }
  // 没写结束围栏时把已收集的内容照样当代码块显示，不丢内容
  if (code !== null) blocks.push({ type: 'code', text: code.join('\n') })
  closeList()
  return blocks
}
