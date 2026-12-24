/*
 * @Description: 相册图片的读取：只为已授权的 images 模式数据源提供目录下的直接子文件，逐项核对文件名、扩展名、真实路径与大小
 * @Author: Yohann
 * @Date: 2026-12-24 20:20:00
 * @FilePath: /src/host/files.js
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { expandParams } from '../shared/template.js'
import { isPlainObject } from '../shared/util.js'
import { IMAGE_MAX_BYTES, imageTypeOf, resolveFile } from './sources/file.js'

const NAME_MAX = 255
// Windows 的设备名：不论带什么扩展名，打开它们都不是在读文件
const DEVICE_RE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i

/**
 * 文件名是否可以作为「目录下的直接子文件」。
 * 拒绝：路径分隔符、.. 与 .、冒号（盘符与备用数据流）、控制字符与通配符、首尾空格与结尾的点（Windows 会悄悄去掉）、设备名、白名单之外的扩展名
 * @param {unknown} name 已解码的文件名
 * @returns {boolean}
 */
export function isSafeImageName (name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > NAME_MAX) return false
  if (name === '.' || name === '..') return false
  // eslint-disable-next-line no-control-regex
  if (/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name)) return false
  if (name !== name.trim() || name.endsWith('.')) return false
  if (DEVICE_RE.test(name.split('.')[0].trim())) return false
  return imageTypeOf(name) !== null
}

/** 路径比较用的归一：Windows 上不分大小写 */
const fold = value => (process.platform === 'win32' ? value.toLowerCase() : value)

/**
 * 找到一张可以提供的相册图片。任何一步对不上都返回 null（接口一律回 404，不透露是哪一步没过）
 * @param {{ card: any, sourceId: unknown, name: unknown, authz?: { isAllowed: (card: unknown, item: object) => boolean } }} input
 * @returns {Promise<{ file: string, size: number, contentType: string } | null>}
 */
export async function findCardImage ({ card, sourceId, name, authz }) {
  try {
    if (!isPlainObject(card) || typeof sourceId !== 'string' || !isSafeImageName(name)) return null
    const source = (Array.isArray(card.sources) ? card.sources : []).find(item => isPlainObject(item) && item.id === sourceId)
    if (!source || source.type !== 'file' || !isPlainObject(source.config)) return null
    // 与授权指纹、调度器执行用的是同一个函数：只展开参数（目录可以写成 {{params.dir}}），其余引用保持字面。
    // 换一种渲染（比如把数据引用变成空串）的话，这里读的目录就不是用户授权时看到的那一个了。
    // 路径里还留着引用的由 resolveFile 拒绝
    const config = expandParams(source.config, isPlainObject(card.params?.values) ? card.params.values : {})
    if (!isPlainObject(config) || config.mode !== 'images') return null
    if (authz?.isAllowed(card, { kind: 'file', where: `sources.${sourceId}` }) !== true) return null
    const dir = resolveFile(config.path)
    const full = path.join(dir, name)
    if (fold(path.dirname(full)) !== fold(dir) || path.basename(full) !== name) return null
    // lstat 不跟随符号链接：链接指向目录外的文件也不提供
    const stat = await fsp.lstat(full)
    if (!stat.isFile() || stat.size > IMAGE_MAX_BYTES) return null
    // 目录本身可能经由链接到达，解析真实路径后再确认文件确实还在这个目录里
    const realDir = await fsp.realpath(dir)
    const realFile = await fsp.realpath(full)
    if (fold(path.dirname(realFile)) !== fold(realDir)) return null
    const contentType = imageTypeOf(realFile)
    if (!contentType) return null
    return { file: realFile, size: stat.size, contentType }
  } catch {
    return null
  }
}

/**
 * 把图片流式写进响应。nosniff 让浏览器只按声明的类型解释内容；private 缓存五分钟，相册轮播时不必每次都读盘
 * @param {import('node:http').ServerResponse} res
 * @param {{ file: string, size: number, contentType: string }} image
 * @param {{ head?: boolean }} [options] head 为 true 时只写响应头
 * @returns {Promise<void>}
 */
export async function sendImage (res, image, { head = false } = {}) {
  res.writeHead(200, {
    'content-type': image.contentType,
    'content-length': String(image.size),
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, max-age=300'
  })
  if (head || image.size === 0) {
    res.end()
    return
  }
  try {
    // 只读核对过的那么多字节：文件在核对之后又变大，也不会超出声明的长度
    await pipeline(fs.createReadStream(image.file, { start: 0, end: image.size - 1 }), res)
  } catch {
    // 响应头已经发出，读到一半出错只能断开连接
    try { res.destroy?.() } catch {}
  }
}
