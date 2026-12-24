// Bound the file read before passing the exact snapshot to NSH.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'

const limit = 4 * 1024 * 1024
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
