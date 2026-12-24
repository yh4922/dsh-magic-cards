/*
 * @Description: 明文密钥检查：AI 提交的卡片规格里，请求头、地址、请求体、命令中疑似密钥的字面量一律拦下，并核对 {{secret.键}} 引用与密钥参数的声明是否对得上
 * @Author: Yohann
 * @Date: 2026-12-24 18:40:00
 * @FilePath: /src/host/secretlint.js
 */
import { collectRefs } from '../shared/template.js'
import { isPlainObject } from '../shared/util.js'

const SECRET_REF_RE = /\{\{\s*secret\.[^{}\s]+\s*\}\}/
const HAS_SECRET_REF = value => typeof value === 'string' && SECRET_REF_RE.test(value)

// 名字以这些词结尾的字段按密钥对待（authorization、x-api-key、access_token、appSecret…）
const SECRET_WORD_RE = /(^|_)(token|secret|password|passwd|pwd|cookie|credential|credentials|authorization|signature)$/
const SECRET_KEY_RE = /(^|_)(api|access|private|secret|app|sign|signing)_?key$/

// 地址查询串里常见的密钥参数名（企业微信机器人等）。这些词也常有别的含义，所以只在取值够长时才算
const QUERY_SECRET_NAMES = ['key', 'sig', 'sign']
const QUERY_SECRET_MIN_LEN = 16

// 把密钥放在路径里的 Webhook 服务：整条地址都当密钥对待
const PATH_SECRET_HOSTS = [
  /(^|\.)hooks\.slack\.com$/,
  /(^|\.)discord(app)?\.com$/,
  /(^|\.)open\.feishu\.cn$/,
  /(^|\.)open\.larksuite\.com$/,
  /(^|\.)api\.telegram\.org$/
]
const PATH_SECRET_PATHS = [/^\/services\//, /^\/api\/webhooks\//, /\/bot\/v2\/hook\//, /^\/bot[^/]+\//]

// 不看字段名、只看内容就能认出来的密钥形态
const VALUE_PATTERNS = [
  // 要求带数字：正文里的 "Basic information…" 这类普通英文不该被当成令牌
  [/\b(Bearer|Basic)\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{12,}/i, '认证头里的令牌'],
  [/\bsk-[A-Za-z0-9_-]{16,}/, 'sk- 开头的接口密钥'],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/, 'GitHub 令牌'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/, 'GitHub 令牌'],
  [/\bglpat-[A-Za-z0-9_-]{16,}/, 'GitLab 令牌'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'Slack 令牌'],
  [/\bAKIA[0-9A-Z]{16}\b/, '云服务访问密钥'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/, 'JWT 令牌']
]

const ADVICE = '请在 params.schema 里声明一个 type 为 secret 的参数，并在这里用 {{secret.参数键}} 引用，真实值由用户在卡片设置里填写'

/**
 * 字段名是否像密钥。驼峰与连字符先统一成下划线小写再判断
 * @param {unknown} name
 * @returns {boolean}
 */
export function isSecretName (name) {
  if (typeof name !== 'string' || name === '') return false
  const key = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toLowerCase().replace(/^_+|_+$/g, '')
  return SECRET_WORD_RE.test(key) || SECRET_KEY_RE.test(key)
}

/**
 * 字符串内容里是否有一眼能认出的密钥，有则返回它的中文名称
 * @param {string} text
 * @returns {string | null}
 */
function secretPattern (text) {
  for (const [pattern, label] of VALUE_PATTERNS) {
    if (pattern.test(text)) return label
  }
  return null
}

/**
 * 检查一个地址：账号密码、查询串里的密钥参数、把密钥放在路径里的 Webhook
 * @param {unknown} value
 * @param {string} path
 * @param {(path: string, message: string) => void} add
 */
function checkUrl (value, path, add) {
  if (typeof value !== 'string' || value.trim() === '') return
  const label = secretPattern(value)
  if (label) return add(path, `地址里出现了明文的${label}。${ADVICE}`)
  // 模板占位符会让地址解析失败，先换成普通字符；密钥引用所在的位置不算明文
  const probe = value.replace(/\{\{\s*secret\.[^{}\s]+\s*\}\}/g, 'SECRETREF').replace(/\{\{[^{}]*\}\}/g, 'TPL')
  let url
  try { url = new URL(probe) } catch { return }
  if (url.password !== '' && !url.password.includes('SECRETREF')) {
    return add(path, `地址里带了明文密码（用户名:密码@主机）。${ADVICE}`)
  }
  for (const [name, text] of url.searchParams) {
    if (text === '' || text.includes('SECRETREF')) continue
    const loose = QUERY_SECRET_NAMES.includes(name.toLowerCase()) && text.length >= QUERY_SECRET_MIN_LEN
    if (isSecretName(name) || loose) {
      return add(path, `地址参数 ${name} 看起来是密钥，不能写明文。${ADVICE}`)
    }
  }
  const pathSecret = PATH_SECRET_HOSTS.some(re => re.test(url.hostname)) && PATH_SECRET_PATHS.some(re => re.test(url.pathname))
  if (pathSecret && !probe.includes('SECRETREF')) {
    add(path, `这类 Webhook 地址本身包含密钥，不能把完整地址写进规格。${ADVICE}（可以把整条地址做成一个密钥参数）`)
  }
}

/**
 * 检查请求头：名字像密钥的头必须引用密钥参数
 * @param {unknown} headers
 * @param {string} path
 * @param {(path: string, message: string) => void} add
 */
function checkHeaders (headers, path, add) {
  if (!isPlainObject(headers)) return
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== 'string' || value.trim() === '' || HAS_SECRET_REF(value)) continue
    if (isSecretName(name)) add(`${path}.${name}`, `请求头 ${name} 是密钥，不能写明文，也不能引用普通参数。${ADVICE}`)
    else if (secretPattern(value)) add(`${path}.${name}`, `请求头 ${name} 的值看起来是${secretPattern(value)}。${ADVICE}`)
  }
}

/**
 * 检查请求体：对象里名字像密钥的字段、以及任何位置上一眼能认出的密钥
 * @param {unknown} body
 * @param {string} path
 * @param {(path: string, message: string) => void} add
 * @param {number} [depth]
 */
function checkBody (body, path, add, depth = 0) {
  if (depth > 6) return
  if (typeof body === 'string') {
    if (!HAS_SECRET_REF(body) && secretPattern(body)) add(path, `请求体里出现了明文的${secretPattern(body)}。${ADVICE}`)
    return
  }
  if (Array.isArray(body)) {
    body.forEach((item, index) => checkBody(item, `${path}.${index}`, add, depth + 1))
    return
  }
  if (!isPlainObject(body)) return
  for (const [name, value] of Object.entries(body)) {
    if (typeof value === 'string' && value.trim() !== '' && !HAS_SECRET_REF(value) && isSecretName(name)) {
      add(`${path}.${name}`, `请求体字段 ${name} 看起来是密钥，不能写明文。${ADVICE}`)
    } else {
      checkBody(value, `${path}.${name}`, add, depth + 1)
    }
  }
}

/**
 * 检查命令行：只认内容上一眼能看出的密钥，字段名在这里没有意义
 * @param {unknown} command
 * @param {string} path
 * @param {(path: string, message: string) => void} add
 */
function checkCommand (command, path, add) {
  if (typeof command !== 'string') return
  const label = secretPattern(command)
  if (label) add(path, `命令里出现了明文的${label}。命令不支持密钥引用，请改成从环境变量或本机配置文件读取`)
}

/**
 * 检查一处会向外发请求或执行命令的配置（数据源的 config，或一个动作）
 * @param {unknown} target
 * @param {string} path
 * @param {(path: string, message: string) => void} add
 */
function checkTarget (target, path, add) {
  if (!isPlainObject(target)) return
  checkUrl(target.url, `${path}.url`, add)
  checkHeaders(target.headers, `${path}.headers`, add)
  checkBody(target.body, `${path}.body`, add)
  checkCommand(target.command, `${path}.command`, add)
}

/**
 * 找出规格里疑似明文密钥的位置，并核对密钥引用与密钥参数的声明。
 * 只看会外发或执行的位置（数据源配置、动作），不看 static 数据源的内容和视图里的文字，避免把便签正文误判成密钥。
 * 对不完整、类型不对的规格也不抛错：结构问题留给 validateCard 报。
 * @param {unknown} card 卡片规格（未归一化也可以）
 * @returns {Array<{ path: string, message: string }>} 空数组表示没有问题
 */
export function findSecretIssues (card) {
  const errors = []
  if (!isPlainObject(card)) return errors
  const add = (path, message) => errors.push({ path, message })

  const schema = isPlainObject(card.params) && Array.isArray(card.params.schema) ? card.params.schema : []
  const secretKeys = new Set()
  schema.forEach((item, index) => {
    if (!isPlainObject(item) || typeof item.key !== 'string') return
    if (item.type === 'secret') secretKeys.add(item.key.trim())
    else if (isSecretName(item.key)) add(`params.schema.${index}.type`, `参数 ${item.key} 看起来是密钥，type 必须是 secret（值不进规格，由用户在卡片设置里填写）`)
  })

  const sources = Array.isArray(card.sources) ? card.sources : []
  sources.forEach((source, index) => {
    if (!isPlainObject(source) || source.type === 'static') return
    checkTarget(source.config, `sources.${index}.config`, add)
  })
  checkTarget(card.onClick, 'onClick', add)
  const rules = Array.isArray(card.rules) ? card.rules : []
  rules.forEach((rule, index) => {
    if (!isPlainObject(rule) || !Array.isArray(rule.actions)) return
    rule.actions.forEach((action, i) => checkTarget(action, `rules.${index}.actions.${i}`, add))
  })
  // 按钮组件上的动作同样在宿主端执行，按动作检查；它是视图里唯一允许出现密钥引用的地方
  const children = isPlainObject(card.view) && Array.isArray(card.view.children) ? card.view.children : []
  const buttonActions = []
  children.forEach((child, index) => {
    if (!isPlainObject(child) || child.type !== 'button' || !isPlainObject(child.action)) return
    buttonActions.push(child.action)
    checkTarget(child.action, `view.children.${index}.action`, add)
  })

  // 引用了没声明的密钥：用户在设置里找不到地方填，卡片永远取不到数据
  const refs = collectRefs({ sources: card.sources, onClick: card.onClick, rules: card.rules, buttons: buttonActions })
  for (const ref of refs) {
    if (!ref.startsWith('secret.')) continue
    const key = ref.slice('secret.'.length)
    if (!secretKeys.has(key)) add('params.schema', `引用了 {{secret.${key}}}，但 params.schema 里没有 key 为 ${key}、type 为 secret 的参数`)
  }
  // 密钥只在宿主端展开，写进视图只会原样显示成一串花括号
  const shown = isPlainObject(card.view)
    ? { ...card.view, children: children.map(child => (isPlainObject(child) && child.type === 'button' ? { ...child, action: undefined } : child)) }
    : card.view
  if (collectRefs(shown).some(ref => ref === 'secret' || ref.startsWith('secret.'))) {
    add('view', '视图里不能引用 {{secret.…}}：密钥只在宿主端取数时使用，不会也不应该显示在卡片上')
  }
  return errors
}
