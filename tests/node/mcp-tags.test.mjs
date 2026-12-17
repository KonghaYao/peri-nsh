import assert from 'node:assert/strict'
import test from 'node:test'
import { createTags } from '../../bridge/mcp/tags.mjs'

function clockAt(start = 1_000_000) {
  let current = start
  return {
    now: () => current,
    advance(ms) { current += ms },
  }
}

function planInput(overrides = {}) {
  return {
    operation: 'install',
    source: 'https://mcp-market.netlify.app',
    name: '@demo/npm-docs',
    version: '1.4.0',
    config: { command: 'npx', args: ['-y', 'x'], 'x-registry': { registry: 'https://mcp-market.netlify.app' } },
    plan: { kind: 'npm' },
    ...overrides,
  }
}

test('plan tags are short, bound to snapshot fields, and reject tampering', () => {
  const clock = clockAt()
  const tags = createTags({ clock })
  const tag = tags.createPlan(planInput())
  assert.ok(tag.startsWith('mp1.'))
  assert.ok(tag.length < 128)
  const snapshot = tags.readPlan(tag, {
    operation: 'install',
    source: 'https://mcp-market.netlify.app',
    name: '@demo/npm-docs',
    version: '1.4.0',
  })
  assert.equal(snapshot.config.command, 'npx')
  for (const expected of [
    { operation: 'update' },
    { source: 'https://other.example.com' },
    { name: '@demo/other' },
    { version: '9.9.9' },
  ]) {
    assert.throws(() => tags.readPlan(tag, expected), { code: 'mcp_plan_changed', status: 409 })
  }
  const tampered = tag.slice(0, -1) + (tag.endsWith('A') ? 'B' : 'A')
  assert.throws(() => tags.readPlan(tampered), { code: 'mcp_plan_changed' })
  assert.throws(() => tags.readPlan('not-a-tag'), { code: 'mcp_plan_changed' })
})

test('plan tags expire and are isolated across service instances', () => {
  const clock = clockAt()
  const a = createTags({ clock, planTtlMs: 1000 })
  const b = createTags({ clock })
  const tag = a.createPlan(planInput())
  assert.throws(() => b.readPlan(tag), { code: 'mcp_plan_changed' })
  clock.advance(999)
  assert.ok(a.readPlan(tag))
  clock.advance(1)
  assert.throws(() => a.readPlan(tag), { code: 'mcp_plan_changed' })
})

test('plan snapshot storage is bounded and evicts the oldest entries', () => {
  const tags = createTags({ maxPlans: 3 })
  const first = tags.createPlan(planInput({ version: '1.0.0' }))
  const second = tags.createPlan(planInput({ version: '1.0.1' }))
  tags.createPlan(planInput({ version: '1.0.2' }))
  tags.createPlan(planInput({ version: '1.0.3' }))
  assert.throws(() => tags.readPlan(first), { code: 'mcp_plan_changed' })
  assert.ok(tags.readPlan(second))
})

test('entry tags bind localName, fingerprint and operation with short output', () => {
  const tags = createTags()
  const longName = 'A'.repeat(4000)
  const tag = tags.entryTagFor({ localName: longName, fingerprint: 'abc123', operation: 'uninstall' })
  assert.ok(tag.startsWith('me1.'))
  assert.ok(tag.length < 128)
  assert.equal(tags.verifyEntryTag(tag, { localName: longName, fingerprint: 'abc123', operation: 'uninstall' }), true)
  assert.equal(tags.verifyEntryTag(tag, { localName: longName, fingerprint: 'different', operation: 'uninstall' }), false)
  assert.equal(tags.verifyEntryTag(tag, { localName: 'other', fingerprint: 'abc123', operation: 'uninstall' }), false)
  assert.equal(tags.verifyEntryTag(tag, { localName: longName, fingerprint: 'abc123', operation: 'update' }), false)
  assert.equal(tags.verifyEntryTag('tampered', { localName: longName, fingerprint: 'abc123', operation: 'uninstall' }), false)
  const otherService = createTags()
  assert.equal(otherService.verifyEntryTag(tag, {
    localName: longName, fingerprint: 'abc123', operation: 'uninstall',
  }), false)
})

test('cursor handles are short opaque values bound to source and search', () => {
  const clock = clockAt()
  const tags = createTags({ clock, cursorTtlMs: 1000, maxCursors: 2 })
  const upstream = 'very-long-upstream-cursor-' + 'x'.repeat(1000)
  const handle = tags.createCursor({ source: 'https://a.example.com', q: 'docs', cursor: upstream })
  assert.ok(handle.startsWith('mc1.'))
  assert.ok(handle.length < 128)
  assert.equal(handle.includes(upstream), false)
  assert.equal(handle.includes('docs'), false)
  assert.deepEqual(tags.readCursor(handle, { source: 'https://a.example.com', q: 'docs' }), { cursor: upstream })
  assert.throws(() => tags.readCursor(handle, { source: 'https://b.example.com', q: 'docs' }), {
    code: 'invalid_input', status: 400,
  })
  assert.throws(() => tags.readCursor(handle, { source: 'https://a.example.com', q: 'other' }), {
    code: 'invalid_input', status: 400,
  })
  assert.throws(() => tags.readCursor('mc1.unknown', { source: 'https://a.example.com', q: 'docs' }), {
    code: 'invalid_input',
  })
  const second = tags.createCursor({ source: 'https://a.example.com', q: '', cursor: 'u2' })
  const third = tags.createCursor({ source: 'https://a.example.com', q: '', cursor: 'u3' })
  assert.throws(() => tags.readCursor(handle, { source: 'https://a.example.com', q: 'docs' }), {
    code: 'invalid_input',
  })
  assert.equal(tags.readCursor(second, { source: 'https://a.example.com', q: '' }).cursor, 'u2')
  assert.equal(tags.readCursor(third, { source: 'https://a.example.com', q: '' }).cursor, 'u3')
  clock.advance(1000)
  assert.throws(() => tags.readCursor(second, { source: 'https://a.example.com', q: '' }), {
    code: 'invalid_input',
  })
})

test('close clears stored plans and cursors and rejects old handles', () => {
  const tags = createTags()
  const plan = tags.createPlan(planInput())
  const cursor = tags.createCursor({ source: 'https://a.example.com', q: '', cursor: 'u' })
  tags.close()
  assert.throws(() => tags.readPlan(plan), { code: 'mcp_plan_changed' })
  assert.throws(() => tags.readCursor(cursor, { source: 'https://a.example.com', q: '' }), {
    code: 'invalid_input',
  })
})
