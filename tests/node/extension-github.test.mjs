import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { github, parseSource } from '../../bridge/extensions/github.mjs'
import { createExtensions } from '../../bridge/extensions/store.mjs'
import { build, fixture } from './extension-fixture.mjs'

const repo = 'Example/addons'
const source = repo + '#p0-review'
const api = 'https://api.github.com/repos/' + repo
const assets = 'https://github.com/' + repo + '/releases/download/'
const record = { full_name: repo, id: 12, owner: { id: 34 }, private: false }
const skip = spawnSync('nsh', ['--version']).error?.code === 'ENOENT' && 'NSH CLI not installed'
const rejects = (p, status = 400) => assert.rejects(p, { status })

function release(tag, series = 'p0-review') {
  return { tag_name: series + '-v' + tag, assets: ['latest.json', 'latest.json.sig', series + '.nshpkg']
    .map(name => ({ name, state: 'uploaded' })) }
}

test('only accept supported GitHub selectors and release version syntax', () => {
  assert.deepEqual(parseSource('https://github.com/' + source + '@2.10.0'),
    { repo, series: 'p0-review', pin: '2.10.0' })
  for (const s of ['../x#foo', 'http://github.com/' + repo, 'https://host/' + repo, 'x/..#f',
    'x/y#../payload', 'a/b#', repo + '?a', source + '@v1', source + '@1.00.0', source + '@1.0.0/']) {
    assert.throws(() => parseSource(s), { status: 400 })
  }
})

test('reject external asset redirects and stop after GitHub rate limiting', async () => {
  let requests = 0
  const limited = github({}, {}, async () => {
    requests++
    return new Response('', { status: 429, headers: { 'retry-after': '10' } })
  })
  for (let i = 0; i < 2; i++) await rejects(limited.resolve(source, new Map()), 429)
  assert.equal(requests, 1)
  const urls = []
  const service = github({}, {}, async url => {
    urls.push(url)
    if (url === api) return Response.json(record)
    if (url.startsWith(api + '/releases?')) return Response.json([release('1.2.1'), release('1.10.0')])
    return Response.redirect('https://example.org/latest.json')
  })
  await rejects(service.resolve(source, new Map()))
  assert.deepEqual(urls, [api, api + '/releases?per_page=100&page=1', assets + 'p0-review-v1.10.0/latest.json'])
})

test('paired clients consume signed series independently, commit only after activation and keep the build floor',
  { skip }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'peri-gh-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const site = await fixture(t)
    build(site.root)
    execFileSync('bash', ['tests/extensions/github/prepare.sh'], {
      env: { ...process.env, D: dir, GITHUB_REPOSITORY: repo, PREFIX: 'p0' }, stdio: 'pipe', timeout: 60000,
    })
    const file = (...parts) => join(dir, 'dist', ...parts)
    const first = 'p0-review-v1.0.1'
    const env = {
      XDG_CONFIG_HOME: dir, PERI_EXTENSION_UPDATE_KEY: file(first, 'update.pub'),
      PERI_EXTENSION_ROOT: file(first, 'root.pub'), PERI_EXTENSION_GITHUB_TOKEN: 'only-on-api',
      PERI_EXTENSION_HELPER: process.env.PERI_EXTENSION_HELPER,
    }
    let owner = record, corrupt = false
    const tags = [release('1.0.1'), release('1.0.1', 'p0-notes'), release('1.0.2'),
      { ...release('1.0.3'), draft: true }, { ...release('1.0.4'), prerelease: true }]
    const request = async (url, { headers, redirect }) => {
      assert.equal(redirect, 'manual')
      if (url.startsWith(api)) {
        assert.equal(headers.Authorization, 'Bearer only-on-api')
        return Response.json(url === api ? owner : tags)
      }
      assert.equal(headers.Authorization, undefined)
      assert.ok(url.startsWith(assets))
      const bytes = await readFile(file(url.slice(assets.length)))
      if (corrupt && url.endsWith('.nshpkg')) bytes[90] ^= 1
      return new Response(bytes)
    }
    const open = () => createExtensions({ env, dist: site.root, request })
    const store = open()
    assert.deepEqual((await store.resolve('web', repo)).choices, [repo + '#p0-notes', source])
    const [v1] = (await store.resolve('web', source + '@1.0.1')).items
    const [desktop] = (await store.resolve('desktop', source)).items
    assert.equal(desktop.native, true)
    assert.equal(desktop.build, 2)
    assert.equal(v1.native, false)
    assert.equal(v1.build, 1)
    for (const action of ['failed', 'discard']) {
      const [other] = (await store.resolve('web', repo + '#p0-notes')).items
      await store.stage('web', { ticket: other.ticket, policy: 'notify' })
      await store.subscription('web', action, { ticket: other.ticket })
      await rejects(store.prepare(other.sha256, other.ticket), 409)
      assert.deepEqual((await store.list('web')).subscriptions, [])
    }
    const select = { ticket: v1.ticket, policy: 'auto' }
    await rejects(store.stage('desktop', select), 409)
    corrupt = true
    await rejects(store.stage('web', select))
    corrupt = false
    await store.stage('web', select)
    const { digest, host, sha256 } = await store.prepare(v1.sha256, v1.ticket)
    await rejects(store.change({ digest, sha256 }), 409)
    assert.deepEqual((await store.list('web')).installed, [])
    store.serve({ method: 'GET', url: '/_extensions/' + host + '/' + digest + '.js',
      headers: { 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'script' } },
    { writeHead() {}, end(code) { assert.match(code, /dev\.example\.review/) } })
    await store.change({ digest, sha256 })
    await rejects(store.stage('web', select), 409)
    const [sub] = (await open().list('web')).subscriptions
    assert.equal(sub.policy, 'pinned')
    assert.equal(sub.source, source + '@1.0.1')
    assert.deepEqual((await store.list('desktop')).installed, [])
    await store.subscription('web', 'policy', { id: sub.id, policy: 'auto' })
    assert.equal((await store.list('web')).subscriptions[0].source, source)
    const [beforePin] = (await store.resolve('web', source)).items
    assert.notEqual(beforePin.revision, sub.revision)
    await open().subscription('web', 'policy', { id: sub.id, policy: 'pinned' })
    await rejects(store.stage('web', { ticket: beforePin.ticket, policy: 'auto' }), 409)
    await open().subscription('web', 'policy', { id: sub.id, policy: 'auto' })
    owner = { ...record, id: 15 }
    await rejects(open().resolve('web', source))
    owner = record
    const [v2] = (await store.resolve('web', source)).items
    await store.stage('web', { ticket: v2.ticket, policy: 'auto' })
    await store.subscription('web', 'failed', { ticket: v2.ticket })
    const [saved] = (await open().list('web')).subscriptions
    assert.equal(saved.failedSha256, v2.sha256)
    assert.equal(saved.sha256, v1.sha256)
    await rejects(store.prepare(v2.sha256, v2.ticket), 409)
    const approval = { ticket: desktop.ticket, policy: 'manual' }
    await rejects(store.subscription('desktop', 'installed', approval), 409)
    await store.stage('desktop', approval)
    await rejects(store.subscription('desktop', 'installed', { ...approval, policy: 'auto' }), 409)
    await store.subscription('desktop', 'installed', approval)
    assert.deepEqual((await store.resolve('desktop', source + '@1.0.1')).items, [])
    await store.subscription('desktop', 'unsubscribe', { id: desktop.id })
    await rejects(store.resolve('desktop', source + '@1.0.1'))
    const config = join(dir, 'publishers.json')
    await writeFile(config, JSON.stringify({ [source]: env.PERI_EXTENSION_UPDATE_KEY }))
    env.PERI_EXTENSION_SOURCES = config
    env.PERI_EXTENSION_PRERELEASES = '1'
    const [alt] = (await open().resolve('desktop', source)).items
    assert.equal(alt.build, 4)
    assert.equal(alt.native, false)
    await rejects(open().stage('web', { ticket: alt.ticket, policy: 'notify' }), 409)
  })
