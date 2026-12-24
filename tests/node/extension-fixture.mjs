import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const digest = code => createHash('sha256').update(code).digest('hex')
const script = fileURLToPath(new URL('../../scripts/extension-web.mjs', import.meta.url))
export const build = root => execFileSync(process.execPath, [script, root], { encoding: 'utf8' })
export const html = app => '<script type="application/json" id="nsh-app">' + JSON.stringify(app) + '</script>'

export async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'peri-web-extensions-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const write = (name, contents) => writeFile(join(root, name), contents)
  const read = name => readFile(join(root, name), 'utf8')
  await mkdir(join(root, 'facades'))
  await write('package.json', '{"type":"module"}')
  // Match NSH 0.11.0's quoted export names. "computed" is declared by a
  // future lazy chunk, while Clipboard is used by the host alone.
  const nsh = 'let a=x=>()=>x,b=0,c=1;export{a as "signal",b as "computed",c as "Clipboard"}'
  const rt = 'let a=(C,p)=>C(p);export{a as "component"}'
  const facade = 'facades/nsh.' + digest(nsh).slice(0, 10) + '.js'
  const helper = 'facades/nsh-rt.' + digest(rt).slice(0, 10) + '.js'
  const app = {
    id: 'dev.peri-code.workspace', linked: true, code: 'app.0123456789.js',
    nativeExports: { nsh: ['signal', 'computed', 'Clipboard'], 'nsh:rt': ['component'] },
    chunks: { 'late.js': 'late.1234567890.js' },
  }
  const source = 'import{component as e}from"./' + helper + '";import{signal as t,Clipboard}from"./' + facade + '";'
  await write(facade, nsh)
  await write(helper, rt)
  await write(app.code, source)
  await write('index.html', html(app))
  return { root, read, write, app, source, facade, helper }
}
