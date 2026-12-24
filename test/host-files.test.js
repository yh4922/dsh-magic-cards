/*
 * @Description: 相册测试：file 数据源的 images 模式（列表、排序、过滤）、图片地址按任务补上、图片接口的授权与各种越界文件名、content-type 与响应头
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /test/host-files.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { after, test } from 'node:test'
import { createAuthz } from '../src/host/authz.js'
import { createCardService } from '../src/host/cards.js'
import { findCardImage, isSafeImageName } from '../src/host/files.js'
import { API_BASE } from '../src/host/meta.js'
import { createRegistry } from '../src/host/registry.js'
import { createApiDispatcher } from '../src/host/routes.js'
import { createScheduler } from '../src/host/scheduler.js'
import fileSource, { IMAGE_MAX_BYTES, imageTypeOf, listImages } from '../src/host/sources/file.js'
import { createCardStore } from '../src/host/store.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-files-'))
const stores = []
after(async () => {
  await Promise.all(stores.map(store => store.flush()))
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})
let seq = 0
const tmpDir = () => {
  const dir = path.join(tmpRoot, String(++seq))
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

/** 建一个相册目录：几张图片、一个非图片、一个子目录、一个超大文件（稀疏文件，不真的占 10MB） */
function album () {
  const dir = tmpDir()
  const write = (name, data, mtime) => {
    fs.writeFileSync(path.join(dir, name), data)
    if (mtime) fs.utimesSync(path.join(dir, name), mtime, mtime)
  }
  write('b.JPG', Buffer.from('jpg-b'), new Date('2026-01-03T00:00:00Z'))
  write('a.png', PNG, new Date('2026-01-01T00:00:00Z'))
  write('图 10.webp', Buffer.from('webp'), new Date('2026-01-05T00:00:00Z'))
  write('图 2.gif', Buffer.from('gif'), new Date('2026-01-04T00:00:00Z'))
  write('c.jpeg', Buffer.from('jpeg'), new Date('2026-01-02T00:00:00Z'))
  write('notes.txt', 'text')
  write('vector.svg', '<svg onload="alert(1)"/>')
  write('noext', 'x')
  fs.mkdirSync(path.join(dir, 'sub.png'))
  fs.writeFileSync(path.join(dir, 'sub.png', 'inner.png'), PNG)
  const big = fs.openSync(path.join(dir, 'huge.png'), 'w')
  fs.ftruncateSync(big, IMAGE_MAX_BYTES + 1)
  fs.closeSync(big)
  return dir
}

/** 可以当响应用的可写流：记录状态码、响应头与内容 */
function streamRes () {
  const chunks = []
  const res = new Writable({ write (chunk, _encoding, callback) { chunks.push(chunk); callback() } })
  res.status = 0
  res.headers = {}
  res.headersSent = false
  res.writeHead = (status, headers) => { res.status = status; res.headers = headers; res.headersSent = true }
  res.body = () => Buffer.concat(chunks)
  return res
}

/** 一套卡片业务 + 授权 + 接口分发；get 返回 { status, headers, body, json } */
function setup () {
  const dir = tmpDir()
  const devlog = { write: () => true }
  const store = createCardStore({ file: path.join(dir, 'cards.json'), devlog, debounceMs: 60000 })
  store.load()
  stores.push(store)
  const authz = createAuthz()
  const cards = createCardService({ store, devlog, authz })
  const dispatch = createApiDispatcher({ cards, authz, devlog })
  const get = async (pathname, method = 'GET') => {
    const req = Readable.from([])
    req.method = method
    req.url = `${API_BASE}${pathname}`
    req.headers = {}
    const res = streamRes()
    const finished = new Promise(resolve => res.on('finish', resolve))
    await dispatch(req, res)
    if (!res.writableFinished) await finished
    const body = res.body()
    let json = null
    try { json = JSON.parse(body.toString('utf8')) } catch {}
    return { status: res.status, headers: res.headers, body, json }
  }
  return { cards, authz, get }
}

const albumCard = (dir, over = {}) => ({
  title: '相册',
  skin: 'image',
  params: { schema: [{ key: 'dir', label: '目录', type: 'text' }], values: { dir } },
  sources: [
    { id: 'pics', type: 'file', config: { path: '{{params.dir}}', mode: 'images' }, schedule: { mode: 'interval', every: 10, unit: 'm' } },
    { id: 'log', type: 'file', config: { path: path.join(dir, 'notes.txt'), mode: 'text' }, schedule: { mode: 'manual' } },
    { id: 'note', type: 'static', config: { value: 1 } }
  ],
  view: { type: 'stack', children: [{ type: 'image', items: '{{pics.items}}' }] },
  ...over
})

test('images：只列白名单扩展名的普通文件，不递归，超过 10MB 的不列；三种排序与 limit', async () => {
  const dir = album()
  const byName = await fileSource.run({ path: dir, mode: 'images' })
  assert.deepEqual(byName.items.map(item => item.name), ['a.png', 'b.JPG', 'c.jpeg', '图 2.gif', '图 10.webp'], '按文件名排（数字按数值比）')
  assert.equal(byName.total, 5)
  assert.deepEqual(Object.keys(byName.items[0]), ['name', 'size', 'mtime'], '地址要等分发给任务时才补')
  assert.deepEqual({ size: byName.items[0].size, mtime: byName.items[0].mtime }, { size: PNG.length, mtime: '2026-01-01T00:00:00.000Z' })

  const byTime = await fileSource.run({ path: dir, mode: 'images', order: 'mtime', limit: 2 })
  assert.deepEqual(byTime.items.map(item => item.name), ['图 10.webp', '图 2.gif'], '修改时间从新到旧')
  assert.equal(byTime.total, 5, 'total 是符合条件的总数，不受 limit 影响')

  const picks = [0.9, 0.1, 0.5, 0.3]
  const shuffled = await listImages(dir, { order: 'random' }, () => picks.shift() ?? 0)
  assert.deepEqual([...shuffled.items.map(item => item.name)].sort(), [...byName.items.map(item => item.name)].sort())
  assert.notDeepEqual(shuffled.items.map(item => item.name), byName.items.map(item => item.name))
  assert.equal((await fileSource.run({ path: dir, mode: 'images', limit: 9999 })).items.length, 5)

  await assert.rejects(fileSource.run({ path: dir, mode: 'images', order: 'size' }), /order 必须是 name、mtime、random 之一/)
  await assert.rejects(fileSource.run({ path: path.join(dir, 'missing'), mode: 'images' }), /目录不存在/)
  await assert.rejects(fileSource.run({ path: path.join(dir, 'a.png'), mode: 'images' }), /不是目录/)
  await assert.rejects(fileSource.run({ path: 'pics', mode: 'images' }), /绝对路径/)
  await assert.rejects(fileSource.run({ path: dir, mode: 'gallery' }), /mode 必须是 tail、text、json、csv、images 之一/)
  // 目录当普通文件读仍然报错，互不影响
  await assert.rejects(fileSource.run({ path: dir, mode: 'text' }), /不是文件/)

  assert.equal(imageTypeOf('x.PNG'), 'image/png')
  assert.equal(imageTypeOf('x.jpg'), 'image/jpeg')
  assert.equal(imageTypeOf('x.jpeg'), 'image/jpeg')
  assert.equal(imageTypeOf('x.webp'), 'image/webp')
  assert.equal(imageTypeOf('x.gif'), 'image/gif')
  for (const name of ['x.svg', 'x.html', 'x', 'x.png.exe', 'constructor', 5]) assert.equal(imageTypeOf(name), null, String(name))
})

test('images：地址带卡片 id 与数据源 id，配置相同的数据源合并执行后各拿各的地址', async () => {
  const dir = album()
  const localized = fileSource.localize({ items: [{ name: '图 2.gif', size: 3, mtime: 'x' }], total: 1 }, { cardId: 'c_1', sourceId: 'pics', config: { mode: 'images' } })
  assert.deepEqual(localized.items, [{ name: '图 2.gif', size: 3, mtime: 'x', url: `${API_BASE}/cards/c_1/files/pics/${encodeURIComponent('图 2.gif')}` }])
  const text = { text: 'x', items: [{ name: 'a' }] }
  assert.equal(fileSource.localize(text, { cardId: 'c', sourceId: 's', config: { mode: 'text' } }), text, '其他模式原样返回')

  // 经调度器：两张卡片用同一个目录，只读一次盘，地址各自带自己的卡片 id
  const registry = createRegistry()
  const scheduler = createScheduler({ registry, authz: { isAllowed: () => true, pending: () => [] } })
  const card = id => ({ id, title: id, hidden: false, rules: [], params: { schema: [], values: {} }, sources: [{ id: 'pics', type: 'file', config: { path: dir, mode: 'images', limit: 2 }, schedule: { mode: 'manual' } }] })
  scheduler.sync([card('c_a'), card('c_b')])
  const [a, b] = await Promise.all([scheduler.refresh('c_a'), scheduler.refresh('c_b')])
  assert.equal(scheduler.stats().executed, 1, '同配置合并成一次执行')
  assert.deepEqual(a.data.pics.items.map(item => item.url), [`${API_BASE}/cards/c_a/files/pics/a.png`, `${API_BASE}/cards/c_a/files/pics/b.JPG`])
  assert.deepEqual(b.data.pics.items.map(item => item.url), [`${API_BASE}/cards/c_b/files/pics/a.png`, `${API_BASE}/cards/c_b/files/pics/b.JPG`])
  assert.equal(a.data.pics.total, 5)
  scheduler.dispose()
})

test('图片文件名：路径分隔符、..、冒号、设备名、控制字符、白名单外的扩展名一律拒绝', () => {
  for (const name of ['a.png', 'B.JPG', '图 10.webp', 'my.photo.v2.jpeg', 'x'.repeat(250) + '.gif', '.hidden.png']) assert.equal(isSafeImageName(name), true, name)
  for (const name of [
    '', '.', '..', '../a.png', '..\\a.png', 'sub/a.png', 'sub\\a.png', '/etc/a.png', 'C:\\a.png', 'C:a.png', 'a.png:stream', 'a.png::$DATA',
    'CON.png', 'con.PNG', 'NUL.jpg', 'COM1.gif', 'LPT9.webp', 'aux.jpeg', 'prn.tar.png', 'CONIN$.png',
    'a.png ', ' a.png', 'a.png.', 'a\u0000.png', 'a\n.png', 'a*.png', 'a?.png', 'a|b.png', '<a>.png', '"a".png',
    'a.svg', 'a.html', 'a.png.exe', 'a', 'png', 'x'.repeat(260) + '.png', null, undefined, 5, ['a.png']
  ]) assert.equal(isSafeImageName(name), false, JSON.stringify(name))
})

test('GET /cards/:id/files/:sourceId/:name：未授权 404；授权后按扩展名给类型，带 nosniff 与私有缓存', async () => {
  const dir = album()
  const { cards, get } = setup()
  const { id } = cards.create(albumCard(dir)).card
  const url = name => `/cards/${id}/files/pics/${encodeURIComponent(name)}`

  let r = await get(url('a.png'))
  assert.equal(r.status, 404, '还没授权')
  assert.deepEqual({ code: r.json.code, msg: r.json.msg }, { code: 1404, msg: '文件不存在' })

  const pending = cards.get(id).runtime.pendingAuth
  assert.deepEqual(pending.map(item => [item.kind, item.where, item.value]), [['file', 'sources.pics', dir], ['file', 'sources.log', path.join(dir, 'notes.txt')]], '授权对象是目录路径')
  await cards.authorize(id, [pending[0].fingerprint])

  r = await get(url('a.png'))
  assert.equal(r.status, 200)
  assert.deepEqual(r.headers, { 'content-type': 'image/png', 'content-length': String(PNG.length), 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=300' })
  assert.ok(r.body.equals(PNG))
  for (const [name, type, body] of [['b.JPG', 'image/jpeg', 'jpg-b'], ['c.jpeg', 'image/jpeg', 'jpeg'], ['图 10.webp', 'image/webp', 'webp'], ['图 2.gif', 'image/gif', 'gif']]) {
    r = await get(url(name))
    assert.deepEqual([r.status, r.headers['content-type'], r.body.toString()], [200, type, body], name)
  }
  r = await get(url('a.png'), 'HEAD')
  assert.deepEqual([r.status, r.headers['content-length'], r.body.length], [200, String(PNG.length), 0])
  assert.equal((await get(url('a.png'), 'POST')).status, 405)

  // 目录里有、但不该给的
  for (const name of ['notes.txt', 'vector.svg', 'noext', 'huge.png', 'sub.png', 'missing.png']) assert.equal((await get(url(name))).status, 404, name)
  // 各种越界写法
  for (const raw of ['..%2Fa.png', '..%5Ca.png', '%2e%2e', 'sub.png%2Finner.png', 'sub.png/inner.png', 'a.png%00.txt', 'a.png%3A%3A%24DATA', 'CON.png', 'a.png.', encodeURIComponent(path.join(dir, 'a.png'))]) {
    r = await get(`/cards/${id}/files/pics/${raw}`)
    assert.equal(r.status, 404, raw)
  }
  assert.equal((await get(`/cards/${id}/files/pics/%E0%A4%A`)).status, 400, '编码不合法')

  // 不是相册的数据源、不存在的数据源与卡片
  await cards.authorize(id, 'all')
  assert.equal((await get(`/cards/${id}/files/log/notes.txt`)).status, 404, '已授权的普通文件数据源也不提供文件')
  assert.equal((await get(`/cards/${id}/files/log/a.png`)).status, 404)
  assert.equal((await get(`/cards/${id}/files/note/a.png`)).status, 404)
  assert.equal((await get(`/cards/${id}/files/nope/a.png`)).status, 404)
  assert.equal((await get('/cards/c_missing/files/pics/a.png')).status, 404)

  // 改了目录参数：授权随之作废，旧目录与新目录都不再提供
  const other = album()
  cards.update(id, { params: { schema: [{ key: 'dir', label: '目录', type: 'text' }], values: { dir: other } } })
  assert.equal((await get(url('a.png'))).status, 404, '内容一变回到待授权')
  await cards.authorize(id, 'all')
  assert.equal((await get(url('a.png'))).status, 200)
  await cards.revoke(id, { where: 'sources.pics' })
  assert.equal((await get(url('a.png'))).status, 404, '撤销后立刻不可读')
})

test('图片读取：符号链接不提供（指向哪里不可控），模式或类型对不上返回 null', async t => {
  const dir = album()
  const outside = tmpDir()
  fs.writeFileSync(path.join(outside, 'secret.png'), 'secret')
  const allow = { isAllowed: () => true }
  const card = { id: 'c_1', params: { values: {} }, sources: [{ id: 'pics', type: 'file', config: { path: dir, mode: 'images' } }, { id: 'web', type: 'http', config: { path: dir, mode: 'images' } }] }
  const found = await findCardImage({ card, sourceId: 'pics', name: 'a.png', authz: allow })
  assert.deepEqual({ size: found.size, contentType: found.contentType, name: path.basename(found.file) }, { size: PNG.length, contentType: 'image/png', name: 'a.png' })
  assert.equal(await findCardImage({ card, sourceId: 'pics', name: 'a.png' }), null, '没有授权模块等于没授权')
  assert.equal(await findCardImage({ card, sourceId: 'pics', name: 'a.png', authz: { isAllowed: () => { throw new Error('boom') } } }), null)
  assert.equal(await findCardImage({ card, sourceId: 'web', name: 'a.png', authz: allow }), null, '只认 file 数据源')
  assert.equal(await findCardImage({ card, sourceId: 5, name: 'a.png', authz: allow }), null)
  assert.equal(await findCardImage({ card: null, sourceId: 'pics', name: 'a.png', authz: allow }), null)

  let linked = false
  try {
    fs.symlinkSync(path.join(outside, 'secret.png'), path.join(dir, 'link.png'), 'file')
    linked = true
  } catch {}
  if (!linked) {
    t.diagnostic('当前环境不能创建符号链接，跳过链接相关断言')
    return
  }
  assert.equal(await findCardImage({ card, sourceId: 'pics', name: 'link.png', authz: allow }), null)
  assert.equal((await fileSource.run({ path: dir, mode: 'images' })).items.some(item => item.name === 'link.png'), false, '列表里也没有它')
})
