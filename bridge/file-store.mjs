import { randomBytes } from 'node:crypto'
import { chmod, mkdir, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export async function writeAtomic(file, content, { dirMode = 0o700, fileMode = 0o600 } = {}) {
  const folder = dirname(file)
  await mkdir(folder, { recursive: true, mode: dirMode })
  await chmod(folder, dirMode)
  const temp = file + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp'
  try {
    await writeFile(temp, content, { flag: 'wx', mode: fileMode })
    await rename(temp, file)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

// Publish a nonempty directory by rename. A delayed reaper can only unlink
// the exact dead owner's marker. An empty-directory removal cannot evict a
// replacement owner, even when two processes recover the same crashed writer.
async function release(lock, owner) {
  if (owner) await rm(join(lock, owner), { force: true })
  try {
    await rmdir(lock)
  } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
  }
}

async function occupied(lock, label) {
  let names
  try {
    names = await readdir(lock)
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  const [owner] = names
  if (!owner) {
    await release(lock)
    return false
  }
  const match = /^(\d+)-[0-9a-f]{32}$/.exec(owner)
  if (names.length !== 1 || !match) throw new Error(label + ' 写入锁格式无效')
  try {
    process.kill(Number(match[1]), 0)
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
    await release(lock, owner)
    return false
  }
  return true
}

export async function withDirectoryLock(file, lock, wait, task, { label, onError = (e) => e }) {
  const owner = process.pid + '-' + randomBytes(16).toString('hex')
  const staging = lock + '.' + owner
  const deadline = performance.now() + wait
  let staged = false
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await mkdir(staging, { mode: 0o700 })
    staged = true
    await writeFile(join(staging, owner), '', { flag: 'wx', mode: 0o600 })
    for (;;) {
      try {
        await rename(staging, lock)
        break
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error
        if (performance.now() >= deadline) {
          throw Object.assign(new Error('等待 ' + label + ' 写入锁超时'), { code: 'LOCK_BUSY' })
        }
        if (await occupied(lock, label) || error.code === 'EPERM') {
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
      }
    }
  } catch (error) {
    if (staged) await release(staging, owner).catch(() => {})
    throw onError(error)
  }
  try {
    return await task()
  } finally {
    await release(lock, owner)
  }
}
