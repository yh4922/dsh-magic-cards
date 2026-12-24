/*
 * @Description: 线条图标：侧栏入口的魔法棒，以及看板与卡片用到的整套图标（按名称取用）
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

/*
 * 图标数据照搬设计稿 board.html 里的 <symbol>，24×24 画布。
 * 字符串是 path 的 d；数组是 [标签名, 属性]。用数据而不是现成的 JSX 元素，是为了模块加载时不产生任何 React 调用。
 */
const ICONS = {
  plus: ['M12 5v14M5 12h14'],
  bell: ['M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0'],
  lock: [['rect', { x: 5, y: 11, width: 14, height: 9, rx: 2 }], 'M8 11V8a4 4 0 0 1 8 0v3'],
  arrange: [
    ['rect', { x: 4, y: 4, width: 7, height: 9, rx: 1.5 }],
    ['rect', { x: 13, y: 4, width: 7, height: 5, rx: 1.5 }],
    ['rect', { x: 13, y: 11, width: 7, height: 9, rx: 1.5 }],
    ['rect', { x: 4, y: 15, width: 7, height: 5, rx: 1.5 }]
  ],
  more: [['path', { d: 'M5 12h.01M12 12h.01M19 12h.01', strokeWidth: 2.6 }]],
  pin: ['M9 4h6l-1 6 3 3H7l3-3zM12 13v7'],
  refresh: ['M20 11a8 8 0 0 0-14.6-4.4L4 8M4 4v4h4M4 13a8 8 0 0 0 14.6 4.4L20 16M20 20v-4h-4'],
  cpu: [
    ['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 }],
    ['rect', { x: 10, y: 10, width: 4, height: 4, rx: 0.5 }],
    'M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3'
  ],
  ram: [['rect', { x: 3, y: 7, width: 18, height: 9, rx: 1.5 }], 'M7 10v3M11 10v3M15 10v3M6 16v3M18 16v3'],
  net: ['M7 4v14M3.5 14.5L7 18l3.5-3.5M17 20V6M13.5 9.5L17 6l3.5 3.5'],
  timer: ['M7 3h10M7 21h10M8 3c0 6 8 5 8 9s-8 3-8 9M16 3c0 6-8 5-8 9s8 3 8 9'],
  pulse: ['M3 12h4l2-6 4 12 2-6h6'],
  rss: ['M5 5a14 14 0 0 1 14 14M5 11a8 8 0 0 1 8 8M5.5 18.5h.01'],
  globe: [['circle', { cx: 12, cy: 12, r: 9 }], 'M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18'],
  spark: ['M11 4l1.8 5.2L18 11l-5.2 1.8L11 18l-1.8-5.2L4 11l5.2-1.8zM19 16v4M17 18h4'],
  term: [['rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }], 'M7 10l3 2-3 2M12.5 14H16'],
  chat: ['M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3v-3H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z'],
  api: ['M9 4c-3 0-2 4-2 5s-1 3-3 3c2 0 3 2 3 3s-1 5 2 5M15 4c3 0 2 4 2 5s1 3 3 3c-2 0-3 2-3 3s1 5-2 5'],
  note: ['M6 4h9l4 4v12H6zM14 4v5h5M9 13h6M9 16.5h4'],
  eyeoff: ['M4 4l16 16M10 6.4A9.5 9.5 0 0 1 21 12a12 12 0 0 1-2.4 3.2M14.4 17.6A9.5 9.5 0 0 1 3 12a12 12 0 0 1 3-3.6M9.9 9.9a3 3 0 0 0 4.2 4.2'],
  trash: ['M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13'],
  copy: [['rect', { x: 9, y: 9, width: 11, height: 11, rx: 2 }], 'M5 15V6a1 1 0 0 1 1-1h9'],
  gear: [['circle', { cx: 12, cy: 12, r: 3 }], 'M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8'],
  export: ['M12 4v11M8 11l4 4 4-4M5 19h14'],
  import: ['M12 15V4M8 8l4-4 4 4M5 19h14'],
  x: ['M6 6l12 12M18 6L6 18'],
  warn: ['M12 4l9 16H3zM12 10v4.5M12 17.5v.01'],
  link: ['M14 5h5v5M19 5l-8 8M11 6H6a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-5'],
  grip: ['M20 13l-7 7M20 7L7 20'],
  chev: ['M6 9l6 6 6-6'],
  back: ['M15 6l-6 6 6 6'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  photo: [['rect', { x: 4, y: 5, width: 16, height: 14, rx: 2 }], 'M4.5 16l4-4.5 3.5 3.5 2.5-2.5 5 4.5M15.5 9.5h.01'],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  canvas: [['rect', { x: 4, y: 5, width: 16, height: 14, rx: 2 }], 'M8 15l3-4 2.5 3 1.5-2 2 3']
}

/** 卡片 icon 字段写了不认识的名称时用的图标 */
const FALLBACK_ICON = 'note'

/** 可用的图标名称 */
export const ICON_NAMES = Object.keys(ICONS)

/**
 * 是否有这个名称的图标
 * @param {unknown} name
 * @returns {boolean}
 */
export function hasIcon (name) {
  return typeof name === 'string' && Object.hasOwn(ICONS, name)
}

/**
 * 按名称渲染线条图标，尺寸与描边由样式类 .mc-i 决定，颜色跟随 currentColor
 * @param {{ name: string, size?: 12 | 14 | 16, className?: string, label?: string, tip?: boolean }} props
 * size 为边长（像素）；label 非空时图标带含义（如「已置顶」），否则对读屏隐藏；tip 为真时悬停也显示 label
 */
export function Icon ({ name, size, className, label, tip }) {
  const shapes = ICONS[hasIcon(name) ? name : FALLBACK_ICON]
  const classes = ['mc-i']
  if (size === 14) classes.push('s14')
  if (size === 12) classes.push('s12')
  if (className) classes.push(className)
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }
  return (
    <svg className={classes.join(' ')} viewBox='0 0 24 24' {...a11y}>
      {tip && label && <title>{label}</title>}
      {shapes.map((shape, index) => {
        if (typeof shape === 'string') return <path key={index} d={shape} />
        const [Tag, attrs] = shape
        return <Tag key={index} {...attrs} />
      })}
    </svg>
  )
}
