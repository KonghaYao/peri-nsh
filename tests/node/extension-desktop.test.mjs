import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../../scripts/package-desktop.mjs', import.meta.url))

test('desktop packaging rejects an accidental signing key before invoking NSH', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'peri-desktop-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fake = Buffer.alloc(32, 1).toString('base64')
  await writeFile(join(dir, 'root.secret'), fake)
  await writeFile(join(dir, 'root.pub'), fake)
  // Stand in for "nsh package" and inspect only the temporary configuration.
  await writeFile(join(dir, 'package'), `
    const config = require(process.argv[2] + '/nsh.json')
    process.stdout.write(JSON.stringify({ entry: config.entry, ...config.extensions }))
  `)
  const stage = name => spawnSync(process.execPath, [script], {
    cwd: dir, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, PERI_NSH_CLI: process.execPath, PERI_EXTENSION_ROOT: join(dir, name) },
  })
  const reject = name => {
    const result = stage(name)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /\.pub 公钥文件/)
    assert.equal(result.stdout, '')
  }
  reject('root.secret')
  if (process.platform !== 'win32') {
    await symlink('root.secret', join(dir, 'alias.pub'))
    reject('alias.pub')
  }
  const result = stage('root.pub')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { entry: 'Desktop.tsx', roots: [fake], api: '1.0' })
})
