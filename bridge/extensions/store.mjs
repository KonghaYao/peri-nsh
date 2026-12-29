import { randomBytes, randomUUID } from 'node:crypto'
import { access, readFile, readdir, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { HttpError } from '../errors.mjs'
import { homedir } from 'node:os'
import { withDirectoryLock, writeAtomic } from '../file-store.mjs'
import { link, modulePath, readABI } from './link.mjs'
import { sha, snapshot, validDigest, validId } from './package.mjs'
import { official } from './official.mjs'
import { conflict, subscriptions } from './subscriptions.mjs'

const MAX_PACKAGES = 32
const disabled = () => new HttpError(503, '请配置插件目录和受信任的根公钥')
const empty = { enabled: false, items: [], installed: [], rejected: 0 }

// The catalog is operator-owned. Clients may select a content hash, never a
// path, a key, a command or a URL. A desktop install uses the unmodified bytes.
export function createExtensions({ env, dist, request }) {
  const inbox = env.PERI_EXTENSION_DIR
  const root = env.PERI_EXTENSION_ROOT
  const revocations = env.PERI_EXTENSION_REVOCATIONS
  const ns = official(env)
  const remote = subscriptions({ env, ns, state, transact, request })
  const enabled = Boolean(root && (inbox || remote.enabled))
  const base = env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : join(homedir(), '.config')
  const home = join(base, 'peri-nsh', 'extensions')
  const config = client => join(home, client === 'desktop' ? 'desktop.json' : 'web.json')
  const cached = hash => join(home, 'packages', hash + '.nshpkg')
  let abi, pendingList
  const trials = new Map()
  const modules = new Map()

  async function files() {
    if (!enabled || !isAbsolute(root) || (revocations && !isAbsolute(revocations))) throw disabled()
    if (!inbox) return []
    if (!isAbsolute(inbox)) throw disabled()
    try {
      await access(root)
      if (revocations) await access(revocations)
      const names = (await readdir(inbox, { withFileTypes: true }))
        .filter(entry => entry.isFile() && entry.name.endsWith('.nshpkg'))
      if (names.length > MAX_PACKAGES) throw new HttpError(400, '插件目录最多支持 32 个安装包')
      return names.map(entry => join(inbox, entry.name))
    } catch (e) {
      if (e instanceof HttpError) throw e
      throw disabled()
    }
  }

  async function state(client = 'web') {
    const file = config(client)
    try {
      const rows = JSON.parse(await readFile(file, 'utf8'))
      if (!Array.isArray(rows) || rows.some(row =>
        !validId(row.id) || !validDigest(row.sha256) || !Number.isSafeInteger(row.build) || row.build < 1 ||
        typeof row.enabled !== 'boolean' || typeof row.revision !== 'string')) throw conflict()
      return new Map(rows.map(row => [row.id, row]))
    } catch (e) {
      if (e.code === 'ENOENT') return new Map()
      throw new HttpError(500, '无法读取已安装的插件记录，已保留原数据')
    }
  }

  async function transact(client, update) {
    const file = config(client)
    return withDirectoryLock(file, file + '.lock', 5000, async () => {
      const rows = await state(client)
      const row = await update(rows)
      const old = rows.get(row.id)
      rows.set(row.id, { ...row, revision: randomUUID() })
      await writeAtomic(file, JSON.stringify([...rows.values()]))
      remote.forget(client, row.id)
      if (client === 'web') {
        for (const [key, item] of trials) if (item.info.id === row.id) forget(key)
        if (old && (!row.enabled || old.sha256 !== row.sha256)) {
          await rm(cached(old.sha256), { force: true }).catch(() => {})
        }
      }
      return { ok: true }
    }, { label: '插件' })
  }

  async function catalog() {
    if (!enabled) return empty
    const candidates = new Map()
    let rejected = 0
    for (const path of await files()) {
      try {
        const { info } = await ns.verify(await snapshot(path))
        const old = candidates.get(info.id)
        if (!old || old.build < info.build) candidates.set(info.id, info)
        else if (old.build === info.build && old.sha256 !== info.sha256) throw conflict()
      } catch (e) {
        if (e instanceof HttpError && e.status !== 400) throw e
        rejected++
      }
    }
    return { enabled, items: [...candidates.values()], rejected }
  }

  async function list(client = 'web') {
    if (!enabled) return empty
    const result = await (pendingList ??= catalog().finally(() => { pendingList = undefined }))
    const rows = await state(client)
    const installed = [...rows.values()].filter(row => row.enabled)
      .map(({ id, build, sha256 }) => ({ id, build, sha256 }))
    return { ...result, installed, ...remote.describe(rows) }
  }

  async function find(hash, installed, options = {}) {
    if (!validDigest(hash)) throw conflict()
    const paths = installed ? [cached(hash)] : await files()
    for (const path of paths) {
      let bytes
      try { bytes = await snapshot(path) } catch { continue }
      if (sha(bytes) === hash) return ns.verify(bytes, options)
    }
    throw conflict()
  }

  function forget(digest) {
    const trial = trials.get(digest)
    if (trial) modules.delete(trial.path)
    trials.delete(digest)
  }

  function prune() {
    for (const [digest, trial] of trials) if (trial.until < Date.now()) forget(digest)
  }

  async function prepare(hash, ticket) {
    const rows = await state()
    const installed = [...rows.values()].find(row => row.enabled && row.sha256 === hash)
    const { info, source } = ticket ? await remote.staged('web', ticket, hash, rows)
      : await find(hash, !!installed, { state: installed?.trust })
    const current = rows.get(info.id)
    if (!ticket && !installed && current?.subscription) throw conflict()
    if (current && (current.build > info.build ||
        (current.build === info.build && current.sha256 !== hash))) throw conflict()
    const build = await (abi ??= readABI(dist).catch(() => {
      abi = undefined
      throw new HttpError(503, '请用 npm run build 生成支持插件的工作台')
    }))
    let code
    try { code = link(source, build) } catch {
      throw new HttpError(400, '插件依赖不在当前工作台的支持范围内')
    }
    // An import cannot add a bearer header. Issue a short-lived, unguessable
    // module URL only after pairing, bound to this host, package and attempt.
    prune()
    if (trials.size >= 64) throw new HttpError(429, '待处理的插件过多，请稍后重试')
    const digest = sha(JSON.stringify([build.host, hash, sha(code), randomBytes(24).toString('hex')]))
    const path = modulePath(build, digest)
    trials.set(digest, { path, info, revision: current?.revision, until: Date.now() + 60000, installed: !!installed, ticket })
    modules.set(path, { code, digest })
    return { ...info, host: build.host, digest }
  }

  async function change({ id, sha256, digest }) {
    if (!enabled) throw disabled()
    return transact('web', async rows => {
      prune()
      if (!digest) {
        const old = rows.get(id)
        if (!old?.enabled || old.sha256 !== sha256) throw conflict()
        return { id, build: old.build, sha256, enabled: false, trust: old.trust }
      }
      const trial = trials.get(digest)
      if (!trial || trial.info.sha256 !== sha256 || !trial.fetched) throw conflict()
      const old = rows.get(trial.info.id)
      if (old?.revision !== trial.revision) throw conflict()
      const result = trial.ticket
        ? await remote.staged('web', trial.ticket, sha256, rows, true)
        : await find(sha256, trial.installed, { state: old?.trust, accept: true })
      const { info, bytes, subscription, state: trust } = result
      if (info.id !== trial.info.id || info.build !== trial.info.build) throw conflict()
      await writeAtomic(cached(sha256), bytes)
      return { id: info.id, build: info.build, sha256, enabled: true, subscription, trust }
    })
  }

  function serve(req, res) {
    prune()
    const item = modules.get(req.url)
    if (!item || req.method !== 'GET' || req.headers['sec-fetch-site'] !== 'same-origin' ||
        req.headers['sec-fetch-dest'] !== 'script') throw new HttpError(404, '找不到插件模块')
    const trial = trials.get(item.digest)
    trial.fetched = true
    modules.delete(req.url)
    if (trial.installed) forget(item.digest)
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
    res.end(item.code)
  }

  return {
    list, resolve: remote.resolve, stage: remote.stage, subscription: remote.subscription,
    async bytes(hash, ticket) {
      if (ticket) return (await remote.staged('desktop', ticket, hash, await state('desktop'))).bytes
      return (await find(hash, false)).bytes
    },
    prepare, change, serve,
  }
}
