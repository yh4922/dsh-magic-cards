/*
 * @Description: 密钥模块测试：文件后端的存取与原子写、credentials 后端与迁移、写入失败回滚、输出脱敏、缺密钥时数据源不执行、真实值不出现在运行态 / 导出 / 工具返回 / 推送里
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /test/host-secrets.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { createAuthz } from '../src/host/authz.js'
import { createCardService } from '../src/host/cards.js'
import { createCardHooks } from '../src/host/hooks.js'
import { createRegistry } from '../src/host/registry.js'
import { createScheduler } from '../src/host/scheduler.js'
import { findSecretIssues } from '../src/host/secretlint.js'
import { createSecrets, CREDENTIAL_SCOPE, GLOBAL_BUCKET, REDACTED, scrubDeep, scrubText, SECRET_MAX_CHARS, secretRefs, SMTP_PASSWORD } from '../src/host/secrets.js'
import { createCardStore } from '../src/host/store.js'
import { createTools } from '../src/host/tools.js'
import { normalizeCard } from '../src/shared/spec.js'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mcx-secrets-'))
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

const SECRET = 'tok_9f8e7d6c5b4a'
const MIN_WAIT = 1000
const settleTicks = () => new Promise(resolve => setImmediate(resolve))

/** 假时钟：时间只在 advance 时前进，定时器按到点顺序触发 */
function fakeClock (start = new Date(2026, 11, 24, 8, 0, 0, 0).getTime()) {
  let t = start
  let id = 0
  const timers = new Map()
  return {
    now: () => t,
    setTimer (fn, ms) {
      const handle = { id: ++id, at: t + ms, fn, unref () {} }
      timers.set(handle.id, handle)
      return handle
    },
    clearTimer (handle) { if (handle) timers.delete(handle.id) },
    async advance (ms) {
      const end = t + ms
      await settleTicks()
      for (;;) {
        let next = null
        for (const handle of timers.values()) {
          if (handle.at <= end && (next === null || handle.at < next.at)) next = handle
        }
        if (!next) break
        timers.delete(next.id)
        t = Math.max(t, next.at)
        next.fn()
        await settleTicks()
      }
      t = end
      await settleTicks()
    }
  }
}

/** 伪造 DSH 的 credentials 服务：只实现记录那一半，行为按宿主文档（modifyRecord 是唯一的写入口） */
function fakeCredentials (initial = {}) {
  const records = new Map(Object.entries(initial))
  const calls = []
  return {
    records,
    calls,
    async listRecords () { return [...records.entries()].map(([key, record]) => ({ key, kind: record.kind })) },
    async readRecord (key) { return records.get(key) },
    async modifyRecord (key, mutate) {
      calls.push(['modify', key])
      if (!/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(key)) throw new TypeError('credential key must be "<scope>/<id>"')
      const next = await mutate(records.get(key))
      if (next !== undefined) records.set(key, JSON.parse(JSON.stringify(next)))
      return records.get(key)
    },
    async deleteRecord (key) { calls.push(['delete', key]); records.delete(key) }
  }
}

test('secrets：secretRefs 找出引用的密钥参数；scrubText / scrubDeep 把真实值换成占位符', () => {
  assert.deepEqual(secretRefs({ url: 'https://x/?k={{secret.key}}', headers: { a: 'Bearer {{ secret.token }}', b: '{{params.x}} {{secret.key}}' }, c: ['{{secret.deep.path}}'] }), ['key', 'token', 'deep'])
  assert.deepEqual(secretRefs({ a: '{{params.secret}}', b: 'secret.x', c: 5 }), [])

  assert.equal(scrubText(`请求 https://x/?k=${SECRET} 失败，${SECRET}`, [SECRET]), `请求 https://x/?k=${REDACTED} 失败，${REDACTED}`)
  assert.equal(scrubText('a1b1', ['1', 'ab']), 'a1b1', '太短的值不替换，否则只会毁掉数据')
  assert.equal(scrubText(undefined, [SECRET]), '')
  const data = { list: [`x${SECRET}y`, 7, null], nested: { echo: SECRET }, ok: true }
  assert.deepEqual(scrubDeep(data, [SECRET]), { list: [`x${REDACTED}y`, 7, null], nested: { echo: REDACTED }, ok: true })
  assert.equal(scrubDeep(data, []), data, '没有可替换的密钥时原样返回')
  assert.equal(data.nested.echo, SECRET, '不修改入参')
})

test('secrets：文件后端的存取、清除与持久化；原子写不留临时文件', async () => {
  const dir = tmpDir()
  const file = path.join(dir, 'secrets.json')
  const events = []
  const secrets = createSecrets({ file, devlog: { write: (event, data) => events.push({ event, data }) } })
  assert.deepEqual(secrets.load(), { backend: 'file', buckets: 0 })
  assert.equal(secrets.has('c_1', 'token'), false)
  assert.equal(secrets.get('c_1', 'token'), undefined)
  const changes = []
  secrets.on(change => changes.push(change))

  await secrets.set('c_1', 'token', SECRET)
  await secrets.set('c_1', 'pass', 'p@ss word 密码')
  await secrets.set('c_2', 'token', 'other-value')
  await secrets.set(null, SMTP_PASSWORD, 'smtp-secret')
  assert.equal(secrets.has('c_1', 'token'), true)
  assert.equal(secrets.get('c_1', 'token'), SECRET)
  assert.equal(secrets.get('c_2', 'token'), 'other-value', '同名的键按卡片隔开')
  assert.equal(secrets.get(null, SMTP_PASSWORD), 'smtp-secret')
  assert.equal(secrets.has('c_1', SMTP_PASSWORD), false)
  assert.deepEqual(secrets.values('c_1'), [SECRET, 'p@ss word 密码'])
  assert.deepEqual(secrets.cardIds().sort(), ['c_1', 'c_2'])
  assert.deepEqual(changes, [{ cardId: 'c_1', key: 'token' }, { cardId: 'c_1', key: 'pass' }, { cardId: 'c_2', key: 'token' }, { cardId: null, key: SMTP_PASSWORD }])

  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.deepEqual(saved, { version: 1, buckets: { c_1: { token: SECRET, pass: 'p@ss word 密码' }, c_2: { token: 'other-value' }, [GLOBAL_BUCKET]: { [SMTP_PASSWORD]: 'smtp-secret' } } })
  assert.deepEqual(fs.readdirSync(dir), ['secrets.json'], '只有目标文件，没有临时文件')

  // 设成同一个值不算变化；清除不存在的键什么都不做
  await secrets.set('c_1', 'token', SECRET)
  assert.equal(await secrets.remove('c_1', 'nope'), false)
  assert.equal(changes.length, 4)
  assert.equal(await secrets.remove('c_1', 'pass'), true)
  assert.equal(secrets.has('c_1', 'pass'), false)
  assert.equal(await secrets.removeCard('c_2'), true)
  assert.equal(await secrets.removeCard('c_2'), false)
  assert.equal(await secrets.removeCard(GLOBAL_BUCKET), false, '全局密钥不能当成卡片清掉')

  const again = createSecrets({ file })
  assert.deepEqual(again.load(), { backend: 'file', buckets: 2 })
  assert.equal(again.get('c_1', 'token'), SECRET)
  assert.equal(again.has('c_2', 'token'), false)
  assert.equal(again.get(null, SMTP_PASSWORD), 'smtp-secret')
  assert.equal(JSON.stringify(events).includes(SECRET), false, '日志里没有密钥值')
})

test('secrets：入参不合法时拒绝；落盘失败时回滚并报错，错误信息与日志都不带值', async () => {
  const dir = tmpDir()
  const secrets = createSecrets({ file: path.join(dir, 'secrets.json') })
  secrets.load()
  await assert.rejects(secrets.set('c_1', 'token', ''), /非空字符串/)
  await assert.rejects(secrets.set('c_1', 'token', 42), /非空字符串/)
  await assert.rejects(secrets.set('c_1', '', 'x'), /键不能为空/)
  await assert.rejects(secrets.set('c_1', 'token', 'x'.repeat(SECRET_MAX_CHARS + 1)), new RegExp(`不能超过 ${SECRET_MAX_CHARS}`))
  assert.equal(secrets.has('c_1', 'token'), false)
  assert.throws(() => createSecrets({}), /需要 file/)

  // 父路径是一个文件：目录建不出来，写入必然失败
  const blocker = path.join(dir, 'blocker')
  fs.writeFileSync(blocker, 'x')
  const events = []
  const broken = createSecrets({ file: path.join(blocker, 'secrets.json'), devlog: { write: (event, data) => events.push({ event, data }) } })
  broken.load()
  const changes = []
  broken.on(change => changes.push(change))
  await assert.rejects(broken.set('c_1', 'token', SECRET), err => /密钥保存失败/.test(err.message) && !err.message.includes(SECRET))
  assert.equal(broken.has('c_1', 'token'), false, '没写成就不算设置成功')
  assert.deepEqual(changes, [])
  assert.equal(JSON.stringify(events).includes(SECRET), false)
  assert.ok(events.some(item => item.event === 'secrets.write.failed'))
})

test('secrets：接上 credentials 服务后改存记录，本地文件里的条目迁过去并删除明文文件', async () => {
  const dir = tmpDir()
  const file = path.join(dir, 'secrets.json')
  const events = []
  const secrets = createSecrets({ file, devlog: { write: (event, data) => events.push({ event, data }) } })
  secrets.load()
  await secrets.set('c_Ab_1', 'token', SECRET)
  assert.ok(fs.existsSync(file))

  const hex = Buffer.from('c_Ab_1').toString('hex')
  const service = fakeCredentials({
    // 服务里已有的记录以它为准；别的插件的记录与对不上键的记录不碰
    [`${CREDENTIAL_SCOPE}/global`]: { kind: 'grant', payload: { v: 1, cardId: null, values: { [SMTP_PASSWORD]: 'from-service' } } },
    'llm-pi-ai/openai': { kind: 'api-key', key: 'sk-not-ours' },
    [`${CREDENTIAL_SCOPE}/card-00`]: { kind: 'grant', payload: { v: 1, cardId: 'c_forged', values: { x: 'y' } } }
  })
  const reloads = []
  secrets.on(change => { if (change.reload) reloads.push(change) })
  const detach = secrets.attachCredentials(service)
  await secrets.settled()
  assert.equal(secrets.backend(), 'credentials')
  assert.equal(reloads.length, 1, '整体重新读入后通知一次')
  assert.equal(secrets.get('c_Ab_1', 'token'), SECRET, '文件里的条目还在')
  assert.equal(secrets.get(null, SMTP_PASSWORD), 'from-service')
  assert.equal(secrets.has('c_forged', 'x'), false, '记录键与内容对不上的不认')
  assert.deepEqual(service.records.get(`${CREDENTIAL_SCOPE}/card-${hex}`), { kind: 'grant', payload: { v: 1, cardId: 'c_Ab_1', values: { token: SECRET } } })
  assert.equal(fs.existsSync(file), false, '迁移完成后删掉明文文件')
  assert.deepEqual(events.filter(item => item.event === 'secrets.backend').pop().data, { backend: 'credentials', buckets: 2, migrated: 1 })

  // 之后的写入都走服务，记录键符合「小写字母、数字、连字符」两段式
  await secrets.set('c_2', 'key', 'value-2')
  await secrets.remove('c_Ab_1', 'token')
  assert.equal(service.records.has(`${CREDENTIAL_SCOPE}/card-${hex}`), false, '桶空了就删记录')
  assert.deepEqual(service.records.get(`${CREDENTIAL_SCOPE}/card-${Buffer.from('c_2').toString('hex')}`).payload.values, { key: 'value-2' })
  assert.equal(service.records.get('llm-pi-ai/openai').key, 'sk-not-ours')
  assert.equal(fs.existsSync(file), false)
  assert.ok(service.calls.every(([, key]) => /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(key)))
  assert.equal(JSON.stringify(events).includes(SECRET), false)

  // 重新启动：文件后端是空的，接上服务后读回来
  const again = createSecrets({ file })
  assert.deepEqual(again.load(), { backend: 'file', buckets: 0 })
  again.attachCredentials(service)
  await again.settled()
  assert.equal(again.get('c_2', 'key'), 'value-2')

  // 服务消失：不把缓存倒回明文文件，写入如实失败；读取仍可用
  detach()
  assert.equal(secrets.backend(), 'detached')
  await assert.rejects(secrets.set('c_2', 'key', 'value-3'), /凭据服务暂时不可用/)
  assert.equal(secrets.get('c_2', 'key'), 'value-2')
  assert.equal(fs.existsSync(file), false)
})

test('secrets：credentials 服务不具备记录接口或读取失败时留在文件后端', async () => {
  const dir = tmpDir()
  const events = []
  const secrets = createSecrets({ file: path.join(dir, 'secrets.json'), devlog: { write: (event, data) => events.push({ event, data }) } })
  secrets.load()
  for (const service of [undefined, null, {}, { listRecords: async () => [] }]) {
    assert.doesNotThrow(() => secrets.attachCredentials(service)())
  }
  assert.equal(secrets.backend(), 'file')
  const failing = { ...fakeCredentials(), listRecords: async () => { throw new Error('store is locked') } }
  secrets.attachCredentials(failing)
  await secrets.settled()
  assert.equal(secrets.backend(), 'file')
  await secrets.set('c_1', 'token', SECRET)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'secrets.json'), 'utf8')).buckets.c_1.token, SECRET)
  assert.ok(events.some(item => item.event === 'secrets.backend' && /读取失败/.test(item.data.reason)))
})

/** 调度器 + 桩数据源 + 密钥模块 */
function setupScheduler () {
  const clock = fakeClock()
  const calls = []
  const impl = {}
  const registry = createRegistry(['static', 'http', 'command'].map(type => ({
    type,
    describe: { summary: type, config: [], output: '' },
    run (config) {
      calls.push({ type, config })
      return impl[type] ? impl[type](config) : Promise.resolve({ n: calls.length })
    }
  })))
  const secrets = createSecrets({ file: path.join(tmpDir(), 'secrets.json') })
  secrets.load()
  const events = []
  const results = []
  const authz = createAuthz()
  const scheduler = createScheduler({ registry, secrets, authz, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer })
  scheduler.on(event => events.push(event))
  scheduler.onResult(result => results.push(result))
  return { clock, calls, impl, secrets, scheduler, events, results, authz }
}

const withSecret = (over = {}) => normalizeCard({
  id: 'c_api',
  title: '接口',
  params: { schema: [{ key: 'token', type: 'secret' }, { key: 'host', type: 'text' }], values: { host: 'api.example.com' } },
  sources: [
    { id: 'main', type: 'http', config: { url: 'https://{{params.host}}/v1', headers: { authorization: 'Bearer {{secret.token}}' } }, schedule: { mode: 'interval', every: 10, unit: 's' } },
    { id: 'plain', type: 'http', config: { url: 'https://{{params.host}}/open' }, schedule: { mode: 'interval', every: 10, unit: 's' } }
  ],
  ...over
})

/** 老数据里可能有的形态：静态内容里写着密钥引用（现在的校验不放行，这里绕过校验直接交给调度器） */
const withLegacyNote = () => {
  const card = withSecret()
  card.sources.push({ id: 'note', type: 'static', config: { value: { text: '令牌是 {{secret.token}}' } }, schedule: { mode: 'manual' } })
  return card
}

test('secrets + scheduler：引用的密钥未设置时数据源不执行，填好后立即重跑并展开；清除后回到未设置', async () => {
  const { clock, calls, secrets, scheduler, events, results, authz } = setupScheduler()
  const card = withLegacyNote()
  // 密钥的使用位置已经确认过（经业务层填写密钥时会一并确认，见下面的专门测试）：这里只看「有没有填」
  authz.grant(card, 'all')
  scheduler.applyCard(card)
  await clock.advance(30000)
  assert.deepEqual([...new Set(calls.map(call => call.config.url))], ['https://api.example.com/open'], '没引用密钥的数据源照常执行，引用了的一次都没执行')
  let runtime = scheduler.getRuntime(card.id)
  assert.deepEqual(runtime.status.main, { ok: false, needsSecret: 'token', error: '密钥「token」未设置' })
  assert.equal(runtime.status.plain.ok, true)
  assert.deepEqual(runtime.data.note, { text: '令牌是 {{secret.token}}' }, '静态内容会显示在卡片上，不给它展开密钥')
  assert.ok(events.some(event => event.sourceId === 'main' && event.status.error === '密钥「token」未设置'), '状态变化推给页面')
  assert.ok(results.some(result => result.sourceId === 'main' && result.skipped === '密钥「token」未设置' && result.ok === false), '跳过的原因进运行记录')
  assert.equal(scheduler.stats().executed, calls.length)

  // 手动刷新同样过不去
  runtime = await scheduler.refresh(card.id, 'main')
  assert.deepEqual(runtime.status.main, { ok: false, needsSecret: 'token', error: '密钥「token」未设置' })

  await secrets.set(card.id, 'token', SECRET)
  const before = calls.length
  scheduler.recheckSecrets(card.id, 'token')
  await clock.advance(0)
  const run = calls.slice(before)
  assert.deepEqual(run.map(call => call.config), [{ url: 'https://api.example.com/v1', headers: { authorization: `Bearer ${SECRET}` } }], '只重跑引用了这个密钥的数据源，配置里的引用已展开')
  assert.equal(scheduler.getRuntime(card.id).status.main.ok, true)
  await clock.advance(10000)
  assert.ok(calls.filter(call => call.config.url.endsWith('/v1')).length >= 2, '之后按定时执行')
  assert.deepEqual(scheduler.getRuntime(card.id).data.note, { text: '令牌是 {{secret.token}}' })

  await secrets.remove(card.id, 'token')
  scheduler.recheckSecrets(card.id, 'token')
  await clock.advance(0)
  const after = calls.length
  assert.deepEqual(scheduler.getRuntime(card.id).status.main, { ok: false, needsSecret: 'token', error: '密钥「token」未设置' })
  await clock.advance(30000)
  assert.equal(calls.slice(after).filter(call => call.config.url.endsWith('/v1')).length, 0, '清除后不再执行')

  // 不给卡片 id：检查全部卡片（密钥整体重新读入后用）
  await secrets.set(card.id, 'token', SECRET)
  scheduler.recheckSecrets()
  await clock.advance(0)
  assert.equal(scheduler.getRuntime(card.id).status.main.ok, true)
  scheduler.dispose()
})

test('secrets + scheduler：结果与错误信息里回显的密钥值在推给页面之前抹掉', async () => {
  const { clock, impl, secrets, scheduler, events, authz } = setupScheduler()
  const card = withSecret()
  authz.grant(card, 'all')
  await secrets.set(card.id, 'token', SECRET)
  impl.http = config => (config.headers ? Promise.resolve({ echo: config.headers.authorization, list: [SECRET, 'ok'] }) : Promise.resolve({ n: 1 }))
  scheduler.applyCard(card)
  await clock.advance(MIN_WAIT)
  let runtime = scheduler.getRuntime(card.id)
  assert.deepEqual(runtime.data.main, { echo: `Bearer ${REDACTED}`, list: [REDACTED, 'ok'] })

  impl.http = config => (config.headers ? Promise.reject(new Error(`请求 ${config.url} 失败：令牌 ${config.headers.authorization} 无效`)) : Promise.resolve({ n: 1 }))
  await clock.advance(10000)
  runtime = scheduler.getRuntime(card.id)
  assert.equal(runtime.status.main.ok, false)
  assert.equal(runtime.status.main.error, `请求 https://api.example.com/v1 失败：令牌 Bearer ${REDACTED} 无效`)
  assert.equal(JSON.stringify(runtime).includes(SECRET), false)
  assert.equal(JSON.stringify(events).includes(SECRET), false, '推给页面的事件里也没有')
  scheduler.dispose()
})
test('secrets + cards：只有声明过的密钥参数能填；运行态只给布尔值；导出、工具返回里都没有真实值', async () => {
  const store = createCardStore({ file: path.join(tmpDir(), 'cards.json'), debounceMs: 60000 })
  store.load()
  stores.push(store)
  const secrets = createSecrets({ file: path.join(tmpDir(), 'secrets.json') })
  secrets.load()
  const rechecks = []
  const scheduler = {
    sync () {},
    handleChange () {},
    getRuntime: () => ({ data: {}, status: {}, history: {}, pendingAuth: [] }),
    refresh: async () => ({ data: {}, status: {}, history: {}, pendingAuth: [] }),
    recheckSecrets: (cardId, key) => rechecks.push([cardId, key]),
    wait: async () => {}
  }
  const cards = createCardService({ store, secrets, scheduler })
  const changes = []
  cards.subscribe(event => changes.push([event.reason, event.ids]))
  const made = cards.create(withSecret({ id: undefined }))
  const id = made.card.id
  assert.deepEqual(made.runtime.secrets, { token: false })

  let result = await cards.setSecret(id, 'token', SECRET)
  assert.deepEqual(result.runtime.secrets, { token: true })
  assert.deepEqual(rechecks, [[id, 'token']], '填好后相关数据源立即重跑')
  assert.deepEqual(changes.pop(), ['secret', [id]])
  assert.equal(secrets.get(id, 'token'), SECRET)

  await assert.rejects(cards.setSecret(id, 'host', 'x'), err => err.code === 1400 && /没有名为 host 的密钥参数/.test(err.message))
  await assert.rejects(cards.setSecret(id, 'nope', 'x'), err => err.code === 1400)
  await assert.rejects(cards.setSecret(id, 'token', ''), err => err.code === 1400 && /非空字符串/.test(err.message))
  await assert.rejects(cards.setSecret(id, 'token', 7), err => err.code === 1400)
  await assert.rejects(cards.setSecret(id, 'token', 'x'.repeat(SECRET_MAX_CHARS + 1)), err => err.code === 1400 && !err.message.includes('xxxx'))
  await assert.rejects(cards.setSecret('c_missing', 'token', 'x'), err => err.code === 1404)
  await assert.rejects(cards.removeSecret(id, 'host'), err => err.code === 1400)

  // 任何对外的形态里都找不到真实值
  const tools = createTools({ cards })
  const got = await tools.find(tool => tool.name === 'magic_cards_get').execute({ id })
  assert.deepEqual(got.runtime.secrets, { token: true })
  const listed = await tools.find(tool => tool.name === 'magic_cards_list').execute({})
  const updated = await tools.find(tool => tool.name === 'magic_cards_update').execute({ id, patch: { title: '改名' } })
  assert.deepEqual(updated.secrets, [], '已填写的密钥不再列为待填')
  const outward = [cards.list(), cards.get(id), cards.exportCards(), await cards.refresh(id), cards.duplicate(id), got, listed, updated]
  assert.equal(JSON.stringify(outward).includes(SECRET), false)
  assert.equal(tools.some(tool => /secret|authorize|grant/.test(tool.name)), false, 'AI 没有设置密钥或授权的工具')

  // 复制出来的卡片没有密钥；导入的也没有
  const copyId = outward[4].card.id
  assert.deepEqual(cards.get(copyId).runtime.secrets, { token: false })
  assert.deepEqual(cards.importCards(cards.exportCards([id])).cards[0].runtime.secrets, { token: false })

  result = await cards.removeSecret(id, 'token')
  assert.deepEqual(result.runtime.secrets, { token: false })
  assert.equal(secrets.has(id, 'token'), false)
})

test('secrets：卡片删除后过了宽限期清掉它的密钥，撤销删除则保留；启动时清掉孤儿密钥', async () => {
  const store = createCardStore({ file: path.join(tmpDir(), 'cards.json'), debounceMs: 60000 })
  store.load()
  stores.push(store)
  const secrets = createSecrets({ file: path.join(tmpDir(), 'secrets.json') })
  secrets.load()
  const cards = createCardService({ store, secrets })
  const hooks = createCardHooks({ exists: id => store.has(id), secrets, graceMs: 20 })
  cards.subscribe(hooks.handleChange)
  const made = cards.create(withSecret({ id: undefined }))
  const id = made.card.id
  await cards.setSecret(id, 'token', SECRET)
  await secrets.set(null, SMTP_PASSWORD, 'smtp-secret')

  cards.remove(id)
  assert.equal(secrets.has(id, 'token'), true, '宽限期内还在')
  cards.create(made.card)
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(secrets.get(id, 'token'), SECRET, '撤销删除后密钥还在，不必重填')

  cards.remove(id)
  await new Promise(resolve => setTimeout(resolve, 60))
  await secrets.settled()
  assert.equal(secrets.has(id, 'token'), false, '宽限期过后清掉')
  assert.equal(secrets.get(null, SMTP_PASSWORD), 'smtp-secret', '全局密钥不受影响')

  await secrets.set('c_ghost', 'token', 'left-over')
  assert.equal(hooks.sweep(), 1)
  await new Promise(resolve => setImmediate(resolve))
  await secrets.settled()
  assert.deepEqual(secrets.cardIds(), [])
  assert.equal(secrets.get(null, SMTP_PASSWORD), 'smtp-secret')
  hooks.dispose()
})

test('secretlint：按钮组件上的动作按动作检查，那里可以引用密钥；视图的其余位置仍然不行', () => {
  const base = {
    params: { schema: [{ key: 'token', type: 'secret' }], values: {} },
    sources: [{ id: 'main', type: 'static', config: {} }]
  }
  const button = action => ({ ...base, view: { type: 'stack', children: [{ type: 'button', label: '发', action }] } })
  assert.deepEqual(findSecretIssues(button({ type: 'webhook', url: 'https://example.com/hook', headers: { authorization: 'Bearer {{secret.token}}' } })), [])
  let issues = findSecretIssues(button({ type: 'webhook', url: 'https://example.com/hook', headers: { authorization: 'Bearer abc123def456ghi789' } }))
  assert.deepEqual(issues.map(item => item.path), ['view.children.0.action.headers.authorization'])
  issues = findSecretIssues(button({ type: 'webhook', url: 'https://example.com/?k={{secret.other}}' }))
  assert.match(issues[0].message, /引用了 \{\{secret\.other\}\}/)
  issues = findSecretIssues({ ...base, view: { type: 'stack', children: [{ type: 'text', text: '{{secret.token}}' }, { type: 'button', label: '{{secret.token}}' }] } })
  assert.deepEqual(issues.map(item => item.path), ['view'])
})
