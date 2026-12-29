import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { official } from '../../bridge/extensions/official.mjs'
import { digest } from './extension-fixture.mjs'

const id = 'dev.example.review'
const host = 'dev.peri-code.workspace'
const base = 'https://github.com/example/addons/releases/download/review-v1.0.0'
const skip = spawnSync('nsh', ['--version']).error?.code === 'ENOENT' && 'NSH CLI not installed'

async function publisher(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'peri-official-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const file = name => join(cwd, name)
  const nsh = (...args) => execFileSync('nsh', args, { cwd, timeout: 30000, stdio: 'pipe' })
  for (const key of ['root', 'update', 'release']) nsh('keygen', key)
  nsh('certify', '--root', 'root.secret', '--key', 'release.pub', '--apps', id, '-o', 'release.cert')
  const env = {
    PERI_EXTENSION_ROOT: file('root.pub'), PERI_EXTENSION_UPDATE_KEY: file('update.pub'),
    PERI_EXTENSION_HELPER: process.env.PERI_EXTENSION_HELPER,
  }
  return { cwd, file, nsh, env, ns: official(env) }
}

test('NSH updater validates a signed release and stages trust only on acceptance', { skip }, async t => {
  const { file, nsh, env, ns } = await publisher(t)
  const pub = async name => (await readFile(file(name + '.pub'), 'utf8')).trim()
  const config = {
    id, name: 'Review', version: '1.0.0', build: 1, entry: 'App.tsx',
    updater: { github: 'example/addons', publicKey: await pub('update'), packages: { roots: [await pub('root')] } },
  }
  await writeFile(file('nsh.json'), JSON.stringify(config))
  await writeFile(file('App.tsx'), 'export default function activate(api) { return api.register({ id: "dev.example.review" }) }')
  async function publish(build, target = host, api = '1.0') {
    nsh('publish', '.', '--extension', '--host', target, '--api', api, '--build', String(build),
      '--key', 'release.secret', '--cert', 'release.cert', '--source-map', 'none', '-o', 'review.nshpkg')
    return readFile(file('review.nshpkg'))
  }
  const bytes = await publish(1)
  nsh('update-manifest', '--package', 'review.nshpkg', '--base-url', base, '--key', 'update.secret')
  const feed = {
    id, url: base + '/latest.json', manifest: await readFile(file('latest.json')),
    signature: await readFile(file('latest.json.sig')),
  }
  const offer = await ns.check(feed)
  assert.equal(offer.id, id)
  assert.equal(offer.version, '1.0.0')
  assert.equal(offer.build, 1)
  assert.equal(offer.sha256, digest(bytes))
  assert.equal(offer.url, base + '/review.nshpkg')
  assert.equal(await ns.check({ ...feed, build: 1 }), null)
  assert.equal(await ns.check({ ...feed, build: 2 }), null)
  const refused = promise => assert.rejects(promise, { status: 400 })
  await refused(ns.check({ ...feed, id: 'dev.example.other' }))
  await refused(ns.check({ ...feed, manifest: feed.manifest.toString() + ' ' }))
  await refused(ns.check({ ...feed, signature: Buffer.alloc(0) }))
  await refused(ns.check({ ...feed, publicKey: file('release.pub') }))
  await refused(ns.check({ ...feed, url: 'http://example.org/latest.json' }))
  await assert.rejects(ns.check({ ...feed, publicKey: file('update.secret') }), { status: 503 })
  const unavailable = official({ ...env, PERI_EXTENSION_HELPER: file('missing-helper') })
  await assert.rejects(unavailable.check(feed), { status: 503 })
  const first = await ns.verify(bytes, { offer })
  assert.equal(first.info.sha256, digest(bytes))
  assert.match(first.info.signer, /^[a-f0-9]{16}$/)
  assert.match(first.source, /dev\.example\.review/)
  assert.equal(first.state, undefined)
  for (const change of [
    { size: bytes.length + 1 }, { sha256: 'a'.repeat(64) }, { build: 2 }, { version: '1.0.1' }, { id: 'dev.other' },
  ]) {
    await refused(ns.verify(bytes, { offer: { ...offer, ...change } }))
  }
  const tampered = Buffer.from(bytes)
  tampered[tampered.length - 1] ^= 1
  await refused(ns.verify(tampered))
  await refused(ns.verify(await publish(2, 'dev.example.other')))
  await refused(ns.verify(await publish(2, host, '1.1')))
  await writeFile(file('nsh.json'), JSON.stringify({ ...config, capabilities: { clipboard: true } }))
  await refused(ns.verify(await publish(2)))
  await writeFile(file('nsh.json'), JSON.stringify(config))
  const { state } = await ns.verify(bytes, { offer, accept: true })
  const next = await publish(2)
  const trial = await ns.verify(next, { state })
  assert.equal(trial.state, state)
  assert.equal((await ns.verify(bytes, { state: trial.state })).info.build, 1)
  const accepted = await ns.verify(next, { state, accept: true })
  await refused(ns.verify(bytes, { state: accepted.state }))
  assert.equal((await ns.verify(next, { state: accepted.state })).info.build, 2)
  nsh('revoke', '--root', 'root.secret', '--sequence', '1', '--key', first.info.signer, '-o', 'revocations.json')
  const revoked = official({ ...env, PERI_EXTENSION_REVOCATIONS: file('revocations.json') })
  await refused(revoked.verify(next, { state: accepted.state }))
})

test('release script preserves production inputs and stages the failing demo separately', { skip }, async t => {
  const { cwd, file, ns } = await publisher(t)
  const script = fileURLToPath(new URL('../../scripts/plugin-release.py', import.meta.url))
  for (const name of ['App.tsx', 'release.ts']) {
    await copyFile(new URL('../../examples/github/review/' + name, import.meta.url), file(name))
  }
  const config = JSON.stringify({ id, name: 'Review', version: '2.0.5', build: 18, entry: 'App.tsx' })
  await writeFile(file('nsh.json'), config)
  const source = await readFile(file('release.ts'), 'utf8')
  const prepare = (out, ...args) => execFileSync('python3', [
    script, '--repo', 'example/addons', '--series', 'review',
    '--plugin', '.', '--keys', '.', '--out', out, ...args,
  ], { cwd, timeout: 30000, stdio: 'pipe' })
  for (const demo of [false, true]) {
    const out = demo ? 'demo' : 'prod'
    prepare(out, ...(demo ? ['--demo-build', '3'] : []))
    assert.deepEqual((await readdir(file(out))).sort(), [
      'latest.json', 'latest.json.sig', 'review.nshpkg', ...(demo ? ['root.pub', 'update.pub'] : []),
    ])
    const url = 'https://github.com/example/addons/releases/download/review-v' + (demo ? '1.0.3' : '2.0.5')
    const read = name => readFile(join(cwd, out, name))
    const offer = await ns.check({ id, url: url + '/latest.json', manifest: await read('latest.json'),
      signature: await read('latest.json.sig') })
    assert.equal(offer.url, url + '/review.nshpkg')
    const result = await ns.verify(await read('review.nshpkg'), { offer })
    assert.equal(result.info.build, demo ? 3 : 18)
    assert.equal(result.source.includes('demo activation failed'), demo)
  }
  await copyFile(file('release.pub'), file('update.pub'))
  assert.throws(() => prepare('bad-key'))
  assert.deepEqual(await readdir(file('bad-key')), [])
  assert.equal(await readFile(file('nsh.json'), 'utf8'), config)
  assert.equal(await readFile(file('release.ts'), 'utf8'), source)
})
