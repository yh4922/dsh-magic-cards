/*
 * @Description: 图片组件：普通外观里占满剩余空间；图片外观的卡片里铺满整张卡片，文字压在底部渐变上
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/widgets/Image.jsx
 */
import { t } from '../i18n.js'
import { carouselDots, safeImageSrc, toNumber, toText } from './calc.js'

/**
 * 图片下方 / 底部的说明文字：副标题缺省用「第 N 张，共 M 张」
 * @param {{ sub?: unknown, index?: unknown, total?: unknown }} item
 * @returns {string}
 */
function subText (item) {
  const sub = toText(item.sub)
  if (sub) return sub
  const index = toNumber(item.index)
  const total = toNumber(item.total)
  return index !== null && total !== null ? t('photoIndex', { index, total }) : ''
}

/**
 * 铺满卡片的底图（卡片外观为 image 时由卡片直接渲染，是卡片的直接子节点）
 * @param {{ item: { src?: string, alt?: string } }} props
 */
export function CoverPhoto ({ item }) {
  const src = safeImageSrc(item.src)
  return src ? <img className='mc-photo' src={src} alt={toText(item.alt)} draggable={false} /> : null
}

/**
 * 压在底图渐变上的说明：标题、第几张、分页圆点。与底图分开渲染，是因为卡片要把其余组件插在两者之间
 * @param {{ item: { caption?: string, sub?: string, index?: number, total?: number } }} props
 */
export function CoverCaption ({ item }) {
  const caption = toText(item.caption)
  const sub = subText(item)
  const dots = carouselDots(item.index, item.total)
  if (!caption && !sub && dots.count === 0) return null
  return (
    <div className='mc-cap'>
      {caption && <b>{caption}</b>}
      {sub && <span className='mc-tn'>{sub}</span>}
      {dots.count > 0 && (
        <div className='mc-dots' aria-hidden='true'>
          {Array.from({ length: dots.count }, (_, index) => <i key={index} className={index === dots.active ? 'on' : undefined} />)}
        </div>
      )}
    </div>
  )
}

/**
 * 图片（普通外观）
 * @param {{ item: { src?: string, alt?: string, caption?: string, sub?: string, index?: number, total?: number } }} props
 */
export function Image ({ item }) {
  const src = safeImageSrc(item.src)
  const text = [toText(item.caption), subText(item)].filter(Boolean).join(' · ')
  return (
    <>
      <figure className='mc-fig'>
        {src
          ? <img src={src} alt={toText(item.alt)} draggable={false} />
          : <span>{toText(item.alt) || t('imageBlocked')}</span>}
      </figure>
      {text && <div className='mc-cf'><span className='mc-ell'>{text}</span></div>}
    </>
  )
}
