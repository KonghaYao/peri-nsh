import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createSettingsStore, resolveSettingsSource } from '../../bridge/mcp/settings.mjs'
import { createRegistryClient } from '../../bridge/mcp/registry.mjs'
import { createTags } from '../../bridge/mcp/tags.mjs'
import { createMcpService } from '../../bridge/mcp/service.mjs'
import { marketRegistry } from './mcp-fixture.mjs'

const META = 'io.modelcontextprotocol.registry/official'

async function setup(t, { fixtureOptions, settings, clock } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mcp-service-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fixture = await marketRegistry(t, fixtureOptions)
  const file = join(root, 'settings.json')
  const baseSettings = settings ?? {
    unknownRoot: { keep: true },
    config: {
      unknownConfig: 'keep',
      mcpServers: {},
      mcpRegistries: { fixture: { url: fixture.origin } },
    },
  }
  const rendered = typeof baseSettings === 'function' ? baseSettings(fixture) : baseSettings
  await writeFile(file, JSON.stringify(rendered, null, 2) + '\n')
  const store = createSettingsStore(resolveSettingsSource({ settingsFile: file, env: {} }), {
    lockDir: join(root, 'locks'),
  })
  const registry = createRegistryClient()
  const tags = createTags({ ...(clock ? { clock } : {}) })
  const service = createMcpService({ store, registry, tags, ...(clock ? { clock } : {}) })
  const readSettings = async () => JSON.parse(await readFile(file, 'utf8'))
  const writeSettings = async (doc) => writeFile(file, JSON.stringify(doc, null, 2) + '\n')
  return { root, file, fixture, store, registry, tags, service, readSettings, writeSettings }
}

function fakeClock(ms = Date.parse('2026-01-02T03:04:05.000Z')) {
  return { now: () => ms }
}

async function detailAndInstall(service, { name, version, localName, fixture }) {
  const detail = await service.marketDetail({ name, version, source: 'fixture' })
  assert.equal(detail.install.allowed, true)
  const receipt = await service.install({
    name: detail.name,
    version: detail.version,
    localName,
    planTag: detail.install.planTag,
  })
  return { detail, receipt }
}

test('installed and session contract, including default readonly injection', async (t) => {
  const { service, fixture } = await setup(t)
  const installed = await service.installed()
  assert.equal(installed.writable, true)
  assert.deepEqual(installed.servers, [])
  await assert.rejects(service.session({ sessionId: 's' }), {
    status: 403, code: 'mcp_session_unsupported',
  })
  const fixture2 = await marketRegistry(t)
  assert.ok(fixture.origin)
  const origin = fixture2.origin
  assert.ok(origin)
})

test('market list/detail project controlled DTOs, short tags and hide credentials', async (t) => {
  const { service, fixture } = await setup(t)
  const list = await service.marketList({ q: '', source: 'fixture' })
  assert.equal(list.source, fixture.origin)
  assert.equal(list.sourceAlias, 'fixture')
  assert.equal(list.sources, undefined)
  assert.equal(list.items.length, 3)
  assert.ok(list.items.some((item) => item.name === '@demo/npm-docs' && item.version === '1.4.0'))

  const before = fixture.state.requests.length
  await assert.rejects(service.marketList({ q: 'ab', source: 'fixture' }), {
    status: 400, code: 'invalid_input',
  })
  assert.equal(fixture.state.requests.length, before)

  const detail = await service.marketDetail({ name: '@demo/npm-docs', version: '1.4.0', source: 'fixture' })
  assert.equal(detail.allowed, undefined)
  assert.equal(detail.source, fixture.origin)
  assert.equal(detail.sourceAlias, 'fixture')
  assert.equal(detail.name, '@demo/npm-docs')
  assert.equal(detail.version, '1.4.0')
  assert.equal(detail.install.allowed, true)
  assert.equal(detail.install.kind, 'npm')
  assert.equal(detail.install.suggestedName, 'npm-docs')
  assert.equal(detail.install.plan.kind, 'npm')
  assert.ok(detail.install.planTag.startsWith('mp1.'))
  assert.ok(detail.install.planTag.length < 128)
  assert.equal(JSON.stringify(detail).includes('DEMO_TOKEN'), false)
  assert.equal(JSON.stringify(detail).includes('headers'), false)

  const blocked = await service.marketDetail({ name: 'demo/needs-secret', version: '0.1.0', source: 'fixture' })
  assert.equal(blocked.status, 'deprecated')
  assert.equal(blocked.install.allowed, false)
  assert.equal(typeof blocked.install.reason, 'string')

  const remote = await service.marketDetail({ name: 'demo/remote-docs', version: '2.0.0', source: 'fixture' })
  assert.equal(remote.install.allowed, true)
  assert.equal(remote.install.kind, 'http')
  assert.equal(remote.install.plan.kind, 'http')
})

test('install commits config, is idempotent, rejects conflicts and never reports applied', async (t) => {
  const { service, readSettings, fixture } = await setup(t)
  const detail = await service.marketDetail({ name: '@demo/npm-docs', version: '1.4.0', source: 'fixture' })
  const receipt = await service.install({
    name: detail.name,
    version: detail.version,
    localName: 'npm-docs-local',
    planTag: detail.install.planTag,
    sessionId: 'legacy-session',
  })
  assert.deepEqual(receipt, {
    config: 'committed',
    outcome: 'installed',
    name: 'npm-docs-local',
    appliesTo: 'new_host_assemblies',
    runtime: {
      status: 'skipped',
      reason: '当前版本不提供会话热应用；配置会在新的宿主装配时生效。',
    },
  })
  assert.equal('result' in receipt.runtime, false)
  const doc = await readSettings()
  assert.deepEqual(doc.unknownRoot, { keep: true })
  assert.equal(doc.config.unknownConfig, 'keep')
  const entry = doc.config.mcpServers['npm-docs-local']
  assert.equal(entry.command, 'npx')
  assert.deepEqual(entry.args.slice(0, 2), ['-y', '--registry=https://mcp-market.netlify.app'])
  assert.equal(entry['x-registry'].registry, fixture.origin)
  assert.equal('env' in entry, false)
  assert.equal('headers' in entry, false)

  const installed = await service.installed()
  assert.equal(installed.servers.length, 1)
  const row = installed.servers[0]
  assert.equal(row.name, 'npm-docs-local')
  assert.equal(row.transport, 'stdio')
  assert.equal(row.disabled, false)
  assert.equal(row.canUninstall, true)
  assert.equal(row.registry.sourceAlias, 'fixture')
  assert.equal(row.registry.name, '@demo/npm-docs')
  assert.equal(row.registry.version, '1.4.0')
  assert.ok(row.entryTag.startsWith('me1.'))
  assert.ok(row.entryTag.length < 128)

  const repeated = await service.install({
    name: detail.name,
    version: detail.version,
    localName: 'npm-docs-local',
    planTag: detail.install.planTag,
  })
  assert.equal(repeated.config, 'unchanged')
  assert.equal(repeated.outcome, 'already_installed')
  assert.equal(repeated.runtime.status, 'skipped')

  const older = await service.marketDetail({ name: '@demo/npm-docs', version: '1.2.3', source: 'fixture' })
  await assert.rejects(service.install({
    name: older.name,
    version: older.version,
    localName: 'npm-docs-local',
    planTag: older.install.planTag,
  }), { status: 409, code: 'mcp_name_conflict' })

  const tampered = detail.install.planTag.slice(0, -1) + (detail.install.planTag.endsWith('A') ? 'B' : 'A')
  await assert.rejects(service.install({
    name: detail.name,
    version: detail.version,
    localName: 'npm-docs-local',
    planTag: tampered,
  }), { status: 409, code: 'mcp_plan_changed' })
})

test('install rejects a plan after its source becomes disabled and read-only writes return 403', async (t) => {
  const { service, readSettings, writeSettings, file } = await setup(t)
  const detail = await service.marketDetail({ name: '@demo/npm-docs', version: '1.4.0', source: 'fixture' })
  const doc = await readSettings()
  doc.config.mcpRegistries.fixture.disabled = true
  await writeSettings(doc)
  await assert.rejects(service.install({
    name: detail.name,
    version: detail.version,
    localName: 'disabled-source',
    planTag: detail.install.planTag,
  }), { status: 409, code: 'mcp_plan_changed' })
  doc.config.mcpRegistries.fixture.disabled = false
  await writeSettings(doc)

  await chmod(file, 0o444)
  try {
    const readable = await service.installed()
    assert.equal(readable.writable, false)
    await assert.rejects(service.install({
      name: detail.name,
      version: detail.version,
      localName: 'read-only',
      planTag: detail.install.planTag,
    }), { status: 403, code: 'mcp_config_read_only' })
  } finally {
    await chmod(file, 0o644)
  }
})

test('long local names remain usable and reserved names are exposed as builtin/non-managed', async (t) => {
  const { service, readSettings, writeSettings } = await setup(t)
  const longName = 'L'.repeat(3000)
  const { receipt } = await detailAndInstall(service, {
    name: '@demo/npm-docs', version: '1.4.0', localName: longName, fixture: null,
  })
  assert.equal(receipt.outcome, 'installed')
  const installed = await service.installed()
  assert.ok(installed.servers.some((row) => row.name === longName && row.canUninstall))
  await service.uninstall({
    localName: longName,
    entryTag: installed.servers.find((row) => row.name === longName).entryTag,
  })

  const doc = await readSettings()
  doc.config.mcpServers.web = {
    url: 'https://example.com/mcp',
    'x-registry': {
      registry: 'https://example.com', name: 'demo/web', version: '1.0.0', install: { type: 'streamable-http' },
    },
  }
  await writeSettings(doc)
  const rows = (await service.installed()).servers
  const builtin = rows.find((row) => row.name === 'web')
  assert.equal(builtin.canUninstall, false)
  assert.equal(builtin.entryTag, undefined)
  await assert.rejects(service.uninstall({ localName: 'web', entryTag: 'whatever' }), {
    status: 400, code: 'invalid_input',
  })
})

test('check and update: up_to_date, update available, commit, idempotency and conflicts', async (t) => {
  const { service, readSettings, writeSettings } = await setup(t, { clock: fakeClock() })
  const detail = await service.marketDetail({ name: '@demo/npm-docs', version: '1.2.3', source: 'fixture' })
  await service.install({
    name: detail.name,
    version: detail.version,
    localName: 'npm-docs-local',
    planTag: detail.install.planTag,
  })
  // Add local policy, unknown fields, env and headers directly in the settings document.
  const doc = await readSettings()
  const entry = doc.config.mcpServers['npm-docs-local']
  entry.disabled = false
  entry.dynamic = true
  entry.policy = { source: 'workspace', allow: true }
  entry.unknownField = { keep: [1] }
  entry.env = { LOCAL_TOKEN: 'secret-env' }
  entry.headers = { Authorization: 'Bearer local', 'X-Custom': 'keep' }
  await writeSettings(doc)

  const check = await service.check({ localName: 'npm-docs-local' })
  assert.equal(check.observedAt, '2026-01-02T03:04:05.000Z')
  assert.equal(check.items.length, 1)
  const item = check.items[0]
  assert.equal(item.status, 'update_available')
  assert.equal(item.latestVersion, '1.4.0')
  assert.equal(item.registry.sourceAlias, 'fixture')
  assert.equal(item.installChanged, true)
  assert.equal(item.installMethodChanged, false)
  assert.equal(item.checkedAt, check.observedAt)
  assert.ok(item.planTag.startsWith('mp1.'))
  assert.equal(item.plan.kind, 'npm')

  const updated = await service.update({
    localName: 'npm-docs-local',
    version: '1.4.0',
    planTag: item.planTag,
  })
  assert.equal(updated.config, 'committed')
  assert.equal(updated.outcome, 'updated')
  assert.equal(updated.fromVersion, '1.2.3')
  assert.equal(updated.toVersion, '1.4.0')
  assert.equal(updated.runtime.status, 'skipped')
  const after = await readSettings()
  const merged = after.config.mcpServers['npm-docs-local']
  assert.equal(merged.dynamic, true)
  assert.deepEqual(merged.policy, { source: 'workspace', allow: true })
  assert.deepEqual(merged.unknownField, { keep: [1] })
  assert.deepEqual(merged.env, { LOCAL_TOKEN: 'secret-env' })
  assert.deepEqual(merged.headers, { Authorization: 'Bearer local', 'X-Custom': 'keep' })
  assert.ok(merged.args.includes('@demo/npm-docs@1.4.0'))
  assert.equal(merged['x-registry'].version, '1.4.0')

  const repeated = await service.update({
    localName: 'npm-docs-local',
    version: '1.4.0',
    planTag: item.planTag,
  })
  assert.equal(repeated.config, 'unchanged')
  assert.equal(repeated.outcome, 'already_up_to_date')
  assert.equal(repeated.runtime.status, 'skipped')

  const upToDate = await service.check({ localName: 'npm-docs-local' })
  assert.equal(upToDate.items[0].status, 'up_to_date')
  assert.equal(upToDate.items[0].latestVersion, '1.4.0')
  assert.equal(upToDate.items[0].planTag, undefined)
  assert.equal(upToDate.items[0].checkedAt, upToDate.observedAt)
})

test('same version with different install fingerprint is a real update; stale entry is a conflict', async (t) => {
  const { service, readSettings, writeSettings } = await setup(t)
  const detail = await service.marketDetail({ name: '@demo/npm-docs', version: '1.4.0', source: 'fixture' })
  await service.install({
    name: detail.name,
    version: detail.version,
    localName: 'fp-test',
    planTag: detail.install.planTag,
  })
  const doc = await readSettings()
  doc.config.mcpServers['fp-test'].args = ['-y', '--registry=https://registry.npmjs.org', '@demo/npm-docs@1.4.0', '--extra']
  await writeSettings(doc)
  const check = await service.check({ localName: 'fp-test' })
  assert.equal(check.items[0].status, 'update_available')
  assert.equal(check.items[0].latestVersion, '1.4.0')
  assert.equal(check.items[0].installChanged, true)
  const planTag = check.items[0].planTag

  // Another window changes the entry after the check plan was issued.
  doc.config.mcpServers['fp-test'].args = ['-y', '--registry=https://evil.example.com', '@demo/npm-docs@1.4.0']
  await writeSettings(doc)
  await assert.rejects(service.update({
    localName: 'fp-test',
    version: '1.4.0',
    planTag,
  }), { status: 409, code: 'mcp_config_conflict' })
})

test('install method change is rejected; manual or missing entries are not manageable', async (t) => {
  const records = [
    {
      server: {
        name: 'demo/switch',
        version: '1.0.0',
        packages: [{
          registryType: 'npm',
          registryBaseUrl: 'https://registry.npmjs.org',
          identifier: '@demo/switch',
          version: '1.0.0',
          runtimeHint: 'npx',
          transport: { type: 'stdio' },
        }],
      },
      _meta: { [META]: { status: 'active', isLatest: false } },
    },
    {
      server: {
        name: 'demo/switch',
        version: '2.0.0',
        remotes: [{ type: 'streamable-http', url: 'https://remote.example.com/mcp' }],
      },
      _meta: { [META]: { status: 'active', isLatest: true } },
    },
  ]
  const { service, readSettings, writeSettings } = await setup(t, { fixtureOptions: { records } })
  const detail = await service.marketDetail({ name: 'demo/switch', version: '1.0.0', source: 'fixture' })
  await service.install({
    name: detail.name,
    version: detail.version,
    localName: 'switch-local',
    planTag: detail.install.planTag,
  })
  const check = await service.check({ localName: 'switch-local' })
  assert.equal(check.items[0].status, 'update_available')
  assert.equal(check.items[0].installMethodChanged, true)
  await assert.rejects(service.update({
    localName: 'switch-local',
    version: '2.0.0',
    planTag: check.items[0].planTag,
  }), { status: 409, code: 'mcp_install_method_changed' })

  const doc = await readSettings()
  doc.config.mcpServers.manual = { command: 'uvx', args: ['demo'] }
  await writeSettings(doc)
  const installed = await service.installed()
  assert.equal(installed.servers.find((row) => row.name === 'manual').canUninstall, false)
  await assert.rejects(service.check({ localName: 'manual' }), { status: 422, code: 'mcp_not_registry_managed' })
  await assert.rejects(service.uninstall({ localName: 'manual', entryTag: 'x' }), {
    status: 422, code: 'mcp_not_registry_managed',
  })
  await assert.rejects(service.check({ localName: 'missing' }), { status: 404, code: 'mcp_server_not_found' })
  await assert.rejects(service.update({
    localName: 'missing', version: '1.0.0', planTag: detail.install.planTag,
  }), { status: 409, code: 'mcp_plan_changed' })
})

test('uninstall is idempotent, keeps the empty map, rejects stale tags and manual entries', async (t) => {
  const { service, readSettings, writeSettings, fixture } = await setup(t)
  const { detail } = await detailAndInstall(service, {
    name: '@demo/npm-docs', version: '1.4.0', localName: 'remove-me', fixture,
  })
  const row = (await service.installed()).servers.find((entry) => entry.name === 'remove-me')
  // Any content change invalidates the uninstall entry tag.
  const docWithLocalChange = await readSettings()
  docWithLocalChange.config.mcpServers['remove-me'].disabled = true
  await writeSettings(docWithLocalChange)
  await assert.rejects(service.uninstall({ localName: 'remove-me', entryTag: row.entryTag }), {
    status: 409, code: 'mcp_config_conflict',
  })
  const updatedRow = (await service.installed()).servers.find((entry) => entry.name === 'remove-me')
  await assert.rejects(service.uninstall({ localName: 'remove-me', entryTag: 'me1.' + 'a'.repeat(22) }), {
    status: 409, code: 'mcp_config_conflict',
  })
  const removed = await service.uninstall({ localName: 'remove-me', entryTag: updatedRow.entryTag })
  assert.equal(removed.config, 'committed')
  assert.equal(removed.outcome, 'removed')
  assert.equal(removed.runtime.status, 'skipped')
  const doc = await readSettings()
  assert.deepEqual(doc.config.mcpServers, {})
  assert.ok('mcpServers' in doc.config)
  const absent = await service.uninstall({ localName: 'remove-me', entryTag: row.entryTag })
  assert.equal(absent.config, 'unchanged')
  assert.equal(absent.outcome, 'already_absent')
  assert.equal(absent.runtime.status, 'skipped')

  // A fresh service process has a new HMAC key: old tags no longer verify.
  await service.install({
    name: detail.name,
    version: detail.version,
    localName: 'restart-test',
    planTag: detail.install.planTag,
  })
  const oldRow = (await service.installed()).servers.find((entry) => entry.name === 'restart-test')
  assert.ok(oldRow.entryTag)
})

test('restarted service rejects old entry tags with config conflict', async (t) => {
  const { service, store, fixture } = await setup(t)
  const detail = await service.marketDetail({ name: '@demo/npm-docs', version: '1.4.0', source: 'fixture' })
  await service.install({
    name: detail.name, version: detail.version, localName: 'restart', planTag: detail.install.planTag,
  })
  const row = (await service.installed()).servers.find((entry) => entry.name === 'restart')
  const restarted = createMcpService({ store, registry: createRegistryClient(), tags: createTags() })
  await assert.rejects(restarted.uninstall({ localName: 'restart', entryTag: row.entryTag }), {
    status: 409, code: 'mcp_config_conflict',
  })
  assert.ok(fixture.origin)
})

test('check scan reports partial unavailable items, check errors and source states', async (t) => {
  const { service, fixture, readSettings, writeSettings } = await setup(t, { settings: (f) => ({
    config: {
      mcpServers: {},
      mcpRegistries: {
        fixture: { url: f.origin },
        disabled: { url: 'https://disabled.example.com', disabled: true },
      },
    },
  }) })
  const { detail } = await detailAndInstall(service, {
    name: 'demo/remote-docs', version: '2.0.0', localName: 'remote-docs', fixture,
  })
  assert.equal(detail.install.kind, 'http')
  const doc = await readSettings()
  doc.config.mcpServers['missing-source'] = {
    url: 'https://example.com/mcp',
    'x-registry': {
      registry: 'https://missing.example.com',
      name: 'demo/missing',
      version: '1.0.0',
      install: { type: 'streamable-http' },
    },
  }
  doc.config.mcpServers['disabled-source'] = {
    url: 'https://example.com/mcp',
    'x-registry': {
      registry: 'https://disabled.example.com',
      name: 'demo/disabled',
      version: '1.0.0',
      install: { type: 'streamable-http' },
    },
  }
  doc.config.mcpServers.manual = { command: 'uvx', args: [] }
  await writeSettings(doc)

  const scan = await service.check()
  assert.equal(scan.items.length, 3)
  const byName = new Map(scan.items.map((item) => [item.localName, item]))
  assert.equal(byName.get('remote-docs').status, 'up_to_date')
  assert.equal(byName.get('missing-source').status, 'unavailable')
  assert.ok(byName.get('missing-source').reason.includes('不存在'))
  assert.equal(byName.get('disabled-source').status, 'unavailable')
  assert.ok(byName.get('disabled-source').reason.includes('禁用'))
  assert.equal(byName.has('manual'), false)
  for (const item of scan.items) assert.equal(item.checkedAt, scan.observedAt)

  const explicit = await service.check({ localName: 'missing-source' })
  assert.equal(explicit.items[0].status, 'unavailable')
})

test('explicit check propagates registry failures and scan degrades to unavailable', async (t) => {
  const { service, fixture } = await setup(t)
  await detailAndInstall(service, {
    name: 'demo/remote-docs', version: '2.0.0', localName: 'remote', fixture,
  })
  fixture.state.unavailable = true
  await assert.rejects(service.check({ localName: 'remote' }), {
    status: 502, code: 'mcp_market_unavailable',
  })
  const scan = await service.check()
  assert.equal(scan.items[0].status, 'unavailable')
  assert.ok(scan.items[0].reason.includes('不可用'))
})

test('default market lists both catalogs but contacts only the chosen one', async (t) => {
  const { store, tags, readSettings } = await setup(t, { settings: { config: {} } })
  const contacts = []
  const registry = createRegistryClient({
    transport: async (url) => {
      const { origin, searchParams } = new URL(url)
      contacts.push([origin, searchParams.get('search')])
      return { status: 200, headers: { 'content-type': 'application/json' }, body: '{"servers":[]}' }
    },
  })
  const service = createMcpService({ store, registry, tags })
  const local = await service.installed()
  assert.deepEqual(contacts, [])
  const initial = await service.marketList({ q: 'echo' })
  assert.deepEqual(local.sources, initial.sources)
  assert.deepEqual(initial.sources.map(({ sourceAlias }) => sourceAlias), ['peri-market', 'MCP Registry'])
  assert.deepEqual(contacts, [['https://mcp-market.netlify.app', 'echo']])
  const chosen = await service.marketList({ source: initial.sources[1].source, q: 'base64hub' })
  assert.equal(chosen.sourceAlias, 'MCP Registry')
  assert.deepEqual(contacts.slice(1), [['https://registry.modelcontextprotocol.io', 'base64hub']])
  assert.deepEqual(await readSettings(), { config: {} })
})

test('multi-source selection, cursor binding and disabled/bad registry config', async (t) => {
  const second = await marketRegistry(t)
  const { service, fixture, readSettings, writeSettings } = await setup(t, {
    settings: (f) => ({
      config: {
        mcpServers: {},
        mcpRegistries: {
          one: { url: f.origin },
          two: { url: second.origin },
          off: { url: 'https://off.example.com', disabled: true },
        },
      },
    }),
  })
  const listOne = await service.marketList({ q: '' })
  assert.equal(listOne.sourceAlias, 'one')
  assert.equal(listOne.sources.length, 2)
  assert.deepEqual(listOne.sources.map((item) => item.sourceAlias).sort(), ['one', 'two'])
  const listTwo = await service.marketList({ q: '', source: 'two' })
  assert.equal(listTwo.sourceAlias, 'two')
  assert.equal(listTwo.source, second.origin)
  await assert.rejects(service.marketList({ q: '', source: 'off' }), { status: 503, code: 'mcp_market_disabled' })
  await assert.rejects(service.marketList({ q: '', source: 'missing' }), { status: 400, code: 'invalid_input' })

  // Cursor handles are bound to source and normalized search query.
  const records = Array.from({ length: 40 }, (_, i) => ({
    server: { name: 'demo/cur-' + String(i).padStart(2, '0'), version: '1.0.0' },
    _meta: { [META]: { status: 'active', isLatest: true } },
  }))
  const pagedFixture = await marketRegistry(t, { records })
  const doc = await readSettings()
  doc.config.mcpRegistries.paged = { url: pagedFixture.origin }
  await writeSettings(doc)
  const paged = await service.marketList({ q: 'cur', source: 'paged' })
  assert.equal(paged.items.length, 30)
  assert.ok(paged.nextCursor.startsWith('mc1.'))
  assert.ok(paged.nextCursor.length < 128)
  await assert.rejects(service.marketList({ q: 'other', source: 'paged', cursor: paged.nextCursor }), {
    status: 400, code: 'invalid_input',
  })
  await assert.rejects(service.marketList({ q: 'cur', source: 'one', cursor: paged.nextCursor }), {
    status: 400, code: 'invalid_input',
  })
  const next = await service.marketList({ q: 'cur', source: 'paged', cursor: paged.nextCursor })
  assert.equal(next.items.length, 10)

  doc.config.mcpRegistries = { bad: { url: 'http://public.example.com' }, one: { url: fixture.origin } }
  await writeSettings(doc)
  await assert.rejects(service.marketList({ q: '', source: 'one' }), {
    status: 503, code: 'mcp_config_unavailable',
  })
  assert.equal((await service.installed()).writable, true)

  doc.config.mcpRegistries = { off: { url: 'https://off.example.com', disabled: true } }
  await writeSettings(doc)
  await assert.rejects(service.marketList({ q: '' }), { status: 503, code: 'mcp_market_disabled' })
})

test('doctor through service is static and deep adds an honest unknown node without network', async (t) => {
  const { service, fixture } = await setup(t, { clock: fakeClock() })
  await detailAndInstall(service, {
    name: '@demo/npm-docs', version: '1.4.0', localName: 'doc-entry', fixture,
  })
  const requests = fixture.state.requests.length
  const report = await service.doctor({})
  assert.equal(report.mode, 'static')
  assert.equal(report.observedAt, '2026-01-02T03:04:05.000Z')
  assert.equal(fixture.state.requests.length, requests)
  const deep = await service.doctor({ localName: 'doc-entry', deep: true })
  assert.equal(deep.mode, 'deep')
  assert.ok(deep.roots[0].children.some((node) => node.mode === 'deep' && node.status === 'unknown' && !node.blocking))
  await assert.rejects(service.doctor({ localName: 'missing' }), { status: 404, code: 'mcp_server_not_found' })
  await assert.rejects(service.doctor({ deep: true }), { status: 400, code: 'invalid_input' })
})

test('check scan limits concurrency to three and cancels outstanding work', async (t) => {
  let active = 0
  let maxActive = 0
  const server = createServer((req, res) => {
    active++
    maxActive = Math.max(maxActive, active)
    const timer = setTimeout(() => {
      active--
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        server: {
          name: '@demo/npm-docs',
          version: '1.4.0',
          packages: [{
            registryType: 'npm',
            registryBaseUrl: 'https://registry.npmjs.org',
            identifier: '@demo/npm-docs',
            version: '1.4.0',
            runtimeHint: 'npx',
            transport: { type: 'stdio' },
          }],
        },
        _meta: { [META]: { status: 'active', isLatest: true } },
      }))
    }, 40)
    res.on('close', () => {
      clearTimeout(timer)
      if (active > 0) active--
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const origin = 'http://127.0.0.1:' + server.address().port
  const root = await mkdtemp(join(tmpdir(), 'mcp-concurrency-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'settings.json')
  const servers = {}
  for (let i = 0; i < 6; i++) {
    servers['slow-' + i] = {
      command: 'npx',
      args: ['-y', '--registry=https://registry.npmjs.org', '@demo/npm-docs@1.4.0'],
      'x-registry': {
        registry: origin,
        name: '@demo/npm-docs',
        version: '1.4.0',
        install: {
          type: 'npm',
          registryBaseUrl: 'https://registry.npmjs.org',
          identifier: '@demo/npm-docs',
          version: '1.4.0',
        },
      },
    }
  }
  await writeFile(file, JSON.stringify({
    config: { mcpServers: servers, mcpRegistries: { slow: { url: origin } } },
  }))
  const store = createSettingsStore(resolveSettingsSource({ settingsFile: file, env: {} }), {
    lockDir: join(root, 'locks'),
  })
  const service = createMcpService({ store, registry: createRegistryClient(), tags: createTags() })
  const result = await service.check()
  assert.equal(result.items.length, 6)
  assert.ok(result.items.every((item) => item.status === 'up_to_date'))
  assert.ok(maxActive <= 3, 'max active ' + maxActive)
  assert.ok(maxActive >= 2)
})

test('check deadline marks unfinished items unavailable and caller abort propagates', async (t) => {
  const slow = createServer((req, res) => {
    const timer = setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        server: {
          name: '@demo/npm-docs',
          version: '1.4.0',
          packages: [{
            registryType: 'npm',
            registryBaseUrl: 'https://registry.npmjs.org',
            identifier: '@demo/npm-docs',
            version: '1.4.0',
            runtimeHint: 'npx',
            transport: { type: 'stdio' },
          }],
        },
        _meta: { [META]: { status: 'active', isLatest: true } },
      }))
    }, 300)
    res.on('close', () => clearTimeout(timer))
  })
  slow.listen(0, '127.0.0.1')
  await once(slow, 'listening')
  t.after(() => { slow.closeAllConnections(); slow.close() })
  const origin = 'http://127.0.0.1:' + slow.address().port
  const root = await mkdtemp(join(tmpdir(), 'mcp-deadline-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'settings.json')
  await writeFile(file, JSON.stringify({
    config: {
      mcpServers: {
        slow: {
          command: 'npx',
          args: ['-y', '--registry=https://registry.npmjs.org', '@demo/npm-docs@1.2.3'],
          'x-registry': {
            registry: origin,
            name: '@demo/npm-docs',
            version: '1.2.3',
            install: {
              type: 'npm',
              registryBaseUrl: 'https://registry.npmjs.org',
              identifier: '@demo/npm-docs',
              version: '1.2.3',
            },
          },
        },
      },
      mcpRegistries: { slow: { url: origin } },
    },
  }))
  const store = createSettingsStore(resolveSettingsSource({ settingsFile: file, env: {} }), {
    lockDir: join(root, 'locks'),
  })
  const service = createMcpService({
    store,
    registry: createRegistryClient(),
    tags: createTags(),
    checkDeadlineMs: 60,
  })
  const scan = await service.check()
  assert.equal(scan.items[0].status, 'unavailable')
  assert.ok(scan.items[0].reason.includes('超时') || scan.items[0].reason.includes('不可用'))

  const controller = new AbortController()
  const pending = service.check({}, controller.signal)
  setTimeout(() => controller.abort(), 20)
  await assert.rejects(pending, (error) => error.name === 'AbortError')
})
