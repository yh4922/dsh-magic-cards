/*
 * @Description: 卡片：四种外观、标题栏开关、置顶与项目标记、异常 / 待授权 / 已隐藏状态，内容由组件库渲染
 * @Author: Yohann
 * @Date: 2026-12-24 16:40:00
 * @FilePath: /src/client/board/Card.jsx
 */
import { ErrorBoundary } from '../ErrorBoundary.jsx'
import { t } from '../i18n.js'
import { Icon } from '../icons.jsx'
import { Ago } from '../widgets/Ago.jsx'
import { dateTimeText, toText } from '../widgets/calc.js'
import { CoverCaption, CoverPhoto } from '../widgets/Image.jsx'
import { resolveWidget } from '../widgets/registry.js'
import { cardClassName, cardFlags, cardStyle, latestAt, renderChildren } from './model.js'

/**
 * 标题栏：图标、标题、置顶与项目标记、状态标签，右侧是更新时间（或待授权 / 已暂停）
 * @param {{ card: any, runtime: any, flags: ReturnType<typeof cardFlags> }} props
 */
function CardHead ({ card, runtime, flags }) {
  const at = latestAt(runtime)
  return (
    <div className='mc-ch'>
      {card.icon && <Icon name={card.icon} size={14} />}
      <strong>{toText(card.title)}</strong>
      {card.pinned === true && <Icon name='pin' size={12} className='mc-pin' label={t('pinned')} />}
      {card.projectId && <Icon name='folder' size={12} className='mc-proj' label={t('projectLinked')} />}
      {flags.alerts > 0 && <span className='mc-tag err'>{t('alertCount', { n: flags.alerts })}</span>}
      {flags.ai && <span className='mc-tag acc'>{t('aiRefresh')}</span>}
      <span className='mc-sp' />
      {flags.hidden && <span className='mc-tag'>{t('paused')}</span>}
      {!flags.hidden && flags.pending && <span className='mc-tag warn'>{t('pendingAuth')}</span>}
      {!flags.hidden && !flags.pending && at !== null && <span className='mc-meta swap'><Ago at={at} /></span>}
    </div>
  )
}

/**
 * 卡片本体
 * @param {{ entry: { card: any, runtime: any }, layout: { x: number, y: number, w: number, h: number } }} props
 */
function CardBody ({ entry, layout }) {
  const { card, runtime } = entry
  const children = renderChildren(card, runtime)
  const flags = cardFlags(card, runtime, children)
  const ctx = { history: runtime?.history, skin: flags.skin }
  // 图片外观：第一个图片组件升级成铺满卡片的底图，其余组件照常排在内容区
  const coverIndex = flags.skin === 'image' ? children.findIndex(child => child.type === 'image') : -1
  const cover = coverIndex === -1 ? null : children[coverIndex]
  const rest = children.map((item, index) => ({ item, index })).filter(({ index }) => index !== coverIndex)
  const isHtml = card.view?.type === 'html'
  const title = toText(card.title)
  return (
    <article className={cardClassName(flags)} style={cardStyle(flags, layout)} aria-label={title || undefined} data-card-id={card.id}>
      {flags.showTitle && <CardHead card={card} runtime={runtime} flags={flags} />}
      {cover && <CoverPhoto item={cover} />}
      {(rest.length > 0 || isHtml) && (
        <div className='mc-cb'>
          {isHtml && <div className='mc-sand'><Icon name='canvas' />{t('htmlViewSoon')}</div>}
          {rest.map(({ item, index }) => {
            const Widget = resolveWidget(item.type)
            return <Widget key={index} item={item} ctx={ctx} />
          })}
        </div>
      )}
      {cover && <CoverCaption item={cover} />}
      {flags.hidden && (
        <div className='mc-row'>
          <span className='mc-sub mc-tn mc-s12 mc-ell'>{t('pausedAt', { time: dateTimeText(card.updatedAt) })}</span>
          <span className='mc-sp' />
          {/* 恢复显示要等卡片修改接口接入（看板交互里程碑），先禁用占位 */}
          <button className='mc-btn sm' type='button' disabled title={t('comingSoon', { name: t('restore') })}>{t('restore')}</button>
        </div>
      )}
      {!flags.hidden && (
        <>
          {/* 「更多」菜单与缩放手柄本里程碑只画样子，悬停时由样式显示 */}
          <button className='mc-ibtn sm mc-more' type='button' aria-label={t('more')} title={t('more')}><Icon name='more' /></button>
          <Icon name='grip' className='mc-grip' />
        </>
      )}
    </article>
  )
}

/**
 * 一张卡片。外面包一层错误边界：这张卡片的规格或数据有问题时只影响它自己，原位显示一行提示
 * @param {{ entry: { card: any, runtime: any }, layout: { x: number, y: number, w: number, h: number } }} props
 */
export function Card ({ entry, layout }) {
  const position = { '--x': layout.x, '--y': layout.y, '--w': layout.w, '--h': layout.h }
  return (
    <ErrorBoundary
      // 列表刷新后 entry 是新对象，出过错的卡片会重新尝试渲染
      resetKey={entry}
      fallback={message => (
        <article className='mc-card is-alert' style={position}>
          <p className='mc-crash' role='alert'>{t('cardCrashed', { error: message })}</p>
        </article>
      )}
    >
      <CardBody entry={entry} layout={layout} />
    </ErrorBoundary>
  )
}
