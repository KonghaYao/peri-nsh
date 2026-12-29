import assert from 'node:assert/strict'
import test from 'node:test'
import {
  McpSchemaError, projectCheck, projectDoctor, projectInstalled, projectMarketDetail,
  projectMarketList, projectReceipt,
} from '../../bridge/managed/mcp.mjs'

const SOURCE = 'https://mcp-market.netlify.app'
const OBSERVED = '2026-01-02T03:04:05.000Z'

function httpDetail(overrides = {}) {
  return {
    source: SOURCE,
    sourceAlias: 'peri-market',
    name: 'demo/local-http',
    version: '1.0.0',
    title: 'Local HTTP',
    description: 'Loopback HTTP MCP',
    status: 'active',
    install: {
      allowed: true,
      suggestedName: 'local-http',
      transport: 'streamable-http',
      targetDisplay: 'http://127.0.0.1:8080/mcp',
      planTag: 'mp1.short.tag',
      kind: 'http',
      warnings: [],
      plan: {
        kind: 'http',
        transport: 'streamable-http',
        identifier: 'http://127.0.0.1:8080/mcp',
        version: '1.0.0',
        targetDisplay: 'http://127.0.0.1:8080/mcp',
      },
    },
    ...overrides,
  }
}

function npmLoopbackDetail(overrides = {}) {
  const target = 'npx -y --registry=http://127.0.0.1:4873 demo-loopback@1.4.0'
  return {
    source: 'http://127.0.0.1:9000',
    sourceAlias: 'fixture',
    name: '@demo/npm-docs',
    version: '1.4.0',
    description: 'npm loopback registry',
    status: 'active',
    install: {
      allowed: true,
      suggestedName: 'npm-docs',
      transport: 'stdio',
      targetDisplay: target,
      planTag: 'mp1.short.tag',
      kind: 'npm',
      warnings: [],
      plan: {
        kind: 'npm',
        registryType: 'npm',
        transport: 'stdio',
        registryBaseUrl: 'http://127.0.0.1:4873',
        identifier: '@demo/npm-docs',
        version: '1.4.0',
        runtimeHint: 'npx',
        targetDisplay: target,
        warnings: [],
      },
    },
    ...overrides,
  }
}

test('projection accepts loopback HTTP MCP details and update plans', () => {
  const projected = projectMarketDetail(httpDetail())
  assert.equal(projected.install.allowed, true)
  assert.equal(projected.install.kind, 'http')
  assert.equal(projected.install.targetDisplay, 'http://127.0.0.1:8080/mcp')
  assert.equal(projected.install.plan.targetDisplay, 'http://127.0.0.1:8080/mcp')
  assert.equal(projected.install.plan.identifier, 'http://127.0.0.1:8080/mcp')

  for (const target of [
    'http://[::1]:8080/mcp',
    'http://localhost:8080/mcp',
    'http://127.0.0.1:8080/mcp',
  ]) {
    const detail = httpDetail()
    detail.install.targetDisplay = target
    detail.install.plan.targetDisplay = target
    detail.install.plan.identifier = target
    assert.equal(projectMarketDetail(detail).install.targetDisplay, target)
  }

  const check = projectCheck({
    observedAt: OBSERVED,
    items: [{
      localName: 'local-http',
      registry: { source: SOURCE, sourceAlias: 'peri-market', name: 'demo/local-http', version: '1.0.0' },
      status: 'update_available',
      latestVersion: '2.0.0',
      planTag: 'mp1.short.tag',
      installChanged: true,
      installMethodChanged: false,
      plan: {
        kind: 'http',
        transport: 'streamable-http',
        identifier: 'http://127.0.0.1:8080/mcp',
        version: '2.0.0',
        targetDisplay: 'http://127.0.0.1:8080/mcp',
      },
      checkedAt: OBSERVED,
    }],
  })
  assert.equal(check.items[0].plan.targetDisplay, 'http://127.0.0.1:8080/mcp')
})

test('projection accepts npm loopback registry base URLs end to end', () => {
  const projected = projectMarketDetail(npmLoopbackDetail())
  assert.equal(projected.install.allowed, true)
  assert.equal(projected.install.plan.registryBaseUrl, 'http://127.0.0.1:4873/')
  assert.equal(projected.install.targetDisplay, 'npx -y --registry=http://127.0.0.1:4873/ demo-loopback@1.4.0')
  const check = projectCheck({
    observedAt: OBSERVED,
    items: [{
      localName: 'npm-docs',
      registry: { source: 'http://127.0.0.1:9000', name: '@demo/npm-docs', version: '1.4.0' },
      status: 'update_available',
      latestVersion: '1.5.0',
      planTag: 'mp1.short.tag',
      plan: {
        kind: 'npm',
        transport: 'stdio',
        registryBaseUrl: 'http://127.0.0.1:4873',
        identifier: '@demo/npm-docs',
        version: '1.5.0',
        runtimeHint: 'npx',
        targetDisplay: 'npx -y --registry=http://127.0.0.1:4873 @demo/npm-docs@1.5.0',
      },
    }],
  })
  assert.equal(check.items[0].plan.registryBaseUrl, 'http://127.0.0.1:4873/')
})

test('projection rejects unsafe plan URLs inside allowed metadata', () => {
  for (const mutate of [
    (d) => { d.install.targetDisplay = 'http://public.example.com/mcp' },
    (d) => { d.install.targetDisplay = 'https://user:pass@example.com/mcp' },
    (d) => { d.install.targetDisplay = 'https://example.com/mcp?token=1' },
    (d) => { d.install.plan.identifier = 'http://public.example.com/mcp' },
    (d) => { d.install.plan.targetDisplay = 'https://example.com/mcp#frag' },
    (d) => { d.install.plan.transport = 'stdio' },
    (d) => { d.install.kind = 'npm' },
    (d) => { delete d.install.suggestedName },
    (d) => { delete d.install.planTag },
  ]) {
    const detail = httpDetail()
    mutate(detail)
    assert.throws(() => projectMarketDetail(detail), McpSchemaError)
  }
  const npm = npmLoopbackDetail()
  npm.install.plan.registryBaseUrl = 'http://public.example.com'
  assert.throws(() => projectMarketDetail(npm), McpSchemaError)
  const npmQuery = npmLoopbackDetail()
  npmQuery.install.plan.registryBaseUrl = 'https://registry.example.com/?q=1'
  assert.throws(() => projectMarketDetail(npmQuery), McpSchemaError)
})

test('projection market detail allowed=false still sanitizes display URLs and hides secrets', () => {
  const detail = projectMarketDetail({
    source: SOURCE,
    name: 'blocked',
    version: '1.0.0',
    description: 'blocked',
    status: 'deprecated',
    install: {
      allowed: false,
      reason: 'not allowed',
      targetDisplay: 'https://user:pass@example.com/mcp?token=secret#frag',
      planTag: 'mp1.short.tag',
      headers: { Authorization: 'Bearer secret' },
      env: { TOKEN: 'secret' },
      extra: 'secret',
    },
    headers: { Authorization: 'Bearer top-secret' },
  })
  assert.equal(detail.install.allowed, false)
  assert.equal(detail.install.targetDisplay, 'https://example.com/mcp')
  const serialized = JSON.stringify(detail)
  assert.equal(serialized.includes('secret'), false)
  assert.equal(serialized.includes('headers'), false)
  assert.equal(serialized.includes('env'), false)
  assert.equal('plan' in detail.install, false)
})

test('projection source fields enforce HTTPS or loopback HTTP, no credentials/query/fragment/v0.1', () => {
  const list = (source) => projectMarketList({ source, items: [] })
  assert.equal(list('https://mcp-market.netlify.app/').source, SOURCE)
  assert.equal(list('http://127.0.0.1:8080/').source, 'http://127.0.0.1:8080')
  assert.equal(list('http://[::1]:8080/').source, 'http://[::1]:8080')
  assert.equal(list('http://localhost:8080/').source, 'http://localhost:8080')
  for (const bad of [
    'http://public.example.com',
    'http://public.example.com/v0.1',
    'https://user:pass@example.com',
    'https://example.com/?x=1',
    'https://example.com/#frag',
    'https://example.com/v0.1',
    'https://example.com/v0.1/extra',
    'https://example.com/prefix/v0.1/extra',
    'ftp://example.com',
    'peri-market',
  ]) {
    assert.throws(() => list(bad), McpSchemaError, bad)
  }
  assert.throws(() => projectInstalled({
    writable: true,
    servers: [{
      name: 'demo',
      transport: 'streamable-http',
      disabled: false,
      canUninstall: true,
      registry: { source: 'http://public.example.com/v0.1', name: 'demo/x', version: '1.0.0' },
    }],
  }), McpSchemaError)
  assert.equal(projectInstalled({
    writable: true,
    servers: [{
      name: 'demo',
      transport: 'streamable-http',
      disabled: false,
      canUninstall: true,
      registry: { source: 'http://127.0.0.1:8080', sourceAlias: 'fixture', name: 'demo/x', version: '1.0.0' },
      entryTag: 'me1.short',
      extra: 'drop',
    }],
  }).servers[0].registry.source, 'http://127.0.0.1:8080')
})

test('projection receipts enforce outcome/config/runtime combinations and drop unknown fields', () => {
  const valid = projectReceipt({
    config: 'committed',
    outcome: 'installed',
    name: 'demo-local',
    appliesTo: 'new_host_assemblies',
    runtime: { status: 'skipped', reason: 'new host' },
    fromVersion: '1.0.0',
    toVersion: '1.1.0',
    secret: 'drop',
    headers: { Authorization: 'drop' },
  }, 'install')
  assert.deepEqual(valid, {
    config: 'committed',
    outcome: 'installed',
    name: 'demo-local',
    appliesTo: 'new_host_assemblies',
    runtime: { status: 'skipped', reason: 'new host' },
    fromVersion: '1.0.0',
    toVersion: '1.1.0',
  })
  for (const bad of [
    { config: 'committed', outcome: 'already_installed', name: 'x', appliesTo: 'new_host_assemblies', runtime: { status: 'skipped' } },
    { config: 'unchanged', outcome: 'installed', name: 'x', appliesTo: 'new_host_assemblies', runtime: { status: 'skipped' } },
    { config: 'unchanged', outcome: 'already_installed', name: 'x', appliesTo: 'new_host_assemblies', runtime: { status: 'applied' } },
    { config: 'committed', outcome: 'installed', name: 'x', runtime: { status: 'skipped' } },
    ...['applied', 'pending', 'failed', 'weird'].map((status) => ({
      config: 'committed', outcome: 'installed', name: 'x', appliesTo: 'new_host_assemblies', runtime: { status },
    })),
  ]) {
    assert.throws(() => projectReceipt(bad, 'install'), McpSchemaError)
  }
  assert.equal(projectReceipt({
    config: 'committed',
    outcome: 'updated',
    name: 'x',
    appliesTo: 'new_host_assemblies',
    runtime: { status: 'skipped', result: 'ignored' },
  }, 'update').runtime.result, undefined)
})

test('projection check rejects incomplete update plans and malformed structures', () => {
  const base = {
    localName: 'demo',
    registry: { source: SOURCE, name: 'demo/x', version: '1.0.0' },
    status: 'update_available',
    latestVersion: '2.0.0',
  }
  for (const item of [
    base,
    { ...base, planTag: 'mp1.x' },
    { ...base, planTag: 'mp1.x', plan: { kind: 'http', transport: 'streamable-http', targetDisplay: 'http://public.example.com/mcp' } },
    { ...base, status: 'unavailable', planTag: undefined },
  ]) {
    if (item.status === 'unavailable') continue
    assert.throws(() => projectCheck({ observedAt: OBSERVED, items: [item] }), McpSchemaError)
  }
  assert.throws(() => projectCheck({ observedAt: OBSERVED, items: [{ ...base, status: 'mystery' }] }), McpSchemaError)
  assert.throws(() => projectMarketList({ source: SOURCE }), McpSchemaError)
  assert.throws(() => projectMarketDetail({ source: SOURCE }), McpSchemaError)
})

test('projection doctor bounds depth/nodes and drops unknown secret fields', () => {
  let leaf = {
    id: 'leaf', status: 'pass', blocking: false, message: 'leaf', observedAt: OBSERVED, mode: 'static',
  }
  for (let i = 0; i < 12; i++) {
    leaf = {
      id: 'n' + i,
      status: 'pass',
      blocking: false,
      message: 'level ' + i,
      observedAt: OBSERVED,
      mode: 'static',
      children: [leaf],
    }
  }
  const deepProjected = projectDoctor({ mode: 'static', observedAt: OBSERVED, roots: [leaf] })
  let depth = 0
  let current = deepProjected.roots[0]
  while (current) {
    depth++
    const seen = []
    const walk = (node) => {
      seen.push(node)
      for (const child of node.children ?? []) walk(child)
    }
    walk(deepProjected.roots[0])
    assert.equal(seen.length > 0, true)
    current = current.children?.[0]
  }
  assert.ok(depth <= 8, 'depth ' + depth)

  const many = Array.from({ length: 300 }, (_, i) => ({
    id: 'node-' + i,
    status: 'pass',
    blocking: false,
    message: 'ok',
    observedAt: OBSERVED,
    mode: 'static',
  }))
  const bounded = projectDoctor({ mode: 'static', observedAt: OBSERVED, roots: many })
  let count = 0
  const visit = (node) => {
    count++
    for (const child of node.children ?? []) visit(child)
  }
  bounded.roots.forEach(visit)
  assert.ok(count <= 256 && count > 0)

  const safe = projectDoctor({
    mode: 'static',
    observedAt: OBSERVED,
    roots: [{
      id: 'root',
      status: 'pass',
      blocking: false,
      message: 'ok',
      observedAt: OBSERVED,
      mode: 'static',
      debug: { env: { SECRET: 'leak' } },
      headers: { Authorization: 'leak' },
      children: [{
        id: 'child',
        status: 'warn',
        blocking: false,
        message: 'warn',
        observedAt: OBSERVED,
        mode: 'static',
        credentials: 'leak',
      }],
    }],
  })
  assert.equal(JSON.stringify(safe).includes('leak'), false)
  assert.equal(safe.roots[0].children.length, 1)
  assert.throws(() => projectDoctor({
    mode: 'static',
    observedAt: OBSERVED,
    roots: [{ id: 'bad', status: 'maybe', blocking: false, message: 'x', observedAt: OBSERVED, mode: 'static' }],
  }), McpSchemaError)
})
