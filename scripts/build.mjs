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
// lib/client.js 一变就会被正在运行的 DSH 热加载。--out=路径 把产物打到别处，
// 先用 MCX_BUNDLE_FILE 跑一遍产物契约测试，确认无误再覆盖正式产物
const outArg = process.argv.find(arg => arg.startsWith('--out='))
const outfile = outArg ? path.resolve(root, outArg.slice('--out='.length)) : path.join(root, 'lib', 'client.js')
const watch = process.argv.includes('--watch')

// 产物外壳：宿主要求以 window.__ModuleLoader__.load({ id, factory(require) {...} }) 注册惰性工厂，
// id 必须等于包名；esbuild 以 CJS 输出，external 的 require() 直接落到工厂参数 require 上。
const HEAD = `window.__ModuleLoader__.load({\n  id: ${JSON.stringify(pkg.name)},\n  factory(require) {\n'use strict'\nconst module = { exports: {} }\nconst exports = module.exports\n`
const TAIL = '\nreturn module.exports\n  }\n})\n'

// React 由宿主模块表提供，绝不能打进产物
const EXTERNAL = ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client']
const FORBIDDEN = ['react.production', 'react.development', '__SECRET_INTERNALS', '__CLIENT_INTERNALS', 'react-jsx-runtime.production']
// 看板交互、AI 建卡、动作与告警（通知中心、授权、规则与动作的编辑表单、中英文案）接入后产物约 330KB，
// 沙箱视图、相册与项目关联之后约 375KB，再加上会话右侧栏面板与插件设置分区约 435KB，
// 组件级点击、卡片弹窗与沙箱点击通道之后约 506KB；上限留出一点余量。
// 产物从本机宿主加载，不走公网，体积主要影响解析时间；真要是把 React 之类打了进来，会远超这个数
const MAX_BYTES = 560 * 1024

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
        console.log(`[build] ${path.relative(root, outfile)} ${bytes} bytes (${(bytes / 1024).toFixed(1)} KB)`)
      } catch (err) {
        console.error(`[build] 产物校验失败：${err.message}`)
        if (!watch) process.exitCode = 1
      }
    })
  }
}

/**
 * 样式以文本形式内联进产物，esbuild 不会顺带压缩文本，这里先按 CSS 压一遍（去注释与空白），
 * 三十多 KB 的样式能省下将近三分之一
 */
const cssTextPlugin = {
  name: 'mcx-css-text',
  setup (build) {
    build.onLoad({ filter: /\.css$/ }, async args => {
      const source = await fs.promises.readFile(args.path, 'utf8')
      const { code } = await esbuild.transform(source, { loader: 'css', minify: true, charset: 'utf8', sourcefile: args.path })
      return { contents: code.trim(), loader: 'text' }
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
  // 只压空白与语法，不改标识符：宿主控制台里的报错堆栈还能对上源码里的函数名
  minifyWhitespace: true,
  minifySyntax: true,
  define: {
    __MCX_VERSION__: JSON.stringify(pkg.version),
    'process.env.NODE_ENV': '"production"'
  },
  banner: { js: HEAD },
  footer: { js: TAIL },
  charset: 'utf8',
  legalComments: 'none',
  logLevel: 'info',
  plugins: [cssTextPlugin, reportPlugin]
}

if (watch) {
  const context = await esbuild.context(options)
  await context.watch()
  console.log('[build] watching src/client …')
} else {
  await esbuild.build(options)
}
