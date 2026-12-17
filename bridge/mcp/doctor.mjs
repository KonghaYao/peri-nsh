import { mcpLocalNameProblem } from '../../shared/mcp-name.mjs'
import { MCP_DOCTOR_MAX_NODES } from '../../shared/mcp-limits.mjs'
import { mcpError } from '../managed/mcp.mjs'
import {
  DEFAULT_REGISTRY_URL, httpInvocationProblem, installKindOf, npmInvocationProblem,
  normalizeRegistrySourceUrl, parseManagedConfig,
} from './convert.mjs'
import { hasOwn, isPlainObject } from './util.mjs'

function buildSources(registries) {
  const map = new Map()
  let hasInvalid = false
  if (!Array.isArray(registries) || registries.length === 0) {
    map.set(DEFAULT_REGISTRY_URL, { disabled: false })
    return { map, hasInvalid }
  }
  for (const entry of registries) {
    const source = normalizeRegistrySourceUrl(entry?.url)
    if (!source) {
      hasInvalid = true
      continue
    }
    const existing = map.get(source)
    if (existing) {
      if (entry.disabled === true) existing.disabled = true
      continue
    }
    map.set(source, { disabled: entry.disabled === true })
  }
  return { map, hasInvalid }
}

function hasLocalAuth(entry) {
  for (const key of ['env', 'headers', 'oauth']) {
    if (!hasOwn(entry, key)) continue
    const value = entry[key]
    if (Array.isArray(value) && value.length > 0) return true
    if (isPlainObject(value) && Object.keys(value).length > 0) return true
    if (typeof value === 'string' && value.trim()) return true
  }
  return false
}

export function buildDoctor({
  effectiveServers,
  registries,
  observedAt,
  localName,
  deep = false,
}) {
  const entries = Object.entries(effectiveServers ?? {})
  if (localName !== undefined && !entries.some(([name]) => name === localName)) {
    throw mcpError('mcp_server_not_found')
  }
  const selected = localName === undefined ? entries : entries.filter(([name]) => name === localName)
  const sources = buildSources(registries)
  const state = { count: 0 }
  const mode = deep ? 'deep' : 'static'

  function node(value) {
    if (state.count >= MCP_DOCTOR_MAX_NODES) return undefined
    state.count++
    return { ...value, observedAt, mode: value.mode ?? 'static' }
  }

  const make = (value) => node(value)

  function child(id, status, message, extra = {}) {
    return make({
      id,
      status,
      blocking: false,
      message,
      ...extra,
    })
  }

  const root = node({
    id: 'global',
    scope: 'global',
    status: 'pass',
    blocking: false,
    message: '全局 MCP 配置可读',
    mode: 'static',
    children: [],
  })

  let entryIndex = 0
  for (const [name, entry] of selected) {
    if (state.count >= MCP_DOCTOR_MAX_NODES) break
    const entryId = 'server-' + entryIndex++
    const problem = mcpLocalNameProblem(name)
    const children = []
    const push = (value) => {
      if (value) children.push(value)
    }
    if (problem === 'reserved') {
      const created = make({
        id: entryId,
        instance: name,
        scope: 'global',
        status: 'warn',
        blocking: false,
        message: 'Peri 保留或内置名称，nsh 不管理该条目',
        mode: 'static',
      })
      if (created) root.children.push(created)
      continue
    }
    if (problem) {
      const created = make({
        id: entryId,
        instance: name,
        scope: 'global',
        status: 'fail',
        blocking: false,
        message: 'MCP 名称不符合 Peri 配置规则',
        mode: 'static',
      })
      if (created) root.children.push(created)
      continue
    }
    if (!isPlainObject(entry)) {
      const created = make({
        id: entryId,
        instance: name,
        scope: 'global',
        status: 'fail',
        blocking: false,
        message: 'MCP 条目不是有效的配置对象',
        mode: 'static',
      })
      if (created) root.children.push(created)
      continue
    }
    if (entry.disabled === true) {
      const created = make({
        id: entryId,
        instance: name,
        scope: 'global',
        status: 'skip',
        blocking: false,
        message: '已禁用的 MCP 服务',
        mode: 'static',
      })
      if (created) root.children.push(created)
      continue
    }
    const hasUrl = typeof entry.url === 'string' && entry.url.trim() !== ''
    const hasCommand = typeof entry.command === 'string' && entry.command.trim() !== ''
    const kind = installKindOf(entry)
    if ((hasUrl && hasCommand) || (!hasUrl && !hasCommand)) {
      const created = make({
        id: entryId,
        instance: name,
        scope: 'global',
        status: 'fail',
        blocking: false,
        message: 'MCP 配置形状无效：需要且只能配置 url 或 command',
        mode: 'static',
      })
      if (created) root.children.push(created)
      continue
    }
    const transport = kind === 'http' ? 'streamable-http' : kind === 'npm' ? 'stdio' : undefined
    const meta = parseManagedConfig(entry)
    const hasManagedMeta = hasOwn(entry, 'x-registry')
    let status = hasManagedMeta ? 'pass' : 'warn'
    let message = hasManagedMeta ? '受管 MCP 配置有效' : '手工配置的 MCP 服务，不由 Registry 管理'
    const setFailure = (text) => {
      status = 'fail'
      message = text
    }
    const setWarn = (text) => {
      if (status === 'pass') {
        status = 'warn'
        message = text
      }
    }
    if (hasManagedMeta && !meta) {
      setFailure('受管元数据 x-registry 无法解析或结构无效')
      push(child(entryId + '-meta', 'fail', '受管元数据 x-registry 无法解析或结构无效'))
    } else if (meta) {
      if (meta.kind === 'npm') {
        const invocationProblem = npmInvocationProblem(entry, meta)
        if (invocationProblem) {
          setFailure(invocationProblem)
          push(child(entryId + '-install', 'fail', invocationProblem))
        }
      } else {
        const invocationProblem = httpInvocationProblem(entry, meta)
        if (invocationProblem) {
          setFailure(invocationProblem)
          push(child(entryId + '-install', 'fail', invocationProblem))
        }
      }
      const source = sources.map.get(meta.registry)
      if (!source) {
        const text = sources.hasInvalid
          ? '受管元数据指向的 Registry 来源未配置或配置无效'
          : '受管元数据指向未配置的 Registry 来源'
        setFailure(text)
        push(child(entryId + '-source', 'fail', text))
      } else if (source.disabled) {
        const text = '受管元数据指向已禁用的 Registry 来源'
        setFailure(text)
        push(child(entryId + '-source', 'fail', text))
      } else {
        push(child(entryId + '-source', 'pass', 'Registry 来源已配置并启用'))
      }
    } else if (kind === 'http') {
      const invocationProblem = httpInvocationProblem(entry, { kind: 'http' })
      if (invocationProblem) {
        const text = '远程地址不符合安全规则'
        setWarn(text)
        push(child(entryId + '-url', 'warn', text))
      }
    }
    if (hasLocalAuth(entry)) {
      const text = '存在本地认证配置，未验证'
      setWarn(text)
      push(child(entryId + '-auth', 'warn', text))
    }
    push(child(entryId + '-connectivity', 'unknown', '静态诊断不验证服务连通性或工具列表'))
    const created = make({
      id: entryId,
      instance: name,
      scope: 'global',
      ...(transport ? { transport } : {}),
      status,
      blocking: false,
      message,
      ...(status === 'fail' ? { remediation: '请修正该服务的全局 MCP 配置，或卸载后重新安装' } : {}),
      mode: 'static',
      children,
    })
    if (created) root.children.push(created)
  }

  if (deep) {
    const deepNode = make({
      id: 'deep-host',
      scope: 'global',
      status: 'unknown',
      blocking: false,
      message: '当前后端无法执行宿主深度诊断，未探测 MCP 服务连接、工具或资源',
      mode: 'deep',
    })
    if (deepNode) root.children.push(deepNode)
  }

  return { mode, observedAt, roots: [root] }
}
