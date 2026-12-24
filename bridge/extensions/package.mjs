// The NSH CLI handles the signature, certificate chain, file hashes and runtime
// version. Only read the exact snapshot passed to verify, never reopen an inbox
// path after verification. The Web linker supports one self-contained module.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import * as zlib from 'node:zlib'
import { HttpError } from '../errors.mjs'

const run = promisify(execFile)
const limit = 4 * 1024 * 1024
const decode = new TextDecoder('utf-8', { fatal: true })
export const sha = data => createHash('sha256').update(data).digest('hex')
export const validId = id => typeof id === 'string' && id.length <= 128 &&
  /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(id)
export const validDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

export async function snapshot(path) {
  const f = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await f.stat()
    if (!stat.isFile() || stat.size < 77 || stat.size > limit) throw Error('无效安装包大小')
    const buffer = Buffer.alloc(stat.size)
    // A concurrent replacement cannot increase the read beyond this allocation.
    let pos = 0
    while (pos < buffer.length) {
      const { bytesRead } = await f.read(buffer, pos, buffer.length - pos, pos)
      if (!bytesRead) throw Error('安装包读取不完整')
      pos += bytesRead
    }
    return buffer
  } finally {
    await f.close()
  }
}

function requireValue(ok) {
  if (!ok) throw Error('无效或不兼容的 Peri 界面插件')
}

function extract(bytes) {
  requireValue(bytes.toString('utf8', 0, 4) === 'NSHP' && bytes.readUInt16LE(4) === 2)
  const flags = bytes.readUInt16LE(6)
  const end = 12 + bytes.readUInt32LE(8)
  requireValue((flags === 0 || flags === 1) && end < bytes.length - 64 && end <= 65548)
  const h = JSON.parse(decode.decode(bytes.subarray(12, end)))
  const { id, name, version, build } = h.app
  requireValue(h.extension?.host === 'dev.peri-code.workspace' && h.extension.api === '1.0' &&
    h.critical?.includes('extension') && validId(id) && Number.isSafeInteger(build) && build > 0)
  for (const text of [name, version]) {
    requireValue(typeof text === 'string' && text.trim() && text.length <= 128 && !/[\0-\x1f\x7f]/.test(text))
  }
  requireValue(!Object.keys(h.capabilities ?? {}).length && !Object.keys(h.requires ?? {}).length &&
    !Object.keys(h.parts ?? {}).length)
  requireValue(h.files.every(f => ['bundle.js', 'bundle.nshc', 'bundle.js.map'].includes(f.path)))
  const file = h.files.find(f => f.path === 'bundle.js' && f.kind === 'source')
  requireValue(file && Number.isSafeInteger(file.offset) && file.offset >= 0 &&
    Number.isSafeInteger(file.size) && file.size > 0 && file.offset + file.size <= limit)
  const payload = bytes.subarray(end, -64)
  if (flags && !zlib.zstdDecompress) throw new HttpError(503, '读取压缩插件需要 Node.js 22.15 或更新版本')
  return { info: { id, name, version, build, sha256: sha(bytes) }, payload, flags, file }
}

export async function verify(bytes, { cli, root, revocations }) {
  const dir = await mkdtemp(join(tmpdir(), 'peri-verify-'))
  try {
    const pkg = join(dir, 'extension.nshpkg')
    await writeFile(pkg, bytes, { mode: 0o600 })
    const args = ['verify', pkg, '--root', root]
    if (revocations) args.push('--revocations', revocations)
    try {
      await run(cli, args, { cwd: dir, timeout: 5000, maxBuffer: 65536, windowsHide: true })
    } catch (error) {
      if (error.code === 'ENOENT') throw new HttpError(503, '请安装官方 NSH 0.11.0 CLI')
      throw new HttpError(400, '插件签名、证书或运行时校验失败')
    }
    const { info, payload, flags, file } = extract(bytes)
    const raw = flags ? await promisify(zlib.zstdDecompress)(payload, { maxOutputLength: limit }) : payload
    const source = raw.subarray(file.offset, file.offset + file.size)
    requireValue(source.length === file.size && sha(source) === file.sha256)
    return { info, bytes, source: decode.decode(source) }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, '无法解析界面插件或接口不兼容')
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
