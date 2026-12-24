/*
 * @Description: 筛选栏：全部 / 按标签（动态计数）/ 已隐藏；按项目筛选先占位
 * @Author: Yohann
 * @Date: 2026-12-24 16:40:00
 * @FilePath: /src/client/board/Filters.jsx
 */
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'

/**
 * 筛选栏
 * @param {{ summary: { visible: number, hidden: number, tags: Array<{ tag: string, count: number }> }, filter: { kind: 'all' | 'tag' | 'hidden', tag: string | null }, onChange: (filter: { kind: string, tag: string | null }) => void }} props
 */
export function Filters ({ summary, filter, onChange }) {
  const chip = on => (on ? 'mc-chip on' : 'mc-chip')
  return (
    <nav className='mc-filters' aria-label={t('filters')}>
      <button className={chip(filter.kind === 'all')} type='button' aria-pressed={filter.kind === 'all'} onClick={() => onChange({ kind: 'all', tag: null })}>
        {t('filterAll')}<b>{summary.visible}</b>
      </button>
      {summary.tags.map(({ tag, count }) => {
        const on = filter.kind === 'tag' && filter.tag === tag
        return (
          <button key={tag} className={chip(on)} type='button' aria-pressed={on} onClick={() => onChange({ kind: 'tag', tag })}>
            {tag}<b>{count}</b>
          </button>
        )
      })}
      <span className='mc-vline' />
      <button className={chip(filter.kind === 'hidden')} type='button' aria-pressed={filter.kind === 'hidden'} onClick={() => onChange({ kind: 'hidden', tag: null })}>
        <Icon name='eyeoff' size={14} />{t('filterHidden')}<b>{summary.hidden}</b>
      </button>
      <span className='mc-sp' />
      {/* 按项目筛选要等项目关联接入，先禁用占位 */}
      <button className='mc-chip' type='button' disabled title={t('comingSoon', { name: t('allProjects') })}>
        <Icon name='folder' size={14} />{t('allProjects')}<Icon name='chev' size={12} />
      </button>
    </nav>
  )
}
