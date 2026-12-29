import { HttpError } from '../errors.mjs'
import {
  MCP_NAME_MAX as NAME_MAX,
  MCP_LOCAL_NAME_MAX as LOCAL_NAME_MAX,
  MCP_VERSION_MAX as VERSION_MAX,
  MCP_SOURCE_MAX as SOURCE_MAX,
  MCP_PLAN_URL_MAX as PLAN_URL_MAX,
  MCP_DESCRIPTION_MAX as DESCRIPTION_MAX,
  MCP_ERROR_MAX as ERROR_MAX,
  MCP_TAG_MAX as TAG_MAX,
  MCP_CURSOR_MAX as CURSOR_MAX,
  MCP_WARNING_MAX as WARNING_MAX,
  MCP_WARNINGS_MAX as WARNINGS_MAX,
  MCP_SOURCE_LIMIT as SOURCE_LIMIT,
  MCP_DOCTOR_MAX_DEPTH as DOCTOR_MAX_DEPTH,
  MCP_DOCTOR_MAX_NODES as DOCTOR_MAX_NODES,
} from '../../shared/mcp-limits.mjs'
import {
  hasForbiddenV01Path, hasUnsafeUrlParts, isLoopbackHost,
} from '../../shared/mcp-url.mjs'

export class McpSchemaError extends Error {}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g
const PLAN_URL_TOKEN = /[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"'<>]+/g
const SHELL_UNSAFE = /[;&|`$(){}<>\u0000-\u001f\u007f]/

const messages = {
  invalid_input: '请检查输入内容',
  mcp_config_read_only: '全局 MCP 配置由环境注入或文件不可写，不能修改',
  mcp_session_unsupported: '当前版本不提供会话内 MCP 状态，仅支持查看和管理全局持久配置',
  unknown_agent: '找不到这个会话',
  mcp_server_not_found: '找不到这个 MCP 服务',
  mcp_market_not_found: 'Market 中找不到这个 MCP 服务版本',
  mcp_session_not_live: '该会话当前没有运行中的宿主，无法查看运行时 MCP',
  mcp_name_conflict: 'MCP 名称已存在或与其他配置冲突，请更换名称',
  mcp_config_conflict: 'MCP 配置已变化，请重新读取后确认',
  mcp_plan_changed: 'Market 候选已变化，请重新查看详情后确认安装',
  mcp_write_busy: '正在处理另一项 MCP 配置变更，请稍后重试',
  mcp_not_installable: '此 MCP 服务当前不可安装，请查看详情中的原因',
  mcp_market_rate_limited: 'Market 请求过于频繁，请稍后重试',
  mcp_market_unavailable: 'MCP Market 当前不可用，请稍后重试',
  mcp_market_bad_response: 'MCP Market 返回的数据无效',
  mcp_catalog_unavailable: 'MCP 目录当前不可用，请稍后重试',
  mcp_config_unavailable: '无法读取全局 MCP 配置，请稍后重试',
  mcp_market_disabled: 'MCP Market 已在全局配置中禁用',
  mcp_market_timeout: 'MCP Market 请求超时，请稍后重试',
  mcp_catalog_timeout: 'MCP 目录请求超时，请稍后重试',
  mcp_write_outcome_unknown: 'MCP 配置写入结果未确认，请先重新读取配置再决定是否重试',
  mcp_not_registry_managed: '此 MCP 服务不是由全局 Registry 管理的条目，无法执行该操作',
  mcp_install_method_changed: '该服务的安装方式已变化，请重新查看详情后确认',
  mcp_doctor_unavailable: '当前无法提供 MCP 诊断，请稍后重试',
  mcp_doctor_timeout: 'MCP 诊断请求超时，请稍后重试',
}

const failures = new Map(Object.entries({
  invalid_input: [400, messages.invalid_input],
  mcp_config_read_only: [403, messages.mcp_config_read_only],
  mcp_session_unsupported: [403, messages.mcp_session_unsupported],
  unknown_agent: [404, messages.unknown_agent],
  mcp_server_not_found: [404, messages.mcp_server_not_found],
  mcp_market_not_found: [404, messages.mcp_market_not_found],
  mcp_session_not_live: [409, messages.mcp_session_not_live],
  mcp_name_conflict: [409, messages.mcp_name_conflict],
  mcp_config_conflict: [409, messages.mcp_config_conflict],
  mcp_plan_changed: [409, messages.mcp_plan_changed],
  mcp_write_busy: [409, messages.mcp_write_busy],
  mcp_not_installable: [422, messages.mcp_not_installable],
  mcp_not_registry_managed: [422, messages.mcp_not_registry_managed],
  mcp_install_method_changed: [409, messages.mcp_install_method_changed],
  mcp_market_rate_limited: [429, messages.mcp_market_rate_limited],
  mcp_market_unavailable: [502, messages.mcp_market_unavailable],
  mcp_market_bad_response: [502, messages.mcp_market_bad_response],
  mcp_catalog_unavailable: [502, messages.mcp_catalog_unavailable],
  mcp_config_unavailable: [503, messages.mcp_config_unavailable],
  mcp_market_disabled: [503, messages.mcp_market_disabled],
  mcp_doctor_unavailable: [503, messages.mcp_doctor_unavailable],
  mcp_market_timeout: [504, messages.mcp_market_timeout],
  mcp_catalog_timeout: [504, messages.mcp_catalog_timeout],
  mcp_write_outcome_unknown: [504, messages.mcp_write_outcome_unknown],
  mcp_doctor_timeout: [504, messages.mcp_doctor_timeout],
}))

export function mcpError(code, options) {
  const entry = failures.get(code)
  if (!entry) throw new Error('unknown MCP error code: ' + code)
  return new HttpError(entry[0], entry[1], code, options)
}

export function parseRetryAfter(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    if (!Number.isSafeInteger(seconds)) return 300
    return Math.min(300, Math.max(0, seconds))
  }
  if (!/^[A-Za-z]{3}, \d{1,2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(trimmed)) return undefined
  const at = Date.parse(trimmed)
  if (Number.isNaN(at)) return undefined
  return Math.min(300, Math.max(0, Math.ceil((at - Date.now()) / 1000)))
}

function fail() {
  throw new McpSchemaError('invalid MCP projection')
}

function object(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail()
  return value
}

function clean(value, max) {
  return Array.from(value.replace(CONTROL, '')).slice(0, max).join('')
}

function string(value, max, { allowEmpty = false } = {}) {
  if (typeof value !== 'string') fail()
  const cleaned = clean(value, max)
  if (!allowEmpty && !cleaned.trim()) fail()
  return cleaned
}

function field(obj, key, max, options) {
  return string(obj[key], max, options)
}

function optional(obj, key, max, options) {
  if (!(key in obj) || obj[key] === undefined) return undefined
  return field(obj, key, max, options)
}

function boolean(value) {
  if (typeof value !== 'boolean') fail()
  return value
}

function enumValue(value, values) {
  if (!values.includes(value)) fail()
  return value
}

function normalizedSource(value) {
  const raw = string(value, SOURCE_MAX).trim()
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) fail()
  const url = parsePlanUrl(raw)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) fail()
  if (hasUnsafeUrlParts(url, raw)) fail()
  const path = (url.pathname || '').replace(/\/+$/, '')
  if (hasForbiddenV01Path(path)) fail()
  return (url.origin + path).slice(0, SOURCE_MAX)
}

function registry(value) {
  const row = object(value)
  const rawSource = row.source !== undefined ? row.source : row.registry
  const result = {
    source: normalizedSource(rawSource),
  }
  const sourceAlias = optional(row, 'sourceAlias', SOURCE_MAX)
  if (sourceAlias !== undefined) result.sourceAlias = sourceAlias
  result.name = field(row, 'name', NAME_MAX)
  result.version = field(row, 'version', VERSION_MAX)
  return result
}

function installedServer(value) {
  const row = object(value)
  const result = {
    name: field(row, 'name', LOCAL_NAME_MAX),
    transport: field(row, 'transport', 64),
    disabled: boolean(row.disabled),
    canUninstall: boolean(row.canUninstall),
  }
  if ('registry' in row) result.registry = registry(row.registry)
  const entryTag = optional(row, 'entryTag', TAG_MAX)
  if (entryTag !== undefined) result.entryTag = entryTag
  return result
}

function parsePlanUrl(raw) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) fail()
  let url
  try {
    url = new URL(text)
  } catch {
    fail()
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) fail()
  return url
}

// Display-safe form: keep origin and path, drop userinfo/query/fragment.
function displayUrl(url) {
  return (url.origin + (url.pathname || '/')).slice(0, PLAN_URL_MAX)
}

function strictPlanUrl(raw, max = PLAN_URL_MAX) {
  const text = string(raw, max).trim()
  const url = parsePlanUrl(text)
  if (hasUnsafeUrlParts(url, text)) fail()
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) fail()
  return displayUrl(url)
}

function planBaseUrl(value, { validate = false } = {}) {
  const text = string(value, PLAN_URL_MAX).trim()
  const url = parsePlanUrl(text)
  if (validate) {
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) fail()
    if (hasUnsafeUrlParts(url, text)) fail()
  }
  return displayUrl(url)
}

function planDisplay(value, { validate = false } = {}) {
  const input = typeof value === 'string' ? value : fail()
  if (validate && SHELL_UNSAFE.test(input)) fail()
  const raw = string(input, PLAN_URL_MAX)
  return raw.replace(PLAN_URL_TOKEN, (token) => {
    const url = parsePlanUrl(token)
    if (validate) {
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) fail()
      if (hasUnsafeUrlParts(url, token)) fail()
    }
    return displayUrl(url)
  }).slice(0, PLAN_URL_MAX)
}

function planIdentifier(value, { validate = false, kind } = {}) {
  const raw = string(value, PLAN_URL_MAX)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    if (validate && kind === 'npm') fail()
    const url = parsePlanUrl(raw)
    if (validate) {
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) fail()
      if (hasUnsafeUrlParts(url, raw)) fail()
    }
    return displayUrl(url)
  }
  if (validate) {
    if (kind === 'http') fail()
    if (kind === 'npm' && !/^[A-Za-z0-9@._/-]+$/.test(raw)) fail()
  }
  return clean(raw, PLAN_URL_MAX)
}

function warnings(value) {
  if (!Array.isArray(value)) fail()
  return value.slice(0, WARNINGS_MAX).map((item) => {
    if (typeof item !== 'string') fail()
    return clean(item, WARNING_MAX)
  })
}

function installPlan(value, { validate = false } = {}) {
  const row = object(value)
  const kind = enumValue(row.kind, ['http', 'npm'])
  const transport = field(row, 'transport', 64)
  if (validate) {
    if (kind === 'http') {
      if (transport !== 'streamable-http') fail()
      strictPlanUrl(row.targetDisplay)
      if ('identifier' in row) strictPlanUrl(row.identifier)
      if ('registryBaseUrl' in row) planBaseUrl(row.registryBaseUrl, { validate: true })
    } else {
      if (transport !== 'stdio') fail()
      if ('identifier' in row) {
        const identifier = string(row.identifier, PLAN_URL_MAX)
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(identifier) ||
            !/^[A-Za-z0-9@._/-]+$/.test(identifier)) fail()
      }
      if ('registryBaseUrl' in row) planBaseUrl(row.registryBaseUrl, { validate: true })
      if ('version' in row) {
        const version = string(row.version, VERSION_MAX)
        if (SHELL_UNSAFE.test(version) || /\s/.test(version)) fail()
      }
      if ('runtimeHint' in row) {
        const runtimeHint = string(row.runtimeHint, 128)
        if (!/^[A-Za-z0-9._-]+$/.test(runtimeHint)) fail()
      }
    }
  }
  const result = {
    kind,
    transport,
    targetDisplay: planDisplay(row.targetDisplay, { validate }),
  }
  const registryType = optional(row, 'registryType', 64)
  if (registryType !== undefined) result.registryType = registryType
  if ('registryBaseUrl' in row) {
    result.registryBaseUrl = planBaseUrl(row.registryBaseUrl, { validate })
  }
  if ('identifier' in row) {
    result.identifier = planIdentifier(row.identifier, { validate, kind })
  }
  const version = optional(row, 'version', VERSION_MAX)
  if (version !== undefined) result.version = version
  const runtimeHint = optional(row, 'runtimeHint', 128)
  if (runtimeHint !== undefined) result.runtimeHint = runtimeHint
  if ('warnings' in row) result.warnings = warnings(row.warnings)
  return result
}

export function projectSettings(data) {
  const row = object(data)
  return {
    name: field(row, 'name', LOCAL_NAME_MAX),
    disabled: boolean(row.disabled),
    direct: boolean(row.direct),
    configTag: field(row, 'configTag', TAG_MAX),
  }
}

export function projectInstalled(data) {
  const row = object(data)
  if (typeof row.writable !== 'boolean') fail()
  if (!Array.isArray(row.servers)) fail()
  return {
    writable: row.writable,
    servers: row.servers.map(installedServer),
    ...(Array.isArray(row.sources) ? { sources: row.sources.slice(0, SOURCE_LIMIT).map(sourceEntry) } : {}),
  }
}

function sourceEntry(value) {
  const row = object(value)
  const result = { source: normalizedSource(row.source) }
  const sourceAlias = optional(row, 'sourceAlias', SOURCE_MAX)
  if (sourceAlias !== undefined) result.sourceAlias = sourceAlias
  return result
}

export function projectMarketList(data) {
  const row = object(data)
  const result = { source: normalizedSource(row.source) }
  const sourceAlias = optional(row, 'sourceAlias', SOURCE_MAX)
  if (sourceAlias !== undefined) result.sourceAlias = sourceAlias
  if ('sources' in row) {
    if (!Array.isArray(row.sources)) fail()
    result.sources = row.sources.slice(0, SOURCE_LIMIT).map(sourceEntry)
  }
  if (!Array.isArray(row.items)) fail()
  result.items = row.items.map((value) => {
    const item = object(value)
    const projected = {
      name: field(item, 'name', NAME_MAX),
      version: field(item, 'version', VERSION_MAX),
      description: field(item, 'description', DESCRIPTION_MAX, { allowEmpty: true }),
      status: field(item, 'status', 64),
    }
    const title = optional(item, 'title', DESCRIPTION_MAX, { allowEmpty: true })
    if (title !== undefined) projected.title = title
    return projected
  })
  if ('nextCursor' in row) {
    result.nextCursor = field(row, 'nextCursor', CURSOR_MAX)
  }
  return result
}

export function projectMarketDetail(data) {
  const row = object(data)
  const install = object(row.install)
  const allowed = boolean(install.allowed)
  const projectedInstall = { allowed }
  const reason = optional(install, 'reason', ERROR_MAX, { allowEmpty: true })
  if (reason !== undefined) projectedInstall.reason = reason
  const suggestedName = optional(install, 'suggestedName', LOCAL_NAME_MAX)
  if (suggestedName !== undefined) projectedInstall.suggestedName = suggestedName
  const transport = optional(install, 'transport', 64)
  if (transport !== undefined) projectedInstall.transport = transport
  const rawTargetDisplay = 'targetDisplay' in install ? string(install.targetDisplay, PLAN_URL_MAX) : undefined
  const planTag = optional(install, 'planTag', TAG_MAX)
  if (planTag !== undefined) projectedInstall.planTag = planTag
  if ('kind' in install) projectedInstall.kind = enumValue(install.kind, ['http', 'npm'])
  if ('warnings' in install) projectedInstall.warnings = warnings(install.warnings)
  if ('plan' in install) {
    projectedInstall.plan = installPlan(install.plan, { validate: allowed })
  }
  if (allowed) {
    if (!projectedInstall.suggestedName || !projectedInstall.planTag) fail()
    if (projectedInstall.transport !== undefined &&
        !['streamable-http', 'stdio'].includes(projectedInstall.transport)) fail()
    if (projectedInstall.kind === 'http' &&
        projectedInstall.transport !== undefined && projectedInstall.transport !== 'streamable-http') fail()
    if (projectedInstall.kind === 'npm' &&
        projectedInstall.transport !== undefined && projectedInstall.transport !== 'stdio') fail()
    if (projectedInstall.plan) {
      if (projectedInstall.kind !== undefined && projectedInstall.kind !== projectedInstall.plan.kind) fail()
      if (projectedInstall.transport !== undefined &&
          projectedInstall.transport !== projectedInstall.plan.transport) fail()
    }
  }
  if (rawTargetDisplay !== undefined) {
    const kind = projectedInstall.kind ?? projectedInstall.plan?.kind
    if (allowed) {
      if (kind === 'http') strictPlanUrl(rawTargetDisplay)
      else planDisplay(rawTargetDisplay, { validate: true })
    }
    projectedInstall.targetDisplay = allowed && kind === 'http'
      ? strictPlanUrl(rawTargetDisplay)
      : planDisplay(rawTargetDisplay, { validate: allowed })
  }
  const result = {
    source: normalizedSource(row.source),
    name: field(row, 'name', NAME_MAX),
    version: field(row, 'version', VERSION_MAX),
    description: field(row, 'description', DESCRIPTION_MAX, { allowEmpty: true }),
    status: field(row, 'status', 64),
    install: projectedInstall,
  }
  const sourceAlias = optional(row, 'sourceAlias', SOURCE_MAX)
  if (sourceAlias !== undefined) result.sourceAlias = sourceAlias
  const title = optional(row, 'title', DESCRIPTION_MAX, { allowEmpty: true })
  if (title !== undefined) result.title = title
  return result
}

const receiptOutcomes = {
  install: ['installed', 'already_installed'],
  uninstall: ['removed', 'already_absent'],
  update: ['updated', 'already_up_to_date'],
}
const receiptOutcomeConfig = {
  installed: 'committed',
  removed: 'committed',
  updated: 'committed',
  already_installed: 'unchanged',
  already_absent: 'unchanged',
  already_up_to_date: 'unchanged',
}

export function projectReceipt(data, operation) {
  const row = object(data)
  const config = enumValue(row.config, ['committed', 'unchanged'])
  const outcomes = receiptOutcomes[operation] ??
    ['installed', 'removed', 'already_installed', 'already_absent', 'updated', 'already_up_to_date']
  const outcome = enumValue(row.outcome, outcomes)
  if (receiptOutcomeConfig[outcome] !== config) fail()
  const name = field(row, 'name', LOCAL_NAME_MAX)
  if (row.appliesTo !== 'new_host_assemblies') fail()
  const runtimeRow = object(row.runtime)
  const runtime = { status: enumValue(runtimeRow.status, ['skipped']) }
  const reason = optional(runtimeRow, 'reason', ERROR_MAX, { allowEmpty: true })
  if (reason !== undefined) runtime.reason = reason
  const receipt = { config, outcome, name, appliesTo: 'new_host_assemblies', runtime }
  const fromVersion = optional(row, 'fromVersion', VERSION_MAX)
  if (fromVersion !== undefined) receipt.fromVersion = fromVersion
  const toVersion = optional(row, 'toVersion', VERSION_MAX)
  if (toVersion !== undefined) receipt.toVersion = toVersion
  return receipt
}

export function projectCheck(data) {
  const row = object(data)
  const observedAt = field(row, 'observedAt', 64)
  if (!Array.isArray(row.items)) fail()
  const items = row.items.map((value) => {
    const item = object(value)
    const status = enumValue(item.status, ['up_to_date', 'update_available', 'unavailable'])
    const result = {
      localName: field(item, 'localName', LOCAL_NAME_MAX),
      registry: registry(item.registry),
      status,
    }
    const latestVersion = optional(item, 'latestVersion', VERSION_MAX)
    if (latestVersion !== undefined) result.latestVersion = latestVersion
    const planTag = optional(item, 'planTag', TAG_MAX)
    if (planTag !== undefined) result.planTag = planTag
    if ('plan' in item) {
      result.plan = installPlan(item.plan, { validate: status === 'update_available' })
    }
    const reason = optional(item, 'reason', ERROR_MAX, { allowEmpty: true })
    if (reason !== undefined) result.reason = reason
    if ('installChanged' in item) result.installChanged = boolean(item.installChanged)
    if ('installMethodChanged' in item) result.installMethodChanged = boolean(item.installMethodChanged)
    const checkedAt = optional(item, 'checkedAt', 64)
    if (checkedAt !== undefined) result.checkedAt = checkedAt
    if (status === 'update_available' && (!result.latestVersion || !result.planTag || !result.plan)) fail()
    return result
  })
  return { observedAt, items }
}

const DIAGNOSTIC_SCOPES = ['global', 'project', 'plugin', 'builtin', 'acp', 'workspace_remote', 'unknown']
const DIAGNOSTIC_STATUSES = ['pass', 'warn', 'fail', 'unknown', 'skip']
const DIAGNOSTIC_MODES = ['static', 'deep']

function diagnosticNode(value, depth, state) {
  if (depth > DOCTOR_MAX_DEPTH || state.count >= DOCTOR_MAX_NODES) return undefined
  const row = object(value)
  state.count++
  const result = {
    id: field(row, 'id', 256),
    status: enumValue(row.status, DIAGNOSTIC_STATUSES),
    blocking: boolean(row.blocking),
    message: field(row, 'message', DESCRIPTION_MAX, { allowEmpty: true }),
    observedAt: field(row, 'observedAt', 64),
    mode: enumValue(row.mode, DIAGNOSTIC_MODES),
  }
  const instance = optional(row, 'instance', LOCAL_NAME_MAX)
  if (instance !== undefined) result.instance = instance
  if ('scope' in row) result.scope = enumValue(row.scope, DIAGNOSTIC_SCOPES)
  const transport = optional(row, 'transport', 64)
  if (transport !== undefined) result.transport = transport
  const remediation = optional(row, 'remediation', DESCRIPTION_MAX, { allowEmpty: true })
  if (remediation !== undefined) result.remediation = remediation
  if ('children' in row && depth < DOCTOR_MAX_DEPTH) {
    if (!Array.isArray(row.children)) fail()
    const children = []
    for (const child of row.children) {
      const projected = diagnosticNode(child, depth + 1, state)
      if (projected) children.push(projected)
      if (state.count >= DOCTOR_MAX_NODES) break
    }
    result.children = children
  }
  return result
}

export function projectDoctor(data) {
  const row = object(data)
  const result = {
    mode: enumValue(row.mode, DIAGNOSTIC_MODES),
    observedAt: field(row, 'observedAt', 64),
  }
  if (!Array.isArray(row.roots)) fail()
  const state = { count: 0 }
  const roots = []
  for (const value of row.roots) {
    const node = diagnosticNode(value, 1, state)
    if (node) roots.push(node)
    if (state.count >= DOCTOR_MAX_NODES) break
  }
  result.roots = roots
  return result
}
