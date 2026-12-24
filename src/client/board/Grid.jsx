/*
 * @Description: 卡片网格：12 列 CSS 网格，按每张卡片的 layout 定位。本里程碑不做拖拽与缩放
 * @Author: Yohann
 * @Date: 2026-12-24 16:40:00
 * @FilePath: /src/client/board/Grid.jsx
 */
import { Card } from './Card.jsx'

/**
 * 卡片网格
 * @param {{ entries: Array<{ card: any, runtime: any, layout: { x: number, y: number, w: number, h: number } }>, label: string, children?: any }} props
 * children 用于在网格里追加说明文字（如已隐藏视图底部的提示）
 */
export function Grid ({ entries, label, children }) {
  return (
    <section className='mc-grid' aria-label={label}>
      {entries.map(entry => <Card key={entry.card.id} entry={entry} layout={entry.layout} />)}
      {children}
    </section>
  )
}
