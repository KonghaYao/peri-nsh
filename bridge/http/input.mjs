import { timingSafeEqual } from 'node:crypto'
import { fitsInput } from '../../shared/input-size.mjs'
import { mcpLocalNameProblem } from '../../shared/mcp-name.mjs'
import {
  MCP_CURSOR_MAX, MCP_LOCAL_NAME_MAX, MCP_NAME_MAX, MCP_QUERY_MAX, MCP_SOURCE_MAX, MCP_TAG_MAX,
  MCP_VERSION_MAX,
} from '../../shared/mcp-limits.mjs'
import { cleanWorkspace } from '../../shared/workspace.mjs'
import { gitProjectIdProblem, gitUrlProblem, normalizeGitUrl } from '../../shared/git-url.mjs'
import { validDigest, validId } from '../extensions/package.mjs'
import { HttpError } from '../errors.mjs'

const taskTurn = value => typeof value === 'string' && /^turn_input_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)

// Origin protects against other pages, never against other local users.
export function authorize(req, origin, pairingCode, instanceId, webSession, launchToken = '') {
  const h = req.headers
  if (req.method !== 'POST') throw new HttpError(405, '此接口仅支持 POST')
  for (const name of ['origin', 'content-type', 'x-peri-client', 'x-peri-instance', 'authorization', 'idempotency-key']) {
    if (req.headersDistinct[name]?.length > 1) throw new HttpError(400, '重复的请求头')
  }
  const client = h['x-peri-client']
  if (h.origin !== undefined) {
    if (
      h.origin !== origin ||
      client !== 'nsh-1' ||
      (h['sec-fetch-site'] && h['sec-fetch-site'] !== 'same-origin')
    ) {
      throw new HttpError(403, '请从本地 Peri 工作台发起请求')
    }
  }
  const provided = Buffer.from(h.authorization || '')
  function matches(secret) {
    if (!secret) return false
    const expected = Buffer.from('Bearer ' + secret)
    return provided.length === expected.length && timingSafeEqual(provided, expected)
  }
  const launch = h.origin === origin && req.url === '/api/info' && matches(launchToken)
  if (!matches(pairingCode) && !(h.origin === origin && matches(webSession)) && !launch) {
    throw new HttpError(401, '请核对本次启动时终端显示的配对码')
  }
  // A workspace can change at the same loopback address after a restart.
  // Reject stale clients before reading the prompt or reserving a turn.
  const requested = h['x-peri-instance']
  if (req.url !== '/api/info' && requested !== instanceId) {
    throw new HttpError(409, '本机服务已变化，请重新连接 Peri 并确认工作目录')
  }
  if (h['content-encoding'] || !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type'])) {
    throw new HttpError(415, '请求体应为 UTF-8 JSON')
  }
  return { launch }
}

export async function readBody(req, limit) {
  const tooLarge = new HttpError(413, '请求过大，请减少附件或文本')
  if (Number(req.headers['content-length']) > limit) throw tooLarge
  const parts = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) throw tooLarge
    parts.push(chunk)
  }
  let body
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts, size)))
  } catch {
    throw new HttpError(400, '请求体不是有效的 UTF-8 JSON')
  }
  return body
}

function fields(value, allowed) {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((name) => !allowed.includes(name))
  ) {
    throw new HttpError(400, '请求字段不正确')
  }
}

function id(value, key, max = 512) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f]/.test(value)) {
    throw new HttpError(400, '请检查 ' + key)
  }
}

const schemas = new Map([
  ['info', []],
  ['desktop', []],
  ['extensions/list', []],
  ['extensions/resolve', ['source']],
  ['extensions/stage', ['ticket', 'policy']],
  ['extensions/installed', ['ticket', 'policy']],
  ['extensions/failed', ['ticket']],
  ['extensions/discard', ['ticket']],
  ['extensions/policy', ['id', 'policy']],
  ['extensions/unsubscribe', ['id']],
  ['extensions/prepare', ['sha256', 'ticket']],
  ['extensions/accept', ['sha256', 'digest']],
  ['extensions/remove', ['id', 'sha256']],
  ['extensions/bytes', ['sha256', 'ticket']],
  ['list', ['cursor']],
  ['load', ['sessionId', 'cursor', 'taskTurn']],
  ['search', ['sessionId', 'query', 'index']],
  ['contains', ['sessionId', 'query']],
  ['export', ['sessionId']],
  ['prepare', ['sessionId', 'title', 'model', 'projectId']],
  ['send', ['turnId', 'sessionId', 'text']],
  ['resume', ['turnId', 'sessionId']],
  ['cancel', ['sessionId', 'turnId']],
  ['permission', ['sessionId', 'turnId', 'requestId', 'optionId']],
  ['answer', ['sessionId', 'turnId', 'requestId', 'action', 'content']],
  ['workspace', []],
  ['templates', []],
  ['tasks/create', ['from', 'to', 'quest', 'turn', 'text', 'wake', 'review', 'askBack', 'replaces']],
  ['tasks/list', []],
  ['tasks/read', ['turn']],
  ['tasks/resume', ['turn', 'waive']],
  ['tasks/cancel', ['turn']],
  ['workspace/save', ['baseRevision', 'workspace']],
  ['git/github', []],
  ['git/clone', ['projectId', 'url']],
  ['git/status', ['projectIds']],
  ['mcp', ['sessionId', 'serverName']],
  ['mcp/market/list', ['q', 'cursor', 'source']],
  ['mcp/market/detail', ['name', 'version', 'source']],
  ['mcp/check', ['localName']],
  ['mcp/doctor', ['localName', 'deep']],
  ['mcp/install', ['name', 'version', 'localName', 'planTag', 'sessionId']],
  ['mcp/settings', ['localName']],
  ['mcp/configure', ['localName', 'configTag', 'disabled', 'direct']],
  ['mcp/uninstall', ['localName', 'entryTag', 'sessionId']],
  ['mcp/update', ['localName', 'version', 'planTag', 'sessionId']],
])

const optionalSession = new Set(['prepare', 'cancel', 'permission', 'answer'])
const mcpMethods = new Set([
  'mcp', 'mcp/market/list', 'mcp/market/detail', 'mcp/check', 'mcp/doctor',
  'mcp/install', 'mcp/uninstall', 'mcp/update', 'mcp/settings', 'mcp/configure',
])
const MCP_CONTROL = /[\u0000-\u001f\u007f-\u009f]/

function invalidMcp(message) {
  throw new HttpError(400, message, 'invalid_input')
}

function mcpString(value, key, max, { allowEmpty = false, noWhitespace = false } = {}) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    MCP_CONTROL.test(value) ||
    (!allowEmpty && !value.trim()) ||
    (noWhitespace && /\s/.test(value))
  ) {
    invalidMcp('请检查 ' + key)
  }
  return value
}

function mcpLocalName(value) {
  if (typeof value === 'string' && value.length > MCP_LOCAL_NAME_MAX) invalidMcp('请检查 localName')
  const problem = mcpLocalNameProblem(value)
  if (problem === 'reserved') invalidMcp('本机名称不能使用 Peri 保留名')
  if (problem) invalidMcp('请检查 localName')
}

function validateMcp(method, body) {
  const allowed = schemas.get(method)
  if (
    body === null || typeof body !== 'object' || Array.isArray(body) ||
    Object.keys(body).some((name) => !allowed.includes(name))
  ) {
    invalidMcp('请求字段不正确')
  }
  if ('sessionId' in body) {
    if (
      typeof body.sessionId !== 'string' || !body.sessionId.trim() ||
      body.sessionId.length > 512 || /[\u0000-\u001f]/.test(body.sessionId)
    ) {
      invalidMcp('请检查 sessionId')
    }
  }
  switch (method) {
    case 'mcp':
      if ('serverName' in body) {
        mcpString(body.serverName, 'serverName', MCP_NAME_MAX)
        if (!('sessionId' in body)) invalidMcp('指定 MCP 服务时需要提供会话标识')
      }
      break
    case 'mcp/market/list':
      if ('q' in body) mcpString(body.q, 'q', MCP_QUERY_MAX, { allowEmpty: true })
      if ('cursor' in body) mcpString(body.cursor, 'cursor', MCP_CURSOR_MAX)
      if ('source' in body) mcpString(body.source, 'source', MCP_SOURCE_MAX)
      break
    case 'mcp/market/detail':
      mcpString(body.name, 'name', MCP_NAME_MAX)
      mcpString(body.version, 'version', MCP_VERSION_MAX, { noWhitespace: true })
      if (body.version.toLowerCase() === 'latest') invalidMcp('请提供精确版本号，不支持 latest')
      if ('source' in body) mcpString(body.source, 'source', MCP_SOURCE_MAX)
      break
    case 'mcp/check':
      if ('localName' in body) mcpLocalName(body.localName)
      break
    case 'mcp/doctor':
      if ('localName' in body) mcpLocalName(body.localName)
      if ('deep' in body && typeof body.deep !== 'boolean') invalidMcp('请检查 deep')
      if (body.deep === true && !('localName' in body)) {
        invalidMcp('深度诊断需要指定 localName')
      }
      break
    case 'mcp/install':
      mcpString(body.name, 'name', MCP_NAME_MAX)
      mcpString(body.version, 'version', MCP_VERSION_MAX, { noWhitespace: true })
      if (body.version.toLowerCase() === 'latest') invalidMcp('请提供精确版本号，不支持 latest')
      mcpLocalName(body.localName)
      mcpString(body.planTag, 'planTag', MCP_TAG_MAX)
      break
    case 'mcp/settings':
      mcpLocalName(body.localName)
      break
    case 'mcp/configure':
      mcpLocalName(body.localName)
      mcpString(body.configTag, 'configTag', MCP_TAG_MAX)
      if (typeof body.disabled !== 'boolean' || typeof body.direct !== 'boolean') invalidMcp('请检查插件开关')
      break
    case 'mcp/uninstall':
      mcpLocalName(body.localName)
      mcpString(body.entryTag, 'entryTag', MCP_TAG_MAX)
      break
    case 'mcp/update':
      mcpLocalName(body.localName)
      mcpString(body.version, 'version', MCP_VERSION_MAX, { noWhitespace: true })
      if (body.version.toLowerCase() === 'latest') invalidMcp('请提供精确版本号，不支持 latest')
      mcpString(body.planTag, 'planTag', MCP_TAG_MAX)
      break
  }
}

function answer({ action, content }) {
  if (!['accept', 'decline', 'cancel'].includes(action)) throw new HttpError(400, '请检查回答动作')
  if (content === undefined && action !== 'accept') return
  if (action !== 'accept' || !content || typeof content !== 'object' || Array.isArray(content)) {
    throw new HttpError(400, '请检查回答内容')
  }
  for (const [name, value] of Object.entries(content)) {
    id(name, '问题标识')
    if (['__proto__', 'constructor', 'prototype'].includes(name) ||
        !(typeof value === 'string' || (Array.isArray(value) && value.every((v) => typeof v === 'string')))) {
      throw new HttpError(400, '请检查回答内容')
    }
  }
}

export function validate(method, body) {
  const allowed = schemas.get(method)
  if (!allowed) throw new HttpError(404, '未知接口')
  if (mcpMethods.has(method)) return validateMcp(method, body)
  fields(body, allowed)
  if (method.startsWith('extensions/')) {
    if (method === 'extensions/resolve') return id(body.source, 'GitHub 插件地址', 256)
    if (allowed.some(key => {
      if (key === 'id') return !validId(body.id)
      if (key === 'policy') return !['auto', 'notify', 'pinned', 'manual'].includes(body.policy)
      if (key === 'ticket' && allowed.includes('sha256') && !(key in body)) return false
      return !validDigest(body[key])
    })) {
      throw new HttpError(400, '插件标识或摘要无效')
    }
    return
  }
  if (allowed.includes('turnId')) {
    id(body.turnId, 'turnId', 128)
    if (!/^[a-zA-Z0-9_-]+$/.test(body.turnId)) throw new HttpError(400, '请检查 turnId')
  }
  if (allowed.includes('requestId')) id(body.requestId, 'requestId')
  if (allowed.includes('sessionId') && (!optionalSession.has(method) || 'sessionId' in body)) id(body.sessionId, 'sessionId')
  switch (method) {
    case 'tasks/create':
      id(body.from, '发起会话')
      id(body.to, '接收会话')
      id(body.quest, 'Quest', 128)
      if (!/^turn_input_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.quest) || typeof body.wake !== 'boolean' ||
          ('replaces' in body && !taskTurn(body.replaces)) ||
          ['askBack', 'review'].some(key => key in body && typeof body[key] !== 'boolean') || (body.review && body.wake) ||
          typeof body.text !== 'string' || !body.text.trim() || !fitsInput(body.text)) {
        throw new HttpError(400, '请检查派单内容、Quest 和唤醒选项')
      }
      // fall through
    case 'tasks/resume':
    case 'tasks/cancel':
    case 'tasks/read':
      if (!taskTurn(body.turn) || ('waive' in body && !taskTurn(body.waive))) {
        throw new HttpError(400, '请检查任务标识')
      }
      break
    case 'workspace/save': {
      if (
        !('baseRevision' in body) ||
        typeof body.baseRevision !== 'string' ||
        body.baseRevision.length > 512 ||
        /[\u0000-\u001f]/.test(body.baseRevision)
      ) {
        throw new HttpError(400, '请检查 baseRevision', 'invalid_input')
      }
      if (!('workspace' in body)) {
        throw new HttpError(400, '缺少工作区数据', 'invalid_input')
      }
      try {
        body.workspace = cleanWorkspace(body.workspace)
      } catch (error) {
        throw new HttpError(
          400,
          error instanceof Error ? error.message : '工作区数据无效',
          'invalid_input',
        )
      }
      break
    }
    case 'git/clone': {
      const projectProblem = gitProjectIdProblem(body.projectId)
      if (projectProblem) throw new HttpError(400, projectProblem, 'invalid_input')
      if (typeof body.url !== 'string') {
        throw new HttpError(400, '请填写 Git 仓库地址', 'invalid_input')
      }
      const problem = gitUrlProblem(body.url)
      if (problem) throw new HttpError(400, problem, 'invalid_input')
      body.url = normalizeGitUrl(body.url)
      break
    }
    case 'git/status': {
      if ('projectIds' in body) {
        if (!Array.isArray(body.projectIds) || body.projectIds.length > 256) {
          throw new HttpError(400, '请检查 projectIds', 'invalid_input')
        }
        for (const id of body.projectIds) {
          const problem = gitProjectIdProblem(id)
          if (problem) throw new HttpError(400, problem, 'invalid_input')
        }
      }
      break
    }
    case 'list':
      if ('cursor' in body) id(body.cursor, 'cursor', 8192)
      break
    case 'load':
      if ('taskTurn' in body) {
        if ('cursor' in body) throw new HttpError(400, '读取任务时不能同时指定历史位置')
        if (typeof body.taskTurn !== 'string' ||
            !/^turn_input_[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$/.test(body.taskTurn)) {
          throw new HttpError(400, '请检查任务回合标识')
        }
      }
      if ('cursor' in body) id(body.cursor, 'cursor', 2048)
      break
    case 'search':
    case 'contains':
      if (typeof body.query !== 'string' || !body.query.trim() || body.query.length > 4096) {
        throw new HttpError(400, '请输入 1 到 4096 个字符的搜索内容')
      }
      if (method === 'search' && (!Number.isSafeInteger(body.index) || body.index < 0)) {
        throw new HttpError(400, '请检查搜索位置')
      }
      break
    case 'prepare': {
      if ('projectId' in body) {
        const problem = gitProjectIdProblem(body.projectId)
        if (problem) throw new HttpError(400, problem, 'invalid_input')
      }
      if ('sessionId' in body && ('title' in body || 'model' in body)) {
        throw new HttpError(400, '仅在新建会话时指定标题和模型')
      }
      if ('title' in body) id(body.title, 'title', 128)
      if ('model' in body) {
        id(body.model, 'model')
        if (Buffer.byteLength(body.model) > 256) throw new HttpError(400, '模型 ID 超过 256 字节')
      }
      break
    }
    case 'send':
      if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, '请输入消息')
      if (!fitsInput(body.text)) throw new HttpError(413, '消息编码后超过 1 MiB，请精简内容')
      break
    case 'permission':
      if (!['approve', 'deny'].includes(body.optionId)) throw new HttpError(400, '请检查审批选项')
      break
    case 'answer':
      answer(body)
      break
  }
}
