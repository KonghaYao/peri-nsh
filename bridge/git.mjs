import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { gitRepoName, gitUrlProblem, normalizeGitUrl, sameGitUrl } from '../shared/git-url.mjs'
import { HttpError } from './errors.mjs'
import { writeAtomic } from './file-store.mjs'

const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/
const REPO_NAME = /^[A-Za-z0-9._~-]{1,100}$/
const STATE_VERSION = 1
const DEFAULT_CLONE_TIMEOUT = 10 * 60 * 1000
const DEFAULT_GH_TIMEOUT = 15 * 1000
const GH_LIMIT = 50
const GH_ARGS = ['repo', 'list', '--limit', '50', '--json', 'nameWithOwner,description,isPrivate,url']
const GH_STDOUT_MAX = 512 * 1024
const GH_STDERR_MAX = 64 * 1024
const CLONE_STDERR_MAX = 64 * 1024
const ERROR_TEXT_MAX = 800
const GH_MESSAGES = {
  gh_missing: '未检测到 GitHub CLI（gh），可手动填写 Git 仓库地址。',
  gh_not_logged_in: 'GitHub CLI 尚未登录，请运行 gh auth login 后重试，或手动填写 Git 仓库地址。',
  gh_timeout: '读取 GitHub 仓库列表超时，请重试或手动填写 Git 仓库地址。',
  gh_failed: '无法读取 GitHub 仓库列表，请检查网络和 gh 登录状态后重试，或手动填写 Git 仓库地址。',
  gh_bad_response: 'GitHub 返回了无法识别的仓库列表，请重试或手动填写 Git 仓库地址。',
  gh_output_limit: 'GitHub 仓库列表响应过大，请重试或手动填写 Git 仓库地址。',
}

export function defaultReposDir(env = process.env, home = env.HOME || homedir()) {
  const base =
    env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME)
      ? env.XDG_DATA_HOME
      : join(home, '.local/share')
  return join(base, 'peri-nsh', 'repos')
}

export function gitWorkspaceDir(reposDir, cwd) {
  return join(reposDir, createHash('sha256').update(cwd).digest('hex'))
}

export function gitStateFile(reposDir, cwd) {
  return join(gitWorkspaceDir(reposDir, cwd), 'git-state.json')
}

function filteredEnv(env) {
  const result = {}
  for (const [name, value] of Object.entries(env ?? {})) {
    if (typeof value !== 'string') continue
    if (/^(PERI_|PG)/.test(name) || name === 'DATABASE_URL') continue
    result[name] = value
  }
  return result
}

// Git needs HOME, PATH, SSH_AUTH_SOCK and the user's credential configuration,
// but never the bridge's own Mini/database credentials.
export function gitEnvironment(env = process.env) {
  return { ...filteredEnv(env), GIT_TERMINAL_PROMPT: '0' }
}

// gh keeps GH_TOKEN / GITHUB_TOKEN, which desktopEnvironment deliberately drops.
export function ghEnvironment(env = process.env) {
  return { ...filteredEnv(env), GH_PROMPT_DISABLED: '1' }
}

export function redactGitText(value, url = '') {
  if (typeof value !== 'string') return ''
  let text = value
  if (url) text = text.split(url).join(url.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/i, '$1'))
  text = text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
  text = text.replace(/\/\/[^/\s@]+@/g, '//[redacted]@')
  text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}\b/g, '[redacted]')
  text = text.replace(/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, '[redacted]')
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
  text = text.replace(/\b(token|password|passwd|pwd|secret)\s*[=:]\s*\S+/gi, '$1=[redacted]')
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
  text = text.replace(/\s+/g, ' ').trim()
  return text.slice(0, 500)
}

function isAuthFailure(text) {
  return /authentication failed|permission denied|could not read username|terminal prompts disabled|http basic: access denied|repository not found|unauthori[sz]ed|401|403/i.test(text)
}

function isNotLoggedIn(text) {
  return /gh auth login|not logged in|authentication required|no oauth token|http 401|401 unauthorized|bad credentials|token.*invalid|login required/i.test(text)
}

// Runs one executable with a fixed argument vector and no shell. Output is
// bounded, timeouts and aborts terminate the child, and spawn failures resolve
// as data instead of throwing.
export function runProcess(file, args, options = {}) {
  const {
    cwd,
    env,
    timeoutMs = 30_000,
    maxStdout = 1024 * 1024,
    maxStderr = 64 * 1024,
    killOnOverflow = false,
    signal,
  } = options
  const empty = (extra = {}) => ({
    code: null,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false,
    aborted: false,
    overflow: false,
    ...extra,
  })
  if (signal?.aborted) return Promise.resolve(empty({ aborted: true }))
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(file, args, {
        cwd,
        env,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      resolve(empty({ error }))
      return
    }
    const out = []
    const err = []
    let outBytes = 0
    let errBytes = 0
    let outTruncated = false
    let overflow = false
    let timedOut = false
    let aborted = false
    let settled = false
    let spawnError = null
    let killTimer
    let terminated = false

    const terminate = () => {
      if (terminated || !child || child.exitCode !== null || child.signalCode) return
      terminated = true
      try {
        child.kill('SIGTERM')
      } catch {
        // The process already went away.
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Already gone.
        }
      }, 500)
      killTimer.unref?.()
    }
    const timeout = setTimeout(() => {
      if (settled) return
      timedOut = true
      terminate()
    }, timeoutMs)
    timeout.unref?.()
    const onAbort = () => {
      if (settled) return
      aborted = true
      terminate()
    }
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const cleanup = () => {
      clearTimeout(timeout)
      if (killTimer) clearTimeout(killTimer)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (code, exitSignal) => {
      if (settled) return
      settled = true
      cleanup()
      resolve({
        code,
        signal: exitSignal,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        timedOut,
        aborted,
        overflow,
        error: spawnError,
      })
    }
    child.stdout?.on('data', (chunk) => {
      if (outBytes >= maxStdout) {
        outTruncated = true
        overflow = true
        if (killOnOverflow) terminate()
        return
      }
      const remaining = maxStdout - outBytes
      const part = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
      out.push(part)
      outBytes += part.length
      if (chunk.length > remaining) {
        outTruncated = true
        overflow = true
        if (killOnOverflow) terminate()
      }
    })
    child.stderr?.on('data', (chunk) => {
      if (errBytes >= maxStderr) return
      const remaining = maxStderr - errBytes
      const part = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
      err.push(part)
      errBytes += part.length
    })
    child.once('error', (error) => {
      spawnError = error
      finish(null, null)
    })
    child.once('close', (code, exitSignal) => finish(code, exitSignal))
  })
}

export async function findExecutable(name, env = process.env) {
  const names = process.platform === 'win32' ? [name + '.exe'] : [name]
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue
    for (const candidate of names) {
      const file = join(dir, candidate)
      try {
        const info = await stat(file)
        if (!info.isFile()) continue
        await access(file, constants.X_OK)
        return file
      } catch {
        // Try the next PATH entry.
      }
    }
  }
  return null
}

function parseOriginUrl(config) {
  let section = ''
  for (const line of config.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue
    if (trimmed.startsWith('[')) {
      section = trimmed
      continue
    }
    if (!/^\[remote\s+"origin"\]$/i.test(section)) continue
    const match = /^url\s*=\s*(.*)$/i.exec(trimmed)
    if (!match) continue
    let value = match[1].trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    return value
  }
  return null
}

async function readOriginUrl(config) {
  let text
  try {
    text = await readFile(config, 'utf8')
  } catch {
    return null
  }
  if (text.length > 2 * 1024 * 1024) return null
  return parseOriginUrl(text)
}

async function isRepoDirectory(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false
  try {
    const info = await lstat(path)
    if (info.isSymbolicLink() || !info.isDirectory()) return false
    const git = await lstat(join(path, '.git'))
    if (git.isSymbolicLink()) return false
    return git.isDirectory() || git.isFile()
  } catch {
    return false
  }
}

async function matchingRepo(path, url) {
  if (!(await isRepoDirectory(path))) return false
  const remote = await readOriginUrl(join(path, '.git', 'config'))
  return !!remote && sameGitUrl(remote, url)
}

async function lstatOrNull(path) {
  try {
    return await lstat(path)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw error
  }
}

function parseGithubRepos(text) {
  if (typeof text !== 'string' || text.length > GH_STDOUT_MAX) return null
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!Array.isArray(raw) || raw.length > GH_LIMIT) return null
  const repos = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null
    const { nameWithOwner, description, isPrivate, url } = item
    const nameParts = typeof nameWithOwner === 'string' ? nameWithOwner.split('/') : []
    const validName =
      nameParts.length === 2 &&
      nameWithOwner.length <= 200 &&
      nameParts.every((part) => /^[A-Za-z0-9_.-]+$/.test(part) && part !== '.' && part !== '..')
    if (
      !validName ||
      typeof isPrivate !== 'boolean' ||
      (typeof description !== 'string' && description !== null) ||
      typeof url !== 'string'
    ) {
      return null
    }
    const normalized = normalizeGitUrl(url)
    if (!normalized || !normalized.startsWith('https://')) return null
    repos.push({
      nameWithOwner,
      description: (description ?? '').slice(0, 1000),
      isPrivate,
      url: normalized,
    })
  }
  return repos
}

export function createGitService({
  cwd,
  reposDir,
  env = process.env,
  runProcess: run = runProcess,
  findGh = (targetEnv) => findExecutable('gh', targetEnv),
  cloneTimeoutMs = DEFAULT_CLONE_TIMEOUT,
  ghTimeoutMs = DEFAULT_GH_TIMEOUT,
} = {}) {
  if (!cwd) throw new Error('Git 服务需要工作目录')
  if (!reposDir) throw new Error('Git 服务需要仓库根目录')
  const root = resolve(reposDir)
  const workspaceDir = gitWorkspaceDir(root, cwd)
  const stateFile = join(workspaceDir, 'git-state.json')
  const active = new Map()
  const abort = new AbortController()
  let records = {}
  let writing = Promise.resolve()
  let initPromise
  let closing = false

  function stateOf(projectId) {
    const record = records[projectId]
    return record ? { projectId, ...record } : undefined
  }

  function writeState(projectId, state) {
    const record = { status: state.status }
    if (typeof state.path === 'string' && state.path) record.path = state.path
    if (typeof state.error === 'string' && state.error) {
      record.error = state.error.slice(0, ERROR_TEXT_MAX)
    }
    if (typeof state.code === 'string' && state.code) record.code = state.code.slice(0, 64)
    if (typeof state.url === 'string') {
      const normalized = normalizeGitUrl(state.url)
      if (normalized) record.url = normalized
    }
    record.updatedAt = Number.isFinite(state.updatedAt) ? state.updatedAt : Date.now()
    records[projectId] = record
    return record
  }

  function markFailed(projectId, url, code, error) {
    return writeState(projectId, { status: 'failed', url, code, error })
  }

  function persist() {
    const body =
      JSON.stringify({ version: STATE_VERSION, projects: { ...records } }, null, 2) + '\n'
    const runWrite = writing.then(() => writeAtomic(stateFile, body))
    writing = runWrite.catch(() => {})
    return runWrite
  }

  async function failNow(projectId, url, code, error) {
    markFailed(projectId, url, code, error)
    await persist().catch(() => {})
    return stateOf(projectId)
  }

  function readStoredState(id, value) {
    if (!PROJECT_ID.test(id) || !value || typeof value !== 'object' || Array.isArray(value)) {
      return null
    }
    if (!['queued', 'cloning', 'ready', 'failed'].includes(value.status)) return null
    const state = { status: value.status }
    if (typeof value.path === 'string' && isAbsolute(value.path)) state.path = value.path
    if (typeof value.error === 'string' && value.error) state.error = value.error.slice(0, ERROR_TEXT_MAX)
    if (typeof value.code === 'string' && value.code) state.code = value.code.slice(0, 64)
    if (typeof value.url === 'string') {
      const normalized = normalizeGitUrl(value.url)
      if (normalized) state.url = normalized
    }
    state.updatedAt = Number.isFinite(value.updatedAt) && value.updatedAt >= 0 ? value.updatedAt : 0
    return state
  }

  async function load() {
    let raw
    try {
      raw = await readFile(stateFile, 'utf8')
    } catch {
      records = {}
      return
    }
    let data
    try {
      data = JSON.parse(raw)
    } catch {
      records = {}
      return
    }
    if (
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      data.version !== STATE_VERSION ||
      !data.projects ||
      typeof data.projects !== 'object' ||
      Array.isArray(data.projects)
    ) {
      records = {}
      return
    }
    const next = {}
    for (const [id, value] of Object.entries(data.projects)) {
      const state = readStoredState(id, value)
      if (state) next[id] = state
    }
    records = next
    let changed = false
    for (const [id, state] of Object.entries(records)) {
      if (state.status === 'queued' || state.status === 'cloning') {
        records[id] = {
          status: 'failed',
          ...(state.url ? { url: state.url } : {}),
          code: 'clone_interrupted',
          error: '克隆被中断，请重试。',
          updatedAt: Date.now(),
        }
        changed = true
      } else if (state.status === 'ready' && !(await isRepoDirectory(state.path))) {
        records[id] = {
          status: 'failed',
          ...(state.url ? { url: state.url } : {}),
          code: 'clone_missing',
          error: '本地仓库目录已丢失，请重试克隆。',
          updatedAt: Date.now(),
        }
        changed = true
      }
    }
    if (changed) await persist().catch(() => {})
  }

  function init() {
    if (!initPromise) initPromise = load().catch(() => { records = {} })
    return initPromise
  }

  async function status(projectIds) {
    await init()
    const ids = Array.isArray(projectIds)
      ? [...new Set(projectIds)]
      : Object.keys(records)
    let changed = false
    for (const id of ids) {
      if (!PROJECT_ID.test(id)) continue
      const record = records[id]
      if (!record || record.status !== 'ready') continue
      if (!(await isRepoDirectory(record.path))) {
        writeState(id, {
          status: 'failed',
          ...(record.url ? { url: record.url } : {}),
          code: 'clone_missing',
          error: '本地仓库目录已丢失，请重试克隆。',
        })
        changed = true
      }
    }
    if (changed) await persist().catch(() => {})
    const states = {}
    for (const id of ids) {
      if (!PROJECT_ID.test(id)) continue
      const record = stateOf(id)
      if (record) states[id] = record
    }
    return { states }
  }

  async function runClone(projectId, url, finalDir, projectDir) {
    if (closing) {
      markFailed(projectId, url, 'clone_interrupted', '克隆被中断，请重试。')
      return
    }
    writeState(projectId, { status: 'cloning', url })
    await persist().catch(() => {})
    let tempDir
    let moved = false
    try {
      tempDir = join(projectDir, '.clone-' + randomBytes(8).toString('hex'))
      try {
        await mkdir(tempDir, { mode: 0o700 })
      } catch {
        markFailed(projectId, url, 'clone_target_unavailable', '无法准备克隆目录，请检查目录权限后重试。')
        return
      }
      const result = await run('git', ['clone', '--', url, tempDir], {
        cwd: projectDir,
        env: gitEnvironment(env),
        timeoutMs: cloneTimeoutMs,
        maxStdout: 64 * 1024,
        maxStderr: CLONE_STDERR_MAX,
        signal: abort.signal,
      })
      if (closing || abort.signal.aborted || result.aborted) {
        markFailed(projectId, url, 'clone_interrupted', '克隆被中断，请重试。')
        return
      }
      if (result.timedOut) {
        markFailed(projectId, url, 'clone_timeout', '克隆超时，请检查网络后重试。')
        return
      }
      if (result.error) {
        if (result.error.code === 'ENOENT') {
          markFailed(projectId, url, 'clone_missing_git', '未找到 git 命令，请先安装 Git 后重试。')
        } else {
          markFailed(projectId, url, 'clone_failed', '无法启动 git clone，请检查 Git 安装后重试。')
        }
        return
      }
      if (result.code !== 0) {
        const detail = redactGitText(result.stderr, url)
        if (isAuthFailure(detail)) {
          markFailed(
            projectId,
            url,
            'clone_auth_failed',
            'Git 认证失败，请检查本机 Git 凭据或 SSH 密钥后重试。' +
              (detail ? '（' + detail + '）' : ''),
          )
        } else {
          markFailed(
            projectId,
            url,
            'clone_failed',
            detail ? '克隆失败：' + detail : '克隆失败，请检查仓库地址和网络后重试。',
          )
        }
        return
      }
      const info = await lstatOrNull(tempDir)
      if (!info || info.isSymbolicLink() || !info.isDirectory()) {
        markFailed(projectId, url, 'clone_failed', '克隆完成但未生成有效的目录，请重试。')
        return
      }
      const existing = await lstatOrNull(finalDir)
      if (existing) {
        markFailed(projectId, url, 'clone_conflict', '目标目录已存在，未覆盖现有文件。')
        return
      }
      try {
        await rename(tempDir, finalDir)
        moved = true
      } catch (error) {
        if (['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error?.code)) {
          markFailed(projectId, url, 'clone_conflict', '目标目录已存在，未覆盖现有文件。')
        } else {
          markFailed(projectId, url, 'clone_failed', '无法移动到目标目录，请检查目录权限后重试。')
        }
        return
      }
      writeState(projectId, { status: 'ready', path: finalDir, url })
    } catch {
      if (closing || abort.signal.aborted) {
        markFailed(projectId, url, 'clone_interrupted', '克隆被中断，请重试。')
      } else {
        markFailed(projectId, url, 'clone_failed', '克隆失败，请检查仓库地址和网络后重试。')
      }
    } finally {
      if (!moved && tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
      await persist().catch(() => {})
    }
  }

  async function clone(projectId, url) {
    if (typeof projectId !== 'string' || !PROJECT_ID.test(projectId)) {
      throw new HttpError(400, '请检查 projectId', 'invalid_input')
    }
    const problem = gitUrlProblem(url)
    if (problem) throw new HttpError(400, problem, 'invalid_input')
    const normalized = normalizeGitUrl(url)
    const repoName = gitRepoName(normalized)
    if (!normalized || !repoName || !REPO_NAME.test(repoName) || repoName === '.' || repoName === '..') {
      throw new HttpError(400, 'Git 仓库地址无法生成安全的本地目录名', 'invalid_input')
    }
    await init()
    if (active.has(projectId)) return stateOf(projectId)
    const projectDir = join(workspaceDir, projectId)
    const finalDir = join(projectDir, repoName)

    const existingProject = await lstatOrNull(projectDir).catch(() => null)
    if (existingProject) {
      if (existingProject.isSymbolicLink() || !existingProject.isDirectory()) {
        return failNow(projectId, normalized, 'clone_conflict', '目标目录不可用，未覆盖现有文件。')
      }
    } else {
      try {
        await mkdir(projectDir, { recursive: true, mode: 0o700 })
        const created = await lstat(projectDir)
        if (created.isSymbolicLink() || !created.isDirectory()) {
          return failNow(projectId, normalized, 'clone_conflict', '目标目录不可用，未覆盖现有文件。')
        }
      } catch {
        return failNow(projectId, normalized, 'clone_target_unavailable', '无法准备克隆目录，请检查目录权限后重试。')
      }
    }

    const existing = await lstatOrNull(finalDir).catch(() => null)
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        return failNow(projectId, normalized, 'clone_conflict', '目标目录已存在且不是可用的仓库，未覆盖现有文件。')
      }
      if (await matchingRepo(finalDir, normalized)) {
        if (!closing) {
          writeState(projectId, { status: 'ready', path: finalDir, url: normalized })
          await persist().catch(() => {})
        }
        return stateOf(projectId)
      }
      return failNow(projectId, normalized, 'clone_conflict', '目标目录已存在且不是同一仓库，未覆盖现有文件。')
    }

    writeState(projectId, { status: 'queued', url: normalized })
    try {
      await persist()
    } catch {
      markFailed(projectId, normalized, 'clone_target_unavailable', '无法保存克隆状态，请检查数据目录权限后重试。')
      return stateOf(projectId)
    }
    const queued = stateOf(projectId)
    let task
    task = Promise.resolve()
      .then(() => runClone(projectId, normalized, finalDir, projectDir))
      .catch(() => {
        markFailed(projectId, normalized, 'clone_failed', '克隆失败，请检查仓库地址和网络后重试。')
        return persist().catch(() => {})
      })
      .finally(() => {
        if (active.get(projectId) === task) active.delete(projectId)
      })
    active.set(projectId, task)
    return queued
  }

  async function githubRepos() {
    let executable
    try {
      executable = await findGh(env)
    } catch {
      executable = null
    }
    const unavailable = (reason) => ({
      status: 'unavailable',
      reason,
      message: GH_MESSAGES[reason] ?? GH_MESSAGES.gh_failed,
    })
    if (!executable) return unavailable('gh_missing')
    let result
    try {
      result = await run(executable, GH_ARGS, {
        env: ghEnvironment(env),
        timeoutMs: ghTimeoutMs,
        maxStdout: GH_STDOUT_MAX,
        maxStderr: GH_STDERR_MAX,
        killOnOverflow: true,
        signal: abort.signal,
      })
    } catch {
      return unavailable('gh_failed')
    }
    if (result.timedOut) return unavailable('gh_timeout')
    if (result.overflow) return unavailable('gh_output_limit')
    if (result.aborted) return unavailable('gh_failed')
    if (result.error) return unavailable(result.error.code === 'ENOENT' ? 'gh_missing' : 'gh_failed')
    if (result.code !== 0) {
      return unavailable(isNotLoggedIn(result.stderr) ? 'gh_not_logged_in' : 'gh_failed')
    }
    const repos = parseGithubRepos(result.stdout)
    if (!repos) return unavailable('gh_bad_response')
    return { status: 'ready', repos }
  }

  async function close() {
    closing = true
    abort.abort()
    const tasks = [...active.values()]
    if (tasks.length) {
      await Promise.race([
        Promise.allSettled(tasks),
        new Promise((resolve) => {
          setTimeout(resolve, 1000)
        }),
      ])
      for (const projectId of [...active.keys()]) {
        markFailed(projectId, records[projectId]?.url, 'clone_interrupted', '克隆被中断，请重试。')
      }
      await persist().catch(() => {})
    }
    await writing.catch(() => {})
  }

  return { init, clone, status, githubRepos, close, workspaceDir, stateFile }
}
