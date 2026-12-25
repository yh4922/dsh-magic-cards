/*
 * @Description: 模型选择的数据模型（纯函数）：整理 GET /models 的结果、下拉的分组选项、默认值与回退、思考强度档位、上次选择的读写、交给宿主的 model 字段，以及没能指定模型时的提示
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /src/client/overlays/modelPickerModel.js
 */
import { t } from '../i18n.js'

/** 记住上次选择的键：新建卡片与让 AI 修改共用一份 */
export const MODEL_STORAGE_KEY = 'mcx:session-model'
/** 下拉里「跟随 DSH 默认」这一项的值 */
export const FOLLOW = ''
/** 强度档位不超过这么多个时用分段按钮，再多就放不下，改用下拉 */
export const EFFORT_SEGMENT_MAX = 5

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' ? value : '')

/** 没有可选模型时的目录：界面据此整行不显示 */
export const NO_MODELS = Object.freeze({ available: false, current: null, list: Object.freeze([]) })

/**
 * 模型在下拉里的值。供应商与模型 id 里都可能有斜杠、冒号，拼接符号靠不住，用 JSON 数组最稳
 * @param {string} provider
 * @param {string} id
 * @returns {string}
 */
export function modelKey (provider, id) {
  return JSON.stringify([provider, id])
}

/**
 * 整理 GET /models 的结果。宿主说不可用、形状不对或一个模型都没有时，一律当作没有模型选择这回事
 * @param {unknown} data
 * @returns {{ available: boolean, current: { provider: string, model: string, effort: string | null } | null, list: Array<{ provider: string, providerLabel: string, id: string, label: string, efforts: Array<{ id: string, label: string }>, defaultEffort: string | null }> }}
 */
export function normalizeModels (data) {
  if (!isObject(data) || data.available !== true || !Array.isArray(data.list)) return NO_MODELS
  const seen = new Set()
  const list = []
  for (const item of data.list) {
    if (!isObject(item) || !text(item.provider) || !text(item.id)) continue
    const key = modelKey(item.provider, item.id)
    if (seen.has(key)) continue
    seen.add(key)
    const efforts = []
    for (const effort of Array.isArray(item.efforts) ? item.efforts : []) {
      if (!isObject(effort) || !text(effort.id) || efforts.some(known => known.id === effort.id)) continue
      efforts.push({ id: effort.id, label: text(effort.label) || effort.id })
    }
    const preferred = text(item.defaultEffort)
    list.push({
      provider: item.provider,
      providerLabel: text(item.providerLabel) || item.provider,
      id: item.id,
      label: text(item.label) || item.id,
      efforts,
      defaultEffort: efforts.some(effort => effort.id === preferred) ? preferred : null
    })
  }
  if (list.length === 0) return NO_MODELS
  const current = isObject(data.current) && text(data.current.provider) && text(data.current.model)
    ? { provider: data.current.provider, model: data.current.model, effort: text(data.current.effort) || null }
    : null
  return { available: true, current, list }
}

/** 按下拉的值找模型 */
const entryOf = (catalog, key) => (key === FOLLOW ? undefined : catalog.list.find(item => modelKey(item.provider, item.id) === key))

/**
 * 「跟随 DSH 默认」这一项的文字：拿得到当前默认模型时在括号里写上它的名字
 * @param {ReturnType<typeof normalizeModels>} catalog
 * @returns {string}
 */
export function followLabel (catalog) {
  const current = catalog.current
  if (!current) return t('modelFollow')
  const entry = catalog.list.find(item => item.provider === current.provider && item.id === current.model)
  return t('modelFollowNamed', { name: entry ? entry.label : current.model })
}

/**
 * 下拉里按供应商分的组，顺序与宿主给的一致
 * @param {ReturnType<typeof normalizeModels>} catalog
 * @returns {Array<{ provider: string, label: string, options: Array<{ value: string, label: string }> }>}
 */
export function modelGroups (catalog) {
  const groups = new Map()
  for (const item of catalog.list) {
    if (!groups.has(item.provider)) groups.set(item.provider, { provider: item.provider, label: item.providerLabel, options: [] })
    groups.get(item.provider).options.push({ value: modelKey(item.provider, item.id), label: item.label })
  }
  return [...groups.values()]
}

/**
 * 选中的模型有哪些思考强度档位
 * @param {ReturnType<typeof normalizeModels>} catalog
 * @param {{ key: string }} choice
 * @returns {Array<{ value: string, label: string }>} 跟随默认、或模型不支持调节时为空（界面不显示这一项）
 */
export function effortOptions (catalog, choice) {
  return (entryOf(catalog, choice.key)?.efforts ?? []).map(effort => ({ value: effort.id, label: effort.label }))
}

/**
 * 选中一个模型：强度取它的默认档位（没有默认档位时不选，由 DSH 自己决定）
 * @param {ReturnType<typeof normalizeModels>} catalog
 * @param {string} key 下拉的值；FOLLOW 或不认识的值都回到跟随默认
 * @returns {{ key: string, effort: string | null }}
 */
export function pickModel (catalog, key) {
  const entry = entryOf(catalog, key)
  return entry ? { key, effort: entry.defaultEffort } : { key: FOLLOW, effort: null }
}

/**
 * 换一个思考强度。档位不属于当前模型时不动
 * @param {ReturnType<typeof normalizeModels>} catalog
 * @param {{ key: string, effort: string | null }} choice
 * @param {string} effort
 * @returns {{ key: string, effort: string | null }}
 */
export function pickEffort (catalog, choice, effort) {
  return entryOf(catalog, choice.key)?.efforts.some(item => item.id === effort) ? { key: choice.key, effort } : choice
}

/**
 * 打开对话框时的初始选择：上次选的模型还在列表里就沿用（强度档位还在也沿用，不在了取默认档位），
 * 不在了就静默回到跟随默认
 * @param {ReturnType<typeof normalizeModels>} catalog
 * @param {{ provider: string, id: string, effort: string | null } | null} remembered readRemembered 的结果
 * @returns {{ key: string, effort: string | null }}
 */
export function resolveChoice (catalog, remembered) {
  if (!remembered) return { key: FOLLOW, effort: null }
  const picked = pickModel(catalog, modelKey(remembered.provider, remembered.id))
  if (picked.key === FOLLOW || remembered.effort === null) return picked
  return pickEffort(catalog, picked, remembered.effort)
}

/**
 * 把界面上的选择换成交给宿主的 model 字段
 * @param {ReturnType<typeof normalizeModels>} catalog
 * @param {{ key: string, effort: string | null }} choice
 * @returns {{ provider: string, id: string, effort?: string } | null} 跟随默认（或列表不可用）时为 null：请求体里不带 model
 */
export function choiceToModel (catalog, choice) {
  const entry = catalog.available ? entryOf(catalog, choice.key) : undefined
  if (!entry) return null
  const model = { provider: entry.provider, id: entry.id }
  if (choice.effort !== null && entry.efforts.some(item => item.id === choice.effort)) model.effort = choice.effort
  return model
}

/** 浏览器的本地存储；不在浏览器里或被禁用时为 null */
function browserStorage () {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

/**
 * 读上次的选择
 * @param {{ getItem: (key: string) => string | null } | null} [storage] 缺省用浏览器的本地存储
 * @returns {{ provider: string, id: string, effort: string | null } | null} 没记过、记的是跟随默认或内容坏了时为 null
 */
export function readRemembered (storage = browserStorage()) {
  try {
    const saved = JSON.parse(storage?.getItem(MODEL_STORAGE_KEY) ?? 'null')
    if (!isObject(saved) || !text(saved.provider) || !text(saved.id)) return null
    return { provider: saved.provider, id: saved.id, effort: text(saved.effort) || null }
  } catch {
    return null
  }
}

/**
 * 记下这次的选择。存不进去（隐私模式、配额满）就算了，不影响建卡
 * @param {{ provider: string, id: string, effort?: string } | null} model choiceToModel 的结果；null 表示跟随默认
 * @param {{ setItem: (key: string, value: string) => void, removeItem?: (key: string) => void } | null} [storage]
 * @returns {boolean} 是否写进去了
 */
export function writeRemembered (model, storage = browserStorage()) {
  try {
    if (!storage) return false
    if (model === null) {
      if (typeof storage.removeItem === 'function') storage.removeItem(MODEL_STORAGE_KEY)
      else storage.setItem(MODEL_STORAGE_KEY, 'null')
    } else storage.setItem(MODEL_STORAGE_KEY, JSON.stringify({ provider: model.provider, id: model.id, effort: model.effort ?? null }))
    return true
  } catch {
    return false
  }
}

/**
 * 打开对话框时的那一次加载：向宿主要模型列表，再按上次的选择摆好初始值。
 * 请求失败、宿主说不可用、一个模型都没有，结果都是 hidden：整行不显示，照常按默认模型发起
 * @param {() => Promise<unknown> | unknown} load 取 GET /models 的结果
 * @param {{ getItem: (key: string) => string | null } | null} [storage] 缺省用浏览器的本地存储
 * @returns {Promise<{ status: 'ready' | 'hidden', catalog: ReturnType<typeof normalizeModels>, choice: { key: string, effort: string | null } }>}
 */
export async function loadModelState (load, storage) {
  try {
    const catalog = normalizeModels(await load())
    if (catalog.available) return { status: 'ready', catalog, choice: resolveChoice(catalog, readRemembered(storage)) }
  } catch {}
  return { status: 'hidden', catalog: NO_MODELS, choice: { key: FOLLOW, effort: null } }
}

/**
 * 现在提交是不是得先等模型列表：列表还在读、而用户上次选过模型时要等。
 * 列表没到之前交不出 model 字段，这时提交会静默改用默认模型——用户明明选过别的；
 * 没选过（本来就跟随默认）或列表读不到（整行不显示）时不用等
 * @param {unknown} status 模型选择的状态：loading / ready / hidden
 * @param {unknown} remembered readRemembered 的结果
 * @returns {boolean}
 */
export function mustWaitForModels (status, remembered) {
  return status === 'loading' && isObject(remembered)
}

/**
 * 选了模型却没能用上时要告诉用户的话。
 * 两种情况：宿主没能指定上（modelApplied 不为 true）；或首条消息没发出去、走了「填草稿」的退路——
 * 草稿可能落在另一个空白会话里，页面端没有办法给那个会话指定模型
 * @param {{ model?: object } | null | undefined} body 发给 POST /sessions 的请求体
 * @param {{ sent?: boolean, modelApplied?: boolean, modelNote?: string } | null | undefined} result 它的结果
 * @returns {string | null} 不需要提示时为 null
 */
export function modelNotice (body, result) {
  if (!isObject(body?.model)) return null
  // 宿主没说指定上了就按没指定上算：老版本的宿主不认 model 字段，结果里根本没有 modelApplied
  if (result?.modelApplied !== true) {
    const note = text(result?.modelNote).trim()
    return note ? t('modelNotAppliedWhy', { note }) : t('modelNotApplied')
  }
  if (result?.sent !== true) return t('modelDraftFallback')
  return null
}
