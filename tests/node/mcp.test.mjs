import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { connect } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startBridge } from '../../bridge/server.mjs'
import { createTransport } from '../../bridge/managed/transport.mjs'
import { marketRegistry, mcpGateway, marketAlias, marketSource } from './mcp-fixture.mjs'

const baseUrl = 'http://127.0.0.1:8008'
const contract = { 'x-peri-swarm-contract': '1' }
const observedAt = '2026-01-02T03:04:05.000Z'
const json = (value, status = 200, headers = {}) =>
  Response.json(value, { status, headers: { ...contract, ...headers } })
const failure = (status, code, message = 'upstream-secret-body', headers = {}) =>
  json({ error: { code, message } }, status, headers)

const npmPlan = {
  kind: 'npm',
  registryType: 'npm',
  transport: 'stdio',
  registryBaseUrl: 'https://mcp-market.netlify.app/',
  identifier: '@demo/npm-docs',
  version: '1.4.0',
  runtimeHint: 'npx',
  targetDisplay: 'npx @demo/npm-docs@1.4.0',
  warnings: ['npm/stdio 候选将在 Mini 主机上运行本地包'],
  headers: { Authorization: 'Bearer plan-secret' },
  env: { TOKEN: 'plan-env-secret' },
  extra: 'plan-extra-secret',
}

const npmDetail = (overrides = {}) => ({
  source: marketSource,
  sourceAlias: marketAlias,
  name: '@demo/npm-docs',
  version: '1.4.0',
  title: 'NPM Docs (stdio)',
  description: 'Local npm documentation server',
  status: 'active',
  install: {
    allowed: true,
    suggestedName: 'npm-docs',
    transport: 'stdio',
    targetDisplay: 'npx @demo/npm-docs@1.4.0',
    planTag: 'plan-npm-docs-1.4.0',
    kind: 'npm',
    warnings: ['npm/stdio 候选将在 Mini 主机上运行本地包'],
    plan: npmPlan,
    headers: { 'X-Secret': 'install-secret' },
    env: { TOKEN: 'install-env-secret' },
    extra: 'install-extra-secret',
  },
  headers: { 'X-Secret': 'detail-secret' },
  env: { TOKEN: 'detail-env-secret' },
  secret: 'detail-top-secret',
  ...overrides,
})

const receipt = (outcome, extra = {}) => ({
  config: 'committed',
  outcome,
  name: 'npm-docs-local',
  appliesTo: 'new_host_assemblies',
  runtime: { status: 'applied', logicalId: 'logical', result: 'connected' },
  ...extra,
})

function makeApi(t, handler, { cwd = '/nsh-workspace' } = {}) {
  const apiKey = randomUUID()
  const workspace = createHash('sha256').update(cwd).digest('hex')
  const prefix = 'nsh-' + workspace + '-'
  const sessionId = prefix + '1700000000000-11111111-1111-4111-8111-111111111111'
  const sessionPath = '/v1/agents/sessions/' + sessionId
  const calls = []
  const session = (overrides = {}) => ({
    id: sessionId,
    logicalId: sessionId,
    object: 'agent.session',
    metadata: { nsh_workspace: workspace },
    environment: { type: 'none' },
    status: 'idle',
    lastItemSeq: 0,
    required_actions: [],
    last_active_at: 1700000000,
    ...overrides,
  })
  const api = createTransport({
    baseUrl,
    apiKey,
    cwd,
    async fetch(url, options) {
      const endpoint = new URL(url)
      assert.equal(endpoint.origin, baseUrl)
      assert.equal(options.headers.Authorization, 'Bearer ' + apiKey)
      assert.equal(options.headers['OpenAI-Beta'], 'agents=v1')
      assert.equal(options.headers['x-peri-swarm-expect'], '1')
      assert.equal(options.redirect, 'error')
      const body = options.body === undefined ? undefined : JSON.parse(options.body)
      const call = {
        method: options.method,
        path: endpoint.pathname,
        query: endpoint.searchParams,
        body,
        headers: options.headers,
        signal: options.signal,
      }
      calls.push(call)
      return handler(call, options)
    },
  })
  t.after(() => api.close())
  return { api, calls, sessionId, sessionPath, workspace, apiKey, session }
}

async function rejectsMcp(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.status, status)
    assert.equal(error.code, code)
    assert.ok(typeof error.message === 'string' && error.message.length > 0)
    return true
  })
}

function hanging(_call, options) {
  return new Promise((_, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
  })
}

function networkError(code) {
  return Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('socket failure'), { code }),
  })
}

test('installed read uses the fixed route and projects only whitelisted fields', async (t) => {
  const { api, calls } = makeApi(t, () => json({
    writable: true,
    servers: [{
      name: 'npm-docs-local',
      transport: 'stdio',
      disabled: false,
      canUninstall: true,
      entryTag: 'tag-npm-docs-local',
      registry: {
        registry: marketSource,
        sourceAlias: marketAlias,
        name: '@demo/npm-docs',
        version: '1.4.0',
        token: 'registry-secret',
      },
      headers: { Authorization: 'Bearer summary-secret' },
      env: { TOKEN: 'summary-env-secret' },
      rawAcp: { raw: 'acp-secret' },
      extra: 'summary-extra-secret',
    }],
    headers: { 'X-Secret': 'top-secret' },
    extra: 'top-extra-secret',
  }))
  const result = await api.mcp.installed()
  assert.deepEqual(result, {
    writable: true,
    servers: [{
      name: 'npm-docs-local',
      transport: 'stdio',
      disabled: false,
      canUninstall: true,
      entryTag: 'tag-npm-docs-local',
      registry: {
        source: marketSource,
        sourceAlias: marketAlias,
        name: '@demo/npm-docs',
        version: '1.4.0',
      },
    }],
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].path, '/v1/peri/mcp/installed')
  assert.equal(calls[0].headers.Accept, 'application/json')
  assert.equal(calls[0].headers['Content-Type'], undefined)
  const raw = JSON.stringify(result)
  for (const secret of ['secret', 'headers', 'env', 'rawAcp', 'extra']) assert.ok(!raw.includes(secret))
})

test('installed projection rejects bad schema and reports market errors on installed routes as mini bad response', async (t) => {
  const cases = [
    () => json({ writable: 'yes', servers: [] }),
    () => json({ writable: true, servers: {} }),
    () => json({ writable: true, servers: [{ name: 'x', transport: 'stdio', disabled: false, canUninstall: true, registry: { name: 'x' } }] }),
    () => json({ writable: true, servers: [{ name: 'x', transport: 'stdio', disabled: false }] }),
  ]
  for (const build of cases) {
    const { api } = makeApi(t, build)
    await rejectsMcp(api.mcp.installed(), 502, 'mcp_mini_bad_response')
  }
})

test('session lookup verifies workspace scope, maps sessionId to logicalId and projects summaries', async (t) => {
  const servers = [{
    name: 'docs',
    status: 'connected',
    transport: 'stdio',
    version: '1.4.0',
    toolCount: 2,
    resourceCount: 1,
    disabled: false,
    error: 'no\u0000tice\nline',
    registry: { registry: marketSource, sourceAlias: marketAlias, name: '@demo/npm-docs', version: '1.4.0' },
    headers: { Authorization: 'Bearer session-secret' },
    env: { TOKEN: 'session-env-secret' },
    rawAcp: { token: 'session-acp-secret' },
    extra: 'session-extra-secret',
  }]
  const { api, calls, sessionId, sessionPath, session } = makeApi(t, ({ path, query }) => {
    if (path === sessionPath) return json(session())
    if (path === '/v1/peri/mcp/sessions/' + sessionId) {
      assert.equal(query.get('serverName'), null)
      return json({ logicalId: sessionId, initPhase: 'ready', servers, truncated: false, secret: 'top' })
    }
    throw new Error('unexpected route ' + path)
  })
  const result = await api.mcp.session({ sessionId })
  assert.deepEqual(result, {
    logicalId: sessionId,
    initPhase: 'ready',
    servers: [{
      name: 'docs',
      status: 'connected',
      transport: 'stdio',
      version: '1.4.0',
      toolCount: 2,
      resourceCount: 1,
      disabled: false,
      error: 'noticeline',
      registry: {
        source: marketSource,
        sourceAlias: marketAlias,
        name: '@demo/npm-docs',
        version: '1.4.0',
      },
    }],
    truncated: false,
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].path, sessionPath)
  assert.equal(calls[1].method, 'GET')
  assert.equal(calls[1].path, '/v1/peri/mcp/sessions/' + sessionId)
  const raw = JSON.stringify(result)
  for (const secret of ['secret', 'headers', 'env', 'rawAcp', 'extra']) assert.ok(!raw.includes(secret))
})

test('session detail query projects whitelisted detail fields and sanitizes endpoints', async (t) => {
  const { api, calls, sessionId, sessionPath, session } = makeApi(t, ({ path, query }) => {
    if (path === sessionPath) return json(session())
    if (path === '/v1/peri/mcp/sessions/' + sessionId) {
      assert.equal(query.get('serverName'), 'docs local')
      return json({
        logicalId: sessionId,
        initPhase: 'ready',
        server: {
          name: 'docs',
          status: 'connected',
          transport: 'streamable-http',
          version: '2.0.0',
          toolCount: 1,
          resourceCount: 1,
          disabled: false,
          registry: { source: marketSource, name: 'demo/remote-docs', version: '2.0.0' },
          protocolVersion: '2025-06-18',
          connectedAt: observedAt,
          cached: true,
          endpoint: 'https://user:pass@docs.example.com/mcp?token=endpoint-secret#frag',
          tools: [{ name: 'search_docs', description: 'Search docs', inputSchema: { secret: 'schema-secret' }, headers: { A: 'b' } }],
          resources: [{ name: 'index', description: 'Docs index', uri: 'file:///secret' }],
          toolsTruncated: false,
          resourcesTruncated: false,
          headers: { Authorization: 'Bearer detail-secret' },
          env: { TOKEN: 'detail-env-secret' },
          rawAcp: { token: 'detail-acp-secret' },
          extra: 'detail-extra-secret',
        },
      })
    }
    throw new Error('unexpected route ' + path)
  })
  const result = await api.mcp.session({ sessionId, serverName: 'docs local' })
  assert.deepEqual(result, {
    logicalId: sessionId,
    initPhase: 'ready',
    server: {
      name: 'docs',
      status: 'connected',
      transport: 'streamable-http',
      version: '2.0.0',
      toolCount: 1,
      resourceCount: 1,
      disabled: false,
      registry: { source: marketSource, name: 'demo/remote-docs', version: '2.0.0' },
      protocolVersion: '2025-06-18',
      connectedAt: observedAt,
      cached: true,
      endpoint: 'https://docs.example.com',
      tools: [{ name: 'search_docs', description: 'Search docs' }],
      resources: [{ name: 'index', description: 'Docs index' }],
      toolsTruncated: false,
      resourcesTruncated: false,
    },
  })
  assert.equal(calls.length, 2)
  const raw = JSON.stringify(result)
  for (const secret of ['user:pass', 'token=', 'schema-secret', 'file://', 'detail-secret', 'detail-env-secret', 'rawAcp', 'extra']) {
    assert.ok(!raw.includes(secret))
  }
})

test('session scope failures reject with PERI_SCOPE before any MCP request', async (t) => {
  const foreign = makeApi(t, () => {
    throw new Error('fetch must not happen')
  })
  await rejectsMcp(foreign.api.mcp.session({ sessionId: 'not-a-session' }), 409, 'PERI_SCOPE')
  assert.equal(foreign.calls.length, 0)

  const moved = makeApi(t, ({ path }) => {
    if (path === '/v1/agents/sessions/' + moved.sessionId) return json(moved.session({ metadata: { nsh_workspace: 'moved' } }))
    throw new Error('MCP route must not be called after scope failure')
  })
  await rejectsMcp(moved.api.mcp.session({ sessionId: moved.sessionId }), 409, 'PERI_SCOPE')
  assert.equal(moved.calls.length, 1)
  assert.equal(moved.calls[0].path, '/v1/agents/sessions/' + moved.sessionId)
})

test('session errors keep scope and mapping semantics', async (t) => {
  const unknown = makeApi(t, () => failure(404, 'unknown_agent'))
  await rejectsMcp(unknown.api.mcp.session({ sessionId: unknown.sessionId }), 409, 'PERI_SCOPE')

  const raced = makeApi(t, ({ path }) => {
    if (path === raced.sessionPath) return json(raced.session())
    if (path === '/v1/peri/mcp/sessions/' + raced.sessionId) return failure(404, 'unknown_agent')
    throw new Error('unexpected')
  })
  await rejectsMcp(raced.api.mcp.session({ sessionId: raced.sessionId }), 404, 'unknown_agent')

  const mismatch = makeApi(t, ({ path }) => {
    if (path === mismatch.sessionPath) return json(mismatch.session())
    if (path === '/v1/peri/mcp/sessions/' + mismatch.sessionId) {
      return json({ logicalId: 'other', initPhase: 'ready', servers: [], truncated: false })
    }
    throw new Error('unexpected')
  })
  await rejectsMcp(mismatch.api.mcp.session({ sessionId: mismatch.sessionId }), 502, 'mcp_mini_bad_response')
})

test('market list forwards only safe query parameters and projects source alias and titles', async (t) => {
  let response = {
    source: marketSource,
    sourceAlias: marketAlias,
    items: [
      { name: 'demo/remote-docs', version: '2.0.0', description: 'Remote', status: 'active', title: 'Remote Docs', packages: [{ secret: 'x' }], headers: { A: 'b' } },
      { name: 'demo/needs-secret', version: '0.1.0', description: 'Blocked', status: 'deprecated' },
    ],
    nextCursor: 'cursor-2',
    secret: 'list-secret',
  }
  const { api, calls } = makeApi(t, () => json(response))
  const first = await api.mcp.marketList({})
  assert.deepEqual(first, {
    source: marketSource,
    sourceAlias: marketAlias,
    items: [
      { name: 'demo/remote-docs', version: '2.0.0', description: 'Remote', status: 'active', title: 'Remote Docs' },
      { name: 'demo/needs-secret', version: '0.1.0', description: 'Blocked', status: 'deprecated' },
    ],
    nextCursor: 'cursor-2',
  })
  assert.equal(calls[0].query.get('q'), null)
  assert.equal(calls[0].query.get('cursor'), null)
  await api.mcp.marketList({ q: '   ', cursor: undefined })
  assert.equal(calls[1].query.get('q'), null)
  await api.mcp.marketList({ q: 'docs', cursor: 'opus==1' })
  assert.equal(calls[2].query.get('q'), 'docs')
  assert.equal(calls[2].query.get('cursor'), 'opus==1')
  assert.ok(!JSON.stringify(first).includes('list-secret'))
  assert.ok(!JSON.stringify(first).includes('packages'))
  assert.ok(!JSON.stringify(first).includes('headers'))
  response = { source: marketSource, items: [] }
  assert.deepEqual(await api.mcp.marketList({}), { source: marketSource, items: [] })
})

test('market list errors and bad responses are classified', async (t) => {
  const short = makeApi(t, () => failure(400, 'invalid_input'))
  await rejectsMcp(short.api.mcp.marketList({ q: 'ab' }), 400, 'invalid_input')

  const badCases = [
    () => Response.json({ source: marketSource, items: [] }),
    () => new Response('<html>', { headers: { ...contract, 'content-type': 'text/html' } }),
    () => new Response('{bad', { headers: { ...contract, 'content-type': 'application/json' } }),
    () => json({ source: marketSource, items: [{ name: 'x', description: 'missing version', status: 'active' }] }),
    () => json({ source: marketSource, items: {}, nextCursor: 'x' }),
  ]
  for (const response of badCases) {
    const { api } = makeApi(t, response)
    await rejectsMcp(api.mcp.marketList({}), 502, 'mcp_market_bad_response')
  }
})

test('market detail projects npm/stdio plans, drops secrets and requires safe install metadata', async (t) => {
  const { api, calls } = makeApi(t, () => json(npmDetail()))
  const detail = await api.mcp.marketDetail({ name: '@demo/npm-docs', version: '1.4.0' })
  assert.deepEqual(detail, {
    source: marketSource,
    sourceAlias: marketAlias,
    name: '@demo/npm-docs',
    version: '1.4.0',
    title: 'NPM Docs (stdio)',
    description: 'Local npm documentation server',
    status: 'active',
    install: {
      allowed: true,
      suggestedName: 'npm-docs',
      transport: 'stdio',
      targetDisplay: 'npx @demo/npm-docs@1.4.0',
      planTag: 'plan-npm-docs-1.4.0',
      kind: 'npm',
      warnings: ['npm/stdio 候选将在 Mini 主机上运行本地包'],
      plan: {
        kind: 'npm',
        registryType: 'npm',
        transport: 'stdio',
        registryBaseUrl: 'https://mcp-market.netlify.app/',
        identifier: '@demo/npm-docs',
        version: '1.4.0',
        runtimeHint: 'npx',
        targetDisplay: 'npx @demo/npm-docs@1.4.0',
        warnings: ['npm/stdio 候选将在 Mini 主机上运行本地包'],
      },
    },
  })
  assert.equal(calls[0].path, '/v1/peri/mcp/market/detail')
  assert.equal(calls[0].query.get('name'), '@demo/npm-docs')
  assert.equal(calls[0].query.get('version'), '1.4.0')
  const raw = JSON.stringify(detail)
  for (const secret of ['secret', 'headers', 'env', 'extra']) assert.ok(!raw.includes(secret))

  const httpDetail = makeApi(t, () => json({
    ...npmDetail(),
    name: 'demo/remote-docs',
    version: '2.0.0',
    install: {
      allowed: true,
      suggestedName: 'remote-docs',
      planTag: 'plan-http',
      transport: 'streamable-http',
      kind: 'http',
      targetDisplay: 'https://docs.example.com/mcp',
      plan: {
        kind: 'http',
        transport: 'streamable-http',
        registryBaseUrl: marketSource + '/',
        identifier: 'https://docs.example.com/mcp',
        version: '2.0.0',
        targetDisplay: 'https://docs.example.com/mcp',
        warnings: ['warn'],
        headers: { Authorization: 'Bearer secret' },
        env: { TOKEN: 'secret' },
      },
    },
  }))
  const httpResult = await httpDetail.api.mcp.marketDetail({ name: 'demo/remote-docs', version: '2.0.0' })
  assert.equal(httpResult.install.kind, 'http')
  assert.deepEqual(httpResult.install.plan, {
    kind: 'http',
    transport: 'streamable-http',
    registryBaseUrl: 'https://mcp-market.netlify.app/',
    identifier: 'https://docs.example.com/mcp',
    version: '2.0.0',
    targetDisplay: 'https://docs.example.com/mcp',
    warnings: ['warn'],
  })
  assert.ok(!JSON.stringify(httpResult).includes('secret'))
})

test('market detail rejects unsafe allowed metadata and strips warnings bounds', async (t) => {
  for (const install of [
    { allowed: true, planTag: 'tag', transport: 'stdio' },
    { allowed: true, suggestedName: 'name', transport: 'stdio' },
    { allowed: true, suggestedName: '', planTag: 'tag', transport: 'stdio' },
    { allowed: true, suggestedName: 'name', planTag: '', transport: 'stdio' },
  ]) {
    const { api } = makeApi(t, () => json(npmDetail({ install })))
    await rejectsMcp(api.mcp.marketDetail({ name: 'x', version: '1.0.0' }), 502, 'mcp_market_bad_response')
  }
  const { api } = makeApi(t, () => json(npmDetail({
    install: {
      allowed: true,
      suggestedName: 'x',
      planTag: 'tag',
      warnings: Array.from({ length: 40 }, (_, i) => 'w' + i + '\u0007'),
      plan: {
        kind: 'npm',
        transport: 'stdio',
        targetDisplay: 't',
        warnings: Array.from({ length: 40 }, (_, i) => 'p' + i),
      },
    },
  })))
  const detail = await api.mcp.marketDetail({ name: 'x', version: '1.0.0' })
  assert.equal(detail.install.warnings.length, 16)
  assert.equal(detail.install.plan.warnings.length, 16)
  assert.ok(!JSON.stringify(detail).includes('\u0007'))
})

test('market detail sanitizes plan URL fields and rejects unsafe allowed plans', async (t) => {
  const unsafeInstall = {
    allowed: false,
    reason: '演示脱敏',
    suggestedName: 'x',
    planTag: 'tag',
    kind: 'http',
    transport: 'streamable-http',
    targetDisplay: 'https://synthuser:synthpass@docs.example.test/mcp?token=synthquery#synthfrag',
    plan: {
      kind: 'http',
      transport: 'streamable-http',
      registryBaseUrl: 'https://synthuser:synthpass@mcp-market.netlify.app/?token=synthquery#synthfrag',
      identifier: 'https://synthuser:synthpass@docs.example.test/mcp?token=synthquery#synthfrag',
      targetDisplay: 'https://synthuser:synthpass@docs.example.test/mcp?token=synthquery#synthfrag',
    },
  }
  const { api } = makeApi(t, () => json(npmDetail({ install: unsafeInstall })))
  const sanitized = await api.mcp.marketDetail({ name: 'x', version: '1.0.0' })
  assert.equal(sanitized.install.plan.registryBaseUrl, 'https://mcp-market.netlify.app/')
  assert.equal(sanitized.install.plan.identifier, 'https://docs.example.test/mcp')
  assert.equal(sanitized.install.plan.targetDisplay, 'https://docs.example.test/mcp')
  assert.equal(sanitized.install.targetDisplay, 'https://docs.example.test/mcp')
  const sanitizedText = JSON.stringify(sanitized)
  for (const secret of ['synthuser', 'synthpass', 'synthquery', 'synthfrag']) {
    assert.ok(!sanitizedText.includes(secret))
  }

  const npmCommand = {
    allowed: false,
    reason: '命令脱敏',
    planTag: 'tag',
    kind: 'npm',
    transport: 'stdio',
    plan: {
      kind: 'npm',
      registryType: 'npm',
      transport: 'stdio',
      registryBaseUrl: 'https://synthuser:synthpass@registry.example.test/?token=synthquery',
      identifier: '@demo/pkg',
      version: '1.0.0',
      runtimeHint: 'npx',
      targetDisplay: 'npx --registry=https://synthuser:synthpass@registry.example.test/pkg?token=synthquery#synthfrag @demo/pkg@1.0.0',
    },
  }
  const npmApi = makeApi(t, () => json(npmDetail({ install: npmCommand })))
  const npmSanitized = await npmApi.api.mcp.marketDetail({ name: 'x', version: '1.0.0' })
  assert.equal(npmSanitized.install.plan.registryBaseUrl, 'https://registry.example.test/')
  assert.equal(
    npmSanitized.install.plan.targetDisplay,
    'npx --registry=https://registry.example.test/pkg @demo/pkg@1.0.0',
  )
  const npmText = JSON.stringify(npmSanitized)
  for (const secret of ['synthuser', 'synthpass', 'synthquery', 'synthfrag']) {
    assert.ok(!npmText.includes(secret))
  }

  const unsafeSourceApi = makeApi(t, () => json({
    ...npmDetail({
      install: { allowed: false, reason: '来源脱敏' },
    }),
    source: 'https://synthuser:synthpass@mcp-market.netlify.app/catalog/?token=synthquery#synthfrag',
  }))
  const sourceDetail = await unsafeSourceApi.api.mcp.marketDetail({ name: 'x', version: '1.0.0' })
  assert.equal(sourceDetail.source, 'https://mcp-market.netlify.app/catalog')
  for (const secret of ['synthuser', 'synthpass', 'synthquery', 'synthfrag']) {
    assert.ok(!JSON.stringify(sourceDetail).includes(secret))
  }

  const safeHttpPlan = {
    kind: 'http',
    transport: 'streamable-http',
    identifier: 'https://docs.example.com/mcp',
    targetDisplay: 'https://docs.example.com/mcp',
  }
  const safeNpmPlan = {
    kind: 'npm',
    registryType: 'npm',
    transport: 'stdio',
    registryBaseUrl: 'https://mcp-market.netlify.app/',
    identifier: '@demo/npm-docs',
    version: '1.4.0',
    runtimeHint: 'npx',
    targetDisplay: 'npx @demo/npm-docs@1.4.0',
  }
  const installFor = (plan, extra = {}) => ({
    allowed: true,
    suggestedName: 'x',
    planTag: 'tag',
    kind: plan.kind,
    transport: plan.transport,
    targetDisplay: plan.targetDisplay,
    plan,
    ...extra,
  })
  const rejectedPlans = [
    installFor({ ...safeHttpPlan, transport: 'sse' }),
    installFor({ ...safeHttpPlan, targetDisplay: 'http://127.0.0.1:1/mcp', identifier: 'http://127.0.0.1:1/mcp' }),
    installFor({ ...safeHttpPlan, targetDisplay: 'https://synthuser:synthpass@docs.example.com/mcp' }),
    installFor({ ...safeHttpPlan, targetDisplay: 'https://docs.example.com/mcp?token=secret' }),
    installFor({ ...safeHttpPlan, targetDisplay: 'https://docs.example.com/mcp#frag' }),
    installFor(safeHttpPlan, { transport: 'sse' }),
    installFor(safeHttpPlan, { transport: 'stdio' }),
    installFor(safeHttpPlan, { kind: 'npm' }),
    installFor({ ...safeNpmPlan, transport: 'sse' }),
    installFor({ ...safeNpmPlan, registryBaseUrl: 'http://registry.example.test/' }),
    installFor({ ...safeNpmPlan, registryBaseUrl: 'https://synthuser:synthpass@registry.example.test/' }),
    installFor({ ...safeNpmPlan, registryBaseUrl: 'https://registry.example.test/?token=secret' }),
    installFor({ ...safeNpmPlan, identifier: 'https://registry.example.test/pkg' }),
    installFor({ ...safeNpmPlan, targetDisplay: 'npx --registry=http://registry.example.test @demo/pkg@1.0.0' }),
    installFor({ ...safeNpmPlan, targetDisplay: 'npx --registry=https://registry.example.test/?token=secret @demo/pkg@1.0.0' }),
    installFor(safeNpmPlan, { transport: 'streamable-http' }),
  ]
  for (const install of rejectedPlans) {
    const rejected = makeApi(t, () => json(npmDetail({ install })))
    await rejectsMcp(rejected.api.mcp.marketDetail({ name: 'x', version: '1.0.0' }), 502, 'mcp_market_bad_response')
  }
})

test('market detail maps not-found, invalid input and rate limits', async (t) => {
  const missing = makeApi(t, () => failure(404, 'mcp_market_not_found'))
  const error = await missing.api.mcp.marketDetail({ name: 'x', version: '1.0.0' }).catch((caught) => caught)
  assert.equal(error.status, 404)
  assert.equal(error.code, 'mcp_market_not_found')
  assert.ok(!error.message.includes('upstream-secret-body'))

  const invalid = makeApi(t, () => failure(400, 'invalid_input'))
  await rejectsMcp(invalid.api.mcp.marketDetail({ name: 'x', version: '1.0.0' }), 400, 'invalid_input')

  const limited = makeApi(t, () => failure(429, 'mcp_market_rate_limited', 'secret', { 'retry-after': '9999' }))
  const limitedError = await limited.api.mcp.marketDetail({ name: 'x', version: '1.0.0' }).catch((caught) => caught)
  assert.equal(limitedError.status, 429)
  assert.equal(limitedError.code, 'mcp_market_rate_limited')
  assert.equal(limitedError.retryAfter, 300)
})

test('error classification preserves whitelisted statuses/codes and never forwards upstream messages', async (t) => {
  const cases = [
    [400, 'invalid_input', 400, 'invalid_input'],
    [403, 'mcp_config_read_only', 403, 'mcp_config_read_only'],
    [403, 'mcp_session_unsupported', 403, 'mcp_session_unsupported'],
    [404, 'unknown_agent', 404, 'unknown_agent'],
    [404, 'mcp_server_not_found', 404, 'mcp_server_not_found'],
    [404, 'mcp_market_not_found', 404, 'mcp_market_not_found'],
    [409, 'mcp_session_not_live', 409, 'mcp_session_not_live'],
    [409, 'mcp_name_conflict', 409, 'mcp_name_conflict'],
    [409, 'mcp_config_conflict', 409, 'mcp_config_conflict'],
    [409, 'mcp_plan_changed', 409, 'mcp_plan_changed'],
    [409, 'mcp_write_busy', 409, 'mcp_write_busy'],
    [409, 'mcp_install_method_changed', 409, 'mcp_install_method_changed'],
    [422, 'mcp_not_installable', 422, 'mcp_not_installable'],
    [422, 'mcp_not_registry_managed', 422, 'mcp_not_registry_managed'],
    [502, 'mcp_market_unavailable', 502, 'mcp_market_unavailable'],
    [502, 'mcp_market_bad_response', 502, 'mcp_market_bad_response'],
    [502, 'mcp_catalog_unavailable', 502, 'mcp_catalog_unavailable'],
    [503, 'mcp_config_unavailable', 503, 'mcp_config_unavailable'],
    [503, 'mcp_market_disabled', 503, 'mcp_market_disabled'],
    [503, 'mcp_doctor_unavailable', 503, 'mcp_doctor_unavailable'],
    [504, 'mcp_market_timeout', 504, 'mcp_market_timeout'],
    [504, 'mcp_catalog_timeout', 504, 'mcp_catalog_timeout'],
    [504, 'mcp_write_outcome_unknown', 504, 'mcp_write_outcome_unknown'],
    [504, 'mcp_doctor_timeout', 504, 'mcp_doctor_timeout'],
  ]
  for (const [upstreamStatus, upstreamCode, status, code] of cases) {
    const { api } = makeApi(t, () => failure(upstreamStatus, upstreamCode, 'SECRET-MESSAGE'))
    const error = await api.mcp.installed().catch((caught) => caught)
    assert.equal(error.status, status, upstreamCode)
    assert.equal(error.code, code, upstreamCode)
    assert.ok(!error.message.includes('SECRET-MESSAGE'))
    assert.ok(/[\u4e00-\u9fff]/.test(error.message), upstreamCode)
  }
})

test('old Mini 404s, Mini 401 and unknown upstream errors map to bridge-level codes', async (t) => {
  const oldCases = [
    () => new Response('', { status: 404 }),
    () => Response.json({ error: { message: 'not found' } }, { status: 404 }),
    () => failure(404, 'some_unknown_code'),
    () => json({}, 404),
  ]
  for (const response of oldCases) {
    const { api } = makeApi(t, response)
    const error = await api.mcp.installed().catch((caught) => caught)
    assert.equal(error.status, 502)
    assert.equal(error.code, 'mcp_mini_unsupported')
    assert.ok(error.message.includes('mini-mcp-v1') || error.message.includes('升级'))
  }
  const auth = makeApi(t, () => failure(401, 'unauthorized'))
  const authError = await auth.api.mcp.installed().catch((caught) => caught)
  assert.equal(authError.status, 502)
  assert.equal(authError.code, 'mcp_mini_auth_failed')

  for (const response of [
    () => failure(500, 'internal_bogus', 'SECRET-MESSAGE'),
    () => failure(503, undefined, 'SECRET-MESSAGE'),
    () => failure(400, 'unexpected_code', 'SECRET-MESSAGE'),
  ]) {
    const { api } = makeApi(t, response)
    const error = await api.mcp.installed().catch((caught) => caught)
    assert.equal(error.status, 502)
    assert.equal(error.code, 'mcp_mini_error')
    assert.ok(!error.message.includes('SECRET-MESSAGE'))
  }
})

test('rate limits parse bounded Retry-After values', async (t) => {
  for (const [header, expected] of [['3600', 300], ['7', 7], ['0', 0], ['-1', undefined], ['soon', undefined]]) {
    const { api } = makeApi(t, () => failure(429, 'mcp_market_rate_limited', 'secret', header === undefined ? {} : { 'retry-after': header }))
    const error = await api.mcp.marketList({}).catch((caught) => caught)
    assert.equal(error.status, 429)
    assert.equal(error.code, 'mcp_market_rate_limited')
    assert.equal(error.retryAfter, expected)
  }
})

test('malformed successful responses fail closed per route kind', async (t) => {
  const malformed = [
    () => Response.json({ source: marketSource, items: [] }),
    () => new Response('{"source":"x","items":[]}', { headers: { ...contract, 'content-type': 'text/plain' } }),
    () => new Response('{bad', { headers: { ...contract, 'content-type': 'application/json' } }),
    () => json({ source: marketSource }),
  ]
  for (const response of malformed) {
    const market = makeApi(t, response)
    await rejectsMcp(market.api.mcp.marketList({}), 502, 'mcp_market_bad_response')
    const mini = makeApi(t, response)
    await rejectsMcp(mini.api.mcp.installed(), 502, 'mcp_mini_bad_response')
    const doctor = makeApi(t, response)
    await rejectsMcp(doctor.api.mcp.doctor({}), 502, 'mcp_mini_bad_response')
  }
})

test('network failures distinguish unavailable Mini from unknown write outcomes', async (t) => {
  for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH']) {
    const read = makeApi(t, () => { throw networkError(code) })
    await rejectsMcp(read.api.mcp.installed(), 502, 'mcp_mini_unavailable')
    const write = makeApi(t, () => { throw networkError(code) })
    await rejectsMcp(write.api.mcp.install({
      name: 'x', version: '1.0.0', localName: 'x', planTag: 'tag',
    }), 502, 'mcp_mini_unavailable')
  }
  const resetRead = makeApi(t, () => { throw networkError('ECONNRESET') })
  await rejectsMcp(resetRead.api.mcp.installed(), 502, 'mcp_mini_unavailable')
  for (const operation of [
    ['install', () => resetRead.api.mcp.install({ name: 'x', version: '1.0.0', localName: 'x', planTag: 'tag' })],
    ['uninstall', () => resetRead.api.mcp.uninstall({ localName: 'x', entryTag: 'tag' })],
    ['update', () => resetRead.api.mcp.update({ localName: 'x', version: '1.0.0', planTag: 'tag' })],
  ]) {
    await rejectsMcp(operation[1](), 504, 'mcp_write_outcome_unknown')
  }
})

test('read timeouts map by operation and write timeouts are outcome-unknown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const flush = () => new Promise((resolve) => setImmediate(resolve))
  const run = async (request, status, code) => {
    const started = request()
    await flush()
    t.mock.timers.tick(25_000)
    await rejectsMcp(started, status, code)
  }
  const hang = makeApi(t, hanging)
  await run(() => hang.api.mcp.installed(), 504, 'mcp_catalog_timeout')
  await run(() => hang.api.mcp.marketList({}), 504, 'mcp_market_timeout')
  await run(() => hang.api.mcp.marketDetail({ name: 'x', version: '1.0.0' }), 504, 'mcp_market_timeout')
  await run(() => hang.api.mcp.check({}), 504, 'mcp_market_timeout')
  await run(() => hang.api.mcp.doctor({}), 504, 'mcp_doctor_timeout')
  for (const call of [
    () => hang.api.mcp.install({ name: 'x', version: '1.0.0', localName: 'x', planTag: 'tag' }),
    () => hang.api.mcp.uninstall({ localName: 'x', entryTag: 'tag' }),
    () => hang.api.mcp.update({ localName: 'x', version: '1.0.0', planTag: 'tag' }),
  ]) {
    const started = call()
    await flush()
    t.mock.timers.tick(25_000)
    const error = await started.catch((caught) => caught)
    assert.equal(error.status, 504)
    assert.equal(error.code, 'mcp_write_outcome_unknown')
    assert.match(error.message, /重新读取配置/)
  }
  const sessionHang = makeApi(t, hanging)
  await run(() => sessionHang.api.mcp.session({ sessionId: sessionHang.sessionId }), 504, 'mcp_catalog_timeout')
  const mcpSessionHang = makeApi(t, (call, options) => {
    if (call.path === mcpSessionHang.sessionPath) return json(mcpSessionHang.session())
    return hanging(call, options)
  })
  await run(() => mcpSessionHang.api.mcp.session({ sessionId: mcpSessionHang.sessionId }), 504, 'mcp_catalog_timeout')
})

test('check projects up_to_date, update_available and unavailable items and forbids unsafe updates', async (t) => {
  const items = [
    {
      localName: 'npm-docs-local',
      registry: {
        registry: marketSource,
        sourceAlias: marketAlias,
        name: '@demo/npm-docs',
        version: '1.2.3',
        token: 'registry-secret',
      },
      status: 'up_to_date',
      installChanged: true,
      installMethodChanged: false,
      checkedAt: observedAt,
      headers: { Authorization: 'Bearer check-secret' },
      extra: 'check-extra-secret',
    },
    {
      localName: 'remote-docs',
      registry: { source: marketSource, name: 'demo/remote-docs', version: '2.0.0' },
      status: 'update_available',
      latestVersion: '2.1.0',
      planTag: 'plan-remote-2.1.0',
      plan: {
        kind: 'http',
        transport: 'streamable-http',
        identifier: 'https://docs.example.com/mcp',
        version: '2.1.0',
        targetDisplay: 'https://docs.example.com/mcp',
        warnings: ['remote update warning'],
        env: { TOKEN: 'plan-env-secret' },
      },
      installMethodChanged: true,
      checkedAt: observedAt,
      env: { TOKEN: 'check-env-secret' },
    },
    {
      localName: 'broken',
      registry: { source: marketSource, name: 'gone', version: '1.0.0' },
      status: 'unavailable',
      reason: '目录中找不到该条目',
    },
  ]
  const { api, calls } = makeApi(t, () => json({ observedAt, items, secret: 'check-top-secret' }))
  const result = await api.mcp.check({})
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].path, '/v1/peri/mcp/check')
  assert.equal(calls[0].query.get('localName'), null)
  assert.deepEqual(result, {
    observedAt,
    items: [
      {
        localName: 'npm-docs-local',
        registry: {
          source: marketSource,
          sourceAlias: marketAlias,
          name: '@demo/npm-docs',
          version: '1.2.3',
        },
        status: 'up_to_date',
        installChanged: true,
        installMethodChanged: false,
        checkedAt: observedAt,
      },
      {
        localName: 'remote-docs',
        registry: { source: marketSource, name: 'demo/remote-docs', version: '2.0.0' },
        status: 'update_available',
        latestVersion: '2.1.0',
        planTag: 'plan-remote-2.1.0',
        plan: {
          kind: 'http',
          transport: 'streamable-http',
          identifier: 'https://docs.example.com/mcp',
          version: '2.1.0',
          targetDisplay: 'https://docs.example.com/mcp',
          warnings: ['remote update warning'],
        },
        installMethodChanged: true,
        checkedAt: observedAt,
      },
      {
        localName: 'broken',
        registry: { source: marketSource, name: 'gone', version: '1.0.0' },
        status: 'unavailable',
        reason: '目录中找不到该条目',
      },
    ],
  })
  assert.ok(!JSON.stringify(result).includes('secret'))
  await api.mcp.check({ localName: 'npm-docs-local' })
  assert.equal(calls[1].path, '/v1/peri/mcp/check')
  assert.equal(calls[1].query.get('localName'), 'npm-docs-local')
})

test('check rejects update_available without latestVersion, planTag or plan and maps errors', async (t) => {
  const base = {
    localName: 'npm-docs-local',
    registry: { source: marketSource, name: '@demo/npm-docs', version: '1.2.3' },
  }
  for (const item of [
    { ...base, status: 'update_available', planTag: 'tag', plan: npmPlan },
    { ...base, status: 'update_available', latestVersion: '1.3.0', plan: npmPlan },
    { ...base, status: 'update_available', latestVersion: '1.3.0', planTag: 'tag' },
    { ...base, status: 'update_available', latestVersion: '', planTag: 'tag', plan: npmPlan },
  ]) {
    const { api } = makeApi(t, () => json({ observedAt, items: [item] }))
    await rejectsMcp(api.mcp.check({}), 502, 'mcp_mini_bad_response')
  }
  const missing = makeApi(t, () => failure(404, 'mcp_server_not_found'))
  await rejectsMcp(missing.api.mcp.check({ localName: 'gone' }), 404, 'mcp_server_not_found')
  const unmanaged = makeApi(t, () => failure(422, 'mcp_not_registry_managed'))
  await rejectsMcp(unmanaged.api.mcp.check({ localName: 'manual-local' }), 422, 'mcp_not_registry_managed')
})

test('doctor projects diagnostic trees, strips unknown fields and bounds depth and nodes', async (t) => {
  const node = (id, children) => ({
    id,
    instance: 'npm-docs-local',
    scope: 'global',
    transport: 'stdio',
    status: 'pass',
    blocking: false,
    message: 'ok message\u0007',
    remediation: 'remedy',
    observedAt,
    mode: 'static',
    ...(children && { children }),
    headers: { Authorization: 'Bearer doctor-secret' },
    env: { TOKEN: 'doctor-env-secret' },
    rawAcp: { raw: true },
    debug: { token: 'doctor-debug-secret' },
  })
  const deepChain = node('n1', [node('n2', [node('n3', [node('n4', [node('n5', [
    node('n6', [node('n7', [node('n8', [node('n9', [node('n10')])])])]),
  ])])])])])
  const manyRoots = Array.from({ length: 300 }, (_, i) => node('r' + i))
  const { api, calls } = makeApi(t, ({ path, query }) => {
    if (path !== '/v1/peri/mcp/doctor') throw new Error('unexpected')
    if (query.get('deep') === 'true') {
      return json({ mode: 'deep', observedAt, roots: [deepChain], secret: 'top-secret' })
    }
    return json({ mode: 'static', observedAt, roots: manyRoots.slice(0, 2), secret: 'top-secret' })
  })
  const staticReport = await api.mcp.doctor({})
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].path, '/v1/peri/mcp/doctor')
  assert.equal(calls[0].query.get('localName'), null)
  assert.equal(calls[0].query.get('deep'), null)
  assert.deepEqual(staticReport, {
    mode: 'static',
    observedAt,
    roots: [node('r0'), node('r1')].map(({ headers, env, rawAcp, debug, ...rest }) => ({
      ...rest,
      message: 'ok message',
    })),
  })
  assert.ok(!JSON.stringify(staticReport).includes('secret'))

  const deepReport = await api.mcp.doctor({ localName: 'npm-docs-local', deep: true })
  assert.equal(calls[1].query.get('localName'), 'npm-docs-local')
  assert.equal(calls[1].query.get('deep'), 'true')
  assert.equal(deepReport.mode, 'deep')
  let cursor = deepReport.roots[0]
  let depth = 1
  while (cursor.children?.length) {
    assert.equal(cursor.mode, 'static')
    cursor = cursor.children[0]
    depth++
  }
  assert.equal(depth, 8)
  assert.equal(cursor.id, 'n8')
  const deepJson = JSON.stringify(deepReport)
  for (const secret of ['doctor-secret', 'doctor-env-secret', 'doctor-debug-secret', 'top-secret', 'rawAcp']) {
    assert.ok(!deepJson.includes(secret))
  }
})

test('doctor bounds total node count to 256', async (t) => {
  const leaf = {
    id: 'leaf',
    status: 'pass',
    blocking: false,
    message: 'ok',
    observedAt,
    mode: 'static',
  }
  const roots = Array.from({ length: 300 }, (_, i) => ({ ...leaf, id: 'root-' + i }))
  const { api } = makeApi(t, () => json({ mode: 'static', observedAt, roots }))
  const result = await api.mcp.doctor({})
  assert.equal(result.roots.length, 256)
  assert.equal(result.roots[0].id, 'root-0')
  assert.equal(result.roots[255].id, 'root-255')
})

test('doctor rejects invalid structures and maps proposal error codes', async (t) => {
  const validNode = {
    id: 'root',
    status: 'pass',
    blocking: false,
    message: 'ok',
    observedAt,
    mode: 'static',
  }
  const badReports = [
    () => json({ mode: 'other', observedAt, roots: [] }),
    () => json({ mode: 'static', observedAt, roots: {} }),
    () => json({ mode: 'static', roots: [] }),
    () => json({ mode: 'static', observedAt, roots: [{ ...validNode, id: 42 }] }),
    () => json({ mode: 'static', observedAt, roots: [{ ...validNode, status: 'mystery' }] }),
    () => json({ mode: 'static', observedAt, roots: [{ ...validNode, blocking: 'no' }] }),
    () => json({ mode: 'static', observedAt, roots: [{ ...validNode, scope: 'other' }] }),
    () => json({ mode: 'static', observedAt, roots: [{ ...validNode, mode: 'other' }] }),
    () => json({ mode: 'static', observedAt, roots: [{ ...validNode, children: [{ ...validNode, status: 'bad' }] }] }),
  ]
  for (const response of badReports) {
    const { api } = makeApi(t, response)
    await rejectsMcp(api.mcp.doctor({}), 502, 'mcp_mini_bad_response')
  }
  for (const [status, code] of [
    [403, 'mcp_config_read_only'],
    [404, 'mcp_server_not_found'],
    [503, 'mcp_doctor_unavailable'],
    [504, 'mcp_doctor_timeout'],
  ]) {
    const { api } = makeApi(t, () => failure(status, code))
    await rejectsMcp(api.mcp.doctor({}), status, code)
  }
})

test('install projects receipts and sends only whitelisted fields', async (t) => {
  const cases = [
    ['install', { name: 'x', version: '1.0.0', localName: 'npm-docs-local', planTag: 'tag' },
      receipt('installed'), {
        config: 'committed', outcome: 'installed', name: 'npm-docs-local',
        appliesTo: 'new_host_assemblies',
        runtime: { status: 'applied', logicalId: 'logical', result: 'connected' },
      }],
    ['install', { name: 'x', version: '1.0.0', localName: 'npm-docs-local', planTag: 'tag' },
      { ...receipt('already_installed'), config: 'unchanged', runtime: { status: 'skipped', reason: 'already' } },
      {
        config: 'unchanged', outcome: 'already_installed', name: 'npm-docs-local',
        appliesTo: 'new_host_assemblies',
        runtime: { status: 'skipped', reason: 'already' },
      }],
    ['uninstall', { localName: 'npm-docs-local', entryTag: 'tag' },
      receipt('removed', { runtime: { status: 'pending', reason: 'waiting' } }),
      {
        config: 'committed', outcome: 'removed', name: 'npm-docs-local',
        appliesTo: 'new_host_assemblies',
        runtime: { status: 'pending', reason: 'waiting' },
      }],
    ['uninstall', { localName: 'npm-docs-local', entryTag: 'tag' },
      { ...receipt('already_absent'), config: 'unchanged', runtime: { status: 'skipped', reason: 'stale' } },
      {
        config: 'unchanged', outcome: 'already_absent', name: 'npm-docs-local',
        appliesTo: 'new_host_assemblies',
        runtime: { status: 'skipped', reason: 'stale' },
      }],
  ]
  for (const [method, input, upstream, expected] of cases) {
    const { api, calls } = makeApi(t, ({ path }) => {
      assert.equal(path, '/v1/peri/mcp/' + method)
      return json({ ...upstream, headers: { secret: 'receipt-header' }, env: { TOKEN: 'receipt-env' }, extra: 'receipt-extra' })
    })
    const result = await api.mcp[method](input)
    assert.deepEqual(result, expected)
    assert.equal(calls[0].method, 'POST')
    assert.deepEqual(calls[0].body, input)
    assert.ok(!JSON.stringify(result).includes('receipt-header'))
    assert.ok(!JSON.stringify(result).includes('receipt-env'))
  }
})

test('receipt validation is strict for operation outcomes and types', async (t) => {
  const bad = [
    ['install', { ...receipt('installed'), outcome: 'removed' }],
    ['install', { ...receipt('installed'), config: 'pending' }],
    ['install', { ...receipt('installed'), appliesTo: 'all' }],
    ['install', { ...receipt('installed'), runtime: { status: 'done' } }],
    ['install', { ...receipt('installed'), runtime: {} }],
    ['uninstall', { ...receipt('removed'), outcome: 'updated' }],
    ['update', { ...receipt('updated'), outcome: 'installed' }],
    ['update', { ...receipt('updated'), fromVersion: 2 }],
    ['install', { ...receipt('already_installed'), config: 'committed', runtime: { status: 'skipped' } }],
    ['install', { ...receipt('installed'), config: 'unchanged', runtime: { status: 'skipped' } }],
    ['install', { ...receipt('already_installed'), config: 'unchanged', runtime: { status: 'applied' } }],
    ['uninstall', { ...receipt('already_absent'), config: 'committed', runtime: { status: 'skipped' } }],
    ['uninstall', { ...receipt('removed'), config: 'unchanged', runtime: { status: 'skipped' } }],
    ['update', { ...receipt('already_up_to_date'), config: 'committed', runtime: { status: 'skipped' } }],
    ['update', { ...receipt('updated'), config: 'unchanged', runtime: { status: 'skipped' } }],
    ['update', { ...receipt('already_up_to_date'), config: 'unchanged', runtime: { status: 'pending' } }],
  ]
  for (const [method, payload] of bad) {
    const { api } = makeApi(t, () => json(payload))
    const input = method === 'uninstall'
      ? { localName: 'x', entryTag: 'tag' }
      : method === 'update'
        ? { localName: 'x', version: '1.0.0', planTag: 'tag' }
        : { name: 'x', version: '1.0.0', localName: 'x', planTag: 'tag' }
    await rejectsMcp(api.mcp[method](input), 502, 'mcp_mini_bad_response')
  }
})

test('install, uninstall and update resolve logicalId before writing and never send sessionId', async (t) => {
  const { api, calls, sessionId, sessionPath, session } = makeApi(t, ({ path }) => {
    if (path === sessionPath) return json(session())
    if (path === '/v1/peri/mcp/install') {
      return json(receipt('installed', { runtime: { status: 'applied', logicalId: sessionId } }))
    }
    if (path === '/v1/peri/mcp/uninstall') return json(receipt('removed'))
    if (path === '/v1/peri/mcp/update') {
      return json(receipt('updated', { fromVersion: '1.2.3', toVersion: '1.4.0' }))
    }
    throw new Error('unexpected ' + path)
  })
  const installed = await api.mcp.install({
    name: '@demo/npm-docs', version: '1.4.0', localName: 'npm-docs-local',
    planTag: 'plan', sessionId,
  })
  assert.equal(installed.outcome, 'installed')
  assert.equal(calls[0].path, sessionPath)
  assert.deepEqual(calls[1].path, '/v1/peri/mcp/install')
  assert.deepEqual(calls[1].body, {
    name: '@demo/npm-docs', version: '1.4.0', localName: 'npm-docs-local',
    planTag: 'plan', logicalId: sessionId,
  })
  assert.ok(!('sessionId' in calls[1].body))

  const uninstalled = await api.mcp.uninstall({ localName: 'npm-docs-local', entryTag: 'tag', sessionId })
  assert.equal(uninstalled.outcome, 'removed')
  assert.deepEqual(calls[3].body, { localName: 'npm-docs-local', entryTag: 'tag', logicalId: sessionId })

  const updated = await api.mcp.update({
    localName: 'npm-docs-local', version: '1.4.0', planTag: 'plan', sessionId,
  })
  assert.deepEqual(updated, {
    config: 'committed', outcome: 'updated', name: 'npm-docs-local',
    appliesTo: 'new_host_assemblies',
    runtime: { status: 'applied', logicalId: 'logical', result: 'connected' },
    fromVersion: '1.2.3', toVersion: '1.4.0',
  })
  assert.deepEqual(calls[5].body, {
    localName: 'npm-docs-local', version: '1.4.0', planTag: 'plan', logicalId: sessionId,
  })
})

test('write operations reject scope failures before sending any write request', async (t) => {
  for (const method of ['install', 'uninstall', 'update']) {
    const foreign = makeApi(t, () => {
      throw new Error('no request expected')
    })
    const input = method === 'install'
      ? { name: 'x', version: '1.0.0', localName: 'x', planTag: 'tag', sessionId: 'foreign' }
      : method === 'uninstall'
        ? { localName: 'x', entryTag: 'tag', sessionId: 'foreign' }
        : { localName: 'x', version: '1.0.0', planTag: 'tag', sessionId: 'foreign' }
    await rejectsMcp(foreign.api.mcp[method](input), 409, 'PERI_SCOPE')
    assert.equal(foreign.calls.length, 0)

    const moved = makeApi(t, ({ path }) => {
      if (path === moved.sessionPath) return json(moved.session({ metadata: { nsh_workspace: 'moved' } }))
      throw new Error('write must not be sent')
    })
    const scopedInput = { ...input, sessionId: moved.sessionId }
    await rejectsMcp(moved.api.mcp[method](scopedInput), 409, 'PERI_SCOPE')
    assert.equal(moved.calls.length, 1)
    assert.equal(moved.calls[0].path, moved.sessionPath)
  }
})

test('update reports updated/already_up_to_date receipts and maps update conflicts', async (t) => {
  const { api } = makeApi(t, () => json(receipt('updated', {
    fromVersion: '1.2.3', toVersion: '1.4.0',
    runtime: { status: 'applied', logicalId: 'logical', result: 'connected' },
  })))
  const updated = await api.mcp.update({ localName: 'npm-docs-local', version: '1.4.0', planTag: 'plan' })
  assert.equal(updated.outcome, 'updated')
  assert.equal(updated.fromVersion, '1.2.3')
  assert.equal(updated.toVersion, '1.4.0')

  const upToDate = makeApi(t, () => json({
    ...receipt('already_up_to_date'),
    config: 'unchanged',
    runtime: { status: 'skipped' },
    fromVersion: '1.4.0',
    toVersion: '1.4.0',
  }))
  const unchanged = await upToDate.api.mcp.update({
    localName: 'npm-docs-local', version: '1.4.0', planTag: 'plan',
  })
  assert.equal(unchanged.config, 'unchanged')
  assert.equal(unchanged.outcome, 'already_up_to_date')
  assert.equal(unchanged.runtime.status, 'skipped')

  for (const [status, code] of [
    [409, 'mcp_install_method_changed'],
    [409, 'mcp_plan_changed'],
    [409, 'mcp_write_busy'],
    [409, 'mcp_config_conflict'],
    [409, 'mcp_name_conflict'],
    [422, 'mcp_not_registry_managed'],
    [404, 'mcp_server_not_found'],
  ]) {
    const failed = makeApi(t, () => failure(status, code))
    await rejectsMcp(failed.api.mcp.update({
      localName: 'npm-docs-local', version: '1.4.0', planTag: 'plan',
    }), status, code)
  }
})

async function readStatus(response, expected, code) {
  const res = await response
  assert.equal(res.status, expected)
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null)
  const body = await res.json()
  if (expected >= 400) assert.ok(typeof body.error === 'string' && body.error.length > 0)
  if (code !== undefined) assert.equal(body.code, code)
  return { body, headers: res.headers, status: res.status }
}

function routeTransport(mcpOverrides = {}, transportOverrides = {}) {
  const calls = []
  const mcp = {
    async installed(signal) {
      calls.push({ name: 'mcp.installed', signal })
      return { writable: true, servers: [] }
    },
    async session(body, signal) {
      calls.push({ name: 'mcp.session', body, signal })
      return { logicalId: 'logical', initPhase: 'ready', servers: [], truncated: false }
    },
    async marketList(body, signal) {
      calls.push({ name: 'mcp.marketList', body, signal })
      return { source: marketSource, items: [] }
    },
    async marketDetail(body, signal) {
      calls.push({ name: 'mcp.marketDetail', body, signal })
      return {
        source: marketSource, name: 'x', version: '1.0.0', description: '',
        status: 'active', install: { allowed: false },
      }
    },
    async check(body, signal) {
      calls.push({ name: 'mcp.check', body, signal })
      return { observedAt, items: [] }
    },
    async doctor(body, signal) {
      calls.push({ name: 'mcp.doctor', body, signal })
      return { mode: 'static', observedAt, roots: [] }
    },
    async install(body) {
      calls.push({ name: 'mcp.install', body })
      return {
        config: 'committed', outcome: 'installed', name: body.localName,
        appliesTo: 'new_host_assemblies', runtime: { status: 'applied' },
      }
    },
    async uninstall(body) {
      calls.push({ name: 'mcp.uninstall', body })
      return {
        config: 'committed', outcome: 'removed', name: body.localName,
        appliesTo: 'new_host_assemblies', runtime: { status: 'applied' },
      }
    },
    async update(body) {
      calls.push({ name: 'mcp.update', body })
      return {
        config: 'committed', outcome: 'updated', name: body.localName,
        appliesTo: 'new_host_assemblies', runtime: { status: 'applied' },
      }
    },
    ...mcpOverrides,
  }
  return {
    calls,
    transport: {
      async close() {},
      async list() { return { sessions: [] } },
      async load(sessionId) { return { sessionId, messages: [] } },
      async prepare() { return { sessionId: 's' } },
      async send() {},
      async resume() {},
      async search() { return { sessionId: 's', messages: [] } },
      async contains() { return { sessionId: 's', matched: false } },
      async export() { return { sessionId: 's', messages: [] } },
      async cancel() { return { ok: true } },
      async permission() { return { ok: true } },
      async answer() { return { ok: true } },
      mcp,
      ...transportOverrides,
    },
  }
}

async function routeBridge(t, transport, args = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'peri-nsh-mcp-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bridge = await startBridge({
    port: 0,
    ...(transport && { transport }),
    dotFile: join(dir, 'workspaces.json'),
    ...args,
  })
  t.after(() => bridge.close())
  const baseHeaders = {
    'Content-Type': 'application/json',
    Origin: bridge.origin,
    'X-Peri-Client': 'nsh-1',
    Authorization: 'Bearer ' + bridge.pairingCode,
  }
  const headers = { ...baseHeaders }
  const post = (method, body = {}, extra = {}) => {
    const merged = { ...headers, ...(extra.headers ?? {}) }
    const { headers: _ignored, ...options } = extra
    return fetch(bridge.origin + '/api/' + method, {
      method: 'POST',
      headers: merged,
      body: JSON.stringify(body),
      ...options,
    })
  }
  const info = await post('info')
  const { instanceId } = await (await info.json())
  headers['X-Peri-Instance'] = instanceId
  return { bridge, origin: bridge.origin, headers, baseHeaders, instanceId, post }
}

function rawStatus(origin, path, headerLines, body = '{}') {
  return new Promise((resolve, reject) => {
    const url = new URL(origin)
    const socket = connect(Number(url.port), url.hostname)
    const lines = [
      `POST ${path} HTTP/1.1`,
      `Host: ${url.host}`,
      ...headerLines,
      `Content-Length: ${Buffer.byteLength(body)}`,
      'Connection: close',
      '',
      body,
    ].join('\r\n')
    let data = ''
    socket.once('connect', () => socket.write(lines))
    socket.on('data', (chunk) => {
      data += chunk.toString()
      if (data.includes('\r\n\r\n')) {
        socket.destroy()
        const match = /^HTTP\/1\.1 (\d{3})/.exec(data)
        if (match) resolve(Number(match[1]))
        else reject(new Error('bad raw response'))
      }
    })
    socket.once('error', reject)
  })
}

test('long local names follow Peri config authority without a 64-char cap', async (t) => {
  const longName = 'n'.repeat(200)
  const calls = []
  const { api } = makeApi(t, ({ path }) => {
    calls.push(path)
    if (path === '/v1/peri/mcp/check') {
      return json({
        observedAt,
        items: [{
          localName: longName,
          registry: { source: marketSource, name: '@demo/npm-docs', version: '1.4.0' },
          status: 'up_to_date',
        }],
      })
    }
    return json(receipt('installed', { name: longName }))
  })
  const check = await api.mcp.check({ localName: longName })
  assert.equal(check.items[0].localName, longName)
  const installed = await api.mcp.install({ name: 'x', version: '1.0.0', localName: longName, planTag: 't' })
  assert.equal(installed.name, longName)

  const { transport, calls: routed } = routeTransport()
  const { post } = await routeBridge(t, transport)
  await readStatus(post('mcp/install', {
    name: 'x', version: '1.0.0', localName: longName, planTag: 't',
  }), 200)
  assert.equal(routed.at(-1).body.localName, longName)
  for (const methodBody of [
    ['mcp/check', { localName: longName }],
    ['mcp/doctor', { localName: longName, deep: true }],
    ['mcp/update', { localName: longName, version: '1.0.0', planTag: 't' }],
    ['mcp/uninstall', { localName: longName, entryTag: 'tag' }],
  ]) {
    await readStatus(post(methodBody[0], methodBody[1]), 200)
  }
  for (const reserved of ['peri', 'PERI', 'workspace', 'Web', 'artifact', 'cron', 'monitor', 'workflow', 'kanban']) {
    await readStatus(post('mcp/check', { localName: reserved }), 400, 'invalid_input')
    await readStatus(post('mcp/install', {
      name: 'x', version: '1.0.0', localName: reserved, planTag: 't',
    }), 400, 'invalid_input')
  }
})

test('official peri-market mock matches registry shapes, metadata and official error semantics', async (t) => {
  const registry = await marketRegistry(t)
  const base = registry.origin
  const listResponse = await fetch(base + '/v0.1/servers?version=latest&limit=30')
  assert.equal(listResponse.status, 200)
  const list = await listResponse.json()
  assert.ok(Array.isArray(list.servers) && list.metadata)
  assert.equal(list.metadata.count, list.servers.length)
  for (const item of list.servers) {
    assert.ok(item.server && item._meta)
    const meta = item._meta['io.modelcontextprotocol.registry/official']
    assert.ok(meta)
    assert.equal(typeof meta.status, 'string')
    assert.equal(typeof meta.isLatest, 'boolean')
  }
  const npm = list.servers.find((item) => item.server.name === '@demo/npm-docs')
  assert.equal(npm.server.packages[0].registryType, 'npm')
  assert.ok(npm.server.packages[0].environmentVariables.some((entry) => typeof entry.isSecret === 'boolean'))
  assert.ok(!npm.server.packages[0].environmentVariables.some((entry) => 'secret' in entry))
  const remote = list.servers.find((item) => item.server.name === 'demo/remote-docs')
  assert.equal(remote.server.packages, undefined)
  assert.deepEqual(remote.server.remotes, [{ type: 'streamable-http', url: 'https://docs.example.com/mcp' }])

  const firstPageResponse = await fetch(base + '/v0.1/servers?version=latest&limit=1')
  const firstPage = await firstPageResponse.json()
  assert.equal(firstPage.metadata.count, 1)
  assert.equal(typeof firstPage.metadata.nextCursor, 'string')
  const secondPageResponse = await fetch(base + '/v0.1/servers?version=latest&limit=1&cursor=' +
    encodeURIComponent(firstPage.metadata.nextCursor))
  const secondPage = await secondPageResponse.json()
  assert.notEqual(secondPage.servers[0].server.name, firstPage.servers[0].server.name)

  const shortSearch = await fetch(base + '/v0.1/servers?search=ab')
  assert.equal(shortSearch.status, 422)
  const shortBody = await shortSearch.json()
  assert.equal(typeof shortBody.error, 'string')
  assert.equal('code' in shortBody, false)
  const badCursor = await fetch(base + '/v0.1/servers?cursor=not-a-cursor')
  assert.equal(badCursor.status, 422)
  assert.equal(typeof (await badCursor.json()).error, 'string')

  const missing = await fetch(base + '/v0.1/servers/demo%2Fmissing/versions/latest')
  assert.equal(missing.status, 404)
  assert.equal(typeof (await missing.json()).error, 'string')
  const write = await fetch(base + '/v0.1/servers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  assert.equal(write.status, 405)
  assert.equal(typeof (await write.json()).error, 'string')

  registry.state.unavailable = true
  const unavailable = await fetch(base + '/v0.1/servers?version=latest')
  assert.equal(unavailable.status, 503)
  const unavailableBody = await unavailable.json()
  assert.equal(typeof unavailableBody.error, 'string')
  assert.equal('code' in unavailableBody, false)
})

test('mock Mini translates official peri-market errors into Mini contract codes and bridge errors', async (t) => {
  const gateway = await mcpGateway(t)
  const { post } = await routeBridge(t, undefined, { env: gateway.env })
  await readStatus(post('mcp/market/list', { q: 'do' }), 400, 'invalid_input')
  assert.ok(gateway.registry.state.requests.some((request) =>
    request.path === '/v0.1/servers' && request.query.search === 'do' && request.query.version === 'latest'))
  await readStatus(post('mcp/market/detail', { name: 'demo/missing', version: '1.0.0' }), 404, 'mcp_market_not_found')
  await readStatus(post('mcp/market/list', { cursor: 'not-a-cursor' }), 400, 'invalid_input')
  gateway.registry.state.unavailable = true
  await readStatus(post('mcp/market/list', {}), 502, 'mcp_market_unavailable')
  gateway.registry.state.unavailable = false
  const healthy = await readStatus(post('mcp/market/list', {}), 200)
  assert.equal(healthy.body.sourceAlias, marketAlias)
  assert.equal(healthy.body.items[0].status, 'active')
})

test('MCP routes enforce strict schemas with invalid_input and do not dispatch bad bodies', async (t) => {
  const { transport, calls } = routeTransport()
  const { origin, headers, post } = await routeBridge(t, transport)
  const invalid = [
    ['mcp', { extra: true }],
    ['mcp', { sessionId: '' }],
    ['mcp', { sessionId: 42 }],
    ['mcp', { sessionId: 'bad\nid' }],
    ['mcp', { serverName: 'docs' }],
    ['mcp', { sessionId: 's', serverName: '' }],
    ['mcp', { sessionId: 's', serverName: 'x'.repeat(257) }],
    ['mcp', { sessionId: 's', serverName: 'a\nb' }],
    ['mcp/market/list', { q: 42 }],
    ['mcp/market/list', { q: null }],
    ['mcp/market/list', { q: 'x'.repeat(257) }],
    ['mcp/market/list', { q: 'a\nb' }],
    ['mcp/market/list', { cursor: '' }],
    ['mcp/market/list', { cursor: 42 }],
    ['mcp/market/list', { cursor: 'x'.repeat(8193) }],
    ['mcp/market/list', { cursor: 'a\nb' }],
    ['mcp/market/list', { q: 'ok', extra: 1 }],
    ['mcp/market/detail', {}],
    ['mcp/market/detail', { name: 'x' }],
    ['mcp/market/detail', { version: '1.0.0' }],
    ['mcp/market/detail', { name: '', version: '1.0.0' }],
    ['mcp/market/detail', { name: 'x'.repeat(257), version: '1.0.0' }],
    ['mcp/market/detail', { name: 'x\n', version: '1.0.0' }],
    ['mcp/market/detail', { name: 'x', version: '' }],
    ['mcp/market/detail', { name: 'x', version: 'latest' }],
    ['mcp/market/detail', { name: 'x', version: 'LATEST' }],
    ['mcp/market/detail', { name: 'x', version: '1.0 0' }],
    ['mcp/market/detail', { name: 'x', version: '1.0\n' }],
    ['mcp/market/detail', { name: 'x', version: '1.0.0', extra: true }],
    ['mcp/check', { localName: 'bad name' }],
    ['mcp/check', { localName: 'peri' }],
    ['mcp/check', { localName: 'Workspace' }],
    ['mcp/check', { localName: 5 }],
    ['mcp/check', { localName: '' }],
    ['mcp/check', { extra: 1 }],
    ['mcp/doctor', { deep: true }],
    ['mcp/doctor', { deep: 'true' }],
    ['mcp/doctor', { deep: 1 }],
    ['mcp/doctor', { localName: 'bad name' }],
    ['mcp/doctor', { localName: 'ok', extra: 1 }],
    ['mcp/install', {}],
    ['mcp/install', { name: 'x', version: '1.0.0', localName: 'ok', planTag: 't', extra: 1 }],
    ['mcp/install', { name: 'x', version: '1.0.0', localName: 'bad name', planTag: 't' }],
    ['mcp/install', { name: 'x', version: '1.0.0', localName: 'peri', planTag: 't' }],
    ['mcp/install', { name: 'x', version: '1.0.0', localName: 'KANBAN', planTag: 't' }],
    ['mcp/install', { name: '', version: '1.0.0', localName: 'ok', planTag: 't' }],
    ['mcp/install', { name: 'x'.repeat(257), version: '1.0.0', localName: 'ok', planTag: 't' }],
    ['mcp/install', { name: 'x\n', version: '1.0.0', localName: 'ok', planTag: 't' }],
    ['mcp/install', { name: 'x', version: 'latest', localName: 'ok', planTag: 't' }],
    ['mcp/install', { name: 'x', version: '1 0', localName: 'ok', planTag: 't' }],
    ['mcp/install', { name: 'x', version: '1.0\n', localName: 'ok', planTag: 't' }],
    ['mcp/install', { name: 'x', version: '1.0.0', localName: 'ok', planTag: '' }],
    ['mcp/install', { name: 'x', version: '1.0.0', localName: 'ok', planTag: 't'.repeat(513) }],
    ['mcp/install', { name: 'x', version: '1.0.0', localName: 'ok', planTag: 't\n' }],
    ['mcp/install', { name: 'x', version: '1.0.0', localName: 'ok', planTag: 't', sessionId: '' }],
    ['mcp/install', { name: 'x', version: '1.0.0', localName: 'ok', planTag: 't', sessionId: 'bad\nid' }],
    ['mcp/uninstall', {}],
    ['mcp/uninstall', { localName: 'bad name', entryTag: 'tag' }],
    ['mcp/uninstall', { localName: 'ok', entryTag: '' }],
    ['mcp/uninstall', { localName: 'ok', entryTag: 'x'.repeat(513) }],
    ['mcp/uninstall', { localName: 'ok', entryTag: 't\n' }],
    ['mcp/uninstall', { localName: 'ok', entryTag: 'tag', extra: 1 }],
    ['mcp/update', {}],
    ['mcp/update', { localName: 'bad name', version: '1.0.0', planTag: 't' }],
    ['mcp/update', { localName: 'ok', version: 'latest', planTag: 't' }],
    ['mcp/update', { localName: 'ok', version: '1.0 0', planTag: 't' }],
    ['mcp/update', { localName: 'ok', version: '', planTag: 't' }],
    ['mcp/update', { localName: 'ok', version: '1.0.0', planTag: '' }],
    ['mcp/update', { localName: 'ok', version: '1.0.0', planTag: 't\n' }],
    ['mcp/update', { localName: 'ok', version: '1.0.0', planTag: 't', sessionId: 'bad\nid' }],
    ['mcp/update', { localName: 'ok', version: '1.0.0', planTag: 't', extra: 1 }],
  ]
  for (const [method, body] of invalid) {
    const before = calls.length
    const { body: result } = await readStatus(post(method, body), 400, 'invalid_input')
    assert.ok(!result.error.includes('stack'))
    assert.equal(calls.length, before, method + ' ' + JSON.stringify(body))
  }
  const badJson = await readStatus(fetch(origin + '/api/mcp', {
    method: 'POST',
    headers,
    body: '{"incomplete":',
  }), 400, 'invalid_input')
  assert.ok(badJson.body.error)
  assert.equal(calls.length, 0)
})

test('MCP routes require POST, auth, origin/client, instance, JSON and unique headers', async (t) => {
  const { transport, calls } = routeTransport()
  const { origin, headers, baseHeaders, instanceId, post } = await routeBridge(t, transport)
  const wrongMethod = await fetch(origin + '/api/mcp', { method: 'GET', headers })
  await readStatus(wrongMethod, 405)

  await readStatus(post('mcp', {}, { headers: { Authorization: 'Bearer wrong' } }), 401)
  await readStatus(post('mcp', {}, { headers: { Origin: 'http://localhost' } }), 403)
  await readStatus(post('mcp', {}, { headers: { 'X-Peri-Client': 'bad' } }), 403)
  await readStatus(post('mcp', {}, { headers: { Origin: 'null' } }), 403)
  await readStatus(post('mcp', {}, { headers: { 'sec-fetch-site': 'cross-site' } }), 403)
  await readStatus(post('mcp', {}, { headers: { 'Content-Type': 'text/plain' } }), 415)
  await readStatus(post('mcp', {}, { headers: { 'Content-Encoding': 'gzip' } }), 415)
  await readStatus(post('mcp', {}, { headers: { 'X-Peri-Instance': 'stale' } }), 409)
  await readStatus(post('mcp', {}, { headers: { 'X-Peri-Instance': '' } }), 409)
  await readStatus(post('mcp/install', { name: 'x', version: '1.0.0', localName: 'x', planTag: 't' },
    { headers: { Authorization: 'Bearer wrong' } }), 401)
  await readStatus(post('mcp/doctor', { deep: true }, { headers: { 'X-Peri-Instance': 'stale' } }), 409)
  await readStatus(post('mcp/unknown', {}), 404)
  await readStatus(post('tools', { sessionId: 's' }), 404)
  assert.deepEqual((await readStatus(post('load', { sessionId: 's' }), 200)).body, {
    sessionId: 's', messages: [],
  })

  const duplicateAuth = await rawStatus(origin, '/api/mcp', [
    'Content-Type: application/json',
    `Origin: ${origin}`,
    'X-Peri-Client: nsh-1',
    `Authorization: Bearer ${baseHeaders.Authorization.slice('Bearer '.length)}`,
    `Authorization: Bearer ${baseHeaders.Authorization.slice('Bearer '.length)}`,
    `X-Peri-Instance: ${instanceId}`,
  ])
  assert.equal(duplicateAuth, 400)
  const duplicateOrigin = await rawStatus(origin, '/api/mcp', [
    'Content-Type: application/json',
    `Origin: ${origin}`,
    `Origin: ${origin}`,
    'X-Peri-Client: nsh-1',
    `Authorization: ${baseHeaders.Authorization}`,
    `X-Peri-Instance: ${instanceId}`,
  ])
  assert.equal(duplicateOrigin, 400)

  const native = await fetch(origin + '/api/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: baseHeaders.Authorization,
      'X-Peri-Instance': instanceId,
    },
    body: '{}',
  })
  await readStatus(native, 200)
  assert.equal(calls.length, 1)
})

test('MCP routes work while a chat turn is busy and MCP reads never set the busy slot', async (t) => {
  const sendEntered = Promise.withResolvers()
  const releaseSend = Promise.withResolvers()
  const readEntered = Promise.withResolvers()
  const releaseRead = Promise.withResolvers()
  const writeEntered = Promise.withResolvers()
  const releaseWrite = Promise.withResolvers()
  let holdRead = false
  let holdWrite = false
  const { transport } = routeTransport({
    async installed() {
      if (!holdRead) return { writable: true, servers: [] }
      readEntered.resolve()
      await releaseRead.promise
      return { writable: true, servers: [] }
    },
    async install(body) {
      if (!holdWrite) {
        return {
          config: 'committed', outcome: 'installed', name: body.localName,
          appliesTo: 'new_host_assemblies', runtime: { status: 'applied' },
        }
      }
      writeEntered.resolve()
      await releaseWrite.promise
      return {
        config: 'committed', outcome: 'installed', name: body.localName,
        appliesTo: 'new_host_assemblies', runtime: { status: 'applied' },
      }
    },
  }, {
    async send({ signal }) {
      sendEntered.resolve()
      await releaseSend.promise
      signal.throwIfAborted()
      return { sessionId: 's', text: 'ok', stopReason: 'end_turn' }
    },
  })
  const { post } = await routeBridge(t, transport)
  const stream = await post('send', { sessionId: 's', turnId: 'turn1', text: 'hello' })
  await sendEntered.promise
  await readStatus(post('mcp', {}), 200)
  await readStatus(post('mcp/market/list', {}), 200)
  await readStatus(post('mcp/install', { name: 'x', version: '1.0.0', localName: 'x', planTag: 't' }), 200)
  await readStatus(post('prepare', {}), 409)
  releaseSend.resolve()
  await stream.text()

  await readStatus(post('prepare', {}), 200)

  holdRead = true
  const slowRead = post('mcp', {})
  await readEntered.promise
  await readStatus(post('prepare', {}), 200)
  releaseRead.resolve()
  await readStatus(slowRead, 200)

  holdWrite = true
  const slowWrite = post('mcp/install', {
    name: 'x', version: '1.0.0', localName: 'x', planTag: 't',
  })
  await writeEntered.promise
  await readStatus(post('prepare', {}), 200)
  releaseWrite.resolve()
  await readStatus(slowWrite, 200)
})

test('closing an MCP read aborts the upstream request and a closed write response is not treated as cancellation', async (t) => {
  const readEntered = Promise.withResolvers()
  const readAborted = Promise.withResolvers()
  let readSignal
  const readTransport = createTransport({
    cwd: process.cwd(), apiKey: randomUUID(), baseUrl,
    fetch: async (url, options) => {
      assert.equal(new URL(url).pathname, '/v1/peri/mcp/installed')
      readSignal = options.signal
      readEntered.resolve()
      return new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => {
          readAborted.resolve()
          reject(options.signal.reason)
        }, { once: true })
      })
    },
  })
  const readBridge = await routeBridge(t, readTransport)
  const readController = new AbortController()
  const readRequest = fetch(readBridge.origin + '/api/mcp', {
    method: 'POST', headers: readBridge.headers, body: '{}', signal: readController.signal,
  })
  await readEntered.promise
  readController.abort()
  await assert.rejects(readRequest, { name: 'AbortError' })
  await readAborted.promise
  assert.equal(readSignal.aborted, true)

  const writeCases = [
    {
      route: '/api/mcp/install',
      path: '/v1/peri/mcp/install',
      body: { name: 'x', version: '1.0.0', localName: 'x', planTag: 'tag' },
      receipt: {
        config: 'committed', outcome: 'installed', name: 'x',
        appliesTo: 'new_host_assemblies', runtime: { status: 'applied' },
      },
    },
    {
      route: '/api/mcp/uninstall',
      path: '/v1/peri/mcp/uninstall',
      body: { localName: 'x', entryTag: 'tag' },
      receipt: {
        config: 'committed', outcome: 'removed', name: 'x',
        appliesTo: 'new_host_assemblies', runtime: { status: 'applied' },
      },
    },
    {
      route: '/api/mcp/update',
      path: '/v1/peri/mcp/update',
      body: { localName: 'x', version: '1.0.0', planTag: 'tag' },
      receipt: {
        config: 'committed', outcome: 'updated', name: 'x',
        appliesTo: 'new_host_assemblies', runtime: { status: 'applied' },
      },
    },
  ]
  for (const operation of writeCases) {
    const writeEntered = Promise.withResolvers()
    const releaseWrite = Promise.withResolvers()
    let writeSignal
    const writeTransport = createTransport({
      cwd: process.cwd(), apiKey: randomUUID(), baseUrl,
      fetch: async (url, options) => {
        assert.equal(new URL(url).pathname, operation.path)
        writeSignal = options.signal
        writeEntered.resolve()
        await releaseWrite.promise
        return json(operation.receipt)
      },
    })
    const writeBridge = await routeBridge(t, writeTransport)
    const writeController = new AbortController()
    const writeRequest = fetch(writeBridge.origin + operation.route, {
      method: 'POST',
      headers: writeBridge.headers,
      body: JSON.stringify(operation.body),
      signal: writeController.signal,
    })
    await writeEntered.promise
    writeController.abort()
    await assert.rejects(writeRequest, { name: 'AbortError' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(writeSignal.aborted, false)
    releaseWrite.resolve()
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(writeSignal.aborted, false)
    const info = await fetch(writeBridge.origin + '/api/info', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: writeBridge.origin,
        'X-Peri-Client': 'nsh-1',
        Authorization: writeBridge.headers.Authorization,
        'X-Peri-Instance': writeBridge.instanceId,
      },
      body: '{}',
    })
    await readStatus(info, 200)
  }
})

test('bridge routes expose Retry-After, classify Mini errors and preserve PERI_SCOPE', async (t) => {
  const calls = []
  const rateTransport = createTransport({
    cwd: process.cwd(), apiKey: randomUUID(), baseUrl,
    fetch: async (url, options) => {
      const path = new URL(url).pathname
      calls.push(path)
      if (path === '/v1/peri/mcp/market/servers') {
        return failure(429, 'mcp_market_rate_limited', 'SECRET-UPSTREAM', { 'retry-after': '900' })
      }
      if (path === '/v1/peri/mcp/installed') return failure(401, 'unauthorized', 'SECRET-UPSTREAM')
      if (path === '/v1/peri/mcp/check') return new Response('', { status: 404 })
      if (path.startsWith('/v1/agents/sessions/')) {
        return json({
          id: 'logical', logicalId: 'logical', metadata: { nsh_workspace: 'moved' },
          environment: { type: 'none' },
        })
      }
      if (path === '/v1/peri/mcp/doctor') return failure(500, 'unknown_error', 'SECRET-UPSTREAM')
      throw new Error('unexpected ' + path)
    },
  })
  const { post } = await routeBridge(t, rateTransport)
  const limited = await readStatus(post('mcp/market/list', {}), 429, 'mcp_market_rate_limited')
  assert.equal(limited.headers.get('Retry-After'), '300')
  assert.equal(limited.body.retryAfter, 300)
  assert.ok(!JSON.stringify(limited.body).includes('SECRET-UPSTREAM'))

  await readStatus(post('mcp', {}), 502, 'mcp_mini_auth_failed')
  const old = await readStatus(post('mcp/check', {}), 502, 'mcp_mini_unsupported')
  assert.ok(old.body.error.includes('mini-mcp-v1') || old.body.error.includes('升级'))
  const unknown = await readStatus(post('mcp/doctor', {}), 502, 'mcp_mini_error')
  assert.ok(!JSON.stringify(unknown.body).includes('SECRET-UPSTREAM'))
  await readStatus(post('mcp', { sessionId: 'nsh-' + '0'.repeat(64) + '-1700000000000-11111111-1111-4111-8111-111111111111' }), 409, 'PERI_SCOPE')
  assert.equal(calls.includes('/v1/peri/mcp/sessions/logical'), false)
})

test('full loop against the loopback mock Mini fixture covers base and proposed MCP endpoints', async (t) => {
  const gateway = await mcpGateway(t)
  const { post } = await routeBridge(t, undefined, { env: gateway.env })
  const prepared = await readStatus(post('prepare', { title: 'Mcp loop' }), 200)
  const sessionId = prepared.body.sessionId
  assert.match(sessionId, /^nsh-[a-f0-9]{64}-\d{13}-/)

  const installed = await readStatus(post('mcp', {}), 200)
  assert.equal(installed.body.writable, true)
  assert.deepEqual(installed.body.servers.map((server) => server.name), ['npm-docs-local', 'manual-local'])
  assert.deepEqual(installed.body.servers[0].registry, {
    source: marketSource,
    sourceAlias: marketAlias,
    name: '@demo/npm-docs',
    version: '1.2.3',
  })
  assert.equal(installed.body.servers[1].registry, undefined)
  assert.ok(!JSON.stringify(installed.body).includes('secret'))

  const sessionList = await readStatus(post('mcp', { sessionId }), 200)
  assert.equal(sessionList.body.logicalId, sessionId)
  assert.equal(sessionList.body.initPhase, 'ready')
  assert.equal(sessionList.body.servers.length, 1)
  assert.equal(sessionList.body.servers[0].name, 'npm-docs-local')
  assert.ok(!JSON.stringify(sessionList.body).includes('mock-secret'))

  const sessionDetail = await readStatus(post('mcp', { sessionId, serverName: 'npm-docs-local' }), 200)
  assert.equal(sessionDetail.body.server.endpoint, 'https://docs.example.com')
  assert.deepEqual(sessionDetail.body.server.tools, [{ name: 'search_docs', description: 'Search docs' }])
  assert.deepEqual(sessionDetail.body.server.resources, [{ name: 'index', description: 'Docs index' }])
  assert.ok(!JSON.stringify(sessionDetail.body).includes('mock-secret'))
  assert.ok(!JSON.stringify(sessionDetail.body).includes('inputSchema'))

  const listed = await readStatus(post('mcp/market/list', {}), 200)
  assert.equal(listed.body.source, marketSource)
  assert.equal(listed.body.sourceAlias, marketAlias)
  assert.deepEqual(listed.body.items.map((item) => item.name), ['@demo/npm-docs', 'demo/needs-secret', 'demo/remote-docs'])
  assert.equal(listed.body.items[0].title, 'NPM Docs (stdio)')
  assert.equal(listed.body.items[1].status, 'deprecated')
  await readStatus(post('mcp/market/list', { q: 'do' }), 400, 'invalid_input')
  const searched = await readStatus(post('mcp/market/list', { q: 'docs' }), 200)
  assert.ok(searched.body.items.length >= 1)
  assert.ok(searched.body.items.every((item) => /docs/i.test(item.name + (item.title ?? '') + item.description)))

  const npm = await readStatus(post('mcp/market/detail', { name: '@demo/npm-docs', version: '1.4.0' }), 200)
  assert.equal(npm.body.source, marketSource)
  assert.equal(npm.body.sourceAlias, marketAlias)
  assert.equal(npm.body.title, 'NPM Docs (stdio)')
  assert.equal(npm.body.install.kind, 'npm')
  assert.equal(npm.body.install.allowed, true)
  assert.equal(npm.body.install.suggestedName, 'npm-docs')
  assert.match(npm.body.install.planTag, /^plan-npm-docs-1\.4\.0$/)
  assert.deepEqual(npm.body.install.plan, {
    kind: 'npm',
    registryType: 'npm',
    transport: 'stdio',
    registryBaseUrl: 'https://mcp-market.netlify.app/',
    identifier: '@demo/npm-docs',
    version: '1.4.0',
    runtimeHint: 'npx',
    targetDisplay: 'npx @demo/npm-docs@1.4.0',
    warnings: ['npm/stdio 候选将在 Mini 主机上运行本地包，请确认来源可信'],
  })
  assert.ok(!JSON.stringify(npm.body).includes('DEMO_TOKEN'))
  assert.ok(!JSON.stringify(npm.body).includes('environmentVariables'))
  assert.ok(!JSON.stringify(npm.body).includes('headers'))

  const http = await readStatus(post('mcp/market/detail', { name: 'demo/remote-docs', version: '2.0.0' }), 200)
  assert.equal(http.body.install.kind, 'http')
  assert.equal(http.body.install.plan.transport, 'streamable-http')
  await readStatus(post('mcp/market/detail', { name: 'demo/remote-docs', version: '9.9.9' }), 404, 'mcp_market_not_found')

  const checked = await readStatus(post('mcp/check', {}), 200)
  assert.equal(checked.body.items.length, 1)
  assert.equal(checked.body.items[0].localName, 'npm-docs-local')
  assert.equal(checked.body.items[0].status, 'update_available')
  assert.equal(checked.body.items[0].latestVersion, '1.4.0')
  assert.equal(checked.body.items[0].planTag, 'plan-npm-docs-1.4.0')
  assert.equal(checked.body.items[0].plan.kind, 'npm')
  await readStatus(post('mcp/check', { localName: 'manual-local' }), 422, 'mcp_not_registry_managed')
  await readStatus(post('mcp/check', { localName: 'missing' }), 404, 'mcp_server_not_found')

  const staticDoctor = await readStatus(post('mcp/doctor', {}), 200)
  assert.equal(staticDoctor.body.mode, 'static')
  assert.equal(staticDoctor.body.roots[0].id, 'root')
  assert.equal(staticDoctor.body.roots[0].children[0].id, 'child')
  assert.ok(!JSON.stringify(staticDoctor.body).includes('doctor-must-not-leak'))
  assert.ok(!JSON.stringify(staticDoctor.body).includes('rawAcp'))
  const deepDoctor = await readStatus(post('mcp/doctor', { localName: 'npm-docs-local', deep: true }), 200)
  assert.equal(deepDoctor.body.mode, 'deep')
  await readStatus(post('mcp/doctor', { deep: true }), 400, 'invalid_input')

  const installedRemote = await readStatus(post('mcp/install', {
    name: 'demo/remote-docs', version: '2.0.0', localName: 'remote-docs',
    planTag: 'plan-remote-docs-2.0.0', sessionId,
  }), 200)
  assert.deepEqual(installedRemote.body, {
    config: 'committed',
    outcome: 'installed',
    name: 'remote-docs',
    appliesTo: 'new_host_assemblies',
    runtime: { status: 'applied', logicalId: sessionId, result: 'connected' },
  })
  const upstreamInstall = gateway.state.requests.find((entry) => entry.path === '/v1/peri/mcp/install')
  assert.ok(upstreamInstall)
  const reinstalled = await readStatus(post('mcp/install', {
    name: 'demo/remote-docs', version: '2.0.0', localName: 'remote-docs',
    planTag: 'plan-remote-docs-2.0.0', sessionId,
  }), 200)
  assert.equal(reinstalled.body.config, 'unchanged')
  assert.equal(reinstalled.body.outcome, 'already_installed')
  assert.equal(reinstalled.body.runtime.status, 'skipped')

  const updated = await readStatus(post('mcp/update', {
    localName: 'npm-docs-local', version: '1.4.0', planTag: 'plan-npm-docs-1.4.0', sessionId,
  }), 200)
  assert.deepEqual(updated.body, {
    config: 'committed',
    outcome: 'updated',
    name: 'npm-docs-local',
    appliesTo: 'new_host_assemblies',
    runtime: { status: 'applied', logicalId: sessionId, result: 'connected' },
    fromVersion: '1.2.3',
    toVersion: '1.4.0',
  })
  const again = await readStatus(post('mcp/update', {
    localName: 'npm-docs-local', version: '1.4.0', planTag: 'plan-npm-docs-1.4.0', sessionId,
  }), 200)
  assert.equal(again.body.config, 'unchanged')
  assert.equal(again.body.outcome, 'already_up_to_date')
  assert.equal(again.body.fromVersion, '1.4.0')
  assert.equal(again.body.toVersion, '1.4.0')
  const afterUpdate = await readStatus(post('mcp/check', { localName: 'npm-docs-local' }), 200)
  assert.equal(afterUpdate.body.items[0].status, 'up_to_date')

  const removed = await readStatus(post('mcp/uninstall', {
    localName: 'npm-docs-local', entryTag: 'tag-npm-docs-local', sessionId,
  }), 200)
  assert.equal(removed.body.outcome, 'removed')
  assert.equal(removed.body.runtime.status, 'applied')
  const removedAgain = await readStatus(post('mcp/uninstall', {
    localName: 'npm-docs-local', entryTag: 'tag-npm-docs-local', sessionId,
  }), 200)
  assert.equal(removedAgain.body.config, 'unchanged')
  assert.equal(removedAgain.body.outcome, 'already_absent')
  assert.equal(removedAgain.body.runtime.status, 'skipped')

  const finalInstalled = await readStatus(post('mcp', {}), 200)
  assert.deepEqual(finalInstalled.body.servers.map((server) => server.name), ['manual-local', 'remote-docs'])
  await readStatus(post('mcp/market/detail', { name: '@demo/npm-docs', version: '1.4.0' }), 200)
  await readStatus(post('mcp/doctor', { localName: 'remote-docs', deep: true }), 200)
})
