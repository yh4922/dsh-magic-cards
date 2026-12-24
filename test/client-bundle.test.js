/*
 * @Description: 客户端产物契约测试：校验 lib/client.js 的加载器外壳，并用桩环境执行工厂与 apply
 * @Author: Yohann
 * @Date: 2026-12-24 15:25:00
 * @FilePath: /test/client-bundle.test.js
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const bundleFile = path.join(root, 'lib', 'client.js')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const skip = fs.existsSync(bundleFile) ? false : '尚未构建 lib/client.js，先执行 pnpm build'

/** 在隔离的 vm 上下文里执行产物，返回注册信息与桩环境的观察记录 */
function loadBundle () {
  const code = fs.readFileSync(bundleFile, 'utf8')
  const seen = { registered: null, styles: [], posts: [] }
  const sandbox = {
    window: { __ModuleLoader__: { load (entry) { seen.registered = entry } } },
    document: {
      createElement: tag => ({
        tag,
        attrs: {},
        setAttribute (key, value) { this.attrs[key] = value },
        remove () { seen.styles.splice(seen.styles.indexOf(this), 1) }
      }),
      head: { appendChild: el => seen.styles.push(el) }
    },
    navigator: { language: 'zh-CN' },
    console: { error () {}, log () {} },
    fetch: async (url, init) => {
      seen.posts.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined })
      return { status: 200, json: async () => ({ code: 0, msg: 'success', data: { ok: true } }) }
    }
  }
  vm.runInNewContext(code, sandbox, { filename: 'lib/client.js' })
  return { code, seen }
}

test('产物：以 __ModuleLoader__.load 注册，id 等于包名，不含 React 源码', { skip }, () => {
  const { code, seen } = loadBundle()
  assert.ok(code.startsWith('window.__ModuleLoader__.load('))
  assert.equal(seen.registered.id, pkg.name)
  assert.equal(typeof seen.registered.factory, 'function')
  for (const word of ['react.production', 'react.development', '__SECRET_INTERNALS', '__CLIENT_INTERNALS']) {
    assert.equal(code.includes(word), false, `产物中不应出现 ${word}`)
  }
  const requires = [...new Set([...code.matchAll(/require\("([^"]+)"\)/g)].map(match => match[1]))].sort()
  assert.deepEqual(requires, ['react', 'react/jsx-runtime'])
  assert.ok(Buffer.byteLength(code) < 100 * 1024, '产物应在 100KB 以内')
})

test('工厂与 apply：导出 inject/apply，注册两个槽位、注入并可移除样式、上报探测；ctx 异常时不抛错', { skip }, async () => {
  const { seen } = loadBundle()
  const required = []
  const react = { version: '0.0.0-stub', useState () {}, useEffect () {}, useSyncExternalStore () {} }
  const jsxRuntime = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'fragment' }
  const mod = seen.registered.factory(id => {
    required.push(id)
    if (id === 'react') return react
    if (id === 'react/jsx-runtime') return jsxRuntime
    throw new Error(`unexpected require: ${id}`)
  })
  assert.deepEqual([...mod.inject], ['slots', 'locale'])
  assert.equal(typeof mod.apply, 'function')

  const registrations = []
  const disposers = []
  const ctx = {
    get: name => (name === 'layout' ? {} : undefined),
    effect (callback) {
      const dispose = callback()
      disposers.push(dispose)
      return dispose
    },
    locale: { register: () => () => {}, bind: () => key => key, subscribe: () => () => {}, getSnapshot: () => 'zh' },
    slots: {
      inject (key, callback) { callback(); return () => {} },
      register (options, component) { registrations.push({ options, component }); return () => {} }
    }
  }
  mod.apply(ctx)

  assert.deepEqual(registrations.map(item => item.options.name), ['main', 'sidebar.panellist'])
  const [main, sidebar] = registrations
  assert.equal(main.options.key, 'magic-cards')
  assert.equal(sidebar.options.id, 'magic-cards')
  assert.equal(sidebar.options.order, -10)
  assert.equal(sidebar.options.label(), '魔法卡片')
  assert.equal(typeof main.component, 'function')
  const icon = sidebar.component({ size: 18, active: true })
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props.width, 18)

  assert.equal(seen.styles.length, 1)
  assert.ok(seen.styles[0].textContent.includes('.mcx-title'))
  assert.ok(seen.styles[0].textContent.includes('--dsh-frame-top-clearance'))

  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(seen.posts.length, 1)
  assert.equal(seen.posts[0].url, '/api/dsh-magic-cards/dev/client-hello')
  assert.equal(seen.posts[0].method, 'POST')
  const body = seen.posts[0].body
  assert.equal(body.event, 'client.apply')
  assert.deepEqual(body.slots, ['sidebar.panellist', 'main'])
  assert.equal(body.reactVersion, '0.0.0-stub')
  assert.equal(body.clientVersion, pkg.version)
  assert.ok(Array.isArray(body.ctxKeys))
  assert.equal(body.hasLayout, true)
  assert.equal(body.hasUiWorkspace, false)
  assert.equal(body.hasSessions, false)

  for (const dispose of disposers) dispose()
  assert.equal(seen.styles.length, 0, '清理后样式节点应被移除')

  assert.doesNotThrow(() => mod.apply({ effect () { throw new Error('boom') } }))
  assert.doesNotThrow(() => mod.apply({ effect: callback => callback(), locale: null, slots: { inject () { throw new Error('boom') } } }))
  assert.equal(seen.styles.length, 0, '注册失败时已注入的样式应被撤销')
})
