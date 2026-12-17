import { createHash, randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { HttpError } from './errors.mjs'
import { withDirectoryLock, writeAtomic } from './file-store.mjs'

// Only the dot session id per working directory is stored here. Conversation
// text, tool output and titles stay in Peri, never in this file.
const VERSION = 1
const MAX_ID = 512
const WRITE_WAIT = 3000
const CREATE_WAIT = 27_000

export function defaultConfigFile(env = process.env, home = homedir()) {
  const base =
    env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : join(home, '.config')
  return join(base, 'peri-nsh', 'workspaces.json')
}

function configError(file, reason) {
  return new HttpError(500, 'dot 配置文件不可用，未做任何修改：' + file + '（' + reason + '）')
}

function empty() {
  return { version: VERSION, workspaces: {} }
}

function validate(data, file) {
  const broken = (reason) => {
    throw configError(file, reason)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) broken('顶层应为对象')
  if (data.version !== VERSION) broken('version 应为 ' + VERSION)
  const workspaces = data.workspaces
  if (!workspaces || typeof workspaces !== 'object' || Array.isArray(workspaces)) broken('workspaces 应为对象')
  for (const [cwd, entry] of Object.entries(workspaces)) {
    if (!cwd || !entry || typeof entry !== 'object' || Array.isArray(entry)) broken('workspace 条目应为对象')
    if (
      typeof entry.dotSessionId !== 'string' ||
      !entry.dotSessionId.trim() ||
      entry.dotSessionId.length > MAX_ID
    ) {
      broken('dotSessionId 应为非空字符串')
    }
  }
  return data
}

export async function readConfig(file) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return empty()
    throw configError(file, error.message)
  }
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw configError(file, '不是有效的 JSON')
  }
  return validate(data, file)
}

function withLock(file, lock, wait, task) {
  return withDirectoryLock(file, lock, wait, task, {
    label: 'dot',
    onError: (error) => configError(file, error.message),
  })
}

export async function saveDotSession(file, cwd, sessionId) {
  // Different workspaces can prepare concurrently. Serialize only the final
  // read-merge-write across the whole file.
  await withLock(file, file + '.write', WRITE_WAIT, async () => {
    const data = await readConfig(file)
    data.workspaces[cwd] = { ...data.workspaces[cwd], dotSessionId: sessionId }
    await writeAtomic(file, JSON.stringify(data, null, 2) + '\n')
  })
}

// Save the creation identity before contacting Mini. A second bridge can
// finish publishing the same session after a crash or a failed pointer write.
async function pendingCreation(file) {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'))
    if (typeof data?.previous !== 'string' || typeof data.creationId !== 'string' ||
        !/^\d{13}-[0-9a-f-]{36}$/.test(data.creationId)) throw new Error('dot 创建记录无效')
    return data
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw configError(file, error.message)
  }
}

export function createDot({ cwd, transport, file }) {
  const lock = file + '.create-' + createHash('sha256').update(cwd).digest('hex')
  const pending = lock + '.json'
  let task, created
  async function saved() {
    return (await readConfig(file)).workspaces[cwd]?.dotSessionId ?? ''
  }

  async function reuse(id) {
    if (!id) return
    try {
      const prepared = await transport.prepare(id)
      return { sessionId: prepared.sessionId, recovered: false }
    } catch (error) {
      if (error?.code !== 'PERI_SCOPE') throw error
    }
  }

  async function resolve() {
    const previous = await saved()
    const existing = await reuse(previous)
    if (existing) return existing
    return withLock(file, lock, CREATE_WAIT, async () => {
      const current = await saved()
      if (current !== previous) {
        const winner = await reuse(current)
        if (winner) return winner
      }
      let record = await pendingCreation(pending)
      if (record?.previous !== current) {
        record = { previous: current, creationId: Date.now() + '-' + randomUUID() }
        await writeAtomic(pending, JSON.stringify(record, null, 2) + '\n')
      }
      const { creationId } = record
      if (created?.creationId !== creationId) {
        const result = await transport.prepare(undefined, undefined, undefined, { creationId })
        created = { creationId, sessionId: result.sessionId }
      }
      const { sessionId } = created
      try {
        await saveDotSession(file, cwd, sessionId)
      } catch (error) {
        throw new HttpError(
          500,
          'dot 会话已创建，但配置未保存：' + file + '（' + error.message + '）',
        )
      }
      created = undefined
      await rm(pending, { force: true })
      return { sessionId, recovered: Boolean(current) }
    })
  }

  return {
    async mapping() {
      // A list can already contain a newly created dot while its pointer is
      // still being committed by a different bridge.
      try {
        const record = await pendingCreation(pending)
        const dotSessionId = await saved()
        if (record?.previous !== dotSessionId) return { dotSessionId }
      } catch {
        // Keep the workbench usable. Opening dot reports the underlying error.
      }
      return { dotUnavailable: true, dotSessionId: '' }
    },
    get() {
      task ??= resolve().finally(() => {
        task = undefined
      })
      return task
    },
  }
}
