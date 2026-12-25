/*
 * @Description: 浮层里用到的小控件：分段选择、开关、色板、下拉、带错误提示的字段。样式类照设计稿，补上键盘操作与 aria 属性
 * @Author: Yohann
 * @Date: 2026-12-24 16:30:00
 * @FilePath: /src/client/overlays/controls.jsx
 */
import { Icon } from '../icons.jsx'

/**
 * 单选组里按方向键后选中哪一项（到头回绕）
 * @param {Array<{ value: unknown, disabled?: boolean }>} options
 * @param {unknown} value 当前选中的值
 * @param {string} key 按键
 * @returns {unknown} 新的值；不是方向键或没有可选项时返回 undefined
 */
export function radioMove (options, value, key) {
  const step = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : (key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 0)
  const enabled = options.filter(option => !option.disabled)
  if (step === 0 || enabled.length === 0) return undefined
  const at = enabled.findIndex(option => option.value === value)
  return enabled[(Math.max(at, 0) + step + enabled.length) % enabled.length].value
}

/** 单选项的键盘处理：方向键换选项并把焦点跟过去，空格 / 回车选中当前项 */
function onRadioKey (event, options, value, onChange) {
  if (event.key === ' ' || event.key === 'Enter') {
    event.preventDefault()
    const own = event.currentTarget.getAttribute('data-value')
    const option = options.find(item => String(item.value) === own)
    if (option && !option.disabled) onChange(option.value)
    return
  }
  const next = radioMove(options, value, event.key)
  if (next === undefined) return
  event.preventDefault()
  onChange(next)
  // 选中项才在 Tab 顺序里，换了选项要把焦点带过去
  const group = event.currentTarget.parentElement
  const target = group ? [...group.children].find(el => el.getAttribute('data-value') === String(next)) : null
  try { target?.focus() } catch {}
}

/**
 * 分段选择（单选）
 * @param {{ label: string, options: Array<{ value: any, label: string, disabled?: boolean }>, value: any, onChange: (value: any) => void }} props
 */
export function Segmented ({ label, options, value, onChange }) {
  const hasCurrent = options.some(option => option.value === value)
  return (
    <div className='mc-seg' role='radiogroup' aria-label={label}>
      {options.map((option, index) => {
        const on = option.value === value
        return (
          <span
            key={String(option.value)}
            className={on ? 'on' : undefined}
            role='radio'
            aria-checked={on}
            aria-disabled={option.disabled ? true : undefined}
            data-value={String(option.value)}
            // 没有任何一项被选中时，第一项留在 Tab 顺序里，否则这一组用键盘进不来
            tabIndex={on || (!hasCurrent && index === 0) ? 0 : -1}
            onClick={() => { if (!option.disabled) onChange(option.value) }}
            onKeyDown={event => onRadioKey(event, options, value, onChange)}
          >
            {option.label}
          </span>
        )
      })}
    </div>
  )
}

/**
 * 主题色六选一
 * @param {{ label: string, colors: string[], value: string, onChange: (value: string) => void, names: (color: string) => string }} props
 * names 给出每个颜色的读屏名称
 */
export function Swatches ({ label, colors, value, onChange, names }) {
  const options = colors.map(color => ({ value: color }))
  return (
    <div className='mc-sws' role='radiogroup' aria-label={label}>
      {colors.map(color => (
        <i
          key={color}
          className={color === value ? 'on' : undefined}
          style={{ '--sk': `var(--mc-${color})` }}
          role='radio'
          aria-checked={color === value}
          aria-label={names(color)}
          title={names(color)}
          data-value={color}
          tabIndex={color === value ? 0 : -1}
          onClick={() => onChange(color)}
          onKeyDown={event => onRadioKey(event, options, value, onChange)}
        />
      ))}
    </div>
  )
}

/**
 * 开关
 * @param {{ label: string, checked: boolean, onChange: (checked: boolean) => void, small?: boolean }} props
 */
export function Switch ({ label, checked, onChange, small }) {
  const classes = ['mc-sw']
  if (small) classes.push('sm')
  if (checked) classes.push('on')
  return (
    <span
      className={classes.join(' ')}
      role='switch'
      aria-checked={checked}
      aria-label={label}
      tabIndex={0}
      onClick={() => onChange(!checked)}
      onKeyDown={event => {
        if (event.key !== ' ' && event.key !== 'Enter') return
        event.preventDefault()
        onChange(!checked)
      }}
    />
  )
}

/**
 * 下拉选择。用原生 select：自带键盘操作与读屏支持，弹出的列表也不需要往页面里另挂节点
 * @param {{ label: string, value: string, options: Array<{ value: string, label: string, disabled?: boolean }>, onChange: (value: string) => void, disabled?: boolean, className?: string, title?: string }} props
 * 选项的 disabled 为真时列出来但不能选（比如卡片还没有弹窗时的「打开弹窗」）
 */
export function Select ({ label, value, options, onChange, disabled, className, title }) {
  return (
    <select
      className={className ? `mc-in ${className}` : 'mc-in'}
      aria-label={label}
      title={title}
      value={value}
      disabled={disabled}
      onChange={event => onChange(event.target.value)}
    >
      {options.map(option => <option key={option.value} value={option.value} disabled={option.disabled ? true : undefined}>{option.label}</option>)}
    </select>
  )
}

/**
 * 字段下方的错误提示
 * @param {{ text?: string | null }} props
 */
export function FieldError ({ text }) {
  if (!text) return null
  return <small className='mc-ferr' role='alert'><Icon name='warn' size={12} />{text}</small>
}
