/*
 * @Description: 客户端构建脚本：用 esbuild 把 src/client 打成单个 lib/client.js（DSH 模块加载器格式），支持 --watch
 * @Author: Yohann
 * @Date: 2026-12-24 15:10:00
 * @FilePath: /scripts/build.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const outfile = path.join(root, 'lib', 'client.js')
const watch = process.argv.includes('--watch')

// 产物外壳：宿主要求以 window.__ModuleLoader__.load({ id, factory(require) {...} }) 注册惰性工厂，
// id 必须等于包名；esbuild 以 CJS 输出，external 的 require() 直接落到工厂参数 require 上。
const HEAD = `window.__ModuleLoader__.load({\n  id: ${JSON.stringify(pkg.name)},\n  factory(require) {\n'use strict'\nconst module = { exports: {} }\nconst exports = module.exports\n`
const TAIL = '\nreturn module.exports\n  }\n})\n'

// React 由宿主模块表提供，绝不能打进产物
const EXTERNAL = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']
const FORBIDDEN = ['react.production', 'react.development', '__SECRET_INTERNALS', '__CLIENT_INTERNALS', 'react-jsx-runtime.production']
const MAX_BYTES = 200 * 1024

/**
 * 校验产物形态：外壳、模块 id、未混入 React 源码、体积上限
 * @returns {{ bytes: number }}
 */
function verifyOutput () {
  const code = fs.readFileSync(outfile, 'utf8')
  const bytes = Buffer.byteLength(code)
  const problems = []
  if (!code.startsWith('window.__ModuleLoader__.load(')) problems.push('产物没有以 window.__ModuleLoader__.load( 开头')
  if (!code.includes(`id: ${JSON.stringify(pkg.name)}`)) problems.push('产物中的模块 id 不等于包名')
  for (const word of FORBIDDEN) if (code.includes(word)) problems.push(`产物中出现了 React 源码特征：${word}`)
  if (bytes > MAX_BYTES) problems.push(`产物体积 ${bytes} 字节超过上限 ${MAX_BYTES}`)
  if (problems.length) throw new Error(problems.join('；'))
  return { bytes }
}

/** 每次构建结束后校验并打印结果的 esbuild 插件 */
const reportPlugin = {
  name: 'mcx-report',
  setup (build) {
    build.onEnd(result => {
      if (result.errors.length) return
      try {
        const { bytes } = verifyOutput()
        console.log(`[build] lib/client.js ${bytes} bytes (${(bytes / 1024).toFixed(1)} KB)`)
      } catch (err) {
        console.error(`[build] 产物校验失败：${err.message}`)
        if (!watch) process.exitCode = 1
      }
    })
  }
}

/** @type {import('esbuild').BuildOptions} */
const options = {
  absWorkingDir: root,
  entryPoints: ['src/client/index.jsx'],
  outfile,
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: EXTERNAL,
  loader: { '.css': 'text' },
  define: {
    __MCX_VERSION__: JSON.stringify(pkg.version),
    'process.env.NODE_ENV': '"production"'
  },
  banner: { js: HEAD },
  footer: { js: TAIL },
  charset: 'utf8',
  legalComments: 'none',
  logLevel: 'info',
  plugins: [reportPlugin]
}

if (watch) {
  const context = await esbuild.context(options)
  await context.watch()
  console.log('[build] watching src/client …')
} else {
  await esbuild.build(options)
}
