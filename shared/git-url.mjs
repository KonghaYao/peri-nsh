// Shared Git repository URL validation. The web client and the bridge must
// accept and normalize exactly the same URLs before saving or cloning.
export const GIT_URL_MAX = 2048

const CONTROL = /[\u0000-\u001f\u007f]/
const SPACE = /\s/
const HOST = /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*$/
const SEGMENT = /^[A-Za-z0-9._~-]{1,100}$/
const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/
const RESERVED_PROJECT_IDS = new Set(['__proto__', 'constructor', 'prototype'])

/** Shared projectId rule for Git clone/status requests and stored state keys. */
export function gitProjectIdProblem(value) {
  if (typeof value !== 'string' || !PROJECT_ID.test(value)) return '请检查 projectId'
  if (
    RESERVED_PROJECT_IDS.has(value) ||
    Object.prototype.hasOwnProperty.call(Object.prototype, value)
  ) {
    return '项目标识不能使用保留名称'
  }
  return ''
}

function pathSegments(path, { absolute = false } = {}) {
  if (!path || path.includes('\\')) return null
  let value = path.replace(/\/+$/, '')
  if (!value) return null
  if (absolute) {
    if (!value.startsWith('/')) return null
    value = value.slice(1)
  } else if (value.startsWith('/')) {
    return null
  }
  const parts = value.split('/')
  if (parts.length < 2) return null
  for (const part of parts) {
    if (!SEGMENT.test(part) || part === '.' || part === '..') return null
  }
  const last = parts[parts.length - 1]
  const name = last.endsWith('.git') ? last.slice(0, -4) : last
  if (!name || name === '.' || name === '..') return null
  return parts
}

function hostOk(host) {
  return !!host && HOST.test(host)
}

function stripGitSuffix(path) {
  return path.endsWith('.git') ? path.slice(0, -4) : path
}

export function gitUrlProblem(value) {
  if (typeof value !== 'string') return '请填写 Git 仓库地址'
  const raw = value.trim()
  if (!raw) return '请填写 Git 仓库地址'
  if (raw.length > GIT_URL_MAX) return 'Git 仓库地址不能超过 ' + GIT_URL_MAX + ' 个字符'
  if (raw.startsWith('-')) return 'Git 仓库地址不能以 - 开头'
  if (CONTROL.test(raw) || SPACE.test(raw) || raw.includes('\\')) {
    return 'Git 仓库地址不能包含空白、反斜杠或控制字符'
  }
  if (raw.includes('?') || raw.includes('#')) return 'Git 仓库地址不能包含查询参数或片段'
  if (raw.startsWith('git@') && !raw.includes('://')) {
    const match = /^git@([^:/]+):(.+)$/.exec(raw)
    if (!match || !hostOk(match[1].toLowerCase()) || !pathSegments(match[2])) {
      return '请检查 Git 仓库地址'
    }
    return ''
  }
  let url
  try {
    url = new URL(raw)
  } catch {
    return '请检查 Git 仓库地址'
  }
  if (url.protocol !== 'https:' && url.protocol !== 'ssh:') {
    return '仅支持 https://、ssh:// 或 git@ 形式的 Git 仓库地址'
  }
  if (url.search || url.hash) return 'Git 仓库地址不能包含查询参数或片段'
  if (url.password) return 'Git 仓库地址不能包含密码或访问令牌'
  if (url.protocol === 'https:') {
    if (url.username) return 'Git 仓库地址不能包含用户名或访问令牌'
  } else if (url.username !== 'git') {
    return 'SSH 地址请使用 git@ 用户'
  }
  if (!hostOk(url.hostname.toLowerCase())) return '请检查 Git 仓库地址的主机名'
  if (url.port && !/^\d{1,5}$/.test(url.port)) return '请检查 Git 仓库地址的端口'
  if (!pathSegments(url.pathname, { absolute: true })) return '请检查 Git 仓库地址的仓库路径'
  return ''
}

export function normalizeGitUrl(value) {
  if (gitUrlProblem(value)) return null
  const raw = value.trim()
  if (raw.startsWith('git@') && !raw.includes('://')) {
    const match = /^git@([^:/]+):(.+)$/.exec(raw)
    return 'git@' + match[1].toLowerCase() + ':' + match[2].replace(/\/+$/, '')
  }
  const url = new URL(raw)
  const host = url.hostname.toLowerCase()
  const port = url.port ? ':' + url.port : ''
  const path = url.pathname.replace(/\/+$/, '')
  if (url.protocol === 'https:') return 'https://' + host + port + path
  if (url.protocol === 'ssh:') return 'ssh://git@' + host + port + path
  return null
}

/** The single path segment used as the local clone directory name. */
export function gitRepoName(value) {
  const normalized = normalizeGitUrl(value)
  if (!normalized) return ''
  const path = normalized.startsWith('git@')
    ? normalized.slice(normalized.indexOf(':') + 1)
    : new URL(normalized).pathname
  const parts = path.split('/').filter(Boolean)
  const base = (parts[parts.length - 1] ?? '').replace(/\.git$/, '')
  if (!base || base === '.' || base === '..' || !SEGMENT.test(base)) return ''
  return base
}

function comparable(url) {
  if (url.startsWith('git@')) {
    const at = url.indexOf(':')
    return 'scp:' + url.slice(0, at).toLowerCase() + ':' + stripGitSuffix(url.slice(at + 1))
  }
  const parsed = new URL(url)
  const path = stripGitSuffix(parsed.pathname.replace(/\/+$/, ''))
  const port = parsed.port && !(parsed.protocol === 'ssh:' && parsed.port === '22')
    ? ':' + parsed.port
    : ''
  return parsed.protocol + '//' + (parsed.username ? parsed.username + '@' : '') +
    parsed.hostname.toLowerCase() + port + path
}

/** Whether two repository URLs identify the same remote (ignoring a .git suffix). */
export function sameGitUrl(a, b) {
  const left = normalizeGitUrl(a)
  const right = normalizeGitUrl(b)
  if (!left || !right) return false
  return comparable(left) === comparable(right)
}
