import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { createTaskStore } from '../../bridge/task-store.mjs'

const turn = () => 'turn_input_' + randomUUID()
function task(fields = {}) {
  return {
    from: 'chief', to: 'member', project: 'p', quest: turn(), turn: turn(), created: Date.now(),
    digest: 'a'.repeat(64), state: 'queued', wake: true, text: '检查交付文件', ...fields,
  }
}

async function setup(t) {
  const folder = await mkdtemp(join(tmpdir(), 'peri-task-store-'))
  t.after(() => rm(folder, { force: true, recursive: true }))
  const file = join(folder, 'tasks.json')
  return { file, store: createTaskStore(file) }
}

test('task writes are private, preserve extension data and skip unchanged records', async (t) => {
  const { store, file } = await setup(t)
  assert.deepEqual(await store.read(), [])
  assert.equal(await store.update((rows) => rows.length), 0)
  assert.deepEqual(await readdir(dirname(file)), [])
  const record = task({ parent: turn(), delivery: { attempts: [1, 2] } })
  assert.equal(await store.update((rows) => rows.push(record)), 1)
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.equal((await stat(dirname(file))).mode & 0o777, 0o700)
  }
  await utimes(file, 1, 1)
  const first = await store.update((rows) => rows[0])
  assert.equal((await stat(file)).mtimeMs, 1000)
  first.delivery.attempts.push(3)
  assert.deepEqual(await createTaskStore(file).read(), [record])
  const returned = { state: 'completed', returnId: turn(), returnState: 'queued', returnText: '已交付' }
  await store.update(([row]) => {
    delete row.text
    Object.assign(row, returned)
  })
  const { text, ...metadata } = record
  assert.deepEqual(await store.read(), [{ ...metadata, ...returned }])
  assert.deepEqual(await readdir(dirname(file)), ['tasks.json'])
})

test('parallel stores and independent processes update the latest record under the same lock', async (t) => {
  const { store, file } = await setup(t)
  const seed = task({ count: 0 })
  await store.update((rows) => rows.push(seed))
  const url = new URL('../../bridge/task-store.mjs', import.meta.url).href
  const child = [
    'import { createTaskStore } from ' + JSON.stringify(url),
    'const store = createTaskStore(process.argv[1])',
    'for (let i = 0; i < 5; i++) await store.update(([row]) => row.count++)',
  ].join('\n')
  const run = promisify(execFile)
  const added = Array.from({ length: 8 }, () => task())
  await Promise.all([
    ...Array.from({ length: 3 }, () => run(process.execPath, ['--input-type=module', '-e', child, file])),
    ...added.map((record) => createTaskStore(file).update((rows) => {
      rows[0].count++
      rows.push(record)
    })),
  ])
  const [first, ...others] = await store.read()
  assert.equal(first.count, 23)
  assert.deepEqual(others.map((row) => row.turn).sort(), added.map((row) => row.turn).sort())
  assert.deepEqual(await readdir(dirname(file)), ['tasks.json'])
})

test('invalid changes and failing or asynchronous transactions leave the original file intact', async (t) => {
  const { store, file } = await setup(t)
  const seed = task()
  await store.update((rows) => rows.push(seed))
  const bytes = await readFile(file)
  const conflict = new Error('already delegated')
  await assert.rejects(store.update((rows) => { rows.pop(); throw conflict }), (error) => error === conflict)
  await assert.rejects(store.update(async (rows) => { rows.pop() }), TypeError)
  for (const fields of [
    { turn: seed.turn }, { returnId: seed.turn }, { turn: 'not-a-turn' }, { returnId: 'other' },
    { state: 'pending' }, { state: 'submitting', text: '   ' }, { text: undefined },
    { wake: 'yes' }, { digest: 'wrong' }, { created: -1 }, { from: seed.to },
    { returnState: 'queued' }, { returnState: 'submitting', returnText: '' }, { returnState: 'unexpected' },
    { text: '中'.repeat(350_000) }, { returnText: 'a'.repeat(1024 * 1024 + 1) },
  ]) {
    await assert.rejects(store.update((rows) => rows.push(task(fields))), { code: 'tasks_unreadable' })
  }
  assert.deepEqual(await readFile(file), bytes)
  await store.update(([row]) => { row.state = 'active'; delete row.text })
  assert.equal((await store.read())[0].state, 'active')
})

test('malformed and oversized records block both reads and updates without exposing their contents', async (t) => {
  const { store, file } = await setup(t)
  const record = task({ text: 'private-queue' })
  const brokenUtf8 = Buffer.from(JSON.stringify({ version: 1, tasks: [record] }))
  brokenUtf8[brokenUtf8.indexOf(record.text)] = 255
  for (const bad of [
    Buffer.from('{"private-queue"'), brokenUtf8,
    Buffer.from(JSON.stringify({ version: 2, tasks: [record] })),
    Buffer.from(JSON.stringify({ version: 1, tasks: [record, record] })),
    Buffer.from(JSON.stringify({ version: 1, tasks: [record, null] })),
  ]) {
    await writeFile(file, bad)
    let calls = 0
    const check = (error) => error.code === 'tasks_unreadable' && !error.message.includes('private-queue') &&
      !error.message.includes(file) && !('raw' in error)
    await assert.rejects(store.read(), check)
    await assert.rejects(store.update(() => ++calls), check)
    assert.equal(calls, 0)
    assert.deepEqual(await readFile(file), bad)
  }
  const size = 32 * 1024 * 1024 + 1
  await truncate(file, size)
  await assert.rejects(store.read(), { code: 'tasks_unreadable' })
  await assert.rejects(store.update((rows) => rows.pop()), { code: 'tasks_unreadable' })
  assert.equal((await stat(file)).size, size)
})

test('a dangling task file link cannot be mistaken for a new queue', { skip: process.platform === 'win32' }, async (t) => {
  const { store, file } = await setup(t)
  await symlink(file + '.missing', file)
  await assert.rejects(store.read(), { code: 'tasks_unavailable' })
  await assert.rejects(store.update((rows) => rows.push(task())), { code: 'tasks_unavailable' })
})

test('recovery rejects orphan deliveries and inconsistent review relationships', async t => {
  const { store } = await setup(t)
  const audit = { id: turn(), created: Date.now(), phase: 'queued', text: '验收' }
  const row = task({ wake: false, review: true, state: 'cancelled', text: undefined })
  for (const fields of [
    { audit }, { state: 'reviewing' }, { state: 'reviewing', audit: { ...audit, phase: 'completed' } },
    { state: 'active', askBack: true, ask: { ...audit, requestId: 'elicit_1', question: '问题', workId: turn() } },
    { state: 'completed', verdict: 'passed' }, { parent: turn(), supersededBy: turn() }, { attempts: [row.turn] },
  ]) {
    await assert.rejects(store.update(rows => rows.push({ ...row, ...fields })), { code: 'tasks_unreadable' })
  }
  assert.deepEqual(await store.read(), [])
})
