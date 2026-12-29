import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startBridge } from '../../bridge/server.mjs'
import { createTransport } from '../../bridge/managed/transport.mjs'
import { createSettingsStore, resolveSettingsSource } from '../../bridge/mcp/settings.mjs'
import { createRegistryClient } from '../../bridge/mcp/registry.mjs'
import { createTags } from '../../bridge/mcp/tags.mjs'
import { createMcpService } from '../../bridge/mcp/service.mjs'
import { marketRegistry, mcpGateway } from './mcp-fixture.mjs'

async function setupBridge(t, {
  fixtureOptions,
  settings,
  storeOptions,
  registryOptions,
  extendTransport,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mcp-bridge-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fixture = await marketRegistry(t, fixtureOptions)
  const file = join(root, 'settings.json')
  const doc = typeof settings === 'function'
    ? settings(fixture)
    : settings ?? {
      config: {
        mcpServers: {},
        mcpRegistries: { fixture: { url: fixture.origin } },
      },
    }
  await writeFile(file, JSON.stringify(doc, null, 2) + '\n')
  const store = createSettingsStore(resolveSettingsSource({ settingsFile: file, env: {} }), {
    lockDir: join(root, 'locks'),
    ...storeOptions,
  })
  const service = createMcpService({
    store,
    registry: createRegistryClient(registryOptions),
    tags: createTags(),
  })
  const miniCalls = []
  const transport = createTransport({
    cwd: root,
    baseUrl: 'http://127.0.0.1:8008',
    apiKey: randomUUID(),
    mcp: service,
    async fetch(url) {
      miniCalls.push(new URL(url).pathname)
      throw new Error('Mini must not be called by MCP routes')
    },
  })
  extendTransport?.(transport)
  const bridge = await startBridge({
    port: 0,
    cwd: root,
    transport,
    workspaceFile: join(root, 'workspace.json'),
  })
  t.after(() => bridge.close())
  const baseHeaders = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + bridge.pairingCode,
  }
  let instanceId = ''
  async function raw(method, body, { signal, headers } = {}) {
    return fetch(bridge.origin + '/api/' + method, {
      method: 'POST',
      headers: {
        ...baseHeaders,
        ...(instanceId ? { 'X-Peri-Instance': instanceId } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
      signal,
    })
  }
  const info = await raw('info', {})
  assert.equal(info.status, 200)
  instanceId = (await info.json()).instanceId
  async function post(method, body = {}, options = {}) {
    const response = await raw(method, body, options)
    const text = await response.text()
    let parsed
    try { parsed = text ? JSON.parse(text) : undefined } catch { parsed = text }
    return { status: response.status, body: parsed, headers: response.headers }
  }
  return {
    root,
    file,
    fixture,
    bridge,
    service,
    store,
    post,
    raw,
    miniCalls,
    instanceId,
    baseHeaders,
    readSettings: async () => JSON.parse(await readFile(file, 'utf8')),
    writeSettings: async (value) => writeFile(file, JSON.stringify(value, null, 2) + '\n'),
  }
}

test('bridge MCP flow uses local settings and loopback Registry with zero Mini MCP requests', async (t) => {
  const ctx = await setupBridge(t)
  const installed = await ctx.post('mcp', {})
  assert.equal(installed.status, 200)
  assert.deepEqual(installed.body, { writable: true, servers: [] })
  assert.deepEqual(ctx.miniCalls, [])

  const list = await ctx.post('mcp/market/list', {})
  assert.equal(list.status, 200)
  assert.equal(list.body.source, ctx.fixture.origin)
  assert.equal(list.body.sourceAlias, 'fixture')
  assert.equal(list.body.items.length, 3)
  assert.equal('sources' in list.body, false)
  assert.equal(JSON.stringify(list.body).includes('DEMO_TOKEN'), false)

  const detail = await ctx.post('mcp/market/detail', { name: '@demo/npm-docs', version: '1.4.0' })
  assert.equal(detail.status, 200)
  assert.equal(detail.body.sourceAlias, 'fixture')
  assert.equal(detail.body.install.allowed, true)
  assert.equal(detail.body.install.kind, 'npm')
  assert.equal(detail.body.install.suggestedName, 'npm-docs')
  assert.ok(detail.body.install.planTag.startsWith('mp1.'))
  assert.equal(JSON.stringify(detail.body).includes('headers'), false)
  assert.equal(JSON.stringify(detail.body).includes('env'), false)

  const blocked = await ctx.post('mcp/market/detail', { name: 'demo/needs-secret', version: '0.1.0' })
  assert.equal(blocked.status, 200)
  assert.equal(blocked.body.install.allowed, false)
  assert.equal(typeof blocked.body.install.reason, 'string')

  const receipt = await ctx.post('mcp/install', {
    name: '@demo/npm-docs',
    version: '1.4.0',
    localName: 'npm-docs-local',
    planTag: detail.body.install.planTag,
    sessionId: 'legacy-session-id',
  })
  assert.equal(receipt.status, 200)
  assert.deepEqual(receipt.body, {
    config: 'committed',
    outcome: 'installed',
    name: 'npm-docs-local',
    appliesTo: 'new_host_assemblies',
    runtime: {
      status: 'skipped',
      reason: '当前版本不提供会话热应用；配置会在新的宿主装配时生效。',
    },
  })
  assert.equal(ctx.miniCalls.length, 0)
  const settings = await ctx.readSettings()
  assert.ok(settings.config.mcpServers['npm-docs-local'])
  assert.equal('env' in settings.config.mcpServers['npm-docs-local'], false)
  assert.equal('headers' in settings.config.mcpServers['npm-docs-local'], false)

  const again = await ctx.post('mcp', {})
  assert.equal(again.status, 200)
  const row = again.body.servers.find((server) => server.name === 'npm-docs-local')
  assert.equal(row.canUninstall, true)
  assert.equal(row.registry.sourceAlias, 'fixture')
  assert.equal(row.registry.version, '1.4.0')
  assert.ok(row.entryTag.startsWith('me1.'))

  const check = await ctx.post('mcp/check', { localName: 'npm-docs-local' })
  assert.equal(check.status, 200)
  assert.equal(check.body.items[0].status, 'up_to_date')
  assert.equal(check.body.items[0].latestVersion, '1.4.0')

  const doctor = await ctx.post('mcp/doctor', {})
  assert.equal(doctor.status, 200)
  assert.equal(doctor.body.mode, 'static')
  assert.equal(doctor.body.roots[0].scope, 'global')
  const deep = await ctx.post('mcp/doctor', { localName: 'npm-docs-local', deep: true })
  assert.equal(deep.status, 200)
  assert.equal(deep.body.mode, 'deep')
  assert.ok(deep.body.roots[0].children.some((node) => node.mode === 'deep' && node.status === 'unknown'))

  const legacyRead = await ctx.post('mcp', { sessionId: 'does-not-exist' })
  assert.equal(legacyRead.status, 403)
  assert.equal(legacyRead.body.code, 'mcp_session_unsupported')
  const legacyDetail = await ctx.post('mcp', { sessionId: 'does-not-exist', serverName: 'docs' })
  assert.equal(legacyDetail.status, 403)
  assert.equal(legacyDetail.body.code, 'mcp_session_unsupported')
  assert.deepEqual(ctx.miniCalls, [])
})

test('bridge update, conflict, uninstall and idempotency flow over HTTP', async (t) => {
  const ctx = await setupBridge(t)
  const detail = await ctx.post('mcp/market/detail', { name: '@demo/npm-docs', version: '1.2.3' })
  assert.equal(detail.status, 200)
  const install = await ctx.post('mcp/install', {
    name: '@demo/npm-docs',
    version: '1.2.3',
    localName: 'npm-docs-local',
    planTag: detail.body.install.planTag,
  })
  assert.equal(install.status, 200)
  const settings = await ctx.readSettings()
  settings.config.mcpServers['npm-docs-local'].policy = { keep: true }
  await ctx.writeSettings(settings)

  const check = await ctx.post('mcp/check', { localName: 'npm-docs-local' })
  assert.equal(check.status, 200)
  assert.equal(check.body.items[0].status, 'update_available')
  assert.equal(check.body.items[0].latestVersion, '1.4.0')
  assert.equal(check.body.items[0].planTag.length < 512, true)
  const update = await ctx.post('mcp/update', {
    localName: 'npm-docs-local',
    version: '1.4.0',
    planTag: check.body.items[0].planTag,
    sessionId: 'legacy',
  })
  assert.equal(update.status, 200)
  assert.equal(update.body.config, 'committed')
  assert.equal(update.body.outcome, 'updated')
  assert.equal(update.body.fromVersion, '1.2.3')
  assert.equal(update.body.toVersion, '1.4.0')
  assert.equal(update.body.runtime.status, 'skipped')
  const afterUpdate = await ctx.readSettings()
  assert.deepEqual(afterUpdate.config.mcpServers['npm-docs-local'].policy, { keep: true })

  const repeat = await ctx.post('mcp/update', {
    localName: 'npm-docs-local',
    version: '1.4.0',
    planTag: check.body.items[0].planTag,
  })
  assert.equal(repeat.status, 200)
  assert.equal(repeat.body.config, 'unchanged')
  assert.equal(repeat.body.outcome, 'already_up_to_date')
  assert.equal(repeat.body.runtime.status, 'skipped')

  const row = (await ctx.post('mcp', {})).body.servers.find((server) => server.name === 'npm-docs-local')
  const conflict = await ctx.post('mcp/uninstall', {
    localName: 'npm-docs-local',
    entryTag: 'me1.' + 'b'.repeat(22),
  })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.body.code, 'mcp_config_conflict')
  const remove = await ctx.post('mcp/uninstall', {
    localName: 'npm-docs-local',
    entryTag: row.entryTag,
  })
  assert.equal(remove.status, 200)
  assert.equal(remove.body.outcome, 'removed')
  assert.equal(remove.body.runtime.status, 'skipped')
  const afterRemove = await ctx.readSettings()
  assert.deepEqual(afterRemove.config.mcpServers, {})
  const absent = await ctx.post('mcp/uninstall', {
    localName: 'npm-docs-local',
    entryTag: row.entryTag,
  })
  assert.equal(absent.status, 200)
  assert.equal(absent.body.config, 'unchanged')
  assert.equal(absent.body.outcome, 'already_absent')
  assert.equal(absent.body.runtime.status, 'skipped')
})

test('HTTP schema rejects unknown fields, paths, arbitrary URLs and oversized limits', async (t) => {
  const ctx = await setupBridge(t)
  const invalid = [
    ['mcp/market/list', { url: 'http://127.0.0.1:1' }],
    ['mcp/market/list', { path: '/etc/passwd' }],
    ['mcp/market/list', { source: 'https://evil.example.com' }],
    ['mcp/market/list', { q: 'a'.repeat(257) }],
    ['mcp/market/list', { cursor: 'c'.repeat(8193) }],
    ['mcp/market/detail', { name: '@demo/npm-docs', version: 'latest' }],
    ['mcp/market/detail', { name: '@demo/npm-docs', version: '1.4.0', url: 'https://x.example.com' }],
    ['mcp/market/detail', { name: '@demo/npm-docs', version: '1.4.0', source: 'https://evil.example.com' }],
    ['mcp/market/detail', { name: '', version: '1.4.0' }],
    ['mcp/install', {
      name: '@demo/npm-docs', version: '1.4.0', localName: 'ok', planTag: 'mp1.' + 'a'.repeat(600),
    }],
    ['mcp/install', {
      name: '@demo/npm-docs', version: '1.4.0', localName: 'peri', planTag: 'mp1.' + 'a'.repeat(40),
    }],
    ['mcp/install', {
      name: '@demo/npm-docs', version: '1.4.0', localName: 'L'.repeat(4097), planTag: 'mp1.x',
    }],
    ['mcp/install', {
      name: '@demo/npm-docs', version: '1.4.0', localName: 'ok', planTag: 'mp1.x', config: {},
    }],
    ['mcp/uninstall', { localName: 'ok', entryTag: 'e'.repeat(513) }],
    ['mcp/uninstall', { localName: 'ok', entryTag: 'me1.x', path: '/x' }],
    ['mcp/update', { localName: 'ok', version: 'latest', planTag: 'mp1.x' }],
    ['mcp/doctor', { deep: true }],
    ['mcp/doctor', { localName: 'ok', deep: 'yes' }],
    ['mcp/check', { localName: 'bad name' }],
    ['mcp', { serverName: 'docs' }],
    ['mcp', { sessionId: '' }],
    ['mcp', { sessionId: 's', unknown: 1 }],
  ]
  const requestsBefore = ctx.fixture.state.requests.length
  for (const [method, body] of invalid) {
    const result = await ctx.post(method, body)
    assert.equal(result.status, 400, method + ' ' + JSON.stringify(body))
    assert.equal(result.body.code, 'invalid_input', method + ' ' + JSON.stringify(body))
  }
  assert.equal(ctx.fixture.state.requests.length, requestsBefore)
  const badPlan = await ctx.post('mcp/install', {
    name: '@demo/npm-docs',
    version: '1.4.0',
    localName: 'ok',
    planTag: 'p',
  })
  assert.equal(badPlan.status, 409)
  assert.equal(badPlan.body.code, 'mcp_plan_changed')
  const unknown = await ctx.post('mcp/nope', {})
  assert.equal(unknown.status, 404)
})

test('MCP routes require POST, auth, origin/client, instance, JSON content type and bounded body', async (t) => {
  const ctx = await setupBridge(t)
  const origin = ctx.bridge.origin
  const auth = ctx.baseHeaders
  const getResponse = await fetch(origin + '/api/mcp', { method: 'GET', headers: auth })
  assert.equal(getResponse.status, 405)

  const unauthorized = await fetch(origin + '/api/mcp', {
    method: 'POST',
    headers: { ...auth, Authorization: 'Bearer wrong' },
    body: '{}',
  })
  assert.equal(unauthorized.status, 401)

  const badOrigin = await fetch(origin + '/api/mcp', {
    method: 'POST',
    headers: { ...auth, 'X-Peri-Instance': ctx.instanceId, Origin: 'http://evil.test', 'x-peri-client': 'nsh-1' },
    body: '{}',
  })
  assert.equal(badOrigin.status, 403)

  const wrongInstance = await fetch(origin + '/api/mcp', {
    method: 'POST',
    headers: { ...auth, 'X-Peri-Instance': 'other' },
    body: '{}',
  })
  assert.equal(wrongInstance.status, 409)

  const wrongType = await fetch(origin + '/api/mcp', {
    method: 'POST',
    headers: { ...auth, 'X-Peri-Instance': ctx.instanceId, 'Content-Type': 'text/plain' },
    body: '{}',
  })
  assert.equal(wrongType.status, 415)

  const badJson = await ctx.post('mcp', '{not json')
  assert.equal(badJson.status, 400)

  const tooLarge = await ctx.post('mcp', { q: 'x'.repeat(70_000) })
  assert.equal(tooLarge.status, 413)

  // Same-origin browser-style request with X-Peri-Client is accepted.
  const sameOrigin = await fetch(origin + '/api/mcp', {
    method: 'POST',
    headers: {
      ...auth,
      'X-Peri-Instance': ctx.instanceId,
      Origin: origin,
      'X-Peri-Client': 'nsh-1',
      'Sec-Fetch-Site': 'same-origin',
    },
    body: '{}',
  })
  assert.equal(sameOrigin.status, 200)
})

test('closing an MCP read aborts the upstream Registry request', { timeout: 5000 }, async (t) => {
  const entered = Promise.withResolvers()
  const closed = Promise.withResolvers()
  const slow = createServer((req, res) => {
    entered.resolve()
    res.on('close', () => closed.resolve())
  })
  slow.listen(0, '127.0.0.1')
  await once(slow, 'listening')
  t.after(() => { slow.closeAllConnections(); slow.close() })
  const origin = 'http://127.0.0.1:' + slow.address().port
  const ctx = await setupBridge(t, {
    settings: {
      config: {
        mcpServers: {},
        mcpRegistries: { slow: { url: origin } },
      },
    },
  })
  const controller = new AbortController()
  const pending = ctx.post('mcp/market/list', { q: '' }, { signal: controller.signal })
  await entered.promise
  controller.abort()
  await assert.rejects(pending, (error) => error.name === 'AbortError')
  await closed.promise
})

test('closing an MCP write does not cancel the committed settings write', { timeout: 5000 }, async (t) => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const ctx = await setupBridge(t, {
    storeOptions: {
      hooks: {
        async beforeRename() {
          entered.resolve()
          await release.promise
        },
      },
    },
  })
  const detail = await ctx.post('mcp/market/detail', { name: '@demo/npm-docs', version: '1.4.0' })
  const controller = new AbortController()
  const pending = ctx.post('mcp/install', {
    name: '@demo/npm-docs',
    version: '1.4.0',
    localName: 'write-survives',
    planTag: detail.body.install.planTag,
  }, { signal: controller.signal })
  await entered.promise
  controller.abort()
  await assert.rejects(pending, (error) => error.name === 'AbortError')
  release.resolve()
  let found
  for (let attempt = 0; attempt < 50; attempt++) {
    const installed = await ctx.post('mcp', {})
    found = installed.body.servers.find((server) => server.name === 'write-survives')
    if (found) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.ok(found)
  const settings = await ctx.readSettings()
  assert.ok(settings.config.mcpServers['write-survives'])
})

test('read-only settings report writable=false and reject writes with 403', async (t) => {
  const ctx = await setupBridge(t)
  const detail = await ctx.post('mcp/market/detail', { name: '@demo/npm-docs', version: '1.4.0' })
  await chmod(ctx.file, 0o444)
  try {
    const installed = await ctx.post('mcp', {})
    assert.equal(installed.status, 200)
    assert.equal(installed.body.writable, false)
    const read = await ctx.post('mcp/market/list', {})
    assert.equal(read.status, 200)
    const write = await ctx.post('mcp/install', {
      name: '@demo/npm-docs',
      version: '1.4.0',
      localName: 'readonly',
      planTag: detail.body.install.planTag,
    })
    assert.equal(write.status, 403)
    assert.equal(write.body.code, 'mcp_config_read_only')
  } finally {
    await chmod(ctx.file, 0o644)
  }
})

test('injected PERI_SWARM_SETTINGS_JSON is read-only even with an env path configured', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-inject-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const gateway = await mcpGateway(t)
  const settings = JSON.stringify({
    config: {
      mcpServers: {
        injected: { command: 'npx', args: ['-y', 'demo@1.0.0'] },
      },
    },
  })
  const bridge = await startBridge({
    port: 0,
    cwd: root,
    env: {
      ...gateway.env,
      PERI_SWARM_SETTINGS_JSON: settings,
      PERI_NSH_MCP_SETTINGS_PATH: join(root, 'should-not-be-used.json'),
    },
    workspaceFile: join(root, 'workspace.json'),
  })
  t.after(() => bridge.close())
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + bridge.pairingCode,
  }
  const info = await (await fetch(bridge.origin + '/api/info', {
    method: 'POST', headers, body: '{}',
  })).json()
  const post = async (method, body) => {
    const response = await fetch(bridge.origin + '/api/' + method, {
      method: 'POST',
      headers: { ...headers, 'X-Peri-Instance': info.instanceId },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  const installed = await post('mcp', {})
  assert.equal(installed.status, 200)
  assert.equal(installed.body.writable, false)
  assert.equal(installed.body.servers[0].name, 'injected')
  assert.equal(gateway.state.requests.some((req) => req.path.startsWith('/v1/peri/mcp/')), false)
})

test('startBridge mcpSettingsFile wiring constructs the local MCP service without Mini MCP routes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-wiring-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const gateway = await mcpGateway(t)
  const fixture = await marketRegistry(t)
  const file = join(root, 'settings.json')
  await writeFile(file, JSON.stringify({
    config: {
      mcpServers: {},
      mcpRegistries: { fixture: { url: fixture.origin } },
    },
  }))
  const bridge = await startBridge({
    port: 0,
    cwd: root,
    env: gateway.env,
    mcpSettingsFile: file,
    workspaceFile: join(root, 'workspace.json'),
  })
  t.after(() => bridge.close())
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + bridge.pairingCode,
  }
  const info = await (await fetch(bridge.origin + '/api/info', {
    method: 'POST', headers, body: '{}',
  })).json()
  const post = async (method, body) => {
    const response = await fetch(bridge.origin + '/api/' + method, {
      method: 'POST',
      headers: { ...headers, 'X-Peri-Instance': info.instanceId },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  const installed = await post('mcp', {})
  assert.equal(installed.status, 200)
  assert.equal(installed.body.writable, true)
  const list = await post('mcp/market/list', {})
  assert.equal(list.status, 200)
  assert.equal(list.body.sourceAlias, 'fixture')
  assert.equal(gateway.state.requests.some((req) => req.path.startsWith('/v1/peri/mcp/')), false)
})

test('startBridge mcpService option is used as the server-side MCP service', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mcp-service-inject-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const gateway = await mcpGateway(t)
  const file = join(root, 'settings.json')
  await writeFile(file, JSON.stringify({
    config: {
      mcpServers: { manual: { command: 'npx', args: ['-y', 'demo@1.0.0'] } },
      unknownConfig: { keep: true },
    },
  }))
  const store = createSettingsStore(resolveSettingsSource({ settingsFile: file, env: {} }), {
    lockDir: join(root, 'locks'),
  })
  const service = createMcpService({
    store,
    registry: createRegistryClient(),
    tags: createTags(),
  })
  t.after(() => service.close())
  const bridge = await startBridge({
    port: 0,
    cwd: root,
    env: gateway.env,
    mcpService: service,
    workspaceFile: join(root, 'workspace.json'),
  })
  t.after(() => bridge.close())
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + bridge.pairingCode,
  }
  const info = await (await fetch(bridge.origin + '/api/info', {
    method: 'POST', headers, body: '{}',
  })).json()
  const response = await fetch(bridge.origin + '/api/mcp', {
    method: 'POST',
    headers: { ...headers, 'X-Peri-Instance': info.instanceId },
    body: '{}',
  })
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.equal(body.writable, true)
  assert.equal(body.servers[0].name, 'manual')
  assert.equal(body.servers[0].canUninstall, false)
  assert.equal(gateway.state.requests.some((req) => req.path.startsWith('/v1/peri/mcp/')), false)
})

test('loopback HTTP MCP market detail, install, check plan and update work end to end over HTTP', async (t) => {
  const META = 'io.modelcontextprotocol.registry/official'
  const record = (version, isLatest) => ({
    server: {
      name: 'demo/local-http',
      title: 'Local HTTP',
      description: 'Local loopback MCP',
      version,
      remotes: [{ type: 'streamable-http', url: 'http://127.0.0.1:8080/mcp' }],
    },
    _meta: { [META]: { status: 'active', isLatest } },
  })
  const ctx = await setupBridge(t, {
    fixtureOptions: { records: [record('1.0.0', false), record('2.0.0', true)] },
  })
  const detail = await ctx.post('mcp/market/detail', { name: 'demo/local-http', version: '1.0.0' })
  assert.equal(detail.status, 200)
  assert.equal(detail.body.install.allowed, true)
  assert.equal(detail.body.install.kind, 'http')
  assert.equal(detail.body.install.targetDisplay, 'http://127.0.0.1:8080/mcp')
  assert.equal(detail.body.install.plan.targetDisplay, 'http://127.0.0.1:8080/mcp')
  assert.equal(detail.body.install.plan.identifier, 'http://127.0.0.1:8080/mcp')
  assert.equal(detail.body.source, ctx.fixture.origin)

  const install = await ctx.post('mcp/install', {
    name: 'demo/local-http',
    version: '1.0.0',
    localName: 'local-http',
    planTag: detail.body.install.planTag,
  })
  assert.equal(install.status, 200)
  assert.equal(install.body.outcome, 'installed')
  const settings = await ctx.readSettings()
  assert.equal(settings.config.mcpServers['local-http'].url, 'http://127.0.0.1:8080/mcp')

  const installed = await ctx.post('mcp', {})
  assert.equal(installed.status, 200)
  assert.equal(installed.body.servers[0].registry.source, ctx.fixture.origin)
  assert.equal(installed.body.servers[0].transport, 'streamable-http')

  const check = await ctx.post('mcp/check', { localName: 'local-http' })
  assert.equal(check.status, 200)
  assert.equal(check.body.items[0].status, 'update_available')
  assert.equal(check.body.items[0].plan.targetDisplay, 'http://127.0.0.1:8080/mcp')
  assert.equal(check.body.items[0].plan.transport, 'streamable-http')

  const update = await ctx.post('mcp/update', {
    localName: 'local-http',
    version: '2.0.0',
    planTag: check.body.items[0].planTag,
  })
  assert.equal(update.status, 200)
  assert.equal(update.body.outcome, 'updated')
  assert.equal(update.body.fromVersion, '1.0.0')
  assert.equal(update.body.toVersion, '2.0.0')
})

test('npm loopback registryBaseUrl is projected in detail and check plans over HTTP', async (t) => {
  const META = 'io.modelcontextprotocol.registry/official'
  const record = (version, isLatest) => ({
    server: {
      name: '@demo/npm-loop',
      title: 'NPM Loopback',
      description: 'Loopback registry',
      version,
      packages: [{
        registryType: 'npm',
        registryBaseUrl: 'http://127.0.0.1:4873/',
        identifier: '@demo/npm-loop',
        version,
        runtimeHint: 'npx',
        transport: { type: 'stdio' },
      }],
    },
    _meta: { [META]: { status: 'active', isLatest } },
  })
  const ctx = await setupBridge(t, {
    fixtureOptions: { records: [record('1.0.0', false), record('2.0.0', true)] },
  })
  const detail = await ctx.post('mcp/market/detail', { name: '@demo/npm-loop', version: '1.0.0' })
  assert.equal(detail.status, 200)
  assert.equal(detail.body.install.allowed, true)
  assert.equal(detail.body.install.kind, 'npm')
  assert.equal(detail.body.install.plan.registryBaseUrl, 'http://127.0.0.1:4873/')
  assert.ok(detail.body.install.plan.targetDisplay.includes('--registry=http://127.0.0.1:4873'))
  const install = await ctx.post('mcp/install', {
    name: '@demo/npm-loop',
    version: '1.0.0',
    localName: 'npm-loop',
    planTag: detail.body.install.planTag,
  })
  assert.equal(install.status, 200)
  const check = await ctx.post('mcp/check', { localName: 'npm-loop' })
  assert.equal(check.status, 200)
  assert.equal(check.body.items[0].status, 'update_available')
  assert.equal(check.body.items[0].plan.registryBaseUrl, 'http://127.0.0.1:4873/')
})

test('HTTP market rate limit returns Retry-After header and body without upstream text', async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '7' })
    res.end('{"error":"upstream-rate-secret"}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const origin = 'http://127.0.0.1:' + server.address().port
  const ctx = await setupBridge(t, {
    settings: { config: { mcpServers: {}, mcpRegistries: { rate: { url: origin } } } },
  })
  const result = await ctx.post('mcp/market/list', {})
  assert.equal(result.status, 429)
  assert.equal(result.headers.get('retry-after'), '7')
  assert.equal(result.body.code, 'mcp_market_rate_limited')
  assert.equal(result.body.retryAfter, 7)
  assert.equal(JSON.stringify(result.body).includes('upstream-rate-secret'), false)
})

test('MCP routes stay available while a chat turn is busy and MCP reads do not occupy the chat slot', { timeout: 5000 }, async (t) => {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const ctx = await setupBridge(t, {
    extendTransport(transport) {
      transport.send = async () => {
        entered.resolve()
        await release.promise
        return { sessionId: 's', text: 'ok', stopReason: 'end_turn' }
      }
    },
  })
  t.after(() => release.resolve())
  // An MCP read must not take the foreground slot used by send/prepare.
  const before = await ctx.post('mcp/market/list', {})
  assert.equal(before.status, 200)
  const sendResponse = await ctx.raw('send', {
    turnId: 'turn_input_busy', sessionId: 's', text: 'working',
  })
  assert.equal(sendResponse.status, 200)
  await entered.promise
  const installed = await ctx.post('mcp', {})
  assert.equal(installed.status, 200)
  const list = await ctx.post('mcp/market/list', {})
  assert.equal(list.status, 200)
  const detail = await ctx.post('mcp/market/detail', { name: '@demo/npm-docs', version: '1.4.0' })
  assert.equal(detail.status, 200)
  const busySend = await ctx.post('send', {
    turnId: 'turn_input_second', sessionId: 's', text: 'another',
  })
  assert.equal(busySend.status, 409)
  release.resolve()
  const text = await sendResponse.text()
  assert.ok(text.includes('"type":"done"'))
})

for (const [name, version] of [['@demo/npm-docs', '1.4.0'], ['demo/remote-docs', '2.0.0']]) {
  test('MCP settings only change enablement and loading policy for ' + name, async t => {
    const ctx = await setupBridge(t)
    const localName = 'docs'
    const detail = await ctx.post('mcp/market/detail', { name, version })
    const planTag = detail.body.install.planTag
    const install = await ctx.post('mcp/install', { name, version, localName, planTag })
    assert.equal(install.status, 200)
    const doc = await ctx.readSettings()
    const saved = doc.config.mcpServers[localName]
    const custom = name.startsWith('@')
      ? { env: { KEY: 'private-test-value' }, deferLoading: true }
      : { headers: { Authorization: 'private-test-value' } }
    Object.assign(saved, custom)
    await ctx.writeSettings(doc)
    const { entryTag } = (await ctx.post('mcp')).body.servers[0]
    const read = await ctx.post('mcp/settings', { localName })
    assert.equal(read.status, 200)
    const { configTag } = read.body
    assert.ok(configTag && configTag !== entryTag)
    assert.deepEqual(read.body, { name: localName, disabled: false, direct: false, configTag })
    const update = { localName, configTag, disabled: true, direct: true }
    for (const patch of [{ env: {} }, { url: 'https://invalid.test' }, { disabled: 0 }, { direct: 'yes' }, { sessionId: 's' }]) {
      assert.equal((await ctx.post('mcp/configure', { ...update, ...patch })).status, 400)
    }
    assert.equal((await ctx.post('mcp/configure', { ...update, configTag: entryTag })).status, 409)
    assert.equal((await ctx.post('mcp/uninstall', { localName, entryTag: configTag })).status, 409)
    const response = await ctx.post('mcp/configure', update)
    assert.equal(response.status, 200)
    assert.notEqual(response.body.configTag, configTag)
    assert.deepEqual(response.body, { name: localName, disabled: true, direct: true, configTag: response.body.configTag })
    const next = await ctx.readSettings()
    const spelling = 'deferLoading' in custom ? 'deferLoading' : 'defer_loading'
    assert.deepEqual(next.config.mcpServers[localName], { ...saved, disabled: true, [spelling]: false })
    assert.equal((await ctx.post('mcp/configure', update)).body.code, 'mcp_config_conflict')
    assert.equal((await ctx.post('mcp/uninstall', { localName, entryTag })).body.code, 'mcp_config_conflict')
    const enabled = await ctx.post('mcp/configure', { ...update, disabled: false, configTag: response.body.configTag })
    assert.equal(enabled.body.disabled, false)
    assert.equal(enabled.body.direct, true)
    assert.deepEqual(ctx.miniCalls, [])
  })
}

test('MCP policy cannot re-enable manual or modified commands', async t => {
  const ctx = await setupBridge(t)
  const localName = 'docs'
  const detail = await ctx.post('mcp/market/detail', { name: '@demo/npm-docs', version: '1.4.0' })
  await ctx.post('mcp/install', { name: '@demo/npm-docs', version: '1.4.0', localName, planTag: detail.body.install.planTag })
  const doc = await ctx.readSettings()
  doc.config.mcpServers.both = { ...doc.config.mcpServers.docs, url: 'https://example.com' }
  doc.config.mcpServers.policy = { ...doc.config.mcpServers.docs, disabled: 'false' }
  doc.config.mcpServers.docs.command = 'different-command'
  doc.config.mcpServers.manual = { url: 'https://example.com' }
  await ctx.writeSettings(doc)
  for (const key of [localName, 'both', 'policy']) {
    assert.equal((await ctx.post('mcp/settings', { localName: key })).body.code, 'mcp_custom_policy')
  }
  assert.equal((await ctx.post('mcp/settings', { localName: 'manual' })).body.code, 'mcp_not_registry_managed')
  assert.equal((await ctx.post('mcp/settings', { localName: 'missing' })).body.code, 'mcp_server_not_found')
  assert.deepEqual(await ctx.readSettings(), doc)
})
