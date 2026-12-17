import { createHash } from 'node:crypto'
import { mcpLocalNameProblem } from '../../shared/mcp-name.mjs'
import {
  MCP_NAME_MAX, MCP_PLAN_URL_MAX, MCP_VERSION_MAX, MCP_WARNING_MAX, MCP_WARNINGS_MAX,
} from '../../shared/mcp-limits.mjs'
import {
  hasForbiddenV01Path, hasUnsafeUrlParts, isLoopbackHost,
} from '../../shared/mcp-url.mjs'
import { DEFAULT_REGISTRY_URL } from './settings.mjs'

export { isLoopbackHost } from '../../shared/mcp-url.mjs'

export const OFFICIAL_META = 'io.modelcontextprotocol.registry/official'
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/
const REGISTRY_NAME = /^@?[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/
// SemVer 2.0.0 grammar: numeric prerelease identifiers have no leading zeros
// and every prerelease/build identifier must be non-empty.
const EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/
const SHELL_UNSAFE = /[;&|`$(){}<>\u0000-\u001f\u007f]/

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson)
  if (isPlainObject(value)) {
    const result = {}
    for (const key of Object.keys(value)) {
      Object.defineProperty(result, key, {
        value: cloneJson(value[key]), writable: true, enumerable: true, configurable: true,
      })
    }
    return result
  }
  return value
}

function parseHttpUrl(raw, { allowHttp = false } = {}) {
  if (typeof raw !== 'string') return undefined
  const text = raw.trim()
  if (!text || text.length > MCP_PLAN_URL_MAX || CONTROL.test(text)) return undefined
  let url
  try {
    url = new URL(text)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    return undefined
  }
  if (!url.hostname || hasUnsafeUrlParts(url, text)) return undefined
  return { url, text }
}

// Public HTTPS or literal loopback HTTP; no userinfo/query/fragment.
export function safeMcpUrl(raw) {
  const parsed = parseHttpUrl(raw, { allowHttp: true })
  if (!parsed) return undefined
  return parsed.text
}

export function safeDisplayUrl(raw) {
  const parsed = parseHttpUrl(raw, { allowHttp: true })
  if (!parsed) return undefined
  return (parsed.url.origin + (parsed.url.pathname || '/')).slice(0, MCP_PLAN_URL_MAX)
}

export function safeRegistryBaseUrl(raw) {
  const parsed = parseHttpUrl(raw, { allowHttp: true })
  if (!parsed) return undefined
  return (parsed.url.origin + (parsed.url.pathname || '')).replace(/\/+$/, '').slice(0, MCP_PLAN_URL_MAX)
}

export function normalizeRegistrySourceUrl(raw) {
  if (typeof raw !== 'string') return undefined
  const text = raw.trim()
  if (!text || text.length > MCP_PLAN_URL_MAX || CONTROL.test(text)) return undefined
  let url
  try {
    url = new URL(text)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) return undefined
  if (!url.hostname || hasUnsafeUrlParts(url, text)) return undefined
  const path = (url.pathname || '').replace(/\/+$/, '')
  if (hasForbiddenV01Path(path)) return undefined
  return (url.origin + path).slice(0, MCP_PLAN_URL_MAX)
}

export function isValidRegistryName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MCP_NAME_MAX &&
    !CONTROL.test(value) && REGISTRY_NAME.test(value)
}

export function isValidNpmPackageName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 214 && NPM_NAME.test(value)
}

export function isExactVersion(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MCP_VERSION_MAX &&
    !CONTROL.test(value) && value.toLowerCase() !== 'latest' && !/\s/.test(value) &&
    !SHELL_UNSAFE.test(value) && EXACT_VERSION.test(value)
}

function serverTransport(candidate) {
  const transport = candidate?.transport
  if (typeof transport === 'string') return transport
  if (isPlainObject(transport) && typeof transport.type === 'string') return transport.type
  return ''
}

function argValue(entry) {
  if (typeof entry === 'string') return entry
  if (!isPlainObject(entry)) return undefined
  if (typeof entry.value === 'string') return entry.value
  if (typeof entry.name === 'string' && (entry.value === undefined || entry.value === null || entry.value === '')) {
    return entry.name
  }
  return undefined
}

function requiredEntry(entry) {
  if (!isPlainObject(entry)) return true
  if (entry.isRequired === true || entry.required === true) return true
  if (entry.isRequired === false || entry.required === false) return false
  return true
}

function hasRequiredInputs(candidate) {
  for (const key of ['environmentVariables', 'environment_variables']) {
    if (!hasOwn(candidate, key)) continue
    const list = candidate[key]
    if (!Array.isArray(list)) return true
    if (list.some(requiredEntry)) return true
  }
  if (hasOwn(candidate, 'headers')) {
    const headers = candidate.headers
    if (Array.isArray(headers)) {
      if (headers.some((entry) => requiredEntry(entry))) return true
    } else if (isPlainObject(headers)) {
      if (Object.keys(headers).length > 0) return true
    } else if (headers !== undefined && headers !== null) {
      return true
    }
  }
  if (hasOwn(candidate, 'inputs')) {
    const inputs = candidate.inputs
    if (!Array.isArray(inputs)) return true
    if (inputs.some(requiredEntry)) return true
  }
  return false
}

function candidateWarnings(server, deprecated) {
  const warnings = []
  if (deprecated) warnings.push('该版本已被 Registry 标记为 deprecated')
  return warnings.slice(0, MCP_WARNINGS_MAX).map((item) => item.slice(0, MCP_WARNING_MAX))
}

function suggestLocalName(registryName) {
  let base = String(registryName).split('/').pop() || ''
  base = base.replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+|-+$/g, '')
  if (!base) base = 'mcp-server'
  if (mcpLocalNameProblem(base) === 'reserved') base += '-mcp'
  return base.slice(0, 256)
}

function officialStatus(record) {
  const meta = isPlainObject(record?._meta) ? record._meta[OFFICIAL_META] : undefined
  if (isPlainObject(meta) && typeof meta.status === 'string') return meta.status
  if (typeof record?.status === 'string') return record.status
  return ''
}

function notAllowed(warnings, reason, extra = {}) {
  return { allowed: false, reason, warnings, ...extra }
}

function convertNpm(server, candidate, source, warnings, status) {
  if (!isExactVersion(server.version) || candidate.version !== server.version) {
    return notAllowed(warnings, 'npm 候选必须使用与详情一致的精确版本')
  }
  if (!isValidNpmPackageName(candidate.identifier)) {
    return notAllowed(warnings, 'npm 包名不符合安全规则')
  }
  if (hasOwn(candidate, 'fileSha256') && candidate.fileSha256 ||
      hasOwn(candidate, 'file_sha256') && candidate.file_sha256) {
    return notAllowed(warnings, '不验证 fileSha256 的候选不可安装')
  }
  if (hasRequiredInputs(candidate)) {
    return notAllowed(warnings, '候选需要环境变量、秘密或请求头输入，首版无凭据策略不支持安装')
  }
  if (hasOwn(candidate, 'runtimeHint') && candidate.runtimeHint !== undefined &&
      candidate.runtimeHint !== null && candidate.runtimeHint !== '' && candidate.runtimeHint !== 'npx') {
    return notAllowed(warnings, 'npm 候选的运行时不是受支持的 npx')
  }
  for (const key of ['packageArguments', 'package_arguments']) {
    if (!hasOwn(candidate, key)) continue
    const args = candidate[key]
    if (!Array.isArray(args)) return notAllowed(warnings, 'npm 候选的包参数声明无效')
    if (args.length > 0) return notAllowed(warnings, '不支持带有包参数的 npm 候选')
  }
  for (const key of ['runtimeArguments', 'runtime_arguments']) {
    if (!hasOwn(candidate, key)) continue
    const args = candidate[key]
    if (!Array.isArray(args) || args.length > 8) return notAllowed(warnings, 'npm 候选的运行时参数无效')
    for (const entry of args) {
      const value = argValue(entry)
      if (value !== '-y' && value !== '--yes') {
        return notAllowed(warnings, 'npm 候选包含不受支持的运行时参数')
      }
    }
  }
  let base = 'https://registry.npmjs.org'
  if (hasOwn(candidate, 'registryBaseUrl') && candidate.registryBaseUrl !== undefined &&
      candidate.registryBaseUrl !== null && candidate.registryBaseUrl !== '') {
    const normalized = safeRegistryBaseUrl(candidate.registryBaseUrl)
    if (!normalized) return notAllowed(warnings, 'npm 候选的 Registry 基址不符合安全规则')
    base = normalized
  }
  const identifier = candidate.identifier
  const version = server.version
  const config = {
    command: 'npx',
    args: ['-y', '--registry=' + base, identifier + '@' + version],
    'x-registry': {
      registry: source,
      name: server.name,
      version,
      install: {
        type: 'npm',
        registryBaseUrl: base,
        identifier,
        version,
      },
    },
  }
  const npmWarnings = [...warnings, 'npm/stdio 候选将在 Peri 宿主装配时以本机用户权限运行']
  const plan = {
    kind: 'npm',
    registryType: 'npm',
    transport: 'stdio',
    registryBaseUrl: base,
    identifier,
    version,
    runtimeHint: 'npx',
    targetDisplay: 'npx -y --registry=' + base + ' ' + identifier + '@' + version,
    warnings: npmWarnings,
  }
  return {
    allowed: true,
    warnings: npmWarnings,
    kind: 'npm',
    transport: 'stdio',
    suggestedName: suggestLocalName(server.name),
    targetDisplay: plan.targetDisplay,
    plan,
    config,
    ...(status === 'deprecated' ? { deprecated: true } : {}),
  }
}

function convertHttp(server, remote, source, warnings, status) {
  if (!isExactVersion(server.version)) {
    return notAllowed(warnings, '详情版本不是受支持的精确版本')
  }
  const url = safeMcpUrl(remote.url)
  if (!url) return notAllowed(warnings, '远程地址必须是公网 HTTPS 或真实回环 HTTP，且不能包含凭据、查询或片段')
  if (hasRequiredInputs(remote)) {
    return notAllowed(warnings, '候选需要环境变量、秘密或请求头输入，首版无凭据策略不支持安装')
  }
  const config = {
    url,
    'x-registry': {
      registry: source,
      name: server.name,
      version: server.version,
      install: { type: 'streamable-http' },
    },
  }
  const plan = {
    kind: 'http',
    transport: 'streamable-http',
    identifier: url,
    version: server.version,
    targetDisplay: url,
    warnings,
  }
  return {
    allowed: true,
    warnings,
    kind: 'http',
    transport: 'streamable-http',
    suggestedName: suggestLocalName(server.name),
    targetDisplay: url,
    plan,
    config,
    ...(status === 'deprecated' ? { deprecated: true } : {}),
  }
}

function recordShape(record) {
  if (!isPlainObject(record)) return undefined
  const server = isPlainObject(record.server) ? record.server : undefined
  if (!server) return undefined
  if (typeof server.name !== 'string' || !isValidRegistryName(server.name)) return undefined
  if (typeof server.version !== 'string' || !server.version.trim() || server.version.length > MCP_VERSION_MAX) return undefined
  return server
}

// Pure conversion from a Registry detail record to a controlled install plan.
export function convertDetail(record, source) {
  const warnings = []
  const server = recordShape(record)
  if (!server) return notAllowed(warnings, 'Registry 记录格式无效')
  const status = officialStatus(record)
  if (status === 'deleted') return notAllowed(warnings, '该服务版本已被 Registry 删除，不能安装')
  if (status !== 'active' && status !== 'deprecated') {
    return notAllowed(warnings, 'Registry 未提供受支持的生命周期状态，不能安装')
  }
  if (!isExactVersion(server.version)) {
    return notAllowed(warnings, '该服务版本不是精确版本，不能安装')
  }
  const normalizedSource = normalizeRegistrySourceUrl(source)
  if (!normalizedSource) return notAllowed(warnings, 'Registry 来源地址不符合安全规则')
  const deprecated = status === 'deprecated'
  const baseWarnings = candidateWarnings(server, deprecated)
  const packages = Array.isArray(server.packages) ? server.packages : []
  const npm = packages.find((item) =>
    isPlainObject(item) && item.registryType === 'npm' && serverTransport(item) === 'stdio')
  if (npm) return convertNpm(server, npm, normalizedSource, baseWarnings, status)
  const remotes = Array.isArray(server.remotes) ? server.remotes : []
  const remote = remotes.find((item) => isPlainObject(item) && item.type === 'streamable-http')
  if (remote) return convertHttp(server, remote, normalizedSource, baseWarnings, status)
  return notAllowed(baseWarnings, '没有受支持的安装候选（仅支持 HTTPS Streamable HTTP 或 npm/stdio）')
}

export function installKindOf(config) {
  if (!isPlainObject(config)) return 'unknown'
  const hasUrl = typeof config.url === 'string'
  const hasCommand = typeof config.command === 'string'
  if (hasUrl && !hasCommand) return 'http'
  if (hasCommand && !hasUrl) return 'npm'
  return 'unknown'
}

// Structural parse of the nsh-managed metadata. Safety of command/args/url is
// validated separately for Doctor and updates.
export function parseManagedConfig(config) {
  if (!isPlainObject(config)) return undefined
  const x = config['x-registry']
  if (!isPlainObject(x)) return undefined
  const registry = normalizeRegistrySourceUrl(x.registry)
  if (!registry) return undefined
  if (typeof x.name !== 'string' || !isValidRegistryName(x.name)) return undefined
  if (typeof x.version !== 'string' || !isExactVersion(x.version)) return undefined
  const install = isPlainObject(x.install) ? x.install : undefined
  if (!install || (install.type !== 'npm' && install.type !== 'streamable-http')) return undefined
  if (install.type === 'npm') {
    if (typeof config.command !== 'string' || !Array.isArray(config.args) ||
        config.args.some((item) => typeof item !== 'string')) return undefined
    if (typeof install.registryBaseUrl !== 'string' || typeof install.identifier !== 'string' ||
        typeof install.version !== 'string') return undefined
    return {
      registry,
      name: x.name,
      version: x.version,
      kind: 'npm',
      install: {
        type: 'npm',
        registryBaseUrl: install.registryBaseUrl,
        identifier: install.identifier,
        version: install.version,
      },
    }
  }
  if (typeof config.url !== 'string') return undefined
  return {
    registry,
    name: x.name,
    version: x.version,
    kind: 'http',
    install: { type: 'streamable-http' },
  }
}

export function mergeManagedUpdate(existing, desired) {
  if (!isPlainObject(existing) || !isPlainObject(desired)) {
    throw Object.assign(new Error('install method changed'), { code: 'mcp_install_method_changed' })
  }
  const existingKind = installKindOf(existing)
  const desiredKind = installKindOf(desired)
  if (existingKind === 'unknown' || desiredKind === 'unknown' || existingKind !== desiredKind) {
    throw Object.assign(new Error('install method changed'), { code: 'mcp_install_method_changed' })
  }
  const merged = cloneJson(existing)
  if (desiredKind === 'npm') {
    merged.command = desired.command
    merged.args = cloneJson(desired.args)
  } else {
    merged.url = desired.url
  }
  Object.defineProperty(merged, 'x-registry', {
    value: cloneJson(desired['x-registry']), writable: true, enumerable: true, configurable: true,
  })
  return merged
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (isPlainObject(value)) {
    const result = {}
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) result[key] = canonical(value[key])
    }
    return result
  }
  return value
}

export function installFingerprint(config) {
  if (!isPlainObject(config)) {
    throw new TypeError('config must be an object')
  }
  const parts = {
    kind: installKindOf(config),
    command: typeof config.command === 'string' ? config.command : null,
    args: Array.isArray(config.args) ? config.args : null,
    url: typeof config.url === 'string' ? config.url : null,
    xRegistry: config['x-registry'] ?? null,
  }
  return createHash('sha256').update(JSON.stringify(canonical(parts))).digest('hex')
}

// Full entry content fingerprint (including local policy, env/headers values,
// display fields and unknown fields). Only the hash is stored in plan snapshots
// or mixed into HMAC tags; no raw secret ever leaves the process.
export function entryFingerprint(config) {
  if (!isPlainObject(config)) {
    throw new TypeError('config must be an object')
  }
  return createHash('sha256').update(JSON.stringify(canonical(config))).digest('hex')
}

export function npmInvocationProblem(config, meta = parseManagedConfig(config)) {
  if (!meta || meta.kind !== 'npm') return '不是受管的 npm 条目'
  if (config.command !== 'npx') return 'npm 条目的命令必须是 npx'
  const base = safeRegistryBaseUrl(meta.install.registryBaseUrl)
  if (!base || base !== meta.install.registryBaseUrl) return 'npm Registry 基址不符合安全规则'
  if (!isValidNpmPackageName(meta.install.identifier)) return 'npm 包名不符合安全规则'
  if (meta.install.version !== meta.version || !isExactVersion(meta.version)) return 'npm 版本元数据不一致'
  const args = config.args
  if (!Array.isArray(args) || args.length !== 3 || args[0] !== '-y' ||
      args[1] !== '--registry=' + base || args[2] !== meta.install.identifier + '@' + meta.version) {
    return 'npm 参数与受管元数据不一致'
  }
  if (args.some((arg) => typeof arg !== 'string' || SHELL_UNSAFE.test(arg))) return 'npm 参数包含不安全字符'
  return ''
}

export function httpInvocationProblem(config, meta = parseManagedConfig(config)) {
  if (!meta || meta.kind !== 'http') return '不是受管的 HTTP 条目'
  if (safeMcpUrl(config.url) !== config.url) return 'HTTP 地址不符合安全规则'
  return ''
}

export { DEFAULT_REGISTRY_URL, officialStatus, cloneJson }
