/*
 * @Description: 可用性条：最近若干次检查的成功与失败，状态列表与可用性组件共用
 * @Author: Yohann
 * @Date: 2026-12-24 16:25:00
 * @FilePath: /src/client/widgets/Ticks.jsx
 */

/**
 * 可用性条。纯装饰，读数由旁边的文字给出，所以对读屏隐藏
 * @param {{ ticks: boolean[] }} props ticks 为 normalizeTicks 的结果，true 表示成功
 */
export function Ticks ({ ticks }) {
  return (
    <span className='mc-ticks' aria-hidden='true'>
      {ticks.map((ok, index) => <i key={index} className={ok ? undefined : 'bad'} />)}
    </span>
  )
}
