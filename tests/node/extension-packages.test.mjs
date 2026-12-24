import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startBridge } from '../../bridge/server.mjs'
import { build, digest, fixture } from './extension-fixture.mjs'

const id = 'dev.example.review'
const host = 'dev.peri-code.workspace'
const unknown = '0'.repeat(64)
const script = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Dest': 'script' }
const missingCLI = spawnSync('nsh', ['--version']).error?.code === 'ENOENT'

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'peri-extension-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function client(t, env, dist) {
  const server = await startBridge({ port: 0, env, dist, transport: { async close() {} } })
  t.after(server.close)
  const { origin, pairingCode } = server
  const auth = { Origin: origin, 'X-Peri-Client': 'nsh-1', Authorization: 'Bearer ' + pairingCode }
  const request = (path, body, headers) => fetch(origin + '/api/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  })
  const info = await request('info', {}, auth)
  assert.equal(info.status, 200)
  const { instanceId } = await info.json()
  const desktop = { 'X-Peri-Instance': instanceId, Authorization: auth.Authorization }
  const web = { ...auth, ...desktop, Authorization: 'Bearer ' + info.headers.get('X-Peri-Web-Session') }
  const post = (method, body = {}, headers = web) => request('extensions/' + method, body, headers)
  async function json(method, body, status = 200) {
    const response = await post(method, body)
    const data = await response.json()
    assert.equal(response.status, status, method + ': ' + JSON.stringify(data))
    return data
  }
  const get = ({ host, digest }, headers = script) =>
    fetch(origin + '/_extensions/' + host + '/' + digest + '.js', { headers })
  const accept = ({ sha256, digest }, status) => json('accept', { sha256, digest }, status)
  return { post, json, get, accept, desktop, web, close: server.close }
}

test('extension endpoints require pairing, current instance, valid selectors and operator configuration', async t => {
  const { json, post, web } = await client(t, { XDG_CONFIG_HOME: await temp(t) })
  assert.deepEqual(await json('list'), { enabled: false, items: [], installed: [], rejected: 0 })
  for (const method of ['list', 'prepare', 'accept', 'bytes', 'remove']) {
    assert.equal((await post(method, {}, {})).status, 401)
  }
  assert.equal((await post('list', {}, { ...web, Origin: 'https://example.org' })).status, 403)
  assert.equal((await post('list', {}, { ...web, 'X-Peri-Instance': 'old' })).status, 409)
  await json('bytes', { sha256: unknown }, 503)
  await json('prepare', { sha256: unknown }, 503)
  await json('prepare', { sha256: unknown, path: 'local.nshpkg' }, 400)
  await json('bytes', { sha256: '../release.nshpkg' }, 400)
  await json('accept', { sha256: unknown }, 400)
  await json('remove', { sha256: unknown, id: '../other' }, 400)
})

// Sign real, local artifacts with ephemeral keys, keeping the keys out of the site and inbox.
async function publisher(t) {
  const cwd = await temp(t)
  for (const dir of ['examples/review', 'src/extensions']) await mkdir(join(cwd, dir), { recursive: true })
  for (const file of ['examples/review/nsh.json', 'examples/review/Review.tsx', 'src/extensions/api.d.ts']) {
    await copyFile(new URL('../../' + file, import.meta.url), join(cwd, file))
  }
  const nsh = (...args) => execFileSync('nsh', args, { cwd, timeout: 30000, stdio: 'pipe' })
  nsh('keygen', 'root')
  nsh('keygen', 'other')
  nsh('keygen', 'release')
  nsh('certify', '--root', 'root.secret', '--key', 'release.pub', '--apps', id, '-o', 'release.cert')
  async function publish(number, target = host, version = number + '.0.0') {
    const file = target + '-' + version + '.nshpkg'
    nsh('publish', 'examples/review/Review.tsx', '--extension', '--host', target, '--api', '1.0',
      '--key', 'release.secret', '--cert', 'release.cert', '--source-map', 'none',
      '--build', String(number), '--app-version', version, '-o', file)
    return readFile(join(cwd, file))
  }
  return { publish, root: join(cwd, 'root.pub'), otherRoot: join(cwd, 'other.pub') }
}

test('signed NSH packages over the paired bridge', { skip: missingCLI && 'NSH CLI not installed' }, async t => {
  const site = await fixture(t)
  build(site.root)
  const { root, otherRoot, publish } = await publisher(t)
  const first = await publish(1)
  const sha256 = digest(first)
  async function configure(t) {
    const dir = await temp(t)
    const inbox = join(dir, 'inbox')
    await mkdir(inbox)
    const trust = join(dir, 'trusted.pub')
    await copyFile(root, trust)
    const env = { XDG_CONFIG_HOME: dir, PERI_EXTENSION_DIR: inbox, PERI_EXTENSION_ROOT: trust }
    const open = () => client(t, env, site.root)
    const file = join(inbox, 'review.nshpkg')
    await writeFile(file, first)
    return { open, file, inbox, trust }
  }

  await t.test('validates host and signature even for direct hashes, serves original bytes to paired clients', async t => {
    const { open, inbox } = await configure(t)
    const other = await publish(1, 'dev.example.other')
    const changed = Buffer.from(first)
    changed[changed.length - 1] ^= 1
    await writeFile(join(inbox, 'other.nshpkg'), other)
    await writeFile(join(inbox, 'changed.nshpkg'), changed)
    const { json, post, web, desktop } = await open()
    const list = await json('list')
    assert.equal(list.enabled, true)
    assert.equal(list.rejected, 2)
    assert.deepEqual(list.items.map(item => item.sha256), [sha256])
    for (const bytes of [other, changed]) {
      await json('prepare', { sha256: digest(bytes) }, 400)
      await json('bytes', { sha256: digest(bytes) }, 400)
    }
    await json('bytes', { sha256: unknown }, 409)
    for (const headers of [web, desktop]) {
      const response = await post('bytes', { sha256 }, headers)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), 'application/octet-stream')
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), first)
    }
  })

  await t.test('rechecks the trust root when accepting an already fetched package', async t => {
    const { open, trust } = await configure(t)
    const { json, get, accept } = await open()
    const receipt = await json('prepare', { sha256 })
    assert.equal((await get(receipt)).status, 200)
    await copyFile(otherRoot, trust)
    await accept(receipt, 400)
    await json('bytes', { sha256 }, 400)
    assert.deepEqual(await json('list'), { enabled: true, items: [], installed: [], rejected: 1 })
  })

  await t.test('Web module and acceptance are single-use and require a same-origin script fetch', async t => {
    const { open } = await configure(t)
    const { json, get, accept } = await open()
    const receipt = await json('prepare', { sha256 })
    assert.equal(receipt.id, id)
    assert.equal(receipt.sha256, sha256)
    assert.match(receipt.host, /^[a-f0-9]{64}$/)
    assert.match(receipt.digest, /^[a-f0-9]{64}$/)
    for (const headers of [{}, { ...script, 'Sec-Fetch-Site': 'cross-site' }, { ...script, 'Sec-Fetch-Dest': 'document' }]) {
      assert.equal((await get(receipt, headers)).status, 404)
    }
    assert.equal((await get({ ...receipt, host: unknown })).status, 404)
    await accept(receipt, 409)
    const response = await get(receipt)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /^text\/javascript/)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
    const source = await response.text()
    for (const file of [site.facade, site.helper]) assert.ok(source.includes('"/' + file + '"'))
    assert.equal((await get(receipt)).status, 404)
    await accept({ ...receipt, sha256: unknown }, 409)
    const rival = await json('prepare', { sha256 })
    assert.notEqual(rival.digest, receipt.digest)
    assert.equal((await get(rival)).status, 200)
    assert.deepEqual(await accept(receipt), { ok: true })
    await accept(receipt, 409)
    await accept(rival, 409)
  })

  await t.test('expires unfetched modules and fetched receipts without touching installed state', async t => {
    const { open } = await configure(t)
    const { json, get, accept } = await open()
    const fetched = await json('prepare', { sha256 })
    const pending = await json('prepare', { sha256 })
    assert.equal((await get(fetched)).status, 200)
    const future = Date.now() + 61000
    t.mock.method(Date, 'now', () => future)
    assert.equal((await get(pending)).status, 404)
    await accept(fetched, 409)
    assert.deepEqual((await json('list')).installed, [])
  })

  await t.test('restart restores cached bytes and uninstall preserves the accepted build floor', async t => {
    const { open, file } = await configure(t)
    const next = await publish(2)
    const hash = digest(next)
    const installed = { id, build: 2, sha256: hash }
    const app = await open()
    const initial = await app.json('prepare', { sha256 })
    assert.equal((await app.get(initial)).status, 200)
    await app.accept(initial)
    await writeFile(file, next)
    const upgrade = await app.json('prepare', { sha256: hash })
    assert.equal((await app.get(upgrade)).status, 200)
    await rm(file)
    await app.accept(upgrade, 409)
    assert.deepEqual((await app.json('list')).installed, [{ id, build: 1, sha256 }])
    await writeFile(file, next)
    const retry = await app.json('prepare', { sha256: hash })
    assert.equal((await app.get(retry)).status, 200)
    await app.accept(retry)
    await app.close()
    await rm(file)

    const resumed = await open()
    const list = await resumed.json('list')
    assert.deepEqual(list.items, [])
    assert.deepEqual(list.installed, [installed])
    const restored = await resumed.json('prepare', { sha256: hash })
    assert.equal((await resumed.get(restored)).status, 200)
    await resumed.json('remove', { id, sha256 }, 409)
    await resumed.json('remove', { id, sha256: hash })
    await resumed.close()

    const removed = await open()
    assert.deepEqual((await removed.json('list')).installed, [])
    await removed.json('prepare', { sha256: hash }, 409)
    for (const stale of [first, await publish(2, host, '2.0.1')]) {
      await writeFile(file, stale)
      await removed.json('prepare', { sha256: digest(stale) }, 409)
    }
    await writeFile(file, next)
    const reinstall = await removed.json('prepare', { sha256: hash })
    assert.equal((await removed.get(reinstall)).status, 200)
    await removed.accept(reinstall)
    assert.deepEqual((await removed.json('list')).installed, [installed])
  })
})
