import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWorkspaceStore } from '../../bridge/workspace.mjs'
import { cleanWorkspace, parseWorkspace, snapshotWorkspace } from '../../shared/workspace.mjs'

const legacy = {
  version: 2,
  projects: [{ id: 'p', title: '软件工厂', instructions: '' }],
  project: 'p',
  profile: '本地用户',
  drafts: {},
  sources: [],
  sessions: { old: { project: 'p', position: 1 }, removed: { project: '' } },
}
const chief = { project: '', chief: true }
const member = { name: '项目负责人', role: '拆解任务\n审核结果', lead: true }
const task = {
  from: 'ceo', to: 'manager', quest: 'turn_input_12345', turn: 'turn_input_23456',
  created: 1700000000000, status: 'completed',
}
const team = {
  ...legacy,
  sessions: { ...legacy.sessions, ceo: chief, manager: { project: 'p', member } },
  tasks: [task],
}

test('version 2 keeps existing ownership, tombstones, and optional team metadata distinct', () => {
  assert.deepEqual(parseWorkspace(snapshotWorkspace(legacy)), legacy)
  const sessions = {
    ...team.sessions,
    qa: { project: 'p', archived: true, member: { name: '证'.repeat(40), role: '', lead: false } },
  }
  const tasks = ['active', 'pending', 'completed', 'failed', 'cancelled', 'unknown'].map((status, i) => ({
    ...task, turn: 'turn_input_' + i, status, to: i === 0 ? 'no-longer-linked' : 'manager',
  }))
  const stored = { ...legacy, sessions, tasks }
  assert.deepEqual(parseWorkspace(snapshotWorkspace(stored)), stored)
})

test('backup and bridge store only session settings and task links, never transcript data', async (t) => {
  const dirty = structuredClone(team)
  dirty.sessions.manager.member.messages = ['PRIVATE']
  dirty.sessions.manager.preview = 'PRIVATE'
  dirty.tasks[0].prompt = 'PRIVATE'
  dirty.tasks[0].result = { text: 'PRIVATE' }
  assert.deepEqual(parseWorkspace(snapshotWorkspace(dirty)), team)

  const cwd = await mkdtemp(join(tmpdir(), 'peri-team-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const file = join(cwd, 'workspace.json')
  const store = createWorkspaceStore({ cwd, file })
  const { revision } = await store.save('', dirty)
  assert.deepEqual(await store.read(), { revision, workspace: team })
  const before = await readFile(file, 'utf8')
  assert.doesNotMatch(before, /PRIVATE/)
  await assert.rejects(store.save(revision, { ...team, tasks: [task, task] }), { code: 'invalid_input' })
  assert.equal(await readFile(file, 'utf8'), before)
})

test('reject ambiguous chiefs and invalid member settings before saving', () => {
  for (const entry of [
    chief, { ...chief, archived: true }, { ...chief, project: 'p' }, { ...chief, member },
    { project: '', member }, { project: 'p', member: null },
    ...[{ name: ' ' }, { name: 'a\nb' }, { name: '人'.repeat(41) }, { role: 'x'.repeat(501) },
      { role: 7 }, { lead: 'yes' }].map((delta) => ({ project: 'p', member: { ...member, ...delta } })),
  ]) {
    const sessions = entry === chief ? { ceo: chief, second: entry } : { other: entry }
    assert.throws(() => cleanWorkspace({ ...legacy, sessions }))
  }
})

test('a task needs distinct sessions, valid turn ids, a unique target turn and a known status', () => {
  for (const tasks of [
    null, {}, [null], [task, { ...task, to: 'another' }],
    ...[{ from: '' }, { to: task.from }, { to: 'x'.repeat(513) }, { from: 'a\nb' },
      { quest: 'bad id' }, { turn: '../turn' }, { turn: 't'.repeat(129) },
      { created: -1 }, { created: 1.2 }, { status: 'maybe' }].map((delta) => [{ ...task, ...delta }]),
  ]) {
    assert.throws(() => cleanWorkspace({ ...team, tasks }), /任务/)
  }
})
