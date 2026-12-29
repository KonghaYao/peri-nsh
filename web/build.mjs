import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const dir = fileURLToPath(new URL('.', import.meta.url))
const out = fileURLToPath(new URL('../.nsh/out/Peri/chat/', import.meta.url))
// The SDK publishes its splitter as standalone TypeScript. NSH and the DOM
// renderer must agree on the message protocol even after an SDK upgrade.
const fence = await readFile(dir + 'node_modules/@peri-code/sdk/src/openui/fence.ts', 'utf8')
const local = await readFile(dir + '../src/chat/openui-fence.ts', 'utf8')
const lf = (text) => text.replaceAll('\r\n', '\n')
if (!lf(local).endsWith(lf(fence))) throw new Error('Update src/chat/openui-fence.ts from the pinned Peri SDK')
await mkdir(out, { recursive: true })
await build({
  absWorkingDir: dir,
  entryPoints: { blocks: 'chat-blocks.tsx' },
  outdir: out,
  bundle: true,
  splitting: true,
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  minify: true,
  legalComments: 'eof',
  define: { 'process.env.NODE_ENV': '"production"' },
})
for (const file of ['desktop.js', 'desktop.html']) await copyFile(dir + file, out + file)
