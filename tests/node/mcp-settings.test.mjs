import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { createSettingsStore, resolveSettingsSource, validateSettingsDocument } from '../../bridge/mcp/settings.mjs'

async function tempRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'mcp-settings-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const lockDir = join(root, 'locks')
  return { root, lockDir }
}

function fileStore(root, file, options = {}) {
  const source = resolveSettingsSource({ settingsFile: file, env: {} })
  return createSettingsStore(source, { lockDir: join(root, 'locks'), ...options })
}

async function rejectsCode(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.status, status)
    assert.equal(error.code, code)
    assert.equal(String(error.message).includes('/'), false)
    return true
  })
}

test('resolveSettingsSource priority, injection, env path and startup validation', async (t) => {
  const { root } = await tempRoot(t)
  const explicit = join(root, 'explicit.json')
  const fromEnv = join(root, 'env.json')
  const resolved = resolveSettingsSource({
    settingsFile: explicit,
    env: { PERI_SWARM_SETTINGS_JSON: '{"config":{"mcpServers":{}}}', PERI_NSH_MCP_SETTINGS_PATH: fromEnv },
  })
  assert.deepEqual(resolved, { kind: 'file', filePath: explicit })

  const injected = resolveSettingsSource({
    env: { PERI_SWARM_SETTINGS_JSON: '{"a":1}', PERI_NSH_MCP_SETTINGS_PATH: fromEnv },
  })
  assert.equal(injected.kind, 'memory')
  assert.equal(injected.text, '{"a":1}')

  const envFile = resolveSettingsSource({ env: { PERI_NSH_MCP_SETTINGS_PATH: fromEnv } })
  assert.equal(envFile.kind, 'file')
  assert.equal(envFile.filePath, fromEnv)

  const defaulted = resolveSettingsSource({ env: { HOME: root } })
  assert.deepEqual(defaulted, { kind: 'file', filePath: join(root, '.peri', 'settings.json') })

  const noHome = resolveSettingsSource({ env: {} })
  assert.equal(noHome.kind, 'file')
  assert.equal(noHome.filePath, join(homedir(), '.peri', 'settings.json'))
  assert.equal(noHome.filePath.startsWith(join(tmpdir(), '.peri')), false)
  const emptyHome = resolveSettingsSource({ env: { HOME: '' } })
  assert.equal(emptyHome.filePath, join(homedir(), '.peri', 'settings.json'))

  assert.throws(() => resolveSettingsSource({ env: { PERI_NSH_MCP_SETTINGS_PATH: 'relative/settings.json' } }))
  const directory = join(root, 'dir')
  await mkdir(directory)
  assert.throws(() => resolveSettingsSource({ env: { PERI_NSH_MCP_SETTINGS_PATH: directory } }))
  assert.throws(() => resolveSettingsSource({ settingsFile: directory }))
})

test('memory injection is read-only and can display valid settings', async (t) => {
  const { root } = await tempRoot(t)
  const source = resolveSettingsSource({
    env: {
      PERI_SWARM_SETTINGS_JSON: JSON.stringify({
        unknown: { keep: true },
        config: {
          mcpServers: { demo: { command: 'npx' } },
          mcpRegistries: { alias: { url: 'https://example.com' } },
        },
      }),
    },
  })
  const store = createSettingsStore(source, { lockDir: join(root, 'locks') })
  const read = await store.read()
  assert.equal(read.writable, false)
  assert.equal(read.layout, 'nested')
  assert.deepEqual(read.effectiveServers, { demo: { command: 'npx' } })
  assert.deepEqual(read.registries, [{ alias: 'alias', url: 'https://example.com', disabled: false }])
  await rejectsCode(store.mutate(() => ({ changed: false })), 403, 'mcp_config_read_only')
})

test('strict parsing rejects duplicate keys, precision-losing integers and bad structures', async (t) => {
  const { root } = await tempRoot(t)
  const file = join(root, 'settings.json')
  const cases = [
    '{"a":1,"a":2}',
    '{"value":9007199254740992}',
    '{"config":',
    '[]',
    '{"config":[]}',
    '{"mcpServers":[]}',
    '{"mcpServers":{"x":1}}',
    '{"config":{"mcpRegistries":{"a":{"url":1}}}}',
    '{"config":{"mcpRegistries":{"a":{"url":"https://x","disabled":"yes"}}}}',
    '{"config":{"mcpRegistries":{"  ":{"url":"https://x"}}}}',
  ]
  for (const raw of cases) {
    await writeFile(file, raw)
    const store = fileStore(root, file)
    await rejectsCode(store.read(), 503, 'mcp_config_unavailable')
    await rejectsCode(store.mutate(() => ({ changed: true })), 503, 'mcp_config_unavailable')
  }
  // Unknown fields and safe values are preserved after a read.
  await writeFile(file, JSON.stringify({
    $schema: 'https://example.com/schema',
    custom: { nested: [1, true, null] },
    config: {
      unrelated: { x: 1 },
      mcpServers: { demo: { command: 'npx', unknown: { y: 2 } } },
    },
  }))
  const store = fileStore(root, file)
  const result = await store.mutate((ctx) => {
    ctx.servers.other = { url: 'https://example.com/mcp' }
    return { changed: true }
  })
  assert.equal(result.changed, true)
  const written = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(written.$schema, 'https://example.com/schema')
  assert.deepEqual(written.custom, { nested: [1, true, null] })
  assert.deepEqual(written.config.unrelated, { x: 1 })
  assert.deepEqual(written.config.mcpServers.demo, { command: 'npx', unknown: { y: 2 } })
  assert.deepEqual(written.config.mcpServers.other, { url: 'https://example.com/mcp' })
})

test('layout rules: top-level migration, dual layout shadowing and retained empty map', async (t) => {
  const { root } = await tempRoot(t)
  const file = join(root, 'settings.json')
  await writeFile(file, JSON.stringify({
    rootKeep: 1,
    mcpServers: {
      topA: { command: 'a' },
      topB: { command: 'b', policy: { allow: true } },
    },
  }))
  const store = fileStore(root, file)
  const read = await store.read()
  assert.equal(read.layout, 'top')
  assert.deepEqual(Object.keys(read.effectiveServers), ['topA', 'topB'])
  const migrated = await store.mutate((ctx) => {
    ctx.servers.nestedC = { url: 'https://example.com/mcp' }
    return { changed: true }
  })
  assert.equal(migrated.before.topA.command, 'a')
  assert.equal(migrated.after.nestedC.url, 'https://example.com/mcp')
  const doc = JSON.parse(await readFile(file, 'utf8'))
  assert.equal('mcpServers' in doc, false)
  assert.equal(doc.rootKeep, 1)
  assert.deepEqual(Object.keys(doc.config.mcpServers).sort(), ['nestedC', 'topA', 'topB'])
  assert.deepEqual(doc.config.mcpServers.topB.policy, { allow: true })

  // Dual layout: nested is effective, top-level is shadowed and must be preserved.
  await writeFile(file, JSON.stringify({
    mcpServers: { shadowed: { command: 'old' } },
    config: { mcpServers: { visible: { command: 'new' } } },
  }))
  const dualRead = await fileStore(root, file).read()
  assert.equal(dualRead.layout, 'dual')
  assert.deepEqual(Object.keys(dualRead.effectiveServers), ['visible'])
  await fileStore(root, file).mutate((ctx) => {
    delete ctx.servers.visible
    return { changed: true }
  })
  const dual = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(dual.mcpServers, { shadowed: { command: 'old' } })
  assert.deepEqual(dual.config.mcpServers, {})
})

test('new settings file creation mode 0600 and parent directory mode untouched', async (t) => {
  const { root } = await tempRoot(t)
  const dir = join(root, 'config')
  await mkdir(dir, { mode: 0o755 })
  await chmod(dir, 0o755)
  const file = join(dir, 'settings.json')
  const before = (await stat(dir)).mode & 0o7777
  const store = fileStore(root, file)
  const read = await store.read()
  assert.equal(read.writable, true)
  assert.equal(read.layout, 'empty')
  await store.mutate((ctx) => {
    ctx.servers.demo = { command: 'npx' }
    return { changed: true }
  })
  const after = (await stat(dir)).mode & 0o7777
  assert.equal(after, before)
  const fileMode = (await stat(file)).mode & 0o777
  assert.equal(fileMode, 0o600)
  const doc = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(doc.config.mcpServers.demo, { command: 'npx' })
})

test('existing file modes 0640/0644 are preserved', async (t) => {
  const { root } = await tempRoot(t)
  for (const mode of [0o640, 0o644]) {
    const file = join(root, `mode-${mode}.json`)
    await writeFile(file, '{"config":{"mcpServers":{}}}\n', { mode })
    await chmod(file, mode)
    const store = fileStore(root, file)
    await store.mutate((ctx) => {
      ctx.servers[mode.toString(8)] = { command: 'npx' }
      return { changed: true }
    })
    assert.equal((await stat(file)).mode & 0o777, mode)
  }
})

test('missing parent is not created and remains read-only', async (t) => {
  const { root } = await tempRoot(t)
  const missing = join(root, 'no-such-dir', 'settings.json')
  const store = fileStore(root, missing)
  const read = await store.read()
  assert.equal(read.writable, false)
  assert.equal(read.layout, 'empty')
  await rejectsCode(store.mutate(() => ({ changed: true })), 403, 'mcp_config_read_only')
  await assert.rejects(stat(dirname(missing)), { code: 'ENOENT' })
})

test('read-only file and directory reject writes with mcp_config_read_only', async (t) => {
  const { root } = await tempRoot(t)
  const file = join(root, 'settings.json')
  await writeFile(file, '{"config":{"mcpServers":{}}}\n')
  await chmod(file, 0o444)
  const readOnlyFile = fileStore(root, file)
  assert.equal((await readOnlyFile.read()).writable, false)
  await rejectsCode(readOnlyFile.mutate(() => ({ changed: true })), 403, 'mcp_config_read_only')
  await chmod(file, 0o644)
  await chmod(root, 0o555)
  try {
    const readOnlyDir = createSettingsStore(resolveSettingsSource({ settingsFile: file, env: {} }), {
      lockDir: join(tmpdir(), 'peri-mcp-lock-' + randomBytes(6).toString('hex')),
    })
    assert.equal((await readOnlyDir.read()).writable, false)
    await rejectsCode(readOnlyDir.mutate(() => ({ changed: true })), 403, 'mcp_config_read_only')
  } finally {
    await chmod(root, 0o755)
  }
})

test('symlink is followed for read/write and remains a symlink', async (t) => {
  const { root } = await tempRoot(t)
  const target = join(root, 'real.json')
  const link = join(root, 'settings.json')
  await writeFile(target, '{"config":{"mcpServers":{}}}\n', { mode: 0o640 })
  await chmod(target, 0o640)
  await symlink(target, link)
  const store = fileStore(root, link)
  const read = await store.read()
  assert.equal(read.writable, true)
  await store.mutate((ctx) => {
    ctx.servers.viaLink = { command: 'npx' }
    return { changed: true }
  })
  assert.equal((await lstat(link)).isSymbolicLink(), true)
  assert.equal((await stat(target)).mode & 0o777, 0o640)
  const doc = JSON.parse(await readFile(target, 'utf8'))
  assert.ok(doc.config.mcpServers.viaLink)
})

test('in-process store instances serialize different names and same-name conflict', async (t) => {
  const { root } = await tempRoot(t)
  const file = join(root, 'settings.json')
  await writeFile(file, '{"config":{"mcpServers":{}}}\n')
  const a = fileStore(root, file)
  const b = fileStore(root, file)
  await Promise.all([
    a.mutate((ctx) => {
      ctx.servers.first = { command: 'npx' }
      return { changed: true }
    }),
    b.mutate((ctx) => {
      ctx.servers.second = { command: 'npx' }
      return { changed: true }
    }),
  ])
  const doc = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(Object.keys(doc.config.mcpServers).sort(), ['first', 'second'])

  let outcomes = []
  const addSame = (store, value) => store.mutate((ctx) => {
    if (Object.prototype.hasOwnProperty.call(ctx.servers, 'same')) {
      outcomes.push('unchanged')
      return { changed: false, outcome: 'already_exists' }
    }
    ctx.servers.same = value
    outcomes.push('changed')
    return { changed: true }
  })
  await Promise.all([addSame(a, { command: 'one' }), addSame(b, { command: 'two' })])
  assert.deepEqual(outcomes.sort(), ['changed', 'unchanged'])
})

test('in-process queue wait timeout returns mcp_write_busy', async (t) => {
  const { root } = await tempRoot(t)
  const file = join(root, 'settings.json')
  await writeFile(file, '{"config":{"mcpServers":{}}}\n')
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const holder = fileStore(root, file, {
    hooks: {
      async beforeRename() {
        entered.resolve()
        await release.promise
      },
    },
  })
  const first = holder.mutate((ctx) => {
    ctx.servers.held = { command: 'npx' }
    return { changed: true }
  })
  await entered.promise
  const waiter = fileStore(root, file, { lockWaitMs: 80 })
  await rejectsCode(waiter.mutate(() => ({ changed: true })), 409, 'mcp_write_busy')
  release.resolve()
  await first
})

test('cross-process writers using the shared directory lock merge different names', async (t) => {
  const { root, lockDir } = await tempRoot(t)
  const file = join(root, 'settings.json')
  await writeFile(file, '{"config":{"mcpServers":{}}}\n')
  const settingsUrl = pathToFileURL(join(process.cwd(), 'bridge/mcp/settings.mjs')).href
  const script = `
    import { join } from 'node:path'
    import { createSettingsStore, resolveSettingsSource } from ${JSON.stringify(settingsUrl)}
    const [file, lockDir, name] = process.argv.slice(1)
    const store = createSettingsStore(resolveSettingsSource({ settingsFile: file, env: {} }), { lockDir, lockWaitMs: 5000 })
    await store.mutate((ctx) => {
      ctx.servers[name] = { command: 'npx' }
      return { changed: true }
    })
  `
  const run = (name) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, file, lockDir, name], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('exit', (code) => code === 0 ? resolve() : reject(new Error('child exit ' + code + ': ' + stderr)))
  })
  await Promise.all([run('procA'), run('procB'), run('procC')])
  const doc = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(Object.keys(doc.config.mcpServers).sort(), ['procA', 'procB', 'procC'])
})

test('cross-process lock marker held by a live process times out with busy', async (t) => {
  const { root, lockDir } = await tempRoot(t)
  const file = join(root, 'settings.json')
  await writeFile(file, '{"config":{"mcpServers":{}}}\n')
  const canonical = await realpath(file)
  const key = createHash('sha256').update(canonical).digest('hex')
  const lockPath = join(lockDir, key)
  await mkdir(lockPath, { recursive: true, mode: 0o700 })
  const owner = process.pid + '-' + 'a'.repeat(32)
  await writeFile(join(lockPath, owner), '')
  try {
    const store = fileStore(root, file, { lockWaitMs: 120 })
    await rejectsCode(store.mutate(() => ({ changed: true })), 409, 'mcp_write_busy')
  } finally {
    await rm(lockPath, { recursive: true, force: true })
  }
})

test('CAS conflict leaves the externally modified file intact and cleans temp files', async (t) => {
  const { root } = await tempRoot(t)
  const file = join(root, 'settings.json')
  await writeFile(file, '{"config":{"mcpServers":{}}}\n')
  const store = fileStore(root, file)
  await rejectsCode(store.mutate(async (ctx) => {
    ctx.servers.newEntry = { command: 'npx' }
    await writeFile(file, '{"config":{"mcpServers":{"external":{"command":"x"}}}}\n')
    return { changed: true }
  }), 409, 'mcp_config_conflict')
  const doc = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(Object.keys(doc.config.mcpServers), ['external'])
  const names = await readdir(root)
  assert.equal(names.some((name) => name.endsWith('.tmp')), false)
})

test('failure before rename leaves original file intact; post-rename uncertainty reports unknown', async (t) => {
  const { root } = await tempRoot(t)
  const file = join(root, 'settings.json')
  const original = '{"config":{"mcpServers":{"keep":{"command":"npx"}}}}\n'
  await writeFile(file, original)
  const beforeFail = fileStore(root, file, {
    hooks: {
      beforeRename() {
        throw Object.assign(new Error('denied'), { code: 'EACCES' })
      },
    },
  })
  await rejectsCode(beforeFail.mutate((ctx) => {
    ctx.servers.added = { command: 'npx' }
    return { changed: true }
  }), 403, 'mcp_config_read_only')
  assert.equal(await readFile(file, 'utf8'), original)
  assert.equal((await readdir(root)).some((name) => name.endsWith('.tmp')), false)

  const afterFail = fileStore(root, file, {
    hooks: {
      afterRename() {
        throw new Error('sync failed')
      },
    },
  })
  await rejectsCode(afterFail.mutate((ctx) => {
    ctx.servers.newEntry = { command: 'npx' }
    return { changed: true }
  }), 504, 'mcp_write_outcome_unknown')
  const doc = JSON.parse(await readFile(file, 'utf8'))
  assert.ok(doc.config.mcpServers.newEntry)
  assert.ok(doc.config.mcpServers.keep)
})

test('oversized read and write results fail without replacing the file', async (t) => {
  const { root } = await tempRoot(t)
  const file = join(root, 'settings.json')
  await writeFile(file, '{"config":{"mcpServers":{}}}\n')
  const store = fileStore(root, file)
  await assert.rejects(store.mutate((ctx) => {
    ctx.servers.huge = { command: 'npx', value: 'x'.repeat(8 * 1024 * 1024) }
    return { changed: true }
  }), (error) => {
    assert.equal(error.status, 400)
    assert.equal(error.code, 'invalid_input')
    return true
  })
  const doc = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(doc.config.mcpServers, {})

  const hugeFile = join(root, 'huge.json')
  await writeFile(hugeFile, '{"pad":"' + 'a'.repeat(8 * 1024 * 1024) + '"}')
  await rejectsCode(fileStore(root, hugeFile).read(), 503, 'mcp_config_unavailable')
})

test('default cross-process lock lives in the user runtime directory and not beside settings', async (t) => {
  const { root } = await tempRoot(t)
  const configDir = join(root, 'config')
  await mkdir(configDir, { mode: 0o700 })
  const runtime = join(root, 'runtime')
  await mkdir(runtime, { mode: 0o700 })
  const file = join(configDir, 'settings.json')
  await writeFile(file, '{"config":{"mcpServers":{}}}\n')
  const store = createSettingsStore(resolveSettingsSource({ settingsFile: file, env: {} }), {
    env: { XDG_RUNTIME_DIR: runtime },
  })
  await store.mutate((ctx) => {
    ctx.servers.runtimeLock = { command: 'npx' }
    return { changed: true }
  })
  assert.deepEqual(await readdir(configDir), ['settings.json'])
  const base = join(runtime, 'peri-nsh-mcp')
  assert.equal((await stat(base)).mode & 0o777, 0o700)
})

test('pre-existing permissive lock directory is tightened to 0700 before use', async (t) => {
  const { root } = await tempRoot(t)
  const lockDir = join(root, 'locks')
  await mkdir(lockDir, { recursive: true, mode: 0o700 })
  await chmod(lockDir, 0o777)
  const file = join(root, 'settings.json')
  await writeFile(file, '{"config":{"mcpServers":{}}}\n')
  const store = createSettingsStore(resolveSettingsSource({ settingsFile: file, env: {} }), {
    lockDir,
  })
  await store.mutate((ctx) => {
    ctx.servers.tightened = { command: 'npx' }
    return { changed: true }
  })
  assert.equal((await stat(lockDir)).mode & 0o777, 0o700)
})

test('validateSettingsDocument reports layout/effective view and default registries stay implicit', async () => {
  const view = validateSettingsDocument({
    config: { mcpServers: {}, mcpRegistries: { disabled: { url: 'https://example.com', disabled: true } } },
    mcpServers: { shadow: { command: 'x' } },
  })
  assert.equal(view.layout, 'dual')
  assert.deepEqual(view.effectiveServers, {})
  assert.deepEqual(view.registries, [{ alias: 'disabled', url: 'https://example.com', disabled: true }])
  const empty = validateSettingsDocument({})
  assert.equal(empty.layout, 'empty')
  assert.deepEqual(empty.registries, [])
})
