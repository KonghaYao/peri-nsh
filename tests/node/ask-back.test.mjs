import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCoordinator } from '../../bridge/coordination.mjs'
import { createTurns } from '../../bridge/http/turn.mjs'
import { createTaskStore } from '../../bridge/task-store.mjs'
import { userMessage } from '../../shared/chat-input.mjs'

const newTurn = () => 'turn_input_' + randomUUID()
const ask = (question = '应在哪个环境验证？') => ({ requestId: 'elicit_' + randomUUID(), question })
const answer = '仅验证 staging-42。'

// Persist the dispatch queue across restarts. Only Mini's public operations are
// simulated, including the fact that an elicitation need not change turn status.
async function fixture(t, askBack = true) {
  const dir = await mkdtemp(join(tmpdir(), 'peri-ask-'))
  const task = { from: 'lead', to: 'qa', quest: newTurn(), turn: newTurn(), text: '确认登录', askBack }
  const workspace = {
    projects: [{ id: 'p', title: '开发' }],
    sessions: {
      ceo: { project: '', chief: true },
      lead: { project: 'p', member: { name: '项目首席', lead: true } },
      qa: { project: 'p', member: { name: '测试' } },
    },
  }
  const rows = new Map()
  const f = { task, workspace, submissions: [], answers: [], pending: ask() }
  function record(sessionId, turn, status, result, input) {
    const key = sessionId + '/' + turn
    rows.set(key, { status, input: input ?? rows.get(key)?.input, result })
  }
  record(task.from, task.quest, 'completed', '安排测试', '验证登录流程')
  const transport = {
    async submit({ sessionId, turnId, text }) {
      const turn = 'turn_input_' + turnId
      f.submissions.push({ sessionId, turn, text })
      const existing = rows.has(sessionId + '/' + turn)
      if (!existing) record(sessionId, turn, 'in_progress', undefined, userMessage(turn, text).text)
      return { turnId: turn, existing }
    },
    async inspect({ sessionId, turnId, statusOnly }) {
      const item = rows.get(sessionId + '/' + turnId) ?? { status: 'missing' }
      return statusOnly ? { status: item.status } : item
    },
    async question({ sessionId, turnId }) {
      assert.equal(sessionId, task.to)
      assert.equal(turnId, task.turn)
      return f.pending
    },
    async answerQuestion({ sessionId, turnId, requestId, answer }) {
      if (f.withdraw) f.pending = undefined
      if (requestId !== f.pending?.requestId) return { stale: true }
      f.answers.push({ sessionId, turnId, requestId, answer })
      f.pending = undefined
      return { answered: true }
    },
  }
  async function restart() {
    await f.api?.close()
    f.turns = createTurns(transport)
    f.api = createCoordinator({
      store: createTaskStore(join(dir, 'tasks.json')), workspaces: { read: async () => ({ workspace }) },
      turns: f.turns, transport, prepare: async () => {},
    })
  }
  t.after(async () => {
    await f.api?.close()
    await rm(dir, { recursive: true, force: true })
  })
  async function until(check) {
    let row
    for (let i = 0; i < 10; i++) {
      await f.api.tick()
      row = (await f.api.list()).tasks[0]
      if (check(row)) return row
    }
    assert.fail('Unexpected coordination state ' + JSON.stringify(row))
  }
  await restart()
  await f.api.create(task)
  await until((row) => row.state === 'active')
  return Object.assign(f, {
    restart, until, record, transport,
    phase: (expected) => until((row) => row.ask?.phase === expected),
    reply: (id, text) => record(task.from, id, 'completed', text),
  })
}

test('a busy project lead receives the question once and a restart resumes the exact worker turn', async (t) => {
  const f = await fixture(t)
  const { task, pending } = f
  await f.turns.withSession(task.from, async () => {
    await f.phase('queued')
    await f.api.tick()
    assert.equal(f.submissions.length, 1)
  })
  const { ask: exchange } = await f.phase('active')
  assert.equal(exchange.question, pending.question)
  assert.deepEqual(f.submissions.map(({ sessionId, turn }) => [sessionId, turn]), [
    [task.to, task.turn], [task.from, exchange.id],
  ])
  assert.match(f.submissions[1].text, /^成员追问/)
  assert.ok(f.submissions[1].text.includes(pending.question))
  assert.ok(f.submissions[1].text.includes(task.text))
  await f.restart()
  f.reply(exchange.id, JSON.stringify({ answer }))
  await f.phase('answered')
  await f.restart()
  await f.api.tick()
  f.record(task.to, task.turn, 'completed', '登录成功')
  await f.until((row) => row.state === 'completed')
  assert.deepEqual(f.answers, [{ sessionId: task.to, turnId: task.turn, requestId: pending.requestId, answer }])
  assert.equal(f.submissions.length, 2)
})

test('disabled delegation never contacts the lead and cannot be enabled by replaying a task key', async (t) => {
  const f = await fixture(t, false)
  await assert.rejects(f.api.create({ ...f.task, askBack: true }), { status: 409 })
  for (let i = 0; i < 4; i++) await f.api.tick()
  assert.equal(f.submissions.length, 1)
  assert.deepEqual(f.answers, [])
})

test('manual, ambiguous or malformed answers leave the native prompt open without a second wake', async (t) => {
  for (const reply of ['{"manual":true}', '请使用生产环境', '{"answer":"ok","manual":true}', '{"answer":" "}']) {
    const f = await fixture(t)
    const { ask: exchange } = await f.phase('active')
    f.reply(exchange.id, reply)
    await f.phase('manual')
    await f.restart()
    await f.api.tick()
    await f.api.tick()
    assert.ok(f.pending)
    assert.equal(f.submissions.length, 2)
    assert.deepEqual(f.answers, [])
  }
})

test('a person answering during settlement cannot be overwritten or reported as an automatic reply', async (t) => {
  const f = await fixture(t)
  const { ask: exchange } = await f.phase('active')
  f.withdraw = true
  f.reply(exchange.id, JSON.stringify({ answer }))
  await f.phase('cancelled')
  await f.api.tick()
  assert.equal(f.submissions.length, 2)
  assert.deepEqual(f.answers, [])
})

test('a manual answer before the lead becomes available removes the queued wake', async (t) => {
  const f = await fixture(t)
  await f.turns.withSession(f.task.from, async () => {
    await f.phase('queued')
    f.pending = undefined
  })
  await f.phase('cancelled')
  assert.equal(f.submissions.length, 1)
  assert.deepEqual(f.answers, [])
})

test('revoking the project lead role prevents delivery even after the answering turn was accepted', async (t) => {
  const f = await fixture(t)
  const { ask: exchange } = await f.phase('active')
  f.workspace.sessions.lead.member.lead = false
  f.reply(exchange.id, JSON.stringify({ answer }))
  await f.phase('manual')
  assert.ok(f.pending)
  assert.deepEqual(f.answers, [])
})

test('repeated identical questions with new ids stop before waking the lead a third time', async (t) => {
  const f = await fixture(t)
  for (let i = 0; i < 2; i++) {
    const { ask: exchange } = await f.phase('active')
    f.reply(exchange.id, JSON.stringify({ answer }))
    await f.phase('answered')
    f.pending = ask()
    await f.restart()
  }
  await f.phase('manual')
  assert.equal(f.submissions.length, 3)
  assert.equal(f.answers.length, 2)
  assert.ok(f.pending)
})

test('a new question on the same worker turn never inherits a delayed answer to the preceding one', async (t) => {
  const f = await fixture(t)
  const first = (await f.phase('active')).ask.id
  f.pending = ask('应检查哪个版本？')
  f.reply(first, JSON.stringify({ answer: '过期回复' }))
  const second = (await f.until((row) => row.ask?.phase === 'active' && row.ask.id !== first)).ask.id
  assert.equal(f.answers.length, 0)
  const { requestId } = f.pending
  f.reply(second, '{"answer":"版本 3"}')
  await f.phase('answered')
  assert.deepEqual(f.answers, [{ sessionId: f.task.to, turnId: f.task.turn, requestId, answer: '版本 3' }])
})

test('clarification reads the full confirmed assignment, never its sidebar preview', async t => {
  const f = await fixture(t)
  const long = '服务和项目名称'.repeat(60) + '只允许检查测试环境。'
  f.record(f.task.to, f.task.turn, 'in_progress', undefined, long)
  await f.phase('active')
  assert.ok(f.submissions[1].text.includes(long))
})

test('oversized questions fall back to the original native form without sending a clipped question', async t => {
  const f = await fixture(t)
  f.pending = ask('问'.repeat(4097))
  await f.phase('manual')
  assert.equal(f.submissions.length, 1)
  assert.ok(f.pending)
})

test('a rejected answer or repeated transport failure restores the native form, including after restart', async t => {
  for (const status of [422, 502]) {
    const f = await fixture(t)
    const { ask } = await f.phase('active')
    const keys = []
    f.transport.answerQuestion = async options => {
      keys.push(options.requestId)
      throw Object.assign(new Error('rejected'), { status })
    }
    f.reply(ask.id, JSON.stringify({ answer }))
    await f.api.tick()
    await f.restart()
    await f.phase('manual')
    assert.deepEqual(keys, Array(status === 422 ? 1 : 3).fill(f.pending.requestId))
    assert.equal(f.submissions.length, 2)
  }
})
