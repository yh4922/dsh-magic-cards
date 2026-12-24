/*
 * @Description: 项目测试：工作区列表（排除本插件自己的工作区、服务缺失时为空）、按会话找所属项目、GET /projects 与 /projects/resolve、GET /cards 按项目过滤
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /test/host-projects.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { after, test } from 'node:test'
import { createCardService } from '../src/host/cards.js'
import { API_BASE } from '../src/host/meta.js'
import { createProjects } from '../src/host/projects.js'
import { createApiDispatcher } from '../src/host/routes.js'
import { createCardStore } from '../src/host/store.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-projects-'))
const stores = []
after(async () => {
  await Promise.all(stores.map(store => store.flush()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})
const mkdir = (...parts) => {
  const dir = path.join(tmpRoot, ...parts)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 一套目录与工作区注册表的桩：两个普通项目（其中一个嵌在另一个里面）+ 本插件自己的工作区 */
function world () {
  const root = mkdir(`w${Math.random().toString(36).slice(2, 8)}`)
  const dirs = {
    app: mkdir(path.basename(root), 'app'),
    web: mkdir(path.basename(root), 'app', 'packages', 'web'),
    own: mkdir(path.basename(root), 'dsh-magic-cards', 'workspace'),
    elsewhere: mkdir(path.basename(root), 'elsewhere')
  }
  const workspaces = [
    { id: 'ws_own', path: dirs.own, title: '魔法卡片', sessionIds: ['s_card'] },
    { id: 'ws_app', path: dirs.app, title: '应用', sessionIds: ['s_app'] },
    { id: 'ws_web', path: dirs.web, title: '', sessionIds: [] },
    { id: '', path: dirs.elsewhere, title: '没有 id 的坏记录' },
    null
  ]
  const agents = new Map()
  const services = {
    workspaceRegistry: { list: () => workspaces },
    agents: { get: id => agents.get(id) },
    workingDirectory: { get: session => session.dir }
  }
  const ctx = { get: name => services[name] }
  return { dirs, workspaces, agents, services, ctx }
}

test('projects：列出工作区，排除本插件自己的；服务缺失或出错时为空', () => {
  const { ctx, dirs, services } = world()
  const projects = createProjects({ ctx, workspaceDir: dirs.own })
  assert.deepEqual(projects.list(), [
    { id: 'ws_app', title: '应用', path: dirs.app },
    { id: 'ws_web', title: dirs.web, path: dirs.web }
  ], '顺序与宿主一致；没有标题的用路径；坏记录丢弃')
  // 不知道专用目录时不排除任何一个
  assert.deepEqual(createProjects({ ctx }).list().map(item => item.id), ['ws_own', 'ws_app', 'ws_web'])

  assert.deepEqual(createProjects({ ctx: { get: () => undefined }, workspaceDir: dirs.own }).list(), [])
  assert.deepEqual(createProjects().list(), [])
  assert.deepEqual(createProjects({ ctx: { get () { throw new Error('boom') } } }).list(), [])
  const events = []
  services.workspaceRegistry = { list () { throw new Error('registry down') } }
  assert.deepEqual(createProjects({ ctx, devlog: { write: (event, data) => events.push([event, data.message]) } }).list(), [])
  assert.deepEqual(events, [['projects.list.failed', 'registry down']])
  services.workspaceRegistry = { list: () => 'oops' }
  assert.deepEqual(createProjects({ ctx }).list(), [])
})

test('projects：按会话找所属项目——先看工作区登记的会话，再按工作目录取最长匹配；自己的工作区与找不到都是 null', () => {
  const { ctx, dirs, agents } = world()
  const projects = createProjects({ ctx, workspaceDir: dirs.own })
  assert.equal(projects.resolve('s_app'), 'ws_app', '工作区名下登记的会话')
  assert.equal(projects.resolve('s_card'), null, '魔法卡片自己的会话不属于任何项目')
  assert.equal(projects.resolve('s_unknown'), null)
  for (const bad of ['', null, undefined, 5, {}]) assert.equal(projects.resolve(bad), null)

  // 没登记的会话按工作目录判断
  agents.set('s_deep', { session: { dir: path.join(dirs.web, 'src') } })
  agents.set('s_mid', { session: { dir: path.join(dirs.app, 'docs') } })
  agents.set('s_out', { session: { dir: dirs.elsewhere } })
  agents.set('s_own', { session: { dir: dirs.own } })
  agents.set('s_header', { session: { header: { cwd: dirs.web } } })
  agents.set('s_blank', { session: {} })
  fs.mkdirSync(path.join(dirs.web, 'src'), { recursive: true })
  fs.mkdirSync(path.join(dirs.app, 'docs'), { recursive: true })
  assert.equal(projects.resolve('s_deep'), 'ws_web', '嵌套的工作区取路径最长的那个')
  assert.equal(projects.resolve('s_mid'), 'ws_app')
  assert.equal(projects.resolve('s_out'), null)
  assert.equal(projects.resolve('s_own'), null)
  assert.equal(projects.resolve('s_header'), 'ws_web', '工作目录服务没给时退回会话头里的初始目录')
  assert.equal(projects.resolve('s_blank'), null)
})

/** 卡片业务 + 接口分发 */
function api (rt = {}) {
  const dir = mkdir(`api${Math.random().toString(36).slice(2, 8)}`)
  const devlog = { write: () => true }
  const store = createCardStore({ file: path.join(dir, 'cards.json'), devlog, debounceMs: 60000 })
  store.load()
  stores.push(store)
  const cards = createCardService({ store, devlog })
  const dispatch = createApiDispatcher({ cards, devlog, ...rt })
  const call = async (method, pathname) => {
    const req = Readable.from([])
    req.method = method
    req.url = `${API_BASE}${pathname}`
    req.headers = {}
    const res = { status: 0, headersSent: false, text: '' }
    res.writeHead = status => { res.status = status; res.headersSent = true }
    res.end = (text = '') => { res.text = text }
    await dispatch(req, res)
    return { status: res.status, json: JSON.parse(res.text) }
  }
  return { cards, call }
}

test('GET /projects 与 /projects/resolve：服务缺失时是空列表与 null，不报错', async () => {
  const { ctx, dirs } = world()
  const { call } = api({ projects: createProjects({ ctx, workspaceDir: dirs.own }) })
  let r = await call('GET', '/projects')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json, { code: 0, msg: 'success', data: { list: [{ id: 'ws_app', title: '应用', path: dirs.app }, { id: 'ws_web', title: dirs.web, path: dirs.web }] } })
  assert.equal((await call('POST', '/projects')).status, 405)

  r = await call('GET', '/projects/resolve?sessionId=s_app')
  assert.deepEqual(r.json.data, { projectId: 'ws_app' })
  assert.deepEqual((await call('GET', '/projects/resolve?sessionId=s_card')).json.data, { projectId: null })
  assert.deepEqual((await call('GET', `/projects/resolve?sessionId=${encodeURIComponent('不存在')}`)).json.data, { projectId: null })
  r = await call('GET', '/projects/resolve')
  assert.deepEqual([r.status, r.json.code], [400, 1400])
  assert.match(r.json.msg, /sessionId/)
  assert.equal((await call('POST', '/projects/resolve?sessionId=s_app')).status, 405)

  const bare = api()
  assert.deepEqual((await bare.call('GET', '/projects')).json.data, { list: [] })
  assert.deepEqual((await bare.call('GET', '/projects/resolve?sessionId=s_app')).json.data, { projectId: null })
})

test('GET /cards?projectId=：只返回关联到该项目的卡片；项目已不存在的卡片照常返回，不报错', async () => {
  const { cards, call } = api()
  const make = (title, projectId) => cards.create({ title, projectId, sources: [{ id: 'main', type: 'static', config: { value: 1 } }], view: { type: 'stack', children: [] } }).card.id
  const a = make('甲', 'ws_app')
  const b = make('乙', 'ws_gone')
  const c = make('丙', null)
  const d = make('丁', 'ws_app')

  let r = await call('GET', '/cards')
  assert.deepEqual(r.json.data.list.map(item => item.card.id), [a, b, c, d], '不带参数时行为不变')
  assert.equal(typeof r.json.data.softLimit, 'number')
  r = await call('GET', '/cards?projectId=ws_app')
  assert.deepEqual(r.json.data.list.map(item => item.card.id), [a, d])
  assert.equal(typeof r.json.data.softLimit, 'number')
  assert.deepEqual((await call('GET', '/cards?projectId=ws_gone')).json.data.list.map(item => item.card.title), ['乙'], '工作区已经不存在也照常返回')
  assert.deepEqual((await call('GET', '/cards?projectId=ws_none')).json.data.list, [])
  assert.deepEqual((await call('GET', '/cards?projectId=')).json.data.list.length, 4, '空值等同于没传')
  assert.equal(cards.get(b).card.projectId, 'ws_gone')
})
