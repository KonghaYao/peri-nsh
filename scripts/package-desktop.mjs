// Inject only the operator's public trust root in an isolated packaging tree.
// Neither a private key nor an extension bundle is copied into the host.
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
const cli = process.env.PERI_NSH_CLI || 'nsh'
async function publicKey(name) {
  const pub = process.env[name]
  if (!pub || !isAbsolute(pub)) throw Error('请用 ' + name + ' 指定公钥的绝对路径')
  // nsh keygen's .secret and .pub use the same base64 shape.
  const resolved = await realpath(pub)
  if (!pub.endsWith('.pub') || !resolved.endsWith('.pub')) throw Error('请指定 nsh keygen 生成的 .pub 公钥文件')
  const key = (await readFile(resolved, 'utf8')).trim()
  if (!/^[a-zA-Z0-9+/]{43}=$/.test(key)) throw Error('请使用 nsh keygen 的 .pub 公钥')
  return key
}
const config = JSON.parse(await readFile(join(root, 'nsh.json'), 'utf8'))
config.extensions = { roots: [await publicKey('PERI_EXTENSION_ROOT')], api: '1.0' }
if (process.env.PERI_EXTENSION_UPDATE_KEY) {
  config.extensions.source = 'runtime'
  config.updater = { ...config.updater, publicKey: await publicKey('PERI_EXTENSION_UPDATE_KEY') }
}
config.entry = 'Desktop.tsx'
const stage = await mkdtemp(join(tmpdir(), 'peri-desktop-'))
try {
  for (const name of ['App.tsx', 'Desktop.tsx', 'src', 'shared', 'web/host.js']) {
    await cp(join(root, name), join(stage, name), { recursive: true })
  }
  await writeFile(join(stage, 'nsh.json'), JSON.stringify(config))
  execFileSync(cli, ['package', stage, ...args], { stdio: 'inherit' })
} finally {
  await rm(stage, { force: true, recursive: true })
}
