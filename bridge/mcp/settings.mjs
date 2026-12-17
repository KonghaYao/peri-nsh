import { createHash, randomBytes } from 'node:crypto'
import { constants, statSync } from 'node:fs'
import {
  access, chmod, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { HttpError } from '../errors.mjs'
import { mcpError } from '../managed/mcp.mjs'
import { MCP_CONFIG_MAX_BYTES } from '../../shared/mcp-limits.mjs'

const DEFAULT_REGISTRY_URL = 'https://mcp-market.netlify.app'
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

function currentUid() {
  return typeof process.geteuid === 'function' ? process.geteuid() : process.getuid?.() ?? 0
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key)
}

function setOwn(target, key, value) {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true })
}

function cloneJson(value) {
  if (Array.isArray(value)) return value.map(cloneJson)
  if (isPlainObject(value)) {
    const result = {}
    for (const key of Object.keys(value)) setOwn(result, key, cloneJson(value[key]))
    return result
  }
  return value
}

function unavailable() {
  return mcpError('mcp_config_unavailable')
}

// Strict JSON parser: rejects duplicate keys, precision-losing large integers,
// invalid UTF-16 escapes via JSON.parse, and non-finite numbers. Unknown fields
// are preserved exactly so a settings write never drops official config keys.
export function parseStrictJson(text) {
  let index = 0
  const length = text.length
  const fail = () => {
    throw new SyntaxError('invalid JSON')
  }
  function skipSpace() {
    while (index < length) {
      const code = text.charCodeAt(index)
      if (code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09) index++
      else break
    }
  }
  function parseString() {
    if (text[index] !== '"') fail()
    const start = index++
    let escaped = false
    while (index < length) {
      const char = text[index++]
      if (escaped) {
        escaped = false
        continue
      }
      if (char === '\\') {
        escaped = true
        continue
      }
      if (char === '"') {
        try {
          return JSON.parse(text.slice(start, index))
        } catch {
          fail()
        }
      }
      if (text.charCodeAt(index - 1) < 0x20) fail()
    }
    fail()
  }
  function parseNumber() {
    const rest = text.slice(index)
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest)
    if (!match) fail()
    const token = match[0]
    const next = text[index + token.length]
    if (next !== undefined && /[0-9A-Za-z.+_-]/.test(next)) fail()
    index += token.length
    const value = Number(token)
    if (!Number.isFinite(value)) fail()
    if (!/[.eE]/.test(token)) {
      if (!Number.isSafeInteger(value)) fail()
    }
    return value
  }
  function parseArray() {
    index++
    const result = []
    skipSpace()
    if (text[index] === ']') {
      index++
      return result
    }
    for (;;) {
      skipSpace()
      result.push(parseValue())
      skipSpace()
      if (text[index] === ',') {
        index++
        continue
      }
      if (text[index] === ']') {
        index++
        return result
      }
      fail()
    }
  }
  function parseObject() {
    index++
    const result = {}
    const keys = new Set()
    skipSpace()
    if (text[index] === '}') {
      index++
      return result
    }
    for (;;) {
      skipSpace()
      const key = parseString()
      if (keys.has(key)) fail()
      keys.add(key)
      skipSpace()
      if (text[index] !== ':') fail()
      index++
      skipSpace()
      setOwn(result, key, parseValue())
      skipSpace()
      if (text[index] === ',') {
        index++
        continue
      }
      if (text[index] === '}') {
        index++
        return result
      }
      fail()
    }
  }
  function parseValue() {
    skipSpace()
    const char = text[index]
    if (char === '{') return parseObject()
    if (char === '[') return parseArray()
    if (char === '"') return parseString()
    if (char === 't' && text.startsWith('true', index)) {
      index += 4
      return true
    }
    if (char === 'f' && text.startsWith('false', index)) {
      index += 5
      return false
    }
    if (char === 'n' && text.startsWith('null', index)) {
      index += 4
      return null
    }
    if (char === '-' || (char >= '0' && char <= '9')) return parseNumber()
    fail()
  }
  skipSpace()
  if (index >= length) fail()
  const value = parseValue()
  skipSpace()
  if (index !== length) fail()
  return value
}

function validateServerMap(map, label) {
  if (!isPlainObject(map)) throw unavailable()
  for (const name of Object.keys(map)) {
    if (!isPlainObject(map[name])) throw unavailable()
  }
  return map
}

function readRegistriesFromDocument(document) {
  const config = hasOwn(document, 'config') ? document.config : undefined
  if (!isPlainObject(config) || !hasOwn(config, 'mcpRegistries')) return []
  const raw = config.mcpRegistries
  if (!isPlainObject(raw)) throw unavailable()
  const result = []
  const seen = new Set()
  for (const rawAlias of Object.keys(raw)) {
    const alias = rawAlias.trim()
    if (!alias || CONTROL.test(alias)) throw unavailable()
    if (seen.has(alias)) throw unavailable()
    seen.add(alias)
    const entry = raw[rawAlias]
    if (!isPlainObject(entry)) throw unavailable()
    if (typeof entry.url !== 'string' || !entry.url.trim() || CONTROL.test(entry.url)) throw unavailable()
    if (hasOwn(entry, 'disabled') && typeof entry.disabled !== 'boolean') throw unavailable()
    result.push({ alias, url: entry.url, disabled: entry.disabled === true })
  }
  return result
}

export function validateSettingsDocument(document) {
  if (!isPlainObject(document)) throw unavailable()
  if (hasOwn(document, 'config') && !isPlainObject(document.config)) throw unavailable()
  const config = hasOwn(document, 'config') ? document.config : undefined
  let layout = 'empty'
  let effectiveServers = {}
  if (config && hasOwn(config, 'mcpServers')) {
    validateServerMap(config.mcpServers, 'config.mcpServers')
  }
  if (hasOwn(document, 'mcpServers')) {
    validateServerMap(document.mcpServers, 'mcpServers')
  }
  const nested = Boolean(config && hasOwn(config, 'mcpServers'))
  const top = hasOwn(document, 'mcpServers')
  if (nested && top) {
    layout = 'dual'
    effectiveServers = config.mcpServers
  } else if (nested) {
    layout = 'nested'
    effectiveServers = config.mcpServers
  } else if (top) {
    layout = 'top'
    effectiveServers = document.mcpServers
  }
  const registries = readRegistriesFromDocument(document)
  return { layout, effectiveServers, registries }
}

export function effectiveFromDocument(document) {
  const { layout, effectiveServers, registries } = validateSettingsDocument(document)
  return {
    layout,
    effectiveServers: cloneJson(effectiveServers),
    registries,
  }
}

function parseDocumentText(text) {
  let document
  try {
    document = parseStrictJson(text)
  } catch {
    throw unavailable()
  }
  const { layout, effectiveServers, registries } = validateSettingsDocument(document)
  return {
    document,
    layout,
    effectiveServers: cloneJson(effectiveServers),
    registries,
  }
}

function statIsDirectory(value) {
  return value?.isDirectory?.() === true
}

function statIsFile(value) {
  return value?.isFile?.() === true
}

function modeAllowsWrite(mode) {
  return (mode & 0o222) !== 0
}

function modeAllowsExec(mode) {
  return (mode & 0o111) !== 0
}

async function writableExisting(target, targetStat, parent, parentStat) {
  try {
    if (!statIsDirectory(parentStat)) return false
    const uid = currentUid()
    if (targetStat.uid !== uid || parentStat.uid !== uid) return false
    if (!modeAllowsWrite(targetStat.mode) || !modeAllowsWrite(parentStat.mode) || !modeAllowsExec(parentStat.mode)) {
      return false
    }
    await access(target, constants.R_OK | constants.W_OK)
    await access(parent, constants.W_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function writableNew(parent, parentStat) {
  try {
    if (!statIsDirectory(parentStat)) return false
    const uid = currentUid()
    if (parentStat.uid !== uid) return false
    if (!modeAllowsWrite(parentStat.mode) || !modeAllowsExec(parentStat.mode)) return false
    await access(parent, constants.W_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}

// Resolve the ONLY settings source at startup. HTTP requests never provide a path.
export function resolveSettingsSource({ settingsFile, env = process.env, home } = {}) {
  if (settingsFile !== undefined) {
    if (typeof settingsFile !== 'string' || !settingsFile.trim() || CONTROL.test(settingsFile)) {
      throw new Error('MCP settings 文件配置无效')
    }
    const filePath = isAbsolute(settingsFile) ? settingsFile : resolve(settingsFile)
    assertNotDirectory(filePath)
    return { kind: 'file', filePath }
  }
  const injected = env.PERI_SWARM_SETTINGS_JSON
  if (typeof injected === 'string' && injected.length > 0) {
    return { kind: 'memory', text: injected }
  }
  const explicitPath = env.PERI_NSH_MCP_SETTINGS_PATH
  if (explicitPath !== undefined && explicitPath !== '') {
    if (typeof explicitPath !== 'string' || !isAbsolute(explicitPath) || CONTROL.test(explicitPath)) {
      throw new Error('PERI_NSH_MCP_SETTINGS_PATH 必须指向绝对路径')
    }
    assertNotDirectory(explicitPath)
    return { kind: 'file', filePath: explicitPath, explicitEnv: true }
  }
  let base
  if (typeof home === 'string' && home) base = home
  else if (typeof env.HOME === 'string' && env.HOME) base = env.HOME
  else {
    try {
      base = homedir()
    } catch {
      base = ''
    }
  }
  if (!base || !isAbsolute(base)) throw new Error('无法确定用户主目录，不能定位 MCP 配置')
  return { kind: 'file', filePath: join(base, '.peri', 'settings.json') }
}

function assertNotDirectory(filePath) {
  let info
  try {
    info = statSync(filePath)
  } catch (error) {
    if (error?.code === 'ENOENT') return
    throw new Error('无法检查 MCP settings 文件路径')
  }
  if (info.isDirectory()) throw new Error('MCP settings 路径不能指向目录')
}

function hashKey(value) {
  return createHash('sha256').update(value).digest('hex')
}

function defaultLockBase(env = process.env) {
  const uid = currentUid()
  const runtime = env.XDG_RUNTIME_DIR
  if (typeof runtime === 'string' && isAbsolute(runtime)) return join(runtime, 'peri-nsh-mcp')
  return join(tmpdir(), 'peri-nsh-mcp-' + uid)
}

// Process-local FIFO queue keyed by canonical target path.
const processQueues = new Map()

function enqueueProcess(key, deadline) {
  return new Promise((resolveSlot, rejectSlot) => {
    let queue = processQueues.get(key)
    if (!queue) {
      queue = []
      processQueues.set(key, queue)
    }
    const entry = { resolve: null, reject: null, timer: undefined }
    const activate = () => {
      if (entry.timer !== undefined) clearTimeout(entry.timer)
      entry.timer = undefined
      resolveSlot(() => releaseProcess(key, entry))
    }
    entry.resolve = activate
    entry.reject = rejectSlot
    if (queue.length === 0) {
      queue.push(entry)
      activate()
      return
    }
    const remaining = deadline - performance.now()
    if (remaining <= 0) {
      rejectSlot(mcpError('mcp_write_busy'))
      return
    }
    entry.timer = setTimeout(() => {
      const current = processQueues.get(key)
      if (!current) return
      const index = current.indexOf(entry)
      if (index >= 0) current.splice(index, 1)
      if (current.length === 0) processQueues.delete(key)
      rejectSlot(mcpError('mcp_write_busy'))
    }, remaining)
    queue.push(entry)
  })
}

function releaseProcess(key, entry) {
  const queue = processQueues.get(key)
  if (!queue) return
  const index = queue.indexOf(entry)
  if (index < 0) return
  queue.splice(index, 1)
  if (queue.length === 0) {
    processQueues.delete(key)
    return
  }
  queue[0].resolve()
}

async function releaseDirLock(lockPath, owner) {
  if (owner) await rm(join(lockPath, owner), { force: true }).catch(() => {})
  try {
    await rmdir(lockPath)
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error?.code)) throw error
  }
}

async function dirLockOccupied(lockPath) {
  let names
  try {
    names = await readdir(lockPath)
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
  const [owner] = names
  if (!owner) {
    await releaseDirLock(lockPath)
    return false
  }
  const match = /^(\d+)-[0-9a-f]{32}$/.exec(owner)
  if (names.length !== 1 || !match) throw new Error('MCP 写入锁格式无效')
  try {
    process.kill(Number(match[1]), 0)
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error
    await releaseDirLock(lockPath, owner)
    return false
  }
  return true
}

async function ensureSafeLockDirectory(dir) {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    let info = await stat(dir)
    if (!statIsDirectory(info) || info.uid !== currentUid()) {
      throw mcpError('mcp_config_unavailable')
    }
    if ((info.mode & 0o077) !== 0) {
      await chmod(dir, 0o700)
      info = await stat(dir)
    }
    if (!statIsDirectory(info) || info.uid !== currentUid() || (info.mode & 0o077) !== 0) {
      throw mcpError('mcp_config_unavailable')
    }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw mcpError('mcp_config_unavailable')
  }
}

async function acquireDirLock(lockPath, deadline) {
  const owner = process.pid + '-' + randomBytes(16).toString('hex')
  const staging = lockPath + '.' + owner
  let staged = false
  try {
    await ensureSafeLockDirectory(dirname(lockPath))
    await mkdir(staging, { mode: 0o700 })
    staged = true
    await writeFile(join(staging, owner), '', { flag: 'wx', mode: 0o600 })
    for (;;) {
      try {
        await rename(staging, lockPath)
        staged = false
        break
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'ENOENT'].includes(error?.code)) throw error
        if (error?.code === 'ENOENT') {
          await ensureSafeLockDirectory(dirname(lockPath))
          continue
        }
        if (performance.now() >= deadline) throw mcpError('mcp_write_busy')
        if (await dirLockOccupied(lockPath) || error.code === 'EPERM') {
          await new Promise((resolveWait) => setTimeout(resolveWait, 25))
        }
      }
    }
  } catch (error) {
    if (staged) await releaseDirLock(staging, owner).catch(() => {})
    if (error instanceof HttpError) throw error
    if (error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EROFS') {
      throw mcpError('mcp_config_read_only')
    }
    throw mcpError('mcp_config_unavailable')
  }
  return () => releaseDirLock(lockPath, owner)
}

function missingEmptySnapshot(filePath, raw = null) {
  const document = {}
  return {
    document,
    layout: 'empty',
    effectiveServers: {},
    registries: [],
    raw,
    targetPath: filePath,
    parent: dirname(filePath),
    parentStat: undefined,
    targetStat: undefined,
    writable: false,
    missing: true,
  }
}

async function readFileSnapshot(filePath) {
  let originalStat
  try {
    originalStat = await lstat(filePath)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw unavailable()
    return await missingSnapshotForPath(filePath)
  }
  let targetPath = filePath
  if (originalStat.isSymbolicLink()) {
    try {
      targetPath = await realpath(filePath)
    } catch {
      throw unavailable()
    }
  }
  let targetStat
  try {
    targetStat = await stat(targetPath)
  } catch {
    throw unavailable()
  }
  if (!statIsFile(targetStat)) throw unavailable()
  if (targetStat.size > MCP_CONFIG_MAX_BYTES) throw unavailable()
  let bytes
  try {
    bytes = await readFile(targetPath)
  } catch {
    throw unavailable()
  }
  if (bytes.length > MCP_CONFIG_MAX_BYTES) throw unavailable()
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw unavailable()
  }
  const parsed = parseDocumentText(text)
  const parent = dirname(targetPath)
  let parentStat
  try {
    parentStat = await stat(parent)
  } catch {
    throw unavailable()
  }
  if (!statIsDirectory(parentStat)) throw unavailable()
  const writable = await writableExisting(targetPath, targetStat, parent, parentStat)
  return {
    ...parsed,
    raw: bytes,
    targetPath,
    parent,
    parentStat,
    targetStat,
    writable,
    missing: false,
  }
}

async function missingSnapshotForPath(filePath) {
  // A dangling symlink is not a missing default file: it must be repaired by
  // the user, never replaced with a regular file by this store.
  try {
    const info = await lstat(filePath)
    if (info.isSymbolicLink()) throw unavailable()
  } catch (error) {
    if (error instanceof HttpError) throw error
    if (error?.code !== 'ENOENT') throw unavailable()
  }
  const parentCandidate = dirname(filePath)
  let realParent
  try {
    realParent = await realpath(parentCandidate)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw unavailable()
    return missingEmptySnapshot(filePath)
  }
  let parentStat
  try {
    parentStat = await stat(realParent)
  } catch {
    throw unavailable()
  }
  if (!statIsDirectory(parentStat)) throw unavailable()
  const parent = realParent
  const targetPath = join(parent, basename(filePath))
  const snapshot = missingEmptySnapshot(targetPath)
  snapshot.parent = parent
  snapshot.parentStat = parentStat
  snapshot.writable = await writableNew(parent, parentStat)
  return snapshot
}

async function canonicalTarget(filePath) {
  try {
    return await realpath(filePath)
  } catch (error) {
    if (error?.code !== 'ENOENT') return resolve(filePath)
  }
  try {
    const parent = await realpath(dirname(filePath))
    return join(parent, basename(filePath))
  } catch {
    return resolve(filePath)
  }
}

async function readRawOrNull(filePath) {
  try {
    return await readFile(filePath)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw unavailable()
  }
}

function serializeDocument(document) {
  let text
  try {
    validateSettingsDocument(document)
    text = JSON.stringify(document, null, 2) + '\n'
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw unavailable()
  }
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length > MCP_CONFIG_MAX_BYTES) {
    throw new HttpError(400, 'MCP 配置文件内容超出大小上限', 'invalid_input')
  }
  // The result must still be strict JSON with no duplicate keys lost by JSON.stringify.
  let check
  try {
    check = parseStrictJson(text)
  } catch {
    throw unavailable()
  }
  if (!isPlainObject(check)) throw unavailable()
  return bytes
}

function mapWriteError(error) {
  if (error instanceof HttpError) return error
  if (error?.code === 'EACCES' || error?.code === 'EPERM' || error?.code === 'EROFS') {
    return mcpError('mcp_config_read_only')
  }
  return mcpError('mcp_config_unavailable')
}

// createSettingsStore keeps the resolved path and raw injected secret in closure;
// callers only receive DTO-safe snapshots from read() and mutate().
export function createSettingsStore(source, { lockDir, lockWaitMs = 2000, env = process.env, hooks } = {}) {
  if (!source || (source.kind !== 'file' && source.kind !== 'memory')) {
    throw new Error('MCP settings 来源无效')
  }
  const lockBase = lockDir ?? defaultLockBase(env)

  async function read() {
    if (source.kind === 'memory') {
      const parsed = parseDocumentText(source.text)
      return {
        writable: false,
        layout: parsed.layout,
        effectiveServers: parsed.effectiveServers,
        registries: parsed.registries,
      }
    }
    const snapshot = await readFileSnapshot(source.filePath)
    return {
      writable: snapshot.writable,
      layout: snapshot.layout,
      effectiveServers: cloneJson(snapshot.effectiveServers),
      registries: snapshot.registries,
    }
  }

  async function mutate(change) {
    if (typeof change !== 'function') throw new TypeError('change must be a function')
    if (source.kind === 'memory') throw mcpError('mcp_config_read_only')
    const canonical = await canonicalTarget(source.filePath)
    const key = hashKey(canonical)
    const deadline = performance.now() + lockWaitMs
    const releaseProcessSlot = await enqueueProcess(key, deadline)
    let releaseLock
    try {
      const lockPath = join(lockBase, key)
      releaseLock = await acquireDirLock(lockPath, deadline)
      const snapshot = await readFileSnapshot(source.filePath)
      if (!snapshot.writable) throw mcpError('mcp_config_read_only')
      if (snapshot.missing && snapshot.parentStat === undefined) throw mcpError('mcp_config_read_only')
      if (snapshot.missing && snapshot.writable === false) throw mcpError('mcp_config_read_only')

      const document = cloneJson(snapshot.document)
      let servers
      if (snapshot.layout === 'top') {
        if (!hasOwn(document, 'config')) setOwn(document, 'config', {})
        setOwn(document.config, 'mcpServers', cloneJson(document.mcpServers))
        delete document.mcpServers
        servers = document.config.mcpServers
      } else if (snapshot.layout === 'nested' || snapshot.layout === 'dual') {
        servers = document.config.mcpServers
      } else {
        if (!hasOwn(document, 'config')) setOwn(document, 'config', {})
        setOwn(document.config, 'mcpServers', {})
        servers = document.config.mcpServers
      }
      const registries = readRegistriesFromDocument(document)
      const context = {
        document,
        servers,
        registries,
        layout: snapshot.layout,
        writable: snapshot.writable,
      }
      let result
      try {
        result = await change(context)
      } catch (error) {
        throw error
      }
      if (!isPlainObject(result) || typeof result.changed !== 'boolean') {
        throw new Error('invalid settings mutation result')
      }
      const before = cloneJson(snapshot.effectiveServers)
      if (!result.changed) {
        return {
          ...result,
          document: snapshot.document,
          changed: false,
          before,
          after: before,
        }
      }
      const bytes = serializeDocument(context.document)
      const tempName = '.' + basename(snapshot.targetPath) + '.' + process.pid + '.' +
        randomBytes(6).toString('hex') + '.tmp'
      const tempPath = join(snapshot.parent, tempName)
      let tempCreated = false
      let committed = false
      try {
        const handle = await open(tempPath, 'wx', 0o600)
        tempCreated = true
        try {
          await handle.writeFile(bytes)
          if (snapshot.targetStat) await handle.chmod(snapshot.targetStat.mode & 0o7777)
          await handle.sync()
        } finally {
          await handle.close()
        }
        const currentBytes = await readRawOrNull(snapshot.targetPath)
        if (snapshot.raw === null) {
          if (currentBytes !== null) throw mcpError('mcp_config_conflict')
        } else if (currentBytes === null || !Buffer.isBuffer(currentBytes) || !currentBytes.equals(snapshot.raw)) {
          throw mcpError('mcp_config_conflict')
        }
        if (hooks?.beforeRename) await hooks.beforeRename()
        await rename(tempPath, snapshot.targetPath)
        committed = true
        tempCreated = false
        if (hooks?.afterRename) await hooks.afterRename()
        try {
          const dirHandle = await open(snapshot.parent, 'r')
          try {
            await dirHandle.sync()
          } finally {
            await dirHandle.close()
          }
          const verified = await readFile(snapshot.targetPath)
          if (!verified.equals(bytes)) throw new Error('verify-failed')
        } catch {
          throw mcpError('mcp_write_outcome_unknown')
        }
      } catch (error) {
        if (tempCreated) await rm(tempPath, { force: true }).catch(() => {})
        if (committed) {
          throw mcpError('mcp_write_outcome_unknown')
        }
        throw mapWriteError(error)
      }
      const after = cloneJson(validateSettingsDocument(context.document).effectiveServers)
      return {
        ...result,
        document: context.document,
        changed: true,
        before,
        after,
      }
    } finally {
      if (releaseLock) await releaseLock().catch(() => {})
      releaseProcessSlot()
    }
  }

  return { read, mutate }
}

export { DEFAULT_REGISTRY_URL }
