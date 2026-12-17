import assert from 'node:assert/strict'
import test from 'node:test'
import {
  convertDetail, httpInvocationProblem, installFingerprint, installKindOf, isExactVersion,
  mergeManagedUpdate, npmInvocationProblem, officialStatus, parseManagedConfig, safeMcpUrl,
} from '../../bridge/mcp/convert.mjs'

const SOURCE = 'https://mcp-market.netlify.app'
const META = 'io.modelcontextprotocol.registry/official'

function record(status, serverOverrides = {}, metaOverrides = {}) {
  const base = {
    server: {
      name: '@demo/npm-docs',
      title: 'Demo Docs',
      description: 'Docs server',
      version: '1.4.0',
      packages: [{
        registryType: 'npm',
        registryBaseUrl: 'https://registry.npmjs.org/',
        identifier: '@demo/npm-docs',
        version: '1.4.0',
        runtimeHint: 'npx',
        transport: { type: 'stdio' },
        environmentVariables: [
          { name: 'OPTIONAL_FLAG', isRequired: false, isSecret: false },
          { name: 'OPTIONAL_TOKEN', isRequired: false, isSecret: true },
        ],
      }],
      ...serverOverrides,
    },
    _meta: {
      [META]: { status, isLatest: true },
    },
    ...metaOverrides,
  }
  return base
}

test('npm candidate generates controlled config and plan without secrets', () => {
  const raw = record('active')
  raw.server.packages[0].environmentVariables[0].name = 'SECRET_SHOULD_NOT_COPY'
  raw.headers = { Authorization: 'Bearer top-secret' }
  raw.env = { TOKEN: 'secret' }
  const result = convertDetail(raw, SOURCE)
  assert.equal(result.allowed, true)
  assert.equal(result.kind, 'npm')
  assert.equal(result.transport, 'stdio')
  assert.equal(result.suggestedName, 'npm-docs')
  assert.deepEqual(result.config, {
    command: 'npx',
    args: ['-y', '--registry=https://registry.npmjs.org', '@demo/npm-docs@1.4.0'],
    'x-registry': {
      registry: SOURCE,
      name: '@demo/npm-docs',
      version: '1.4.0',
      install: {
        type: 'npm',
        registryBaseUrl: 'https://registry.npmjs.org',
        identifier: '@demo/npm-docs',
        version: '1.4.0',
      },
    },
  })
  assert.equal(result.plan.kind, 'npm')
  assert.equal(result.plan.runtimeHint, 'npx')
  assert.ok(result.plan.targetDisplay.includes('@demo/npm-docs@1.4.0'))
  assert.equal(JSON.stringify(result).includes('top-secret'), false)
  assert.equal(JSON.stringify(result).includes('SECRET_SHOULD_NOT_COPY'), false)
  assert.equal(JSON.stringify(result.config).includes('headers'), false)
  assert.equal(JSON.stringify(result.config).includes('env'), false)
  assert.equal(npmInvocationProblem(result.config), '')
  assert.ok(installFingerprint(result.config))
})

test('candidate ordering prefers npm/stdio packages before streamable-http remotes', () => {
  const both = record('active')
  both.server.remotes = [{ type: 'streamable-http', url: 'https://remote.example.com/mcp' }]
  assert.equal(convertDetail(both, SOURCE).kind, 'npm')

  const remoteOnly = record('active', {
    name: 'demo/remote',
    packages: [{ registryType: 'pypi', identifier: 'demo', version: '1.4.0', transport: { type: 'stdio' } }],
    remotes: [
      { type: 'sse', url: 'https://sse.example.com/mcp' },
      { type: 'streamable-http', url: 'https://remote.example.com/mcp' },
    ],
  })
  const http = convertDetail(remoteOnly, SOURCE)
  assert.equal(http.allowed, true)
  assert.equal(http.kind, 'http')
  assert.equal(http.transport, 'streamable-http')
  assert.equal(http.suggestedName, 'remote')
  assert.deepEqual(http.config, {
    url: 'https://remote.example.com/mcp',
    'x-registry': {
      registry: SOURCE,
      name: 'demo/remote',
      version: '1.4.0',
      install: { type: 'streamable-http' },
    },
  })
  assert.equal(httpInvocationProblem(http.config), '')

  const none = record('active', { packages: [], remotes: [{ type: 'sse', url: 'https://sse.example.com/mcp' }] })
  assert.equal(convertDetail(none, SOURCE).allowed, false)
})

test('strict npm name, exact version, runtime, arguments and fileSha256 validation', () => {
  const cases = [
    (r) => { r.server.packages[0].identifier = '@Demo/Upper' },
    (r) => { r.server.packages[0].identifier = '../escape' },
    (r) => { r.server.packages[0].version = 'latest' },
    (r) => { r.server.packages[0].version = '1.2.3' },
    (r) => { r.server.version = 'latest' },
    (r) => { r.server.version = '1.0.0-01'; r.server.packages[0].version = '1.0.0-01' },
    (r) => { r.server.version = '1.0.0-a..b'; r.server.packages[0].version = '1.0.0-a..b' },
    (r) => { r.server.version = '1.0.0-'; r.server.packages[0].version = '1.0.0-' },
    (r) => { r.server.version = '01.0.0'; r.server.packages[0].version = '01.0.0' },
    (r) => { r.server.version = '1.0'; r.server.packages[0].version = '1.0' },
    (r) => { r.server.packages[0].runtimeHint = 'uvx' },
    (r) => { r.server.packages[0].packageArguments = [{ type: 'positional', value: '--flag' }] },
    (r) => { r.server.packages[0].runtimeArguments = [{ type: 'positional', value: '--verbose' }] },
    (r) => { r.server.packages[0].fileSha256 = 'deadbeef' },
    (r) => { r.server.packages[0].registryBaseUrl = 'http://registry.example.com' },
    (r) => { r.server.packages[0].registryBaseUrl = 'https://user:pass@registry.example.com' },
    (r) => { r.server.packages[0].registryBaseUrl = 'https://registry.example.com/?q=1' },
  ]
  for (const mutate of cases) {
    const raw = record('active')
    mutate(raw)
    const result = convertDetail(raw, SOURCE)
    assert.equal(result.allowed, false, JSON.stringify(raw.server.packages[0]))
    assert.equal(typeof result.reason, 'string')
    assert.ok(result.reason.length > 0)
  }
  const yes = record('active')
  yes.server.packages[0].runtimeArguments = [{ type: 'positional', value: '-y' }, { type: 'positional', value: '--yes' }]
  assert.equal(convertDetail(yes, SOURCE).allowed, true)
  const noRuntimeHint = record('active')
  delete noRuntimeHint.server.packages[0].runtimeHint
  assert.equal(convertDetail(noRuntimeHint, SOURCE).allowed, true)
  const defaultBase = record('active')
  delete defaultBase.server.packages[0].registryBaseUrl
  const defaulted = convertDetail(defaultBase, SOURCE)
  assert.equal(defaulted.config['x-registry'].install.registryBaseUrl, 'https://registry.npmjs.org')
})

test('required environment, secret or header inputs block install; optional inputs are omitted', () => {
  const requiredEnv = record('active')
  requiredEnv.server.packages[0].environmentVariables.push({ name: 'API_TOKEN', isRequired: true, isSecret: true })
  assert.equal(convertDetail(requiredEnv, SOURCE).allowed, false)

  const requiredPlain = record('active')
  requiredPlain.server.packages[0].environmentVariables.push({ name: 'HOME', isRequired: true, isSecret: false })
  assert.equal(convertDetail(requiredPlain, SOURCE).allowed, false)

  const requiredHeaderRemote = record('active', {
    name: 'demo/remote',
    packages: [],
    remotes: [{
      type: 'streamable-http',
      url: 'https://remote.example.com/mcp',
      headers: { Authorization: 'Bearer x' },
    }],
  })
  assert.equal(convertDetail(requiredHeaderRemote, SOURCE).allowed, false)

  const requiredHeaderList = record('active', {
    name: 'demo/remote',
    packages: [],
    remotes: [{
      type: 'streamable-http',
      url: 'https://remote.example.com/mcp',
      headers: [{ name: 'Authorization', isRequired: true }],
    }],
  })
  assert.equal(convertDetail(requiredHeaderList, SOURCE).allowed, false)

  const optionalOnly = record('active')
  optionalOnly.server.packages[0].environmentVariables = [
    { name: 'LOG_LEVEL', isRequired: false, isSecret: false },
    { name: 'TOKEN', isRequired: false, isSecret: true },
  ]
  const result = convertDetail(optionalOnly, SOURCE)
  assert.equal(result.allowed, true)
  assert.equal(JSON.stringify(result.config).includes('LOG_LEVEL'), false)
  assert.equal(JSON.stringify(result.config).includes('TOKEN'), false)
})

test('lifecycle status: deleted blocked, deprecated warns, unknown blocked', () => {
  assert.equal(convertDetail(record('deleted'), SOURCE).allowed, false)
  const deprecated = convertDetail(record('deprecated'), SOURCE)
  assert.equal(deprecated.allowed, true)
  assert.ok(deprecated.warnings.some((item) => item.includes('deprecated')))
  assert.equal(convertDetail(record('mystery'), SOURCE).allowed, false)
  const missing = record('active')
  delete missing._meta
  assert.equal(convertDetail(missing, SOURCE).allowed, false)
  assert.equal(officialStatus(record('active')), 'active')
})

test('HTTP candidates enforce public HTTPS or loopback HTTP and reject credentials/query/fragment', () => {
  const remote = (url) => {
    const value = record('active', {
      name: 'demo/remote',
      packages: [],
      remotes: [{ type: 'streamable-http', url }],
    })
    return convertDetail(value, SOURCE)
  }
  assert.equal(remote('https://docs.example.com/mcp').allowed, true)
  assert.equal(remote('http://127.0.0.1:8080/mcp').allowed, true)
  assert.equal(remote('http://[::1]:8080/mcp').allowed, true)
  assert.equal(remote('http://localhost:8080/mcp').allowed, true)
  for (const bad of [
    'http://docs.example.com/mcp',
    'https://user:pass@docs.example.com/mcp',
    'https://docs.example.com/mcp?token=1',
    'https://docs.example.com/mcp#frag',
    'https://docs.example.com/mcp#',
    'ftp://docs.example.com/mcp',
    'not-a-url',
  ]) {
    assert.equal(remote(bad).allowed, false, bad)
    assert.equal(safeMcpUrl(bad), undefined)
  }
})

test('source URL validation rejects any /v0.1 path segment, userinfo, query and public HTTP', () => {
  for (const source of [
    'https://mcp-market.netlify.app/v0.1',
    'https://mcp-market.netlify.app/v0.1/',
    'https://example.com/v0.1/extra',
    'https://example.com/prefix/v0.1/extra',
    'https://example.com/V0.1/extra',
    'https://example.com//v0.1//extra',
    'http://mcp-market.netlify.app',
    'https://user:pass@mcp-market.netlify.app',
    'https://mcp-market.netlify.app/?x=1',
    'https://mcp-market.netlify.app/#x',
  ]) {
    assert.equal(convertDetail(record('active'), source).allowed, false, source)
  }
  assert.equal(
    convertDetail(record('active'), 'https://example.com/v0.10/').allowed,
    true,
  )
  assert.equal(
    convertDetail(record('active'), 'https://example.com/v0.1x/').allowed,
    true,
  )
})

test('strict SemVer accepts only SemVer 2.0.0 exact versions', () => {
  for (const version of [
    '1.0.0', '0.0.0', '10.20.30', '1.0.0-0', '1.0.0-alpha',
    '1.0.0-alpha.1', '1.0.0-0.3.7', '1.0.0-x.7.z.92', '1.0.0-x-y-z.--',
    '1.0.0+20130313144700', '1.0.0-beta+exp.sha.5114f85',
  ]) {
    assert.equal(isExactVersion(version), true, version)
  }
  for (const version of [
    '1.0.0-01', '1.0.0-a..b', '1.0.0-', '1.0.0+', '01.0.0', '1.0',
    'v1.0.0', '1.0.0-01.alpha', '1.0.0-alpha..1', '1.0.0+meta..1', 'latest',
  ]) {
    assert.equal(isExactVersion(version), false, version)
  }
})

test('npm loopback HTTP registry base is converted without leaking credentials', () => {
  const raw = record('active')
  raw.server.packages[0].registryBaseUrl = 'http://127.0.0.1:4873/'
  raw.server.packages[0].identifier = 'demo-loopback'
  const result = convertDetail(raw, 'http://127.0.0.1:9000')
  assert.equal(result.allowed, true)
  assert.equal(result.config['x-registry'].registry, 'http://127.0.0.1:9000')
  assert.equal(result.config['x-registry'].install.registryBaseUrl, 'http://127.0.0.1:4873')
  assert.deepEqual(result.config.args, [
    '-y', '--registry=http://127.0.0.1:4873', 'demo-loopback@1.4.0',
  ])
  assert.equal(result.plan.targetDisplay, 'npx -y --registry=http://127.0.0.1:4873 demo-loopback@1.4.0')
  assert.equal(JSON.stringify(result).includes('user:pass'), false)
})

test('mergeManagedUpdate preserves local policy/unknown fields/env/headers and replaces install fields', () => {
  const desired = convertDetail(record('active', { version: '1.4.0' }), SOURCE).config
  const existing = {
    command: 'npx',
    args: ['-y', '--registry=https://old.example.com', '@demo/npm-docs@1.2.3'],
    disabled: true,
    dynamic: true,
    defer_loading: true,
    subscriptions: ['events'],
    events: { allow: ['x'] },
    policy: { source: 'workspace', allow: true },
    unknownField: { keep: [1, 2] },
    env: { TOKEN: 'local-secret', EXTRA: 'local-extra' },
    headers: { Authorization: 'Bearer local', 'X-Custom': 'keep' },
    'x-registry': {
      registry: SOURCE,
      name: '@demo/npm-docs',
      version: '1.2.3',
      install: {
        type: 'npm',
        registryBaseUrl: 'https://old.example.com',
        identifier: '@demo/npm-docs',
        version: '1.2.3',
      },
    },
  }
  const merged = mergeManagedUpdate(existing, desired)
  assert.equal(merged.disabled, true)
  assert.equal(merged.dynamic, true)
  assert.equal(merged.defer_loading, true)
  assert.deepEqual(merged.subscriptions, ['events'])
  assert.deepEqual(merged.events, { allow: ['x'] })
  assert.deepEqual(merged.policy, { source: 'workspace', allow: true })
  assert.deepEqual(merged.unknownField, { keep: [1, 2] })
  assert.deepEqual(merged.env, { TOKEN: 'local-secret', EXTRA: 'local-extra' })
  assert.deepEqual(merged.headers, { Authorization: 'Bearer local', 'X-Custom': 'keep' })
  assert.deepEqual(merged.args, desired.args)
  assert.deepEqual(merged['x-registry'], desired['x-registry'])
  assert.equal(existing.args[2], '@demo/npm-docs@1.2.3')

  const httpDesired = convertDetail(record('active', {
    name: 'demo/remote',
    packages: [],
    remotes: [{ type: 'streamable-http', url: 'https://remote.example.com/mcp' }],
  }), SOURCE).config
  assert.throws(() => mergeManagedUpdate(existing, httpDesired), (error) => {
    assert.equal(error.code, 'mcp_install_method_changed')
    return true
  })
  assert.equal(installKindOf(existing), 'npm')
  assert.equal(installKindOf(httpDesired), 'http')
})

test('installFingerprint is stable and ignores local policy/credentials', () => {
  const config = convertDetail(record('active'), SOURCE).config
  const base = installFingerprint(config)
  const withLocal = {
    ...config,
    disabled: true,
    env: { SECRET: 'x' },
    headers: { Authorization: 'Bearer y' },
    policy: { allow: false },
  }
  assert.equal(installFingerprint(withLocal), base)
  assert.match(base, /^[0-9a-f]{64}$/)
  assert.notEqual(installFingerprint({ ...config, args: ['-y', 'other'] }), base)
  assert.notEqual(installFingerprint({ ...config, url: 'https://x.example.com' }), base)
  assert.notEqual(installFingerprint({ ...config, 'x-registry': { ...config['x-registry'], version: '9.9.9' } }), base)
})

test('parseManagedConfig exposes only structural managed metadata', () => {
  const config = convertDetail(record('active'), SOURCE).config
  const meta = parseManagedConfig(config)
  assert.deepEqual(meta, {
    registry: SOURCE,
    name: '@demo/npm-docs',
    version: '1.4.0',
    kind: 'npm',
    install: {
      type: 'npm',
      registryBaseUrl: 'https://registry.npmjs.org',
      identifier: '@demo/npm-docs',
      version: '1.4.0',
    },
  })
  assert.equal(parseManagedConfig({ command: 'npx', args: [] }), undefined)
  assert.equal(parseManagedConfig({ ...config, 'x-registry': { ...config['x-registry'], registry: 'bad' } }), undefined)
})
