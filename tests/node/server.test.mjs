import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { connect } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startBridge } from '../../bridge/server.mjs'
import { createTurns } from '../../bridge/http/turn.mjs'
import { gitStateFile, gitWorkspaceDir } from '../../bridge/git.mjs'
import { miniKey, miniServer } from './mini-fixture.mjs'

const content = { 'Content-Type': 'application/json' }

async function setup(t, transport = {}, args = {}) {
  const bridge = await startBridge({
    port: 0,
    transport: { async close() {}, ...transport },
    ...args,
  })
  t.after(() => bridge.close())
  const { origin, pairingCode } = bridge
  const headers = { ...content, Origin: origin, 'X-Peri-Client': 'nsh-1', Authorization: 'Bearer ' + pairingCode }
  const post = (method, body = {}, extra = {}) =>
    fetch(origin + '/api/' + method, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      ...extra,
    })
  const info = await post('info')
  headers['X-Peri-Instance'] = (await info.json()).instanceId
  return { ...bridge, origin, pairingCode, post, headers }
}

function raw(origin, path, headers) {
  return new Promise((resolve, reject) => {
    const req = request(origin, { path, headers }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.once('error', reject)
    req.end()
  })
}

function sendAndClose(origin, path, headers, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(origin)
    const socket = connect(Number(url.port), url.hostname)
    const lines = [
      `POST ${path} HTTP/1.1`,
      `Host: ${url.host}`,
      ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
      `Content-Length: ${Buffer.byteLength(body)}`,
      'Connection: close',
      '',
      body,
    ].join('\r\n')
    socket.once('connect', () => socket.write(lines, () => socket.destroy()))
    socket.once('close', resolve)
    socket.once('error', reject)
  })
}

async function status(response, expected) {
  const res = await response
  assert.equal(res.status, expected)
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null)
  const body = await res.json()
  if (expected >= 400) assert.ok(typeof body.error === 'string' && body.error.length)
  return body
}

async function* frames(res) {
  assert.equal(res.status, 200)
  assert.match(res.headers.get('Content-Type'), /^application\/x-ndjson/)
  let pending = ''
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    pending += chunk
    let newline
    while ((newline = pending.indexOf('\n')) !== -1) {
      yield JSON.parse(pending.slice(0, newline))
      pending = pending.slice(newline + 1)
    }
  }
  assert.equal(pending, '')
}

test('the browser needs a matching Host, Origin and client header', async (t) => {
  const { post, origin, headers, pairingCode } = await setup(t)
  const info = await status(post('info'), 200)
  assert.equal(info.version, '1')
  assert.equal(info.backend, 'mini')
  assert.equal(info.miniMode, 'external')
  assert.equal(info.cwd, process.cwd())
  assert.ok(!JSON.stringify(info).includes(pairingCode))
  assert.equal(await raw(origin, '/', { Host: 'localhost' }), 403)
  await status(fetch(origin + '/api/info'), 405)
  await status(post('info', {}, { method: 'OPTIONS' }), 405)
  await status(post('info', {}, { headers: { ...content, Origin: origin } }), 403)
  await status(post('info', {}, { headers: { ...headers, Origin: 'null' } }), 403)
  await status(post('info', {}, { headers: { ...headers, Origin: 'http://localhost' } }), 403)
  await status(post('info', {}, { headers: { ...headers, 'sec-fetch-site': 'cross-site' } }), 403)
  await status(post('info', {}, { headers: { ...headers, 'Content-Type': 'text/plain' } }), 415)
  await status(post('info', {}, { headers: { ...headers, 'Content-Encoding': 'gzip' } }), 415)
})

test('same-origin web requests require this launch’s secret, including discovery', async (t) => {
  const one = await setup(t)
  const two = await setup(t)
  const { Authorization, ...bare } = one.headers
  for (const method of ['info', 'list', 'templates', 'send', 'permission', 'answer', 'desktop']) {
    const denied = await one.post(method, {}, { headers: bare })
    assert.equal(denied.headers.get('X-Peri-Web-Session'), null)
    await status(denied, 401)
  }
  const paired = await one.post('info')
  const session = paired.headers.get('X-Peri-Web-Session')
  assert.ok(session && session !== one.pairingCode)
  assert.ok(!JSON.stringify(await status(paired, 200)).includes(session))
  const resumed = { ...bare, Authorization: 'Bearer ' + session }
  await status(one.post('info', {}, { headers: resumed }), 200)
  await status(two.post('info', {}, { headers: { ...two.headers, Authorization } }), 401)
  await status(two.post('info', {}, { headers: { ...two.headers, Authorization: resumed.Authorization } }), 401)
  await status(one.post('info', {}, { headers: { ...content, Authorization: resumed.Authorization } }), 401)
  const native = await one.post('info', {}, { headers: { ...content, Authorization } })
  assert.equal(native.headers.get('X-Peri-Web-Session'), null)
  await status(native, 200)
})

test('templates use only bundled definitions and never prepare sessions or change the workspace', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'peri-templates-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await mkdir(join(cwd, 'template'))
  await writeFile(join(cwd, 'template/01-software.md'), '# Untrusted\nTest\n## Owner\nUnknown')
  const { post, headers } = await setup(t, {}, { cwd, workspaceFile: join(cwd, 'workspace.json') })
  await status(post('templates', {}, { headers: { ...headers, 'X-Peri-Instance': 'old' } }), 409)
  await status(post('templates', { path: cwd }), 400)
  const { templates } = await status(post('templates'), 200)
  const bundled = templates.filter(({ id }) => ['01-software', '02-research', '03-editorial'].includes(id))
  assert.deepEqual(bundled.map(({ title }) => title), ['软件研发', '调研分析', '内容创作'])
  assert.deepEqual(bundled[0].members.map(({ name }) => name), ['项目负责人', '全栈工程师', '质量与发布工程师'])
  for (const { instructions, members } of bundled) {
    assert.ok(instructions && members.every(({ role }) => role.trim()))
    assert.deepEqual(members.map(({ lead }) => lead), [true, undefined, undefined])
  }
  assert.deepEqual(await status(post('workspace'), 200), { workspace: null, revision: '' })
})

test('launch URL token pairs once and exposes a usable web session', async (t) => {
  const bridge = await setup(t)
  const launch = new URL(bridge.launchUrl)
  assert.equal(launch.origin, bridge.origin)
  assert.equal(launch.pathname, '/')
  const token = launch.searchParams.get('token')
  assert.ok(token && token !== bridge.pairingCode)
  const bare = { ...content, Origin: bridge.origin, 'X-Peri-Client': 'nsh-1' }
  const pair = () => bridge.post('info', {}, { headers: { ...bare, Authorization: 'Bearer ' + token } })
  const [paired, denied] = (await Promise.all([pair(), pair()])).sort((a, b) => a.status - b.status)
  await status(denied, 401)
  assert.equal(denied.headers.get('X-Peri-Web-Session'), null)
  const session = paired.headers.get('X-Peri-Web-Session')
  assert.ok(session && session !== token && session !== bridge.pairingCode)
  const info = await status(paired, 200)
  assert.equal(info.version, '1')
  await status(pair(), 401)
  await status(bridge.post('info', {}, { headers: { ...bare, Authorization: 'Bearer ' + session } }), 200)
  await status(bridge.post('info', {}, { headers: { ...bare, Authorization: 'Bearer ' + bridge.pairingCode } }), 200)
})

test('launch token is consumed only by a successful same-origin web pairing', async (t) => {
  const bridge = await setup(t)
  const token = new URL(bridge.launchUrl).searchParams.get('token')
  assert.ok(token)
  const bare = { ...content, Origin: bridge.origin, 'X-Peri-Client': 'nsh-1' }
  const headers = { ...bare, Authorization: 'Bearer ' + token }
  await status(bridge.post('info', { extra: true }, { headers }), 400)
  await status(bridge.post('info', {}, { headers, body: '{"broken":' }), 400)
  await status(bridge.post('info', {}, { headers, body: '{"padding":"' + 'x'.repeat(70000) + '"}' }), 413)
  await status(bridge.post('info', {}, { headers: { ...headers, 'X-Peri-Client': 'bad' } }), 403)
  await status(bridge.post('info', {}, { headers: { ...headers, Origin: 'http://localhost' } }), 403)
  await status(bridge.post('info', {}, { headers: { ...headers, 'Content-Type': 'text/plain' } }), 415)
  await status(bridge.post('list', {}, { headers }), 401)
  await status(bridge.post('info', {}, { headers: { ...content, 'X-Peri-Client': 'nsh-1', Authorization: 'Bearer ' + token } }), 401)
  const paired = await bridge.post('info', {}, { headers })
  const session = paired.headers.get('X-Peri-Web-Session')
  assert.ok(session && session !== token && session !== bridge.pairingCode)
  await status(paired, 200)
  await status(bridge.post('info', {}, { headers }), 401)
  await status(bridge.post('info', {}, { headers: { ...bare, Authorization: 'Bearer ' + session } }), 200)
  await status(bridge.post('info', {}, { headers: { ...bare, Authorization: 'Bearer ' + bridge.pairingCode } }), 200)
})

test('a disconnected launch token pairing does not consume the token', async (t) => {
  const bridge = await setup(t)
  const token = new URL(bridge.launchUrl).searchParams.get('token')
  assert.ok(token)
  const bare = { ...content, Origin: bridge.origin, 'X-Peri-Client': 'nsh-1' }
  const headers = { ...bare, Authorization: 'Bearer ' + token }
  await sendAndClose(bridge.origin, '/api/info', headers, '{}')
  const paired = await bridge.post('info', {}, { headers })
  const session = paired.headers.get('X-Peri-Web-Session')
  assert.ok(session && session !== token)
  await status(paired, 200)
  await status(bridge.post('info', {}, { headers }), 401)
})

test('bridge startup prints a one-time launch URL', { timeout: 10000 }, async (t) => {
  const env = await miniServer(t, (req, res) => {
    res.setHeader('x-peri-swarm-contract', '1')
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ status: 'ok', data: [], has_more: false }))
  })
  const root = await mkdtemp(join(tmpdir(), 'peri-nsh-launch-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const dist = join(root, 'dist')
  await mkdir(dist)
  await writeFile(join(dist, 'index.html'), '<p>Peri</p>')
  const child = spawn(process.execPath, [
    fileURLToPath(new URL('../../bridge/server.mjs', import.meta.url)),
    '--port', '0', '--cwd', root, '--dist', dist,
  ], {
    cwd: root,
    env: { ...process.env, ...env, HOME: root, XDG_CONFIG_HOME: root },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(() => { if (child.exitCode === null) child.kill('SIGTERM') })
  let output = ''
  const line = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('bridge startup timed out: ' + output)), 5000)
    child.stdout.on('data', (chunk) => {
      output += chunk
      const found = output.split('\n').find((value) => value.startsWith('Peri · '))
      if (found) {
        clearTimeout(timer)
        resolve(found)
      }
    })
    child.stderr.on('data', (chunk) => { output += chunk })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error('bridge exited ' + code + ' before printing a URL: ' + output))
    })
  })
  const launch = new URL(line.slice('Peri · '.length))
  assert.equal(launch.origin, 'http://127.0.0.1:' + launch.port)
  const token = launch.searchParams.get('token')
  assert.ok(token)
  const page = await fetch(launch)
  assert.equal(page.status, 200)
  assert.equal(await page.text(), '<p>Peri</p>')
  const bare = { ...content, Origin: launch.origin, 'X-Peri-Client': 'nsh-1' }
  const first = await fetch(launch.origin + '/api/info', {
    method: 'POST', headers: { ...bare, Authorization: 'Bearer ' + token }, body: '{}',
  })
  assert.equal(first.status, 200)
  assert.match(first.headers.get('X-Peri-Web-Session') || '', /^[A-Za-z0-9_-]{43}$/)
  const second = await fetch(launch.origin + '/api/info', {
    method: 'POST', headers: { ...bare, Authorization: 'Bearer ' + token }, body: '{}',
  })
  assert.equal(second.status, 401)
  const closed = once(child, 'close')
  child.kill('SIGTERM')
  const [code] = await closed
  assert.equal(code, 0, output)
})

test('desktop pairing is per launch and never authorizes a cross-origin page', async (t) => {
  const one = await setup(t)
  const two = await setup(t)
  const headers = { ...content, Authorization: 'Bearer ' + one.pairingCode }
  await status(one.post('info', {}, { headers: content }), 401)
  await status(one.post('info', {}, { headers }), 200)
  await status(two.post('info', {}, { headers }), 401)
  await status(one.post('info', {}, { headers: { ...headers, Origin: two.origin } }), 403)
})

test('web distribution serves the packaged runtime, never adjacent or hidden files', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'peri-nsh-static-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  const dist = join(temp, 'app')
  await mkdir(dist)
  await writeFile(join(dist, 'index.html'), '<p>Peri</p>')
  await writeFile(join(dist, 'nsh.wasm'), 'wasm')
  await writeFile(join(dist, '.hidden.js'), 'private')
  await writeFile(join(temp, 'outside.js'), 'external')
  if (process.platform !== 'win32') await symlink(join(temp, 'outside.js'), join(dist, 'link.js'))
  const { origin } = await setup(t, {}, { dist })
  if (process.platform !== 'win32') {
    await symlink('loop.js', join(dist, 'loop.js'))
    const broken = await fetch(origin + '/loop.js')
    assert.equal(broken.status, 500)
    assert.ok(!(await broken.text()).includes(temp))
  }
  const root = await fetch(origin + '/?demo=1')
  assert.match(root.headers.get('Content-Security-Policy'), /wasm-unsafe-eval/)
  assert.equal(root.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(await root.text(), '<p>Peri</p>')
  const wasm = await fetch(origin + '/nsh.wasm', { method: 'HEAD' })
  assert.equal(wasm.headers.get('Content-Type'), 'application/wasm')
  assert.equal(wasm.headers.get('Content-Length'), '4')
  assert.equal(await wasm.text(), '')
  for (const path of [
    '/link.js',
    '/../outside.js',
    '/%2e%2e%2foutside.js',
    '/.hidden.js',
    '//outside.js',
    '/nsh.wasm%00.js',
    '/index.html.js',
    '/.env',
  ]) {
    assert.equal(await raw(origin, path), 404, path)
  }
})

test('bounded, typed JSON is checked before dispatch', async (t) => {
  let calls = 0
  const { post } = await setup(t, {
    async send() {
      calls++
    },
  })
  await status(post('unknown'), 404)
  await status(post('info', {}, { body: '{"incomplete":' }), 400)
  await status(post('info', {}, { body: new Uint8Array([255]) }), 400)
  await status(post('list', { cursor: 'a'.repeat(65536) }), 413)
  const chunks = new ReadableStream({
    start(stream) {
      stream.enqueue(new Uint8Array(65536))
      stream.enqueue(new Uint8Array(1))
      stream.close()
    },
  })
  await status(post('list', {}, { body: chunks, duplex: 'half' }), 413)
  await status(post('prepare', { sessionId: 42 }), 400)
  await status(post('load'), 400)
  const lookup = { sessionId: 's', query: 'abc', index: 0 }
  for (const cursor of [null, 123, '', 'x'.repeat(2049)]) {
    await status(post('load', { sessionId: 's', cursor }), 400)
  }
  for (const query of [null, 123, '  ', 'x'.repeat(4097)]) {
    await status(post('search', { ...lookup, query }), 400)
    await status(post('contains', { sessionId: 's', query }), 400)
  }
  for (const index of [undefined, '1', -1, 0.1, Number.MAX_SAFE_INTEGER + 1]) {
    await status(post('search', { ...lookup, index }), 400)
  }
  await status(post('load', { sessionId: 's', all: true }), 400)
  await status(post('export', lookup), 400)
  await status(post('export'), 400)
  await status(post('cancel', []), 400)
  const prompt = { turnId: 'request1', sessionId: 's', text: 'Hello' }
  await status(post('send', { ...prompt, text: '中'.repeat(350_000) }), 413)
  await status(post('resume', { ...prompt }), 400)
  await status(post('resume', { turnId: 'a/b', sessionId: 's' }), 400)
  await status(post('prepare', { model: '中'.repeat(86) }), 400)
  await status(post('prepare', { model: 'x', sessionId: 's' }), 400)
  await status(post('prepare', { title: 't', sessionId: 's' }), 400)
  await status(post('prepare', { title: 't'.repeat(129) }), 400)
  for (const projectId of [null, 123, '', '..', 'a/b', 'a\\b', 'x\u007f', '__proto__', 'x'.repeat(65)]) {
    assert.equal((await status(post('prepare', { projectId }), 400)).code, 'invalid_input')
  }
  for (const field of ['cwd', 'apiKey', 'baseUrl', 'desktop', 'port', 'offline', 'command', 'env']) {
    await status(post('info', { [field]: 'override' }), 400)
    await status(post('prepare', { [field]: 'override' }), 400)
  }
  for (const name of ['dot', 'plugins', 'installations', 'configurePlugin', 'tools', 'start', 'stop']) {
    await status(post(name), 404)
  }
  for (const bad of [
    { cwd: '/' },
    { command: 'other' },
    { model: 'other' },
    { sessionId: undefined },
    { turnId: 'invalid/id' },
    { images: [{ mimeType: 'image/png', data: 'YQ==' }] },
    { images: [{}] },
    { text: ' ' },
    { images: Array(9).fill({}) },
    { images: [{ mimeType: 'image/png', data: '??==' }] },
    { images: [{ mimeType: 'text/html', data: 'YQ==' }] },
    { pluginIds: [null] },
    { turnId: '' },
    { turnId: 'a\nb' },
  ]) {
    await status(post('send', { ...prompt, ...bad }), 400)
  }
  assert.equal(calls, 0)
})

test('typed methods forward only the arguments each action needs', async (t) => {
  const { post } = await setup(t, {
    async list({ cursor }) {
      return { sessions: [], nextCursor: cursor }
    },
    async prepare(id) {
      return { sessionId: id ?? 'new' }
    },
    async load(id) {
      return { sessionId: id, messages: [] }
    },
    mcp: {
      async installed() {
        return { writable: true, servers: [] }
      },
      async session({ sessionId, serverName }) {
        return { sessionId, serverName }
      },
    },
  })
  assert.deepEqual(await status(post('list', { cursor: 'b' }), 200), { sessions: [], nextCursor: 'b' })
  assert.deepEqual(await status(post('prepare'), 200), { sessionId: 'new' })
  assert.deepEqual(await status(post('load', { sessionId: 'c' }), 200), { sessionId: 'c', messages: [] })
  assert.deepEqual(await status(post('mcp', {}), 200), { writable: true, servers: [] })
  assert.deepEqual(
    await status(post('mcp', { sessionId: 'one', serverName: 'docs' }), 200),
    { sessionId: 'one', serverName: 'docs' },
  )
  await status(post('mcp', { serverName: 'docs' }), 400)
  await status(post('mcp', { sessionId: '' }), 400)
})

test('history routes forward typed page requests and cancel work on disconnect', { timeout: 5000 }, async (t) => {
  const started = Promise.withResolvers()
  const stopped = Promise.withResolvers()
  const { post } = await setup(t, {
    async load(sessionId, { cursor }) {
      return { sessionId, older: cursor }
    },
    async search(sessionId, { query, index }, signal) {
      started.resolve({ sessionId, query, index })
      await once(signal, 'abort')
      stopped.resolve()
      signal.throwIfAborted()
    },
    async contains(sessionId, { query }) {
      return { sessionId, matched: query === 'ok' }
    },
    async export(sessionId) {
      return { sessionId, messages: [] }
    },
  })
  const sessionId = 'c'
  assert.deepEqual(await status(post('load', { sessionId, cursor: 'more' }), 200), { sessionId, older: 'more' })
  assert.deepEqual(await status(post('contains', { sessionId, query: 'ok' }), 200), { sessionId, matched: true })
  assert.deepEqual(await status(post('export', { sessionId }), 200), { sessionId, messages: [] })
  const control = new AbortController()
  const lookup = { sessionId, query: '回读', index: 4 }
  const pending = post('search', lookup, { signal: control.signal })
  assert.deepEqual(await started.promise, lookup)
  control.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await stopped.promise
})

test('prepare accepts projectId without changing legacy calls or guessing an external workspace', async (t) => {
  const calls = []
  const { post } = await setup(t, {
    async prepare(...args) {
      calls.push(args)
      return { sessionId: 'new' }
    },
  })
  await status(post('prepare', { title: 'Title', model: 'test-model' }), 200)
  await status(post('prepare', { sessionId: 'known' }), 200)
  await status(post('prepare', { title: 'Project', projectId: 'demo' }), 200)
  await status(post('prepare', { sessionId: 'known', projectId: 'demo' }), 200)
  assert.deepEqual(calls.map((args) => args.slice(0, 3)), [
    [undefined, 'Title', 'test-model'], ['known', undefined, undefined],
    [undefined, 'Project', undefined], ['known', undefined, undefined],
  ])
  assert.ok(calls.every((args) => args[3].signal instanceof AbortSignal && !args[3].prepareWorktree))
})

test('managed prepare checks the current binding and sets up the Mini cwd before create or after get', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'nsh-project-worktree-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  const root = await realpath(temp)
  const cwd = join(root, 'cwd'), reposDir = join(root, 'repos')
  const workspaceRoot = join(root, 'mini', 'workspace')
  const url = 'https://example.invalid/acme/demo'
  const repo = join(gitWorkspaceDir(reposDir, cwd), 'demo', 'demo')
  const stateFile = gitStateFile(reposDir, cwd)
  const workspaceHash = createHash('sha256').update(cwd).digest('hex')
  const logicalId = (key) => 'nsh-' + workspaceHash + '-' + key
  const newKey = () => '1700000000000-' + randomUUID()
  const calls = [], rows = new Map(), registered = new Set(), createdBefore = new Map()
  const secret = randomUUID()
  let checkoutFails = false
  let unborn = false
  await mkdir(cwd)
  await mkdir(workspaceRoot, { recursive: true, mode: 0o700 })
  await mkdir(join(repo, '.git'), { recursive: true })
  await writeFile(join(repo, '.git', 'config'), '[remote "origin"]\n\turl = ' + url + '\n')
  const state = (status) => writeFile(stateFile, JSON.stringify({
    version: 1, projects: { demo: { status, path: repo, url, updatedAt: Date.now() } },
  }))
  await state('ready')
  const session = (id, fields = {}) => ({
    id, logicalId: id, cwd: join(workspaceRoot, id), environment: { type: 'none' },
    metadata: { nsh_workspace: workspaceHash }, ...fields,
  })
  const { post, headers } = await setup(t, undefined, {
    cwd, reposDir, workspaceFile: join(root, 'workspace.json'),
    transport: undefined, mcpService: {},
    connect: async () => ({
      baseUrl: 'http://127.0.0.1:1', apiKey: miniKey, mode: 'managed', workspaceRoot,
      async close() {},
      async fetch(input, { body }) {
        const path = new URL(input).pathname
        const contract = { 'x-peri-swarm-contract': '1' }
        if (!body) {
          calls.push('get')
          return Response.json(rows.get(path.split('/').at(-1)), { headers: contract })
        }
        assert.equal(path, '/v1/agents/sessions')
        const create = JSON.parse(body)
        calls.push('create')
        assert.ok(Object.keys(create).every((key) => ['logicalId', 'environment', 'metadata', 'agent'].includes(key)))
        assert.deepEqual(create.environment, { type: 'none' })
        let row = rows.get(create.logicalId)
        const existed = !!row
        if (!row) {
          row = session(create.logicalId, { metadata: create.metadata, agent: create.agent })
          createdBefore.set(row.id, await readdir(row.cwd).then(() => true, () => false))
          await mkdir(row.cwd, { recursive: true })
          rows.set(row.id, row)
        }
        return Response.json(row, { status: existed ? 200 : 201, headers: contract })
      },
    }),
    gitOptions: {
      async runProcess(file, args) {
        assert.equal(file, 'git')
        if (args.includes('rev-list')) return { code: 0, stdout: '0' }
        if (args.includes('symbolic-ref')) return { code: 0, stdout: 'refs/heads/main' }
        if (args.includes('rev-parse')) {
          return unborn ? { code: 1, stdout: '' } : { code: 0, stdout: 'commit' }
        }
        if (args.includes('list')) {
          calls.push('list')
          return { code: 0, stdout: [...registered].map((path) => 'worktree ' + path + '\0detached\0\0').join('') }
        }
        assert.ok(args.includes('add'))
        calls.push('add')
        if (checkoutFails) return { code: 128, stderr: 'https://user:' + secret + '@example.invalid/' }
        const target = args.at(-1)
        const admin = join(repo, '.git', 'worktrees', target.split('/').at(-1))
        await mkdir(admin, { recursive: true })
        await writeFile(join(target, 'CLAUDE.md'), '仓库上下文')
        await writeFile(join(target, '.git'), 'gitdir: ' + admin + '\n')
        await writeFile(join(admin, 'gitdir'), join(target, '.git') + '\n')
        registered.add(target)
        return { code: 0, stdout: '' }
      },
    },
  })
  const project = { id: 'demo', title: '仓库', instructions: '', git: { url } }
  const workspace = { version: 2, projects: [project], sources: [], drafts: {}, sessions: {}, profile: '用户', project: 'demo' }
  await status(post('workspace/save', { baseRevision: '', workspace }), 200)
  const creationId = newKey()
  const create = (body, key = newKey()) => post('prepare', body, { headers: { ...headers, 'Idempotency-Key': key } })
  const body = { title: '项目会话', model: 'provider-model', projectId: 'demo' }
  const prepared = { sessionId: logicalId(creationId), model: 'provider-model' }
  assert.deepEqual(await status(create(body, creationId), 200), prepared)
  assert.deepEqual(calls.splice(0), ['list', 'add', 'create'])
  assert.equal(await readFile(join(workspaceRoot, prepared.sessionId, 'CLAUDE.md'), 'utf8'), '仓库上下文')
  assert.deepEqual(await status(create(body, creationId), 200), prepared)
  assert.deepEqual(calls.splice(0), ['list', 'create'])

  await state('cloning')
  const { sessionId } = await status(create({ projectId: 'demo' }), 200)
  assert.deepEqual(calls.splice(0), ['create'])
  assert.deepEqual(await readdir(join(workspaceRoot, sessionId)), [])
  await state('ready')
  await status(post('prepare', { sessionId, projectId: 'demo' }), 200)
  assert.deepEqual(calls.splice(0), ['get', 'list', 'add'])
  await status(post('prepare', { sessionId, projectId: 'demo' }), 200)
  assert.deepEqual(calls.splice(0), ['get', 'list'])
  await status(create({ projectId: 'unbound' }), 200)
  assert.deepEqual(calls.splice(0), ['create'])
  await status(create({}), 200)
  assert.deepEqual(calls.splice(0), ['create'])

  unborn = true
  const { sessionId: unbornNew } = await status(create({ projectId: 'demo' }), 200)
  assert.deepEqual(calls.splice(0), ['list', 'create'])
  assert.equal(createdBefore.get(unbornNew), false)
  assert.deepEqual(await readdir(join(workspaceRoot, unbornNew)), [])
  assert.equal(registered.has(join(workspaceRoot, unbornNew)), false)
  const emptyId = logicalId(newKey())
  await mkdir(join(workspaceRoot, emptyId))
  rows.set(emptyId, session(emptyId))
  await status(post('prepare', { sessionId: emptyId, projectId: 'demo' }), 200)
  assert.deepEqual(calls.splice(0), ['get', 'list'])
  assert.deepEqual(await readdir(join(workspaceRoot, emptyId)), [])
  assert.equal(registered.has(join(workspaceRoot, emptyId)), false)
  unborn = false

  rows.get(sessionId).cwd = cwd
  const unsafe = await status(post('prepare', { sessionId, projectId: 'demo' }), 409)
  assert.equal(unsafe.code, 'git_target_unsafe')
  assert.equal(unsafe.error.includes(cwd), false)
  assert.deepEqual(calls.splice(0), ['get'])
  checkoutFails = true
  const failed = await status(create({ projectId: 'demo' }), 502)
  assert.equal(failed.code, 'worktree_failed')
  assert.equal(failed.error.includes(secret), false)
  assert.equal(failed.error.includes('example.invalid'), false)
  assert.deepEqual(calls, ['list', 'add'])
})

const sessionReads = {
  async list() { return { sessions: [{ sessionId: 'other' }] } },
  async load(sessionId) { return { sessionId, messages: [{ text: 'saved' }] } },
  mcp: {
    async installed() { return { writable: true, servers: [] } },
    async session({ sessionId }) {
      return { logicalId: sessionId, initPhase: 'ready', servers: [], truncated: false }
    },
  },
}

async function checkDuringStream(post) {
  const [list, history, mcp] = await Promise.all([
    status(post('list'), 200),
    status(post('load', { sessionId: 'other' }), 200),
    status(post('mcp', { sessionId: 'other' }), 200),
  ])
  assert.deepEqual(list.sessions, [{ sessionId: 'other' }])
  assert.deepEqual(history, { sessionId: 'other', messages: [{ text: 'saved' }] })
  assert.deepEqual(mcp, { logicalId: 'other', initPhase: 'ready', servers: [], truncated: false })
  await status(post('prepare', { sessionId: 's' }), 409)
  await status(post('send', { sessionId: 's', turnId: 'turn_input_b', text: 'test' }), 409)
  await status(post('resume', { sessionId: 's', turnId: 'turn_input_c' }), 409)
}

test('a background submission shares foreground admission and releases it on failure', async () => {
  const turns = createTurns({})
  const done = Promise.withResolvers()
  const pending = turns.withSession('a', () => done.promise)
  assert.equal(turns.busy('a'), true)
  assert.equal(turns.busy('b'), false)
  assert.equal(await turns.withSession('b', () => 'independent'), 'independent')
  await assert.rejects(turns.send({ sessionId: 'a' }), { code: 'PERI_BUSY' })
  await assert.rejects(turns.resume({ sessionId: 'a' }), { code: 'PERI_BUSY' })
  await assert.rejects(turns.prepare({ sessionId: 'a' }, {}), { code: 'PERI_BUSY' })
  done.reject(new Error('stopped'))
  await assert.rejects(pending, /stopped/)
  assert.equal(turns.busy('a'), false)
})

test('independent sessions stream concurrently and route controls to the matching reader',
  { timeout: 5000 }, async (t) => {
    const received = []
    async function run({ sessionId, turnId, signal, onControl, onEvent }) {
      const stop = Promise.withResolvers()
      signal.addEventListener('abort', stop.resolve, { once: true })
      onControl(async (method) => {
        received.push([sessionId, turnId, method])
        if (method === 'cancel') stop.resolve()
        else onEvent({ type: 'delta', text: sessionId + '-' + method })
      })
      onEvent({ type: 'session', sessionId })
      await stop.promise
      signal.throwIfAborted()
      return { sessionId, stopReason: 'cancelled', text: sessionId }
    }
    const { post } = await setup(t, {
      send: run, resume: run,
      async prepare(sessionId) { return { sessionId: sessionId ?? 'new' } },
    })
    const a = { sessionId: 'a', turnId: 'alpha' }
    const b = { sessionId: 'b', turnId: 'beta' }
    const first = frames(await post('send', { ...a, text: 'one' }))
    assert.deepEqual((await first.next()).value, { type: 'session', sessionId: 'a' })
    assert.equal((await status(post('prepare'), 200)).sessionId, 'new')
    assert.equal((await status(post('prepare', { sessionId: 'b' }), 200)).sessionId, 'b')
    const second = frames(await post('send', { ...b, text: 'two' }))
    assert.deepEqual((await second.next()).value, { type: 'session', sessionId: 'b' })
    await status(post('resume', { sessionId: 'c', turnId: a.turnId }), 409)
    const permit = { requestId: 'shared', optionId: 'approve' }
    const answer = { requestId: 'shared', action: 'decline' }
    for (const [method, fields] of [['permission', permit], ['answer', answer], ['cancel', {}]]) {
      await status(post(method, { ...fields, ...a, sessionId: 'b' }), 409)
      await status(post(method, { ...fields, ...a, sessionId: null }), 400)
    }
    assert.deepEqual(received, [])
    await status(post('permission', { ...b, ...permit }), 200)
    assert.equal((await second.next()).value.text, 'b-permission')
    await status(post('answer', { ...a, ...answer }), 200)
    assert.equal((await first.next()).value.text, 'a-answer')
    await status(post('cancel', b), 200)
    assert.equal((await second.next()).value.stopReason, 'cancelled')
    assert.ok((await second.next()).done)
    await status(post('cancel', b), 409)
    const again = frames(await post('resume', { sessionId: 'b', turnId: 'gamma' }))
    assert.equal((await again.next()).value.sessionId, 'b')
    // Legacy requests still address one unique reader, even with two live streams.
    await status(post('cancel', { turnId: a.turnId }), 200)
    assert.equal((await first.next()).value.stopReason, 'cancelled')
    assert.ok((await first.next()).done)
    await status(post('cancel', { sessionId: 'b', turnId: 'gamma' }), 200)
    assert.equal((await again.next()).value.stopReason, 'cancelled')
    assert.ok((await again.next()).done)
    assert.deepEqual(received, [
      ['b', 'beta', 'permission'], ['a', 'alpha', 'answer'], ['b', 'beta', 'cancel'],
      ['a', 'alpha', 'cancel'], ['b', 'gamma', 'cancel'],
    ])
  })

test('streaming allows cross-session reads while permission and answer controls wait for the gateway', async (t) => {
  const calls = []
  const confirmed = Promise.withResolvers()
  const body = { sessionId: 's', turnId: 'turn_input_a', text: 'hello' }
  const { post } = await setup(t, {
    ...sessionReads,
    async send({ onEvent, onControl, signal, ...prompt }) {
      assert.deepEqual(prompt, body)
      onControl(async (method, request) => {
        calls.push([method, request])
        if (method === 'permission') {
          onEvent({ type: 'question', requestId: 'q', title: '选择', questions: [] })
        } else {
          confirmed.resolve()
        }
      })
      onEvent({ type: 'permission', requestId: 'p', title: '读取文件', options: [{ id: 'approve' }, { id: 'deny' }] })
      await confirmed.promise
      onEvent({ type: 'delta', text: '内容' })
      return { sessionId: 's', text: '内容', stopReason: 'end_turn' }
    },
  })
  const stream = frames(await post('send', body))
  assert.equal((await stream.next()).value.type, 'permission')
  await status(post('send', body), 409)
  await status(post('resume', { sessionId: 's', turnId: body.turnId }), 409)
  await checkDuringStream(post)
  await status(post('mcp', { sessionId: 's' }), 200)
  await status(post('cancel', { turnId: 'wrong' }), 409)
  const reply = { turnId: body.turnId, requestId: 'p', optionId: 'approve' }
  await status(post('permission', { ...reply, optionId: 'unknown' }), 400)
  await status(post('permission', reply), 200)
  assert.equal((await stream.next()).value.type, 'question')
  const answer = { turnId: body.turnId, requestId: 'q', action: 'accept', content: { a: 'yes', b: ['A'] } }
  for (const extra of [{ action: 'other' }, { content: [] }, { content: { a: [1] } }, { content: undefined }]) {
    await status(post('answer', { ...answer, ...extra }), 400)
  }
  await status(post('answer', answer), 200)
  assert.deepEqual(calls, [['permission', reply], ['answer', answer]])
  assert.deepEqual((await stream.next()).value, { type: 'delta', text: '内容' })
  assert.equal((await stream.next()).value.type, 'done')
  assert.ok((await stream.next()).done)
  await status(post('answer', answer), 409)
  await status(post('send', { ...body, text: 'other input' }), 409)
})

test('resume follows an existing turn and cancellation waits for the gateway response', async (t) => {
  const pending = Promise.withResolvers()
  const body = { sessionId: 's', turnId: 'turn_input_resume' }
  const { post } = await setup(t, {
    ...sessionReads,
    async resume({ onControl, onEvent, sessionId, turnId }) {
      assert.deepEqual({ sessionId, turnId }, body)
      onControl(async (method) => {
        assert.equal(method, 'cancel')
        pending.resolve()
      })
      onEvent({ type: 'delta', text: 'partial' })
      await pending.promise
      return { sessionId, text: 'partial', stopReason: 'cancelled' }
    },
  })
  const stream = frames(await post('resume', body))
  assert.equal((await stream.next()).value.type, 'delta')
  await checkDuringStream(post)
  await status(post('cancel', { turnId: body.turnId }), 200)
  assert.equal((await stream.next()).value.stopReason, 'cancelled')
  assert.ok((await stream.next()).done)
  await status(post('cancel', { turnId: body.turnId }), 409)
})

test('disconnect aborts only the local reader and releases its session', { timeout: 5000 }, async (t) => {
  const stop = Promise.withResolvers()
  const { post } = await setup(t, {
    async send({ signal, onEvent }) {
      onEvent({ type: 'delta', text: 'first' })
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      stop.resolve()
      signal.throwIfAborted()
    },
    async list() {
      return { sessions: [] }
    },
    async prepare(sessionId) {
      return { sessionId }
    },
  })
  const res = await post('send', { sessionId: 's', turnId: 'disconnect', text: 'first' })
  const reader = res.body.getReader()
  assert.ok((await reader.read()).value.byteLength)
  await reader.cancel()
  await stop.promise
  await status(post('prepare', { sessionId: 's' }), 200)
  await status(post('list'), 200)
})

test('failure before sending returns JSON and a streaming failure terminates once', async (t) => {
  const { post } = await setup(t, {
    async list() {
      throw new Error('会话读取失败')
    },
    async send() {
      throw new Error('模型错误')
    },
  })
  assert.equal((await status(post('list'), 502)).error, '会话读取失败')
  const stream = frames(await post('send', { sessionId: 's', turnId: 'e', text: 'test' }))
  assert.deepEqual((await stream.next()).value, { type: 'error', error: '模型错误' })
  assert.ok((await stream.next()).done)
})

test('desktop starts only the preconfigured executable and accepts no arguments', async (t) => {
  const off = await setup(t)
  await status(off.post('desktop'), 503)
  const { post } = await setup(t, {}, { desktop: process.execPath })
  await status(post('desktop', { command: 'bad' }), 400)
  await status(post('desktop', { args: ['--invalid'] }), 400)
  assert.deepEqual(await status(post('desktop'), 200), { opened: true })
})

test('shutdown is idempotent and releases the transport once', async (t) => {
  let calls = 0
  const { close } = await setup(t, {
    async close() {
      calls++
    },
  })
  await Promise.all([close(), close()])
  assert.equal(calls, 1)
})

test('a stalled reader has a bounded write queue and does not block the next turn', async (t) => {
  let attempts = 0
  const { post } = await setup(t, {
    async send({ signal, onEvent }) {
      // One tick of output without yielding to the network simulates a backed-up client.
      const text = 'A'.repeat(65536)
      while (!signal.aborted && attempts++ < 256) onEvent({ type: 'delta', text })
      signal.throwIfAborted()
      return { sessionId: 's', text: '', stopReason: 'end_turn' }
    },
    async list() {
      return { sessions: [] }
    },
  })
  const stream = frames(await post('send', { sessionId: 's', turnId: 'slow', text: 'first' }))
  let terminal
  for await (const event of stream) terminal = event
  assert.ok(attempts < 256)
  assert.equal(terminal.type, 'error')
  assert.match(terminal.error, /读取过慢/)
  await status(post('list'), 200)
})

test('shutdown aborts every stream and closes the HTTP listener', { timeout: 5000 }, async (t) => {
  const stopped = new Set()
  const { post, close, origin } = await setup(t, {
    async send({ signal, onEvent, sessionId }) {
      onEvent({ type: 'delta', text: 'active' })
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      stopped.add(sessionId)
      signal.throwIfAborted()
    },
  })
  for (const sessionId of ['a', 'b']) {
    const response = await post('send', { sessionId, turnId: 'shutdown-' + sessionId, text: 'go' })
    const reader = response.body.getReader()
    await reader.read()
  }
  await close()
  assert.deepEqual(stopped, new Set(['a', 'b']))
  await assert.rejects(fetch(origin))
})

test('a port collision fails without leaking the transport', async (t) => {
  const one = await setup(t)
  let closed = false
  await assert.rejects(
    startBridge({
      port: Number(new URL(one.origin).port),
      transport: {
        async close() {
          closed = true
        },
      },
    }),
    { code: 'EADDRINUSE' },
  )
  assert.equal(closed, true)
  await status(one.post('info'), 200)
})

test('a restart on the same port cannot redirect a stale tab to a new workspace', async (t) => {
  const first = await setup(t)
  const client = { ...first.headers, 'X-Peri-Client': 'nsh-1' }
  delete client['X-Peri-Instance']
  const prior = await status(first.post('info', {}, { headers: { ...client, Connection: 'close' } }), 200)
  assert.ok(prior.instanceId)
  assert.notEqual(prior.instanceId, first.pairingCode)
  await first.close()
  const cwd = await mkdtemp(join(tmpdir(), 'peri-nsh-next-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  let calls = 0
  const next = await setup(
    t,
    {
      async list() {
        calls++
        return { sessions: [] }
      },
      async send() {
        calls++
      },
    },
    { cwd, port: Number(new URL(first.origin).port) },
  )
  const expired = { ...client, 'X-Peri-Instance': prior.instanceId }
  await status(next.post('info', {}, { headers: expired }), 401)
  client.Authorization = 'Bearer ' + next.pairingCode
  const stale = { ...client, 'X-Peri-Instance': prior.instanceId }
  const current = await status(next.post('info', {}, { headers: stale }), 200)
  assert.notEqual(current.instanceId, prior.instanceId)
  assert.notEqual(current.cwd, prior.cwd)
  for (const path of ['list', 'load', 'search', 'contains', 'export',
    'send', 'prepare', 'mcp', 'mcp/market/list', 'mcp/install', 'resume', 'cancel', 'permission', 'answer', 'desktop']) {
    await status(next.post(path, {}, { headers: expired }), 401)
    for (const headers of [stale, client]) {
      const error = await status(next.post(path, {}, { headers }), 409)
      assert.match(error.error, /重新连接/)
      assert.ok(!error.error.includes(current.instanceId))
    }
  }
  // No older web marker can bypass the instance binding.
  await status(next.post('list', {}, { headers: { ...stale, 'X-Peri-Client': 'nsh' } }), 403)
  assert.equal(calls, 0)
  const headers = { ...client, 'X-Peri-Instance': current.instanceId }
  await status(next.post('list', {}, { headers }), 200)
  assert.equal(calls, 1)
})

test('desktop clients need both the pairing code and the bound instance', async (t) => {
  const { post, pairingCode } = await setup(t, {
    async list() {
      return { sessions: [] }
    },
  })
  const bare = { ...content, 'X-Peri-Client': 'nsh-1' }
  const paired = { ...bare, Authorization: 'Bearer ' + pairingCode }
  const { instanceId } = await status(post('info', {}, { headers: paired }), 200)
  assert.ok(instanceId)
  await status(post('list', {}, { headers: { ...bare, 'X-Peri-Instance': instanceId } }), 401)
  await status(post('list', {}, { headers: paired }), 409)
  await status(post('list', {}, { headers: { ...paired, 'X-Peri-Instance': 'stale' } }), 409)
  await status(post('list', {}, { headers: { ...paired, 'X-Peri-Instance': instanceId } }), 200)
})

test('a slow upload does not reserve a session before validation', { timeout: 5000 }, async (t) => {
  const { origin, headers, post } = await setup(t, {
    async prepare() {
      return { sessionId: 's' }
    },
    async send() {
      return { sessionId: 's', text: 'ok', stopReason: 'end_turn' }
    },
  })
  const pending = request(origin + '/api/send', {
    method: 'POST',
    headers: { ...headers, Expect: '100-continue' },
  })
  const ready = Promise.withResolvers()
  const finished = Promise.withResolvers()
  pending.once('continue', ready.resolve)
  pending.once('error', ready.reject)
  pending.once('response', (res) => {
    res.resume()
    finished.resolve(res.statusCode)
  })
  pending.flushHeaders()
  await ready.promise
  try {
    await status(post('prepare'), 200)
    await status(post('info'), 200)
  } finally {
    pending.end(JSON.stringify({ sessionId: 's', turnId: 'upload', text: 'hello' }))
  }
  assert.equal(await finished.promise, 200)
  await status(post('prepare'), 200)
})

test('continuing detached history loads the same session without a fork', async (t) => {
  const attempts = []
  const { post } = await setup(t, {
    async prepare(sessionId) {
      attempts.push(['prepare', sessionId])
      return { sessionId: sessionId ?? 'new', models: [], efforts: [], model: '', effort: '' }
    },
    async send({ sessionId, onEvent }) {
      attempts.push(['send', sessionId])
      onEvent({ type: 'session', sessionId })
      return { sessionId, text: 'ok', stopReason: 'end_turn' }
    },
  })
  const existing = { sessionId: 'saved' }
  const prepared = await status(post('prepare', existing), 200)
  assert.equal(prepared.sessionId, 'saved')
  assert.equal('forkedFrom' in prepared, false)
  const accepted = frames(await post('send', { ...existing, turnId: 'continued', text: 'go' }))
  assert.deepEqual((await accepted.next()).value, { type: 'session', sessionId: 'saved' })
  assert.equal((await accepted.next()).value.type, 'done')
  assert.ok((await accepted.next()).done)
  assert.deepEqual(attempts, [
    ['prepare', 'saved'],
    ['send', 'saved'],
  ])
  await status(post('prepare', { ...existing, allowFork: true }), 400)
  await status(post('send', { ...existing, turnId: 'legacy', text: 'go', allowFork: true }), 400)
})

test('stale preparation and tool context return recoverable conflicts', async (t) => {
  const stale = (code) => {
    throw Object.assign(new Error('会话已切换'), { code })
  }
  const { post } = await setup(t, {
    async prepare() {
      stale('PERI_SCOPE')
    },
    mcp: {
      async session() {
        stale('PERI_SESSION')
      },
    },
  })
  for (const [method, code] of [
    ['prepare', 'PERI_SCOPE'],
    ['mcp', 'PERI_SESSION'],
  ]) {
    const result = await status(post(method, { sessionId: 'stale' }), 409)
    assert.equal(result.code, code)
  }
})

test('launching the native UI cannot inherit Mini or provider credentials', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-env-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const file = join(root, 'client.json')
  const exited = Promise.withResolvers()
  const { post } = await setup(t, {}, {
    desktop: {
      file: process.execPath,
      args: ['-e', "require('node:fs').writeFileSync('client.json', JSON.stringify(process.env))"],
      cwd: root,
    },
    env: { ...process.env, PERI_NSH_MINI_URL: 'http://127.0.0.1:8080', PERI_SWARM_API_KEY: miniKey,
      OPENAI_API_KEY: miniKey, PGBOXDB_PASSWORD: miniKey },
    onDesktopExit: exited.resolve,
  })
  await status(post('desktop'), 200)
  assert.equal(await exited.promise, 0)
  const result = await readFile(file, 'utf8')
  assert.ok(!result.includes(miniKey))
  assert.ok(!result.includes('PERI_NSH_MINI_URL'))
})

test('a real bridge uses only the configured gateway and canonical workspace on behalf of both clients', async (t) => {
  const requests = []
  const env = await miniServer(t, (req, res) => {
    requests.push([req.url, req.headers.authorization])
    res.setHeader('x-peri-swarm-contract', '1')
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ status: 'ok', data: [], has_more: false }))
  })
  const bridge = await startBridge({ port: 0, env })
  t.after(() => bridge.close())
  const call = async (name, body, headers) => fetch(bridge.origin + '/api/' + name, {
    method: 'POST', headers: { ...content, ...headers }, body: JSON.stringify(body),
  })
  const web = { Origin: bridge.origin, 'X-Peri-Client': 'nsh-1', Authorization: 'Bearer ' + bridge.pairingCode }
  const native = { Authorization: 'Bearer ' + bridge.pairingCode }
  const info = await status(call('info', {}, web), 200)
  assert.equal(info.miniMode, 'external')
  assert.ok(!JSON.stringify(info).includes(miniKey))
  assert.ok(!JSON.stringify(info).includes(env.PERI_NSH_MINI_URL))
  for (const headers of [web, native]) {
    headers['X-Peri-Instance'] = info.instanceId
    assert.deepEqual(await status(call('list', {}, headers), 200), { sessions: [] })
    await status(call('load', { sessionId: 'outside' }, headers), 409)
  }
  assert.equal(requests.length, 4)
  const query = new URL(requests[2][0], env.PERI_NSH_MINI_URL).searchParams
  assert.match(query.get('metadata[nsh_workspace]'), /^[a-f0-9]{64}$/)
  assert.equal(requests[2][1], 'Bearer ' + miniKey)
  assert.deepEqual(requests[2], requests[3])
  await bridge.close()
  assert.ok((await fetch(env.PERI_NSH_MINI_URL + '/healthz')).ok)
})

test('task endpoints use workspace authentication, reject ambiguous inputs and keep queued content out of snapshots', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'peri-tasks-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const quest = 'turn_input_' + randomUUID(), turn = 'turn_input_' + randomUUID()
  const { post, headers, close } = await setup(t, {
    async inspect({ sessionId, turnId }) {
      assert.equal(sessionId, 'chief')
      assert.equal(turnId, quest)
      return { status: 'completed', input: '核对发布' }
    },
    async prepare(_session, _title, _model, { signal }) {
      if (!signal.aborted) await once(signal, 'abort')
      signal.throwIfAborted()
    },
    async submit() { assert.fail('cancelled before delivery') },
  }, { cwd, workspaceFile: join(cwd, 'workspace.json') })
  const info = await status(post('info'), 200)
  assert.equal(info.coordination, true)
  assert.equal(info.taskReview, true)
  const workspace = {
    version: 2, project: 'p', projects: [{ id: 'p', title: '项目', instructions: '' }],
    profile: '本地用户', drafts: {}, sources: [],
    sessions: { chief: { chief: true, project: '' }, member: { project: 'p' } },
  }
  const { revision } = await status(post('workspace/save', { baseRevision: '', workspace }), 200)
  const request = { from: 'chief', to: 'member', quest, turn, text: '核对发布' + ' '.repeat(70000) + 'PRIVATE', wake: false }
  await status(post('tasks/list', {}, { headers: { ...headers, Authorization: 'Bearer wrong' } }), 401)
  await status(post('tasks/create', request, { headers: { ...headers, 'X-Peri-Instance': 'old' } }), 409)
  for (const patch of [{ wake: 'true' }, { review: 1 }, { askBack: 'yes' }, { replaces: 'x' },
    { wake: true, review: true }, { turn: 'short' }, { quest: 'q_short' }, { text: '' }, { state: 'completed' }])
    await status(post('tasks/create', { ...request, ...patch }), 400)
  await status(post('tasks/create', { ...request, from: 'member', to: 'chief' }), 403)
  await status(post('tasks/create', request), 200)
  await status(post('tasks/create', request), 200)
  await status(post('tasks/create', { ...request, text: '另一个任务' }), 409)
  const { tasks } = await status(post('tasks/list'), 200)
  assert.equal(tasks.length, 1)
  assert.equal(tasks[0].state, 'queued')
  assert.doesNotMatch(JSON.stringify(tasks), /PRIVATE/)
  assert.equal((await status(post('tasks/cancel', { turn }), 200)).state, 'cancelled')
  await status(post('tasks/cancel', { turn }), 409)
  await status(post('tasks/resume', { turn }), 409)
  assert.deepEqual(await status(post('workspace'), 200), { revision, workspace })
  await close()
})
