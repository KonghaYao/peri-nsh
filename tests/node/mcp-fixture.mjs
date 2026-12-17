import { createServer } from 'node:http'
import { once } from 'node:events'

export const mcpKey = 'mock-mcp-key-not-for-the-client'
export const marketSource = 'https://mcp-market.netlify.app'
export const marketAlias = 'peri-market'

const observedAt = '2026-01-02T03:04:05.000Z'
const OFFICIAL_META = 'io.modelcontextprotocol.registry/official'
const officialHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-cache',
  'Access-Control-Allow-Origin': '*',
  'X-Content-Type-Options': 'nosniff',
}

function officialMeta(status, isLatest = true) {
  return {
    [OFFICIAL_META]: {
      status,
      statusChangedAt: observedAt,
      publishedAt: observedAt,
      updatedAt: observedAt,
      isLatest,
    },
  }
}

// Official MCP Registry shape (Peri MCP Market /v0.1):
// - npm packages live in server.packages[] and use environmentVariables[].isSecret.
// - HTTP remotes live in server.remotes[] and use type "streamable-http".
function npmRecord(version, isLatest) {
  return {
    server: {
      $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
      name: '@demo/npm-docs',
      title: 'NPM Docs (stdio)',
      description: 'Local npm documentation server',
      version,
      packages: [{
        registryType: 'npm',
        registryBaseUrl: marketSource + '/',
        identifier: '@demo/npm-docs',
        version,
        runtimeHint: 'npx',
        transport: { type: 'stdio' },
        environmentVariables: [
          { name: 'DEMO_LOG_LEVEL', isRequired: false, isSecret: false },
          { name: 'DEMO_TOKEN', isRequired: false, isSecret: true },
        ],
      }],
    },
    _meta: officialMeta('active', isLatest),
  }
}

function httpRecord() {
  return {
    server: {
      $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
      name: 'demo/remote-docs',
      title: 'Remote Docs',
      description: 'Remote HTTPS documentation server',
      version: '2.0.0',
      remotes: [{
        type: 'streamable-http',
        url: 'https://docs.example.com/mcp',
      }],
    },
    _meta: officialMeta('active', true),
  }
}

function blockedRecord() {
  return {
    server: {
      $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
      name: 'demo/needs-secret',
      title: 'Needs Secret',
      description: 'Only exposes an unsupported SSE remote and a pypi package',
      version: '0.1.0',
      remotes: [{
        type: 'sse',
        url: 'https://sse.example.com/mcp',
      }],
      packages: [{
        registryType: 'pypi',
        registryBaseUrl: marketSource + '/',
        identifier: 'demo-needs-secret',
        version: '0.1.0',
        runtimeHint: 'uvx',
        transport: { type: 'stdio' },
        environmentVariables: [{ name: 'API_TOKEN', isRequired: true, isSecret: true }],
      }],
    },
    _meta: officialMeta('deprecated', true),
  }
}

const catalogRecords = [
  npmRecord('1.2.3', false),
  npmRecord('1.4.0', true),
  httpRecord(),
  blockedRecord(),
]

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function encodeCursor(key) {
  return Buffer.from(key, 'utf8').toString('base64url')
}

function decodeCursor(raw) {
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8')
    return /^[^\0]+\0[^\0]+$/.test(decoded) && encodeCursor(decoded) === raw ? decoded : null
  } catch {
    return null
  }
}

function officialReply(res, req, status, value, extra = {}) {
  res.writeHead(status, { ...officialHeaders, ...extra })
  res.end(req.method === 'HEAD' ? null : JSON.stringify(value))
}

// Mock of the official Peri MCP Market /v0.1 read-only registry API.
export async function marketRegistry(t, options = {}) {
  const records = options.records ?? catalogRecords
  const state = {
    unavailable: options.unavailable === true,
    requests: [],
    connections: 0,
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    state.requests.push({
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: { ...req.headers },
    })
    const reply = (status, value, extra) => officialReply(res, req, status, value, extra)
    const invalid = (error) => reply(422, { error })
    const missing = () => reply(404, { error: 'Server, version or route not found' })
    const path = url.pathname.replace(/\/$/, '')
    const root = '/v0.1/servers'
    const match = /^\/v0\.1\/servers\/([^/]+(?:\/[^/]+)?)\/versions(?:\/([^/]+))?$/.exec(path)
    if (path !== root && !match) return missing()
    const allow = 'GET, HEAD, OPTIONS'
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...officialHeaders, Allow: allow })
      res.end()
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return reply(405, { error: 'Read-only registry' }, { Allow: allow })
    }
    if (state.unavailable) {
      return reply(503, { error: 'Registry catalog unavailable. Run build:registry.' })
    }
    const list = (rows, nextCursor) => reply(200, {
      servers: rows,
      metadata: { count: rows.length, ...(nextCursor && { nextCursor }) },
    })
    if (match) {
      let name
      let version
      try {
        name = decodeURIComponent(match[1])
        version = match[2] && decodeURIComponent(match[2])
      } catch {
        return reply(400, { error: 'Invalid URL encoding' })
      }
      const rows = records.filter((record) => record.server.name === name)
      if (!rows.length) return missing()
      if (!version) {
        return list(rows.toSorted((a, b) =>
          compare(b._meta[OFFICIAL_META].publishedAt, a._meta[OFFICIAL_META].publishedAt) ||
          compare(b.server.version, a.server.version)))
      }
      const row = rows.find((record) =>
        version === 'latest' ? record._meta[OFFICIAL_META].isLatest : record.server.version === version)
      return row ? reply(200, row) : missing()
    }
    const search = url.searchParams.get('search') ?? ''
    if (search && Array.from(search.trim()).length < 3) {
      return invalid('Search requires at least 3 characters')
    }
    const version = url.searchParams.get('version')
    const rawLimit = url.searchParams.get('limit') ?? '30'
    const limit = Number(rawLimit)
    if (!/^\d+$/.test(rawLimit) || limit < 1 || limit > 100) {
      return invalid('limit must be 1–100')
    }
    const rawCursor = url.searchParams.get('cursor')
    let last = ''
    if (rawCursor) {
      const decoded = decodeCursor(rawCursor)
      if (decoded === null) return invalid('Invalid cursor')
      last = decoded
    }
    const needle = search.trim().toLowerCase()
    const rows = records
      .filter((record) => record.server.name.toLowerCase().includes(needle))
      .filter((record) => !version || (version === 'latest'
        ? record._meta[OFFICIAL_META].isLatest
        : record.server.version === version))
      .map((record) => ({ record, key: record.server.name + '\0' + record.server.version }))
      .filter(({ key }) => key > last)
      .sort((a, b) => compare(a.key, b.key))
    const page = rows.slice(0, limit)
    const next = rows.length > limit ? encodeCursor(page.at(-1).key) : undefined
    return list(page.map(({ record }) => record), next)
  })
  server.on('connection', () => { state.connections++ })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    state,
  }
}

function mapOfficialError(status) {
  if (status === 422 || status === 400 || status === 405) return { status: 400, code: 'invalid_input' }
  if (status === 404) return { status: 404, code: 'mcp_market_not_found' }
  if (status === 429) return { status: 429, code: 'mcp_market_rate_limited' }
  if (status === 503) return { status: 502, code: 'mcp_market_unavailable' }
  return { status: 502, code: 'mcp_market_unavailable' }
}

function defaultInstalled() {
  return [
    {
      name: 'npm-docs-local',
      transport: 'stdio',
      disabled: false,
      registry: {
        source: marketSource,
        sourceAlias: marketAlias,
        name: '@demo/npm-docs',
        version: '1.2.3',
      },
      canUninstall: true,
      entryTag: 'tag-npm-docs-local',
    },
    {
      name: 'manual-local',
      transport: 'stdio',
      disabled: true,
      canUninstall: false,
    },
  ]
}

export async function mcpGateway(t, options = {}) {
  const registry = await marketRegistry(t, { unavailable: options.marketUnavailable === true })
  const state = {
    installed: options.installed ?? defaultInstalled(),
    sessions: new Map(),
    live: new Map(),
    requests: [],
    liveDefault: true,
  }

  async function official(path) {
    try {
      const response = await fetch(registry.origin + path, { redirect: 'error' })
      let body
      try {
        body = await response.json()
      } catch {
        return { status: response.status, bad: true }
      }
      return { status: response.status, body }
    } catch {
      return { status: 504 }
    }
  }

  function candidateDetail(record) {
    const server = record.server
    const meta = record._meta?.[OFFICIAL_META]
    if (!meta || typeof meta.status !== 'string') return undefined
    const status = meta.status
    const base = {
      source: marketSource,
      sourceAlias: marketAlias,
      name: server.name,
      version: server.version,
      ...(server.title && { title: server.title }),
      description: server.description ?? '',
      status,
    }
    if (status === 'deleted') {
      return { ...base, install: { allowed: false, reason: '此版本已删除，不能安装' } }
    }
    const packages = Array.isArray(server.packages) ? server.packages : []
    const npm = packages.find((entry) =>
      entry?.registryType === 'npm' && entry?.transport?.type === 'stdio')
    if (npm) {
      const env = Array.isArray(npm.environmentVariables) ? npm.environmentVariables : []
      const requiredSecret = env.some((entry) => entry?.isRequired === true && entry?.isSecret === true)
      if (!requiredSecret) {
        const version = npm.version ?? server.version
        const plan = {
          kind: 'npm',
          registryType: 'npm',
          transport: 'stdio',
          registryBaseUrl: npm.registryBaseUrl,
          identifier: npm.identifier,
          version,
          ...(npm.runtimeHint && { runtimeHint: npm.runtimeHint }),
          targetDisplay: (npm.runtimeHint ?? 'npx') + ' ' + npm.identifier + '@' + version,
          warnings: ['npm/stdio 候选将在 Mini 主机上运行本地包，请确认来源可信'],
        }
        return { ...base, install: {
          allowed: true,
          suggestedName: String(server.name).split('/').pop(),
          transport: 'stdio',
          targetDisplay: plan.targetDisplay,
          planTag: 'plan-npm-docs-' + server.version,
          kind: 'npm',
          warnings: plan.warnings,
          plan,
        } }
      }
    }
    const remotes = Array.isArray(server.remotes) ? server.remotes : []
    const remote = remotes.find((entry) =>
      entry?.type === 'streamable-http' && typeof entry.url === 'string' && /^https:\/\//i.test(entry.url))
    if (remote) {
      const plan = {
        kind: 'http',
        transport: 'streamable-http',
        identifier: remote.url,
        version: server.version,
        targetDisplay: remote.url,
        warnings: [],
      }
      return { ...base, install: {
        allowed: true,
        suggestedName: String(server.name).split('/').pop(),
        transport: 'streamable-http',
        targetDisplay: plan.targetDisplay,
        planTag: 'plan-remote-docs-' + server.version,
        kind: 'http',
        warnings: [],
        plan,
      } }
    }
    return {
      ...base,
      install: { allowed: false, reason: '没有受支持的安装候选（仅支持 HTTPS Streamable HTTP 或 npm/stdio）' },
    }
  }

  async function officialDetail(name, version) {
    const path = '/v0.1/servers/' + encodeURIComponent(name) +
      '/versions/' + encodeURIComponent(version)
    const result = await official(path)
    if (result.status !== 200) return { error: mapOfficialError(result.status) }
    const detail = candidateDetail(result.body)
    if (!detail) return { error: { status: 502, code: 'mcp_market_bad_response' } }
    return { detail }
  }

  async function latestDetail(name) {
    const path = '/v0.1/servers/' + encodeURIComponent(name) + '/versions/latest'
    const result = await official(path)
    if (result.status !== 200) return { error: mapOfficialError(result.status) }
    const detail = candidateDetail(result.body)
    if (!detail) return { error: { status: 502, code: 'mcp_market_bad_response' } }
    return { detail, record: result.body }
  }

  function error(res, status, code) {
    json(res, { error: { code, message: 'upstream detail must not leak' } }, status)
  }

  function json(res, value, status = 200) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'x-peri-swarm-contract': '1',
    })
    res.end(JSON.stringify(value))
  }

  async function bodyOf(req) {
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    return JSON.parse(Buffer.concat(parts).toString('utf8'))
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      if (url.pathname === '/healthz' && req.method === 'GET') {
        return json(res, { status: 'ok' })
      }
      state.requests.push({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
      })
      if (req.headers.authorization !== 'Bearer ' + mcpKey) {
        return error(res, 401, 'unauthorized')
      }
      if (req.headers['x-peri-swarm-expect'] !== '1') return error(res, 400, 'invalid_input')
      const hasBody = req.method === 'POST'
      if (hasBody && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')) {
        return error(res, 400, 'invalid_input')
      }
      const path = url.pathname
      const content = hasBody ? await bodyOf(req) : undefined
      if (path === '/v1/agents/sessions' && req.method === 'GET') {
        const rows = [...state.sessions.values()].slice(0, Number(url.searchParams.get('limit') ?? 50))
        return json(res, { data: rows, has_more: false })
      }
      if (path === '/v1/agents/sessions' && req.method === 'POST') {
        const row = {
          ...content,
          id: content.logicalId,
          logicalId: content.logicalId,
          object: 'agent.session',
          status: 'idle',
          lastItemSeq: 0,
          required_actions: [],
          last_active_at: 1700000000,
        }
        state.sessions.set(row.id, row)
        state.live.set(row.id, state.liveDefault)
        return json(res, row, 201)
      }
      const sessionMatch = path.match(/^\/v1\/agents\/sessions\/([^/]+)$/)
      if (sessionMatch && req.method === 'GET') {
        const row = state.sessions.get(decodeURIComponent(sessionMatch[1]))
        return row ? json(res, row) : error(res, 404, 'unknown_agent')
      }
      if (path === '/v1/peri/mcp/installed' && req.method === 'GET') {
        return json(res, {
          writable: true,
          servers: state.installed.map((entry) => ({ ...entry })),
        })
      }
      const mcpSession = path.match(/^\/v1\/peri\/mcp\/sessions\/([^/]+)$/)
      if (mcpSession && req.method === 'GET') {
        const logicalId = decodeURIComponent(mcpSession[1])
        const session = state.sessions.get(logicalId)
        if (!session) return error(res, 404, 'unknown_agent')
        if (!state.live.get(logicalId)) return error(res, 409, 'mcp_session_not_live')
        const servers = [{
          name: 'npm-docs-local',
          status: 'connected',
          transport: 'stdio',
          version: '1.2.3',
          toolCount: 2,
          resourceCount: 1,
          disabled: false,
          registry: {
            source: marketSource,
            sourceAlias: marketAlias,
            name: '@demo/npm-docs',
            version: '1.2.3',
          },
          headers: { Authorization: 'Bearer mock-secret-header' },
          env: { MOCK_TOKEN: 'mock-secret-env' },
          rawAcp: { id: 'acp-secret' },
        }]
        const serverName = url.searchParams.get('serverName')
        if (serverName !== null) {
          if (serverName !== 'npm-docs-local') return error(res, 404, 'mcp_server_not_found')
          return json(res, {
            logicalId,
            initPhase: 'ready',
            server: {
              ...servers[0],
              protocolVersion: '2025-06-18',
              connectedAt: observedAt,
              cached: true,
              endpoint: 'https://user:pass@docs.example.com/mcp?token=secret#frag',
              tools: [
                { name: 'search_docs', description: 'Search docs', inputSchema: { secret: 'mock-schema-secret' } },
              ],
              resources: [{ name: 'index', description: 'Docs index', uri: 'file:///secret' }],
              toolsTruncated: false,
              resourcesTruncated: false,
              headers: { 'X-Secret': 'mock-secret-header' },
              env: { MOCK_TOKEN: 'mock-secret-env' },
            },
          })
        }
        return json(res, { logicalId, initPhase: 'ready', servers, truncated: false })
      }
      if (path === '/v1/peri/mcp/market/servers' && req.method === 'GET') {
        const q = (url.searchParams.get('q') ?? '').trim()
        const query = new URLSearchParams({ version: 'latest', limit: '30' })
        if (q) query.set('search', q)
        const cursor = url.searchParams.get('cursor')
        if (cursor) query.set('cursor', cursor)
        const result = await official('/v0.1/servers?' + query)
        if (result.status !== 200) {
          const mapped = mapOfficialError(result.status)
          return error(res, mapped.status, mapped.code)
        }
        if (!Array.isArray(result.body?.servers) || !result.body.metadata) {
          return error(res, 502, 'mcp_market_bad_response')
        }
        const items = result.body.servers.map(({ server, _meta }) => ({
          name: server.name,
          version: server.version,
          description: server.description ?? '',
          status: _meta?.[OFFICIAL_META]?.status ?? 'unknown',
          ...(server.title && { title: server.title }),
        }))
        return json(res, {
          source: marketSource,
          sourceAlias: marketAlias,
          items,
          ...(result.body.metadata.nextCursor && { nextCursor: result.body.metadata.nextCursor }),
        })
      }
      if (path === '/v1/peri/mcp/market/detail' && req.method === 'GET') {
        const name = url.searchParams.get('name')
        const version = url.searchParams.get('version')
        if (!name || !version) return error(res, 400, 'invalid_input')
        const result = await officialDetail(name, version)
        if (result.error) return error(res, result.error.status, result.error.code)
        return json(res, result.detail)
      }
      if (path === '/v1/peri/mcp/check' && req.method === 'GET') {
        const localName = url.searchParams.get('localName')
        let targets = state.installed
        if (localName !== null) {
          const entry = state.installed.find((item) => item.name === localName)
          if (!entry) return error(res, 404, 'mcp_server_not_found')
          if (!entry.registry || !entry.canUninstall) return error(res, 422, 'mcp_not_registry_managed')
          targets = [entry]
        } else {
          targets = state.installed.filter((entry) => entry.registry && entry.canUninstall)
        }
        const items = []
        for (const entry of targets) {
          const source = entry.registry.source ?? entry.registry.registry
          const registryRef = {
            source,
            sourceAlias: marketAlias,
            name: entry.registry.name,
            version: entry.registry.version,
          }
          const latest = await latestDetail(entry.registry.name)
          if (latest.error) {
            items.push({
              localName: entry.name,
              registry: registryRef,
              status: 'unavailable',
              reason: '无法确认 Registry 中的最新版本',
            })
            continue
          }
          const detail = latest.detail
          if (detail.version === entry.registry.version) {
            items.push({
              localName: entry.name,
              registry: registryRef,
              status: 'up_to_date',
              latestVersion: detail.version,
              installChanged: false,
              installMethodChanged: false,
              checkedAt: observedAt,
            })
            continue
          }
          const methodChanged = detail.install.kind !== (entry.transport === 'streamable-http' ? 'http' : 'npm')
          if (!detail.install.allowed || !detail.install.planTag || !detail.install.plan) {
            items.push({
              localName: entry.name,
              registry: registryRef,
              status: 'unavailable',
              latestVersion: detail.version,
              installMethodChanged: methodChanged,
              reason: detail.install.reason || '最新版本不可安装',
            })
            continue
          }
          items.push({
            localName: entry.name,
            registry: registryRef,
            status: 'update_available',
            latestVersion: detail.version,
            planTag: detail.install.planTag,
            plan: detail.install.plan,
            installMethodChanged: methodChanged,
            checkedAt: observedAt,
          })
        }
        return json(res, { observedAt, items })
      }
      if (path === '/v1/peri/mcp/doctor' && req.method === 'GET') {
        const localName = url.searchParams.get('localName')
        const deep = url.searchParams.get('deep') === 'true'
        if (deep && !localName) return error(res, 400, 'invalid_input')
        if (localName !== null && !state.installed.some((entry) => entry.name === localName)) {
          return error(res, 404, 'mcp_server_not_found')
        }
        return json(res, {
          mode: deep ? 'deep' : 'static',
          observedAt,
          roots: [{
            id: 'root',
            scope: 'global',
            transport: 'stdio',
            status: 'warn',
            blocking: false,
            message: 'Mock static diagnostics',
            remediation: 'Check package availability',
            observedAt,
            mode: deep ? 'deep' : 'static',
            debug: { env: { SECRET: 'doctor-must-not-leak' } },
            rawAcp: { raw: true },
            children: [{
              id: 'child',
              instance: localName ?? 'npm-docs-local',
              status: 'pass',
              blocking: false,
              message: 'Mock child check',
              observedAt,
              mode: deep ? 'deep' : 'static',
            }],
          }],
        })
      }
      if (path === '/v1/peri/mcp/install' && req.method === 'POST') {
        const { name, version, localName, planTag, logicalId } = content ?? {}
        if (typeof name !== 'string' || typeof version !== 'string' || typeof localName !== 'string' ||
            typeof planTag !== 'string') return error(res, 400, 'invalid_input')
        const result = await officialDetail(name, version)
        if (result.error) return error(res, result.error.status, result.error.code)
        const detail = result.detail
        if (!detail.install.allowed) return error(res, 422, 'mcp_not_installable')
        if (planTag !== detail.install.planTag) return error(res, 409, 'mcp_plan_changed')
        const existing = state.installed.find((entry) => entry.name === localName)
        if (existing) {
          if (existing.registry?.name === name && existing.registry?.version === version) {
            return json(res, {
              config: 'unchanged', outcome: 'already_installed', name: localName,
              appliesTo: 'new_host_assemblies', runtime: { status: 'skipped', reason: 'already installed' },
            })
          }
          return error(res, 409, 'mcp_name_conflict')
        }
        const registryRef = {
          source: detail.source,
          sourceAlias: detail.sourceAlias,
          name: detail.name,
          version: detail.version,
        }
        state.installed.push({
          name: localName,
          transport: detail.install.transport,
          disabled: false,
          registry: registryRef,
          canUninstall: true,
          entryTag: 'tag-' + localName,
        })
        const runtime = logicalId && state.live.get(logicalId)
          ? { status: 'applied', logicalId, result: 'connected' }
          : { status: 'skipped', reason: 'no selected session' }
        return json(res, {
          config: 'committed', outcome: 'installed', name: localName,
          appliesTo: 'new_host_assemblies', runtime,
        })
      }
      if (path === '/v1/peri/mcp/uninstall' && req.method === 'POST') {
        const { localName, entryTag, logicalId } = content ?? {}
        if (typeof localName !== 'string' || typeof entryTag !== 'string') return error(res, 400, 'invalid_input')
        const index = state.installed.findIndex((entry) => entry.name === localName)
        if (index === -1) {
          return json(res, {
            config: 'unchanged', outcome: 'already_absent', name: localName,
            appliesTo: 'new_host_assemblies', runtime: { status: 'skipped' },
          })
        }
        const entry = state.installed[index]
        if (!entry.canUninstall || entry.entryTag !== entryTag) return error(res, 409, 'mcp_config_conflict')
        state.installed.splice(index, 1)
        const runtime = logicalId && state.live.get(logicalId)
          ? { status: 'applied', logicalId, result: 'removed' }
          : { status: 'skipped', reason: 'no selected session' }
        return json(res, {
          config: 'committed', outcome: 'removed', name: localName,
          appliesTo: 'new_host_assemblies', runtime,
        })
      }
      if (path === '/v1/peri/mcp/update' && req.method === 'POST') {
        const { localName, version, planTag, logicalId } = content ?? {}
        if (typeof localName !== 'string' || typeof version !== 'string' || typeof planTag !== 'string') {
          return error(res, 400, 'invalid_input')
        }
        const index = state.installed.findIndex((entry) => entry.name === localName)
        if (index === -1) return error(res, 404, 'mcp_server_not_found')
        const entry = state.installed[index]
        if (!entry.registry || !entry.canUninstall) return error(res, 422, 'mcp_not_registry_managed')
        const result = await officialDetail(entry.registry.name, version)
        if (result.error) return error(res, result.error.status, result.error.code)
        const detail = result.detail
        if (!detail.install.allowed) return error(res, 422, 'mcp_not_installable')
        if (planTag !== detail.install.planTag) return error(res, 409, 'mcp_plan_changed')
        if (detail.install.kind !== (entry.transport === 'streamable-http' ? 'http' : 'npm')) {
          return error(res, 409, 'mcp_install_method_changed')
        }
        if (entry.registry.version === version) {
          return json(res, {
            config: 'unchanged', outcome: 'already_up_to_date', name: localName,
            appliesTo: 'new_host_assemblies', runtime: { status: 'skipped' },
            fromVersion: entry.registry.version, toVersion: version,
          })
        }
        const fromVersion = entry.registry.version
        entry.registry.version = version
        entry.transport = detail.install.transport
        const runtime = logicalId && state.live.get(logicalId)
          ? { status: 'applied', logicalId, result: 'connected' }
          : { status: 'skipped', reason: 'no selected session' }
        return json(res, {
          config: 'committed', outcome: 'updated', name: localName,
          appliesTo: 'new_host_assemblies', runtime, fromVersion, toVersion: version,
        })
      }
      return error(res, 404, 'unknown_route')
    } catch (caught) {
      if (!res.headersSent) error(res, 500, 'internal_error')
      else res.destroy()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return {
    env: {
      PERI_NSH_MINI_URL: 'http://127.0.0.1:' + server.address().port,
      PERI_SWARM_API_KEY: mcpKey,
    },
    origin: 'http://127.0.0.1:' + server.address().port,
    state,
    registry,
  }
}
