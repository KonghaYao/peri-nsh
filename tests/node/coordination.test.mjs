import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCoordinator } from '../../bridge/coordination.mjs'
import { createTurns } from '../../bridge/http/turn.mjs'
import { createTaskStore } from '../../bridge/task-store.mjs'
import { chatInput } from '../../shared/chat-input.mjs'

const newTurn = () => 'turn_input_' + randomUUID()
const quest = newTurn()
const job = (to = 'qa', text = '检查登录') => ({ from: 'ceo', to, quest, text, turn: newTurn(), wake: false })

// Only the Mini boundary is simulated. A restart replaces the coordinator,
// session locks and file store, keeping Mini's accepted inputs intact.
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'peri-coordination-'))
  const file = join(dir, 'tasks.json')
  const workspace = {
    projects: [{ id: 'p', title: '开发', instructions: '' }, { id: 'q', title: '运营', instructions: '' }],
    sessions: {
      ceo: { project: '', chief: true },
      lead: { project: 'p', member: { name: '项目首席', role: '', lead: true } },
      qa: { project: 'p', member: { name: '测试', role: '' } },
      dev: { project: 'p', member: { name: '开发', role: '' } },
      other: { project: 'q', member: { name: '运营', role: '' } },
    },
  }
  const receipts = new Map()
  const key = (sessionId, turn) => sessionId + '/' + turn
  function record(sessionId, turn, status, result, input = '原始请求') {
    receipts.set(key(sessionId, turn), { status, input, result })
  }
  record('ceo', quest, 'completed', '提议分工')
  const calls = []
  const busy = new Set()
  const transport = {
    async inspect({ sessionId, turnId, statusOnly }) {
      const item = receipts.get(key(sessionId, turnId)) ?? { status: 'missing' }
      return statusOnly ? { status: item.status } : item
    },
    async submit({ sessionId, turnId, text }) {
      const turn = 'turn_input_' + turnId
      calls.push({ sessionId, turn, text })
      if (busy.has(sessionId)) return { busy: true }
      const existing = receipts.has(key(sessionId, turn))
      if (!existing) record(sessionId, turn, 'in_progress', undefined, text)
      return { turnId: turn, existing }
    },
  }
  const f = { workspace, transport, calls, busy, record, prepare: async () => {} }
  async function restart() {
    await f.api?.close()
    f.store = createTaskStore(file)
    f.turns = createTurns(transport)
    f.api = createCoordinator({
      store: f.store, workspaces: { read: async () => ({ workspace }) },
      turns: f.turns, transport, prepare: (...args) => f.prepare(...args),
    })
  }
  t.after(async () => {
    await f.api.close()
    await rm(dir, { recursive: true, force: true })
  })
  await restart()
  async function row(task) {
    return (await f.api.list()).tasks.find((item) => item.turn === task.turn)
  }
  async function advance(task, expected, field = 'state') {
    for (let n = 0; n < 5; n++) {
      await f.api.tick()
      const current = await row(task)
      if (current?.[field] === expected) return current
    }
    assert.fail('Expected ' + field + '=' + expected + ', got ' + JSON.stringify(await row(task)))
  }
  return Object.assign(f, { restart, row, advance })
}

test('dispatch checks chief authority, project scope, archives and the actual source Quest', async (t) => {
  const f = await fixture(t)
  const local = { ...job(), from: 'lead', quest: newTurn() }
  f.record('lead', local.quest, 'completed', '安排测试')
  const ordinary = { ...job('lead'), from: 'qa', quest: newTurn() }
  f.record('qa', ordinary.quest, 'completed', '普通成员的请求')
  f.workspace.sessions.dev.archived = true
  for (const invalid of [
    ordinary, { ...local, to: 'other' }, { ...local, to: 'lead' },
    job('dev'), job('removed'), { ...local, quest }, { ...job(), quest: newTurn() },
  ]) await assert.rejects(f.api.create(invalid))
  assert.deepEqual((await f.api.list()).tasks, [])
  await f.api.create(local)
  await f.api.create(job('other'))
  f.workspace.sessions.qa.archived = true
  await f.api.tick()
  assert.deepEqual(f.calls.map((c) => c.sessionId), ['other'])
})

test('concurrent confirmations and replay use one immutable key, including after restart', async (t) => {
  const f = await fixture(t)
  const task = job()
  task.text = chatInput(task.turn.slice('turn_input_'.length), task.text, [], 'private instructions')
  const confirmed = await Promise.all([f.api.create(task), f.api.create({ ...task })])
  assert.deepEqual(confirmed.map((r) => r.turn), [task.turn, task.turn])
  assert.equal((await f.api.list()).tasks.length, 1)
  for (const patch of [{ text: 'different' }, { to: 'dev' }, { wake: true }]) {
    await assert.rejects(f.api.create({ ...task, ...patch }), { status: 409 })
  }
  await f.restart()
  await f.advance(task, 'active')
  await f.restart()
  await f.api.create(task)
  await f.api.tick()
  assert.deepEqual(f.calls, [{ sessionId: task.to, turn: task.turn, text: task.text }])
  assert.doesNotMatch(JSON.stringify(await f.store.read()), /private instructions/)
  f.record(task.to, task.turn, 'completed', 'result')
  const finished = await f.advance(task, 'completed')
  assert.equal(finished.returnState, 'unread')
  await f.api.read({ turn: task.turn })
  await f.restart()
  await f.api.tick()
  assert.equal((await f.row(task)).returnState, 'read')
  assert.equal(f.calls.length, 1)
})

test('different recipients run together, each recipient keeps FIFO through a required action', async (t) => {
  const f = await fixture(t)
  const a = job(), b = job('qa', '检查回滚'), c = job('dev', '修复入口')
  for (const task of [a, b, c]) await f.api.create(task)
  // Neither recipient can pass prepare until the other has entered it.
  const both = Promise.withResolvers(), entered = new Set()
  f.prepare = async (sessionId) => {
    entered.add(sessionId)
    if (entered.size === 2) both.resolve()
    await both.promise
  }
  await f.advance(a, 'active')
  await f.advance(c, 'active')
  assert.deepEqual(f.calls.map((c) => c.turn).sort(), [a.turn, c.turn].sort())
  assert.equal((await f.row(b)).state, 'queued')
  f.record(a.to, a.turn, 'waiting')
  f.record(c.to, c.turn, 'completed', '修复完成')
  await f.advance(a, 'waiting')
  await f.advance(c, 'completed')
  assert.equal((await f.row(b)).state, 'queued')
  f.record(a.to, a.turn, 'completed', '登录通过')
  await f.advance(b, 'active')
  assert.deepEqual(f.calls.filter((c) => c.sessionId === 'qa').map((c) => c.turn), [a.turn, b.turn])
})

test('restart consults the exact durable receipt after a crash between acceptance and local commit', async (t) => {
  const f = await fixture(t)
  const task = job()
  await f.api.create(task)
  await f.store.update((tasks) => { tasks[0].state = 'submitting' })
  f.record(task.to, task.turn, 'completed', 'done', task.text)
  await f.restart()
  assert.equal((await f.advance(task, 'completed')).returnState, 'unread')
  assert.deepEqual(f.calls, [])
})

test('a foreground reader and Mini busy both postpone delivery, cancellation only removes queued work', async (t) => {
  const f = await fixture(t)
  const a = job(), b = job('qa', '取消本项')
  await f.api.create(a)
  await f.api.create(b)
  await f.turns.withSession('qa', () => f.api.tick())
  assert.equal(f.calls.length, 0)
  f.busy.add('qa')
  await f.api.tick()
  assert.equal((await f.row(a)).state, 'queued')
  await f.api.cancel({ turn: b.turn })
  f.busy.clear()
  await f.advance(a, 'active')
  await assert.rejects(f.api.cancel({ turn: a.turn }))
  f.record(a.to, a.turn, 'completed', 'done')
  await f.advance(a, 'completed')
  await f.api.tick()
  assert.equal((await f.row(b)).state, 'cancelled')
  assert.deepEqual(f.calls.map((c) => c.turn), [a.turn, a.turn])
})

test('one completed child result wakes the original chief once, even across restarts', async (t) => {
  const f = await fixture(t)
  const task = { ...job(), wake: true }
  await f.api.create(task)
  await f.advance(task, 'active')
  f.record(task.to, task.turn, 'completed', 'exact child result')
  f.record(task.to, newTurn(), 'completed', 'unrelated later answer')
  const release = Promise.withResolvers()
  f.transport.send = async ({ sessionId }) => {
    await release.promise
    return { sessionId, text: '普通聊天', stopReason: 'end_turn' }
  }
  const response = Object.assign(new EventEmitter(), {
    writeHead() {}, flushHeaders() {}, end(data) { this.frame = JSON.parse(data) },
  })
  const chat = f.turns.send({ sessionId: task.from, text: '普通问题', turnId: randomUUID() }, response)
  try {
    await f.advance(task, 'completed')
    await f.api.tick()
    assert.equal((await f.row(task)).returnState, 'queued')
    assert.equal(f.calls.length, 1)
  } finally {
    release.resolve()
    await chat
  }
  assert.equal(response.frame.text, '普通聊天')
  await f.restart()
  await f.advance(task, 'active', 'returnState')
  const [, wake] = f.calls
  assert.equal(wake.sessionId, task.from)
  assert.notEqual(wake.turn, task.turn)
  assert.match(wake.text, /exact child result/)
  assert.doesNotMatch(wake.text, /unrelated later answer/)
  await f.restart()
  f.record(task.from, wake.turn, 'completed', '已收到')
  await f.advance(task, 'completed', 'returnState')
  await f.restart()
  await f.api.tick()
  assert.equal(f.calls.length, 2)
  assert.equal((await f.api.list()).tasks.length, 1)
})

test('cancelling while prepare is in flight cannot be undone by the late prepare result', async (t) => {
  const f = await fixture(t)
  const task = { ...job(), wake: true }
  await f.api.create(task)
  f.prepare = async () => { await f.api.cancel({ turn: task.turn }) }
  await f.api.tick()
  await f.restart()
  await f.api.tick()
  assert.equal((await f.row(task)).state, 'cancelled')
  assert.equal(f.calls.length, 0)
  assert.equal((await f.store.read())[0].text, undefined)
})

test('revoking access during workspace preparation also blocks delivery', async (t) => {
  const f = await fixture(t)
  const task = job()
  await f.api.create(task)
  f.prepare = async () => { f.workspace.sessions.qa.archived = true }
  await f.advance(task, 'failed')
  assert.deepEqual(f.calls, [])
})

test('a lost POST response or failed lookup never authorizes a second submission', async (t) => {
  const f = await fixture(t)
  const task = { ...job(), wake: true }
  const { submit, inspect } = f.transport
  f.transport.submit = async (input) => {
    await submit(input)
    throw Object.assign(new Error('lost receipt after commit'), { code: 'INPUT_UNCONFIRMED' })
  }
  await f.api.create(task)
  await f.advance(task, 'submitting')
  await f.restart()
  f.transport.inspect = async () => { throw new Error('offline') }
  await assert.rejects(f.api.tick(), /offline/)
  assert.equal((await f.row(task)).state, 'submitting')
  f.transport.inspect = inspect
  await f.advance(task, 'active')
  f.record(task.to, task.turn, 'completed', 'report')
  const { returnId } = await f.advance(task, 'submitting', 'returnState')
  await f.restart()
  f.record(task.from, returnId, 'completed', 'received')
  await f.advance(task, 'completed', 'returnState')
  assert.deepEqual(f.calls.map((c) => c.turn), [task.turn, returnId])
  assert.equal((await f.store.read())[0].returnText, undefined)
})

test('an unconfirmed submission missing in Mini retries the original payload and key only', async (t) => {
  const f = await fixture(t)
  const task = job()
  const { submit } = f.transport
  let first
  f.transport.submit = async ({ sessionId, turnId, text }) => {
    first = { sessionId, turn: 'turn_input_' + turnId, text }
    throw Object.assign(new Error('request interrupted'), { code: 'INPUT_UNCONFIRMED' })
  }
  await f.api.create(task)
  await f.advance(task, 'submitting')
  f.transport.submit = submit
  await f.restart()
  await f.advance(task, 'active')
  assert.deepEqual(f.calls, [first])
  f.record(task.to, task.turn, 'missing')
  await f.advance(task, 'unknown')
  await f.restart()
  await f.api.tick()
  assert.equal(f.calls.length, 1)
  f.record(task.to, task.turn, 'completed', 'done')
  await f.advance(task, 'completed')
})

test('rejected, cancelled and failed work cannot wake a parent or be resubmitted on restart', async (t) => {
  const f = await fixture(t)
  const tasks = ['qa', 'dev', 'other'].map((to) => ({ ...job(to), wake: true }))
  const { submit } = f.transport
  f.transport.submit = async (input) => {
    if (input.sessionId !== 'other') return submit(input)
    throw Object.assign(new Error('invalid'), { code: 'INPUT_REJECTED' })
  }
  for (const task of tasks) await f.api.create(task)
  await f.advance(tasks[2], 'failed')
  f.record('qa', tasks[0].turn, 'cancelled')
  f.record('dev', tasks[1].turn, 'failed')
  await f.advance(tasks[0], 'cancelled')
  await f.advance(tasks[1], 'failed')
  await f.restart()
  await f.api.tick()
  const { tasks: rows } = await f.api.list()
  assert.ok(rows.every((row) => !row.returnId))
  assert.equal(f.calls.length, 2)
})

test('a project lead forwarding a received Quest preserves the exact parent delegation', async (t) => {
  const f = await fixture(t)
  const parent = job('lead')
  await f.api.create(parent)
  await f.advance(parent, 'active')
  f.record('lead', parent.turn, 'completed', '请测试登录')
  await f.advance(parent, 'completed')
  const child = { ...job(), from: 'lead', quest: parent.turn }
  await f.api.create(child)
  await f.restart()
  assert.equal((await f.row(child)).parent, parent.turn)
})

const approve = evidence => JSON.stringify({ decision: 'pass', evidence, summary: '已核对' })
const rework = reason => JSON.stringify({ decision: 'rework', reason })

async function completeWork(f, task, output) {
  const { workId } = await f.advance(task, 'active')
  f.record(task.to, workId, 'completed', output, task.text)
  await f.api.tick()
  return f.row(task)
}

async function grade(f, task, verdict) {
  const { audit } = await f.advance(task, 'reviewing')
  await f.api.tick()
  assert.equal((await f.row(task)).audit.phase, 'active')
  f.record(task.from, audit.id, 'completed', verdict)
  await f.api.tick()
  return f.row(task)
}

test('only confirmed children count, review waits for every branch, and results roll up through direct supervisors', async t => {
  const f = await fixture(t)
  const parent = { ...job('lead', '发布检查'), review: true }
  const child = to => ({ ...job(to), from: 'lead', quest: parent.turn, wake: true })
  const a = child('qa'), b = child('dev')
  await f.api.create(parent)
  const plan = await completeWork(f, parent, '1. 分派给【测试】：验证\n- 分派给【开发】: 改进')
  assert.equal(plan.children.missing, 2)
  await f.api.tick()
  assert.equal(f.calls.length, 1)
  const first = await f.api.create(a)
  assert.equal(first.review, true)
  assert.equal(first.wake, false)
  await completeWork(f, a, '检查完成')
  const done = await grade(f, a, approve('证据 A'))
  assert.equal(done.parent, parent.turn)
  await f.restart()
  await f.api.tick()
  assert.deepEqual((await f.row(parent)).children, { total: 1, passed: 1, missing: 1, blocked: 0 })
  await f.api.create(b)
  await completeWork(f, b, '实现完成')
  assert.equal((await f.row(parent)).state, 'children')
  await grade(f, b, approve('证据 B'))
  const result = await grade(f, parent, approve('版本已验证'))
  assert.equal(result.verdict, 'passed')
  assert.equal(result.returnState, 'unread')
  assert.equal((await f.api.read(parent)).returnState, 'read')
  const audits = f.calls.filter(c => c.text.startsWith('任务验收'))
  assert.deepEqual(audits.map(c => c.sessionId), ['lead', 'lead', 'ceo'])
  assert.match(audits[2].text, /证据 A.*证据 B/)
  assert.equal((await f.api.list()).tasks.length, 3)
  await assert.rejects(f.api.create(child('qa')), { status: 409 })
  await assert.rejects(f.api.create({ ...job(), quest: result.audit.id }), { status: 409 })
})

test('waiving a suggestion cannot bypass a failed or cancelled child, but explicit replacement can repair it', async t => {
  const f = await fixture(t)
  const parent = { ...job('lead'), review: true }
  const child = { ...job('qa'), from: 'lead', quest: parent.turn }
  await f.api.create(parent)
  await completeWork(f, parent, '分派给【测试】：验证\n分派给【开发】：改进')
  await f.api.create(child)
  await f.api.cancel(child)
  const waiting = await f.api.resume({ turn: parent.turn, waive: parent.turn })
  assert.deepEqual(waiting.children, { total: 1, passed: 0, missing: 0, blocked: 1 })
  await assert.rejects(f.api.resume(parent), { status: 409 })
  await f.api.tick()
  assert.equal((await f.row(parent)).state, 'children')
  const unrelated = { ...child, text: '其他检查', turn: newTurn() }
  await f.api.create(unrelated)
  await completeWork(f, unrelated, '检查完成')
  await grade(f, unrelated, approve('另一项证据'))
  assert.equal((await f.row(parent)).children.blocked, 1)
  const replacement = { ...child, turn: newTurn(), replaces: child.turn }
  await assert.rejects(f.api.create({ ...replacement, to: 'dev' }), { status: 409 })
  await f.api.create(replacement)
  await assert.rejects(f.api.create({ ...replacement, turn: newTurn() }), { status: 409 })
  await completeWork(f, replacement, '完成验证')
  await grade(f, replacement, approve('检查记录'))
  assert.equal((await f.row(child)).supersededBy, replacement.turn)
  assert.equal((await grade(f, parent, approve('交付'))).state, 'completed')
})

test('invalid decisions pause without retry or completion and manual resume rechecks only the result', async t => {
  const f = await fixture(t)
  const task = { ...job(), review: true }
  await f.api.create(task)
  await completeWork(f, task, '成员自报通过')
  const invalid = ['通过', '{}', approve(' '), rework(''), '{"decision":"pass","evidence":"x","summary":"ok","reason":"redo"}']
  for (const value of invalid) {
    const paused = await grade(f, task, value)
    assert.equal(paused.state, 'paused')
    assert.equal(paused.evidence, undefined)
    await f.restart()
    await f.api.tick()
    assert.equal((await f.row(task)).state, 'paused')
    await f.api.resume(task)
  }
  const passed = await grade(f, task, approve('记录 14'))
  assert.equal(passed.exchanges.length, invalid.length)
  assert.equal(passed.reworks, 0)
  assert.equal(f.calls.filter(c => c.sessionId === task.to).length, 1)
})

test('rework keeps the root key and original input, stops after two unchanged results or four returns', async t => {
  for (const changes of [false, true]) {
    const f = await fixture(t)
    const task = { ...job(), review: true }
    await f.api.create(task)
    const limit = changes ? 4 : 3
    for (let i = 1; i <= limit; i++) {
      await completeWork(f, task, changes ? '版本 ' + i : '没有变化')
      const result = await grade(f, task, rework('需要修改 ' + i))
      assert.equal(result.turn, task.turn)
      if (i < limit) {
        assert.equal(result.state, 'queued')
        assert.notEqual(result.workId, task.turn)
        await f.restart()
      } else {
        assert.equal(result.state, 'paused')
        assert.equal(result.reworks, limit - 1)
      }
    }
    assert.equal((await f.api.list()).tasks.length, 1)
    assert.equal(f.calls.filter(c => c.text.startsWith('任务返工')).length, limit - 1)
    assert.equal((await f.api.cancel(task)).state, 'cancelled')
  }
})

test('an unconfirmed late child cannot race an already queued audit or be created from the audit turn', async t => {
  const f = await fixture(t)
  const parent = { ...job('lead'), review: true }
  await f.api.create(parent)
  await completeWork(f, parent, '已交付')
  const queued = await f.advance(parent, 'reviewing')
  await assert.rejects(f.api.create({ ...job(), from: 'lead', quest: parent.turn }), { status: 409 })
  assert.equal(queued.audit.phase, 'queued')
  assert.equal((await f.api.cancel(parent)).state, 'cancelled')
  await f.api.tick()
  assert.equal(f.calls.length, 1)
})

test('two suggestions for the same member require separate dispatches or an explicit waiver', async t => {
  const f = await fixture(t)
  const root = { ...job('lead'), review: true }
  await f.api.create(root)
  const plan = await completeWork(f, root, '分派给【测试】：冒烟\n分派给【测试】：回归')
  assert.equal(plan.children.missing, 2)
  const child = { ...job('qa', '冒烟'), from: 'lead', quest: root.turn }
  await f.api.create(child)
  await completeWork(f, child, '冒烟结果')
  await grade(f, child, approve('已验证冒烟'))
  await f.api.tick()
  const waiting = await f.row(root)
  assert.equal(waiting.state, 'children')
  assert.equal(waiting.children.missing, 1)
  const second = { ...child, turn: newTurn(), text: '回归' }
  await f.api.create(second)
  await completeWork(f, second, '回归结果')
  await grade(f, second, approve('已验证回归'))
  assert.equal((await grade(f, root, approve('已核实两项'))).children.passed, 2)
})

test('nested supervisors settle bottom up after a restart without skipping the middle level', async t => {
  const f = await fixture(t)
  f.workspace.sessions.dev.member.lead = true
  const root = { ...job('lead'), review: true }
  const middle = { ...job('dev'), from: 'lead', quest: root.turn }
  const leaf = { ...job('qa'), from: 'dev', quest: middle.turn }
  for (const [task, message] of [[root, '分派给【开发】：修复'], [middle, '分派给【测试】：核验'], [leaf, '测试记录']]) {
    assert.equal((await f.api.create(task)).review, true)
    await completeWork(f, task, message)
  }
  await f.restart()
  await grade(f, leaf, approve('记录一'))
  assert.equal((await f.row(root)).state, 'children')
  await grade(f, middle, approve('记录二'))
  await f.restart()
  await grade(f, root, approve('记录三'))
  assert.deepEqual(f.calls.filter(c => c.text.startsWith('任务验收')).map(c => c.sessionId), ['dev', 'lead', 'ceo'])
  assert.match(f.calls.at(-1).text, /记录二/)
  assert.doesNotMatch(f.calls.at(-1).text, /记录一/)
})

test('resuming a delayed final answer discovers proposals before any supervisor review', async t => {
  const f = await fixture(t)
  const root = { ...job('lead'), review: true }
  await f.api.create(root)
  await completeWork(f, root, '')
  await f.advance(root, 'paused')
  await f.restart()
  f.record('lead', root.turn, 'completed', '分派给【测试】：请验证', root.text)
  await f.api.resume(root)
  await f.api.tick()
  assert.equal((await f.row(root)).children.missing, 1)
  assert.equal(f.calls.length, 1)
  await assert.rejects(f.api.resume(root), { status: 409 })
  await assert.rejects(f.api.resume({ turn: root.turn, waive: newTurn() }), { status: 409 })
  await f.api.resume({ turn: root.turn, waive: root.turn })
  assert.equal((await grade(f, root, approve('已由首席直接确认'))).state, 'completed')
})
