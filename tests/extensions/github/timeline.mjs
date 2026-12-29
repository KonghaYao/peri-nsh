// Read-only CI replay. Only filter the real GitHub listing by time.
// Never replace manifests, signatures, packages, redirects or the native updater.
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const out = process.env.PERI_TEST_TIMELINE
const releases = 'https://api.github.com/repos/KonghaYao/peri-nsh/releases?'
const request = globalThis.fetch
if (!out) throw Error('Missing release timeline')
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith(releases)) return request(url, options)
  const response = await request(url, options)
  if (!response.ok) return response
  const visible = [4, 3, 2].find(n => existsSync(join(out, 'released-' + n))) ?? 1
  // Do not return the full index ETag for a filtered snapshot.
  return Response.json((await response.json()).filter(release => {
    const match = /^p0-(review|notes)-v1\.0\.([1-4])$/.exec(release.tag_name)
    return match && Number(match[2]) <= visible
  }))
}
