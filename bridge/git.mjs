import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { access, lstat, mkdir, readFile, realpath, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  gitProjectIdProblem, gitRepoName, gitUrlProblem, normalizeGitUrl, sameGitUrl,
} from '../shared/git-url.mjs'
import { HttpError } from './errors.mjs'
import { withDirectoryLock, writeAtomic } from './file-store.mjs'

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

function ghConfigFileExists(path) {
  try {
    return existsSync(path)
  } catch {
    return false
  }
}

// gh resolves its config from GH_CONFIG_DIR, then $XDG_CONFIG_HOME/gh, then
// $HOME/.config/gh. The bridge may isolate XDG_CONFIG_HOME for its own dot
// files, so fall back to the real per-user gh directory when the isolated XDG
// directory has no login config. Only paths are checked, never file contents.
function ghFallbackConfigDir(env) {
  if (typeof env.GH_CONFIG_DIR === 'string' && env.GH_CONFIG_DIR !== '') return null
  if (typeof env.XDG_CONFIG_HOME !== 'string' || env.XDG_CONFIG_HOME === '') return null
  if (
    isAbsolute(env.XDG_CONFIG_HOME)
    && ghConfigFileExists(join(env.XDG_CONFIG_HOME, 'gh', 'hosts.yml'))
  ) {
    return null
  }
  if (typeof env.HOME !== 'string' || !isAbsolute(env.HOME)) return null
  const homeConfig = join(env.HOME, '.config', 'gh')
  return ghConfigFileExists(join(homeConfig, 'hosts.yml')) ? homeConfig : null
}

// gh keeps GH_TOKEN / GITHUB_TOKEN, which desktopEnvironment deliberately drops.
export function ghEnvironment(env = process.env) {
  const source = env ?? {}
  const result = { ...filteredEnv(source), GH_PROMPT_DISABLED: '1' }
  const configDir = ghFallbackConfigDir(source)
  if (configDir) result.GH_CONFIG_DIR = configDir
  return result
}

export function redactGitText(value, url = '') {
  if (typeof value !== 'string') return ''
  let text = value
  if (url) text = text.split(url).join(url.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/i, '$1'))
  text = text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
  text = text.replace(/\/\/[^/\s@]+@/g, '//[redacted]@')
  text = text.replace(/\b(authorization|proxy-authorization)\s*[:=]\s*[^\r\n]+/gi, '$1: [redacted]')
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
  text = text.replace(
    /("(?:[A-Za-z0-9_-]*(?:token|password|passwd|pwd|secret|api[_-]?key))"\s*:\s*)"(?:[^"\\]|\\.)*"/gi,
    '$1"[redacted]"',
  )
  text = text.replace(
    /('(?:[A-Za-z0-9_-]*(?:token|password|passwd|pwd|secret|api[_-]?key))'\s*:\s*)'(?:[^'\\]|\\.)*'/gi,
    "$1'[redacted]'",
  )
  text = text.replace(
    /\b([A-Za-z0-9_]*(?:token|password|passwd|pwd|secret|api[_-]?key))\s*([=:])\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi,
    '$1$2[redacted]',
  )
  text = text.replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}\b/g, '[redacted]')
  text = text.replace(/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, '[redacted]')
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
// bounded, timeouts and aborts terminate the whole child process tree, and
// spawn failures resolve as data instead of throwing.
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
        detached: process.platform !== 'win32',
      })
    } catch (error) {
      resolve(empty({ error }))
      return
    }
    const out = []
    const err = []
    let outBytes = 0
    let errBytes = 0
    let overflow = false
    let timedOut = false
    let aborted = false
    let settled = false
    let spawnError = null
    let terminated = false
    let timeout
    let killTimer
    let settleTimer

    const signalTree = (sig) => {
      if (!child) return
      if (process.platform === 'win32') {
        try {
          child.kill(sig)
        } catch {
          // The process already went away.
        }
        return
      }
      if (child.pid && child.pid > 0 && child.pid !== process.pid) {
        try {
          process.kill(-child.pid, sig)
          return
        } catch {
          // Fall back to the direct child if the process group is gone.
        }
      }
      try {
        child.kill(sig)
      } catch {
        // Already gone.
      }
    }
    const taskkill = () => {
      if (process.platform !== 'win32' || !child?.pid) return
      try {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          shell: false,
          stdio: 'ignore',
          windowsHide: true,
        })
        killer.once('error', () => {})
      } catch {
        // Fall back to child.kill below.
      }
    }
    const cleanup = () => {
      clearTimeout(timeout)
      if (killTimer) clearTimeout(killTimer)
      if (settleTimer) clearTimeout(settleTimer)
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
    const terminate = () => {
      if (terminated || !child) return
      terminated = true
      if (process.platform === 'win32') taskkill()
      signalTree('SIGTERM')
      killTimer = setTimeout(() => {
        signalTree('SIGKILL')
        settleTimer = setTimeout(() => {
          if (settled) return
          try {
            child.stdout?.destroy()
          } catch {
            // Stream already closed.
          }
          try {
            child.stderr?.destroy()
          } catch {
            // Stream already closed.
          }
          try {
            child.unref?.()
          } catch {
            // Already gone.
          }
          finish(null, 'SIGKILL')
        }, 300)
      }, 200)
    }
    const onAbort = () => {
      if (settled) return
      aborted = true
      terminate()
    }
    timeout = setTimeout(() => {
      if (settled) return
      timedOut = true
      terminate()
    }, timeoutMs)
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    child.stdout?.on('data', (chunk) => {
      if (outBytes >= maxStdout) {
        overflow = true
        if (killOnOverflow) terminate()
        return
      }
      const remaining = maxStdout - outBytes
      const part = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
      out.push(part)
      outBytes += part.length
      if (chunk.length > remaining) {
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

function insideDir(base, target) {
  const rel = relative(base, target)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}

function makeRecords() {
  return Object.create(null)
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
  let records = makeRecords()
  let workspaceError = ''
  let writing = Promise.resolve()
  let initPromise
  let closing = false

  function stateOf(projectId) {
    if (!Object.prototype.hasOwnProperty.call(records, projectId)) return undefined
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

  function readStoredState(id, value) {
    if (gitProjectIdProblem(id)) return null
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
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

  function parseStored(raw) {
    let data
    try {
      data = JSON.parse(raw)
    } catch {
      return makeRecords()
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
      return makeRecords()
    }
    const next = makeRecords()
    for (const [id, value] of Object.entries(data.projects)) {
      const state = readStoredState(id, value)
      if (state) next[id] = state
    }
    return next
  }

  async function readDiskState() {
    try {
      return parseStored(await readFile(stateFile, 'utf8'))
    } catch {
      return makeRecords()
    }
  }

  async function workspaceProblem() {
    const rootInfo = await lstatOrNull(root)
    if (!rootInfo) return ''
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) return '仓库根目录不是可用的目录'
    const rootReal = await realpath(root)
    const wsInfo = await lstatOrNull(workspaceDir)
    if (!wsInfo) return ''
    if (wsInfo.isSymbolicLink() || !wsInfo.isDirectory()) return '工作区克隆目录不能是符号链接或文件'
    const wsReal = await realpath(workspaceDir)
    if (!insideDir(rootReal, wsReal)) return '工作区克隆目录指向仓库根目录之外'
    const stateInfo = await lstatOrNull(stateFile)
    if (stateInfo && (stateInfo.isSymbolicLink() || !stateInfo.isFile())) {
      return '克隆状态文件不能是符号链接或目录'
    }
    return ''
  }

  async function ensureWorkspace() {
    const problem = await workspaceProblem()
    if (problem) throw new HttpError(409, '克隆目录不安全：' + problem, 'git_target_unsafe')
    let rootInfo = await lstatOrNull(root)
    if (!rootInfo) {
      await mkdir(root, { recursive: true, mode: 0o700 })
      rootInfo = await lstat(root)
    }
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
      throw new HttpError(409, '克隆目录不安全：仓库根目录不能是符号链接或文件', 'git_target_unsafe')
    }
    const rootReal = await realpath(root)
    let wsInfo = await lstatOrNull(workspaceDir)
    if (!wsInfo) {
      try {
        await mkdir(workspaceDir, { mode: 0o700 })
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
      wsInfo = await lstat(workspaceDir)
    }
    if (wsInfo.isSymbolicLink() || !wsInfo.isDirectory()) {
      throw new HttpError(409, '克隆目录不安全：工作区目录不能是符号链接或文件', 'git_target_unsafe')
    }
    const wsReal = await realpath(workspaceDir)
    if (!insideDir(rootReal, wsReal)) {
      throw new HttpError(409, '克隆目录不安全：工作区目录指向仓库根目录之外', 'git_target_unsafe')
    }
    return { rootReal, wsReal }
  }

  function persist() {
    const runWrite = writing.then(async () => {
      await ensureWorkspace()
      return withDirectoryLock(
        stateFile,
        stateFile + '.write',
        3000,
        async () => {
          const disk = await readDiskState()
          const merged = makeRecords()
          for (const [id, state] of Object.entries(disk)) merged[id] = state
          for (const [id, state] of Object.entries(records)) {
            const existing = merged[id]
            if (!existing || (state.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) {
              merged[id] = state
            }
          }
          records = merged
          const body =
            JSON.stringify({ version: STATE_VERSION, projects: merged }, null, 2) + '\n'
          await writeAtomic(stateFile, body)
        },
        { label: 'git 状态' },
      )
    })
    writing = runWrite.catch(() => {})
    return runWrite
  }

  async function failNow(projectId, url, code, error) {
    markFailed(projectId, url, code, error)
    await persist().catch(() => {})
    return stateOf(projectId)
  }

  async function load() {
    records = makeRecords()
    workspaceError = await workspaceProblem()
    if (workspaceError) return
    let raw
    try {
      raw = await readFile(stateFile, 'utf8')
    } catch {
      return
    }
    records = parseStored(raw)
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
    if (!initPromise) initPromise = load().catch(() => { records = makeRecords() })
    return initPromise
  }

  async function status(projectIds) {
    await init()
    if (workspaceError) {
      throw new HttpError(409, '克隆目录不安全：' + workspaceError, 'git_target_unsafe')
    }
    // Report only after any queued state write has reached disk, so callers
    // never observe a terminal status while git-state.json still says cloning.
    await writing.catch(() => {})
    const disk = await readDiskState()
    for (const [id, state] of Object.entries(disk)) {
      const local = records[id]
      if (!local || (state.updatedAt ?? 0) > (local.updatedAt ?? 0)) records[id] = state
    }
    const ids = Array.isArray(projectIds)
      ? [...new Set(projectIds)]
      : Object.keys(records)
    let changed = false
    for (const id of ids) {
      if (gitProjectIdProblem(id)) continue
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
      if (gitProjectIdProblem(id)) continue
      const record = stateOf(id)
      if (record) states[id] = record
    }
    return { states }
  }

  async function runClone(projectId, url, finalDir, projectDir) {
    if (closing) {
      markFailed(projectId, url, 'clone_interrupted', '克隆被中断，请重试。')
      await persist().catch(() => {})
      return
    }
    writeState(projectId, { status: 'cloning', url })
    await persist().catch(() => {})
    const failure = (code, error) => ({ status: 'failed', code, error })
    let tempDir
    let moved = false
    let outcome
    try {
      tempDir = join(projectDir, '.clone-' + randomBytes(8).toString('hex'))
      try {
        await mkdir(tempDir, { mode: 0o700 })
      } catch {
        outcome = failure('clone_target_unavailable', '无法准备克隆目录，请检查目录权限后重试。')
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
        outcome = failure('clone_interrupted', '克隆被中断，请重试。')
        return
      }
      if (result.timedOut) {
        outcome = failure('clone_timeout', '克隆超时，请检查网络后重试。')
        return
      }
      if (result.error) {
        outcome = result.error.code === 'ENOENT'
          ? failure('clone_missing_git', '未找到 git 命令，请先安装 Git 后重试。')
          : failure('clone_failed', '无法启动 git clone，请检查 Git 安装后重试。')
        return
      }
      if (result.code !== 0) {
        const detail = redactGitText(result.stderr, url)
        outcome = isAuthFailure(detail)
          ? failure(
              'clone_auth_failed',
              'Git 认证失败，请检查本机 Git 凭据或 SSH 密钥后重试。' +
                (detail ? '（' + detail + '）' : ''),
            )
          : failure(
              'clone_failed',
              detail ? '克隆失败：' + detail : '克隆失败，请检查仓库地址和网络后重试。',
            )
        return
      }
      const info = await lstatOrNull(tempDir)
      if (!info || info.isSymbolicLink() || !info.isDirectory()) {
        outcome = failure('clone_failed', '克隆完成但未生成有效的目录，请重试。')
        return
      }
      // The target was checked just above. POSIX rename can still replace an
      // empty directory created in that narrow window; never delete the final
      // path ourselves, and treat a rename conflict as clone_conflict.
      const existing = await lstatOrNull(finalDir)
      if (existing) {
        outcome = failure('clone_conflict', '目标目录已存在，未覆盖现有文件。')
        return
      }
      try {
        await rename(tempDir, finalDir)
        moved = true
      } catch (error) {
        outcome = ['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error?.code)
          ? failure('clone_conflict', '目标目录已存在，未覆盖现有文件。')
          : failure('clone_failed', '无法移动到目标目录，请检查目录权限后重试。')
        return
      }
      outcome = { status: 'ready', path: finalDir }
    } catch {
      outcome = closing || abort.signal.aborted
        ? failure('clone_interrupted', '克隆被中断，请重试。')
        : failure('clone_failed', '克隆失败，请检查仓库地址和网络后重试。')
    } finally {
      if (!moved && tempDir) {
        await rm(tempDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }).catch(() => {})
      }
      if (!outcome) outcome = failure('clone_failed', '克隆失败，请检查仓库地址和网络后重试。')
      writeState(projectId, { ...outcome, url })
      await persist().catch(() => {})
    }
  }

  async function clone(projectId, url) {
    const projectProblem = gitProjectIdProblem(projectId)
    if (projectProblem) throw new HttpError(400, projectProblem, 'invalid_input')
    const problem = gitUrlProblem(url)
    if (problem) throw new HttpError(400, problem, 'invalid_input')
    const normalized = normalizeGitUrl(url)
    const repoName = gitRepoName(normalized)
    if (!normalized || !repoName || !REPO_NAME.test(repoName) || repoName === '.' || repoName === '..') {
      throw new HttpError(400, 'Git 仓库地址无法生成安全的本地目录名', 'invalid_input')
    }
    const running = active.get(projectId)
    if (running) {
      if (!sameGitUrl(running.url, normalized)) {
        const record = records[projectId]
        const finishing =
          running.task && record && (record.status === 'ready' || record.status === 'failed')
        if (!finishing) {
          throw new HttpError(409, '该项目正在克隆其他仓库，请等待结束后重试', 'clone_in_progress')
        }
        await running.task.catch(() => {})
        return await clone(projectId, url)
      }
      await init()
      await running.ready.promise
      if (running.error) throw running.error
      const current = stateOf(projectId)
      if (current) return current
      return { projectId, status: 'queued', url: normalized, updatedAt: Date.now() }
    }
    let resolveReady
    const token = {
      url: normalized,
      task: null,
      error: undefined,
      ready: new Promise((resolve) => {
        resolveReady = resolve
      }),
      resolveReady: () => resolveReady?.(),
    }
    // Reserve synchronously before any await so concurrent callers for the
    // same project observe this owner instead of starting a second clone.
    active.set(projectId, token)
    let handedOff = false
    try {
      await init()
      if (workspaceError) {
        throw new HttpError(409, '克隆目录不安全：' + workspaceError, 'git_target_unsafe')
      }
      if (closing) {
        return await failNow(projectId, normalized, 'clone_interrupted', '克隆被中断，请重试。')
      }
      try {
        await ensureWorkspace()
      } catch (error) {
        if (error instanceof HttpError) throw error
        throw new HttpError(409, '克隆目录不安全，请检查 --repos-dir', 'git_target_unsafe')
      }
      if (closing) {
        return await failNow(projectId, normalized, 'clone_interrupted', '克隆被中断，请重试。')
      }
      const projectDir = join(workspaceDir, projectId)
      const finalDir = join(projectDir, repoName)

      const existingProject = await lstatOrNull(projectDir).catch(() => null)
      if (existingProject) {
        if (existingProject.isSymbolicLink() || !existingProject.isDirectory()) {
          return await failNow(projectId, normalized, 'clone_conflict', '目标目录不可用，未覆盖现有文件。')
        }
      } else {
        try {
          await mkdir(projectDir, { recursive: true, mode: 0o700 })
          const created = await lstat(projectDir)
          if (created.isSymbolicLink() || !created.isDirectory()) {
            return await failNow(projectId, normalized, 'clone_conflict', '目标目录不可用，未覆盖现有文件。')
          }
        } catch {
          return await failNow(projectId, normalized, 'clone_target_unavailable', '无法准备克隆目录，请检查目录权限后重试。')
        }
      }

      const existing = await lstatOrNull(finalDir).catch(() => null)
      if (existing) {
        if (existing.isSymbolicLink() || !existing.isDirectory()) {
          return await failNow(projectId, normalized, 'clone_conflict', '目标目录已存在且不是可用的仓库，未覆盖现有文件。')
        }
        if (await matchingRepo(finalDir, normalized)) {
          if (!closing) {
            writeState(projectId, { status: 'ready', path: finalDir, url: normalized })
            await persist().catch(() => {})
          }
          return stateOf(projectId)
        }
        return await failNow(projectId, normalized, 'clone_conflict', '目标目录已存在且不是同一仓库，未覆盖现有文件。')
      }

      if (closing) {
        return await failNow(projectId, normalized, 'clone_interrupted', '克隆被中断，请重试。')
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
          if (active.get(projectId) === token) active.delete(projectId)
        })
      token.task = task
      handedOff = true
      return queued
    } catch (error) {
      token.error = error
      throw error
    } finally {
      token.resolveReady()
      if (!handedOff && active.get(projectId) === token) active.delete(projectId)
    }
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
    const entries = [...active.entries()]
    if (entries.length) {
      const tasks = entries.map(([, token]) => token.task).filter(Boolean)
      await Promise.race([
        tasks.length ? Promise.allSettled(tasks) : Promise.resolve(),
        new Promise((resolve) => {
          setTimeout(resolve, 1000)
        }),
      ])
      for (const [projectId, token] of entries) {
        if (active.get(projectId) === token) {
          markFailed(projectId, token.url, 'clone_interrupted', '克隆被中断，请重试。')
        }
      }
      await persist().catch(() => {})
    }
    await writing.catch(() => {})
  }

  return { init, clone, status, githubRepos, close, workspaceDir, stateFile }
}
