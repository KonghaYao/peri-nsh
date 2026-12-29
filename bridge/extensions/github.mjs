// GitHub locates a feed. Only NSH decides whether its signed contents are usable.
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { HttpError } from '../errors.mjs'
import { validId, validDigest } from './package.mjs'

const invalid = () => new HttpError(400, '请输入 owner/repo#插件名，可追加 @1.2.3 固定版本')
const refused = () => new HttpError(400, '插件来源、签名清单或附件不匹配')
const unavailable = () => new HttpError(502, '无法读取 GitHub Release，请检查网络或稍后重试')
const slug = /^[a-z0-9][a-z0-9._-]{0,63}$/
const version = /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/
const fileName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,200}\.nshpkg$/
const apiOrigin = 'https://api.github.com'
const maxPackage = 4 * 1024 * 1024
const maxManifest = 128 * 1024

export function parseSource(input) {
  if (typeof input !== 'string' || !input || input.length > 256) throw invalid()
  const value = input.trim().replace(/^https:\/\/github\.com\//i, '')
  const match = /^([a-zA-Z0-9][a-zA-Z0-9-]{0,38})\/([a-zA-Z0-9_.-]{1,100})(?:#([^@]+)(?:@(.+))?)?$/.exec(value)
  if (!match || /^\.+$/.test(match[2]) || (match[3] && !slug.test(match[3])) ||
    (match[4] && !version.test(match[4]))) throw invalid()
  return { repo: match[1] + '/' + match[2], series: match[3], pin: match[4] }
}

function newer(a, b) {
  // Order GitHub tags only. NSH compares signed, monotonically increasing builds.
  const x = a.split('.'), y = b.split('.')
  return Number(x[0]) - Number(y[0]) || Number(x[1]) - Number(y[1]) || Number(x[2]) - Number(y[2])
}

async function bounded(response, limit) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw refused()
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw refused()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function json(bytes) {
  try { return JSON.parse(bytes.toString('utf8')) } catch { throw refused() }
}

function permittedAsset(url) {
  const u = new URL(url)
  return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
    ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(u.hostname)
}

export function github(env, ns, request = fetch) {
  const cache = new Map()
  const pending = new Map()
  let retryAt = 0
  async function get(url, limit, api = false) {
    try {
      if (api && Date.now() < retryAt) throw new HttpError(429, 'GitHub 请求过于频繁，请稍后再试')
      const signal = AbortSignal.timeout(15000)
      const prior = api && cache.get(url)
      if (prior && Date.now() < prior.until) return prior.bytes
      for (let i = 0; i < 5; i++) {
        if (api ? new URL(url).origin !== apiOrigin : !permittedAsset(url)) throw refused()
        const headers = { 'User-Agent': 'peri-nsh-extensions' }
        if (api) {
          headers.Accept = 'application/vnd.github+json'
          if (env.PERI_EXTENSION_GITHUB_TOKEN) headers.Authorization = 'Bearer ' + env.PERI_EXTENSION_GITHUB_TOKEN
          if (prior?.etag) headers['If-None-Match'] = prior.etag
        }
        const response = await request(url, { headers, redirect: 'manual', signal })
        if (response.status === 304 && prior) {
          prior.until = Date.now() + 2500
          return prior.bytes
        }
        if (!response.ok) {
          await response.body?.cancel()
          // Refuse renamed/transferred repository redirects. Only follow GitHub CDN redirects for public assets.
          if (!api && [301, 302, 303, 307, 308].includes(response.status) && response.headers.has('location')) {
            url = new URL(response.headers.get('location'), url).href
            continue
          }
          if (api && [403, 429].includes(response.status)) {
            const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000
            const wait = Number(response.headers.get('retry-after')) * 1000
            retryAt = Math.min(Date.now() + 3600000, Math.max(reset || 0, Date.now() + (wait || 60000)))
            throw new HttpError(429, 'GitHub 请求受限，请稍后重试')
          }
          if (response.status === 404) throw new HttpError(404, '找不到公开仓库或 Release 附件')
          throw unavailable()
        }
        const bytes = await bounded(response, limit)
        if (api) {
          if (cache.size >= 16) cache.delete(cache.keys().next().value)
          cache.set(url, { bytes, until: Date.now() + 2500, etag: response.headers.get('etag') })
        }
        return bytes
      }
      throw refused()
    } catch (e) {
      if (e instanceof HttpError) throw e
      throw unavailable()
    }
  }

  async function index(repo) {
    const base = apiOrigin + '/repos/' + repo
    const record = json(await get(base, 256 * 1024, true))
    if (record.private !== false || record.full_name?.toLowerCase() !== repo.toLowerCase() ||
        !Number.isSafeInteger(record.id) || !Number.isSafeInteger(record.owner?.id)) throw refused()
    const series = new Map()
    for (let page = 1; ; page++) {
      if (page > 12) throw new HttpError(400, '仓库发行记录过多，无法完整核对插件版本')
      const releases = json(await get(base + '/releases?per_page=100&page=' + page, 4 * 1024 * 1024, true))
      if (!Array.isArray(releases)) throw refused()
      for (const release of releases) {
        if (release.draft || (release.prerelease && env.PERI_EXTENSION_PRERELEASES !== '1')) continue
        const tag = release.tag_name
        if (typeof tag !== 'string' || !Array.isArray(release.assets)) continue
        const pos = tag.lastIndexOf('-v')
        const name = tag.slice(0, pos), ver = tag.slice(pos + 2)
        if (pos < 1 || !slug.test(name) || !version.test(ver)) continue
        const assets = new Set(release.assets.filter(a => a.state === 'uploaded').map(a => a.name))
        if (!assets.has('latest.json') || !assets.has('latest.json.sig')) continue
        if (!series.has(name)) series.set(name, new Map())
        series.get(name).set(ver, { tag, assets })
      }
      if (releases.length < 100) break
    }
    return { repo: record.full_name, repoId: record.id, ownerId: record.owner.id, series }
  }

  // A separately authorized publisher can sign its own manifest. Package trust
  // still comes exclusively from the operator's NSH roots, never the repository.
  async function keyFor(source) {
    const config = env.PERI_EXTENSION_SOURCES
    if (!config) return undefined
    if (!isAbsolute(config)) throw refused()
    let entries
    try { entries = json(await readFile(config)) } catch { throw refused() }
    const key = entries[source]
    if (key === undefined) return undefined
    if (typeof key !== 'string' || !isAbsolute(key) || !key.endsWith('.pub')) throw refused()
    return key
  }

  async function resolve(input, rows) {
    const parsed = parseSource(input)
    const key = parsed.repo.toLowerCase()
    if (!pending.has(key)) pending.set(key, index(parsed.repo).finally(() => pending.delete(key)))
    const { repo, repoId, ownerId, series } = await pending.get(key)
    if (!parsed.series && series.size > 1) {
      return { choices: [...series.keys()].sort().map(name => repo + '#' + name) }
    }
    const name = parsed.series ?? series.keys().next().value
    const tags = series.get(name)
    const ver = parsed.pin ?? (tags && [...tags.keys()].sort(newer).at(-1))
    const release = tags?.get(ver)
    if (!release) throw new HttpError(404, '找不到该系列的 NSH 插件发行版')
    const base = repo + '#' + name
    const source = base + (parsed.pin ? '@' + parsed.pin : '')
    const directory = 'https://github.com/' + repo + '/releases/download/' + release.tag + '/'
    const url = directory + 'latest.json'
    const publicKey = await keyFor(base)
    const manifest = await get(url, maxManifest)
    const signature = await get(url + '.sig', 1024)
    const { id } = json(manifest)
    if (!validId(id)) throw refused()
    const old = rows.get(id)
    for (const row of rows.values()) {
      const sub = row.subscription
      if (!row.enabled || !sub) continue
      if (sub.source.split('@')[0].toLowerCase() === base.toLowerCase() || row.id === id) {
        if (sub.source.split('@')[0].toLowerCase() !== base.toLowerCase() || row.id !== id ||
            sub.repoId !== repoId || sub.ownerId !== ownerId) throw refused()
      }
    }
    if (old?.enabled && !old.subscription) throw new HttpError(409, '已从本地安装同名插件，请先卸载')
    const check = { id, url, manifest, signature, publicKey, build: old?.enabled ? old.build : 0 }
    const offer = await ns.check(check)
    if (!offer) return {}
    const asset = offer.url.slice(directory.length)
    if (!fileName.test(asset) || offer.url !== directory + asset || !release.assets.has(asset) ||
        offer.version !== ver || offer.id !== id || !validDigest(offer.sha256) ||
        !Number.isSafeInteger(offer.build) || offer.build < 1 || !Number.isSafeInteger(offer.size) ||
        offer.size < 1 || offer.size > maxPackage || (old && (offer.build < old.build ||
        (offer.build === old.build && offer.sha256 !== old.sha256)))) throw refused()
    return { offer, source, url, name, repoId, ownerId, revision: old?.revision, check,
      native: !publicKey && !env.PERI_EXTENSION_REVOCATIONS && !!env.PERI_EXTENSION_UPDATE_KEY }
  }

  async function recheck({ check, source }) {
    const publicKey = await keyFor(source.split('@')[0])
    return ns.check({ ...check, publicKey })
  }
  return { resolve, recheck, download: offer => get(offer.url, offer.size) }
}
