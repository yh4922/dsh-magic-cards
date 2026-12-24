/*
 * @Description: 建卡 skill 的加载与注册：读取随包附带的 SKILL.md 与参考资料，注册进宿主的技能目录，并给 AI 工具提供按主题取参考文本的入口
 * @Author: Yohann
 * @Date: 2026-12-24 18:40:00
 * @FilePath: /src/host/skill.js
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const SKILL_NAME = 'magic-cards'
/** 参考资料的主题，同时是 references/ 下的文件名 */
export const REFERENCE_TOPICS = Object.freeze(['card', 'widgets', 'sources', 'examples'])

const SKILL_DIR = fileURLToPath(new URL('./skill/', import.meta.url))
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/

/** 参考文本读一次就缓存：内容随包发布，运行期间不会变；热加载会换掉整个模块 */
const cache = new Map()

/**
 * skill 目录的绝对路径（SKILL.md 与 references/ 所在处）
 * @returns {string}
 */
export function skillDir () {
  return SKILL_DIR
}

/**
 * 拆出 SKILL.md 开头的元信息。只认「键: 值」这一种单行写法，够用且不必引入 YAML 解析
 * @param {string} text
 * @returns {{ meta: Record<string, string>, body: string }}
 */
export function parseSkillFile (text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '')
  const match = FRONTMATTER_RE.exec(source)
  if (!match) return { meta: {}, body: source.trim() }
  const meta = {}
  for (const line of match[1].split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at <= 0) continue
    meta[line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return { meta, body: source.slice(match[0].length).trim() }
}

/**
 * 读取 skill 定义
 * @returns {{ name: string, description: string, content: string, dir: string }}
 * @throws 文件缺失或元信息不完整时抛错，由调用方降级
 */
export function loadSkill () {
  const { meta, body } = parseSkillFile(fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8'))
  if (meta.name !== SKILL_NAME) throw new Error(`SKILL.md 的 name 必须是 ${SKILL_NAME}`)
  if (!meta.description) throw new Error('SKILL.md 缺少 description')
  if (!body) throw new Error('SKILL.md 没有正文')
  return { name: meta.name, description: meta.description, content: body, dir: SKILL_DIR }
}

/**
 * 按主题读取参考文本
 * @param {string} topic REFERENCE_TOPICS 之一
 * @returns {string}
 * @throws 主题不存在或文件读不到时抛错
 */
export function readReference (topic) {
  if (!REFERENCE_TOPICS.includes(topic)) throw new Error(`没有这个主题：${String(topic)}，可用：${REFERENCE_TOPICS.join('、')}`)
  if (!cache.has(topic)) cache.set(topic, fs.readFileSync(path.join(SKILL_DIR, 'references', `${topic}.md`), 'utf8').replace(/^\uFEFF/, '').trim())
  return cache.get(topic)
}

/**
 * 把 skill 注册进宿主的技能目录。注册在插件自己的上下文上，所以所有会话的技能目录里都能看到它。
 * @param {any} ctx 能取到 skills 服务的上下文
 * @param {{ devlog?: { write: Function } }} [deps]
 * @returns {{ ok: boolean, reason?: string, dispose: () => void }} 不抛错；失败原因放在 reason 里并记入 dev.log
 */
export function registerSkill (ctx, { devlog } = {}) {
  const failed = reason => {
    try { devlog?.write('skill.unavailable', { reason }) } catch {}
    return { ok: false, reason, dispose: () => {} }
  }
  let skills
  try { skills = ctx.get?.('skills') } catch {}
  if (!skills || typeof skills.register !== 'function') return failed('宿主未提供 skills 服务')
  try {
    const skill = loadSkill()
    const off = skills.register({
      name: skill.name,
      description: skill.description,
      content: skill.content,
      source: 'runtime',
      // 模型能自己决定加载，用户也能用 /magic-cards 直接点名
      invocation: { modelInvocable: true, userInvocable: true },
      // 正文里的参考资料都能用工具取到；给出目录是为了能直接读文件的 Agent 少绕一步
      resourceBase: { kind: 'directory', path: skill.dir }
    })
    try { devlog?.write('skill.registered', { name: skill.name, chars: skill.content.length }) } catch {}
    return { ok: true, dispose: () => { try { if (typeof off === 'function') off() } catch {} } }
  } catch (err) {
    return failed(err?.message || String(err))
  }
}
