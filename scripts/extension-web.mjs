// Run once after nsh package --target web. Publish the new index last.
import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { inspectWebBuild } from '../bridge/extensions/link.mjs'

const dist = process.argv[2]
if (!dist) throw new Error('Usage: node scripts/extension-web.mjs <dist>')
const build = await inspectWebBuild(dist)
async function publish(file, text) {
  const temporary = join(dist, '.' + randomUUID() + '.tmp')
  try {
    await writeFile(temporary, text, { flag: 'wx' })
    await rename(temporary, join(dist, file))
  } finally {
    await rm(temporary, { force: true })
  }
}
if (!build.wrapped) {
  await publish(build.file, build.code)
  // Keep both precompressed variants in sync for servers that negotiate them.
  await publish('index.html.gz', gzipSync(build.html))
  await publish('index.html.br', brotliCompressSync(build.html))
  await publish('index.html', build.html)
}
console.log('Peri Web extension host', build.abi.host)
