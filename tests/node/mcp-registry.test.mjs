import assert from 'node:assert/strict'
import http, { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import { createRegistryClient, listSources, selectSource } from '../../bridge/mcp/registry.mjs'
import { marketRegistry, marketSource } from './mcp-fixture.mjs'

const OFFICIAL_META = 'io.modelcontextprotocol.registry/official'

async function rejectsMcp(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.status, status)
    assert.equal(error.code, code)
    return true
  })
}

async function httpServer(t, handler) {
  const state = { requests: [], closed: [] }
  const server = createServer((req, res) => {
    state.requests.push({ url: req.url, method: req.method, headers: { ...req.headers } })
    req.on('close', () => state.closed.push(req.url))
    handler(req, res, state)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return { origin: 'http://127.0.0.1:' + server.address().port, port: server.address().port, state }
}

function latestRecord(name, version = '1.0.0') {
  return {
    server: { name, version, description: 'demo', title: name },
    _meta: { [OFFICIAL_META]: { status: 'active', isLatest: true } },
  }
}

test('listSources defaults, dedupes disabled-first and rejects invalid URLs', () => {
  assert.deepEqual(listSources([]), [{
    source: 'https://mcp-market.netlify.app',
    sourceAlias: 'peri-market',
    disabled: false,
  }, {
    source: 'https://registry.modelcontextprotocol.io',
    sourceAlias: 'MCP Registry',
    disabled: false,
  }])
  assert.equal(selectSource([]).selected.source, marketSource)
  assert.equal(selectSource([], 'MCP Registry').selected.source, 'https://registry.modelcontextprotocol.io')
  assert.throws(() => selectSource([{ alias: 'private', url: 'https://example.com' }], 'MCP Registry'),
    { code: 'invalid_input' })
  assert.deepEqual(listSources([
    { alias: 'a', url: 'https://Example.com:443/', disabled: false },
    { alias: 'b', url: 'https://example.com', disabled: false },
    { alias: 'c', url: 'https://example.com/', disabled: true },
  ]), [{ source: 'https://example.com', sourceAlias: 'a', disabled: true }])
  for (const bad of [
    { alias: '', url: 'https://example.com' },
    { alias: 'x', url: 'http://example.com' },
    { alias: 'x', url: 'https://user:pass@example.com' },
    { alias: 'x', url: 'https://example.com?q=1' },
    { alias: 'x', url: 'https://example.com/v0.1' },
    { alias: 'x', url: 'not a url' },
  ]) {
    assert.throws(() => listSources([bad]), { code: 'mcp_config_unavailable', status: 503 })
  }
})

test('selectSource chooses configured enabled sources and rejects unknown or disabled', () => {
  const registries = [
    { alias: 'one', url: 'https://one.example.com', disabled: false },
    { alias: 'two', url: 'https://two.example.com', disabled: false },
    { alias: 'off', url: 'https://off.example.com', disabled: true },
  ]
  assert.equal(selectSource(registries).selected.sourceAlias, 'one')
  assert.equal(selectSource(registries, 'two').selected.source, 'https://two.example.com')
  assert.equal(selectSource(registries, 'https://two.example.com/').selected.sourceAlias, 'two')
  assert.equal(selectSource(registries).enabled.length, 2)
  assert.throws(() => selectSource(registries, 'missing'), { code: 'invalid_input', status: 400 })
  assert.throws(() => selectSource(registries, 'https://evil.example.com'), { code: 'invalid_input' })
  assert.throws(() => selectSource(registries, 'off'), { code: 'mcp_market_disabled', status: 503 })
  assert.throws(() => selectSource([{ alias: 'off', url: 'https://off.example.com', disabled: true }]), {
    code: 'mcp_market_disabled', status: 503,
  })
})

test('registry client paginates, encodes names and sends only anonymous fixed headers', async (t) => {
  const records = Array.from({ length: 65 }, (_, i) => latestRecord('demo/pkg-' + String(i).padStart(3, '0')))
  const fixture = await marketRegistry(t, { records })
  const client = createRegistryClient()
  const first = await client.list({ source: fixture.origin, q: '' })
  assert.equal(first.records.length, 30)
  assert.equal(typeof first.nextCursor, 'string')
  const second = await client.list({ source: fixture.origin, q: '', cursor: first.nextCursor })
  assert.equal(second.records.length, 30)
  const third = await client.list({ source: fixture.origin, q: '', cursor: second.nextCursor })
  assert.equal(third.records.length, 5)
  assert.equal(third.nextCursor, undefined)

  const detailFixture = await marketRegistry(t)
  const detail = await client.detail({ source: detailFixture.origin, name: '@demo/npm-docs', version: '1.2.3' })
  assert.equal(detail.record.server.name, '@demo/npm-docs')
  assert.equal(detail.record.server.version, '1.2.3')
  assert.ok(detailFixture.state.requests.some((req) => req.path.includes(encodeURIComponent('@demo/npm-docs'))))
  const latest = await client.latest({ source: detailFixture.origin, name: '@demo/npm-docs' })
  assert.equal(latest.record.server.version, '1.4.0')

  for (const req of [...fixture.state.requests, ...detailFixture.state.requests]) {
    assert.equal(req.method, 'GET')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    assert.equal(req.headers.referer, undefined)
    assert.equal(req.headers['user-agent'], 'peri-mcp-registry/0.1')
    assert.equal(req.headers['accept-encoding'], 'identity')
    assert.equal(req.headers.accept, 'application/json')
  }
})

test('source selection and query validation reject short Unicode searches before network', async (t) => {
  const fixture = await marketRegistry(t)
  const client = createRegistryClient()
  for (const q of ['a', 'ab', '文档', '😀😀', '  ab  ']) {
    await rejectsMcp(client.list({ source: fixture.origin, q }), 400, 'invalid_input')
  }
  assert.equal(fixture.state.requests.length, 0)
  await client.list({ source: fixture.origin, q: '文档库' })
  await client.list({ source: fixture.origin, q: '😀😀😀' })
  assert.ok(fixture.state.requests.some((req) => req.query.search === '文档库'))
  assert.ok(fixture.state.requests.some((req) => req.query.search === '😀😀😀'))
})

test('registry errors map status codes and bounded Retry-After values', async (t) => {
  let status = 404
  let headers = {}
  const server = await httpServer(t, (req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
    res.end(JSON.stringify(status === 200 ? { servers: [], metadata: {} } : { error: 'upstream-secret' }))
  })
  const client = createRegistryClient()
  await rejectsMcp(client.list({ source: server.origin }), 404, 'mcp_market_not_found')
  for (const code of [400, 405, 422]) {
    status = code
    await rejectsMcp(client.list({ source: server.origin }), 400, 'invalid_input')
  }
  for (const code of [401, 403, 500, 503]) {
    status = code
    await rejectsMcp(client.list({ source: server.origin }), 502, 'mcp_market_unavailable')
  }
  status = 429
  headers = { 'Retry-After': '9999' }
  await assert.rejects(client.list({ source: server.origin }), (error) => {
    assert.equal(error.status, 429)
    assert.equal(error.code, 'mcp_market_rate_limited')
    assert.equal(error.retryAfter, 300)
    assert.equal(error.message.includes('upstream-secret'), false)
    return true
  })
  headers = { 'Retry-After': new Date(Date.now() + 10_000).toUTCString() }
  await assert.rejects(client.list({ source: server.origin }), (error) => {
    assert.equal(error.code, 'mcp_market_rate_limited')
    assert.ok(Number.isInteger(error.retryAfter) && error.retryAfter >= 0 && error.retryAfter <= 300)
    return true
  })
  headers = { 'Retry-After': 'not-a-date' }
  await assert.rejects(client.list({ source: server.origin }), (error) => {
    assert.equal(error.code, 'mcp_market_rate_limited')
    assert.equal(error.retryAfter, undefined)
    return true
  })
})

test('registry fails closed on redirects, bad content type, compression, invalid JSON and malformed shape', async (t) => {
  let mode = 'redirect'
  const target = await httpServer(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"servers":[{"server":{"name":"x/y","version":"1.0.0"},"_meta":{}}],"metadata":{}}')
  })
  const server = await httpServer(t, (req, res) => {
    if (mode === 'redirect') {
      res.writeHead(302, { Location: target.origin + '/v0.1/servers' })
      res.end()
    } else if (mode === 'ct') {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('{}')
    } else if (mode === 'gzip') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' })
      res.end('{}')
    } else if (mode === 'json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end('{not json')
    } else if (mode === 'utf8') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(Buffer.from([0xff, 0xfe, 0xfd]))
    } else if (mode === 'shape') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{"servers":"nope"}')
    } else if (mode === 'meta') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{"servers":[{"server":{"name":"x/y","version":"1.0.0"},"_meta":{}}],"metadata":{"nextCursor":5}}')
    } else if (mode === 'huge') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{"servers":[],"pad":"' + 'a'.repeat(2 * 1024 * 1024 + 100) + '"}')
    }
  })
  const client = createRegistryClient()
  for (const next of ['redirect', 'ct', 'gzip', 'json', 'utf8', 'shape', 'meta', 'huge']) {
    mode = next
    await rejectsMcp(client.list({ source: server.origin }), 502, 'mcp_market_bad_response')
  }
  assert.equal(target.state.requests.length, 0)
})

test('registry timeout, abort, connection failure and proxy isolation', async (t) => {
  const slow = await httpServer(t, (req, res) => {
    const timer = setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{"servers":[],"metadata":{}}')
    }, 500)
    res.on('close', () => clearTimeout(timer))
  })
  await rejectsMcp(createRegistryClient({ timeoutMs: 40 }).list({ source: slow.origin }), 504, 'mcp_market_timeout')

  const closed = Promise.withResolvers()
  const slowAbort = await httpServer(t, (req, res) => {
    res.on('close', () => closed.resolve())
  })
  const controller = new AbortController()
  const reading = createRegistryClient().list({ source: slowAbort.origin, signal: controller.signal })
  setTimeout(() => controller.abort(), 30)
  await assert.rejects(reading, (error) => error.name === 'AbortError')
  await closed.promise
})

test('connection failures map to market unavailable', async (t) => {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  await new Promise((resolve) => server.close(resolve))
  await rejectsMcp(createRegistryClient().list({ source: origin }), 502, 'mcp_market_unavailable')
})

function optIntoProxy(t, origin) {
  const changes = {
    NODE_USE_ENV_PROXY: '1', HTTP_PROXY: origin, http_proxy: origin,
    HTTPS_PROXY: origin, https_proxy: origin, NO_PROXY: '', no_proxy: '',
  }
  for (const [key, value] of Object.entries(changes)) {
    const previous = process.env[key]
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
    process.env[key] = value
  }
}

test('explicit proxy opt-in tunnels external HTTPS without exposing search text to CONNECT', {
  skip: typeof http.setGlobalProxyFromEnv !== 'function',
}, async (t) => {
  const destinations = []
  const proxy = createServer()
  proxy.on('connect', (request, socket) => {
    destinations.push(request.url)
    socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n')
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => proxy.close())
  optIntoProxy(t, 'http://127.0.0.1:' + proxy.address().port)
  const client = createRegistryClient()
  await rejectsMcp(client.list({ source: 'https://registry.example.invalid', q: 'sample' }), 502, 'mcp_market_unavailable')
  assert.deepEqual(destinations, ['registry.example.invalid:443'])
})

test('loopback sources bypass an explicit proxy and response URLs are never requested', async (t) => {
  const spy = await httpServer(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"servers":[],"metadata":{}}')
  })
  const records = [{
    server: {
      name: 'demo/remote',
      version: '1.0.0',
      packages: [{
        registryType: 'npm',
        registryBaseUrl: spy.origin + '/registry',
        identifier: 'demo',
        version: '1.0.0',
      }],
      remotes: [{ type: 'streamable-http', url: spy.origin + '/mcp' }],
    },
    _meta: { [OFFICIAL_META]: { status: 'active', isLatest: true } },
  }]
  const fixture = await marketRegistry(t, { records })
  optIntoProxy(t, spy.origin)
  const client = createRegistryClient()
  await client.list({ source: fixture.origin, q: '' })
  await client.detail({ source: fixture.origin, name: 'demo/remote', version: '1.0.0' })
  assert.equal(spy.state.requests.length, 0)
})

test('detail rejects mismatched response version or name and default source constant matches', async (t) => {
  const fixture = await marketRegistry(t)
  assert.equal(marketSource, 'https://mcp-market.netlify.app')
  const client = createRegistryClient()
  await rejectsMcp(client.detail({ source: fixture.origin, name: '@demo/npm-docs', version: '9.9.9' }), 404, 'mcp_market_not_found')
  await rejectsMcp(client.detail({ source: fixture.origin, name: 'missing', version: '1.0.0' }), 404, 'mcp_market_not_found')
})
