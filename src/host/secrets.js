/*
 * @Description: 密钥存取：卡片级（卡片 id + 参数键）与全局（smtp.password）。优先存进 DSH 的 credentials 服务，宿主没有该服务时退回数据目录下的 secrets.json；真实值只在宿主内部使用
 * @Author: Yohann
 * @Date: 2026-12-24 19:05:00
 * @FilePath: /src/host/secrets.js
 */
import fs from 'node:fs'
import { collectRefs } from '../shared/template.js'
import { isPlainObject } from '../shared/util.js'
import { createJsonFile } from './jsonfile.js'

export const SECRETS_VERSION = 1
/** 全局密钥所在的桶。卡片 id 只含字母、数字、下划线、连字符，不会与它相撞 */
export const GLOBAL_BUCKET = '@global'
/** SMTP 密码在全局桶里的键 */
export const SMTP_PASSWORD = 'smtp.password'
/** 单个密钥值的长度上限：够放下私钥、长令牌，又不至于被当成文件存储用 */
export const SECRET_MAX_CHARS = 8192
/** credentials 服务里记录键的 scope 段（`<scope>/<id>`，两段都只能是小写字母、数字、连字符） */
export const CREDENTIAL_SCOPE = 'dsh-magic-cards'
/** 替换掉密钥值后留下的占位文字 */
export const REDACTED = '***'
// 太短的值不做替换：把结果里所有的「1」都换成 *** 只会毁掉数据，而这么短的值本来也算不上密钥
const SCRUB_MIN_CHARS = 4
// 脱敏时最多下探的层数；再深的子树整体换成占位符
const SCRUB_MAX_DEPTH = 32

const SECRET_PREFIX = 'secret.'
const CREDENTIAL_METHODS = ['listRecords', 'readRecord', 'modifyRecord', 'deleteRecord']

/**
 * 一段配置里引用了哪些密钥参数（{{secret.键}} 里的键）
 * @param {unknown} value 任意 JSON 值
 * @returns {string[]} 去重后的键
 */
export function secretRefs (value) {
  const keys = []
  for (const ref of collectRefs(value)) {
    if (!ref.startsWith(SECRET_PREFIX)) continue
    // 密钥值是字符串，只认第一段：{{secret.token.x}} 也算引用了 token
    const key = ref.slice(SECRET_PREFIX.length).split('.')[0]
    if (key && !keys.includes(key)) keys.push(key)
  }
  return keys
}

/**
 * 要从输出里抹掉的字符串：每个密钥的原值，外加它经 URL 编码后的样子（与原值不同时）——
 * 密钥放在查询串里发出去，对方回显的地址、报错里带的地址都是编码过的。Base64 等其他编码不处理。
 * 按长度从长到短排：一个密钥恰好是另一个的前缀时，先换掉短的会把长的切开，露出它的后半截
 * @param {Iterable<string>} [values] 密钥的真实值
 * @returns {string[]}
 */
function needlesOf (values) {
  const needles = new Set()
  for (const value of values ?? []) {
    if (typeof value !== 'string' || value.length < SCRUB_MIN_CHARS) continue
    needles.add(value)
    // 值里有孤立的代理项时无法编码，那种值也不可能以编码的形态出现
    try { needles.add(encodeURIComponent(value)) } catch {}
  }
  return [...needles].sort((a, b) => b.length - a.length)
}

/** 把文本里出现的每个待抹字符串换成占位符（needles 已按从长到短排好） */
function replaceNeedles (text, needles) {
  let out = text
  for (const needle of needles) {
    if (out.includes(needle)) out = out.split(needle).join(REDACTED)
  }
  return out
}

/**
 * 把文本里出现的密钥值换成占位符。用于错误信息、命令输出、Webhook 响应这些会被记录或显示的内容：
 * 接口把请求原样回显、或报错里带着完整地址时，密钥不该跟着出去。
 * 要截短的文本必须先经过这里再截短：先截短的话，跨在截断处的密钥只剩半截，就认不出来了
 * @param {unknown} text
 * @param {Iterable<string>} [values] 密钥的真实值
 * @returns {string}
 */
export function scrubText (text, values) {
  return replaceNeedles(String(text ?? ''), needlesOf(values))
}

/**
 * 对任意 JSON 值里的字符串做 scrubText，对象的键名也一并处理（接口把请求头原样回显成 { "<令牌>": … } 这类形态时，密钥在键上）。
 * 层级超过上限的子树整体换成占位符：看不过来的内容宁可不给，也不能原样放出去。没有可替换的密钥时原样返回，不拷贝
 * @param {unknown} value
 * @param {Iterable<string>} [values]
 * @returns {unknown}
 */
export function scrubDeep (value, values) {
  // 只整理一次：每个字符串、每个键名都要过一遍
  const list = needlesOf(values)
  if (list.length === 0) return value
  const walk = (node, depth) => {
    if (typeof node === 'string') return replaceNeedles(node, list)
    if (node === null || typeof node !== 'object') return node
    if (depth > SCRUB_MAX_DEPTH) return REDACTED
    if (Array.isArray(node)) return node.map(item => walk(item, depth + 1))
    const out = {}
    for (const key of Object.keys(node)) {
      if (key === '__proto__') continue
      // 两个键脱敏后撞名时后一个盖掉前一个：都是占位符，丢一个不可惜
      const name = replaceNeedles(key, list)
      if (name !== '__proto__') out[name] = walk(node[key], depth + 1)
    }
    return out
  }
  return walk(value, 0)
}

/** 桶名对应的 credentials 记录键。卡片 id 里有大写与下划线，不合记录键的写法，所以转成十六进制 */
function recordKey (bucket) {
  const id = bucket === GLOBAL_BUCKET ? 'global' : `card-${Buffer.from(bucket, 'utf8').toString('hex')}`
  return `${CREDENTIAL_SCOPE}/${id}`
}

/** 服务对象是否具备存取记录所需的全部方法 */
const usable = service => Boolean(service) && CREDENTIAL_METHODS.every(name => typeof service[name] === 'function')

/**
 * 创建密钥模块。
 * 内存里保留一份缓存：调度器展开配置是同步的，`has` 也要同步回答页面「已设置 / 未设置」。
 * @param {{ file: string, devlog?: { write: Function } }} options file 为 secrets.json 的绝对路径（文件后端才会用到）
 */
export function createSecrets ({ file, devlog } = {}) {
  if (typeof file !== 'string' || file === '') throw new Error('createSecrets 需要 file')
  const log = (event, data) => { try { devlog?.write(event, data) } catch {} }

  /** @type {Map<string, Map<string, string>>} 桶（卡片 id 或全局）→ 键 → 值 */
  let cache = new Map()
  /** @type {'file' | 'credentials' | 'detached'} */
  let backend = 'file'
  let credentials = null
  let attachToken = null
  // 所有写入与后端切换排成一队：同一条记录的两次写入不会交叉
  let chain = Promise.resolve()
  /** @type {Set<(change: { cardId?: string | null, key?: string, reload?: boolean }) => void>} */
  const listeners = new Set()

  const store = createJsonFile({
    file,
    devlog,
    label: 'secrets',
    // 只有当前用户能读。Windows 上这个权限位不起作用，文件的保护只靠用户目录本身的权限
    mode: 0o600,
    snapshot: () => {
      const buckets = {}
      for (const [bucket, map] of cache) buckets[bucket] = Object.fromEntries(map)
      return { version: SECRETS_VERSION, buckets }
    }
  })

  const bucketOf = cardId => (cardId === null || cardId === undefined ? GLOBAL_BUCKET : String(cardId))

  function emit (change) {
    for (const listener of listeners) {
      try { listener(change) } catch (err) { log('secrets.listener.failed', { message: err?.message || String(err) }) }
    }
  }

  /** 把 { 键: 值 } 对象读成 Map，丢掉不是非空字符串的值 */
  function toMap (values) {
    const map = new Map()
    if (!isPlainObject(values)) return map
    for (const key of Object.keys(values)) {
      if (typeof values[key] === 'string' && values[key] !== '') map.set(key, values[key])
    }
    return map
  }

  /**
   * 从 secrets.json 读入（同步，只在启动时调用）。之后若 credentials 服务就绪，会改用它并把这里的内容迁过去
   * @returns {{ backend: string, buckets: number }}
   */
  function load () {
    cache = new Map()
    const json = store.read()
    if (isPlainObject(json) && json.version === SECRETS_VERSION && isPlainObject(json.buckets)) {
      for (const bucket of Object.keys(json.buckets)) {
        const map = toMap(json.buckets[bucket])
        if (map.size > 0) cache.set(bucket, map)
      }
    }
    return { backend, buckets: cache.size }
  }

  /** 把一个桶的当前内容写到后端。失败时抛错，由调用方回滚缓存 */
  async function persist (bucket) {
    const map = cache.get(bucket)
    if (backend === 'credentials') {
      const key = recordKey(bucket)
      if (!map || map.size === 0) {
        await credentials.deleteRecord(key)
        return
      }
      const payload = { v: SECRETS_VERSION, cardId: bucket === GLOBAL_BUCKET ? null : bucket, values: Object.fromEntries(map) }
      // grant 记录的内容由所有者自己解释，宿主原样保存
      await credentials.modifyRecord(key, async () => ({ kind: 'grant', payload }))
      return
    }
    if (backend === 'detached') throw new Error('凭据服务暂时不可用')
    if (!store.write()) throw new Error('密钥文件写入失败')
  }

  /**
   * 改一个桶并落盘；落盘失败就把缓存改回去，不留下「界面显示已设置、重启后却没了」的状态
   * @param {string} bucket
   * @param {(map: Map<string, string>) => boolean} mutate 返回是否真的改了
   * @returns {Promise<boolean>} 是否有改动
   */
  function change (bucket, mutate) {
    const run = async () => {
      const before = cache.get(bucket)
      const next = new Map(before ?? [])
      if (!mutate(next)) return false
      if (next.size > 0) cache.set(bucket, next)
      else cache.delete(bucket)
      try {
        await persist(bucket)
      } catch (err) {
        if (before) cache.set(bucket, before)
        else cache.delete(bucket)
        // 后端的报错理论上不带值，这里再兜一层，保证值不会经由错误信息出去
        const message = scrubText(err?.message || String(err), [...next.values()])
        log('secrets.write.failed', { backend, message })
        throw new Error(`密钥保存失败：${message}`)
      }
      return true
    }
    const result = chain.then(run)
    chain = result.catch(() => {})
    return result
  }

  /**
   * 是否已设置
   * @param {string | null} cardId null 表示全局密钥
   * @param {string} key
   * @returns {boolean}
   */
  function has (cardId, key) {
    return cache.get(bucketOf(cardId))?.has(key) === true
  }

  /**
   * 取真实值。只给宿主内部展开模板、连接 SMTP 用，绝不能放进任何响应、推送或日志
   * @param {string | null} cardId null 表示全局密钥
   * @param {string} key
   * @returns {string | undefined}
   */
  function get (cardId, key) {
    return cache.get(bucketOf(cardId))?.get(key)
  }

  /**
   * 设置密钥
   * @param {string | null} cardId null 表示全局密钥
   * @param {string} key
   * @param {string} value 非空字符串
   * @returns {Promise<void>}
   */
  async function set (cardId, key, value) {
    if (typeof key !== 'string' || key === '') throw new Error('密钥的键不能为空')
    if (typeof value !== 'string' || value === '') throw new Error('密钥的值必须是非空字符串')
    if (value.length > SECRET_MAX_CHARS) throw new Error(`密钥的值不能超过 ${SECRET_MAX_CHARS} 个字符`)
    const bucket = bucketOf(cardId)
    const changed = await change(bucket, map => {
      if (map.get(key) === value) return false
      map.set(key, value)
      return true
    })
    if (changed) emit({ cardId: bucket === GLOBAL_BUCKET ? null : bucket, key })
  }

  /**
   * 清除密钥；本来就没有时什么都不做
   * @param {string | null} cardId null 表示全局密钥
   * @param {string} key
   * @returns {Promise<boolean>} 是否确实清掉了
   */
  async function remove (cardId, key) {
    const bucket = bucketOf(cardId)
    const changed = await change(bucket, map => map.delete(key))
    if (changed) emit({ cardId: bucket === GLOBAL_BUCKET ? null : bucket, key })
    return changed
  }

  /**
   * 清掉一张卡片的全部密钥（卡片被删除后调用）
   * @param {string} cardId
   * @returns {Promise<boolean>}
   */
  async function removeCard (cardId) {
    if (typeof cardId !== 'string' || cardId === '' || cardId === GLOBAL_BUCKET) return false
    return change(cardId, map => {
      if (map.size === 0) return false
      map.clear()
      return true
    })
  }

  /**
   * 一张卡片各密钥的真实值，只用来从输出里抹掉它们
   * @param {string | null} cardId
   * @returns {string[]}
   */
  function values (cardId) {
    return [...(cache.get(bucketOf(cardId))?.values() ?? [])]
  }

  /**
   * 存有密钥的卡片 id（启动时清理已不存在的卡片用）
   * @returns {string[]}
   */
  function cardIds () {
    return [...cache.keys()].filter(bucket => bucket !== GLOBAL_BUCKET)
  }

  /**
   * 改用 DSH 的 credentials 服务保存。读入其中属于本插件的记录；
   * 只存在于 secrets.json 的条目迁进去，然后删掉那个明文文件。服务用不了时留在文件后端。
   * @param {any} service ctx.get('credentials') 取到的服务
   * @returns {() => void} 服务消失时调用：之后的写入一律失败，直到再次接上（不会把缓存倒回明文文件）
   */
  function attachCredentials (service) {
    if (!usable(service)) {
      log('secrets.backend', { backend, reason: 'credentials 服务缺少记录接口' })
      return () => {}
    }
    const token = {}
    attachToken = token
    chain = chain.then(async () => {
      try {
        const loaded = new Map()
        for (const entry of await service.listRecords()) {
          const key = typeof entry?.key === 'string' ? entry.key : ''
          if (!key.startsWith(`${CREDENTIAL_SCOPE}/`)) continue
          const payload = (await service.readRecord(key))?.payload
          if (!isPlainObject(payload)) continue
          const bucket = payload.cardId === null || payload.cardId === undefined ? GLOBAL_BUCKET : String(payload.cardId)
          // 记录键与内容对不上的不认：键是按桶名算出来的，对不上说明被人手改过
          if (recordKey(bucket) !== key) continue
          const map = toMap(payload.values)
          if (map.size > 0) loaded.set(bucket, map)
        }
        if (attachToken !== token) return
        const migrate = new Set()
        for (const [bucket, map] of cache) {
          for (const [key, value] of map) {
            if (loaded.get(bucket)?.has(key)) continue
            if (!loaded.has(bucket)) loaded.set(bucket, new Map())
            loaded.get(bucket).set(key, value)
            migrate.add(bucket)
          }
        }
        cache = loaded
        credentials = service
        backend = 'credentials'
        for (const bucket of migrate) await persist(bucket)
        // 迁移全部成功才删明文文件；中途失败会走到 catch，文件留着下次再迁
        try { fs.rmSync(file, { force: true }) } catch {}
        log('secrets.backend', { backend, buckets: cache.size, migrated: migrate.size })
        emit({ reload: true })
      } catch (err) {
        if (attachToken === token && backend !== 'credentials') {
          log('secrets.backend', { backend, reason: `credentials 服务读取失败：${err?.message || String(err)}` })
        } else {
          log('secrets.migrate.failed', { message: err?.message || String(err) })
        }
      }
    })
    return () => {
      if (attachToken !== token) return
      attachToken = null
      if (backend !== 'credentials') return
      credentials = null
      backend = 'detached'
      log('secrets.backend', { backend })
    }
  }

  /**
   * 订阅密钥变化：{ cardId, key } 为单个密钥被设置或清除（cardId 为 null 表示全局），{ reload: true } 为整体重新读入
   * @param {(change: { cardId?: string | null, key?: string, reload?: boolean }) => void} listener
   * @returns {() => void}
   */
  function on (listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }

  return {
    file,
    load,
    has,
    get,
    set,
    remove,
    removeCard,
    values,
    cardIds,
    attachCredentials,
    on,
    backend: () => backend,
    /** 关闭本地密钥文件：之后不再往里写（卸载时调用；credentials 后端不受影响） */
    close: () => store.close(),
    /** 等排队中的写入与后端切换都结束（测试与卸载时用） */
    settled: () => chain
  }
}
