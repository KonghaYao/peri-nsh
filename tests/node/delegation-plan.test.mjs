import assert from 'node:assert/strict'
import test from 'node:test'
import { delegationInstructions, delegationRoster, parseDelegation } from '../../bridge/delegation-plan.mjs'

function workspace() {
  return {
    projects: [
      { id: 'app', title: '小程序', instructions: '需覆盖离线情形' },
      { id: 'site', title: '网站', instructions: '未授权项目说明' },
    ],
    sessions: {
      ceo: { chief: true, project: '' },
      lead: { project: 'app', member: { name: '研发负责人', role: '安排研发', lead: true } },
      qa: { project: 'app', member: { name: '测试', role: '复测' } },
      qa2: { project: 'app', member: { name: '测试', role: '接口检查' } },
      archived: { archived: true, project: 'app', member: { name: '旧会话', role: '已归档', lead: true } },
      other: { project: 'site', member: { name: '外部', role: '未授权的角色' } },
      plain: { project: 'app' },
    },
  }
}

const plan = (...assignments) => JSON.stringify({ assignments })
const roster = delegationRoster(workspace(), 'ceo', [], 'app')
const first = { to: roster[1].alias, task: ' 回归验证 ' }
const second = { to: roster[2].alias, task: '验证接口' }
function rejected(text, members = roster) {
  const result = parseDelegation(text, members)
  assert.ok(result.error)
  assert.equal(result.assignments, undefined)
}

test('CEO requires one selected project, with no unlinked, archived or cross-project recipients', () => {
  const w = workspace()
  assert.deepEqual(delegationRoster(w, 'ceo'), [])
  assert.deepEqual(delegationRoster(w, 'ceo', [], 'missing'), [])
  assert.deepEqual(roster.map(m => m.id), ['lead', 'qa', 'qa2'])
  assert.deepEqual(delegationRoster(w, 'lead', ['ceo']).map(m => m.id), ['qa', 'qa2'])
  assert.deepEqual(delegationRoster(w, 'lead', ['ceo'], 'site'), [])
  for (const id of ['qa', 'plain', 'missing', 'archived']) assert.deepEqual(delegationRoster(w, id, [], 'app'), [])
})

test('recipients never include ancestors and delegation stops at three levels', () => {
  const w = workspace()
  w.sessions.qa.member.lead = true
  w.sessions.qa2.member.lead = true
  w.sessions.dev = { project: 'app', member: { name: '开发', role: '开发' } }
  const leads = delegationRoster(w, 'qa', ['ceo', 'lead'], 'app')
  assert.deepEqual(leads.map(m => m.id), ['qa2', 'dev'])
  rejected(plan({ to: roster[0].alias, task: '回传' }), leads)
  assert.deepEqual(delegationRoster(w, 'qa', ['ceo', 'qa'], 'app'), [])
  assert.deepEqual(delegationRoster(w, 'qa2', ['ceo', 'lead', 'qa'], 'app'), [])
})

test('aliases survive reordering and distinguish namesakes without falling back to a new session', () => {
  assert.deepEqual(parseDelegation(plan(first, second), roster), {
    assignments: [{ to: 'qa', task: '回归验证' }, { to: 'qa2', task: '验证接口' }],
  })
  const w = workspace()
  w.sessions = Object.fromEntries(Object.entries(w.sessions).reverse())
  assert.deepEqual(parseDelegation(plan(first, second), delegationRoster(w, 'ceo', [], 'app')),
    parseDelegation(plan(first, second), roster))
  w.sessions.qa.project = 'site'
  rejected(plan(first), delegationRoster(w, 'ceo', [], 'app'))
  rejected(plan(first), delegationRoster(w, 'ceo', [], 'site'))
  rejected(plan(first), [...roster, { ...roster[1], id: 'impostor' }])
})

test('only a whole final JSON plan is executable, never a quoted plan, example, or tool payload', () => {
  const valid = plan(first)
  assert.deepEqual(parseDelegation(' \n' + valid + '\n', roster).assignments, [{ to: 'qa', task: '回归验证' }])
  assert.deepEqual(parseDelegation('交付说明\n\n共通过 5 项验证。', roster), { assignments: [] })
  assert.deepEqual(parseDelegation('分派给【测试】：请复测', roster), { assignments: [] })
  for (const input of [
    '> ' + valid, '    ' + valid, ' \t' + valid, '以下为示例\n' + valid, valid + ' 解释',
    '\x60\x60\x60json\n' + valid + '\n\x60\x60\x60', valid + valid, JSON.stringify({ role: 'tool', content: valid }),
    { role: 'assistant', content: valid }, '', null, undefined,
  ]) rejected(input)
})

test('invalid plans reject the entire batch, including duplicate JSON keys, recipients and unknown options', () => {
  for (const input of [
    '{"assignments":[],"assignments":[' + JSON.stringify(first) + ']}',
    '{"assignments":[{"to":"bad","t\\u006f":"' + first.to + '","task":"错误"}]}',
    '{"assignments":null}', '{"assignments":{}}', '{"assignments":', plan(), plan(first, first),
    JSON.stringify({ assignments: [first], wake: true }),
    ...[null, [], {}, { ...second, wake: true }, { ...second, to: ['qa2'] },
      ...['qa2', '测试', 'unknown', 'ceo', '__proto__', second.to + ' '].map(to => ({ ...second, to })),
      ...[false, 4, {}, [], null, ' ', '\u0000', '\u200b', '\ud800', '长'.repeat(4097)].map(task => ({ ...second, task })),
    ].map(item => plan(first, item)),
  ]) rejected(input)
})

test('per-plan budget allows six recipients and rejects oversized plans', () => {
  const members = Array.from({ length: 7 }, (_, i) => ({ alias: 'm_' + i, id: 'session-' + i }))
  const tasks = members.map(({ alias }) => ({ to: alias, task: '检查' }))
  assert.equal(parseDelegation(plan(...tasks.slice(0, 6)), members).assignments.length, 6)
  rejected(plan(...tasks), members)
  rejected(plan(...tasks.slice(0, 6).map(item => ({ ...item, task: '长'.repeat(4096) }))), members)
})

test('prompts scope the current planning turn, advertise short aliases and retain the native ask_back form', () => {
  const w = workspace()
  const ceo = delegationInstructions(w, 'ceo', roster)
  assert.ok(ceo.includes(roster[0].alias))
  assert.match(ceo, /本轮必须分派/)
  assert.match(ceo, /禁止再次分派/)
  assert.doesNotMatch(ceo, /未授权|已归档|旧会话/)
  const worker = delegationInstructions(w, 'qa', [])
  assert.match(worker, /需覆盖离线情形/)
  assert.match(worker, /"header":"ask_back"/)
  assert.doesNotMatch(worker, /assignments/)
  assert.match(worker, /不允许分派/)
})
