/*
 * @Description: 文本组件：便签、AI 摘要。支持 Markdown 子集（加粗、行内代码、链接、无序列表、代码块）
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Text.jsx
 */
import { parseMarkdown } from './markdown.js'

/**
 * 把行内片段转成 React 节点。全程走 React 的文本转义，不使用 dangerouslySetInnerHTML：
 * 卡片内容来自 AI 和外部数据源，不能让其中的标签被当成 HTML 执行
 * @param {Array<{ type: string, text: string, href?: string }>} inline
 */
function renderInline (inline) {
  return inline.map((part, index) => {
    if (part.type === 'strong') return <strong key={index}>{part.text}</strong>
    if (part.type === 'code') return <code key={index}>{part.text}</code>
    if (part.type === 'link') return <a key={index} className='mc-a' href={part.href} target='_blank' rel='noopener noreferrer'>{part.text}</a>
    return part.text
  })
}

/**
 * 文本
 * @param {{ item: { text?: string, list?: boolean } }} props list 为真时每一行都是一个列表项
 */
export function Text ({ item }) {
  const blocks = parseMarkdown(item.text, { list: item.list === true })
  return blocks.map((block, index) => {
    if (block.type === 'ul') {
      return <ul key={index} className='mc-ul'>{block.items.map((inline, i) => <li key={i}>{renderInline(inline)}</li>)}</ul>
    }
    if (block.type === 'code') {
      return <div key={index} className='mc-code'><span className='clamp'>{block.text}</span></div>
    }
    return <div key={index} className='mc-md'><p>{renderInline(block.inline)}</p></div>
  })
}
