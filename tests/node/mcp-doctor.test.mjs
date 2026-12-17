import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDoctor } from '../../bridge/mcp/doctor.mjs'
import { convertDetail } from '../../bridge/mcp/convert.mjs'

const SOURCE = 'https://mcp-market.netlify.app'
const META = 'io.modelcontextprotocol.registry/official'
const OBSERVED = '2026-01-02T03:04:05.000Z'

function nodeFromRecord() {
  const raw = {
    server: {
      name: '@demo/npm-docs',
      version: '1.4.0',
      packages: [{
        registryType: 'npm',
        registryBaseUrl: 'https://registry.npmjs.org',
        identifier: '@demo/npm-docs',
        version: '1.4.0',
        runtimeHint: 'npx',
        transport: { type: 'stdio' },
      }],
    },
    _meta: { [META]: { status: 'active' } },
  }
  return convertDetail(raw, SOURCE).config
}

function doctorFor(effectiveServers, registries = [], options = {}) {
  return buildDoctor({
    effectiveServers,
    registries,
    observedAt: OBSERVED,
    ...options,
  })
}

function walk(nodes, visit, depth = 1) {
  for (const item of nodes) {
    visit(item, depth)
    if (item.children) walk(item.children, visit, depth + 1)
  }
}

test('static doctor reports root, managed, manual, disabled and bad-source entries', () => {
  const managed = nodeFromRecord()
  const result = doctorFor({
    managed,
    manual: { command: 'uvx', args: ['demo'] },
    disabled: { command: 'npx', disabled: true },
    badSource: {
      ...managed,
      'x-registry': { ...managed['x-registry'], registry: 'https://other.example.com' },
    },
    brokenMeta: { ...managed, 'x-registry': { nope: true } },
    unsafeHttp: {
      url: 'http://public.example.com/mcp',
      'x-registry': {
        registry: SOURCE,
        name: 'demo/remote',
        version: '1.0.0',
        install: { type: 'streamable-http' },
      },
    },
  }, [{ alias: 'peri-market', url: SOURCE, disabled: false }])
  assert.equal(result.mode, 'static')
  assert.equal(result.observedAt, OBSERVED)
  assert.equal(result.roots.length, 1)
  const root = result.roots[0]
  assert.equal(root.scope, 'global')
  assert.equal(root.status, 'pass')
  const byName = new Map(root.children.filter((c) => c.instance).map((c) => [c.instance, c]))
  assert.equal(byName.get('managed').status, 'pass')
  assert.equal(byName.get('manual').status, 'warn')
  assert.equal(byName.get('disabled').status, 'skip')
  assert.equal(byName.get('badSource').status, 'fail')
  assert.equal(byName.get('brokenMeta').status, 'fail')
  assert.equal(byName.get('unsafeHttp').status, 'fail')
  assert.ok(byName.get('managed').children.some((c) => c.status === 'unknown' && c.message.includes('连通')))
  assert.equal(byName.get('managed').children.some((c) => c.status === 'pass' && c.message.includes('连通')), false)
  for (const item of [byName.get('managed')]) {
    assert.equal(item.observedAt, OBSERVED)
    assert.equal(item.mode, 'static')
    assert.equal(typeof item.blocking, 'boolean')
  }
})

test('local env/headers produce only an unverified warning without key names or values', () => {
  const managed = {
    ...nodeFromRecord(),
    env: { TOP_SECRET_TOKEN: 'super-secret-value' },
    headers: { Authorization: 'Bearer header-secret' },
  }
  const result = doctorFor({ managed }, [{ alias: 'peri-market', url: SOURCE, disabled: false }])
  const entry = result.roots[0].children.find((c) => c.instance === 'managed')
  assert.equal(entry.status, 'warn')
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes('TOP_SECRET_TOKEN'), false)
  assert.equal(serialized.includes('super-secret-value'), false)
  assert.equal(serialized.includes('Authorization'), false)
  assert.equal(serialized.includes('header-secret'), false)
  const authChild = entry.children.find((c) => c.message.includes('本地认证配置'))
  assert.ok(authChild)
  assert.equal(authChild.status, 'warn')
  assert.equal(authChild.message, '存在本地认证配置，未验证')
})

test('disabled registry source and invalid registry entry are diagnosed', () => {
  const managed = nodeFromRecord()
  const disabled = doctorFor({ managed }, [{ alias: 'peri-market', url: SOURCE, disabled: true }])
  const entry = disabled.roots[0].children.find((c) => c.instance === 'managed')
  assert.equal(entry.status, 'fail')
  assert.ok(entry.children.some((c) => c.id.endsWith('-source') && c.status === 'fail'))

  const bad = doctorFor({ managed }, [{ alias: 'bad', url: 'http://insecure.example.com' }])
  const badEntry = bad.roots[0].children.find((c) => c.instance === 'managed')
  assert.equal(badEntry.status, 'fail')
  assert.ok(badEntry.message.includes('Registry'))

  const defaulted = doctorFor({ managed }, [])
  assert.equal(defaulted.roots[0].children.find((c) => c.instance === 'managed').status, 'pass')
})

test('deep doctor adds an honest unknown node and never marks deep pass', () => {
  const managed = nodeFromRecord()
  const result = doctorFor({ managed }, [], { deep: true })
  assert.equal(result.mode, 'deep')
  const deepNodes = []
  walk(result.roots, (item) => { if (item.mode === 'deep') deepNodes.push(item) })
  assert.equal(deepNodes.length, 1)
  assert.equal(deepNodes[0].status, 'unknown')
  assert.equal(deepNodes[0].blocking, false)
  assert.ok(deepNodes[0].message.includes('无法执行宿主深度诊断'))
  for (const item of deepNodes) assert.notEqual(item.status, 'pass')
  const root = result.roots[0]
  assert.equal(root.children.find((c) => c.instance === 'managed').status, 'pass')
})

test('localName filters entries and rejects missing services', () => {
  const managed = nodeFromRecord()
  const result = doctorFor({ managed, other: { command: 'npx', args: [] } }, [], { localName: 'managed' })
  const entries = result.roots[0].children.filter((c) => c.instance)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].instance, 'managed')
  assert.throws(() => doctorFor({ managed }, [], { localName: 'missing' }), {
    status: 404,
    code: 'mcp_server_not_found',
  })
})

test('doctor is pure, does not touch network and bounds nodes and depth', async () => {
  const originalFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = async () => { fetchCalls++; throw new Error('network must not be used') }
  try {
    const servers = {}
    for (let i = 0; i < 400; i++) servers['server_' + i] = { command: 'npx', args: [], env: { TOKEN: `secret-${i}` } }
    const result = doctorFor(servers, [])
    assert.equal(fetchCalls, 0)
    let count = 0
    let maxDepth = 0
    const ids = new Set()
    walk(result.roots, (item, depth) => {
      count++
      maxDepth = Math.max(maxDepth, depth)
      assert.equal(ids.has(item.id), false, item.id)
      ids.add(item.id)
      assert.equal(JSON.stringify(item).includes('secret-'), false)
    })
    assert.ok(count <= 256)
    assert.ok(maxDepth <= 8)
    assert.ok(result.roots.length >= 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})
