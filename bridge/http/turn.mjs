import { createHash } from 'node:crypto'
import { HttpError, errorBody } from '../errors.mjs'

// One HTTP reader owns the controls for a turn. Disconnecting a reader must
// leave a durable Mini turn resumable. Only an explicit cancel reaches Mini.
export function createTurns(transport) {
  const inputs = new Map()
  const readers = new Map()
  const sessions = new Set()

  // Reserve synchronously, after validation. Uploading a body never occupies
  // another session, and a prepare retry reserves the same ID as its send.
  async function withSession(sessionId, task) {
    if (sessions.has(sessionId)) throw new HttpError(409, '该会话已有请求执行中', 'PERI_BUSY')
    sessions.add(sessionId)
    try {
      return await task()
    } finally {
      sessions.delete(sessionId)
    }
  }

  function prepare(body, options) {
    const { sessionId, title, model } = body
    const key = options.creationId
    const run = () => transport.prepare(sessionId, title, model, options)
    // Without an explicit ID Mini creates a fresh session for every request.
    if (!sessionId && key === undefined) return run()
    return withSession(sessionId ?? transport.sessionForCreation?.(key) ?? key, run)
  }

  async function control(method, body) {
    const reader = readers.get(body.turnId)
    if (!reader || (body.sessionId !== undefined && body.sessionId !== reader.sessionId)) {
      throw new HttpError(409, '此轮对话尚未就绪或已结束')
    }
    // A stop click during subscription must target the accepted turn only.
    if (method === 'cancel' && !reader.handle) await reader.ready.promise
    if (reader !== readers.get(body.turnId) || !reader.handle || reader.controller.signal.aborted) {
      throw new HttpError(409, '此轮对话尚未就绪或已结束')
    }
    await reader.handle(method, body)
    return { ok: true }
  }

  async function stream(method, body, res) {
    // Older clients send turnId alone. Never let a second stream steal it.
    if (readers.has(body.turnId)) throw new HttpError(409, '该回合标识正在使用')
    if (method === 'send') {
      // A disconnected reader cannot know whether Mini committed the input.
      // Let Mini replay its durable receipt, even if the first reader saw done.
      const digest = createHash('sha256').update(JSON.stringify([body.sessionId, body.text])).digest('hex')
      if (inputs.has(body.turnId) && inputs.get(body.turnId) !== digest) {
        throw new HttpError(409, '消息标识已用于其他会话或内容')
      }
      inputs.set(body.turnId, digest)
      if (inputs.size > 4096) inputs.delete(inputs.keys().next().value)
    }
    const controller = new AbortController()
    const reader = { sessionId: body.sessionId, controller, ready: Promise.withResolvers() }
    readers.set(body.turnId, reader)
    const stop = () => controller.abort()
    res.once('close', stop)

    function onEvent(event) {
      if (controller.signal.aborted || res.destroyed || res.writableEnded) return
      if (res.writableLength > 4 * 1024 * 1024) {
        controller.abort(new Error('客户端读取过慢，请重新打开会话'))
        return
      }
      res.write(JSON.stringify(event) + '\n')
    }

    try {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
      res.flushHeaders()
      const result = await transport[method]({
        ...body, onEvent, signal: controller.signal,
        onControl(handle) {
          reader.handle = handle
          reader.ready.resolve()
        },
      })
      controller.signal.throwIfAborted()
      res.end(JSON.stringify({ ...result, type: 'done' }) + '\n')
    } catch (error) {
      if (res.destroyed || res.writableEnded) return
      const detail = controller.signal.reason || error
      res.end(JSON.stringify({ type: 'error', ...errorBody(detail) }) + '\n')
    } finally {
      res.off('close', stop)
      // A terminal frame can win the race with the HTTP 202 for a control.
      // Let that in-flight acknowledgement finish, even after res.end().
      readers.delete(body.turnId)
      reader.ready.resolve()
    }
  }

  return {
    withSession,
    busy: (sessionId) => sessions.has(sessionId),
    prepare,
    send: (body, res, arm) => withSession(body.sessionId, async () => {
      const input = arm ? await arm(body) : body
      if (!res.destroyed) return stream('send', input, res)
    }),
    resume: (body, res) => withSession(body.sessionId, () => stream('resume', body, res)),
    control,
    close() {
      for (const reader of readers.values()) reader.controller.abort()
    },
  }
}
