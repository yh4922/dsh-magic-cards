/*
 * @Description: 线条图标：侧栏入口使用的魔法棒
 * @Author: Yohann
 * @Date: 2026-12-24 15:05:00
 * @FilePath: /src/client/icons.jsx
 */

/**
 * 魔法棒线条图标，颜色跟随 currentColor
 * @param {{ size?: number, active?: boolean }} props size 为边长（像素），active 表示侧栏条目处于选中态
 */
export function WandIcon ({ size, active }) {
  const edge = typeof size === 'number' && size > 0 ? size : 16
  return (
    <svg
      width={edge}
      height={edge}
      viewBox='0 0 24 24'
      fill='none'
      stroke='currentColor'
      strokeWidth={active ? 2 : 1.7}
      strokeLinecap='round'
      strokeLinejoin='round'
      aria-hidden='true'
      style={{ display: 'block', flex: 'none' }}
    >
      <path d='M4.5 19.5 13.5 10.5' />
      <path d='M17 3.5 18.2 6.3 21 7.5 18.2 8.7 17 11.5 15.8 8.7 13 7.5 15.8 6.3Z' />
      <path d='M8 4.5v3M6.5 6h3' />
      <path d='M19 15v3M17.5 16.5h3' />
    </svg>
  )
}
