/*
 * @Description: AI 建卡 / 改卡对话框的数据模型（纯函数）：模板列表的整理与兜底、点模板时的填充与覆盖确认、提交给宿主的请求体
 * @Author: Yohann
 * @Date: 2026-12-24 18:40:00
 * @FilePath: /src/client/overlays/sessionModel.js
 */
import { t } from '../i18n.js'

/** 内置的 8 个模板：宿主的模板接口不可用时用它们兜底；key / hintKey 是文案键 */
export const TEMPLATES = Object.freeze([
  { id: 'system', key: 'tplSystem', hintKey: 'tplSystemHint', icon: 'cpu' },
  { id: 'web', key: 'tplWeb', hintKey: 'tplWebHint', icon: 'globe' },
  { id: 'api', key: 'tplApi', hintKey: 'tplApiHint', icon: 'api' },
  { id: 'feed', key: 'tplFeed', hintKey: 'tplFeedHint', icon: 'rss' },
  { id: 'countdown', key: 'tplCountdown', hintKey: 'tplCountdownHint', icon: 'timer' },
  { id: 'ai', key: 'tplAi', hintKey: 'tplAiHint', icon: 'spark' },
  { id: 'command', key: 'tplCommand', hintKey: 'tplCommandHint', icon: 'term' },
  { id: 'note', key: 'tplNote', hintKey: 'tplNoteHint', icon: 'note' }
])

const BUILTIN = new Map(TEMPLATES.map(item => [item.id, item]))
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' ? value : '')

/**
 * 整理 GET /templates 的结果
 * @param {unknown} data
 * @returns {Array<{ id: string, label: string, icon: string, hint: string }> | null} 没有可用的模板时返回 null（界面改用内置的）
 */
export function normalizeTemplates (data) {
  const seen = new Set()
  const list = []
  for (const item of Array.isArray(data?.list) ? data.list : []) {
    if (!isObject(item) || typeof item.id !== 'string' || item.id === '' || seen.has(item.id)) continue
    seen.add(item.id)
    list.push({ id: item.id, label: text(item.label), icon: text(item.icon), hint: text(item.hint) })
  }
  return list.length > 0 ? list : null
}

/**
 * 界面上要显示的模板。
 * 名称：内置的 8 个用本地文案（跟随界面语言），宿主新增的用它给的名称；
 * 填进描述框的示例：以宿主给的为准（它与建卡技能配套），没给才用本地的
 * @param {ReturnType<typeof normalizeTemplates>} remote 宿主的模板；null 表示用内置的
 * @returns {Array<{ id: string, label: string, icon: string, hint: string }>}
 */
export function viewTemplates (remote) {
  const source = remote ?? TEMPLATES.map(item => ({ id: item.id, label: '', icon: item.icon, hint: '' }))
  return source.map(item => {
    const builtin = BUILTIN.get(item.id)
    return {
      id: item.id,
      label: (builtin ? t(builtin.key) : item.label) || item.id,
      // 不认识的图标名由图标组件自己兜底
      icon: item.icon || builtin?.icon || 'spark',
      hint: item.hint || (builtin ? t(builtin.hintKey) : '')
    }
  })
}

/**
 * 选中一个模板并把它的示例填进描述框
 * @param {{ text: string, template: string | null, filled: string | null }} state
 * @param {{ id: string, hint: string }} template
 * @returns {{ text: string, template: string, filled: string | null }}
 */
export function applyTemplate (state, template) {
  // 模板没有示例文字时只记住选了它，描述框不动
  if (!template.hint) return { text: state.text, template: template.id, filled: null }
  return { text: template.hint, template: template.id, filled: template.hint }
}

/**
 * 点了一个模板之后该怎么办
 * @param {{ text: string, template: string | null, filled: string | null }} state
 * text 是描述框当前的内容；filled 是上一次由模板填进去的原文，用来判断用户有没有动过它
 * @param {{ id: string, hint: string }} template
 * @returns {{ type: 'apply', state: { text: string, template: string | null, filled: string | null } } | { type: 'confirm' }}
 * confirm 表示描述框里有用户自己写的内容，要先问一句是否覆盖
 */
export function pickTemplate (state, template) {
  const untouched = state.filled !== null && state.text === state.filled
  if (state.template === template.id) {
    // 再点同一个是取消选择；描述还是模板的原文（没改过）就一并清掉，改过的保留
    return { type: 'apply', state: { text: untouched ? '' : state.text, template: null, filled: null } }
  }
  if (!template.hint || state.text.trim() === '' || untouched) return { type: 'apply', state: applyTemplate(state, template) }
  return { type: 'confirm' }
}

/**
 * 提交给宿主的请求体（POST /sessions）。描述去掉首尾空白，空的不带；关联项目只在新建时带；
 * 选了具体的模型才带 model，跟随 DSH 默认时不带（宿主照旧用默认模型）
 * @param {{ kind: 'create' | 'modify', prompt?: string, template?: string | null, cardId?: string, projectId?: string | null, model?: { provider: string, id: string, effort?: string } | null }} input
 *   model 是模型选择给出的结果（modelPickerModel.choiceToModel）
 * @returns {{ kind: 'create' | 'modify', prompt?: string, template?: string, cardId?: string, projectId?: string, model?: { provider: string, id: string, effort?: string } }}
 */
export function sessionBody ({ kind, prompt, template, cardId, projectId, model }) {
  const body = { kind }
  if (kind === 'modify') body.cardId = cardId
  const words = text(prompt).trim()
  if (words) body.prompt = words
  if (kind === 'create' && template) body.template = template
  if (kind === 'create' && typeof projectId === 'string' && projectId) body.projectId = projectId
  if (isObject(model) && text(model.provider) && text(model.id)) {
    body.model = { provider: model.provider, id: model.id }
    if (text(model.effort)) body.model.effort = model.effort
  }
  return body
}

/**
 * 「关联项目」下拉的选项：不关联 + 各个项目；当前值不在列表里（项目已移除）时补一项，免得界面上显示成「不关联」、保存时却不是
 * @param {Array<{ id: string, title: string }>} projects
 * @param {string} current 当前选中的项目 id，空串表示不关联
 * @returns {Array<{ value: string, label: string }>}
 */
export function projectSelectOptions (projects, current) {
  const options = [{ value: '', label: t('projectNone') }, ...projects.map(project => ({ value: project.id, label: project.title }))]
  if (current && !projects.some(project => project.id === current)) options.push({ value: current, label: t('projectGone') })
  return options
}
