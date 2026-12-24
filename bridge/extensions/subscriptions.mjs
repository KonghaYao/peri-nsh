import { randomBytes } from 'node:crypto'
import { HttpError } from '../errors.mjs'
import { github } from './github.mjs'

export const conflict = () => new HttpError(409, '插件版本或安装状态已变化，请刷新清单')
const pin = (source, policy) => source.includes('@') ? 'pinned' : policy

// The UI only receives an opaque ticket. URLs, publisher keys, signatures and
// the observed installation revision stay on the paired bridge.
export function subscriptions({ env, ns, state, transact, request }) {
  const releases = github(env, ns, request)
  const enabled = Boolean(env.PERI_EXTENSION_ROOT && (env.PERI_EXTENSION_UPDATE_KEY || env.PERI_EXTENSION_SOURCES))
  const tickets = new Map()
  const interval = Number(env.PERI_EXTENSION_CHECK_INTERVAL_MS)
  const checkIntervalMs = Number.isSafeInteger(interval) && interval >= 1000 ? interval : 6 * 3600000

  function describe(rows) {
    const active = [...rows.values()].filter(row => row.enabled && row.subscription)
    if (!enabled && !active.length) return {}
    return { github: enabled, checkIntervalMs, subscriptions: active.map(row => ({
      id: row.id, build: row.build, sha256: row.sha256, ...row.subscription,
    })) }
  }

  function prune() {
    for (const [ticket, item] of tickets) if (item.until < Date.now()) tickets.delete(ticket)
  }

  function get(client, ticket, rows) {
    prune()
    const item = tickets.get(ticket)
    if (!item || item.client !== client || rows.get(item.offer.id)?.revision !== item.revision) throw conflict()
    return item
  }

  async function resolve(client, input) {
    if (!enabled) throw new HttpError(503, '请配置插件根公钥与清单公钥')
    const result = await releases.resolve(input, await state(client))
    const { offer, source, name, url } = result
    if (!offer) return { items: [], choices: result.choices ?? [] }
    prune()
    if (tickets.size >= 128) tickets.delete(tickets.keys().next().value)
    const ticket = randomBytes(32).toString('hex')
    const native = client === 'desktop' && result.native
    tickets.set(ticket, { ...result, client, native, until: Date.now() + 10 * 60000 })
    const { id, version, build, sha256, size } = offer
    return { items: [{ id, version, build, sha256, size, name, source, url, native, ticket }], choices: [] }
  }

  async function stage(client, { ticket, policy }) {
    const rows = await state(client)
    const item = get(client, ticket, rows)
    if (item.native || item.busy || item.bytes) throw conflict()
    // Do not keep an unbounded download queue in memory.
    if ([...tickets.values()].filter(row => row.busy || row.bytes).length >= 8) throw new HttpError(429, '请稍后再试')
    item.busy = true
    try {
      const bytes = await releases.download(item.offer)
      const old = rows.get(item.offer.id)
      await ns.verify(bytes, { offer: item.offer, state: old?.trust })
      get(client, ticket, await state(client))
      item.policy = pin(item.source, policy)
      item.bytes = bytes
      return { ok: true }
    } finally {
      item.busy = false
    }
  }

  async function staged(client, ticket, hash, rows, accept = false) {
    const item = get(client, ticket, rows)
    if (!item.bytes || item.offer.sha256 !== hash) throw conflict()
    // Re-read trust configuration at the commit boundary, including revocations.
    const offer = await ns.check(item.check)
    if (!offer || offer.sha256 !== hash) throw conflict()
    const verified = await ns.verify(item.bytes, { offer, state: rows.get(offer.id)?.trust, accept })
    return { ...verified, subscription: record(item, item.policy) }
  }

  function record({ source, ownerId, repoId }, policy) {
    return { source, repoId, ownerId, policy: pin(source, policy) }
  }

  function forget(client, id) {
    for (const [key, item] of tickets) {
      if (item.client === client && item.offer.id === id) tickets.delete(key)
    }
  }

  async function subscription(client, action, body) {
    if (['installed', 'unsubscribe'].includes(action) && client !== 'desktop') throw conflict()
    return transact(client, async rows => {
      const item = body.ticket && get(client, body.ticket, rows)
      const id = item ? item.offer.id : body.id
      const row = rows.get(id)
      if (action === 'installed') {
        if (!item.native && (!item.bytes || item.policy !== pin(item.source, body.policy))) throw conflict()
        const { build, sha256 } = item.offer
        return { id, build, sha256, enabled: true, subscription: record(item, body.policy) }
      }
      if (!row?.enabled || !row.subscription) throw conflict()
      if (action === 'unsubscribe') return { id, build: row.build, sha256: row.sha256, enabled: false }
      const next = { ...row.subscription }
      if (action === 'failed') next.failedSha256 = item.offer.sha256
      else if (action === 'policy') {
        if (next.source.includes('@') && body.policy !== 'pinned') next.source = next.source.split('@')[0]
        next.policy = body.policy
      } else throw conflict()
      return { ...row, subscription: next }
    })
  }

  return { enabled, describe, resolve, stage, staged, subscription, forget }
}
