import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createCoordinator } from '../../bridge/coordination.mjs'
import { createTurns } from '../../bridge/http/turn.mjs'
import { createTaskStore } from '../../bridge/task-store.mjs'

const turn = () => 'turn_input_' + randomUUID()

// Each bridge has its own foreground readers, scheduler and store instance.
// Only Mini's receipts and the on-disk task file are shared.
async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), 'peri-task-recovery-'))
  const file = join(folder, 'tasks.json')
  const workspace = {
    projects: [{ id: 'p', title: '研发', instructions: '' }],
    sessions: {
      lead: { project: 'p', member: { name: '首席', lead: true } },
      qa: { project: 'p', member: { name: '测试' } },
      dev: { project: 'p', member: { name: '开发' } },
    },
  }
  const quest = turn()
  const receipts = new Map([[quest, { sessionId: 'lead', status: 'completed', input: '准备发布' }]])
  const attempts = [], probes = [], services = []
  const mini = {
    async inspect({ sessionId, turnId, statusOnly }) {
      probes.push({ turnId, statusOnly })
      const found = receipts.get(turnId)
      if (found?.sessionId !== sessionId) return { status: 'missing' }
      return statusOnly ? { status: found.status } : found
    },
    async submit({ sessionId, turnId, text }) {
      const key = 'turn_input_' + turnId
      attempts.push({ sessionId, key, text })
      if (await mini.busy?.(sessionId)) return { busy: true }
      receipts.set(key, { sessionId, status: 'in_progress', input: text })
      return { turnId: key }
    },
  }
  function bridge() {
    const api = createCoordinator({
      store: createTaskStore(file), workspaces: { read: async () => ({ workspace }) },
      transport: mini, turns: createTurns(mini), prepare: async () => {}, interval: 5,
    })
    services.push(api)
    return api
  }
  t.after(async () => {
    await Promise.all(services.map((api) => api.close()))
    await rm(folder, { recursive: true, force: true })
  })
  const add = (api, fields) => api.create({
    from: 'lead', to: 'qa', quest, turn: turn(), text: '检查登录', wake: false, ...fields,
  })
  const row = async (task) => (await createTaskStore(file).read()).find((r) => r.turn === task.turn)
  function complete(task, result) {
    receipts.set(task.turn, { sessionId: task.to, status: 'completed', input: '检查登录', result })
  }
  return { bridge, add, row, complete, mini, attempts, probes, receipts }
}

test('another bridge cannot roll an in-flight POST back to a cancellable queue', { timeout: 8000 }, async (t) => {
  const f = await fixture(t)
  const first = f.bridge(), second = f.bridge()
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  f.mini.busy = async (id) => {
    if (id === 'qa') {
      entered.resolve()
      await release.promise
    }
    return false
  }
  const task = await f.add(first)
  const sending = first.tick()
  let other
  try {
    await entered.promise
    assert.equal((await f.row(task)).state, 'submitting')
    other = await f.add(second, { to: 'dev' })
    await second.tick()
    assert.equal((await f.row(other)).state, 'active')
    await assert.rejects(second.cancel({ turn: task.turn }), { status: 409 })
    assert.equal((await f.row(task)).state, 'submitting')
    assert.ok(!f.probes.some((p) => p.turnId === task.turn))
  } finally {
    release.resolve()
    await sending
  }
  assert.equal((await f.row(task)).state, 'active')
  assert.deepEqual(f.attempts.map((a) => a.key), [task.turn, other.turn])
  f.complete(task, '通过')
  await second.tick()
  assert.equal((await f.row(task)).state, 'completed')
})

async function until(condition) {
  for (let i = 0; i < 300; i++) {
    if (await condition()) return
    await sleep(10)
  }
  assert.fail('scheduler did not reach the expected state')
}

test('an unknown receipt is rechecked without blocking later work or replaying the original', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const api = f.bridge()
  const first = await f.add(api), second = await f.add(api, { text: '检查回滚' })
  await api.tick()
  f.receipts.delete(first.turn)
  await api.tick()
  assert.equal((await f.row(first)).state, 'unknown')
  f.mini.busy = () => true
  await api.tick()
  assert.equal((await f.row(second)).state, 'queued')
  f.mini.busy = () => false
  // Use automatic scans: a manual tick explicitly forces verification.
  const checks = (task) => f.probes.filter((p) => p.turnId === task.turn).length
  const before = checks(first)
  api.start()
  await until(() => checks(second) >= 5)
  assert.equal((await f.row(second)).state, 'active')
  assert.equal((await f.row(first)).state, 'unknown')
  assert.equal(checks(first), before)
  f.complete(first, '原回合结果')
  t.mock.timers.tick(60000)
  await until(async () => (await f.row(first)).state === 'completed')
  assert.equal((await f.row(second)).state, 'active')
  f.complete(second, '回滚通过')
  await until(async () => (await f.row(second)).state === 'completed')
  assert.deepEqual(f.attempts.map((a) => a.key), [first.turn, second.turn, second.turn])
})

test('a final message visible after the terminal status still wakes the sender exactly once', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const api = f.bridge()
  const child = await f.add(api, { wake: true })
  await api.tick()
  f.complete(child)
  await api.tick()
  assert.equal(f.attempts.length, 1)
  await api.close()
  const restarted = f.bridge()
  f.complete(child, '延迟可见的最终答复')
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(60000)
    await restarted.tick()
  }
  const row = await f.row(child)
  assert.equal(row.returnState, 'active')
  assert.deepEqual(f.attempts.map((a) => a.key), [child.turn, row.returnId])
  assert.equal(f.attempts[1].sessionId, 'lead')
  assert.match(f.attempts[1].text, /延迟可见的最终答复/)
})

test('four fruitless final-message reads leave an explained unread result and no automatic wake', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const f = await fixture(t)
  const api = f.bridge()
  const child = await f.add(api, { wake: true })
  await api.tick()
  f.complete(child)
  for (let i = 0; i < 7; i++) {
    t.mock.timers.tick(60000)
    await api.tick()
  }
  const row = await f.row(child)
  assert.equal(row.state, 'completed')
  assert.equal(row.returnState, 'unread')
  assert.ok(row.reason?.trim())
  assert.equal(row.returnId, undefined)
  assert.equal(f.probes.filter((p) => p.turnId === child.turn && !p.statusOnly).length, 4)
  assert.deepEqual(f.attempts.map((a) => a.key), [child.turn])
})
