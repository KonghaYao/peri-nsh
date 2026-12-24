// The signed bytes go straight to nsh-updater and nsh-package. No JS decoder
// for either the manifest signature or the compressed NSHP container.
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { HttpError } from '../errors.mjs'
import { validDigest, validId } from './package.mjs'

const run = promisify(execFile)
const limit = 4 * 1024 * 1024
const suffix = process.platform === 'win32' ? '.exe' : ''
const binary = fileURLToPath(new URL('../../tools/nsh-extension/target/release/peri-nsh-extension' + suffix, import.meta.url))
const invalid = () => new HttpError(400, '插件或更新清单校验失败，请核对签名、版本和兼容性')
const badKey = () => new HttpError(503, '请配置受信任的插件公钥文件')
const label = s => typeof s === 'string' && s.trim() && s.length <= 128 && !/[\0-\x1f\x7f]/.test(s)

async function readKey(file) {
  if (!file || !isAbsolute(file)) throw badKey()
  try {
    const path = await realpath(file)
    if (!file.endsWith('.pub') || !path.endsWith('.pub')) throw badKey()
    return (await readFile(path, 'utf8')).trim()
  } catch { throw badKey() }
}

export function official(env) {
  const command = env.PERI_EXTENSION_HELPER || binary
  const revocations = env.PERI_EXTENSION_REVOCATIONS || undefined
  async function request(header, payload) {
    if (!isAbsolute(command) || (revocations && !isAbsolute(revocations))) throw badKey()
    const root = await readKey(env.PERI_EXTENSION_ROOT)
    const control = JSON.stringify({ ...header, root }) + '\n'
    if (Buffer.byteLength(control) > 16384 || Buffer.byteLength(payload) > limit) throw invalid()
    try {
      const job = run(command, [], {
        timeout: 10000, maxBuffer: 7 * limit, windowsHide: true,
        env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
      })
      // Failure details (including file paths) stay off the wire. If a helper
      // rejects the header early its stdin can close before the payload drains.
      job.child.stdin.on('error', () => {})
      job.child.stdin.write(control)
      job.child.stdin.end(payload)
      return JSON.parse((await job).stdout)
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EACCES') {
        throw new HttpError(503, '请安装 peri-nsh-extension，或通过 PERI_EXTENSION_HELPER 指定其绝对路径')
      }
      throw invalid()
    }
  }

  return {
    async check({ id, url, manifest, signature, build = 0, publicKey = env.PERI_EXTENSION_UPDATE_KEY }) {
      if (!validId(id) || !Number.isSafeInteger(build) || build < 0) throw invalid()
      const key = await readKey(publicKey)
      const offer = await request({ op: 'check', id, url, key, signature: signature.toString(), build }, manifest)
      if (offer && (!validDigest(offer.sha256) || !label(offer.version))) throw invalid()
      return offer
    },

    async verify(bytes, { offer, state, accept = false } = {}) {
      // Stage NSH's opaque state per attempt. Only the Bridge transaction
      // which commits the new web.json row advances its rollback floor.
      const dir = state != null || accept ? await mkdtemp(join(tmpdir(), 'peri-trust-')) : undefined
      try {
        const file = dir && join(dir, 'nsh-trust.json')
        if (state != null) await writeFile(file, state, { mode: 0o600 })
        let expected
        if (offer) {
          const { id, build, version, sha256, size } = offer
          expected = { id, build, version, sha256, size }
        }
        const { info, source } = await request({ op: 'verify', offer: expected, state: dir, accept, revocations }, bytes)
        if (!validId(info.id) || !label(info.name) || !label(info.version)) throw invalid()
        return { info, bytes, source, state: accept ? await readFile(file, 'utf8') : state }
      } finally {
        if (dir) await rm(dir, { force: true, recursive: true })
      }
    },
  }
}
