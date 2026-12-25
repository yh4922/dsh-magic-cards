/*
 * @Description: 模型选择的页面端测试：GET /models 结果的整理、下拉分组与默认项、默认值与回退、思考强度、上次选择的读写、请求体里的 model、没能指定模型时的提示，以及对话框与面板里各状态的渲染
 * @Author: Yohann
 * @Date: 2026-12-25 11:00:00
 * @FilePath: /test/client-model-picker.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { en, zh } from '../src/client/i18n.js'
import {
  choiceToModel, EFFORT_SEGMENT_MAX, effortOptions, FOLLOW, followLabel, loadModelState, MODEL_STORAGE_KEY, modelGroups, modelKey, modelNotice, NO_MODELS,
  normalizeModels, pickEffort, pickModel, readRemembered, resolveChoice, writeRemembered
} from '../src/client/overlays/modelPickerModel.js'
import { normalizeCard } from '../src/shared/spec.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outfile = path.join(root, 'node_modules', '.cache', 'mcx-test', `model-picker-${process.pid}.mjs`)

// 文案兜底字典按浏览器语言选；固定成中文，断言才不随机器语言变化
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })

const ENTRY = `
export { createBoardActions } from './src/client/board/actions.js'
export { CreateDialog, ModifyDialog } from './src/client/overlays/Dialogs.jsx'
export { ModelPicker, useModelChoice } from './src/client/overlays/ModelPicker.jsx'
export { PanelView } from './src/client/panel/Panel.jsx'
export { createBoardStore } from './src/client/store.js'
`

/** @type {any} */
let ui

before(async () => {
  await esbuild.build({
    absWorkingDir: root,
    stdin: { contents: ENTRY, resolveDir: root, loader: 'js', sourcefile: 'model-picker-entry.js' },
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2022',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime', 'react-dom'],
    loader: { '.css': 'text' },
    define: { __MCX_VERSION__: '"test"' },
    logLevel: 'silent'
  })
  ui = await import(pathToFileURL(outfile).href)
})

after(() => {
  try { fs.rmSync(outfile, { force: true }) } catch {}
})

/** GET /models 的结果：两家供应商，三种模型（有默认档位、不能调强度、有档位但没有默认档位） */
const DATA = Object.freeze({
  available: true,
  current: { provider: 'deepseek', model: 'deepseek-chat', effort: 'high' },
  list: [
    { provider: 'deepseek', providerLabel: 'DeepSeek', id: 'deepseek-chat', label: 'DeepSeek V4', efforts: [{ id: 'low', label: '低' }, { id: 'high', label: '高' }], defaultEffort: 'high' },
    { provider: 'deepseek', providerLabel: 'DeepSeek', id: 'deepseek-lite', label: 'DeepSeek Lite', efforts: [], defaultEffort: null },
    { provider: 'openai', providerLabel: 'OpenAI 兼容', id: 'gpt/x:1', label: 'GPT <X>', efforts: [{ id: 'minimal', label: 'Minimal' }, { id: 'medium', label: 'Medium' }], defaultEffort: null }
  ]
})
const CHAT = modelKey('deepseek', 'deepseek-chat')
const LITE = modelKey('deepseek', 'deepseek-lite')
const GPT = modelKey('openai', 'gpt/x:1')
const catalog = normalizeModels(DATA)

function memoryStorage (initial = {}) {
  const data = new Map(Object.entries(initial))
  return { data, getItem: key => (data.has(key) ? data.get(key) : null), setItem: (key, value) => { data.set(key, String(value)) }, removeItem: key => { data.delete(key) } }
}

test('normalizeModels：整理宿主的列表；不可用、形状不对或一个模型都没有时一律当作没有模型选择', () => {
  assert.deepEqual(catalog, { available: true, current: DATA.current, list: DATA.list })
  for (const bad of [null, undefined, 'x', [], {}, { available: false, reason: '当前 DSH 未提供模型目录服务', current: null, list: [] }, { available: true }, { available: true, list: 'x' }, { available: true, list: [] }, { available: 'yes', list: DATA.list }, { available: true, list: [null, 3, { provider: 'p' }, { id: 'm' }, { provider: '', id: 'm' }] }]) {
    assert.equal(normalizeModels(bad), NO_MODELS, JSON.stringify(bad))
  }
  assert.deepEqual(NO_MODELS, { available: false, current: null, list: [] })

  // 名称缺失用 id 兜底；重复的模型与档位只留第一条；默认档位不在档位表里就不算；current 形状不对当作没有
  const odd = normalizeModels({
    available: true,
    current: { provider: 'p' },
    list: [
      { provider: 'p', id: 'm', efforts: [{ id: 'a' }, { id: 'a', label: '重复' }, { label: '没有 id' }, null], defaultEffort: 'zzz' },
      { provider: 'p', id: 'm', label: '重复的模型' },
      { provider: 'p', id: 'n', providerLabel: 7, label: null, efforts: 'x', defaultEffort: 3 }
    ]
  })
  assert.deepEqual(odd, {
    available: true,
    current: null,
    list: [
      { provider: 'p', providerLabel: 'p', id: 'm', label: 'm', efforts: [{ id: 'a', label: 'a' }], defaultEffort: null },
      { provider: 'p', providerLabel: 'p', id: 'n', label: 'n', efforts: [], defaultEffort: null }
    ]
  })
})

test('下拉的选项：第一项跟随 DSH 默认（括号里是当前默认模型的名字），其后按供应商分组', () => {
  assert.equal(FOLLOW, '')
  assert.equal(followLabel(catalog), '跟随 DSH 默认（DeepSeek V4）')
  assert.equal(followLabel({ ...catalog, current: { provider: 'local', model: 'qwen-max', effort: null } }), '跟随 DSH 默认（qwen-max）', '默认模型不在列表里时用它的 id')
  assert.equal(followLabel({ ...catalog, current: null }), '跟随 DSH 默认')
  assert.deepEqual(modelGroups(catalog), [
    { provider: 'deepseek', label: 'DeepSeek', options: [{ value: CHAT, label: 'DeepSeek V4' }, { value: LITE, label: 'DeepSeek Lite' }] },
    { provider: 'openai', label: 'OpenAI 兼容', options: [{ value: GPT, label: 'GPT <X>' }] }
  ])
  assert.deepEqual(modelGroups(NO_MODELS), [])
  // 供应商与模型 id 里有斜杠、冒号也不会认错
  assert.notEqual(modelKey('a/b', 'c'), modelKey('a', 'b/c'))
  assert.deepEqual(JSON.parse(GPT), ['openai', 'gpt/x:1'])
})

test('思考强度：选中模型时取它的默认档位；模型没有档位时不显示；换档位只认这个模型自己的', () => {
  assert.deepEqual(pickModel(catalog, CHAT), { key: CHAT, effort: 'high' })
  assert.deepEqual(pickModel(catalog, LITE), { key: LITE, effort: null })
  assert.deepEqual(pickModel(catalog, GPT), { key: GPT, effort: null }, '有档位但宿主没给默认档位：不替用户选，由 DSH 决定')
  assert.deepEqual(pickModel(catalog, FOLLOW), { key: FOLLOW, effort: null })
  assert.deepEqual(pickModel(catalog, modelKey('deepseek', 'gone')), { key: FOLLOW, effort: null })
  assert.deepEqual(pickModel(catalog, 'not json'), { key: FOLLOW, effort: null })

  assert.deepEqual(effortOptions(catalog, { key: CHAT, effort: 'high' }), [{ value: 'low', label: '低' }, { value: 'high', label: '高' }])
  assert.deepEqual(effortOptions(catalog, { key: LITE, effort: null }), [])
  assert.deepEqual(effortOptions(catalog, { key: FOLLOW, effort: null }), [], '跟随默认时不显示强度')

  assert.deepEqual(pickEffort(catalog, { key: CHAT, effort: 'high' }, 'low'), { key: CHAT, effort: 'low' })
  const same = { key: CHAT, effort: 'high' }
  assert.equal(pickEffort(catalog, same, 'minimal'), same, '别的模型的档位不收')
  assert.equal(pickEffort(catalog, { key: FOLLOW, effort: null }, 'low').effort, null)
  assert.equal(EFFORT_SEGMENT_MAX, 5)
})

test('初始选择与回退：上次的模型还在就沿用，档位不在了取默认档位，模型不在了静默回到跟随默认', () => {
  assert.deepEqual(resolveChoice(catalog, null), { key: FOLLOW, effort: null })
  assert.deepEqual(resolveChoice(catalog, { provider: 'deepseek', id: 'deepseek-chat', effort: 'low' }), { key: CHAT, effort: 'low' })
  assert.deepEqual(resolveChoice(catalog, { provider: 'deepseek', id: 'deepseek-chat', effort: 'max' }), { key: CHAT, effort: 'high' })
  assert.deepEqual(resolveChoice(catalog, { provider: 'deepseek', id: 'deepseek-chat', effort: null }), { key: CHAT, effort: 'high' })
  assert.deepEqual(resolveChoice(catalog, { provider: 'openai', id: 'gpt/x:1', effort: 'medium' }), { key: GPT, effort: 'medium' })
  assert.deepEqual(resolveChoice(catalog, { provider: 'deepseek', id: 'deepseek-lite', effort: 'low' }), { key: LITE, effort: null })
  assert.deepEqual(resolveChoice(catalog, { provider: 'deepseek', id: 'gone', effort: 'low' }), { key: FOLLOW, effort: null })
  assert.deepEqual(resolveChoice(catalog, { provider: 'gone', id: 'deepseek-chat', effort: null }), { key: FOLLOW, effort: null })
  assert.deepEqual(resolveChoice(NO_MODELS, { provider: 'deepseek', id: 'deepseek-chat', effort: 'low' }), { key: FOLLOW, effort: null })
})

test('choiceToModel：跟随默认时为 null（请求体不带 model），选了模型才给出 provider / id 与强度', () => {
  assert.equal(choiceToModel(catalog, { key: FOLLOW, effort: null }), null)
  assert.deepEqual(choiceToModel(catalog, { key: CHAT, effort: 'low' }), { provider: 'deepseek', id: 'deepseek-chat', effort: 'low' })
  assert.deepEqual(choiceToModel(catalog, { key: LITE, effort: null }), { provider: 'deepseek', id: 'deepseek-lite' })
  assert.deepEqual(choiceToModel(catalog, { key: GPT, effort: null }), { provider: 'openai', id: 'gpt/x:1' }, '没选强度就不带，由 DSH 按模型的默认处理')
  assert.deepEqual(choiceToModel(catalog, { key: CHAT, effort: 'minimal' }), { provider: 'deepseek', id: 'deepseek-chat' }, '不属于这个模型的档位不带')
  assert.equal(choiceToModel(catalog, { key: modelKey('deepseek', 'gone'), effort: null }), null)
  assert.equal(choiceToModel(NO_MODELS, { key: CHAT, effort: 'low' }), null)
})

test('记住上次的选择：键带 mcx: 前缀，新建与修改共用；读不到、内容坏了、存不进去都不抛错', () => {
  assert.equal(MODEL_STORAGE_KEY, 'mcx:session-model')
  const storage = memoryStorage()
  assert.equal(readRemembered(storage), null)
  assert.equal(writeRemembered({ provider: 'deepseek', id: 'deepseek-chat', effort: 'low' }, storage), true)
  assert.deepEqual(JSON.parse(storage.data.get(MODEL_STORAGE_KEY)), { provider: 'deepseek', id: 'deepseek-chat', effort: 'low' })
  assert.deepEqual(readRemembered(storage), { provider: 'deepseek', id: 'deepseek-chat', effort: 'low' })
  writeRemembered({ provider: 'deepseek', id: 'deepseek-lite' }, storage)
  assert.deepEqual(readRemembered(storage), { provider: 'deepseek', id: 'deepseek-lite', effort: null })
  // 改回跟随默认：清掉记着的
  assert.equal(writeRemembered(null, storage), true)
  assert.equal(storage.data.has(MODEL_STORAGE_KEY), false)
  assert.equal(readRemembered(storage), null)
  // 没有 removeItem 的存储：写一个 null 进去
  const plain = { data: new Map(), getItem: key => plain.data.get(key) ?? null, setItem: (key, value) => plain.data.set(key, value) }
  writeRemembered({ provider: 'p', id: 'm' }, plain)
  writeRemembered(null, plain)
  assert.equal(readRemembered(plain), null)

  for (const raw of ['', 'not json', '[]', '7', '{"provider":"p"}', '{"provider":"","id":"m"}', '{"provider":"p","id":7}']) {
    assert.equal(readRemembered(memoryStorage({ [MODEL_STORAGE_KEY]: raw })), null, raw)
  }
  assert.deepEqual(readRemembered(memoryStorage({ [MODEL_STORAGE_KEY]: '{"provider":"p","id":"m","effort":5}' })), { provider: 'p', id: 'm', effort: null })

  const broken = { getItem () { throw new Error('denied') }, setItem () { throw new Error('quota') } }
  assert.equal(readRemembered(broken), null)
  assert.equal(writeRemembered({ provider: 'p', id: 'm' }, broken), false)
  assert.equal(readRemembered(null), null)
  assert.equal(writeRemembered({ provider: 'p', id: 'm' }, null), false)
  // 不在浏览器里（没有 localStorage）时用缺省值也不抛错
  assert.doesNotThrow(() => { readRemembered(); writeRemembered(null) })
})

test('loadModelState：拉到列表就按上次的选择摆好；不可用、请求失败时隐藏，不报错', async () => {
  const storage = memoryStorage({ [MODEL_STORAGE_KEY]: JSON.stringify({ provider: 'openai', id: 'gpt/x:1', effort: 'medium' }) })
  assert.deepEqual(await loadModelState(async () => DATA, storage), { status: 'ready', catalog, choice: { key: GPT, effort: 'medium' } })
  assert.deepEqual(await loadModelState(() => DATA, memoryStorage()), { status: 'ready', catalog, choice: { key: FOLLOW, effort: null } }, '没记过就是跟随默认')
  // 记着的模型已经不在列表里：静默回到跟随默认，记着的内容不动（那家供应商可能只是暂时读不出来）
  const stale = memoryStorage({ [MODEL_STORAGE_KEY]: JSON.stringify({ provider: 'local', id: 'qwen', effort: null }) })
  assert.deepEqual((await loadModelState(async () => DATA, stale)).choice, { key: FOLLOW, effort: null })
  assert.ok(stale.data.has(MODEL_STORAGE_KEY))

  const hidden = { status: 'hidden', catalog: NO_MODELS, choice: { key: FOLLOW, effort: null } }
  assert.deepEqual(await loadModelState(async () => ({ available: false, reason: '当前 DSH 未提供模型目录服务', current: null, list: [] }), storage), hidden)
  assert.deepEqual(await loadModelState(async () => { throw new Error('HTTP 404') }, storage), hidden)
  assert.deepEqual(await loadModelState(() => { throw new Error('boom') }, storage), hidden)
  assert.deepEqual(await loadModelState(async () => null, storage), hidden)
})

test('modelNotice：选了模型却没用上时如实说明；没选模型、或指定成功并已发出时不打扰', () => {
  const body = { kind: 'create', prompt: 'x', model: { provider: 'deepseek', id: 'deepseek-chat' } }
  assert.equal(modelNotice(body, { sent: true, modelApplied: true }), null)
  assert.equal(modelNotice(body, { sent: true, modelApplied: false, modelNote: '当前 DSH 版本不支持为插件发起的会话指定模型，将使用默认模型' }), '未能指定模型，已按默认模型发起（当前 DSH 版本不支持为插件发起的会话指定模型，将使用默认模型）')
  assert.equal(modelNotice(body, { sent: true, modelApplied: false }), '未能指定模型，已按默认模型发起')
  assert.equal(modelNotice(body, { sent: true, modelApplied: false, modelNote: '   ' }), '未能指定模型，已按默认模型发起')
  assert.equal(modelNotice(body, { sent: true }), '未能指定模型，已按默认模型发起', '宿主没说指定上了（老版本不认 model）就按没指定上算')
  // 草稿退路：模型也许记在了宿主建的那个会话上，但草稿可能落在别的会话里
  assert.equal(modelNotice(body, { sent: false, modelApplied: true }), zh.modelDraftFallback)
  assert.match(zh.modelDraftFallback, /首条消息没有自动发出.*请在输入框旁确认/)
  assert.equal(modelNotice(body, { sent: false, modelApplied: false, modelNote: '会话没有建成，模型未指定' }), '未能指定模型，已按默认模型发起（会话没有建成，模型未指定）')
  for (const none of [{ kind: 'create', prompt: 'x' }, { kind: 'create', model: null }, { kind: 'create', model: 'deepseek-chat' }, null, undefined]) {
    assert.equal(modelNotice(none, { sent: false, modelApplied: false }), null)
  }
  assert.equal(modelNotice(body, null), '未能指定模型，已按默认模型发起')
  // 文案中英文都有
  for (const key of ['modelLabel', 'modelLoading', 'modelFollow', 'modelFollowNamed', 'modelHint', 'modelEffort', 'modelEffortAuto', 'modelNotApplied', 'modelNotAppliedWhy', 'modelDraftFallback']) {
    assert.ok(typeof zh[key] === 'string' && zh[key] !== '' && typeof en[key] === 'string' && en[key] !== '', key)
  }
})

/** 用钩子摆出某个状态再渲染那一行 */
function renderPicker (initial, disabled) {
  const Harness = () => createElement(ui.ModelPicker, { picker: ui.useModelChoice({ initial }), disabled })
  return renderToStaticMarkup(createElement(Harness))
}

test('渲染：加载中是占位，读不到时整行不出现', () => {
  // 刚打开、列表还没到：一个禁用的下拉占着位置
  assert.equal(
    renderPicker(undefined),
    '<div class="mc-row wrap mc-model"><span class="mc-lbl">模型</span><select class="mc-in mc-model-sel" aria-label="模型" disabled=""><option value="" selected="">正在读取模型…</option></select></div>'
  )
  assert.equal(renderPicker({ status: 'hidden' }), '')
  // 状态说就绪但目录其实不可用：只有「跟随 DSH 默认」，提交时不带 model
  const empty = renderPicker({ status: 'ready', catalog: { available: false, list: [] } })
  assert.ok(empty.includes('<option value="" selected="">跟随 DSH 默认</option></select></div>'))
  assert.equal(empty.includes('optgroup') || empty.includes('思考强度'), false)
})

test('渲染：就绪时第一项跟随默认，其后按供应商分组；有档位的模型旁边出现思考强度', () => {
  const follow = renderPicker({ status: 'ready', catalog: DATA })
  assert.ok(follow.startsWith('<div class="mc-row wrap mc-model"><span class="mc-lbl">模型</span><select class="mc-in mc-model-sel" aria-label="模型" title="这次新建的会话用哪个模型。只影响这一个会话，不改 DSH 的默认模型">'))
  assert.ok(follow.includes('<option value="" selected="">跟随 DSH 默认（DeepSeek V4）</option><optgroup label="DeepSeek"><option value="[&quot;deepseek&quot;,&quot;deepseek-chat&quot;]">DeepSeek V4</option><option value="[&quot;deepseek&quot;,&quot;deepseek-lite&quot;]">DeepSeek Lite</option></optgroup><optgroup label="OpenAI 兼容">'))
  assert.ok(follow.includes('>GPT &lt;X&gt;</option>'), '模型名当纯文本显示')
  assert.equal(follow.includes('思考强度') || follow.includes('disabled'), false, '跟随默认时没有强度选择')

  // 选了能调强度的模型：分段按钮，默认档位选中，键盘可达，有可访问名称
  const chat = renderPicker({ status: 'ready', catalog: DATA, choice: { key: CHAT, effort: 'high' } })
  assert.ok(chat.includes('<option value="[&quot;deepseek&quot;,&quot;deepseek-chat&quot;]" selected="">DeepSeek V4</option>'))
  assert.ok(chat.includes('<span class="mc-lbl">思考强度</span><div class="mc-seg" role="radiogroup" aria-label="思考强度"><span role="radio" aria-checked="false" data-value="low" tabindex="-1">低</span><span class="on" role="radio" aria-checked="true" data-value="high" tabindex="0">高</span></div></div>'))

  // 不能调强度的模型：不显示
  assert.equal(renderPicker({ status: 'ready', catalog: DATA, choice: { key: LITE, effort: null } }).includes('思考强度'), false)

  // 有档位但没有默认档位：哪个都不选中，第一项留在 Tab 顺序里
  const gpt = renderPicker({ status: 'ready', catalog: DATA, choice: { key: GPT, effort: null } })
  assert.ok(gpt.includes('<span role="radio" aria-checked="false" data-value="minimal" tabindex="0">Minimal</span><span role="radio" aria-checked="false" data-value="medium" tabindex="-1">Medium</span>'))

  // 会话创建中：下拉与档位都不能改
  const busy = renderPicker({ status: 'ready', catalog: DATA, choice: { key: CHAT, effort: 'low' } }, true)
  assert.ok(busy.includes('aria-label="模型" title="这次新建的会话用哪个模型。只影响这一个会话，不改 DSH 的默认模型" disabled=""'))
  assert.equal(busy.split('aria-disabled="true"').length - 1, 2)
})

test('渲染：档位多于 5 个时改用下拉', () => {
  const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'max'].map(id => ({ id, label: id.toUpperCase() }))
  const data = { available: true, current: null, list: [{ provider: 'p', providerLabel: 'P', id: 'm', label: 'M', efforts, defaultEffort: 'medium' }, { provider: 'p', providerLabel: 'P', id: 'n', label: 'N', efforts, defaultEffort: null }] }
  const html = renderPicker({ status: 'ready', catalog: data, choice: { key: modelKey('p', 'm'), effort: 'medium' } })
  assert.equal(html.includes('role="radiogroup"'), false)
  assert.ok(html.includes('<span class="mc-lbl">思考强度</span><select class="mc-in w120" aria-label="思考强度"><option value="none">NONE</option>'))
  assert.ok(html.includes('<option value="medium" selected="">MEDIUM</option>'))
  assert.equal(html.includes('由模型决定'), false)
  // 没有默认档位：多一项「由模型决定」并选中它
  const auto = renderPicker({ status: 'ready', catalog: data, choice: { key: modelKey('p', 'n'), effort: null } })
  assert.ok(auto.includes('<select class="mc-in w120" aria-label="思考强度"><option value="" selected="">由模型决定</option><option value="none">NONE</option>'))
  // 正好 5 个仍是分段按钮
  const five = { available: true, current: null, list: [{ provider: 'p', providerLabel: 'P', id: 'm', label: 'M', efforts: efforts.slice(0, 5), defaultEffort: null }] }
  assert.ok(renderPicker({ status: 'ready', catalog: five, choice: { key: modelKey('p', 'm'), effort: null } }).includes('role="radiogroup"'))
})

const cardOf = id => normalizeCard({ id, title: '显示器到手价', projectId: 'ws_a', layout: { x: 1, y: 1, w: 3, h: 2 }, view: { type: 'stack', children: [] } }, { now: Date.parse('2026-12-25T11:00:00+08:00') })
const READY = { status: 'ready', catalog: DATA, choice: { key: CHAT, effort: 'high' } }

test('渲染：「新建卡片」「让 AI 修改」与面板的紧凑版新建里都有模型选择；读不到模型时对话框照常可用', () => {
  const store = ui.createBoardStore({ initial: { status: 'ready', list: [{ card: cardOf('c_price'), runtime: { data: {}, status: {}, history: {}, pendingAuth: [] } }] }, storage: null })
  const actions = ui.createBoardActions({ store })
  const row = '<div class="mc-row wrap mc-model"><span class="mc-lbl">模型</span>'

  const create = renderToStaticMarkup(createElement(ui.CreateDialog, { store, actions, seeding: false, initial: { model: READY } }))
  assert.equal(create.split(row).length - 1, 1)
  assert.ok(create.indexOf('关联项目') < create.indexOf(row) && create.indexOf(row) < create.indexOf('或者从模板开始'), '模型选择排在关联项目之后、模板之前')
  assert.ok(create.includes('aria-label="思考强度"'))
  // 列表还没到：占位；读不到：整行不出现，其余照旧
  assert.ok(renderToStaticMarkup(createElement(ui.CreateDialog, { store, actions, seeding: false })).includes('正在读取模型…'))
  const bare = renderToStaticMarkup(createElement(ui.CreateDialog, { store, actions, seeding: false, initial: { model: { status: 'hidden' } } }))
  assert.equal(bare.includes('mc-model') || bare.includes('模型'), false)
  assert.ok(bare.includes('<button class="mc-btn pri" type="button">开始创建</button>'))
  // 会话创建中：模型选择跟着禁用
  const busy = renderToStaticMarkup(createElement(ui.CreateDialog, { store, actions, seeding: false, initial: { text: 'x', busy: true, model: READY } }))
  assert.ok(busy.includes('class="mc-in mc-model-sel" aria-label="模型"') && /mc-model-sel"[^>]* disabled=""/.test(busy))
  // 需要手动发送的那一屏不再显示表单，也就没有模型选择
  const manual = renderToStaticMarkup(createElement(ui.CreateDialog, { store, actions, seeding: false, initial: { model: READY, manual: { notice: 'navManual', reason: '', draft: 'x', sessionId: 's_1', canOpen: true } } }))
  assert.equal(manual.includes('mc-model'), false)

  const modify = renderToStaticMarkup(createElement(ui.ModifyDialog, { store, actions, id: 'c_price', initial: { model: READY } }))
  assert.equal(modify.split(row).length - 1, 1)
  assert.ok(modify.indexOf('想怎么改') < modify.indexOf(row) && modify.indexOf(row) < modify.indexOf('开始修改'))
  assert.equal(renderToStaticMarkup(createElement(ui.ModifyDialog, { store, actions, id: 'c_price', initial: { model: { status: 'hidden' } } })).includes('mc-model'), false)

  const panelStore = ui.createBoardStore({ initial: { status: 'ready', list: [{ card: cardOf('c_price'), runtime: { data: {}, status: {}, history: {}, pendingAuth: [] } }], projects: { status: 'ready', list: [{ id: 'ws_a', title: '我的项目', path: 'D:/a' }] } }, storage: null })
  const panel = renderToStaticMarkup(createElement(ui.PanelView, { store: panelStore, sessionId: 's1', api: {}, initial: { resolve: { status: 'ready', sessionId: 's1', projectId: 'ws_a', error: null }, overlay: { kind: 'panelCreate', initial: { model: READY } } } }))
  assert.equal(panel.split(row).length - 1, 1, '紧凑版新建里同样有')
  assert.ok(panel.indexOf(row) < panel.indexOf('将关联到「我的项目」'))
})
