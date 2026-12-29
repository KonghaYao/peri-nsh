import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import test from 'node:test'
import { createTransport } from '../../bridge/managed/transport.mjs'

const turnId = 'turn_input_' + randomUUID()
const requestId = 'elicit_' + randomUUID()
const question = '这次测试使用哪个环境？'
const answer = '只检查 staging-42。'
const field = { type: 'string', title: 'ask_back', description: question }
const choices = ['提供补充信息', '交由用户确认'].map((label) => ({ title: label, const: label }))
const receipt = { requestId, reason: 'answered', decision: 'accept', disposition: 'inserted' }
const json = (data, status = 200) => Response.json(data, { status, headers: { 'x-peri-swarm-contract': '1' } })

function form(changes) {
  return {
    type: 'peri_elicitation_request', turn_id: turnId, request_id: requestId,
    request: {
      type: 'form', message: 'Please provide the requested information',
      requestedSchema: { type: 'object', properties: { ask_user_question_0: { ...field, ...changes } } },
    },
  }
}

function fixture(t) {
  const cwd = '/nsh-clarifications'
  const state = { actions: [form()], posts: [], reads: 0 }
  const api = createTransport({
    cwd, baseUrl: 'http://127.0.0.1:48291', apiKey: randomUUID(), mcp: {},
    async fetch(url, options) {
      const path = new URL(url).pathname
      const session = '/v1/agents/sessions/' + sessionId
      if (options.method === 'GET' && path === session) {
        state.reads++
        return json({
          id: sessionId, logicalId: sessionId, environment: { type: 'none' },
          metadata: { nsh_workspace: createHash('sha256').update(cwd).digest('hex') },
          status: state.actions.length ? 'requires_action' : 'in_progress',
          required_actions: state.actions,
        })
      }
      assert.equal(path, session + '/events')
      assert.equal(options.method, 'POST')
      state.posts.push({ key: options.headers['Idempotency-Key'], ...JSON.parse(options.body) })
      return state.reply?.() ?? json(receipt, 202)
    },
  })
  const sessionId = api.sessionForCreation(Date.now() + '-' + randomUUID())
  t.after(() => api.close())
  const target = { sessionId, turnId }
  return { api, state, target, response: { ...target, requestId, answer } }
}

test('only a marked native question can resume the original Mini tool with custom text', async (t) => {
  const { api, state, target, response } = fixture(t)
  for (const action of [form(), form({ oneOf: choices })]) {
    state.actions = [action]
    assert.deepEqual(await api.question(target), { requestId, question })
    assert.deepEqual(await api.answerQuestion(response), { answered: true })
    assert.deepEqual(state.posts.at(-1), {
      key: 'ask_back:' + requestId,
      events: [{
        type: 'agent.session.input.peri_elicitation_request_result', request_id: requestId,
        response: { action: 'accept', content: { ask_user_question_0: answer } },
      }],
    })
    state.reply = () => json({ ...receipt, disposition: 'duplicate' }, 202)
  }
  assert.equal(state.reads, 4)
})

test('manual answers, unmarked forms, approvals and mixed or replaced questions cannot be automated', async (t) => {
  const { api, state, target, response } = fixture(t)
  assert.deepEqual(await api.question(target), { requestId, question })
  const approval = { ...form(), type: 'mcp_approval_request', request: { type: 'mcp_tool_call' } }
  const external = form()
  external.request._meta = { 'io.peri/mcpElicitation': {} }
  const multi = form()
  multi.request.requestedSchema.properties.ask_user_question_1 = field
  for (const actions of [
    [], [approval], [form(), approval], [form(), form()], [external], [multi],
    [{ ...form(), turn_id: 'other' }], [{ ...form(), request_id: 'appr_1' }],
    [form({ title: 'ask_back?' })], [form({ description: '   ' })], [form({ type: 'array' })],
    [form({ enum: ['yes', 'no'] })], [form({ oneOf: [...choices].reverse() })],
    [form({ oneOf: [choices[0], { ...choices[1], const: 'approve' }] })],
  ]) {
    state.actions = actions
    assert.equal(await api.question(target), undefined)
    assert.deepEqual(await api.answerQuestion(response), { stale: true })
  }
  state.actions = [{ ...form(), request_id: 'elicit_another' }]
  assert.deepEqual(await api.answerQuestion(response), { stale: true })
  for (const value of ['', ' ', ['yes'], { decision: 'approve' }]) {
    await assert.rejects(api.answerQuestion({ ...response, requestId: 'elicit_another', answer: value }), { status: 400 })
  }
  await assert.rejects(api.answerQuestion({ ...response, sessionId: 'foreign' }), { code: 'PERI_SCOPE' })
  await assert.rejects(api.answerQuestion({ ...response, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.deepEqual(state.posts, [])
})

test('a manual response or withdrawal between GET and POST is stale, not an automatic answer', async (t) => {
  const { api, state, response } = fixture(t)
  for (const [status, code] of [[409, 'required_action_settled'], [404, 'unknown_required_action']]) {
    state.actions = [form()]
    state.reply = () => {
      state.actions = []
      return json({ error: { code } }, status)
    }
    assert.deepEqual(await api.answerQuestion(response), { stale: true })
  }
  assert.equal(state.posts.length, 2)
})

test('pending failures keep the original answer key and invalid receipts never confirm settlement', async (t) => {
  const { api, state, response } = fixture(t)
  for (const reply of [
    () => json({ error: { code: 'required_action_settled' } }, 409),
    () => json({ error: { code: 'required_action_settlement_failed' } }, 503),
    () => { throw new TypeError('lost receipt') },
    () => json({ ...receipt, requestId: 'elicit_other' }, 202),
    () => json({ ...receipt, decision: 'decline' }, 202),
    () => json({ ...receipt, disposition: 'unknown' }, 202),
  ]) {
    state.reply = reply
    await assert.rejects(api.answerQuestion(response))
  }
  assert.equal(state.posts.length, 6)
  for (const post of state.posts) assert.deepEqual(post, state.posts[0])
})
