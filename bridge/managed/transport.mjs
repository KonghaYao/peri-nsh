import { createActions, createClarifications } from './actions.mjs'
import { createAgentClient, protocolError } from './agents.mjs'
import { events, observeTurn } from './events.mjs'
import { HttpError } from '../errors.mjs'
import { createHistory } from './history.mjs'
import {
  McpSchemaError, mcpError, projectCheck, projectDoctor, projectInstalled, projectMarketDetail,
  projectMarketList, projectReceipt, projectSettings,
} from './mcp.mjs'
import { assistant, isActive, turnCursor, usageOf } from './projection.mjs'
import { fitsInput } from '../../shared/input-size.mjs'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function input(text) {
  return {
    type: 'agent.session.input.message',
    input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text }] }],
  }
}

// The background dispatcher and a foreground reader must submit the same
// envelope with the same input key, even when replaying a lost receipt.
async function postInput(client, sessionId, token, text, signal) {
  const ack = await client.post(sessionId, input(text), token, signal).catch((error) => {
    if (error instanceof HttpError && [400, 409, 413, 422].includes(error.status)) {
      throw new HttpError(error.status, error.message, 'INPUT_REJECTED', { cause: error })
    }
    throw error
  })
  if (ack?.accepted !== true || ack.mode !== 'turn' || typeof ack.inputId !== 'string' ||
      !uuid.test(ack.inputId) || (uuid.test(token) && ack.inputId !== token) ||
      !['inserted', 'existing'].includes(ack.disposition)) throw protocolError()
  return { turnId: 'turn_input_' + ack.inputId, existing: ack.disposition === 'existing' }
}

// Submit without claiming an SSE reader. Acknowledgement is not completion.
async function submit(client, { sessionId, turnId, text, signal }) {
  signal?.throwIfAborted()
  if (typeof turnId !== 'string' || !uuid.test(turnId) || typeof text !== 'string' || !text.trim()) {
    throw new HttpError(400, '请检查任务输入和消息标识', 'INPUT_REJECTED')
  }
  if (!fitsInput(text)) throw new HttpError(413, '任务编码后超过 1 MiB，请精简内容', 'INPUT_REJECTED')
  try {
    await client.get(sessionId, signal)
    return await postInput(client, sessionId, turnId, text, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (error.code === 'INPUT_REJECTED') {
      if (error.cause?.code === 'TURN_IN_PROGRESS') return { busy: true }
      throw error
    }
    // A failed lookup, connection loss or malformed receipt leaves the
    // original key in doubt. Never authorize a new key on this evidence.
    throw new HttpError(502, '未确认任务投递，请核对原回合', 'INPUT_UNCONFIRMED', { cause: error })
  }
}

function finish(sessionId, turn, text, onEvent) {
  const usage = usageOf(turn.usage)
  if (usage) onEvent({ type: 'usage', ...usage })
  if (turn.status === 'failed') throw new HttpError(502, 'Mini 回合执行失败，请检查模型和服务状态', 'TURN_FAILED')
  if (!['completed', 'cancelled'].includes(turn.status)) throw protocolError()
  return { sessionId, text, stopReason: turn.status === 'cancelled' ? 'cancelled' : 'end_turn' }
}

// A gap can swallow the terminal event. The persisted turn and its own items
// are authoritative even if a subsequent turn is already in progress.
async function recover(client, sessionId, turn, after, signal, onEvent) {
  const items = []
  for await (const page of client.pages(sessionId, 'items', signal, after)) {
    for (const item of page.data) {
      if (item.turn_id === turn.id) items.push(item)
    }
  }
  const reply = assistant(items)
  if (reply.thought) onEvent({ type: 'thought', text: reply.thought, replace: true })
  for (const tool of reply.tools ?? []) onEvent({ type: 'tool', phase: 'end', ...tool })
  if (reply.plan) onEvent({ type: 'plan', entries: reply.plan })
  return finish(sessionId, turn, reply.text, onEvent)
}

async function run(client, resume, { sessionId, turnId: token, text, onEvent, onControl, signal }) {
  const session = await client.get(sessionId, signal)
  let after = session.lastItemSeq
  let turnId = token
  let stream, timer, cancelProbe
  // An aborted HTTP reader stops consuming SSE, but does not send a cancel
  // event. The operator may reconnect to this very same accepted turn.
  function open(cursor) {
    stream = new AbortController()
    return client.stream(sessionId, AbortSignal.any([signal, stream.signal]), cursor)
  }
  function refreshIn(ms) {
    clearTimeout(timer)
    timer = setTimeout(() => stream.abort(), ms)
  }
  try {
    let body, existing = false
    if (resume) {
      const turn = await client.turn(sessionId, turnId, signal)
      after = await turnCursor(client, sessionId, turnId, signal, { turn, tail: after })
      if (!isActive(turn)) {
        onEvent({ type: 'session', sessionId })
        return await recover(client, sessionId, turn, after, signal, onEvent)
      }
    } else {
      // Tail before POST so even an immediately responding model is visible.
      body = await open()
      const ack = await postInput(client, sessionId, token, text, signal)
      turnId = ack.turnId
      if (ack.existing) {
        existing = true
        stream.abort()
        body = undefined
        after = await turnCursor(client, sessionId, turnId, signal, { tail: after })
      }
    }

    const observer = observeTurn({ sessionId, turnId, onEvent, after })
    const actions = createActions({
      client, sessionId, turnId, signal, onEvent,
      // Queued cancellation can finish without a terminal frame. Unrelated
      // stream traffic must not delay this probe by resetting the idle timer.
      onCancel() {
        if (stream && !stream.signal.aborted && !cancelProbe) {
          cancelProbe = setTimeout(() => stream.abort(), 400)
        }
      },
    })
    onControl(actions.control)
    onEvent({ type: 'session', sessionId, ...(existing && { existing }) })

    for (let attempt = 0; attempt < 3; attempt++) {
      if (!body) {
        body = await open(observer.cursor())
        const turn = await client.turn(sessionId, turnId, signal)
        if (!isActive(turn)) return await recover(client, sessionId, turn, after, signal, onEvent)
        actions.update(await client.get(sessionId, signal))
      }
      refreshIn(45_000)
      try {
        for await (const frame of events(body)) {
          signal.throwIfAborted()
          refreshIn(45_000)
          if (frame.event === 'gap') break
          if (frame.event === 'heartbeat') {
            const turn = await client.turn(sessionId, turnId, signal)
            if (!isActive(turn)) return await recover(client, sessionId, turn, after, signal, onEvent)
          } else if (frame.data.type === 'agent.session.requires_action' && frame.data.session?.id === sessionId) {
            // Replayed prompts may have already been answered by another reader.
            actions.update(await client.get(sessionId, signal))
          } else {
            const terminal = observer.accept(frame)
            if (terminal) return finish(sessionId, terminal, observer.text(), onEvent)
          }
        }
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof HttpError || (!stream.signal.aborted && !(error instanceof TypeError))) throw error
      } finally {
        clearTimeout(timer)
        clearTimeout(cancelProbe)
        cancelProbe = undefined
        stream.abort()
        body = undefined
      }
      const turn = await client.turn(sessionId, turnId, signal)
      if (!isActive(turn)) return await recover(client, sessionId, turn, after, signal, onEvent)
      if (attempt < 2) onEvent({ type: 'status', text: '正在重新连接 Mini…' })
    }
    throw new HttpError(502, '事件流已断开，回合可能仍在执行，请重新打开会话')
  } finally {
    clearTimeout(timer)
    clearTimeout(cancelProbe)
    stream?.abort()
  }
}

function project(kind, data, fn) {
  try {
    return fn(data)
  } catch (error) {
    if (error instanceof McpSchemaError) {
      if (kind === 'market') throw mcpError('mcp_market_bad_response')
      throw new HttpError(502, 'MCP 数据格式无效')
    }
    throw error
  }
}

export function createTransport(config) {
  const { mcp: service, ...clientConfig } = config
  if (!service) throw new Error('缺少 MCP 服务')
  const client = createAgentClient(clientConfig)
  const history = createHistory(client)
  return {
    prepare: client.prepare,
    sessionForCreation: client.sessionForCreation,
    list: client.list,
    submit: (prompt) => submit(client, prompt),
    ...createClarifications(client),
    inspect: history.inspect,
    load: history.load,
    search: history.search,
    contains: history.contains,
    export: history.export,
    mcp: {
      installed: async (signal) => project('config', await service.installed(signal), projectInstalled),
      session: (body, signal) => service.session(body, signal),
      marketList: async (body, signal) =>
        project('market', await service.marketList(body, signal), projectMarketList),
      marketDetail: async (body, signal) =>
        project('market', await service.marketDetail(body, signal), projectMarketDetail),
      check: async (body, signal) =>
        project('config', await service.check(body, signal), projectCheck),
      doctor: async (body, signal) =>
        project('config', await service.doctor(body, signal), projectDoctor),
      settings: async (body, signal) => project('config', await service.settings(body, signal), projectSettings),
      configure: async (body) => project('config', await service.configure(body), projectSettings),
      install: async (body) =>
        project('config', await service.install(body), (data) => projectReceipt(data, 'install')),
      uninstall: async (body) =>
        project('config', await service.uninstall(body), (data) => projectReceipt(data, 'uninstall')),
      update: async (body) =>
        project('config', await service.update(body), (data) => projectReceipt(data, 'update')),
    },
    send: (prompt) => run(client, false, prompt),
    resume: (prompt) => run(client, true, prompt),
    close() {
      client.close()
      history.clear()
    },
  }
}
