import { randomUUID } from 'node:crypto'
import { HttpError } from '../errors.mjs'
import { protocolError } from './agents.mjs'

const stale = () => new HttpError(409, '请求已结束或正在处理，请刷新会话')
const invalid = () => new HttpError(400, '请完整回答当前问题')
const text = (value) => typeof value === 'string' && value.trim().length > 0

function prompt(action) {
  const { request_id: requestId, request } = action
  if (action.type === 'mcp_approval_request' && request?.type === 'mcp_tool_call') {
    return {
      type: 'permission', requestId, title: request.message, input: request.arguments,
      options: [
        { id: 'approve', name: '允许本次', kind: 'allow_once' },
        { id: 'deny', name: '拒绝本次', kind: 'reject_once' },
      ],
    }
  }
  if (action.type !== 'peri_elicitation_request' || request?.type !== 'form') throw protocolError()
  const fields = Object.entries(request.requestedSchema?.properties ?? {}).sort()
  if (!fields.length || fields.length > 4) throw protocolError()
  const questions = fields.map(([id, field], index) => {
    if (id !== 'ask_user_question_' + index || !['array', 'string'].includes(field.type)) throw protocolError()
    const multiple = field.type === 'array'
    const choices = multiple ? field.items?.anyOf : field.oneOf
    const options = (choices ?? []).map((choice) => ({
      value: choice.const, label: choice.title, description: choice.description,
    }))
    return { id, title: field.title, description: field.description, multiple, options }
  })
  return { type: 'question', requestId, title: request.message, questions }
}

function responseFor(pending, method, body) {
  const request_id = pending.requestId
  if (pending.type === 'permission' && method === 'permission') {
    const decision = body.optionId
    if (!['approve', 'deny'].includes(decision)) throw invalid()
    return {
      type: 'agent.session.input.mcp_approval_request_result', request_id,
      response: { type: 'mcp_tool_call', decision },
    }
  }
  if (pending.type !== 'question' || method !== 'answer') throw stale()
  const { action, content } = body
  if (action === 'accept') {
    if (!content || Object.keys(content).length !== pending.questions.length) throw invalid()
    for (const field of pending.questions) {
      const value = content[field.id]
      if (field.multiple ? !Array.isArray(value) || !value.length || !value.every(text) : !text(value)) {
        throw invalid()
      }
    }
  } else if (!['decline', 'cancel'].includes(action) || content !== undefined) {
    throw invalid()
  }
  return {
    type: 'agent.session.input.peri_elicitation_request_result', request_id,
    response: { action, ...(action === 'accept' && { content }) },
  }
}

// Mini advertises a two-choice minimum but also projects plain text questions.
// Both variants allow a custom text answer. Never infer intent from free text.
const askBackChoices = ['提供补充信息', '交由用户确认']

// The coordinator can only answer an explicit, single-field AskUserQuestion.
// Ordinary forms and permission requests stay with the foreground reader.
export function createClarifications(client) {
  async function pending({ sessionId, turnId, signal }) {
    signal?.throwIfAborted()
    if (!text(turnId)) return
    const session = await client.get(sessionId, signal)
    const actions = session.required_actions
    if (!Array.isArray(actions) || actions.length !== 1) return
    const [action] = actions
    if (action?.turn_id !== turnId || action.type !== 'peri_elicitation_request' ||
        typeof action.request_id !== 'string' || action.request_id.length > 512 || !/^elicit_[a-zA-Z0-9_-]+$/.test(action.request_id) ||
        action.request?.type !== 'form' || action.request._meta != null) return
    const schema = action.request.requestedSchema
    const fields = schema?.properties
    const field = fields?.ask_user_question_0
    if (schema?.type !== 'object' || !field || Object.keys(fields).length !== 1 ||
        Object.keys(schema).some((key) => !['type', 'properties', 'required'].includes(key)) ||
        (schema.required !== undefined && (!Array.isArray(schema.required) ||
          schema.required.some((key) => key !== 'ask_user_question_0'))) ||
        field.type !== 'string' || field.title !== 'ask_back' || !text(field.description) ||
        Object.keys(field).some((key) => !['type', 'title', 'description', 'oneOf'].includes(key))) return
    if (field.oneOf !== undefined && (!Array.isArray(field.oneOf) || field.oneOf.length !== askBackChoices.length ||
        !askBackChoices.every((label, i) => field.oneOf[i]?.const === label && field.oneOf[i]?.title === label))) return
    return prompt(action)
  }

  async function question(target) {
    const form = await pending(target)
    if (form) return { requestId: form.requestId, question: form.questions[0].description }
  }

  async function answerQuestion(target) {
    const { sessionId, requestId, answer, signal } = target
    const form = await pending(target)
    if (!form || form.requestId !== requestId) return { stale: true }
    const event = responseFor(form, 'answer', { action: 'accept', content: { ask_user_question_0: answer } })
    signal?.throwIfAborted()
    // Mini replays by key alone. Keep the automatic attempt distinct from a
    // human answer (whose key is requestId) racing this last snapshot.
    let receipt
    try {
      receipt = await client.post(sessionId, event, 'ask_back:' + requestId, signal)
    } catch (error) {
      signal?.throwIfAborted()
      // The client also maps unknown_required_action to 502. Only an updated
      // snapshot can tell withdrawal from a transient failure or in-flight reply.
      if (error instanceof HttpError && [409, 502].includes(error.status) &&
          (await pending(target))?.requestId !== requestId) return { stale: true }
      throw error
    }
    if (receipt?.requestId !== requestId || receipt.decision !== 'accept' || receipt.reason !== 'answered' ||
        !['inserted', 'duplicate'].includes(receipt.disposition)) throw protocolError()
    return { answered: true }
  }

  return { question, answerQuestion }
}

// Keep the stream reading while a decision is pending. Settlement, withdrawal,
// expiry and a second simultaneous request are all snapshots from the gateway.
export function createActions({ client, sessionId, turnId, onEvent, signal, onCancel }) {
  const settled = new Set()
  let queue = []
  let current
  let delivering = false
  const cancelKey = randomUUID()

  function advance() {
    const next = queue.find((action) => !settled.has(action.request_id))
    if (current && next?.request_id !== current.requestId) {
      onEvent({ type: 'status', text: '正在等待 Mini…', requestId: current.requestId })
      current = undefined
    }
    if (next && !current) {
      current = prompt(next)
      onEvent(current)
    }
  }

  function update(session) {
    if (session.id !== sessionId) return
    queue = (session.required_actions ?? []).filter((action) => action.turn_id === turnId)
    advance()
  }

  async function control(method, body) {
    if (delivering || signal.aborted) throw stale()
    delivering = true
    try {
      if (method === 'cancel') {
        // Mini compares the public turn ID under admission, including queued turns.
        if (!text(turnId)) throw protocolError()
        const event = { type: 'agent.session.input.cancel', turn_id: turnId }
        const receipt = await client.post(sessionId, event, cancelKey, signal)
        if (!receipt?.accepted || receipt.inputId !== cancelKey) throw protocolError()
        onEvent({ type: 'status', text: '已请求停止，正在等待回合结束…' })
        onCancel()
        return
      }
      if (!current || current.requestId !== body.requestId) throw stale()
      const event = responseFor(current, method, body)
      const receipt = await client.post(sessionId, event, body.requestId, signal)
      if (receipt?.requestId !== body.requestId) throw protocolError()
      settled.add(body.requestId)
      advance()
    } finally {
      delivering = false
    }
  }

  return { update, control }
}
