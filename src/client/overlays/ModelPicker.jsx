/*
 * @Description: 模型选择（「新建卡片」「让 AI 修改」与面板的紧凑版新建共用）：一行下拉选模型，选中的模型能调思考强度时旁边多一个强度选择；读不到模型列表时整行不显示，照常按 DSH 的默认模型发起
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /src/client/overlays/ModelPicker.jsx
 */
import { useEffect, useRef, useState } from 'react'
import * as api from '../api.js'
import { t } from '../i18n.js'
import { Segmented, Select } from './controls.jsx'
import {
  choiceToModel, EFFORT_SEGMENT_MAX, effortOptions, FOLLOW, followLabel, loadModelState, modelGroups, mustWaitForModels, NO_MODELS, normalizeModels, pickEffort, pickModel,
  readRemembered, writeRemembered
} from './modelPickerModel.js'

/** 向宿主要模型列表 */
const loadFromHost = () => api.listModels()

/**
 * 模型选择的状态：打开对话框时拉一次列表，按上次的选择摆好初始值，之后每次改动都记下来。
 * 拉取失败、宿主说不可用都不报错：status 变成 hidden，model 为 null，提交时就不带 model
 * @param {{ load?: () => Promise<unknown>, storage?: object | null, initial?: { status?: 'loading' | 'ready' | 'hidden', catalog?: object, choice?: { key: string, effort: string | null } } }} [options]
 *   load 与 storage 缺省用宿主接口与浏览器的本地存储；initial 是初始状态（渲染测试里直接摆出某个状态，此时不再拉取）
 * @returns {{ status: 'loading' | 'ready' | 'hidden', catalog: ReturnType<typeof normalizeModels>, choice: { key: string, effort: string | null }, model: { provider: string, id: string, effort?: string } | null, waiting: boolean, setModel: (key: string) => void, setEffort: (effort: string) => void }}
 *   model 是提交时放进请求体的字段，跟随默认时为 null；waiting 为真表示列表还在读而用户上次选过模型，这时提交会静默用默认模型，调用方应当等一下
 */
export function useModelChoice ({ load = loadFromHost, storage, initial } = {}) {
  const [state, setState] = useState(() => {
    const catalog = initial?.catalog ? normalizeModels(initial.catalog) : NO_MODELS
    return { status: initial?.status ?? 'loading', catalog, choice: initial?.choice ?? { key: FOLLOW, effort: null } }
  })
  // 只在挂载时拉一次：load 与 storage 每次渲染都可能是新的引用，不能当依赖
  const deps = useRef({ load, storage })
  deps.current = { load, storage }
  /** 打开对话框那一刻记着的上次选择：只用来判断列表没到之前该不该拦住提交 */
  const [remembered] = useState(() => (initial?.status ? (initial.remembered ?? null) : readRemembered(storage)))

  useEffect(() => {
    if (initial?.status) return undefined
    let alive = true
    // loadModelState 自己消化所有失败，这里只管对话框已经关掉时别再写状态
    loadModelState(() => deps.current.load(), deps.current.storage).then(next => { if (alive) setState(next) })
    return () => { alive = false }
    // initial 只在挂载时看一次
  }, [])

  /** 应用一次改动并记住它 */
  function commit (next) {
    setState(prev => ({ ...prev, choice: next }))
    writeRemembered(choiceToModel(state.catalog, next), deps.current.storage)
  }

  return {
    status: state.status,
    catalog: state.catalog,
    choice: state.choice,
    model: state.status === 'ready' ? choiceToModel(state.catalog, state.choice) : null,
    waiting: mustWaitForModels(state.status, remembered),
    setModel: key => commit(pickModel(state.catalog, key)),
    setEffort: effort => commit(pickEffort(state.catalog, state.choice, effort))
  }
}

/**
 * 模型选择的那一行
 * @param {{ picker: ReturnType<typeof useModelChoice>, disabled?: boolean }} props disabled 为真表示会话正在创建，不让再改
 */
export function ModelPicker ({ picker, disabled }) {
  if (picker.status === 'hidden') return null
  if (picker.status === 'loading') {
    // 占位：先把这一行的位置留出来，列表到了不会把下面的内容顶一下。
    // 不标 aria-busy：对话框本身的忙碌态专指「会话正在创建」，读模型列表不该让整个对话框被读成忙碌
    return (
      <div className='mc-row wrap mc-model'>
        <span className='mc-lbl'>{t('modelLabel')}</span>
        <select className='mc-in mc-model-sel' aria-label={t('modelLabel')} disabled value=''>
          <option value=''>{t('modelLoading')}</option>
        </select>
      </div>
    )
  }
  const { catalog, choice } = picker
  const efforts = effortOptions(catalog, choice)
  return (
    <div className='mc-row wrap mc-model'>
      <span className='mc-lbl'>{t('modelLabel')}</span>
      {/* 原生 select：分组、键盘操作与读屏支持都是现成的，弹出的列表也不用往页面里另挂节点。模型名来自宿主，当纯文本显示 */}
      <select className='mc-in mc-model-sel' aria-label={t('modelLabel')} title={t('modelHint')} value={choice.key} disabled={disabled} onChange={event => picker.setModel(event.target.value)}>
        <option value={FOLLOW}>{followLabel(catalog)}</option>
        {modelGroups(catalog).map(group => (
          <optgroup key={group.provider} label={group.label}>
            {group.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </optgroup>
        ))}
      </select>
      {efforts.length > 0 && (
        <>
          <span className='mc-lbl'>{t('modelEffort')}</span>
          {efforts.length <= EFFORT_SEGMENT_MAX
            ? <Segmented label={t('modelEffort')} options={efforts.map(option => ({ ...option, disabled }))} value={choice.effort} onChange={picker.setEffort} />
            : <Select label={t('modelEffort')} className='w120' value={choice.effort ?? ''} options={choice.effort === null ? [{ value: '', label: t('modelEffortAuto') }, ...efforts] : efforts} onChange={value => { if (value) picker.setEffort(value) }} disabled={disabled} />}
        </>
      )}
    </div>
  )
}
