import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as modules from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { inspectWebBuild, link, modulePath, readABI } from '../../bridge/extensions/link.mjs'
import { build, digest, fixture, html } from './extension-fixture.mjs'

const extension = 'import{component as e}from"nsh:rt";import{signal as t}from"nsh";' +
  'function n(api){return e(api.Button,{label:t("nsh")()})}export{n as default};'

test('postbuild installs one external loader and preserves the app, chunk map and compressed variants', async t => {
  const { root, read, app, source, write } = await fixture(t)
  await assert.rejects(readABI(root), /加载器/)
  build(root)
  const abi = await readABI(root)
  assert.match(abi.host, /^[a-f0-9]{64}$/)
  const page = await read('index.html')
  const config = JSON.parse(page.match(/>([^<]+)</)[1])
  assert.deepEqual(config.chunks, app.chunks)
  assert.equal(config.periOriginal, app.code)
  assert.match(config.code, /^\.\/peri-entry\.[a-f0-9]{16}\.js$/)
  assert.equal(await read(app.code), source)
  assert.equal(gunzipSync(await readFile(join(root, 'index.html.gz'))).toString(), page)
  assert.equal(brotliDecompressSync(await readFile(join(root, 'index.html.br'))).toString(), page)
  build(root)
  assert.equal(await read('index.html'), page)
  assert.equal((await readABI(root)).host, abi.host)
  await write(app.code, source + '/* stale build */')
  await assert.rejects(readABI(root), /不匹配/)
})

test('incompatible or incomplete NSH output is rejected before publishing an entry', async t => {
  const { root, app, write, facade } = await fixture(t)
  for (const invalid of [{ linked: false }, { base: '/elsewhere' }, { code: '../app.0123456789.js' },
    { rust: true }, { id: 'different' }, { nativeExports: {} }]) {
    await write('index.html', html({ ...app, ...invalid }))
    await assert.rejects(inspectWebBuild(root))
  }
  await write('index.html', html(app))
  await write(facade, 'export function signal(){}')
  await assert.rejects(inspectWebBuild(root), /摘要/)
})

test('link only eager named imports and preserve literals, aliases and the default export', async t => {
  const { root, facade, helper } = await fixture(t)
  const { abi } = await inspectWebBuild(root)
  assert.equal(link(extension, abi), extension.replace('from"nsh:rt"', 'from"/' + helper + '"')
    .replace('from"nsh"', 'from"/' + facade + '"'))
  const fn = 'export default function activate(){}'
  for (const dependency of [
    'import {computed} from "nsh"', 'import {Clipboard} from "nsh"', 'import {missing} from "nsh:rt"',
    'import "nsh"', 'import * as nsh from "nsh"', 'import t from "nsh"', 'import {t} from "./app.js"',
    'import {t} from "https://example.org/a.js"', 'import {t} from "node:fs"', 'export * from "nsh"',
    'export {signal} from "nsh"', 'function load(){return import("nsh")}', 'const url=import.meta.url',
    'function load(){return __nsh_import("chunk.js")}', 'export function then(){}',
  ]) assert.throws(() => link(dependency + ';' + fn, abi), /插件|工作台/)
  assert.throws(() => link('const local = 1', abi), /默认导出/)
  assert.throws(() => modulePath(abi, '../module.js'))
  assert.throws(() => modulePath({ host: 'stale' }, digest(extension)))
})

test('generated loader rejects foreign receipts and imports through the host facades', async t => {
  const { root } = await fixture(t)
  build(root)
  const { abi, file } = await inspectWebBuild(root)
  const code = link(extension, abi)
  const receipt = { host: abi.host, digest: digest(code) }
  const path = modulePath(abi, receipt.digest)
  assert.equal(path, '/_extensions/' + abi.host + '/' + receipt.digest + '.js')
  // Redirect origin-relative paths only in this test process. The deployed
  // browser resolves them against its own origin, with the bridge serving JS.
  if (!modules.registerHooks) return t.skip('requires Node >=22.15 for local ESM resolution hooks')
  const hook = modules.registerHooks({
    resolve(specifier, context, next) {
      if (specifier === path || specifier.startsWith('/facades/')) {
        return { shortCircuit: true, url: pathToFileURL(join(root, specifier)).href }
      }
      return next(specifier, context)
    },
  })
  t.after(() => hook.deregister())
  await import(pathToFileURL(join(root, file)).href)
  const load = globalThis.periImportExtension
  await assert.rejects(load({ ...receipt, host: '0'.repeat(64) }), /不匹配/)
  await assert.rejects(load({ ...receipt, digest: '../app.js' }), /不匹配/)
  // The plugin file doesn't exist until after the host has started.
  await mkdir(join(root, '_extensions', abi.host), { recursive: true })
  await writeFile(join(root, path), code)
  const activate = await load(receipt)
  assert.deepEqual(activate({ Button: props => props }), { label: 'nsh' })
  assert.equal(await load(receipt), activate)
})
