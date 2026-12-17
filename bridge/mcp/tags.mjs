import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mcpError } from '../managed/mcp.mjs'
import {
  MCP_CURSOR_HANDLE_LIMIT, MCP_CURSOR_TTL_MS, MCP_TAG_SNAPSHOT_LIMIT, MCP_TAG_TTL_MS,
} from '../../shared/mcp-limits.mjs'

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    const result = {}
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) result[key] = canonical(value[key])
    }
    return result
  }
  return value
}

function base64url(buffer) {
  return buffer.toString('base64url')
}

export function createTags({
  clock = { now: () => Date.now() },
  planTtlMs = MCP_TAG_TTL_MS,
  cursorTtlMs = MCP_CURSOR_TTL_MS,
  maxPlans = MCP_TAG_SNAPSHOT_LIMIT,
  maxCursors = MCP_CURSOR_HANDLE_LIMIT,
} = {}) {
  const key = randomBytes(32)
  const plans = new Map()
  const cursors = new Map()

  const hmac = (text) => createHmac('sha256', key).update(text).digest()

  function prune(map, ttlMs) {
    const now = clock.now()
    for (const [id, entry] of map) {
      if (entry.expiresAt <= now) map.delete(id)
    }
    while (map.size >= (map === plans ? maxPlans : maxCursors)) {
      const oldest = map.keys().next().value
      if (oldest === undefined) break
      map.delete(oldest)
    }
  }

  function createPlan(snapshot) {
    prune(plans, planTtlMs)
    const id = base64url(randomBytes(16))
    const stored = { ...snapshot, createdAt: clock.now() }
    const expiresAt = stored.createdAt + planTtlMs
    const mac = base64url(hmac('mp1\0' + id + '\0' + JSON.stringify(canonical(stored))).subarray(0, 12))
    plans.set(id, { snapshot: stored, expiresAt })
    return 'mp1.' + id + '.' + mac
  }

  function readPlan(tag, expected = {}) {
    if (typeof tag !== 'string') throw mcpError('mcp_plan_changed')
    const match = /^mp1\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{16})$/.exec(tag)
    if (!match) throw mcpError('mcp_plan_changed')
    const [, id, tagMac] = match
    const entry = plans.get(id)
    if (!entry || entry.expiresAt <= clock.now()) {
      plans.delete(id)
      throw mcpError('mcp_plan_changed')
    }
    const expectedMac = base64url(hmac('mp1\0' + id + '\0' + JSON.stringify(canonical(entry.snapshot))).subarray(0, 12))
    const given = Buffer.from(tagMac)
    const wanted = Buffer.from(expectedMac)
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw mcpError('mcp_plan_changed')
    const snapshot = entry.snapshot
    for (const field of ['operation', 'source', 'name', 'version', 'localName']) {
      if (Object.prototype.hasOwnProperty.call(expected, field) && expected[field] !== snapshot[field]) {
        throw mcpError('mcp_plan_changed')
      }
    }
    if (expected.registry !== undefined && snapshot.registry !== expected.registry) {
      throw mcpError('mcp_plan_changed')
    }
    return snapshot
  }

  function entryTagFor({ localName, fingerprint, operation }) {
    if (typeof localName !== 'string' || typeof fingerprint !== 'string' || typeof operation !== 'string') {
      throw new TypeError('invalid entry tag input')
    }
    const mac = base64url(hmac('me1\0' + operation + '\0' + localName + '\0' + fingerprint).subarray(0, 16))
    return 'me1.' + mac
  }

  function verifyEntryTag(tag, { localName, fingerprint, operation }) {
    if (typeof tag !== 'string') return false
    if (!/^me1\.[A-Za-z0-9_-]{22}$/.test(tag)) return false
    let expected
    try {
      expected = entryTagFor({ localName, fingerprint, operation })
    } catch {
      return false
    }
    const given = Buffer.from(tag)
    const wanted = Buffer.from(expected)
    return given.length === wanted.length && timingSafeEqual(given, wanted)
  }

  function createCursor({ source, q, cursor }) {
    prune(cursors, cursorTtlMs)
    const id = base64url(randomBytes(16))
    cursors.set(id, {
      source,
      q,
      cursor,
      expiresAt: clock.now() + cursorTtlMs,
    })
    return 'mc1.' + id
  }

  function readCursor(handle, { source, q }) {
    if (typeof handle !== 'string') throw mcpError('invalid_input')
    const match = /^mc1\.([A-Za-z0-9_-]{22})$/.exec(handle)
    if (!match) throw mcpError('invalid_input')
    const id = match[1]
    const entry = cursors.get(id)
    if (!entry || entry.expiresAt <= clock.now()) {
      cursors.delete(id)
      throw mcpError('invalid_input')
    }
    if (entry.source !== source || entry.q !== q) throw mcpError('invalid_input')
    return { cursor: entry.cursor }
  }

  function close() {
    plans.clear()
    cursors.clear()
  }

  return { createPlan, readPlan, entryTagFor, verifyEntryTag, createCursor, readCursor, close }
}
