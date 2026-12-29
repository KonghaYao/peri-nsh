// Web ABI for NSH 0.11.0's linked, root-mounted TSX output. Application and
// extensions must import the *same* facade URLs in the same player realm.
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const sha = text => createHash('sha256').update(text).digest('hex')
const hex = /^[a-f0-9]{64}$/
const nameOf = node => node.name ?? node.value
const publicBindings = new Set(['signal', 'computed', 'untracked', 'batch', 'cleanup', 'effect', 'token'])
function check(ok, message) {
  if (!ok) throw new Error(message)
}
function parse(source) {
  // Base workbench/bridge startup doesn't need a JS parser.
  const { parse } = require('acorn')
  return parse(source, { sourceType: 'module', ecmaVersion: 'latest' })
}

export function modulePath(abi, digest) {
  check(typeof abi.host === 'string' && hex.test(abi.host) && typeof digest === 'string' && hex.test(digest),
    '无效的插件资源标识')
  return '/_extensions/' + abi.host + '/' + digest + '.js'
}

// NSH imports this external file in the application realm, before app.<hash>.js.
// Keep the original bundle and the player's chunk table intact. Neither the
// extension nor an API caller supplies a path, source code or an origin.
function wrapper(host, original) {
  return `const host = "${host}"
Object.defineProperty(globalThis, "periImportExtension", {
  async value({ host: expected, digest }) {
    if (expected !== host || typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest))
      throw Error("插件与当前工作台不匹配，请刷新后重试")
    const mod = await import("/_extensions/" + host + "/" + digest + ".js")
    if (typeof mod.default !== "function") throw Error("插件缺少激活入口")
    return mod.default
  }
})
await import("./${original}")
`
}

// A name in nativeExports alone can still be undefined until a lazy WASM
// side module loads. Intersect it with named imports in the eager app entry
// and the exports in the matching content-addressed file.
async function facade(read, entry, app, key, required) {
  const prefix = './facades/' + key.replace(':', '-') + '.'
  const imports = entry.body.filter(node => node.type === 'ImportDeclaration' && node.source.value.startsWith(prefix))
  const paths = new Set(imports.map(node => node.source.value))
  const [path] = paths
  check(paths.size === 1 && /^[a-f0-9]{10}\.js$/.test(path.slice(prefix.length)), '缺少工作台模块 ' + key)
  const source = await read(path.slice(2))
  check(path === prefix + sha(source).slice(0, 10) + '.js', '工作台模块摘要不匹配')
  const exported = new Set(parse(source).body.filter(node => node.type === 'ExportNamedDeclaration' && !node.source)
    .flatMap(node => node.specifiers.map(item => nameOf(item.exported))))
  const declared = app.nativeExports?.[key]
  const names = imports.flatMap(node => node.specifiers.filter(s => s.type === 'ImportSpecifier')
    .map(s => nameOf(s.imported))).filter(name => Array.isArray(declared) && declared.includes(name) && exported.has(name))
  check(names.includes(required), '工作台缺少插件所需的 ' + key + '.' + required)
  return { url: path.slice(1), names: names.filter(name => key === 'nsh' ? publicBindings.has(name) : name !== 'setup') }
}

export async function inspectWebBuild(dist) {
  const root = await realpath(dist)
  async function read(file) {
    const path = join(root, file)
    check(await realpath(path) === path, '工作台构建产物不允许符号链接')
    return readFile(path, 'utf8')
  }
  const html = await read('index.html')
  const blocks = [...html.matchAll(/<script type="application\/json" id="nsh-app">([^<]+)<\/script>/g)]
  check(blocks.length === 1, '无法识别 NSH Web 入口')
  const app = JSON.parse(blocks[0][1])
  check(app.id === 'dev.peri-code.workspace' && app.linked === true && !app.rust && !app.base,
    '需要从根路径提供 Peri 的 linked TSX 构建')
  const wrapped = Object.hasOwn(app, 'periOriginal')
  const current = app.code
  if (wrapped) {
    app.code = app.periOriginal
    delete app.periOriginal
  }
  check(typeof app.code === 'string' && /^(?:\.\/|\/)?app\.[0-9a-f]{10}\.js$/.test(app.code), '无法识别 NSH 主模块')
  const original = app.code.replace(/^\.?\//, '')
  const source = await read(original)
  const entry = parse(source)
  const modules = new Map([
    ['nsh', await facade(read, entry, app, 'nsh', 'signal')],
    ['nsh:rt', await facade(read, entry, app, 'nsh:rt', 'component')],
  ])
  const host = sha(JSON.stringify(['peri-web-v1', app, sha(source), [...modules]]))
  const code = wrapper(host, original)
  const file = 'peri-entry.' + sha(code).slice(0, 16) + '.js'
  if (wrapped) check(current === './' + file && await read(file) === code, '插件加载器与工作台构建不匹配')
  const next = { ...app, code: './' + file, periOriginal: app.code }
  const json = JSON.stringify(next).replaceAll('<', '\\u003c')
  return { abi: { host, modules }, code, file, wrapped, html: html.replace(blocks[0][1], () => json) }
}

export async function readABI(dist) {
  const { abi, wrapped } = await inspectWebBuild(dist)
  check(wrapped, '缺少插件加载器，请运行 npm run build')
  return abi
}

// Validate the complete module, including dynamic imports hidden in callbacks.
// This is a compatibility check for verified, trusted code, never a sandbox.
function checkDependencies(node) {
  if (!node || typeof node !== 'object') return
  check(node.type !== 'ImportExpression' && node.type !== 'MetaProperty' &&
    !(node.type === 'Identifier' && node.name === '__nsh_import'), '插件不能加载动态依赖')
  for (const child of Object.values(node)) checkDependencies(child)
}

export function link(source, abi) {
  check(typeof source === 'string', '插件缺少 JavaScript 源码')
  const program = parse(source)
  checkDependencies(program)
  const edits = []
  let activate = false
  for (const node of program.body) {
    if (node.type === 'ExportDefaultDeclaration') activate = true
    if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
      // In particular, never expose a named "then" to import()'s promise.
      check(!node.source && !node.declaration && node.specifiers.length === 1 &&
        nameOf(node.specifiers[0].exported) === 'default', '插件只能默认导出激活函数')
      activate = true
    }
    if (node.type !== 'ImportDeclaration') continue
    const target = abi.modules.get(node.source.value)
    check(target && node.specifiers.length && !node.attributes?.length, '插件引用了不支持的模块')
    for (const spec of node.specifiers) {
      check(spec.type === 'ImportSpecifier', '插件只支持具名导入')
      const name = nameOf(spec.imported)
      check(target.names.includes(name), '工作台不提供插件所需的导出 ' + name)
    }
    edits.push(node.source)
  }
  check(activate, '插件缺少默认导出')
  let output = '', offset = 0
  for (const node of edits) {
    output += source.slice(offset, node.start) + JSON.stringify(abi.modules.get(node.value).url)
    offset = node.end
  }
  return output + source.slice(offset)
}
