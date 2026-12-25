import { HttpError } from '../errors.mjs'
import { mcpError } from '../managed/mcp.mjs'
import { mcpLocalNameProblem } from '../../shared/mcp-name.mjs'
import {
  MCP_CHECK_CONCURRENCY, MCP_CHECK_DEADLINE_MS, MCP_ERROR_MAX,
} from '../../shared/mcp-limits.mjs'
import {
  convertDetail, entryFingerprint, installFingerprint, installKindOf, mergeManagedUpdate,
  officialStatus, parseManagedConfig, httpInvocationProblem, npmInvocationProblem,
} from './convert.mjs'
import { buildDoctor } from './doctor.mjs'
import { listSources, selectSource } from './registry.mjs'
import { cloneJson, hasOwn, isPlainObject, setOwn } from './util.mjs'

const RUNTIME_REASON = '当前版本不提供会话热应用；配置会在新的宿主装配时生效。'

function defaultClock() {
  return { now: () => Date.now() }
}

function runtimeSkipped() {
  return { status: 'skipped', reason: RUNTIME_REASON }
}

function receiptFor(operation, result, localName) {
  const outcome = result.outcome
  const unchanged = typeof outcome === 'string' && outcome.startsWith('already_')
  const receipt = {
    config: unchanged ? 'unchanged' : 'committed',
    outcome,
    name: localName,
    appliesTo: 'new_host_assemblies',
    runtime: runtimeSkipped(),
  }
  if (result.fromVersion !== undefined) receipt.fromVersion = result.fromVersion
  if (result.toVersion !== undefined) receipt.toVersion = result.toVersion
  return receipt
}

function localSources(registries) {
  // Bad registry settings must not block access to the installed list.
  try {
    return listSources(registries)
  } catch {
    return []
  }
}

function marketChoices(enabled) {
  if (enabled.length < 2) return {}
  return { sources: enabled.map(({ source, sourceAlias }) => ({ source, sourceAlias })) }
}

function registryRef(source, aliases, name, version) {
  const alias = aliases.get(source)
  return {
    source,
    ...(alias !== undefined ? { sourceAlias: alias } : {}),
    name,
    version,
  }
}

function sameInstallPlan(existing, desired) {
  if (!isPlainObject(existing) || !isPlainObject(desired)) return false
  const left = parseManagedConfig(existing)
  const right = parseManagedConfig(desired)
  if (!left || !right) return false
  if (left.registry !== right.registry || left.name !== right.name ||
      left.version !== right.version || left.kind !== right.kind) return false
  try {
    return installFingerprint(existing) === installFingerprint(desired)
  } catch {
    return false
  }
}

function controlledReason(error) {
  if (error instanceof HttpError) {
    switch (error.code) {
      case 'mcp_market_timeout':
        return 'Registry 请求超时'
      case 'mcp_market_rate_limited':
        return 'Registry 请求过于频繁'
      case 'mcp_market_not_found':
        return 'Registry 中找不到该服务'
      case 'mcp_market_bad_response':
        return 'Registry 返回的数据无效'
      case 'mcp_market_unavailable':
        return 'Registry 当前不可用'
      case 'invalid_input':
        return 'Registry 请求参数无效'
      case 'mcp_config_unavailable':
        return 'Registry 配置不可用'
      default:
        break
    }
  }
  return '无法确认 Registry 中的最新版本'
}

function unavailableItem(localName, ref, reason, { latestVersion, installChanged, installMethodChanged, checkedAt } = {}) {
  const item = { localName, registry: ref, status: 'unavailable', reason: reason.slice(0, MCP_ERROR_MAX) }
  if (latestVersion !== undefined) item.latestVersion = latestVersion
  if (installChanged !== undefined) item.installChanged = installChanged
  if (installMethodChanged !== undefined) item.installMethodChanged = installMethodChanged
  if (checkedAt !== undefined) item.checkedAt = checkedAt
  return item
}

export function createMcpService({
  store,
  registry,
  tags,
  clock = defaultClock(),
  checkConcurrency = MCP_CHECK_CONCURRENCY,
  checkDeadlineMs = MCP_CHECK_DEADLINE_MS,
}) {
  if (!store || !registry || !tags) throw new TypeError('service requires store, registry and tags')
  const iso = () => new Date(clock.now()).toISOString()

  async function installed(signal) {
    const settings = await store.read()
    signal?.throwIfAborted?.()
    const sources = localSources(settings.registries)
    const aliases = new Map(sources.map(item => [item.source, item.sourceAlias]))
    const servers = Object.entries(settings.effectiveServers).map(([name, config]) => {
      const kind = installKindOf(config)
      const transport = kind === 'http' ? 'streamable-http' : kind === 'npm' ? 'stdio' : 'unknown'
      const meta = parseManagedConfig(config)
      const validName = mcpLocalNameProblem(name) === ''
      const canUninstall = validName && Boolean(meta)
      const row = {
        name,
        transport,
        disabled: config?.disabled === true,
        canUninstall,
      }
      if (meta) row.registry = registryRef(meta.registry, aliases, meta.name, meta.version)
      if (canUninstall) {
        row.entryTag = tags.entryTagFor({
          localName: name,
          fingerprint: entryFingerprint(config),
          operation: 'uninstall',
        })
      }
      return row
    })
    // The source picker must work even if the first registry is offline.
    return { writable: settings.writable, servers, ...marketChoices(sources.filter(item => !item.disabled)) }
  }

  async function session() {
    throw mcpError('mcp_session_unsupported')
  }

  async function marketList({ q, cursor, source } = {}, signal) {
    const settings = await store.read()
    const { selected, enabled } = selectSource(settings.registries, source)
    const search = typeof q === 'string' ? q.trim() : ''
    if (search && Array.from(search).length < 3) throw mcpError('invalid_input')
    let upstreamCursor
    if (cursor !== undefined) {
      upstreamCursor = tags.readCursor(cursor, { source: selected.source, q: search }).cursor
    }
    signal?.throwIfAborted?.()
    const result = await registry.list({
      source: selected.source,
      q: search,
      ...(upstreamCursor !== undefined ? { cursor: upstreamCursor } : {}),
      signal,
    })
    const items = result.records.map((record) => {
      const server = record.server
      const item = {
        name: server.name,
        version: server.version,
        description: server.description ?? '',
        status: officialStatus(record) || 'unknown',
      }
      if (server.title !== undefined) item.title = server.title
      return item
    })
    const response = {
      source: selected.source,
      ...(selected.sourceAlias !== undefined ? { sourceAlias: selected.sourceAlias } : {}),
      ...marketChoices(enabled),
      items,
    }
    if (result.nextCursor !== undefined) {
      response.nextCursor = tags.createCursor({
        source: selected.source,
        q: search,
        cursor: result.nextCursor,
      })
    }
    return response
  }

  async function marketDetail({ name, version, source }, signal) {
    const settings = await store.read()
    const { selected } = selectSource(settings.registries, source)
    signal?.throwIfAborted?.()
    const { record } = await registry.detail({
      source: selected.source,
      name,
      version,
      signal,
    })
    const server = record.server
    const converted = convertDetail(record, selected.source)
    const status = officialStatus(record) || 'unknown'
    const base = {
      source: selected.source,
      ...(selected.sourceAlias !== undefined ? { sourceAlias: selected.sourceAlias } : {}),
      name: server.name,
      version: server.version,
      description: server.description ?? '',
      status,
    }
    if (server.title !== undefined) base.title = server.title
    if (!converted.allowed) {
      base.install = {
        allowed: false,
        reason: converted.reason,
        ...(converted.warnings?.length ? { warnings: converted.warnings } : {}),
      }
      return base
    }
    const planTag = tags.createPlan({
      operation: 'install',
      source: selected.source,
      name: server.name,
      version: server.version,
      config: converted.config,
      plan: converted.plan,
      warnings: converted.warnings,
      kind: converted.kind,
      transport: converted.transport,
      suggestedName: converted.suggestedName,
    })
    base.install = {
      allowed: true,
      suggestedName: converted.suggestedName,
      transport: converted.transport,
      targetDisplay: converted.targetDisplay,
      planTag,
      kind: converted.kind,
      warnings: converted.warnings,
      plan: converted.plan,
    }
    return base
  }

  async function buildCheckItem(localName, config, meta, aliases, sourceMap, observedAt, options) {
    const ref = registryRef(meta.registry, aliases, meta.name, meta.version)
    const sourceInfo = sourceMap.get(meta.registry)
    if (!sourceInfo) {
      return unavailableItem(localName, ref, '配置的 Registry 来源不存在', { checkedAt: observedAt })
    }
    if (sourceInfo.disabled) {
      return unavailableItem(localName, ref, '配置的 Registry 来源已禁用', { checkedAt: observedAt })
    }
    let record
    try {
      const latest = await registry.latest({
        source: meta.registry,
        name: meta.name,
        signal: options.requestSignal,
      })
      record = latest.record
    } catch (error) {
      if (options.callerSignal?.aborted) throw error
      if (options.internalSignal?.aborted) {
        return unavailableItem(localName, ref, '检查超时', { checkedAt: observedAt })
      }
      if (options.throwErrors) throw error
      return unavailableItem(localName, ref, controlledReason(error), { checkedAt: observedAt })
    }
    const latestVersion = record.server.version
    const converted = convertDetail(record, meta.registry)
    const existingFingerprint = installFingerprint(config)
    if (!converted.allowed) {
      return unavailableItem(localName, ref, converted.reason, {
        latestVersion,
        checkedAt: observedAt,
      })
    }
    const desiredFingerprint = installFingerprint(converted.config)
    const installChanged = existingFingerprint !== desiredFingerprint
    const methodChanged = converted.kind !== meta.kind
    if (meta.version === latestVersion && !installChanged) {
      return {
        localName,
        registry: ref,
        status: 'up_to_date',
        latestVersion,
        installChanged: false,
        installMethodChanged: methodChanged,
        checkedAt: observedAt,
      }
    }
    const planTag = tags.createPlan({
      operation: 'update',
      source: meta.registry,
      name: meta.name,
      version: latestVersion,
      localName,
      config: converted.config,
      plan: converted.plan,
      warnings: converted.warnings,
      kind: converted.kind,
      transport: converted.transport,
      suggestedName: converted.suggestedName,
      existingFingerprint: entryFingerprint(config),
      fromVersion: meta.version,
    })
    return {
      localName,
      registry: ref,
      status: 'update_available',
      latestVersion,
      planTag,
      plan: converted.plan,
      installChanged,
      installMethodChanged: methodChanged,
      checkedAt: observedAt,
    }
  }

  async function check({ localName } = {}, signal) {
    const observedAt = iso()
    const settings = await store.read()
    const sources = listSources(settings.registries)
    const sourceMap = new Map(sources.map((item) => [item.source, item]))
    const aliases = new Map()
    for (const item of sources) {
      if (!aliases.has(item.source)) aliases.set(item.source, item.sourceAlias)
    }
    const entries = Object.entries(settings.effectiveServers)
    if (localName !== undefined) {
      const pair = entries.find(([name]) => name === localName)
      if (!pair) throw mcpError('mcp_server_not_found')
      const config = pair[1]
      const meta = mcpLocalNameProblem(localName) === '' ? parseManagedConfig(config) : undefined
      if (!meta) throw mcpError('mcp_not_registry_managed')
      signal?.throwIfAborted?.()
      const item = await buildCheckItem(localName, config, meta, aliases, sourceMap, observedAt, {
        throwErrors: true,
        requestSignal: signal,
        callerSignal: signal,
      })
      return { observedAt, items: [item] }
    }
    const managed = entries
      .filter(([name, config]) => mcpLocalNameProblem(name) === '' && Boolean(parseManagedConfig(config)))
      .map(([name, config]) => ({ name, config, meta: parseManagedConfig(config) }))
    const items = new Array(managed.length)
    if (managed.length === 0) return { observedAt, items }
    const internal = new AbortController()
    let deadlineHit = false
    const deadline = setTimeout(() => {
      deadlineHit = true
      internal.abort()
    }, checkDeadlineMs)
    const requestSignal = signal ? AbortSignal.any([signal, internal.signal]) : internal.signal
    let index = 0
    async function worker() {
      for (;;) {
        if (signal?.aborted) {
          signal.throwIfAborted?.()
          throw signal.reason instanceof Error ? signal.reason : new Error('aborted')
        }
        const current = index++
        if (current >= managed.length) return
        const entry = managed[current]
        if (deadlineHit || internal.signal.aborted) {
          items[current] = unavailableItem(entry.name, registryRef(entry.meta.registry, aliases, entry.meta.name, entry.meta.version),
            '检查超时', { checkedAt: observedAt })
          continue
        }
        try {
          items[current] = await buildCheckItem(entry.name, entry.config, entry.meta, aliases, sourceMap, observedAt, {
            throwErrors: false,
            requestSignal,
            callerSignal: signal,
            internalSignal: internal.signal,
          })
        } catch (error) {
          if (signal?.aborted) throw error
          if (internal.signal.aborted) {
            items[current] = unavailableItem(entry.name, registryRef(entry.meta.registry, aliases, entry.meta.name, entry.meta.version),
              '检查超时', { checkedAt: observedAt })
          } else {
            items[current] = unavailableItem(entry.name, registryRef(entry.meta.registry, aliases, entry.meta.name, entry.meta.version),
              controlledReason(error), { checkedAt: observedAt })
          }
        }
      }
    }
    try {
      const count = Math.max(1, Math.min(checkConcurrency, managed.length))
      await Promise.all(Array.from({ length: count }, () => worker()))
    } finally {
      clearTimeout(deadline)
    }
    return { observedAt, items }
  }

  async function install({ name, version, localName, planTag }) {
    if (mcpLocalNameProblem(localName) !== '') throw mcpError('invalid_input')
    const plan = tags.readPlan(planTag, { operation: 'install', name, version })
    if (!isPlainObject(plan.config)) throw mcpError('mcp_plan_changed')
    const desiredMeta = parseManagedConfig(plan.config)
    if (!desiredMeta || desiredMeta.registry !== plan.source || desiredMeta.name !== plan.name ||
        desiredMeta.version !== plan.version) throw mcpError('mcp_plan_changed')
    const result = await store.mutate((ctx) => {
      const sources = listSources(ctx.registries)
      const source = sources.find((item) => item.source === plan.source)
      if (!source || source.disabled) throw mcpError('mcp_plan_changed')
      if (hasOwn(ctx.servers, localName)) {
        const existing = ctx.servers[localName]
        if (sameInstallPlan(existing, plan.config)) {
          return { changed: false, outcome: 'already_installed' }
        }
        throw mcpError('mcp_name_conflict')
      }
      setOwn(ctx.servers, localName, cloneJson(plan.config))
      return { changed: true, outcome: 'installed' }
    })
    return receiptFor('install', result, localName)
  }

  // Never expose raw command lines, headers, secrets or arbitrary config
  // fields. The settings tag cannot be used to delete a server, or vice versa.
  function policy(servers, name) {
    if (mcpLocalNameProblem(name)) throw mcpError('invalid_input')
    if (!hasOwn(servers, name)) throw mcpError('mcp_server_not_found')
    const config = servers[name]
    const meta = parseManagedConfig(config)
    if (!meta) throw mcpError('mcp_not_registry_managed')
    const unsafe = meta.kind === 'npm' ? npmInvocationProblem(config, meta) : httpInvocationProblem(config, meta)
    const invalidPolicy = ['disabled', 'defer_loading', 'deferLoading'].some(key =>
      hasOwn(config, key) && typeof config[key] !== 'boolean')
    if (unsafe || invalidPolicy || installKindOf(config) !== meta.kind || config.system_mcp || config.systemMcp || config.dynamic ||
        (hasOwn(config, 'defer_loading') && hasOwn(config, 'deferLoading'))) {
      throw new HttpError(409, '此插件的启动方式或策略已自定义，请在 Peri 设置中修改。', 'mcp_custom_policy')
    }
    return {
      name,
      disabled: config.disabled === true,
      direct: (config.defer_loading ?? config.deferLoading) === false,
      configTag: tags.entryTagFor({ localName: name, fingerprint: entryFingerprint(config), operation: 'configure' }),
    }
  }

  async function settings({ localName }, signal) {
    const snapshot = await store.read()
    signal?.throwIfAborted()
    return policy(snapshot.effectiveServers, localName)
  }

  async function configure({ localName, disabled, direct, configTag }) {
    if (typeof disabled !== 'boolean' || typeof direct !== 'boolean') throw mcpError('invalid_input')
    const result = await store.mutate(({ servers }) => {
      const previous = policy(servers, localName)
      const config = servers[localName]
      if (!tags.verifyEntryTag(configTag, {
        localName, fingerprint: entryFingerprint(config), operation: 'configure',
      })) throw mcpError('mcp_config_conflict')
      if (previous.disabled === disabled && previous.direct === direct) return { changed: false }
      if (previous.disabled !== disabled) config.disabled = disabled
      if (previous.direct !== direct) {
        // Mini rejects a document containing both spellings.
        config[hasOwn(config, 'deferLoading') ? 'deferLoading' : 'defer_loading'] = !direct
      }
      return { changed: true }
    })
    return policy(result.after, localName)
  }

  async function uninstall({ localName, entryTag }) {
    if (mcpLocalNameProblem(localName) !== '') throw mcpError('invalid_input')
    const result = await store.mutate((ctx) => {
      if (!hasOwn(ctx.servers, localName)) {
        return { changed: false, outcome: 'already_absent' }
      }
      const existing = ctx.servers[localName]
      const meta = parseManagedConfig(existing)
      if (!meta) throw mcpError('mcp_not_registry_managed')
      const fingerprint = entryFingerprint(existing)
      if (!tags.verifyEntryTag(entryTag, { localName, fingerprint, operation: 'uninstall' })) {
        throw mcpError('mcp_config_conflict')
      }
      delete ctx.servers[localName]
      return { changed: true, outcome: 'removed' }
    })
    return receiptFor('uninstall', result, localName)
  }

  async function update({ localName, version, planTag }) {
    if (mcpLocalNameProblem(localName) !== '') throw mcpError('invalid_input')
    const plan = tags.readPlan(planTag, { operation: 'update', localName, version })
    if (!isPlainObject(plan.config)) throw mcpError('mcp_plan_changed')
    const desiredMeta = parseManagedConfig(plan.config)
    if (!desiredMeta || desiredMeta.registry !== plan.source || desiredMeta.name !== plan.name ||
        desiredMeta.version !== plan.version) throw mcpError('mcp_plan_changed')
    const result = await store.mutate((ctx) => {
      const sources = listSources(ctx.registries)
      const source = sources.find((item) => item.source === plan.source)
      if (!source || source.disabled) throw mcpError('mcp_plan_changed')
      if (!hasOwn(ctx.servers, localName)) throw mcpError('mcp_server_not_found')
      const existing = ctx.servers[localName]
      const existingMeta = parseManagedConfig(existing)
      if (mcpLocalNameProblem(localName) !== '' || !existingMeta) {
        throw mcpError('mcp_not_registry_managed')
      }
      if (existingMeta.version === plan.version &&
          installFingerprint(existing) === installFingerprint(plan.config)) {
        return {
          changed: false,
          outcome: 'already_up_to_date',
          fromVersion: existingMeta.version,
          toVersion: plan.version,
        }
      }
      const existingKind = installKindOf(existing)
      const desiredKind = installKindOf(plan.config)
      if (existingKind === 'unknown' || desiredKind === 'unknown' || existingKind !== desiredKind) {
        throw mcpError('mcp_install_method_changed')
      }
      if (plan.existingFingerprint !== undefined &&
          entryFingerprint(existing) !== plan.existingFingerprint) {
        throw mcpError('mcp_config_conflict')
      }
      let merged
      try {
        merged = mergeManagedUpdate(existing, plan.config)
      } catch (error) {
        if (error?.code === 'mcp_install_method_changed') throw mcpError('mcp_install_method_changed')
        throw error
      }
      setOwn(ctx.servers, localName, merged)
      return {
        changed: true,
        outcome: 'updated',
        fromVersion: existingMeta.version,
        toVersion: plan.version,
      }
    })
    return receiptFor('update', result, localName)
  }

  async function doctor({ localName, deep } = {}, signal) {
    if (deep === true && localName === undefined) throw mcpError('invalid_input')
    const observedAt = iso()
    const settings = await store.read()
    const build = buildDoctor({
      effectiveServers: settings.effectiveServers,
      registries: settings.registries,
      observedAt,
      localName,
      deep: deep === true,
    })
    signal?.throwIfAborted?.()
    return build
  }

  function close() {
    tags.close?.()
  }

  return { installed, session, marketList, marketDetail, check, install, uninstall, update, doctor, settings, configure, close }
}
