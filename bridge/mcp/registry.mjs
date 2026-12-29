import { request as httpRequest } from 'node:http'
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https'
import { HttpError } from '../errors.mjs'
import { mcpError, parseRetryAfter } from '../managed/mcp.mjs'
import {
  MCP_DESCRIPTION_MAX, MCP_MARKET_PAGE_SIZE, MCP_NAME_MAX, MCP_PLAN_URL_MAX,
  MCP_REGISTRY_BODY_MAX_BYTES, MCP_REGISTRY_CONNECT_TIMEOUT_MS, MCP_REGISTRY_TIMEOUT_MS,
  MCP_VERSION_MAX,
} from '../../shared/mcp-limits.mjs'
import {
  DEFAULT_REGISTRY_URL, OFFICIAL_META, isLoopbackHost, normalizeRegistrySourceUrl,
} from './convert.mjs'
import { isPlainObject } from './util.mjs'

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g
const USER_AGENT = 'peri-mcp-registry/0.1'

function badResponse() {
  return mcpError('mcp_market_bad_response')
}

export function listSources(registries) {
  if (!Array.isArray(registries) || registries.length === 0) {
    return [{
      source: DEFAULT_REGISTRY_URL,
      sourceAlias: 'peri-market',
      disabled: false,
    }, {
      source: 'https://registry.modelcontextprotocol.io',
      sourceAlias: 'MCP Registry',
      disabled: false,
    }]
  }
  const byUrl = new Map()
  for (const entry of registries) {
    const alias = typeof entry?.alias === 'string' ? entry.alias.trim() : ''
    if (!alias || CONTROL.test(alias)) throw mcpError('mcp_config_unavailable')
    const source = normalizeRegistrySourceUrl(entry?.url)
    if (!source) throw mcpError('mcp_config_unavailable')
    const disabled = entry.disabled === true
    const existing = byUrl.get(source)
    if (existing) {
      if (disabled) existing.disabled = true
      continue
    }
    byUrl.set(source, { source, sourceAlias: alias, disabled })
  }
  return [...byUrl.values()]
}

export function selectSource(registries, requested) {
  const sources = listSources(registries)
  const enabled = sources.filter((item) => !item.disabled)
  if (enabled.length === 0) throw mcpError('mcp_market_disabled')
  if (requested === undefined) return { selected: enabled[0], enabled }
  if (typeof requested !== 'string' || !requested.trim()) throw mcpError('invalid_input')
  const request = requested.trim()
  let match
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(request)) {
    const normalized = normalizeRegistrySourceUrl(request)
    if (!normalized) throw mcpError('invalid_input')
    match = sources.find((item) => item.source === normalized)
  } else {
    match = sources.find((item) => item.sourceAlias === request)
  }
  if (!match) throw mcpError('invalid_input')
  if (match.disabled) throw mcpError('mcp_market_disabled')
  return { selected: match, enabled }
}

function lowerHeaders(headers) {
  const result = {}
  if (!headers) return result
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue
    result[key.toLowerCase()] = Array.isArray(value) ? value[0] : value
  }
  return result
}

function classifyStatus(status, headers) {
  if (status >= 300 && status < 400) return badResponse()
  if (status === 400 || status === 405 || status === 422) return mcpError('invalid_input')
  if (status === 404) return mcpError('mcp_market_not_found')
  if (status === 401 || status === 403) return mcpError('mcp_market_unavailable')
  if (status === 429) {
    const retryAfter = parseRetryAfter(headers['retry-after'])
    return mcpError('mcp_market_rate_limited', retryAfter === undefined ? undefined : { retryAfter })
  }
  if (status >= 500 && status < 600) return mcpError('mcp_market_unavailable')
  if (status >= 400 && status < 500) return mcpError('mcp_market_unavailable')
  return badResponse()
}

function abortError() {
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

function nativeGet(urlString, { signal, timeoutMs, connectTimeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : abortError())
      return
    }
    let url
    try {
      url = new URL(urlString)
    } catch {
      reject(mcpError('mcp_market_unavailable'))
      return
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      reject(mcpError('mcp_market_unavailable'))
      return
    }
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest
    let settled = false
    let req
    let response
    let totalTimer
    let connectTimer
    let callerAborted = false
    let timedOut = false
    let oversized = false
    const cleanup = () => {
      clearTimeout(totalTimer)
      clearTimeout(connectTimer)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (error, value) => {
      if (settled) return
      settled = true
      cleanup()
      if (error) {
        try { req?.destroy() } catch { /* ignore */ }
        try { response?.destroy() } catch { /* ignore */ }
        reject(error)
      } else {
        resolve(value)
      }
    }
    const onAbort = () => {
      callerAborted = true
      finish(signal.reason instanceof Error ? signal.reason : abortError())
    }
    try {
      req = request(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'identity',
          'User-Agent': USER_AGENT,
        },
        // A one-shot agent otherwise bypasses Node's explicit proxy opt-in.
        // Never send local Registry requests through an environment proxy.
        agent: url.protocol === 'https:' && process.env.NODE_USE_ENV_PROXY === '1' &&
          !isLoopbackHost(url.hostname) ? new HttpsAgent({ proxyEnv: process.env }) : false,
      })
    } catch {
      finish(mcpError('mcp_market_unavailable'))
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    totalTimer = setTimeout(() => {
      timedOut = true
      finish(mcpError('mcp_market_timeout'))
    }, timeoutMs)
    req.on('socket', (socket) => {
      if (socket.connecting) {
        connectTimer = setTimeout(() => {
          timedOut = true
          finish(mcpError('mcp_market_timeout'))
        }, connectTimeoutMs)
        socket.once('connect', () => clearTimeout(connectTimer))
      }
    })
    req.on('error', () => {
      if (callerAborted) return
      if (timedOut) return
      finish(mcpError('mcp_market_unavailable'))
    })
    req.on('response', (res) => {
      response = res
      const headers = lowerHeaders(res.headers)
      const status = res.statusCode ?? 0
      if (status !== 200) {
        finish(classifyStatus(status, headers))
        return
      }
      const contentType = headers['content-type'] ?? ''
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?\s*$/i.test(String(contentType))) {
        finish(badResponse())
        return
      }
      const encoding = headers['content-encoding']
      if (encoding && String(encoding).trim().toLowerCase() !== 'identity') {
        finish(badResponse())
        return
      }
      if (headers['content-length'] !== undefined) {
        const length = Number(headers['content-length'])
        if (Number.isFinite(length) && length > maxBytes) {
          finish(badResponse())
          return
        }
      }
      const chunks = []
      let size = 0
      res.on('data', (chunk) => {
        if (settled) return
        size += chunk.length
        if (size > maxBytes) {
          oversized = true
          finish(badResponse())
          return
        }
        chunks.push(chunk)
      })
      res.on('error', () => {
        if (callerAborted || timedOut || oversized) return
        finish(mcpError('mcp_market_unavailable'))
      })
      res.on('end', () => {
        if (settled) return
        finish(null, { status, headers, body: Buffer.concat(chunks, size) })
      })
    })
    req.end()
  })
}

function sanitizeString(value, max, { truncate = false, allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw badResponse()
  const cleaned = value.replace(CONTROL, '')
  if (!allowEmpty && !cleaned.trim()) throw badResponse()
  if (cleaned.length > max) {
    if (!truncate) throw badResponse()
    return cleaned.slice(0, max)
  }
  return cleaned
}

function sanitizeOptionalString(obj, key, max, options) {
  if (!(key in obj) || obj[key] === undefined) return undefined
  return sanitizeString(obj[key], max, options)
}

function sanitizeBool(obj, key) {
  if (!(key in obj) || obj[key] === undefined) return undefined
  if (typeof obj[key] !== 'boolean') throw badResponse()
  return obj[key]
}

function sanitizeArg(entry) {
  if (typeof entry === 'string') return entry.slice(0, 256)
  if (!isPlainObject(entry)) throw badResponse()
  const out = {}
  const type = sanitizeOptionalString(entry, 'type', 64)
  if (type !== undefined) out.type = type
  const name = sanitizeOptionalString(entry, 'name', 256)
  if (name !== undefined) out.name = name
  if ('value' in entry) {
    if (typeof entry.value !== 'string' && typeof entry.value !== 'number' && typeof entry.value !== 'boolean') {
      throw badResponse()
    }
    out.value = String(entry.value).slice(0, 256)
  }
  return out
}

function sanitizeRequiredEntries(value) {
  if (!Array.isArray(value) || value.length > 64) throw badResponse()
  return value.map((entry) => {
    if (!isPlainObject(entry)) throw badResponse()
    const out = {}
    const name = sanitizeOptionalString(entry, 'name', 256)
    if (name !== undefined) out.name = name
    for (const key of ['isRequired', 'required', 'isSecret']) {
      const flag = sanitizeBool(entry, key)
      if (flag !== undefined) out[key] = flag
    }
    return out
  })
}

function sanitizeHeaders(value) {
  if (Array.isArray(value)) return sanitizeRequiredEntries(value)
  if (!isPlainObject(value)) throw badResponse()
  const keys = Object.keys(value)
  if (keys.length > 64) throw badResponse()
  const out = {}
  for (const key of keys) {
    const name = sanitizeString(key, 256)
    out[name] = true
  }
  return out
}

function sanitizeInputs(obj) {
  const out = {}
  for (const key of ['environmentVariables', 'environment_variables']) {
    if (key in obj && obj[key] !== undefined) out[key] = sanitizeRequiredEntries(obj[key])
  }
  if ('headers' in obj && obj.headers !== undefined) out.headers = sanitizeHeaders(obj.headers)
  if ('inputs' in obj && obj.inputs !== undefined) out.inputs = sanitizeRequiredEntries(obj.inputs)
  for (const key of ['packageArguments', 'package_arguments', 'runtimeArguments', 'runtime_arguments']) {
    if (key in obj && obj[key] !== undefined) {
      if (!Array.isArray(obj[key]) || obj[key].length > 16) throw badResponse()
      out[key] = obj[key].map(sanitizeArg)
    }
  }
  return out
}

function sanitizePackage(value) {
  if (!isPlainObject(value)) throw badResponse()
  const out = {}
  const registryType = sanitizeOptionalString(value, 'registryType', 64)
  if (registryType !== undefined) out.registryType = registryType
  const registryBaseUrl = sanitizeOptionalString(value, 'registryBaseUrl', MCP_PLAN_URL_MAX)
  if (registryBaseUrl !== undefined) out.registryBaseUrl = registryBaseUrl
  const identifier = sanitizeOptionalString(value, 'identifier', MCP_PLAN_URL_MAX)
  if (identifier !== undefined) out.identifier = identifier
  const version = sanitizeOptionalString(value, 'version', MCP_VERSION_MAX)
  if (version !== undefined) out.version = version
  const runtimeHint = sanitizeOptionalString(value, 'runtimeHint', 128)
  if (runtimeHint !== undefined) out.runtimeHint = runtimeHint
  if ('transport' in value && value.transport !== undefined) {
    if (typeof value.transport === 'string') {
      out.transport = sanitizeString(value.transport, 64)
    } else if (isPlainObject(value.transport)) {
      const type = sanitizeOptionalString(value.transport, 'type', 64)
      out.transport = type === undefined ? {} : { type }
    } else {
      throw badResponse()
    }
  }
  for (const key of ['fileSha256', 'file_sha256']) {
    if (key in value && value[key] !== undefined) {
      if (typeof value[key] !== 'string') throw badResponse()
      out[key] = value[key].slice(0, 256)
    }
  }
  Object.assign(out, sanitizeInputs(value))
  return out
}

function sanitizeRemote(value) {
  if (!isPlainObject(value)) throw badResponse()
  const out = {}
  const type = sanitizeOptionalString(value, 'type', 64)
  if (type !== undefined) out.type = type
  const url = sanitizeOptionalString(value, 'url', MCP_PLAN_URL_MAX, { truncate: false })
  if (url !== undefined) out.url = url
  Object.assign(out, sanitizeInputs(value))
  return out
}

function sanitizeRecord(raw, { detail }) {
  if (!isPlainObject(raw)) throw badResponse()
  const server = raw.server
  if (!isPlainObject(server)) throw badResponse()
  const name = sanitizeString(server.name, MCP_NAME_MAX)
  const version = sanitizeString(server.version, MCP_VERSION_MAX)
  const outServer = { name, version }
  const title = sanitizeOptionalString(server, 'title', MCP_DESCRIPTION_MAX, { truncate: true, allowEmpty: true })
  if (title !== undefined) outServer.title = title
  const description = sanitizeOptionalString(server, 'description', MCP_DESCRIPTION_MAX, {
    truncate: true, allowEmpty: true,
  })
  if (description !== undefined) outServer.description = description
  if (detail) {
    if ('packages' in server && server.packages !== undefined) {
      if (!Array.isArray(server.packages) || server.packages.length > 32) throw badResponse()
      outServer.packages = server.packages.map(sanitizePackage)
    }
    if ('remotes' in server && server.remotes !== undefined) {
      if (!Array.isArray(server.remotes) || server.remotes.length > 32) throw badResponse()
      outServer.remotes = server.remotes.map(sanitizeRemote)
    }
  }
  const metaOut = {}
  if ('_meta' in raw && raw._meta !== undefined) {
    if (!isPlainObject(raw._meta)) throw badResponse()
    const official = raw._meta[OFFICIAL_META]
    if (official !== undefined) {
      if (!isPlainObject(official)) throw badResponse()
      const status = sanitizeOptionalString(official, 'status', 64)
      if (status !== undefined) metaOut.status = status
      const isLatest = sanitizeBool(official, 'isLatest')
      if (isLatest !== undefined) metaOut.isLatest = isLatest
    }
  }
  return {
    server: outServer,
    _meta: metaOut.status === undefined ? {} : { [OFFICIAL_META]: metaOut },
  }
}

function parseJsonBody(body) {
  let bytes
  if (typeof body === 'string') bytes = Buffer.from(body, 'utf8')
  else if (Buffer.isBuffer(body)) bytes = body
  else if (body instanceof Uint8Array) bytes = Buffer.from(body)
  else throw badResponse()
  if (bytes.length > MCP_REGISTRY_BODY_MAX_BYTES) throw badResponse()
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw badResponse()
  }
  try {
    return JSON.parse(text)
  } catch {
    throw badResponse()
  }
}

export function createRegistryClient({
  transport,
  clock = { now: () => Date.now() },
  timeoutMs = MCP_REGISTRY_TIMEOUT_MS,
  connectTimeoutMs = MCP_REGISTRY_CONNECT_TIMEOUT_MS,
  maxBytes = MCP_REGISTRY_BODY_MAX_BYTES,
} = {}) {
  async function get(urlString, signal) {
    let result
    try {
      if (typeof transport === 'function' || typeof transport?.get === 'function') {
        const getter = typeof transport === 'function' ? transport : transport.get
        result = await getter(urlString, {
          signal, timeoutMs, connectTimeoutMs, maxBytes,
          headers: {
            Accept: 'application/json',
            'Accept-Encoding': 'identity',
            'User-Agent': USER_AGENT,
          },
          method: 'GET',
        })
      } else {
        result = await nativeGet(urlString, { signal, timeoutMs, connectTimeoutMs, maxBytes })
      }
    } catch (error) {
      if (error instanceof HttpError) throw error
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : abortError()
      throw mcpError('mcp_market_unavailable')
    }
    if (!isPlainObject(result)) throw badResponse()
    const headers = lowerHeaders(result.headers)
    const status = Number(result.status)
    if (!Number.isInteger(status)) throw badResponse()
    if (status !== 200) throw classifyStatus(status, headers)
    const contentType = headers['content-type'] ?? ''
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?\s*$/i.test(String(contentType))) throw badResponse()
    const encoding = headers['content-encoding']
    if (encoding && String(encoding).trim().toLowerCase() !== 'identity') throw badResponse()
    return parseJsonBody(result.body)
  }

  function baseUrl(source) {
    const normalized = normalizeRegistrySourceUrl(source)
    if (!normalized) throw mcpError('mcp_config_unavailable')
    if (!isLoopbackHost(new URL(normalized).hostname) && !normalized.startsWith('https://')) {
      throw mcpError('mcp_config_unavailable')
    }
    return normalized
  }

  async function list({ source, q = '', cursor, signal }) {
    const base = baseUrl(source)
    const search = typeof q === 'string' ? q.trim() : ''
    if (search && Array.from(search).length < 3) throw mcpError('invalid_input')
    const url = new URL(base + '/v0.1/servers')
    url.searchParams.set('version', 'latest')
    url.searchParams.set('limit', String(MCP_MARKET_PAGE_SIZE))
    if (search) url.searchParams.set('search', search)
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || !cursor) throw badResponse()
      url.searchParams.set('cursor', cursor)
    }
    const body = await get(url.toString(), signal)
    if (!isPlainObject(body) || !Array.isArray(body.servers) || body.servers.length > 500) throw badResponse()
    if ('metadata' in body && body.metadata !== undefined && !isPlainObject(body.metadata)) throw badResponse()
    const records = body.servers.map((record) => sanitizeRecord(record, { detail: false }))
    let nextCursor
    const rawNext = body.metadata?.nextCursor
    if (rawNext !== undefined) {
      if (typeof rawNext !== 'string' || !rawNext || rawNext.length > 8192 || CONTROL.test(rawNext)) throw badResponse()
      nextCursor = rawNext
    }
    return { records, ...(nextCursor !== undefined ? { nextCursor } : {}) }
  }

  async function detail({ source, name, version, signal }) {
    const base = baseUrl(source)
    const url = base + '/v0.1/servers/' + encodeURIComponent(name) +
      '/versions/' + encodeURIComponent(version)
    const body = await get(url, signal)
    const record = sanitizeRecord(body, { detail: true })
    if (record.server.name !== name || record.server.version !== version) throw badResponse()
    return { record }
  }

  async function latest({ source, name, signal }) {
    const base = baseUrl(source)
    const url = base + '/v0.1/servers/' + encodeURIComponent(name) + '/versions/latest'
    const body = await get(url, signal)
    const record = sanitizeRecord(body, { detail: true })
    if (record.server.name !== name) throw badResponse()
    return { record }
  }

  return { list, detail, latest, clock }
}
