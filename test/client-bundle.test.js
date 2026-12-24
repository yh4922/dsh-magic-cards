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
// lib/client.js 一变就会被正在运行的 DSH 热加载，所以允许先把产物打到别处（node scripts/build.mjs --out=…），
// 用 MCX_BUNDLE_FILE 指过去验完契约，再覆盖正式产物
const bundleFile = process.env.MCX_BUNDLE_FILE ? path.resolve(root, process.env.MCX_BUNDLE_FILE) : path.join(root, 'lib', 'client.js')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const skip = fs.existsSync(bundleFile) ? false : '尚未构建 lib/client.js，先执行 pnpm build'

/**
 * 在隔离的 vm 上下文里执行产物，返回注册信息与桩环境的观察记录
 * @param {{ health?: object }} [options] health 是 GET /health 返回的 data；缺省不带 diagnostics（宿主没开诊断）
 */
function loadBundle ({ health = { ok: true } } = {}) {
  const code = fs.readFileSync(bundleFile, 'utf8')
  const seen = { registered: null, styles: [], posts: [], timers: [], cleared: [] }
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
    // 应用级的实时连接与探测要用定时器；这里的运行环境没有 WebSocket，连接会停在「未连接」，只留下兜底轮询的定时器
    setTimeout: (fn, ms) => { seen.timers.push(['timeout', ms]); return seen.timers.length },
    clearTimeout () {},
    setInterval: (fn, ms) => { seen.timers.push(['interval', ms]); return seen.timers.length },
    clearInterval: id => { seen.cleared.push(id) },
    fetch: async (url, init) => {
      seen.posts.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined })
      return { status: 200, json: async () => ({ code: 0, msg: 'success', data: String(url).endsWith('/health') ? health : { ok: true } }) }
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
  assert.equal(code.includes('dangerouslySetInnerHTML'), false, '卡片内容不允许以 HTML 方式注入')
  assert.equal(/\.innerHTML\s*=|insertAdjacentHTML|document\.write/.test(code), false, '页面自己不拼 HTML；自定义内容只经沙箱 iframe 的 srcdoc 进入')
  // 沙箱：只有 allow-scripts 这一个令牌，CSP 原样带在产物里
  assert.ok(code.includes('"allow-scripts"'))
  for (const word of ['allow-same-origin', 'allow-forms', 'allow-popups', 'allow-top-navigation', 'allow-modals', 'allow-downloads', 'allow-pointer-lock']) {
    assert.equal(code.includes(word), false, `产物中不应出现 ${word}`)
  }
  assert.ok(code.includes("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"))
  assert.equal(/@deepseek-ai\/dsh-client-/.test(code), false, '不引用宿主的界面组件包')
  assert.equal(/document\.body\.(append|appendChild|prepend|insertBefore)/.test(code), false, '浮层都画在看板根节点内，不往 body 上挂节点')
  assert.equal(/localStorage\.setItem\([^)]*(secret|password|value)/i.test(code), false, '密钥的值不写进 localStorage')
  // 看板、组件库、各浮层、拖拽、实时连接、通知与授权、规则与动作的编辑表单、沙箱视图、相册与项目关联、
  // 会话右侧栏面板、插件设置分区、整套样式与中英文案加起来约 435KB；超过上限说明有不该打进来的东西
  assert.ok(Buffer.byteLength(code) < 480 * 1024, '产物应在 480KB 以内')
})

test('工厂与 apply：导出 inject/apply，注册主区、侧栏入口与角标、右侧栏页签、会话顶栏按钮、设置分区，注入并可移除样式、启动应用级连接、诊断开着时上报探测；ctx 异常时不抛错', { skip }, async () => {
  const { seen } = loadBundle({ health: { ok: true, diagnostics: true } })
  const required = []
  // 工厂执行时只有「定义类」会用到 React（错误边界继承 Component），其余 Hook 在渲染时才调用
  // memo 例外：它在模块加载时就包裹组件，桩里原样返回组件即可
  const react = { version: '0.0.0-stub', Component: class {}, Fragment: 'fragment', memo: component => component, useState () {}, useEffect () {}, useMemo () {}, useSyncExternalStore () {} }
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
  const hostCalls = []
  const tabTypes = []
  const ctx = {
    // 只有 layout、uiWorkspace.openSession 与右侧栏页签的登记处：探测要如实报出缺了哪些，且不能真的去调用它们
    get: name => ({
      layout: { selectPanel: id => hostCalls.push(['selectPanel', id]) },
      uiWorkspace: { openSession: id => hostCalls.push(['openSession', id]) },
      sidebarRightTabs: { register: definition => { tabTypes.push(definition); return () => { tabTypes.splice(tabTypes.indexOf(definition), 1) } } }
    })[name],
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

  assert.deepEqual(registrations.map(item => item.options.name), ['main', 'sidebar.panellist', 'sidebar.panellist.trailing', 'sidebar.right.pane.tab', 'conversation.session.header.utilities', 'settings.section', 'settings.section.icon'])
  const [main, sidebar, badge, tabBody, header, section, sectionIcon] = registrations
  assert.equal(main.options.key, 'magic-cards')
  assert.equal(sidebar.options.id, 'magic-cards')
  assert.equal(sidebar.options.order, -10)
  assert.equal(sidebar.options.label(), '魔法卡片')
  assert.equal(typeof main.component, 'function')
  const icon = sidebar.component({ size: 18, active: true })
  assert.equal(icon.type, 'svg')
  assert.equal(icon.props.width, 18)
  // 角标：用与侧栏条目相同的 id 注册到行尾槽位，组件外面包着自己的错误边界
  assert.equal(JSON.stringify(badge.options), JSON.stringify({ name: 'sidebar.panellist.trailing', id: 'magic-cards' }))
  const mark = badge.component({ wide: true, active: false })
  assert.equal(typeof mark.type, 'function')
  assert.equal(mark.props.children.props.wide, true)
  assert.equal(badge.component({ wide: false }).props.children.props.wide, false)
  // 右侧栏页签：类型登记到 sidebarRightTabs（种类 magic-cards，标题跟随语言，「开始」页上有一个入口），正文按类型的 id 注册
  assert.equal(tabTypes.length, 1)
  assert.deepEqual([tabTypes[0].id, tabTypes[0].kind, tabTypes[0].title()], ['dsh-magic-cards', 'magic-cards', '魔法卡片'])
  assert.equal(tabTypes[0].keepMounted, undefined, '不要求宿主在隐藏后继续挂着正文：看不见时不该占着实时数据')
  // guide 数组是在产物的沙箱里建的，原型不是这边的 Array：先摊开再比
  assert.deepEqual([...tabTypes[0].guide].map(entry => [entry.id, entry.title(), entry.description(), typeof entry.icon]), [['open', '魔法卡片', '查看当前项目关联的卡片', 'function']])
  assert.equal(JSON.stringify(tabBody.options), JSON.stringify({ name: 'sidebar.right.pane.tab', key: 'dsh-magic-cards' }))
  const panel = tabBody.component({ sessionId: 's1' })
  assert.equal(panel.type, 'div')
  assert.equal(panel.props.className, 'mcx mcx-side')
  assert.equal(typeof panel.props.children.props.fallback, 'function', '面板外面包着错误边界')
  assert.equal(panel.props.children.props.children.props.sessionId, 's1', '宿主给的会话 id 交到面板手里')
  // 会话顶栏按钮：自己的 id，标题跟随语言，组件外面包着错误边界
  assert.deepEqual([header.options.id, header.options.order, header.options.label()], ['magic-cards', -8, '魔法卡片'])
  assert.equal(typeof header.component({}).type, 'function')
  // 设置分区与它在导航里的图标：用同一个 id
  assert.deepEqual([section.options.id, section.options.order, section.options.label()], ['dsh-magic-cards', 62, '魔法卡片'])
  const settingsPage = section.component({ close () {} })
  assert.equal(settingsPage.props.className, 'mcx mcx-flow')
  assert.equal(typeof settingsPage.props.children.props.fallback, 'function')
  assert.equal(JSON.stringify(sectionIcon.options), JSON.stringify({ name: 'settings.section.icon', id: 'dsh-magic-cards' }))
  assert.equal(sectionIcon.component({ size: 16, active: false }).type, 'svg')
  // 应用级连接：apply 之后就启动；这里没有 WebSocket，只留下 30 秒一次的兜底轮询
  assert.deepEqual(seen.timers, [['interval', 30000]])

  assert.equal(seen.styles.length, 1)
  const css = seen.styles[0].textContent
  assert.ok(css.includes('.mcx .mc-title'))
  assert.ok(css.includes('--dsh-frame-top-clearance'))
  assert.ok(css.includes('body[data-ds-dark-theme] .mcx'), '深色覆盖跟随宿主在 body 上的标记')
  assert.ok(css.includes('.mcx-hbtn{'), '顶栏按钮画在宿主的顶栏里，样式不依赖 .mcx 根节点')
  assert.equal(css.includes('[data-slot='), false, '设计稿的槽位选择器应全部换成 .mcx')
  assert.equal(css.includes('[data-state='), false, '设计稿演示用的状态规则不带进产物')
  for (const token of ['--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-label-primary', '--dsw-alias-label-secondary', '--dsw-alias-border-l1', '--dsw-alias-border-l2', '--dsw-alias-brand-primary', '--dsw-alias-state-error-primary', '--dsw-alias-state-success-primary', '--dsw-alias-state-warn-primary', '--dsw-alias-state-idle-primary']) {
    assert.ok(css.includes(`var(${token},`), `${token} 应带回退值使用`)
  }
  // 主区页面组件：根节点 class 为 mcx，外面包着错误边界
  const page = main.component({})
  assert.equal(page.type, 'div')
  assert.equal(page.props.className, 'mcx')
  assert.equal(typeof page.props.children.props.fallback, 'function')

  await new Promise(resolve => setTimeout(resolve, 10))
  // 宿主开了诊断：加载时除了上报 client.apply，还会探测宿主服务、卡片接口与调度统计，并把探测结果再上报回来
  const hellos = seen.posts.filter(post => post.url === '/api/dsh-magic-cards/dev/client-hello')
  assert.ok(hellos.length >= 1)
  assert.equal(hellos[0].method, 'POST')
  const body = hellos[0].body
  assert.equal(body.event, 'client.apply')
  const probed = seen.posts.filter(post => post.url !== '/api/dsh-magic-cards/dev/client-hello').map(post => post.url).sort()
  assert.deepEqual(probed, ['/api/dsh-magic-cards/cards', '/api/dsh-magic-cards/dev/selftest', '/api/dsh-magic-cards/health', '/api/dsh-magic-cards/notifications', '/api/dsh-magic-cards/stats'], '诊断开关只问一次；加载时就拉一次通知，角标不等看板打开')
  assert.deepEqual(hellos.slice(1).map(post => post.body.event).sort(), ['probe.cards', 'probe.host', 'probe.m6', 'probe.m8', 'probe.stats'])
  const m6 = hellos.find(post => post.body.event === 'probe.m6').body
  assert.deepEqual([m6.badgeSlot, m6.appLive, m6.liveStatus, m6.connected, m6.via], ['registered', 'started', 'offline', false, 'location'], '角标槽位注册成功；这里没有 WebSocket，连接如实报未连接')
  const m8 = hellos.find(post => post.body.event === 'probe.m8').body
  assert.deepEqual([m8.headerSlot, m8.tabType, m8.tabSlot, m8.settingsSlot, m8.settingsIconSlot, m8.ok], ['registered', 'registered', 'registered', 'registered', 'registered', true])
  assert.equal(m8.sidebarRight, null, '这里的宿主没有 sidebarRight：如实报缺，顶栏按钮会退到完整看板')
  const host = hellos.find(post => post.body.event === 'probe.host').body
  assert.equal(host.bound, true)
  assert.deepEqual(host.uiWorkspace, { openSession: 'function', startSession: 'undefined', openWorkspace: 'undefined', connectWorkspace: 'undefined' })
  assert.deepEqual(host.layout, { selectPanel: 'function', beginNavigation: 'undefined' })
  assert.equal(host.sessions, null)
  assert.equal(host.workspaces, null)
  assert.deepEqual(host.sidebarRightTabs, { register: 'function', get: 'undefined' })
  assert.deepEqual(host.capabilities, { openSession: true, startSession: false, selectPanel: true, workspaces: false, refreshSessions: false, clipboard: false })
  assert.deepEqual(hostCalls, [], '探测不创建会话、不切换面板')
  assert.deepEqual(body.slots, ['sidebar.panellist', 'main'])
  assert.equal(body.reactVersion, '0.0.0-stub')
  assert.equal(body.clientVersion, pkg.version)
  assert.ok(Array.isArray(body.ctxKeys))
  assert.equal(body.hasLayout, true)
  assert.equal(body.hasUiWorkspace, true)
  assert.equal(body.hasSessions, false)

  for (const dispose of disposers) dispose()
  assert.equal(seen.styles.length, 0, '清理后样式节点应被移除')
  assert.equal(tabTypes.length, 0, '插件卸载时页签类型随之注销')
  assert.deepEqual(seen.cleared, [1], '插件卸载时应用级连接随之停止，不留定时器')

  assert.doesNotThrow(() => mod.apply({ effect () { throw new Error('boom') } }))
  assert.doesNotThrow(() => mod.apply({ effect: callback => callback(), locale: null, slots: { inject () { throw new Error('boom') } } }))
  assert.equal(seen.styles.length, 0, '注册失败时已注入的样式应被撤销')
  // 宿主没有角标槽位（注入时抛错）：入口与看板照常注册，只是没有角标
  const partial = []
  assert.doesNotThrow(() => mod.apply({
    get: () => undefined,
    effect: callback => callback(),
    locale: null,
    slots: {
      inject (key, callback) { if (key === 'sidebar.panellist.trailing') throw new Error('no such slot'); callback(); return () => {} },
      register (options) { partial.push(options.name); return () => {} }
    }
  }))
  assert.deepEqual(partial, ['main', 'sidebar.panellist', 'sidebar.right.pane.tab', 'conversation.session.header.utilities', 'settings.section', 'settings.section.icon'])
})

test('槽位各自独立：任何一个新槽位（或页签类型）注册抛错时，其余槽位与看板入口照常注册', { skip }, () => {
  const ALL = ['main', 'sidebar.panellist', 'sidebar.panellist.trailing', 'sidebar.right.pane.tab', 'conversation.session.header.utilities', 'settings.section', 'settings.section.icon']
  const { seen } = loadBundle()
  const react = { version: '0.0.0-stub', Component: class {}, Fragment: 'fragment', memo: component => component, useState () {}, useEffect () {}, useMemo () {}, useSyncExternalStore () {} }
  const jsxRuntime = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'fragment' }
  const mod = seen.registered.factory(id => (id === 'react' ? react : jsxRuntime))
  /** 跑一遍 apply：broken 里的槽位按 mode 出错（inject 抛错 / register 抛错 / 宿主根本没有这个槽位，回调不来） */
  const run = ({ broken = [], mode = 'inject', tabs = 'ok', useInject = false } = {}) => {
    const registered = []
    const tabTypes = []
    const service = tabs === 'none' ? undefined : { register: definition => { if (tabs === 'throw') throw new Error('kind is already registered'); tabTypes.push(definition.kind); return () => {} } }
    const ctx = {
      get: name => (name === 'sidebarRightTabs' ? service : undefined),
      effect: callback => callback(),
      locale: null,
      slots: {
        inject (key, callback) {
          if (broken.includes(key)) {
            if (mode === 'inject') throw new Error(`no such slot: ${key}`)
            if (mode === 'absent') return () => {}
          }
          callback()
          return () => {}
        },
        register (options) {
          if (broken.includes(options.name) && mode === 'register') throw new Error(`register failed: ${options.name}`)
          registered.push(options.name)
          return () => {}
        }
      }
    }
    // 真实宿主有 ctx.inject：服务到位才回调，回调拿到的是带 effect 的子作用域
    if (useInject) ctx.inject = (names, callback) => { if (service) callback({ get: ctx.get, effect: ctx.effect }) }
    assert.doesNotThrow(() => mod.apply(ctx))
    return { registered, tabTypes }
  }

  assert.deepEqual(run().registered, ALL)
  assert.deepEqual(run().tabTypes, ['magic-cards'])
  for (const slot of ALL.slice(2)) {
    for (const mode of ['inject', 'register', 'absent']) {
      const { registered, tabTypes } = run({ broken: [slot], mode })
      assert.deepEqual(registered, ALL.filter(name => name !== slot), `${slot} ${mode} 出错：只少它自己`)
      assert.deepEqual(tabTypes, ['magic-cards'])
    }
  }
  // 四个新槽位全坏：看板入口、主区页面与角标一个不少
  for (const mode of ['inject', 'register', 'absent']) {
    assert.deepEqual(run({ broken: ALL.slice(3), mode }).registered, ALL.slice(0, 3))
  }
  // 页签类型登记不上（宿主没有这个服务、或登记时抛错）：其余照常，正文的槽位注册也不受牵连
  for (const tabs of ['none', 'throw']) {
    const { registered, tabTypes } = run({ tabs })
    assert.deepEqual(registered, ALL)
    assert.deepEqual(tabTypes, [])
  }
  // 有 ctx.inject 的宿主：服务在就登记，不在就一直等着，都不影响别的
  assert.deepEqual(run({ useInject: true }).tabTypes, ['magic-cards'])
  assert.deepEqual(run({ useInject: true, tabs: 'throw' }).registered, ALL)
  assert.deepEqual(run({ useInject: true, tabs: 'none' }), { registered: ALL, tabTypes: [] })
})

/** 用桩环境把产物的工厂与 apply 跑一遍，返回这期间发出的全部请求 */
async function applyOnce (health) {
  const { seen } = loadBundle({ health })
  const react = { version: '0.0.0-stub', Component: class {}, Fragment: 'fragment', memo: component => component, useState () {}, useEffect () {}, useMemo () {}, useSyncExternalStore () {} }
  const jsxRuntime = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: 'fragment' }
  const mod = seen.registered.factory(id => (id === 'react' ? react : jsxRuntime))
  const registered = []
  mod.apply({
    get: () => undefined,
    effect: callback => callback(),
    locale: null,
    slots: { inject (key, callback) { callback(); return () => {} }, register (options) { registered.push(options.name); return () => {} } }
  })
  await new Promise(resolve => setTimeout(resolve, 20))
  return { posts: seen.posts, registered }
}

test('诊断开关：宿主没开（字段缺失、为假、不是布尔）时，产物加载后不做任何探测与上报', { skip }, async () => {
  for (const health of [{ ok: true }, { ok: true, diagnostics: false }, { ok: true, diagnostics: 'true' }, { ok: true, diagnostics: 1 }, null]) {
    const { posts, registered } = await applyOnce(health)
    assert.deepEqual(registered, ['main', 'sidebar.panellist', 'sidebar.panellist.trailing', 'sidebar.right.pane.tab', 'conversation.session.header.utilities', 'settings.section', 'settings.section.icon'], '功能照常注册')
    assert.deepEqual(posts.map(post => `${post.method} ${post.url}`).sort(), ['GET /api/dsh-magic-cards/health', 'GET /api/dsh-magic-cards/notifications'], `diagnostics=${JSON.stringify(health?.diagnostics)}：只读一次开关，外加角标要的通知列表`)
    assert.equal(posts.some(post => /\/dev\//.test(post.url)), false, '没有 dev/client-hello 与 dev/selftest')
  }
  const on = await applyOnce({ ok: true, diagnostics: true })
  assert.ok(on.posts.some(post => post.url === '/api/dsh-magic-cards/dev/client-hello'))
  assert.ok(on.posts.some(post => post.url === '/api/dsh-magic-cards/dev/selftest'))
})
