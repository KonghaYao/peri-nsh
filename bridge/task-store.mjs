import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { HttpError } from './errors.mjs'
import { withDirectoryLock, writeAtomic } from './file-store.mjs'

const VERSION = 1
const MAX_TEXT = 1024 * 1024
const MAX_FILE = 32 * MAX_TEXT
const STATES = new Set(['queued', 'submitting', 'active', 'waiting', 'completed', 'failed', 'cancelled', 'unknown'])
const RETURNS = new Set([...STATES, 'unread', 'read'])
const TURN = /^turn_input_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const validId = (id) => typeof id === 'string' && id.trim() && id.length <= 512 && !/[\u0000-\u001f]/.test(id)
const validTurn = (turn) => typeof turn === 'string' && TURN.test(turn)

function validText(value, state) {
  const required = state === 'queued' || state === 'submitting'
  if (value === undefined) return !required
  return typeof value === 'string' && Buffer.byteLength(value) <= MAX_TEXT && (!required || value.trim())
}

// Keep scheduling metadata extensible, but reject the entire log if any
// dispatch identity or pending payload is ambiguous. Never silently skip a row.
function valid(record) {
  if (record?.version !== VERSION || !Array.isArray(record.tasks)) return false
  const ids = new Set()
  for (const row of record.tasks) {
    if (!row || !validId(row.from) || !validId(row.to) || row.from === row.to ||
        !validId(row.quest) || !/^[a-zA-Z0-9_-]{1,128}$/.test(row.quest) ||
        !validTurn(row.turn) || !Number.isSafeInteger(row.created) || row.created < 0 ||
        typeof row.project !== 'string' || typeof row.digest !== 'string' || !/^[a-f0-9]{64}$/i.test(row.digest) ||
        typeof row.wake !== 'boolean' || !STATES.has(row.state) || !validText(row.text, row.state) ||
        (row.parent !== undefined && (!validTurn(row.parent) || row.parent === row.turn)) ||
        (row.returnState !== undefined && !RETURNS.has(row.returnState)) ||
        !validText(row.returnText, row.returnState) ||
        (row.returnId !== undefined && !validTurn(row.returnId))) return false
    for (const id of [row.turn, row.returnId]) {
      if (id === undefined) continue
      const key = id.toLowerCase()
      if (ids.has(key)) return false
      ids.add(key)
    }
  }
  return true
}

// Queue bodies can contain private instructions. Never attach raw JSON, a
// parser error, or a local path to errors that can cross the bridge.
const unavailable = () => new HttpError(500, '任务存储不可用，请检查本机存储和权限', 'tasks_unavailable')
const unreadable = () => new HttpError(500, '任务记录无法识别，已保留原数据', 'tasks_unreadable')

async function readRecord(file) {
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return { version: VERSION, tasks: [] }
    throw unavailable()
  }
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > MAX_FILE) throw unreadable()
    const bytes = await handle.readFile()
    if (bytes.length !== info.size) throw unreadable()
    const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    if (!valid(record)) throw unreadable()
    return record
  } catch {
    throw unreadable()
  } finally {
    await handle.close().catch(() => { throw unavailable() })
  }
}

export function createTaskStore(file) {
  return {
    // Unlike the short JSON writer lock, this owner spans preparation, POST
    // and acknowledgement. A second bridge must not recover a live sender.
    async withOwner(sessionId, task) {
      const key = createHash('sha256').update(sessionId).digest('hex')
      const busy = Symbol('busy')
      try {
        return await withDirectoryLock(file, file + '.' + key + '.owner', 30, task, {
          label: 'task owner', onError: (error) => error.code === 'LOCK_BUSY' ? busy : unavailable(),
        })
      } catch (error) {
        if (error !== busy) throw error
      }
    },
    // Writers publish complete versions via rename, so readers never need to
    // acquire a write lock or observe an in-progress mutation.
    async read() {
      return (await readRecord(file)).tasks
    },
    update(fn) {
      return withDirectoryLock(file, file + '.write', 3000, async () => {
        const record = await readRecord(file)
        const before = JSON.stringify(record)
        const result = fn(record.tasks)
        if (typeof result?.then === 'function') {
          Promise.resolve(result).catch(() => {})
          throw new TypeError('任务存储更新回调必须同步返回')
        }
        let after
        try {
          after = JSON.stringify(record)
        } catch {
          throw unreadable()
        }
        if (after === before) return result
        if (Buffer.byteLength(after) > MAX_FILE) throw new HttpError(413, '任务记录超过 32 MiB')
        if (!valid(JSON.parse(after))) throw unreadable()
        await writeAtomic(file, after).catch(() => { throw unavailable() })
        return result
      }, { label: 'tasks', onError: unavailable })
    },
  }
}
