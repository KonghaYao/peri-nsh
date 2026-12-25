import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCoordinator } from '../../bridge/coordination.mjs'
import { delegationRoster } from '../../bridge/delegation-plan.mjs'
import { createTurns } from '../../bridge/http/turn.mjs'
import { createTaskStore } from '../../bridge/task-store.mjs'
import { chatInput, userMessage } from '../../shared/chat-input.mjs'

const pass = evidence => JSON.stringify({ decision: 'pass', summary: '已核实', evidence })
const member = (name, lead = false) => ({ project: 'p', member: { name, lead, role: name + '职责' } })

// The model transport is replaced at its public turn boundary. The coordinator,
// turn locks and the on-disk journal are real and rebuilt on each restart.
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'peri-plan-'))
  const file = join(dir, 'tasks.json')
  const workspace = {
    projects: [{ id: 'p', title: '研发', instructions: '只操作本地文件' }, { id: 'q', title: '其他' }],
    sessions: {
      ceo: { project: '', chief: true },
      lead: member('项目负责人', true), dev: member('开发'), qa: member('测试'),
      other: { project: 'q', member: { name: '项目外成员', role: '外部' } },
    },
  }
  const request = { sessionId: 'ceo', turnId: randomUUID(), text: '开发一个工具', autonomous: 'p' }
  const quest = 'turn_input_' + request.turnId
  const records = new Map(), calls = []
  function save(id, turn, rawInput, result, status = 'completed') {
    records.set(id + '/' + turn, { status, result, rawInput, input: userMessage(turn, rawInput).text })
  }
  const transport = {
    async inspect({ sessionId, turnId, statusOnly, rawInput }) {
      const record = records.get(sessionId + '/' + turnId)
      if (!record) return { status: 'missing' }
      const { status, input, result } = record
      return statusOnly ? { status } : { status, input, result, ...(rawInput && { rawInput: record.rawInput }) }
    },
    async submit({ sessionId, turnId, text }) {
      const turn = 'turn_input_' + turnId
      const existing = records.has(sessionId + '/' + turn)
      calls.push({ id: sessionId, text, turn, finish: result => save(sessionId, turn, text, result) })
      if (!existing) save(sessionId, turn, text, undefined, 'in_progress')
      return { turnId: turn, existing }
    },
  }
  const f = { workspace, request, quest, calls, save, prepare: async () => {} }
  function start() {
    return createCoordinator({
      store: createTaskStore(file), workspaces: { read: async () => ({ workspace }) },
      turns: createTurns(transport), transport, prepare: (...args) => f.prepare(...args),
    })
  }
  async function restart() {
    await f.api?.close()
    f.api = start()
  }
  t.after(async () => {
    await f.api.close()
    await rm(dir, { recursive: true, force: true })
  })
  await restart()
  function plan(...ids) {
    const roster = delegationRoster(workspace, 'ceo', [], 'p')
    return JSON.stringify({ assignments: ids.map(id => ({
      to: roster.find(s => s.id === id)?.alias ?? id, task: '交付 ' + id,
    })) })
  }
  async function submitPlan(text) {
    const input = await f.api.arm(request)
    save('ceo', quest, input.text, text)
    await f.api.tick()
  }
  async function next(id) {
    for (let i = 0; i < 9; i++) {
      const call = calls.find(c => c.id === id && !c.seen)
      if (call) {
        call.seen = true
        return call
      }
      await f.api.tick()
    }
    assert.fail('Missing submission for ' + id + ': ' + JSON.stringify(await f.api.list()))
  }
  return Object.assign(f, { start, restart, plan, submitPlan, next })
}

test('the grant binds one CEO input to one project, preserving attachments but hiding them from the queue', async t => {
  const f = await setup(t)
  const { request, api, quest } = f
  request.text = chatInput(request.turnId, '核对材料', [{ title: '合同', body: '附件正文' }])
  await assert.rejects(api.arm({ ...request, sessionId: 'lead' }), { status: 403 })
  await assert.rejects(api.arm({ ...request, autonomous: 'missing' }), { status: 403 })
  const input = await api.arm(request)
  assert.equal(input.sessionId, request.sessionId)
  assert.deepEqual(userMessage(quest, input.text).files, ['合同'])
  assert.match(input.text, /附件正文/)
  assert.doesNotMatch(input.text, /项目外成员/)
  assert.deepEqual(await api.arm(request), input)
  await assert.rejects(api.arm({ ...request, text: '替换原需求' }), { status: 409 })
  await assert.rejects(api.arm({ ...request, autonomous: 'q' }), { status: 409 })
  f.save('ceo', quest, input.text.replace('附件正文', '内容已换'), f.plan('dev'))
  await api.tick()
  const snapshot = await api.list()
  assert.equal(snapshot.plans.length, 1)
  assert.equal(snapshot.plans[0].state, 'failed')
  assert.doesNotMatch(JSON.stringify(snapshot), /附件正文|内容已换|合同/)
  assert.deepEqual(snapshot.tasks, [])
})

test('an existing turn cannot acquire a retroactive grant, even with valid assignments in its answer', async t => {
  const f = await setup(t)
  f.save('ceo', f.quest, f.request.text, f.plan('lead'))
  await assert.rejects(f.api.arm(f.request), { status: 409 })
  await f.api.tick()
  assert.deepEqual(f.calls, [])
})

test('changed authority, a new recipient or an invalid target rejects the entire pending batch', async t => {
  for (const mode of ['archived', 'revoked', 'promoted', 'new', 'outside', 'failed', 'cancelled', 'prose']) {
    const f = await setup(t)
    const input = await f.api.arm(f.request)
    const sessions = f.workspace.sessions
    if (mode === 'new') sessions.late = member('新增成员')
    const target = mode === 'new' ? 'late' : mode === 'outside' ? 'other' : 'dev'
    const plan = mode === 'prose' ? '分派给【开发】：未经授权' : f.plan('lead', target)
    if (mode === 'archived') sessions.dev.archived = true
    if (mode === 'revoked') sessions.ceo.chief = false
    if (mode === 'promoted') sessions.dev.member.lead = true
    f.save('ceo', f.quest, input.text, plan, ['failed', 'cancelled'].includes(mode) ? mode : 'completed')
    await f.restart()
    await f.api.tick()
    await f.api.tick()
    const { tasks, plans } = await f.api.list()
    assert.equal(plans[0].state, 'failed', mode)
    assert.deepEqual(tasks, [], mode)
    assert.deepEqual(f.calls, [], mode)
  }
})

test('only a planning turn can fan out, and competing recoveries cannot duplicate work or final delivery', async t => {
  const f = await setup(t)
  const input = await f.api.arm(f.request)
  f.save('ceo', f.quest, input.text, f.plan('lead'))
  await f.restart()
  async function race() {
    const other = f.start()
    try {
      await Promise.all([other.tick(), f.api.tick()])
    } finally {
      await other.close()
    }
  }
  await race()
  const lead = await f.next('lead')
  assert.equal(f.calls.length, 1)
  await assert.rejects(f.api.create({
    from: 'ceo', to: 'qa', quest: f.quest, turn: 'turn_input_' + randomUUID(), text: '额外任务',
  }), { status: 409 })
  lead.finish(f.plan('dev', 'qa'))
  await race()
  const dev = await f.next('dev'), qa = await f.next('qa')
  const { tasks } = await f.api.list()
  assert.equal(tasks.length, 3)
  assert.ok(tasks.every(row => row.autonomous && row.review && row.root === f.quest))
  assert.ok(tasks.filter(row => row.from === 'lead').every(row => row.parent === lead.turn && row.quest === lead.turn))
  dev.finish('候选版')
  const first = await f.next('lead')
  first.finish(JSON.stringify({ decision: 'rework', reason: '缺少边界测试' }))
  const retry = await f.next('dev')
  assert.match(retry.text, /缺少边界测试/)
  retry.finish('修正版本已测')
  const revised = await f.next('lead')
  assert.match(revised.text, /修正版本已测/)
  revised.finish(pass('修正证据'))
  await f.restart()
  await f.api.tick()
  await f.api.tick()
  assert.equal(f.calls.filter(c => c.id === 'ceo').length, 0)
  qa.finish('独立复测通过')
  const check = await f.next('lead')
  check.finish(pass('质量证据'))
  const audit = await f.next('ceo')
  for (const value of ['修正版本已测', '独立复测通过', '修正证据', '质量证据']) assert.ok(audit.text.includes(value))
  audit.finish(pass('主管证据'))
  await f.api.tick()
  await race()
  await f.restart()
  const final = await f.next('ceo')
  assert.match(final.text, /^项目交付/)
  for (const value of ['主管证据', '修正版本已测', '独立复测通过']) assert.ok(final.text.includes(value))
  assert.doesNotMatch(final.text, /候选版/)
  final.finish('用户可查看的最终交付')
  await f.api.tick()
  await f.restart()
  await f.api.arm(f.request)
  await f.api.tick()
  const snapshot = await f.api.list()
  assert.equal(snapshot.plans[0].state, 'completed')
  assert.equal(snapshot.tasks.length, 3)
  assert.equal(f.calls.filter(c => c.id === 'ceo').length, 2)
  assert.equal(f.calls.length, new Set(f.calls.map(c => c.turn)).size)
})

test('a worker cannot delegate without the original grant, even if promoted during execution', async t => {
  for (const promoted of [false, true]) {
    const f = await setup(t)
    await f.submitPlan(f.plan('dev'))
    const dev = await f.next('dev')
    f.workspace.sessions.dev.member.lead = promoted
    dev.finish(f.plan('qa'))
    await f.api.tick()
    await f.api.tick()
    const { tasks, plans } = await f.api.list()
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].state, 'failed')
    assert.equal(plans[0].state, 'failed')
    assert.equal(f.calls.length, 1)
  }
})

test('explicit replacement of a cancelled subtask stays in the original project and final delivery', async t => {
  const f = await setup(t)
  await f.submitPlan(f.plan('lead'))
  const lead = await f.next('lead')
  lead.finish(f.plan('dev'))
  await f.api.tick()
  const failed = (await f.api.list()).tasks.find(t => t.to === 'dev')
  await f.api.cancel(failed)
  const replacement = await f.api.create({
    from: 'lead', to: 'dev', turn: 'turn_input_' + randomUUID(),
    quest: lead.turn, replaces: failed.turn, text: '补测',
  })
  assert.equal(replacement.root, f.quest)
  assert.equal(replacement.parent, lead.turn)
  assert.ok(replacement.review && replacement.autonomous)
  await f.restart()
  const dev = await f.next('dev')
  dev.finish('补测完整交付')
  const check = await f.next('lead')
  check.finish(pass('测试结果'))
  const supervisor = await f.next('ceo')
  supervisor.finish(pass('复查通过'))
  const summary = await f.next('ceo')
  assert.match(summary.text, /补测完整交付/)
  assert.ok(!summary.text.includes(failed.turn))
})

test('a missing final response or unsolicited new plan cannot count as project delivery', async t => {
  for (const mode of ['empty', 'plan']) {
    const f = await setup(t)
    await f.submitPlan(f.plan('dev'))
    const dev = await f.next('dev')
    dev.finish('测试交付')
    const audit = await f.next('ceo')
    audit.finish(pass('测试结果'))
    const final = await f.next('ceo')
    final.finish(mode === 'empty' ? '' : f.plan('qa'))
    for (let i = 0; i < 6; i++) await f.api.tick()
    const { tasks, plans } = await f.api.list()
    assert.equal(tasks.length, 1)
    assert.equal(tasks[0].verdict, 'passed')
    assert.equal(plans[0].state, 'failed', mode)
    assert.equal(f.calls.length, 3)
  }
})

test('project rules changed during preparation invalidate the grant before the worker receives it', async t => {
  const f = await setup(t)
  await f.submitPlan(f.plan('dev'))
  f.prepare = async () => { f.workspace.projects[0].instructions = '授权已变更' }
  await f.api.tick()
  const { tasks, plans } = await f.api.list()
  assert.equal(tasks[0].state, 'failed')
  assert.equal(plans[0].state, 'failed')
  assert.equal(f.calls.length, 0)
})

test('a missing opener or delayed final answer is not an executable plan', async t => {
  const f = await setup(t)
  const input = await f.api.arm(f.request)
  await f.api.tick()
  f.save('ceo', f.quest, input.text, f.plan('dev'), 'in_progress')
  await f.api.tick()
  f.save('ceo', f.quest, input.text, '')
  await f.api.tick()
  assert.equal((await f.api.list()).plans[0].state, 'pending')
  assert.deepEqual((await f.api.list()).tasks, [])
  await f.restart()
  f.save('ceo', f.quest, input.text, f.plan('lead'))
  await f.api.tick()
  await f.next('lead')
  assert.deepEqual(f.calls.map(c => c.id), ['lead'])
})

test('cancelling the parent blocks late nested plans, without cancelling active work', async t => {
  const f = await setup(t)
  f.workspace.sessions.dev.member.lead = true
  await f.submitPlan(f.plan('lead'))
  const lead = await f.next('lead')
  lead.finish(f.plan('dev'))
  const dev = await f.next('dev')
  await f.api.cancel(lead)
  dev.finish(f.plan('qa'))
  await f.api.tick()
  const { tasks, plans } = await f.api.list()
  assert.equal(tasks.length, 2)
  assert.equal(plans[0].state, 'failed')
  assert.equal(tasks.find(t => t.to === 'dev').state, 'failed')
  assert.equal(f.calls.length, 2)
})

test('a disappearing delivery stops final assembly and preserves the individual verdict', async t => {
  const f = await setup(t)
  await f.submitPlan(f.plan('dev'))
  const dev = await f.next('dev')
  dev.finish('已完成')
  const audit = await f.next('ceo')
  audit.finish(pass('记录'))
  await f.api.tick()
  f.save('dev', dev.turn, '原始任务', undefined, 'missing')
  await f.api.tick()
  await f.restart()
  const { tasks, plans } = await f.api.list()
  assert.equal(tasks[0].verdict, 'passed')
  assert.equal(plans[0].state, 'failed')
  assert.equal(f.calls.length, 2)
})
