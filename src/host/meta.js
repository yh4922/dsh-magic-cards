/*
 * @Description: 插件元信息：包名、条目 id、接口前缀，以及从 package.json 读取版本号
 * @Author: Yohann
 * @Date: 2026-12-24 15:00:00
 * @FilePath: /src/host/meta.js
 */
import fs from 'node:fs'

export const PKG_NAME = '@yh4922/dsh-magic-cards'
export const ENTRY_ID = 'magic-cards'
export const API_BASE = '/api/dsh-magic-cards'

let cachedVersion

/**
 * 读取本插件 package.json 中的版本号，读取失败时返回 '0.0.0'
 * @returns {string}
 */
export function readPackageVersion () {
  if (cachedVersion) return cachedVersion
  try {
    const raw = fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
    cachedVersion = String(JSON.parse(raw).version || '0.0.0')
  } catch {
    cachedVersion = '0.0.0'
  }
  return cachedVersion
}
