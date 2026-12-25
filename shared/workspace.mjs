// Shared workspace validation and whitelist cleaning. The web client and the
// bridge must accept and reject exactly the same records.
import { gitUrlProblem, normalizeGitUrl } from './git-url.mjs'

export const WORKSPACE_VERSION = 2
export const MEMBER_NAME_MAX = 40
export const MEMBER_ROLE_MAX = 500
export const SOURCE_LIMIT_BYTES = 3 * 1024 * 1024
export const WORKSPACE_LIMIT_BYTES = 8 * 1024 * 1024

const text = (value) => typeof value === 'string'
const strings = (value) => Array.isArray(value) && value.every(text)
const defined = (value) => text(value) && !!value.trim()
const optionalText = (value) => value === undefined || text(value)
const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value)

function validDraft(d) {
  if (!object(d)) return false
  const retry = d.unconfirmed
  return (
    text(d.text) &&
    strings(d.sources) &&
    optionalText(d.model) &&
    (retry === undefined ||
      (object(retry) &&
        text(retry.turnId) &&
        /^[a-zA-Z0-9_-]{1,128}$/.test(retry.turnId) &&
        text(retry.digest) &&
        /^[a-f0-9]{64}$/.test(retry.digest)))
  )
}

function cleanDraft(d) {
  const retry = d.unconfirmed
  return {
    text: d.text,
    sources: [...d.sources],
    ...(text(d.model) ? { model: d.model } : {}),
    ...(retry && { unconfirmed: { turnId: retry.turnId, digest: retry.digest } }),
  }
}

function validGit(git) {
  return object(git) && text(git.url) && !gitUrlProblem(git.url)
}

function validProject(p) {
  return (
    defined(p?.id) &&
    defined(p?.title) &&
    text(p.instructions) &&
    (p.git === undefined || validGit(p.git))
  )
}

function validSource(s) {
  return (
    defined(s?.id) &&
    defined(s.title) &&
    text(s.project) &&
    text(s.body) &&
    ['link', 'note', 'file'].includes(s.kind)
  )
}

function validDrafts(drafts) {
  return object(drafts) && Object.values(drafts).every(validDraft)
}

function validMember(member) {
  return (
    object(member) &&
    defined(member.name) && member.name.length <= MEMBER_NAME_MAX && !/[\u0000-\u001f\u007f]/.test(member.name) &&
    text(member.role) && member.role.length <= MEMBER_ROLE_MAX &&
    (member.lead === undefined || typeof member.lead === 'boolean')
  )
}

function validSessions(sessions) {
  if (!object(sessions)) return false
  let hasChief = false
  for (const [id, link] of Object.entries(sessions)) {
    if (!defined(id) || !object(link) || !text(link.project)) return false
    if (link.archived !== undefined && typeof link.archived !== 'boolean') return false
    if (link.chief !== undefined) {
      // Unlinked sessions also have an empty project. Only an explicit marker
      // identifies the sole workspace-wide chief.
      if (link.chief !== true || hasChief || link.project || link.archived !== undefined || link.member !== undefined) return false
      hasChief = true
    }
    if (link.member !== undefined && (!defined(link.project) || !validMember(link.member))) return false
  }
  return true
}

const taskStates = new Set(['pending', 'active', 'completed', 'cancelled', 'failed', 'unknown'])
const sessionId = (id) => defined(id) && id.length <= 512 && !/[\u0000-\u001f]/.test(id)
const turnId = (id) => text(id) && /^(?:turn_input_)?[a-zA-Z0-9_-]{1,128}$/.test(id)

// Session discovery is paginated and links can outlive removed members. Never
// infer ownership or reconstruct a message from a task's routing metadata.
function cleanTasks(tasks) {
  if (!Array.isArray(tasks)) throw Error('任务列表无法识别')
  const seen = new Set()
  const result = []
  for (const task of tasks) {
    if (!object(task)) throw Error('任务记录无法识别')
    const { from, to, quest, turn, created, status } = task
    if (
      !sessionId(from) || !sessionId(to) || from === to ||
      !turnId(quest) || !turnId(turn) || seen.has(turn) ||
      !Number.isSafeInteger(created) || created < 0 || !taskStates.has(status)
    ) throw Error('任务记录无法识别')
    seen.add(turn)
    result.push({ from, to, quest, turn, created, status })
  }
  return result
}

function requireUnique(rows, message) {
  if (new Set(rows.map((row) => row.id)).size !== rows.length) throw Error(message)
}

export function checkSources(next) {
  if (new TextEncoder().encode(JSON.stringify(next)).length > SOURCE_LIMIT_BYTES) {
    throw Error('本地资料超过 3 MiB，请先清理不再使用的资料')
  }
}

// Every field not named here is presentation or history from an older record.
export function cleanWorkspace(w) {
  if (
    !object(w) ||
    w.version !== WORKSPACE_VERSION ||
    !Array.isArray(w.projects) ||
    !Array.isArray(w.sources) ||
    !validDrafts(w.drafts) ||
    (w.queued !== undefined && !validDrafts(w.queued)) ||
    !text(w.project) ||
    !defined(w.profile) ||
    !validSessions(w.sessions) ||
    w.projects.some((p) => !validProject(p)) ||
    w.sources.some((s) => !validSource(s))
  ) {
    throw Error('本地工作区记录无法识别，已保留原数据')
  }
  requireUnique(w.projects, '本地工作区存在重复记录')
  requireUnique(w.sources, '本地工作区存在重复记录')
  if (w.project && !w.projects.some((p) => p.id === w.project)) {
    throw Error('上次使用的项目不存在')
  }
  const cleaned = {
    version: WORKSPACE_VERSION,
    projects: w.projects.map((p) => ({
      id: p.id,
      title: p.title,
      instructions: p.instructions,
      ...(p.git !== undefined ? { git: { url: normalizeGitUrl(p.git.url) } } : {}),
    })),
    sources: w.sources.map((s) => ({
      id: s.id,
      project: s.project,
      title: s.title,
      kind: s.kind,
      body: s.body,
      ...(text(s.mime) ? { mime: s.mime } : {}),
    })),
    drafts: Object.fromEntries(Object.entries(w.drafts).map(([key, d]) => [key, cleanDraft(d)])),
    ...(w.queued && Object.keys(w.queued).length
      ? {
          queued: Object.fromEntries(
            Object.entries(w.queued).map(([key, d]) => [key, cleanDraft(d)]),
          ),
        }
      : {}),
    project: w.project,
    profile: w.profile,
    ...(['robin', 'cat', 'olive', 'sail', 'initial'].includes(w.avatar) ? { avatar: w.avatar } : {}),
    sessions: Object.fromEntries(
      Object.entries(w.sessions).map(([id, s]) => [
        id,
        {
          project: s.project,
          ...(s.chief && { chief: true }),
          ...(s.member && {
            member: {
              name: s.member.name,
              role: s.member.role,
              ...(s.member.lead !== undefined && { lead: s.member.lead }),
            },
          }),
          ...(typeof s.archived === 'boolean' ? { archived: s.archived } : {}),
          ...(Number.isSafeInteger(s.position) && s.position >= 0 ? { position: s.position } : {}),
        },
      ]),
    ),
    ...(w.tasks !== undefined && { tasks: cleanTasks(w.tasks) }),
    ...(text(w.lastProject) ? { lastProject: w.lastProject } : {}),
    ...(typeof w.collapsed === 'boolean' ? { collapsed: w.collapsed } : {}),
    ...(Number.isInteger(w.sidebarWidth) && w.sidebarWidth >= 224 && w.sidebarWidth <= 440
      ? { sidebarWidth: w.sidebarWidth }
      : {}),
  }
  checkSources(cleaned.sources)
  if (new TextEncoder().encode(JSON.stringify(cleaned)).length > WORKSPACE_LIMIT_BYTES) {
    throw Error('工作区数据超过 8 MiB，请先清理不再使用的草稿或资料')
  }
  return cleaned
}

export function parseWorkspace(raw) {
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    throw Error('本地工作区记录无法识别，已保留原数据')
  }
  return cleanWorkspace(value)
}

export function snapshotWorkspace(w) {
  return JSON.stringify(cleanWorkspace(w))
}
