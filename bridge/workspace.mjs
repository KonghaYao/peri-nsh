import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { cleanWorkspace } from '../shared/workspace.mjs'
import { HttpError } from './errors.mjs'
import { withDirectoryLock, writeAtomic } from './file-store.mjs'

const VERSION = 1
const WRITE_WAIT = 3000
const CONTROL = /[\u0000-\u001f]/
const REVISION_LIMIT = 512

export function defaultWorkspaceFile(cwd, env = process.env, home = homedir()) {
  const base =
    env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : join(home, '.config')
  const name = createHash('sha256').update(cwd).digest('hex') + '.json'
  return join(base, 'peri-nsh', 'workspaces', name)
}

function unreadable(reason, raw) {
  const error = new HttpError(
    500,
    '工作区记录无法识别，已保留原数据（' + reason + '）',
    'workspace_unreadable',
  )
  if (typeof raw === 'string') error.raw = raw
  return error
}

function unavailable(reason) {
  return new HttpError(500, '工作区存储不可用，未做任何修改（' + reason + '）')
}

function conflict() {
  return new HttpError(409, '其他窗口已修改数据。请先备份当前内容，再重新打开。', 'workspace_conflict')
}

function validateRecord(data, raw) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw unreadable('顶层应为对象', raw)
  }
  if (data.version !== VERSION) throw unreadable('version 应为 ' + VERSION, raw)
  if (
    typeof data.revision !== 'string' ||
    !data.revision.trim() ||
    data.revision.length > REVISION_LIMIT ||
    CONTROL.test(data.revision)
  ) {
    throw unreadable('revision 应为非空字符串', raw)
  }
  if (!('workspace' in data)) throw unreadable('缺少 workspace', raw)
  let workspace
  try {
    workspace = cleanWorkspace(data.workspace)
  } catch (error) {
    throw unreadable(error instanceof Error ? error.message : 'workspace 无效', raw)
  }
  return { revision: data.revision, workspace }
}

async function readRecord(file) {
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { revision: '', workspace: null }
    throw unavailable(error?.code || '读取失败')
  }
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    throw unreadable('不是有效的 JSON', raw)
  }
  return validateRecord(data, raw)
}

export function createWorkspaceStore({ cwd, file }) {
  const target = file ?? defaultWorkspaceFile(cwd)
  const lock = target + '.write'
  return {
    async read() {
      return readRecord(target)
    },
    async save(baseRevision, workspace) {
      if (typeof baseRevision !== 'string') {
        throw new HttpError(400, '请检查 baseRevision', 'invalid_input')
      }
      let clean
      try {
        clean = cleanWorkspace(workspace)
      } catch (error) {
        throw new HttpError(
          400,
          error instanceof Error ? error.message : '工作区数据无效',
          'invalid_input',
        )
      }
      try {
        return await withDirectoryLock(
          target,
          lock,
          WRITE_WAIT,
          async () => {
            const current = await readRecord(target)
            if (current.revision !== baseRevision) throw conflict()
            const revision = randomUUID()
            try {
              await writeAtomic(
                target,
                JSON.stringify({ version: VERSION, revision, workspace: clean }, null, 2) + '\n',
              )
            } catch (error) {
              throw unavailable(error?.code || '写入失败')
            }
            return { revision }
          },
          {
            label: 'workspace',
            onError: (error) => unavailable(error?.code || error?.message || '写入锁失败'),
          },
        )
      } catch (error) {
        if (error instanceof HttpError) throw error
        throw unavailable(error?.code || '写入失败')
      }
    },
  }
}
