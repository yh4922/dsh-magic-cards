/*
 * @Description: 图片组件的地址放行判定（纯函数）：按规格原文把地址分成字面量 / 整值引用 / 混拼，在展开模板的那一处给出可以加载的图片清单，组件只认这份清单
 * @Author: Yohann
 * @Date: 2026-12-24 22:50:00
 * @FilePath: /src/client/widgets/imageModel.js
 */
import { collectRefs, renderTemplate } from '../../shared/template.js'
import { safeImageSrc, toText } from './calc.js'

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 引用的是不是卡片参数。参数是用户自己在设置里填的，不是抓来的数据 */
const isParamRef = path => path === 'params' || path.startsWith('params.')

/**
 * 判定过的图片清单都登记在这里，组件只渲染登记过的数组。
 * 规格是任意 JSON：自己写一个 slides 字段、或者把展开后的属性直接交给组件，都冒充不了
 * @type {WeakSet<object>}
 */
const VETTED = new WeakSet()

/**
 * 规格里的一个图片地址是怎么来的（看的是展开模板之前的原文）：
 * - literal：写死的，或只引用了卡片参数 {{params.x}}；
 * - whole：整个字符串就是一个数据引用 {{数据源.字段}}，地址完全由数据源给出；
 * - mixed：字面量与数据引用拼在一起（https://x/?d={{main.value}}）。卡片一显示，浏览器就会去取这张图，
 *   拼在地址里的数据随之发到对方主机，而这一步不经过任何授权——所以混拼的远程地址不加载。
 * 「整值」不自己写正则去认，而是直接问展开模板的那个函数：用空作用域展开，只有走「整值引用」那条路径（原样返回取到的值）才会得到 undefined，
 * 插值路径永远返回字符串。这样判定与实际的展开方式不会各说各话
 * @param {unknown} raw 规格原文里的地址
 * @returns {'literal' | 'whole' | 'mixed'}
 */
export function imageRefKind (raw) {
  if (typeof raw !== 'string') return 'literal'
  if (collectRefs(raw).every(isParamRef)) return 'literal'
  return renderTemplate(raw, {}) === undefined ? 'whole' : 'mixed'
}

/**
 * 相册里一个条目的地址是怎么来的
 * @param {unknown} rawItems 规格原文里的 items
 * @param {number} index 条目在展开后的列表里的位置
 * @param {'url' | 'src' | null} field 展开后的条目是对象时，地址取自它的哪个字段；条目本身就是地址时为 null
 * @returns {'literal' | 'whole' | 'mixed'}
 */
function entryKind (rawItems, index, field) {
  // items 整个是一个引用：条目连同地址都是数据源（或参数）给的，没有谁往里拼东西
  if (typeof rawItems === 'string') return imageRefKind(rawItems)
  // 原文既不是引用也不是列表，展开结果却是列表：来历不明，按最严的来
  if (!Array.isArray(rawItems)) return 'mixed'
  // 逐条写在规格里的：展开不改变列表的长度与顺序，同一个位置上就是它的原文
  const rawEntry = rawItems[index]
  if (isObject(rawEntry) && field !== null) return imageRefKind(Object.hasOwn(rawEntry, field) ? rawEntry[field] : undefined)
  // 整条是一个引用（'{{main.first}}' 展开成 { url, name }）或直接写的地址
  return typeof rawEntry === 'string' ? imageRefKind(rawEntry) : 'mixed'
}

/**
 * 图片组件要显示的图片。items 展开后是数组时用它（每项 { url, name }，也接受直接写地址）；否则退回单张的 src。
 * 地址不合格的丢掉。远程（https）图片另看规格原文：字面量、整值引用放行，混拼的不加载；
 * 插件自己的同源接口地址和图片 data URL 不出本机，怎么拼都照常
 * @param {unknown} raw 规格原文里的图片组件（展开模板之前）
 * @param {unknown} rendered 同一个组件展开模板之后的属性；必须是由 raw 展开得到的
 * @returns {{ slides: Array<{ src: string, name: string }>, blocked: number }}
 * blocked 是因为「地址里拼入了卡片数据」而没有加载的张数（地址本来就不合格的不算），界面据此说明原因
 */
export function imageSlides (raw, rendered) {
  const slides = []
  let blocked = 0
  VETTED.add(slides)
  // 没有原文可看就无从判定来历：一张都不给
  if (!isObject(raw) || !isObject(rendered)) return { slides, blocked }
  const add = (value, name, kind) => {
    const src = safeImageSrc(value, kind !== 'mixed')
    if (src) slides.push({ src, name })
    // 只有「不混拼就能加载」的才算被这条规则拦下
    else if (kind === 'mixed' && safeImageSrc(value, true)) blocked++
  }
  if (Array.isArray(rendered.items)) {
    rendered.items.forEach((entry, index) => {
      if (!isObject(entry)) {
        add(entry, '', entryKind(raw.items, index, null))
        return
      }
      // 与取值的顺序一致：有 url 用 url，没有再看 src
      const field = entry.url !== undefined && entry.url !== null ? 'url' : 'src'
      add(entry[field], toText(entry.name), entryKind(raw.items, index, field))
    })
    return { slides, blocked }
  }
  add(rendered.src, toText(rendered.alt), imageRefKind(raw.src))
  return { slides, blocked }
}

/**
 * 取出图片组件属性里判定过的图片清单
 * @param {{ slides?: unknown } | null | undefined} item board/model.js 的 renderChildren 给出的图片组件属性
 * @returns {Array<{ src: string, name: string }>} 没经过 imageSlides 判定的一律是空数组
 */
export function vettedSlides (item) {
  return isObject(item) && VETTED.has(item.slides) ? item.slides : []
}
