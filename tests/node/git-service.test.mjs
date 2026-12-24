import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  access, chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  createGitService, findExecutable, gitStateFile, gitWorkspaceDir, redactGitText, runProcess,
} from '../../bridge/git.mjs'
import { startBridge } from '../../bridge/server.mjs'
import { writeAtomic } from '../../bridge/file-store.mjs'

const execFileAsync = promisify(execFile)
const serverFile = fileURLToPath(new URL('../../bridge/server.mjs', import.meta.url))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check, timeout = 3000, label = '条件') {
  const deadline = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(label + '超时')
    await sleep(5)
  }
}
function okResult(extra = {}) {
  return {
    code: 0, signal: null, stdout: '', stderr: '', timedOut: false, aborted: false, overflow: false,
    ...extra,
  }
}
async function tempRoot(t, prefix = 'peri-nsh-git-') {
  const root = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
async function workspaceFixture(t) {
  const root = await tempRoot(t)
  const cwd = join(root, 'cwd')
  await mkdir(cwd)
  const canonical = await realpath(cwd)
  return { root, cwd: canonical, reposDir: join(root, 'repos') }
}
async function createRepo(dir, url) {
  await mkdir(join(dir, '.git'), { recursive: true })
  await writeFile(join(dir, '.git', 'config'), '[remote "origin"]\n\turl = ' + url + '\n')
}
async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
function fakeGitRunner({ fail, delay, gate } = {}) {
  const calls = []
  const runner = async (file, args, options) => {
    calls.push({ file, args, options })
    if (file !== 'git') throw new Error('unexpected executable ' + file)
    if (gate) await gate
    if (delay) await sleep(delay)
    if (fail) return fail(args, options)
    const tmp = args[3]
    await mkdir(join(tmp, '.git'), { recursive: true })
    await writeFile(join(tmp, '.git', 'config'), '[remote "origin"]\n\turl = ' + args[2] + '\n')
    await writeFile(join(tmp, 'README.md'), 'cloned')
    return okResult()
  }
  return { calls, runner }
}

test('clone is asynchronous, uses the host layout, sanitizes env and persists private state', async (t) => {
  const { root, cwd, reposDir } = await workspaceFixture(t)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const fake = fakeGitRunner({ gate })
  const env = {
    ...process.env,
    PERI_SWARM_API_KEY: 'peri-secret',
    PG_HOST: 'db.internal',
    DATABASE_URL: 'postgres://secret',
    GH_TOKEN: 'ghp_user_token',
    HOME: '/home/tester',
    PATH: '/usr/bin:/bin',
    SSH_AUTH_SOCK: '/tmp/agent.sock',
    GIT_ASKPASS: '/helper/askpass',
  }
  const svc = createGitService({ cwd, reposDir, env, runProcess: fake.runner })
  t.after(() => svc.close())
  await svc.init()
  const started = await svc.clone('p1', 'https://github.com/acme/demo')
  assert.equal(started.projectId, 'p1')
  assert.equal(started.status, 'queued')
  const early = await svc.status(['p1'])
  assert.ok(['queued', 'cloning'].includes(early.states.p1.status))
  await until(() => fake.calls.length === 1, 2000, '启动 git')
  const call = fake.calls[0]
  assert.equal(call.file, 'git')
  assert.deepEqual(call.args.slice(0, 3), ['clone', '--', 'https://github.com/acme/demo'])
  const workspaceDir = gitWorkspaceDir(reposDir, cwd)
  const projectDir = join(workspaceDir, 'p1')
  const finalDir = join(projectDir, 'demo')
  assert.equal(call.options.cwd, projectDir)
  assert.equal(call.options.env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(call.options.env.PERI_SWARM_API_KEY, undefined)
  assert.equal(call.options.env.PG_HOST, undefined)
  assert.equal(call.options.env.DATABASE_URL, undefined)
  assert.equal(call.options.env.GH_TOKEN, 'ghp_user_token')
  assert.equal(call.options.env.HOME, '/home/tester')
  assert.equal(call.options.env.PATH, '/usr/bin:/bin')
  assert.equal(call.options.env.SSH_AUTH_SOCK, '/tmp/agent.sock')
  assert.equal(call.options.env.GIT_ASKPASS, '/helper/askpass')
  const tmpDir = call.args[3]
  assert.ok(tmpDir.startsWith(projectDir + sep) && tmpDir.includes(sep + '.clone-'))
  assert.equal(await exists(finalDir), false)
  release()
  await until(async () => (await svc.status(['p1'])).states.p1.status === 'ready', 2000, '克隆完成')
  const ready = (await svc.status(['p1'])).states.p1
  assert.equal(ready.path, finalDir)
  assert.equal(ready.url, 'https://github.com/acme/demo')
  assert.equal(finalDir.startsWith(cwd + sep), false)
  assert.equal(await readFile(join(finalDir, 'README.md'), 'utf8'), 'cloned')
  assert.deepEqual(await readdir(projectDir), ['demo'])
  assert.equal((await stat(gitStateFile(reposDir, cwd))).mode & 0o777, 0o600)
  assert.equal((await stat(workspaceDir)).mode & 0o777, 0o700)
  const stored = JSON.parse(await readFile(gitStateFile(reposDir, cwd), 'utf8'))
  assert.equal(stored.version, 1)
  assert.equal(stored.projects.p1.status, 'ready')
  assert.equal(stored.projects.p1.path, finalDir)
})

test('failure redacts credentials, keeps bounded stderr and removes only temporary files', async (t) => {
  const { cwd, reposDir } = await workspaceFixture(t)
  const runner = async (file, args) => {
    const tmp = args[3]
    await writeFile(join(tmp, 'partial'), 'x')
    if (args[2].includes('/auth')) {
      return okResult({
        code: 128,
        stderr:
          "fatal: Authentication failed for 'https://alice:ghp_abcdefghijklmnopqrstuv@github.com/acme/auth' " +
          'Bearer super-secret-token token=ghp_1234567890abcdefghij',
      })
    }
    return okResult({
      code: 1,
      stderr: "fatal: unable to access 'https://bob:secretpass@example.com/acme/net': network error",
    })
  }
  const svc = createGitService({ cwd, reposDir, runProcess: runner })
  t.after(() => svc.close())
  await svc.init()
  await svc.clone('p1', 'https://github.com/acme/auth')
  await until(async () => (await svc.status(['p1'])).states.p1.status === 'failed', 2000, '失败状态')
  const auth = (await svc.status(['p1'])).states.p1
  assert.equal(auth.code, 'clone_auth_failed')
  assert.match(auth.error, /认证失败/)
  assert.match(auth.error, /\[redacted\]/)
  assert.equal(auth.error.includes('ghp_'), false)
  assert.equal(auth.error.includes('super-secret-token'), false)
  assert.equal(auth.error.includes('alice'), false)
  assert.equal(auth.error.includes('1234567890'), false)
  const projectDir = join(gitWorkspaceDir(reposDir, cwd), 'p1')
  assert.deepEqual(await readdir(projectDir), [])
  assert.equal(await exists(join(projectDir, 'auth')), false)

  await svc.clone('p2', 'https://github.com/acme/net')
  await until(async () => (await svc.status(['p2'])).states.p2.status === 'failed', 2000, '失败状态')
  const net = (await svc.status(['p2'])).states.p2
  assert.equal(net.code, 'clone_failed')
  assert.equal(net.error.includes('secretpass'), false)
  assert.equal(net.error.includes('bob'), false)
  assert.ok(net.error.length <= 800)
  assert.deepEqual(await readdir(join(gitWorkspaceDir(reposDir, cwd), 'p2')), [])

  const redacted = redactGitText(
    'https://user:tok@example.com/x https://example.com/x ghp_abcdefghijklmnop Bearer abc.def',
  )
  assert.equal(redacted.includes('tok@'), false)
  assert.equal(redacted.includes('ghp_'), false)
  assert.equal(redacted.includes('abc.def'), false)
  assert.ok(redacted.length <= 500)
})

test('timeout and missing git fail without leaving cloning files behind', async (t) => {
  const { cwd, reposDir } = await workspaceFixture(t)
  let mode = 'timeout'
  const runner = async (file, args, options) => {
    await writeFile(join(args[3], 'partial'), 'x')
    if (mode === 'timeout') {
      assert.equal(options.timeoutMs, 25)
      return okResult({ code: null, timedOut: true })
    }
    return okResult({ error: Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }) })
  }
  const svc = createGitService({ cwd, reposDir, runProcess: runner, cloneTimeoutMs: 25 })
  t.after(() => svc.close())
  await svc.init()
  await svc.clone('p1', 'https://github.com/acme/timeout')
  await until(async () => (await svc.status(['p1'])).states.p1.status === 'failed', 2000)
  const timedOut = (await svc.status(['p1'])).states.p1
  assert.equal(timedOut.code, 'clone_timeout')
  assert.deepEqual(await readdir(join(gitWorkspaceDir(reposDir, cwd), 'p1')), [])

  mode = 'missing'
  await svc.clone('p2', 'https://github.com/acme/missing')
  await until(async () => (await svc.status(['p2'])).states.p2.status === 'failed', 2000)
  const missing = (await svc.status(['p2'])).states.p2
  assert.equal(missing.code, 'clone_missing_git')
  assert.match(missing.error, /git/)
})

test('runProcess is shell-free, bounds output and terminates on timeout', async () => {
  const literal = await runProcess(process.execPath, ['-e', 'console.log(process.argv[1])', '; echo injected'])
  assert.equal(literal.code, 0)
  assert.equal(literal.stdout.trim(), '; echo injected')

  const started = Date.now()
  const timed = await runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 80 })
  assert.equal(timed.timedOut, true)
  assert.ok(Date.now() - started < 2000)

  const huge = await runProcess(
    process.execPath,
    ['-e', 'process.stdout.write("x".repeat(200000))'],
    { maxStdout: 1000, killOnOverflow: true, timeoutMs: 5000 },
  )
  assert.equal(huge.overflow, true)
  assert.ok(huge.stdout.length <= 1000)

  const noisy = await runProcess(
    process.execPath,
    ['-e', 'process.stderr.write("e".repeat(5000))'],
    { maxStderr: 100 },
  )
  assert.equal(noisy.code, 0)
  assert.ok(noisy.stderr.length <= 100)
})

test('existing targets are preserved: conflicts fail, matching remotes are idempotent', async (t) => {
  const { cwd, reposDir } = await workspaceFixture(t)
  const fake = fakeGitRunner()
  const svc = createGitService({ cwd, reposDir, runProcess: fake.runner })
  t.after(() => svc.close())
  await svc.init()
  const workspaceDir = gitWorkspaceDir(reposDir, cwd)
  const projectDir = (id) => join(workspaceDir, id)

  const occupied = join(projectDir('p1'), 'demo')
  await mkdir(occupied, { recursive: true })
  await writeFile(join(occupied, 'keep.txt'), 'user data')
  const conflict = await svc.clone('p1', 'https://github.com/acme/demo')
  assert.equal(conflict.status, 'failed')
  assert.equal(conflict.code, 'clone_conflict')
  assert.equal(await readFile(join(occupied, 'keep.txt'), 'utf8'), 'user data')
  assert.equal(fake.calls.length, 0)

  const external = join(workspaceDir, 'external-user-dir')
  await mkdir(external, { recursive: true })
  await writeFile(join(external, 'mine.txt'), 'mine')
  await mkdir(projectDir('p2'), { recursive: true })
  const linked = join(projectDir('p2'), 'demo')
  await symlink(external, linked)
  const linkConflict = await svc.clone('p2', 'https://github.com/acme/demo')
  assert.equal(linkConflict.status, 'failed')
  assert.equal(linkConflict.code, 'clone_conflict')
  assert.equal((await lstat(linked)).isSymbolicLink(), true)
  assert.equal(await readFile(join(external, 'mine.txt'), 'utf8'), 'mine')
  assert.equal(fake.calls.length, 0)

  const matching = join(projectDir('p3'), 'demo')
  await createRepo(matching, 'https://github.com/acme/demo')
  const idempotent = await svc.clone('p3', 'https://github.com/acme/demo.git')
  assert.equal(idempotent.status, 'ready')
  assert.equal(idempotent.path, matching)
  assert.equal(fake.calls.length, 0)

  const other = join(projectDir('p4'), 'demo')
  await createRepo(other, 'https://github.com/acme/other')
  const remoteConflict = await svc.clone('p4', 'https://github.com/acme/demo')
  assert.equal(remoteConflict.status, 'failed')
  assert.equal(remoteConflict.code, 'clone_conflict')
  assert.equal(fake.calls.length, 0)
})

test('one in-flight clone per project while different projects run in parallel', async (t) => {
  const { cwd, reposDir } = await workspaceFixture(t)
  const gates = new Map()
  const started = []
  const runner = async (file, args) => {
    started.push(args[2])
    await new Promise((resolve) => {
      gates.set(args[2], resolve)
    })
    const tmp = args[3]
    await mkdir(join(tmp, '.git'), { recursive: true })
    await writeFile(join(tmp, '.git', 'config'), '[remote "origin"]\n\turl = ' + args[2] + '\n')
    return okResult()
  }
  const svc = createGitService({ cwd, reposDir, runProcess: runner })
  t.after(() => svc.close())
  await svc.init()
  const first = await svc.clone('p1', 'https://github.com/acme/one')
  assert.equal(first.status, 'queued')
  const duplicate = await svc.clone('p1', 'https://github.com/acme/one')
  assert.ok(['queued', 'cloning'].includes(duplicate.status))
  await svc.clone('p2', 'https://github.com/acme/two')
  await until(() => started.length === 2, 2000, '并行启动')
  assert.deepEqual(started.sort(), ['https://github.com/acme/one', 'https://github.com/acme/two'])
  for (const release of gates.values()) release()
  gates.clear()
  await until(async () => {
    const { states } = await svc.status(['p1', 'p2'])
    return states.p1?.status === 'ready' && states.p2?.status === 'ready'
  }, 2000, '并行完成')
  const repeated = await svc.clone('p1', 'https://github.com/acme/one')
  assert.equal(repeated.status, 'ready')
  assert.equal(started.length, 2)
})

test('failed clones can be retried and restart recovery downgrades stale states', async (t) => {
  const { cwd, reposDir } = await workspaceFixture(t)
  let fail = true
  const runner = async (file, args) => {
    if (fail) return okResult({ code: 128, stderr: 'fatal: network unreachable' })
    const tmp = args[3]
    await mkdir(join(tmp, '.git'), { recursive: true })
    await writeFile(join(tmp, '.git', 'config'), '[remote "origin"]\n\turl = ' + args[2] + '\n')
    return okResult()
  }
  const svc = createGitService({ cwd, reposDir, runProcess: runner })
  t.after(() => svc.close())
  await svc.init()
  await svc.clone('p1', 'https://github.com/acme/demo')
  await until(async () => (await svc.status(['p1'])).states.p1.status === 'failed', 2000)
  assert.equal((await svc.status(['p1'])).states.p1.code, 'clone_failed')
  assert.deepEqual(await readdir(join(gitWorkspaceDir(reposDir, cwd), 'p1')), [])
  fail = false
  await svc.clone('p1', 'https://github.com/acme/demo')
  await until(async () => (await svc.status(['p1'])).states.p1.status === 'ready', 2000)
  assert.equal(await exists(join(gitWorkspaceDir(reposDir, cwd), 'p1', 'demo', '.git')), true)

  const workspaceDir = gitWorkspaceDir(reposDir, cwd)
  const valid = join(workspaceDir, 'p4', 'four')
  await createRepo(valid, 'https://github.com/acme/four')
  const file = gitStateFile(reposDir, cwd)
  await writeAtomic(file, JSON.stringify({
    version: 1,
    projects: {
      p1: { status: 'cloning', url: 'https://github.com/acme/one', updatedAt: 1 },
      p2: { status: 'queued', url: 'https://github.com/acme/two', updatedAt: 1 },
      p3: { status: 'ready', path: join(workspaceDir, 'p3', 'missing'), url: 'https://github.com/acme/three', updatedAt: 1 },
      p4: { status: 'ready', path: valid, url: 'https://github.com/acme/four', updatedAt: 1 },
    },
  }) + '\n')
  const restarted = createGitService({ cwd, reposDir, runProcess: runner })
  t.after(() => restarted.close())
  await restarted.init()
  const recovered = (await restarted.status()).states
  assert.equal(recovered.p1.status, 'failed')
  assert.equal(recovered.p1.code, 'clone_interrupted')
  assert.equal(recovered.p2.status, 'failed')
  assert.equal(recovered.p2.code, 'clone_interrupted')
  assert.equal(recovered.p3.status, 'failed')
  assert.equal(recovered.p3.code, 'clone_missing')
  assert.equal(recovered.p4.status, 'ready')
  assert.equal(recovered.p4.path, valid)
  const persisted = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(persisted.projects.p1.code, 'clone_interrupted')
  assert.equal(persisted.projects.p4.status, 'ready')
  await rm(valid, { recursive: true, force: true })
  const afterDelete = (await restarted.status(['p4'])).states.p4
  assert.equal(afterDelete.status, 'failed')
  assert.equal(afterDelete.code, 'clone_missing')

  await writeFile(file, '{"version":1,')
  const corrupt = createGitService({ cwd, reposDir, runProcess: runner })
  t.after(() => corrupt.close())
  await corrupt.init()
  assert.deepEqual(await corrupt.status(), { states: {} })
})

test('bridge close interrupts active clones and persists the failure', async (t) => {
  const { cwd, reposDir } = await workspaceFixture(t)
  let started = false
  const runner = async (file, args, options) => {
    started = true
    await writeFile(join(args[3], 'partial'), 'x')
    return new Promise((resolve) => {
      options.signal.addEventListener('abort', () => resolve(okResult({ aborted: true, code: null })), { once: true })
    })
  }
  const svc = createGitService({ cwd, reposDir, runProcess: runner })
  await svc.init()
  await svc.clone('p1', 'https://github.com/acme/demo')
  await until(() => started, 2000)
  await svc.close()
  const stored = JSON.parse(await readFile(gitStateFile(reposDir, cwd), 'utf8'))
  assert.equal(stored.projects.p1.status, 'failed')
  assert.equal(stored.projects.p1.code, 'clone_interrupted')
  const projectDir = join(gitWorkspaceDir(reposDir, cwd), 'p1')
  assert.deepEqual(await readdir(projectDir), [])
})

test('gh repository listing classifies failures and returns a bounded whitelist', async (t) => {
  const { cwd, reposDir } = await workspaceFixture(t)
  let found = async () => '/fake/gh'
  let next = okResult({ stdout: '[]' })
  let seen = null
  let findCount = 0
  const env = {
    PATH: '/usr/bin',
    HOME: '/home/tester',
    GH_TOKEN: 'ghp_gh_user_token',
    PERI_SWARM_API_KEY: 'secret',
    PG_HOST: 'db',
    DATABASE_URL: 'postgres://secret',
  }
  const svc = createGitService({
    cwd,
    reposDir,
    env,
    findGh: async (targetEnv) => {
      findCount += 1
      seen = { targetEnv }
      return found(targetEnv)
    },
    runProcess: async (file, args, options) => {
      seen = { file, args, options }
      return next
    },
  })
  t.after(() => svc.close())
  await svc.init()

  found = async () => null
  let result = await svc.githubRepos()
  assert.equal(result.status, 'unavailable')
  assert.equal(result.reason, 'gh_missing')
  assert.equal(findCount, 1)

  found = async () => '/fake/gh'
  next = okResult({
    code: 1,
    stderr: 'To get started with GitHub CLI, please run: gh auth login\nlogged in as alice@example.com token=ghp_secret_value_123',
  })
  result = await svc.githubRepos()
  assert.equal(result.reason, 'gh_not_logged_in')
  assert.equal(JSON.stringify(result).includes('alice@example.com'), false)
  assert.equal(JSON.stringify(result).includes('ghp_secret'), false)

  next = okResult({ code: 1, stderr: 'network error secret-marker-123' })
  result = await svc.githubRepos()
  assert.equal(result.reason, 'gh_failed')
  assert.equal(JSON.stringify(result).includes('secret-marker-123'), false)

  next = okResult({ timedOut: true })
  result = await svc.githubRepos()
  assert.equal(result.reason, 'gh_timeout')
  next = okResult({ overflow: true })
  result = await svc.githubRepos()
  assert.equal(result.reason, 'gh_output_limit')
  next = okResult({ error: Object.assign(new Error('missing'), { code: 'ENOENT' }) })
  result = await svc.githubRepos()
  assert.equal(result.reason, 'gh_missing')
  next = okResult({ error: Object.assign(new Error('denied'), { code: 'EACCES' }) })
  result = await svc.githubRepos()
  assert.equal(result.reason, 'gh_failed')

  next = okResult({ stdout: 'not json' })
  result = await svc.githubRepos()
  assert.equal(result.reason, 'gh_bad_response')
  const badPayloads = [
    '{"not":"array"}',
    'null',
    JSON.stringify([{ nameWithOwner: 'acme/a', isPrivate: false, url: 'https://github.com/acme/a' }]),
    JSON.stringify([{ nameWithOwner: '../x', description: '', isPrivate: false, url: 'https://github.com/acme/a' }]),
    JSON.stringify([{ nameWithOwner: 'acme/a', description: '', isPrivate: false, url: 'file:///etc/passwd' }]),
    JSON.stringify(Array.from({ length: 51 }, (_, i) => ({
      nameWithOwner: 'acme/r' + i, description: '', isPrivate: false, url: 'https://github.com/acme/r' + i,
    }))),
  ]
  for (const stdout of badPayloads) {
    next = okResult({ stdout })
    result = await svc.githubRepos()
    assert.equal(result.reason, 'gh_bad_response', stdout)
  }

  const listed = [
    { nameWithOwner: 'acme/b', description: 'B 仓库', isPrivate: true, url: 'https://github.com/acme/b', extra: 'SECRET' },
    { nameWithOwner: 'acme/a', description: null, isPrivate: false, url: 'https://github.com/acme/a/', extra: 1 },
  ]
  next = okResult({ stdout: JSON.stringify(listed) })
  result = await svc.githubRepos()
  assert.equal(result.status, 'ready')
  assert.deepEqual(result.repos, [
    { nameWithOwner: 'acme/b', description: 'B 仓库', isPrivate: true, url: 'https://github.com/acme/b' },
    { nameWithOwner: 'acme/a', description: '', isPrivate: false, url: 'https://github.com/acme/a' },
  ])
  assert.equal(JSON.stringify(result).includes('SECRET'), false)
  assert.deepEqual(seen.args, [
    'repo', 'list', '--limit', '50', '--json', 'nameWithOwner,description,isPrivate,url',
  ])
  assert.equal(seen.file, '/fake/gh')
  assert.equal(seen.options.env.GH_TOKEN, 'ghp_gh_user_token')
  assert.equal(seen.options.env.GH_PROMPT_DISABLED, '1')
  assert.equal(seen.options.env.PERI_SWARM_API_KEY, undefined)
  assert.equal(seen.options.env.PG_HOST, undefined)
  assert.equal(seen.options.env.DATABASE_URL, undefined)

  found = async () => null
  result = await svc.githubRepos()
  assert.equal(result.reason, 'gh_missing')
})

test('findExecutable checks absolute PATH entries for executable files', async (t) => {
  const root = await tempRoot(t, 'peri-nsh-path-')
  const bin = join(root, 'bin')
  await mkdir(bin)
  const name = process.platform === 'win32' ? 'gh.exe' : 'gh'
  const file = join(bin, name)
  await writeFile(file, '#!/bin/sh\nexit 0\n')
  if (process.platform !== 'win32') await chmod(file, 0o700)
  assert.equal(await findExecutable('gh', { PATH: bin }), file)
  assert.equal(await findExecutable('gh', { PATH: 'relative/bin:' + root }), null)
  assert.equal(await findExecutable('does-not-exist', { PATH: bin }), null)
})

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
      const response = await post('info')
      assert.equal(response.status, 200)
      headers['X-Peri-Instance'] = (await response.json()).instanceId
    },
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
function validWorkspace(projects) {
  return {
    version: 2,
    projects: projects ?? [{ id: 'p1', title: 'P1', instructions: '' }],
    sources: [],
    drafts: {},
    project: projects?.[0]?.id ?? 'p1',
    profile: '本地用户',
    sessions: {},
  }
}

test('git API validates inputs, respects auth and workspace scope, and keeps workspace revisions separate', async (t) => {
  const root = await tempRoot(t, 'peri-nsh-git-api-')
  const cwd = await realpath(await (async () => {
    const dir = join(root, 'cwd')
    await mkdir(dir)
    return dir
  })())
  const reposDir = join(root, 'repos')
  const workspaceFile = join(root, 'workspace.json')
  const gates = new Map()
  let started = 0
  let ghMode = 'missing'
  const runProcess = async (file, args, options) => {
    if (file !== 'git') {
      if (ghMode === 'missing') return okResult({ code: 1, stderr: 'gh auth login required secret-token' })
      return okResult({
        stdout: JSON.stringify([
          { nameWithOwner: 'acme/demo', description: '演示', isPrivate: false, url: 'https://github.com/acme/demo' },
        ]),
      })
    }
    started += 1
    await new Promise((resolve) => {
      gates.set(args[2], resolve)
    })
    const tmp = args[3]
    await mkdir(join(tmp, '.git'), { recursive: true })
    await writeFile(join(tmp, '.git', 'config'), '[remote "origin"]\n\turl = ' + args[2] + '\n')
    return okResult()
  }
  const bridge = await startBridge({
    port: 0,
    cwd,
    dotFile: join(root, 'workspaces.json'),
    workspaceFile,
    reposDir,
    gitOptions: { runProcess, findGh: async () => (ghMode === 'missing' ? null : '/fake/gh') },
    transport: { async close() {} },
  })
  t.after(() => bridge.close())
  const client = bridgeClient(bridge)
  await client.init()

  const unauthenticated = await fetch(bridge.origin + '/api/git/status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: bridge.origin, 'X-Peri-Client': 'nsh-1' },
    body: '{}',
  })
  assert.equal(unauthenticated.status, 401)
  const wrongInstance = await fetch(bridge.origin + '/api/git/status', {
    method: 'POST',
    headers: { ...client.headers, 'X-Peri-Instance': 'other' },
    body: '{}',
  })
  assert.equal(wrongInstance.status, 409)

  const invalid = [
    ['git/clone', {}],
    ['git/clone', { projectId: 'p1' }],
    ['git/clone', { projectId: 'p1', url: 'file:///etc/passwd' }],
    ['git/clone', { projectId: 'p1', url: 'https://user:token@github.com/acme/demo' }],
    ['git/clone', { projectId: '../x', url: 'https://github.com/acme/demo' }],
    ['git/clone', { projectId: 'p1', url: 'https://github.com/acme/demo', extra: true }],
    ['git/status', { projectIds: 'p1' }],
    ['git/status', { projectIds: ['../x'] }],
    ['git/status', { projectIds: ['p1'], extra: true }],
    ['git/github', { extra: true }],
  ]
  for (const [method, body] of invalid) {
    const error = await json(client.post(method, body), 400)
    if (method === 'git/clone' && body.projectId !== undefined && body.projectId === '../x') {
      assert.equal(error.code, 'invalid_input')
    }
  }
  for (const body of [{}, { projectId: 'a' }, { projectId: 'p1', url: 'file:///etc/passwd' }]) {
    const error = await json(client.post('git/clone', body), 400)
    assert.equal(error.code, 'invalid_input')
  }

  const saved = await json(client.post('workspace/save', {
    baseRevision: '',
    workspace: validWorkspace([
      { id: 'p1', title: 'P1', instructions: '' },
      { id: 'p2', title: 'P2', instructions: '' },
    ]),
  }), 200)
  const queued = await json(client.post('git/clone', { projectId: 'p1', url: 'https://github.com/acme/demo' }), 200)
  assert.equal(queued.status, 'queued')
  assert.equal(queued.projectId, 'p1')
  await until(() => started === 1, 2000)
  const active = await json(client.post('git/status', { projectIds: ['p1', 'p2'] }), 200)
  assert.ok(['queued', 'cloning'].includes(active.states.p1.status))
  assert.equal(active.states.p2, undefined)

  const resaved = await json(client.post('workspace/save', {
    baseRevision: saved.revision,
    workspace: validWorkspace([
      { id: 'p1', title: 'P1 更新', instructions: '' },
      { id: 'p2', title: 'P2', instructions: '' },
    ]),
  }), 200)
  assert.notEqual(resaved.revision, saved.revision)
  const loaded = await json(client.post('workspace', {}), 200)
  assert.equal(loaded.workspace.projects[0].title, 'P1 更新')
  assert.equal(JSON.stringify(loaded).includes('git-state'), false)

  for (const release of gates.values()) release()
  gates.clear()
  await until(async () => {
    const result = await (await client.post('git/status', { projectIds: ['p1'] })).json()
    return result.states.p1?.status === 'ready'
  }, 2000, 'API 克隆完成')
  const ready = await json(client.post('git/status', { projectIds: ['p1'] }), 200)
  assert.equal(ready.states.p1.path, join(gitWorkspaceDir(reposDir, cwd), 'p1', 'demo'))

  const ghMissing = await json(client.post('git/github', {}), 200)
  assert.equal(ghMissing.status, 'unavailable')
  assert.equal(ghMissing.reason, 'gh_missing')
  assert.equal(JSON.stringify(ghMissing).includes('secret-token'), false)
  ghMode = 'ready'
  const ghReady = await json(client.post('git/github', {}), 200)
  assert.equal(ghReady.status, 'ready')
  assert.deepEqual(ghReady.repos, [
    { nameWithOwner: 'acme/demo', description: '演示', isPrivate: false, url: 'https://github.com/acme/demo' },
  ])

  const otherCwd = join(root, 'other-cwd')
  await mkdir(otherCwd)
  const otherBridge = await startBridge({
    port: 0,
    cwd: otherCwd,
    dotFile: join(root, 'workspaces-other.json'),
    workspaceFile: join(root, 'workspace-other.json'),
    reposDir,
    gitOptions: { runProcess, findGh: async () => null },
    transport: { async close() {} },
  })
  t.after(() => otherBridge.close())
  const other = bridgeClient(otherBridge)
  await other.init()
  const otherStatus = await json(other.post('git/status', {}), 200)
  assert.deepEqual(otherStatus, { states: {} })
  assert.equal((await json(other.post('git/status', { projectIds: ['p1'] }), 200)).states.p1, undefined)
})

test('bridge defaults repos to XDG_DATA_HOME and --repos-dir overrides it', async (t) => {
  const root = await tempRoot(t, 'peri-nsh-git-default-')
  const cwd = join(root, 'project')
  await mkdir(cwd)
  const canonical = await realpath(cwd)
  const xdg = join(root, 'xdg')
  const custom = join(root, 'custom-repos')
  const runProcess = async (file, args) => {
    const tmp = args[3]
    await mkdir(join(tmp, '.git'), { recursive: true })
    await writeFile(join(tmp, '.git', 'config'), '[remote "origin"]\n\turl = ' + args[2] + '\n')
    return okResult()
  }
  const env = { ...process.env, XDG_DATA_HOME: xdg }
  const otherXdg = join(root, 'other-xdg')
  const defaultBridge = await startBridge({
    port: 0,
    cwd: canonical,
    env,
    dotFile: join(root, 'dot-default.json'),
    workspaceFile: join(root, 'workspace-default.json'),
    gitOptions: { runProcess, findGh: async () => null },
    transport: { async close() {} },
  })
  t.after(() => defaultBridge.close())
  const defaultClient = bridgeClient(defaultBridge)
  await defaultClient.init()
  await json(defaultClient.post('git/clone', { projectId: 'p1', url: 'https://github.com/acme/demo' }), 200)
  const defaultFinal = join(xdg, 'peri-nsh', 'repos', createHash('sha256').update(canonical).digest('hex'), 'p1', 'demo')
  await until(async () => (await exists(join(defaultFinal, '.git'))), 2000, '默认目录克隆')

  const overrideBridge = await startBridge({
    port: 0,
    cwd: canonical,
    env: { ...process.env, XDG_DATA_HOME: otherXdg },
    reposDir: custom,
    dotFile: join(root, 'dot-override.json'),
    workspaceFile: join(root, 'workspace-override.json'),
    gitOptions: { runProcess, findGh: async () => null },
    transport: { async close() {} },
  })
  t.after(() => overrideBridge.close())
  const overrideClient = bridgeClient(overrideBridge)
  await overrideClient.init()
  await json(overrideClient.post('git/clone', { projectId: 'p2', url: 'https://github.com/acme/demo' }), 200)
  const overrideFinal = join(custom, createHash('sha256').update(canonical).digest('hex'), 'p2', 'demo')
  await until(async () => (await exists(join(overrideFinal, '.git'))), 2000, '覆盖目录克隆')
  assert.equal(await exists(join(otherXdg, 'peri-nsh', 'repos')), false)
  assert.deepEqual(await readdir(cwd), [])
})

test('CLI help documents --repos-dir', async () => {
  const { stdout } = await execFileAsync(process.execPath, [serverFile, '--help'])
  assert.match(stdout, /--repos-dir DIR/)
})
