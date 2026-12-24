/*
 * @Description: 数据目录计算：$DSH_HOME/dsh-magic-cards/（DSH_HOME 缺省 ~/.dsh），并提供确保目录存在的函数
 * @Author: Yohann
 * @Date: 2026-12-24 15:00:00
 * @FilePath: /src/host/paths.js
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DATA_DIR_NAME = 'dsh-magic-cards'

/**
 * 解析 DSH 主目录：优先环境变量 DSH_HOME，缺省为 ~/.dsh
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveDshHome (env = process.env) {
  const raw = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return raw ? path.resolve(raw) : path.join(os.homedir(), '.dsh')
}

/**
 * 计算插件用到的全部路径（只计算，不创建）
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ home: string, dataDir: string, logsDir: string, devLogFile: string, cardsFile: string, historyFile: string, workspaceDir: string }}
 *   workspaceDir 是建卡 / 改卡会话的专用工作目录，发起会话时才创建
 */
export function resolvePaths (env = process.env) {
  const home = resolveDshHome(env)
  const dataDir = path.join(home, DATA_DIR_NAME)
  const logsDir = path.join(dataDir, 'logs')
  return {
    home,
    dataDir,
    logsDir,
    devLogFile: path.join(logsDir, 'dev.log'),
    cardsFile: path.join(dataDir, 'cards.json'),
    historyFile: path.join(dataDir, 'history.json'),
    workspaceDir: path.join(dataDir, 'workspace')
  }
}

/**
 * 确保目录存在（递归创建）
 * @param {string} dir
 * @returns {string} 传入的目录
 */
export function ensureDir (dir) {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * 确保数据目录及其子目录存在
 * @param {Record<string, string | undefined>} [env]
 * @returns {ReturnType<typeof resolvePaths>}
 */
export function ensureDataDirs (env = process.env) {
  const paths = resolvePaths(env)
  ensureDir(paths.dataDir)
  ensureDir(paths.logsDir)
  return paths
}
