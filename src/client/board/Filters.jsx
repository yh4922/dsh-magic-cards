/*
 * @Description: 筛选栏：全部 / 按标签（动态计数）/ 已隐藏，右侧是按项目筛选的下拉与实时连接状态
 * @Author: Yohann
 * @Date: 2026-12-24 16:40:00
 * @FilePath: /src/client/board/Filters.jsx
 */
import { memo } from 'react'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'

/**
 * 实时连接状态对应的文案键与样式
 * @param {string} status 仓库里的 live.status
 * @returns {{ key: string, tone: 'on' | 'wait' | 'off' }}
 */
export function liveLabel (status) {
  if (status === 'connected') return { key: 'liveOn', tone: 'on' }
  if (status === 'reconnecting') return { key: 'liveReconnecting', tone: 'wait' }
  if (status === 'connecting') return { key: 'liveConnecting', tone: 'wait' }
  return { key: 'liveOff', tone: 'off' }
}

/** 下拉与按钮之间留的缝 */
const MENU_GAP = 4

/**
 * 量出按钮相对看板根节点的位置，下拉菜单据此摆放
 * @param {Element} el
 * @returns {{ anchor: { x: number, y: number, w: number, h: number }, bounds: { w: number, h: number } } | null} 不在看板里时返回 null
 */
function anchorOf (el) {
  const page = el.closest?.('.mc-page')
  if (!page) return null
  const rect = el.getBoundingClientRect()
  const base = page.getBoundingClientRect()
  return { anchor: { x: rect.left - base.left, y: rect.top - base.top, w: rect.width, h: rect.height + MENU_GAP }, bounds: { w: page.clientWidth, h: page.clientHeight } }
}

/**
 * 筛选栏
 * @param {{ summary: { visible: number, hidden: number, tags: Array<{ tag: string, count: number }> }, filter: { kind: 'all' | 'tag' | 'hidden', tag: string | null }, project?: { kind: string, id: string | null }, options?: { items: Array<{ id: string, title: string, path: string }> }, projectOpen?: boolean, live: string, onChange: (filter: { kind: string, tag: string | null }) => void, onProject?: (anchor: object) => void, lang?: unknown }} props
 * summary 是在项目筛选的结果里数出来的；project 是当前的项目筛选，options 是项目下拉的选项（用来显示选中项目的名称）；
 * onProject 打开项目下拉；lang 只用来在切换语言时重渲染
 */
export const Filters = memo(function Filters ({ summary, filter, project, options, projectOpen = false, live, onChange, onProject }) {
  const chip = on => (on ? 'mc-chip on' : 'mc-chip')
  const state = liveLabel(live)
  const picked = project?.kind === 'id' ? options?.items.find(item => item.id === project.id) : null
  // 选中的项目已经不在列表里（被移除，但还有卡片关联着）时照实说
  const name = project?.kind === 'id' ? (picked ? picked.title : t('projectGone')) : t(project?.kind === 'none' ? 'projectUnlinked' : 'allProjects')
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
      {/* 与左边的标签 / 已隐藏叠加；选了具体项目时高亮，提醒当前不是全部卡片 */}
      <button
        className={chip((project?.kind ?? 'all') !== 'all') + ' mc-pj'}
        type='button'
        aria-haspopup='menu'
        aria-expanded={projectOpen}
        aria-label={t('projectFilterNow', { name })}
        title={picked?.path || undefined}
        onClick={event => {
          const at = anchorOf(event.currentTarget)
          if (at) onProject?.(at)
        }}
      >
        <Icon name='folder' size={14} /><span className='mc-ell'>{name}</span><Icon name='chev' size={12} />
      </button>
      <span className='mc-vline' />
      <span className={state.tone === 'on' ? 'mc-live' : `mc-live ${state.tone}`} role='status'>{t(state.key)}</span>
    </nav>
  )
})
