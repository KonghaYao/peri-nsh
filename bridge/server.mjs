import { spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { HttpError, messageOf, errorBody } from './errors.mjs'
import { authorize, readBody, validate } from './http/input.mjs'
import { createExtensions } from './extensions/store.mjs'
import { staticFile } from './http/static.mjs'
import { connectMini, failStartup } from './mini.mjs'
import { createTaskStore } from './task-store.mjs'
import { createCoordinator } from './coordination.mjs'
import { createTurns } from './http/turn.mjs'
import { createWorkspaceStore, defaultWorkspaceFile } from './workspace.mjs'
import { readTemplates } from './templates.mjs'
import { createGitService, defaultReposDir } from './git.mjs'
import { resolveSettingsSource, createSettingsStore } from './mcp/settings.mjs'
import { createRegistryClient } from './mcp/registry.mjs'
import { createTags } from './mcp/tags.mjs'
import { createMcpService } from './mcp/service.mjs'
import { WORKSPACE_LIMIT_BYTES } from '../shared/workspace.mjs'

// The wrapper carries baseRevision and field names around a valid workspace.
const WORKSPACE_WRITE_LIMIT = WORKSPACE_LIMIT_BYTES + 64 * 1024

const DEFAULT_PORT = 49168
const DEFAULT_DIST = fileURLToPath(new URL('../.nsh/out/Peri/', import.meta.url))
const MCP_READ = new Set(['mcp', 'mcp/market/list', 'mcp/market/detail', 'mcp/check', 'mcp/doctor', 'mcp/settings'])
const MCP_WRITE = new Set(['mcp/install', 'mcp/uninstall', 'mcp/update', 'mcp/configure'])

function json(res, data, status = 200) {
  const body = JSON.stringify(data)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(body)
}

async function whileOpen(res, task) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  res.once('close', stop)
  try {
    const result = await task(controller.signal)
    if (!res.destroyed) json(res, result)
  } finally {
    res.off('close', stop)
  }
}

// A native UI never needs the service key, model credentials or database URLs.
export function desktopEnvironment(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) =>
    !/^(PERI_|PG|DATABASE_URL$)|(?:KEY|SECRET|PASSWORD|TOKEN)$/i.test(name),
  ))
}

function launcher(desktop, env, onExit) {
  const app = typeof desktop === 'string' ? { file: resolve(desktop), args: [] } : desktop
  const clientEnv = desktopEnvironment(env)
  let running = false
  return async () => {
    if (!app) throw new HttpError(503, '请在启动服务时用 --desktop 指定 Peri 桌面程序路径')
    if (running) throw new HttpError(409, '桌面应用已启动，请切换窗口')
    running = true
    try {
      // Neither the program nor its arguments come from an HTTP request.
      const child = spawn(app.file, app.args, {
        cwd: app.cwd, detached: true, stdio: 'ignore', shell: false, env: clientEnv,
      })
      child.once('exit', (code, signal) => {
        running = false
        onExit?.(code, signal)
      })
      await once(child, 'spawn')
      child.unref()
      return { opened: true }
    } catch (error) {
      running = false
      throw new HttpError(503, '桌面程序启动失败，请检查 --desktop 路径与执行权限（' + error.code + '）')
    }
  }
}

function createApi({ extensions, cwd, desktop, transport, turns, workspaces, tasks, git, instanceId, webSession, launch, mini, consumeLaunch }) {
  async function prepareProjectWorktree(projectId, { sessionId, sessionCwd }, signal) {
    const { workspace } = await workspaces.read()
    const url = workspace?.projects.find((project) => project.id === projectId)?.git?.url
    if (!url) return
    signal.throwIfAborted()
    try {
      await mini.verify?.()
    } catch {
      throw new HttpError(502, '无法核对托管 Mini 实例，请重新连接工作台')
    }
    return await git.prepareWorktree({ projectId, url, workspaceRoot: mini.workspaceRoot, sessionId, sessionCwd, signal })
  }

  function preparation(projectId, signal, creationId) {
    return {
      signal, creationId,
      ...(projectId && mini?.mode === 'managed' && mini.workspaceRoot && {
        prepareWorktree: (session) => prepareProjectWorktree(projectId, session, signal),
      }),
    }
  }
  if (tasks) {
    tasks.service = createCoordinator({
      store: tasks.store, workspaces, turns, transport,
      // The dispatcher already owns this session while preparing and posting.
      prepare: (id, project, signal) => transport.prepare(id, undefined, undefined, preparation(project, signal)),
    })
    tasks.service.start()
  }
  return async (req, res, auth = {}) => {
    const method = req.url.slice('/api/'.length)
    let body
    try {
      const limit = method === 'send' || method === 'tasks/create'
        ? 2 * 1024 * 1024
        : method === 'workspace/save'
          ? WORKSPACE_WRITE_LIMIT
          : 65536
      body = await readBody(req, limit)
    } catch (error) {
      if ((MCP_READ.has(method) || MCP_WRITE.has(method)) &&
          error instanceof HttpError && error.status === 400 && !error.code) {
        throw new HttpError(400, error.message, 'invalid_input', { cause: error })
      }
      throw error
    }
    if (res.destroyed && !MCP_WRITE.has(method)) return
    validate(method, body)
    const client = req.headers.origin ? 'web' : 'desktop'
    switch (method) {
      case 'info': {
        const data = { cwd, version: '1', backend: 'mini', miniMode: mini?.mode ?? 'external', desktop: Boolean(desktop), instanceId }
        if (tasks) Object.assign(data, { coordination: true, taskReview: true })
        if (auth.launch) {
          // The request body can finish before the poll phase sees its peer's
          // FIN. Give pending socket events a full turn before consuming the URL.
          await setImmediate()
          await setImmediate()
        }
        if (res.destroyed || res.writableEnded || req.aborted || req.socket?.destroyed) return
        if (auth.launch && !consumeLaunch()) throw new HttpError(401, '请核对本次启动时终端显示的配对码')
        // Only an authenticated tab can resume after reload, without storing the pairing code.
        if (req.headers.origin) res.setHeader('X-Peri-Web-Session', webSession)
        return json(res, data)
      }
      case 'extensions/list':
        return json(res, await extensions.list(client))
      case 'extensions/resolve':
        return json(res, await extensions.resolve(client, body.source))
      case 'extensions/stage':
        return json(res, await extensions.stage(client, body))
      case 'extensions/installed':
      case 'extensions/failed':
      case 'extensions/discard':
      case 'extensions/policy':
      case 'extensions/unsubscribe':
        return json(res, await extensions.subscription(client, method.slice('extensions/'.length), body))
      case 'extensions/prepare':
        return json(res, await extensions.prepare(body.sha256, body.ticket))
      case 'extensions/accept':
      case 'extensions/remove':
        return json(res, await extensions.change(body))
      case 'extensions/bytes': {
        const bytes = await extensions.bytes(body.sha256, body.ticket)
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length })
        return res.end(bytes)
      }
      case 'list':
        return json(res, await transport.list(body))
      case 'tasks/list':
      case 'tasks/create':
      case 'tasks/read':
      case 'tasks/resume':
      case 'tasks/cancel': {
        if (!tasks) throw new HttpError(503, '当前服务没有启用团队调度')
        const result = await tasks.service[method.slice('tasks/'.length)](body)
        if (!res.destroyed) json(res, result)
        return
      }
      case 'workspace':
        return json(res, await workspaces.read())
      case 'templates':
        return json(res, await readTemplates())
      case 'workspace/save':
        return json(res, await workspaces.save(body.baseRevision, body.workspace))
      case 'git/github':
        return json(res, await git.githubRepos())
      case 'git/clone':
        return json(res, await git.clone(body.projectId, body.url))
      case 'git/status':
        return json(res, await git.status(body.projectIds))
      case 'mcp':
        return whileOpen(res, (signal) => body.sessionId
          ? transport.mcp.session(body, signal)
          : transport.mcp.installed(signal))
      case 'mcp/market/list':
        return whileOpen(res, (signal) => transport.mcp.marketList(body, signal))
      case 'mcp/market/detail':
        return whileOpen(res, (signal) => transport.mcp.marketDetail(body, signal))
      case 'mcp/check':
        return whileOpen(res, (signal) => transport.mcp.check(body, signal))
      case 'mcp/doctor':
        return whileOpen(res, (signal) => transport.mcp.doctor(body, signal))
      case 'mcp/settings':
        return whileOpen(res, (signal) => transport.mcp.settings(body, signal))
      case 'mcp/configure':
      case 'mcp/install':
      case 'mcp/uninstall':
      case 'mcp/update': {
        const action = method.slice('mcp/'.length)
        const result = await transport.mcp[action](body)
        if (!res.destroyed && !res.writableEnded) json(res, result)
        return
      }
      case 'load':
      case 'search':
      case 'contains':
      case 'export':
        return whileOpen(res, (signal) => transport[method](body.sessionId, body, signal))
      case 'desktop':
        return json(res, await launch())
      case 'cancel':
      case 'permission':
      case 'answer':
        return json(res, await turns.control(method, body))
      case 'send':
      case 'resume':
        return turns[method](body, res)
      case 'prepare':
        return whileOpen(res, (signal) =>
          turns.prepare(body, preparation(body.projectId, signal, req.headers['idempotency-key'])))
    }
  }
}

export async function startBridge({
  port = DEFAULT_PORT,
  cwd = process.cwd(),
  dist = DEFAULT_DIST,
  env = process.env,
  offline = false,
  signal,
  onDesktopExit,
  desktop,
  workspaceFile,
  mcpSettingsFile,
  mcpService,
  reposDir,
  gitOptions,
  transport,
  connect = connectMini,
} = {}) {
  cwd = await realpath(cwd)
  if (!(await stat(cwd)).isDirectory()) throw new Error('--cwd 应指向工作目录')
  if (reposDir !== undefined && (typeof reposDir !== 'string' || !reposDir.trim())) {
    throw new Error('--repos-dir 需要非空的目录路径')
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('无效的端口号')
  const pairingCode = randomBytes(18).toString('base64url')
  let launchToken = randomBytes(18).toString('base64url')
  const consumeLaunch = () => {
    if (!launchToken) return false
    launchToken = ''
    return true
  }
  const webSession = randomBytes(32).toString('base64url')
  const instanceId = randomUUID()
  const extensions = createExtensions({ env, dist })
  // GitHub's optional API token belongs only to the extension resolver.
  env = { ...env }
  delete env.PERI_EXTENSION_GITHUB_TOKEN
  const launch = launcher(desktop, env, onDesktopExit)
  let host, origin, shutdown, mini, turns, api, localMcpService, git, tasks

  const server = createServer(
    {
      requestTimeout: 30_000,
      headersTimeout: 10_000,
      keepAliveTimeout: 5_000,
      connectionsCheckingInterval: 1000,
      maxHeaderSize: 16384,
    },
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('X-Frame-Options', 'DENY')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      res.setHeader('Referrer-Policy', 'no-referrer')
      try {
        if (req.headers.host !== host || req.headersDistinct.host?.length !== 1) {
          throw new HttpError(403, '请使用本地服务的完整地址')
        }
        if (!api || shutdown) throw new HttpError(503, '服务尚未就绪或正在关闭')
        if (req.url.startsWith('/api/')) {
          const auth = authorize(req, origin, pairingCode, instanceId, webSession, launchToken)
          await api(req, res, auth)
        } else if (req.url.startsWith('/_extensions/')) {
          extensions.serve(req, res)
        } else {
          await staticFile(req, res, dist)
        }
      } catch (error) {
        if (res.destroyed || res.writableEnded) return
        if (res.headersSent) return res.destroy()
        if (!req.readableEnded) res.setHeader('Connection', 'close')
        const conflict = ['PERI_BUSY', 'PERI_SCOPE', 'PERI_SESSION'].includes(error?.code)
        const status = error instanceof HttpError ? error.status
          : conflict ? 409 : error?.code === 'PERI_INVALID' ? 400 : 502
        if (Number.isInteger(error?.retryAfter) && error.retryAfter >= 0 && error.retryAfter <= 300) {
          res.setHeader('Retry-After', String(error.retryAfter))
        }
        json(res, errorBody(error), status)
      }
    },
  )
  server.maxConnections = 64
  async function stop() {
    turns?.close()
    const stopped = new Promise((resolve) => server.close(resolve))
    server.closeAllConnections()
    try {
      await Promise.all([stopped, tasks?.service?.close(), transport?.close(), git?.close()])
      localMcpService?.close()
    } finally {
      await mini?.close()
    }
  }
  const close = () => (shutdown ??= stop())
  try {
    // Reserve the bridge address before acquiring a database or a desktop.
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    host = '127.0.0.1:' + server.address().port
    origin = 'http://' + host
    if (!transport) {
      const { createTransport } = await import('./managed/transport.mjs')
      let mcp = mcpService
      if (!mcp) {
        const source = resolveSettingsSource({
          ...(mcpSettingsFile !== undefined ? { settingsFile: mcpSettingsFile } : {}),
          env,
        })
        const store = createSettingsStore(source, { env })
        mcp = createMcpService({
          store,
          registry: createRegistryClient(),
          tags: createTags(),
        })
        localMcpService = mcp
      }
      mini = await connect({ env, offline, signal })
      transport = createTransport({ cwd, baseUrl: mini.baseUrl, apiKey: mini.apiKey, fetch: mini.fetch, mcp })
    }
    signal?.throwIfAborted()
    turns = createTurns(transport)
    const file = workspaceFile ?? defaultWorkspaceFile(cwd, env)
    const workspaces = createWorkspaceStore({ cwd, file })
    if (transport.submit && transport.inspect) tasks = { store: createTaskStore(file + '.tasks.json') }
    // gitOptions lets tests inject a fake process runner without touching PATH.
    git = createGitService({
      cwd,
      env,
      reposDir: resolve(reposDir ?? defaultReposDir(env)),
      ...gitOptions,
    })
    await git.init()
    api = createApi({ extensions, cwd, desktop, transport, turns, workspaces, tasks, git, instanceId, webSession, launch, mini, consumeLaunch })
    mini?.exited?.then(() => {
      if (shutdown) return
      console.error('托管的 Mini 已退出，请检查 mise -E mini run mini logs 后重新启动工作台')
      process.exitCode = 1
      close().catch((error) => console.error(messageOf(error)))
    })
    return { origin, pairingCode, launchToken, launchUrl: origin + '/?token=' + launchToken, launch, close }
  } catch (error) {
    return failStartup(error, close)
  }
}

function announce({ origin, pairingCode, launchUrl }) {
  console.log('Peri · ' + launchUrl)
  if (process.stderr.isTTY) console.error('本次配对码  ' + pairingCode)
}

export async function runCli(args = process.argv.slice(2), desktop, ready = announce) {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: 'string' },
      cwd: { type: 'string' },
      offline: { type: 'boolean' },
      desktop: { type: 'string' },
      launch: { type: 'boolean' },
      dist: { type: 'string' },
      'repos-dir': { type: 'string' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    console.log(
      'node bridge/server.mjs [--cwd DIR] [--repos-dir DIR] [--offline] [--port 49168] [--dist DIR] [--desktop EXE [--launch]]',
    )
    return
  }
  if (values.port !== undefined && !/^\d+$/.test(values.port)) throw new Error('无效的端口号')
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port)
  if (desktop && (values.desktop || values.launch)) throw new Error('桌面启动器已指定应用程序')
  if (values.launch && !values.desktop) throw new Error('--launch 需要同时指定 --desktop')
  const controller = new AbortController()
  let bridge
  const close = () => {
    controller.abort()
    return bridge?.close().catch((error) => {
      console.error(messageOf(error))
      process.exitCode = 1
    })
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const event of signals) process.on(event, close)
  try {
    const auto = Boolean(desktop || values.launch)
    bridge = await startBridge({
      ...values, port, desktop: desktop ?? values.desktop, reposDir: values['repos-dir'], signal: controller.signal,
      onDesktopExit: auto ? (code, signal) => {
        if (code !== 0) {
          console.error('桌面应用未正常退出（' + (signal ?? code) + '），请检查 NSH 桌面运行环境')
          process.exitCode = 1
        }
        close()
      } : undefined,
    })
    if (controller.signal.aborted) return await bridge.close()
    ready({ origin: bridge.origin, pairingCode: bridge.pairingCode, launchUrl: bridge.launchUrl })
    if (auto) await bridge.launch()
  } catch (error) {
    for (const event of signals) process.off(event, close)
    if (!controller.signal.aborted || error instanceof AggregateError) {
      return failStartup(error, () => bridge?.close())
    }
    await bridge?.close()
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runCli().catch((error) => {
    console.error(messageOf(error))
    process.exitCode = 1
  })
}
