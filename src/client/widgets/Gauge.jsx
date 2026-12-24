/*
 * @Description: 仪表盘组件：半圆表盘，显示有上下限的读数（温度、负载等）
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Gauge.jsx
 */
import { colorStyle, gaugeArc, toText } from './calc.js'

// 表盘路径取自设计稿：圆心 (56, 56)、半径 44 的上半圆，从左端画到右端
const ARC_PATH = 'M12 56A44 44 0 0 1 100 56'

/**
 * 仪表盘
 * @param {{ item: { value?: number, min?: number, max?: number, unit?: string, color?: string } }} props
 */
export function Gauge ({ item }) {
  const { dash, length } = gaugeArc(item.value, item.min, item.max)
  const unit = toText(item.unit)
  return (
    <div className='mc-gaugew' style={colorStyle(item.color)}>
      <svg className='mc-gauge' viewBox='0 0 112 62' aria-hidden='true'>
        <path className='tr' d={ARC_PATH} />
        {dash > 0 && <path className='vl' d={ARC_PATH} strokeDasharray={`${dash} ${length}`} />}
      </svg>
      <b>{toText(item.value)}{unit && <small>{unit}</small>}</b>
    </div>
  )
}
