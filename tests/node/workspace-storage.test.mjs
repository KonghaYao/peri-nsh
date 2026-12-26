import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { request } from 'node:http'
import { access, chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { startBridge } from '../../bridge/server.mjs'
import { createWorkspaceStore, defaultWorkspaceFile } from '../../bridge/workspace.mjs'
import { writeAtomic } from '../../bridge/file-store.mjs'
import { cleanWorkspace, parseWorkspace, snapshotWorkspace, WORKSPACE_LIMIT_BYTES } from '../../shared/workspace.mjs'

const run = promisify(execFile)
const workspaceUrl = new URL('../../bridge/workspace.mjs', import.meta.url).href

function valid(overrides = {}) {
  return {
    version: 2,
    projects: [{ id: 'default', title: '我的项目', instructions: '' }],
    sources: [],
    drafts: {},
    project: 'default',
    profile: '本地用户',
    sessions: {},
    ...overrides,
  }
}

async function tempRoot(t, prefix = 'peri-nsh-workspace-') {
  const root = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function json(response, expected) {
  const res = await response
  assert.equal(res.status, expected)
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null)
  const body = await res.json()
  if (expected >= 400) assert.ok(typeof body.error === 'string' && body.error.length)
  return body
}

function bridgeClient(bridge) {
  const headers = {
    'Content-Type': 'application/json',
    Origin: bridge.origin,
    'X-Peri-Client': 'nsh-1',
    Authorization: 'Bearer ' + bridge.pairingCode,
  }
  const post = (method, body = {}, extra = {}) =>
    fetch(bridge.origin + '/api/' + method, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      ...extra,
    })
  return {
    headers,
    post,
    async init() {
      const info = await (await post('info')).json()
      headers['X-Peri-Instance'] = info.instanceId
      return info
    },
  }
}

async function startApi(t, { workspaceFile } = {}) {
  const root = await tempRoot(t, 'peri-nsh-ws-api-')
  const cwd = join(root, 'project')
  await mkdir(cwd)
  const canonical = await realpath(cwd)
  const file = workspaceFile ?? join(root, 'workspace.json')
  const bridge = await startBridge({
    port: 0,
    cwd: canonical,
    workspaceFile: file,
    transport: { async close() {} },
  })
  t.after(() => bridge.close())
  const client = bridgeClient(bridge)
  const info = await client.init()
  return { ...client, bridge, root, cwd: canonical, file, info }
}

test('workspace file path follows XDG config, canonical cwd hash and permissions', async (t) => {
  const root = await tempRoot(t)
  const cwd = await realpath(await mkdtemp(join(root, 'cwd-')))
  const xdg = join(root, 'xdg')
  const file = defaultWorkspaceFile(cwd, { XDG_CONFIG_HOME: xdg }, join(root, 'home'))
  assert.equal(
    file,
    join(xdg, 'peri-nsh', 'workspaces', createHash('sha256').update(cwd).digest('hex') + '.json'),
  )
  assert.equal(
    defaultWorkspaceFile(cwd, { XDG_CONFIG_HOME: 'relative' }, join(root, 'home')),
    join(root, 'home', '.config', 'peri-nsh', 'workspaces', createHash('sha256').update(cwd).digest('hex') + '.json'),
  )
  assert.notEqual(defaultWorkspaceFile(cwd, { XDG_CONFIG_HOME: xdg }), defaultWorkspaceFile(cwd + '-other', { XDG_CONFIG_HOME: xdg }))

  const store = createWorkspaceStore({ cwd, file })
  assert.deepEqual(await store.read(), { revision: '', workspace: null })
  assert.equal(await exists(file), false)
  const first = await store.save('', valid({ profile: '第一版' }))
  assert.ok(first.revision && first.revision !== '')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.equal((await stat(dirname(file))).mode & 0o777, 0o700)
  assert.deepEqual(await readdir(dirname(file)), [file.split('/').at(-1)])
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.version, 1)
  assert.equal(saved.revision, first.revision)
  assert.deepEqual(saved.workspace, valid({ profile: '第一版' }))
  assert.deepEqual(await store.read(), { revision: first.revision, workspace: valid({ profile: '第一版' }) })

  const second = await store.save(first.revision, valid({ profile: '第二版' }))
  assert.notEqual(second.revision, first.revision)
  assert.deepEqual(await store.read(), { revision: second.revision, workspace: valid({ profile: '第二版' }) })
  assert.deepEqual(await readdir(dirname(file)), [file.split('/').at(-1)])
})

test('atomic writes remove a failed temporary file', async (t) => {
  const root = await tempRoot(t)
  const blocked = join(root, 'blocked.json')
  await mkdir(blocked)
  await assert.rejects(writeAtomic(blocked, 'cannot replace a directory'))
  assert.deepEqual(await readdir(root), ['blocked.json'])
})

test('saving tightens an existing workspace directory to 0700', async (t) => {
  const root = await tempRoot(t)
  const file = join(root, 'workspaces', 'workspace.json')
  await mkdir(dirname(file), { recursive: true })
  await chmod(dirname(file), 0o755)
  const cwd = await realpath(await mkdtemp(join(root, 'cwd-')))
  const store = createWorkspaceStore({ cwd, file })
  await store.save('', valid({ profile: '权限收紧' }))
  assert.equal((await stat(dirname(file))).mode & 0o777, 0o700)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
})

test('workspace snapshots preserve only built-in avatar IDs and leave older profiles unchanged', () => {
  const legacy = valid({ profile: '林川' })
  assert.deepEqual(parseWorkspace(snapshotWorkspace(legacy)), legacy)
  for (const avatar of ['robin', 'cat', 'olive', 'sail', 'initial']) {
    const selected = { ...legacy, avatar }
    assert.deepEqual(parseWorkspace(snapshotWorkspace(selected)), selected)
  }
  for (const avatar of [undefined, null, 'unknown', 'https://example.org/p.png', ['cat'], { id: 'cat' }]) {
    assert.deepEqual(cleanWorkspace({ ...legacy, avatar }), legacy)
  }
})

test('older team and task fields load without error and are cleaned from snapshots', () => {
  const legacy = valid({
    sessions: {
      ceo: { project: '', chief: true },
      manager: { project: 'p', member: { name: '负责人', role: '拆解任务', lead: true }, archived: false },
    },
    tasks: [{
      from: 'ceo', to: 'manager', quest: 'turn_input_1', turn: 'turn_input_2',
      created: 1, status: 'completed', prompt: 'PRIVATE',
    }],
  })
  const cleaned = cleanWorkspace(legacy)
  assert.deepEqual(cleaned.sessions, {
    ceo: { project: '' },
    manager: { project: 'p', archived: false },
  })
  assert.equal('tasks' in cleaned, false)
  assert.doesNotMatch(JSON.stringify(cleaned), /PRIVATE|负责人|拆解/)
  assert.deepEqual(parseWorkspace(snapshotWorkspace(legacy)), cleaned)
})

test('shared validation cleans the whitelist and rejects the same bad structures', () => {
  const dirty = valid({
    extra: 'SECRET_ROOT',
    lastProject: 42,
    sidebarWidth: 999,
    collapsed: 'yes',
    queued: {},
    projects: [{ id: 'p', title: 'P', instructions: '', extra: 'SECRET_PROJECT' }],
    sources: [{ id: 's', project: '', title: 'T', kind: 'note', body: 'B', mime: 42, extra: 'SECRET_SOURCE' }],
    drafts: {
      'p:p': {
        text: 'draft',
        sources: ['s'],
        model: 'm',
        extra: 'SECRET_DRAFT',
        unconfirmed: { turnId: 'turn_1', digest: 'a'.repeat(64), extra: 'SECRET_RETRY' },
      },
    },
    project: 'p',
    sessions: {
      s1: { project: '', archived: false, position: 0, title: 'SECRET_TITLE', messages: ['SECRET_SESSION'] },
      s2: { project: 'p', position: 1.5 },
    },
  })
  assert.deepEqual(cleanWorkspace(dirty), {
    version: 2,
    projects: [{ id: 'p', title: 'P', instructions: '' }],
    sources: [{ id: 's', project: '', title: 'T', kind: 'note', body: 'B' }],
    drafts: {
      'p:p': {
        text: 'draft',
        sources: ['s'],
        model: 'm',
        unconfirmed: { turnId: 'turn_1', digest: 'a'.repeat(64) },
      },
    },
    project: 'p',
    profile: '本地用户',
    sessions: {
      s1: { project: '', archived: false, position: 0 },
      s2: { project: 'p' },
    },
  })

  const bad = [
    valid({ version: 1 }),
    valid({ projects: [{ id: 'p', title: 'A', instructions: '' }, { id: 'p', title: 'B', instructions: '' }] }),
    valid({ sources: [
      { id: 's', project: '', title: 'A', kind: 'note', body: '' },
      { id: 's', project: '', title: 'B', kind: 'note', body: '' },
    ] }),
    valid({ project: 'missing' }),
    valid({ drafts: { d: { text: 'x', sources: [], model: 42 } } }),
    valid({ drafts: { d: { text: 'x', sources: [], unconfirmed: { turnId: 'bad turn', digest: 'a'.repeat(64) } } } }),
    valid({ sessions: { s: { project: '', archived: 'yes' } } }),
    valid({ sources: [{ id: 's', project: '', title: 'T', kind: 'video', body: '' }] }),
    valid({ sources: [{ id: 's', project: '', title: 'T', kind: 'note', body: 'x'.repeat(3 * 1024 * 1024) }] }),
  ]
  for (const value of bad) assert.throws(() => cleanWorkspace(value))
  assert.throws(() => cleanWorkspace(valid({ sources: [{ id: 's', project: '', title: 'T', kind: 'note', body: 'x'.repeat(3 * 1024 * 1024) }] })), /3 MiB/)

  const combined = valid({
    sources: [{ id: 's', project: '', title: 'T', kind: 'note', body: 'x'.repeat(3 * 1024 * 1024 - 1024) }],
    drafts: { d: { text: 'y'.repeat(1024 * 1024 + 4096), sources: [] } },
  })
  assert.ok(Buffer.byteLength(JSON.stringify(combined)) > 4 * 1024 * 1024)
  assert.doesNotThrow(() => cleanWorkspace(combined))
  assert.throws(
    () => cleanWorkspace(valid({ drafts: { d: { text: 'z'.repeat(WORKSPACE_LIMIT_BYTES), sources: [] } } })),
    /8 MiB/,
  )
})

test('workspace store rejects stale revisions and concurrent writers keep one snapshot', async (t) => {
  const root = await tempRoot(t)
  const file = join(root, 'workspace.json')
  const cwd = await realpath(await mkdtemp(join(root, 'cwd-')))
  const store = createWorkspaceStore({ cwd, file })
  const first = await store.save('', valid({ profile: 'A' }))
  const before = await readFile(file, 'utf8')
  await assert.rejects(store.save('', valid({ profile: 'B' })), (error) =>
    error.status === 409 && error.code === 'workspace_conflict' && /其他窗口已修改/.test(error.message))
  assert.equal(await readFile(file, 'utf8'), before)

  const results = await Promise.allSettled([
    store.save(first.revision, valid({ profile: 'B' })),
    store.save(first.revision, valid({ profile: 'C' })),
  ])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const rejected = results.find((r) => r.status === 'rejected')
  assert.equal(rejected.reason.code, 'workspace_conflict')
  const current = await store.read()
  assert.ok(['B', 'C'].includes(current.workspace.profile))
  assert.equal(current.revision, results.find((r) => r.status === 'fulfilled').value.revision)
})

test('workspace store rejects invalid input without creating a file', async (t) => {
  const root = await tempRoot(t)
  const file = join(root, 'workspace.json')
  const cwd = await realpath(await mkdtemp(join(root, 'cwd-')))
  const store = createWorkspaceStore({ cwd, file })
  await assert.rejects(store.save('', valid({ version: 9 })), (error) =>
    error.status === 400 && error.code === 'invalid_input')
  assert.equal(await exists(file), false)
  await assert.rejects(store.save('', valid({ sources: [{ id: 's', project: '', title: 'T', kind: 'note', body: 'x'.repeat(3 * 1024 * 1024) }] })), (error) =>
    error.status === 400 && /3 MiB/.test(error.message))
  assert.equal(await exists(file), false)
})

test('a corrupt workspace record is reported and left byte-for-byte in place', async (t) => {
  const root = await tempRoot(t)
  const cwd = await realpath(await mkdtemp(join(root, 'cwd-')))
  const file = join(root, 'workspace.json')
  await mkdir(dirname(file), { recursive: true })
  const store = createWorkspaceStore({ cwd, file })

  const broken = '{\n  "version": 1,\n  "revision": "r1",\n'
  await writeFile(file, broken)
  await assert.rejects(store.read(), (error) =>
    error.status === 500 && error.code === 'workspace_unreadable' && error.raw === broken)
  await assert.rejects(store.save('', valid()), (error) =>
    error.status === 500 && error.code === 'workspace_unreadable')
  assert.equal(await readFile(file, 'utf8'), broken)

  const invalid = JSON.stringify({ version: 1, revision: 'r1', workspace: valid({ version: 9 }) })
  await writeFile(file, invalid)
  await assert.rejects(store.read(), (error) => error.code === 'workspace_unreadable' && error.raw === invalid)
  await assert.rejects(store.save('r1', valid()), (error) => error.code === 'workspace_unreadable')
  assert.equal(await readFile(file, 'utf8'), invalid)

  const wrongVersion = JSON.stringify({ version: 2, revision: 'r1', workspace: valid() })
  await writeFile(file, wrongVersion)
  await assert.rejects(store.read(), (error) => error.code === 'workspace_unreadable')
  assert.equal(await readFile(file, 'utf8'), wrongVersion)
})

function childWorkspaceSave({ cwd, file }, profile) {
  const program = `
    import { createWorkspaceStore } from ${JSON.stringify(workspaceUrl)}
    const [cwd, file, profile] = process.argv.slice(1)
    const store = createWorkspaceStore({ cwd, file })
    const workspace = {
      version: 2,
      projects: [{ id: 'default', title: '我的项目', instructions: '' }],
      sources: [],
      drafts: {},
      project: 'default',
      profile,
      sessions: {},
    }
    try {
      const result = await store.save('', workspace)
      console.log('ok:' + result.revision)
    } catch (error) {
      console.log('err:' + (error.code || error.status || error.message))
    }
  `
  return run(process.execPath, ['--input-type=module', '-e', program, cwd, file, profile], { timeout: 45000 })
}

test('concurrent processes serialize first save and recover a crashed writer lock', async (t) => {
  const root = await tempRoot(t)
  const cwd = await realpath(await mkdtemp(join(root, 'cwd-')))
  const file = join(root, 'workspace.json')
  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) => childWorkspaceSave({ cwd, file }, 'proc-' + i)),
  )
  const lines = results.map(({ stdout }) => stdout.trim())
  assert.equal(lines.filter((line) => line.startsWith('ok:')).length, 1)
  assert.equal(lines.filter((line) => line === 'err:workspace_conflict').length, 5)
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.ok(/^proc-\d$/.test(saved.workspace.profile))
  assert.deepEqual((await readdir(root)).sort(), [cwd.split('/').at(-1), 'workspace.json'].sort())

  const dead = await run(process.execPath, ['-e', 'console.log(process.pid)'])
  const lock = file + '.write'
  await mkdir(lock)
  await writeFile(join(lock, dead.stdout.trim() + '-' + 'a'.repeat(32)), '')
  const store = createWorkspaceStore({ cwd, file })
  const current = await store.read()
  const next = await store.save(current.revision, valid({ profile: 'recovered' }))
  assert.ok(next.revision)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).workspace.profile, 'recovered')
  assert.deepEqual((await readdir(root)).sort(), [cwd.split('/').at(-1), 'workspace.json'].sort())
})

test('workspace API requires existing auth and enforces schema, limits and revisions', async (t) => {
  const api = await startApi(t)
  const { post, headers, bridge } = api

  const initial = await json(post('workspace', {}), 200)
  assert.deepEqual(initial, { revision: '', workspace: null })
  assert.equal(JSON.stringify(initial).includes(api.file), false)

  // Authorization, origin and instance checks match every other API route.
  const withoutAuth = await fetch(bridge.origin + '/api/workspace', {
    method: 'POST',
    headers: { ...headers, Authorization: '' },
    body: '{}',
  })
  await json(withoutAuth, 401)
  const withoutOrigin = await fetch(bridge.origin + '/api/workspace', {
    method: 'POST',
    headers: { ...headers, Origin: 'http://localhost' },
    body: '{}',
  })
  await json(withoutOrigin, 403)
  const withoutInstance = await fetch(bridge.origin + '/api/workspace', {
    method: 'POST',
    headers: { ...headers, 'X-Peri-Instance': '' },
    body: '{}',
  })
  await json(withoutInstance, 409)
  const get = await fetch(bridge.origin + '/api/workspace', { method: 'GET', headers })
  await json(get, 405)
  const badType = await fetch(bridge.origin + '/api/workspace', {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'text/plain' },
    body: '{}',
  })
  await json(badType, 415)
  await json(post('workspace', { extra: true }), 400)

  // Web session tokens work for workspace routes too.
  const paired = await post('info', {})
  const webSession = paired.headers.get('X-Peri-Web-Session')
  assert.ok(webSession)
  const web = await fetch(bridge.origin + '/api/workspace', {
    method: 'POST',
    headers: { ...headers, Authorization: 'Bearer ' + webSession },
    body: '{}',
  })
  await json(web, 200)

  const invalidInputs = [
    [{}, 400],
    [{ baseRevision: '', workspace: null }, 400],
    [{ baseRevision: 1, workspace: valid() }, 400],
    [{ baseRevision: '', workspace: valid({ version: 9 }) }, 400],
    [{ baseRevision: '', workspace: valid({ projects: [
      { id: 'a', title: 'A', instructions: '' },
      { id: 'a', title: 'B', instructions: '' },
    ] }) }, 400],
    [{ baseRevision: '', workspace: valid({ project: 'missing' }) }, 400],
    [{ baseRevision: '', workspace: valid({ drafts: { d: { text: 'x', sources: [], model: 42 } } }) }, 400],
    [{ baseRevision: '', workspace: valid({ sessions: { s: { project: '', archived: 'yes' } } }) }, 400],
  ]
  for (const [body, status] of invalidInputs) {
    const error = await json(post('workspace/save', body), status)
    assert.equal(error.code, status === 400 ? 'invalid_input' : undefined)
  }
  const tooManySources = await json(post('workspace/save', {
    baseRevision: '',
    workspace: valid({ sources: [{ id: 's', project: '', title: 'T', kind: 'note', body: 'x'.repeat(3 * 1024 * 1024) }] }),
  }), 400)
  assert.match(tooManySources.error, /3 MiB/)
  assert.equal(await exists(api.file), false)

  // A save above the old 64 KiB and 4 MiB body limits still succeeds when the
  // whole workspace is within the shared 8 MiB workspace limit.
  const largeSource = 'x'.repeat(3 * 1024 * 1024 - 1024)
  const largeDraft = 'y'.repeat(1024 * 1024)
  const saved = await json(post('workspace/save', {
    baseRevision: '',
    workspace: valid({
      profile: '大资料',
      sources: [{ id: 's', project: '', title: 'T', kind: 'note', body: largeSource }],
      drafts: { d: { text: largeDraft, sources: [] } },
    }),
  }), 200)
  assert.ok(saved.revision)
  assert.equal((await stat(api.file)).mode & 0o777, 0o600)
  const loaded = await json(post('workspace', {}), 200)
  assert.equal(loaded.revision, saved.revision)
  assert.equal(loaded.workspace.profile, '大资料')
  assert.equal(loaded.workspace.sources[0].body.length, largeSource.length)
  assert.equal(loaded.workspace.drafts.d.text.length, largeDraft.length)
  assert.equal(JSON.stringify(loaded).includes(api.file), false)

  const storedBytes = await readFile(api.file, 'utf8')
  const conflict = await json(post('workspace/save', {
    baseRevision: '',
    workspace: valid({ profile: '覆盖' }),
  }), 409)
  assert.equal(conflict.code, 'workspace_conflict')
  assert.match(conflict.error, /其他窗口已修改/)
  assert.equal(await readFile(api.file, 'utf8'), storedBytes)

  const updated = await json(post('workspace/save', {
    baseRevision: saved.revision,
    workspace: valid({ profile: '下一版', collapsed: true, sidebarWidth: 300 }),
  }), 200)
  assert.notEqual(updated.revision, saved.revision)
  const after = await json(post('workspace', {}), 200)
  assert.deepEqual(after, {
    revision: updated.revision,
    workspace: valid({ profile: '下一版', collapsed: true, sidebarWidth: 300 }),
  })

  const overShared = await json(post('workspace/save', {
    baseRevision: updated.revision,
    workspace: valid({ drafts: { d: { text: 'z'.repeat(WORKSPACE_LIMIT_BYTES), sources: [] } } }),
  }), 400)
  assert.equal(overShared.code, 'invalid_input')
  assert.match(overShared.error, /8 MiB/)
  assert.equal(JSON.stringify(overShared).includes(api.file), false)

  const tooLarge = await new Promise((resolve, reject) => {
    const url = new URL(bridge.origin)
    const req = request({
      hostname: url.hostname,
      port: url.port,
      path: '/api/workspace/save',
      method: 'POST',
      headers: { ...headers, 'Content-Length': String(WORKSPACE_LIMIT_BYTES + 64 * 1024 + 1) },
    }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.once('error', reject)
    req.end()
  })
  assert.equal(tooLarge, 413)
})

test('workspace API reports corruption with raw backup and never exposes the file path', async (t) => {
  const root = await tempRoot(t, 'peri-nsh-ws-corrupt-')
  const file = join(root, 'workspace.json')
  const api = await startApi(t, { workspaceFile: file })
  const broken = '{"version":1,"revision":"broken","workspace":{'
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, broken)
  const readError = await json(api.post('workspace', {}), 500)
  assert.equal(readError.code, 'workspace_unreadable')
  assert.equal(readError.raw, broken)
  assert.equal(JSON.stringify(readError).includes(file), false)
  const saveError = await json(api.post('workspace/save', { baseRevision: 'broken', workspace: valid() }), 500)
  assert.equal(saveError.code, 'workspace_unreadable')
  assert.equal(JSON.stringify(saveError).includes(file), false)
  await json(api.post('workspace', {}), 500)
  assert.equal(await readFile(file, 'utf8'), broken)
})

test('bridge isolates workspaces by canonical cwd under the isolated XDG config', async (t) => {
  const root = await tempRoot(t, 'peri-nsh-ws-isolate-')
  const xdg = join(root, 'xdg')
  const a = join(root, 'a')
  const b = join(root, 'b')
  await mkdir(a)
  await mkdir(b)
  const link = join(root, 'link-a')
  await symlink(a, link)
  const env = { ...process.env, XDG_CONFIG_HOME: xdg }
  const transport = { async close() {} }
  const bridges = []
  t.after(() => Promise.all(bridges.map((bridge) => bridge.close())))
  async function open(cwd) {
    const bridge = await startBridge({ port: 0, cwd, env, transport })
    bridges.push(bridge)
    const client = bridgeClient(bridge)
    const info = await client.init()
    return { ...client, bridge, info }
  }
  const left = await open(a)
  const right = await open(b)
  const linked = await open(link)
  assert.equal(left.info.cwd, await realpath(a))
  assert.equal(linked.info.cwd, await realpath(a))

  const saved = await json(left.post('workspace/save', {
    baseRevision: '',
    workspace: valid({ profile: '工作目录 A' }),
  }), 200)
  assert.deepEqual(await json(right.post('workspace', {}), 200), { revision: '', workspace: null })
  const same = await json(linked.post('workspace', {}), 200)
  assert.equal(same.revision, saved.revision)
  assert.equal(same.workspace.profile, '工作目录 A')
  await json(right.post('workspace/save', {
    baseRevision: '',
    workspace: valid({ profile: '工作目录 B' }),
  }), 200)

  const directory = join(xdg, 'peri-nsh', 'workspaces')
  assert.equal((await readdir(directory)).length, 2)
  assert.deepEqual(await readdir(a), [])
  assert.deepEqual(await readdir(b), [])
})
