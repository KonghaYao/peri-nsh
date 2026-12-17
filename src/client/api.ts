import { batch, UrlScheme, signal } from "nsh";
import { desktopAvailable, miniMode, port, pairing, instance } from "../state/connection";
import { api, live, post, web, webSession } from "./http";
export { ApiError, origin, post, api, web } from "./http";
import {
  switchWorkspace,
  busy,
  activeThread,
  ready,
  remote,
  cursor,
  dotUnavailable,
  type DotMapping,
} from "../state/workspace";
import { tell, fail, visit } from "../state/shell";
import { discover } from "../state/sessions";
import type { SessionInfo } from "../domain";

export const pending = signal("");
export const connecting = signal(false);
export const connectError = signal("");
export type McpRegistryRef = { source: string; sourceAlias?: string; name: string; version: string };
export type McpGlobalServer = {
  name: string;
  transport: string;
  disabled: boolean;
  registry?: McpRegistryRef;
  canUninstall: boolean;
  entryTag?: string;
};
export type McpGlobalResult = { writable: boolean; servers: McpGlobalServer[] };
export type McpSessionServerSummary = {
  name: string;
  status: string;
  transport?: string;
  version?: string;
  toolCount?: number;
  resourceCount?: number;
  disabled?: boolean;
  error?: string;
  registry?: McpRegistryRef;
};
export type McpSessionList = {
  logicalId: string;
  initPhase: string;
  servers: McpSessionServerSummary[];
  truncated: boolean;
};
export type McpSessionServerDetail = McpSessionServerSummary & {
  protocolVersion?: string;
  connectedAt?: string;
  cached?: boolean;
  endpoint?: string;
  tools?: { name: string; description?: string }[];
  resources?: { name?: string; description?: string }[];
  toolsTruncated?: boolean;
  resourcesTruncated?: boolean;
};
export type McpSessionDetail = {
  logicalId: string;
  initPhase: string;
  server: McpSessionServerDetail;
};
export type McpMarketItem = {
  name: string;
  version: string;
  description: string;
  status: string;
  title?: string;
};
export type McpMarketList = {
  source: string;
  sourceAlias?: string;
  items: McpMarketItem[];
  nextCursor?: string;
};
export type McpInstallPlan = {
  kind: "http" | "npm";
  registryType?: string;
  transport: string;
  registryBaseUrl?: string;
  identifier?: string;
  version?: string;
  runtimeHint?: string;
  targetDisplay: string;
  warnings?: string[];
};
export type McpMarketInstall = {
  allowed: boolean;
  reason?: string;
  suggestedName?: string;
  transport?: string;
  targetDisplay?: string;
  planTag?: string;
  kind?: "http" | "npm";
  warnings?: string[];
  plan?: McpInstallPlan;
};
export type McpMarketDetail = {
  source: string;
  sourceAlias?: string;
  name: string;
  version: string;
  title?: string;
  description: string;
  status: string;
  install: McpMarketInstall;
};
export type McpRuntime = {
  status: "applied" | "skipped" | "failed" | "pending";
  logicalId?: string;
  reason?: string;
  result?: string;
};
export type McpReceipt = {
  config: "committed" | "unchanged";
  outcome:
    | "installed"
    | "removed"
    | "already_installed"
    | "already_absent"
    | "updated"
    | "already_up_to_date";
  name: string;
  appliesTo: "new_host_assemblies";
  runtime: McpRuntime;
  fromVersion?: string;
  toVersion?: string;
};
export type McpCheckStatus = "up_to_date" | "update_available" | "unavailable";
export type McpCheckItem = {
  localName: string;
  registry: McpRegistryRef;
  status: McpCheckStatus;
  latestVersion?: string;
  planTag?: string;
  plan?: McpInstallPlan;
  reason?: string;
  installChanged?: boolean;
  installMethodChanged?: boolean;
  checkedAt?: string;
};
export type McpCheckResult = { observedAt: string; items: McpCheckItem[] };
export type McpDoctorStatus = "pass" | "warn" | "fail" | "unknown" | "skip";
export type McpDiagnosticNode = {
  id: string;
  instance?: string;
  scope?: "global" | "project" | "plugin" | "builtin" | "acp" | "workspace_remote" | "unknown";
  transport?: string;
  status: McpDoctorStatus;
  blocking: boolean;
  message: string;
  remediation?: string;
  observedAt: string;
  mode: "static" | "deep";
  children?: McpDiagnosticNode[];
};
export type McpDoctorResult = { mode: "static" | "deep"; observedAt: string; roots: McpDiagnosticNode[] };
export type HistoryPage = DotMapping & { sessions: SessionInfo[]; nextCursor?: string };
export async function launchDesktop() {
  if (!desktopAvailable() || !instance()) throw Error("本机服务未配置桌面应用");
  return api("desktop");
}
export async function guarded(f: () => Promise<void>) {
  if (activeThread() || busy()) {
    tell("请先等待当前操作完成，或停止生成");
    return;
  }
  busy.set(true);
  pending.set("");
  try {
    await f();
  } catch (e) {
    pending.set(String(e));
    fail(e);
  } finally {
    busy.set(false);
  }
}
// Session storage is scoped to this tab and origin. Disabled storage only
// means the user will be asked to pair again after reloading.
async function attach(newPort: string, secret: string, page: number) {
  const next = { port: newPort.trim(), pairing: secret.trim(), instance: "" };
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(next.pairing)) throw Error("请输入终端显示的配对码");
  const response = await post("info", {}, undefined, next);
  const info = (await response.json()) as DotMapping & {
    cwd: string;
    version: string;
    instanceId: string;
    backend: string;
    desktop: boolean;
    miniMode: "managed" | "external";
  };
  if (
    info.version !== "1" || !info.cwd || !info.instanceId ||
    info.backend !== "mini" || !["managed", "external"].includes(info.miniMode)
  ) throw Error("当前服务版本不兼容，请连接 Peri Mini");
  next.instance = info.instanceId;
  if (web) {
    const token = response.headers.get("X-Peri-Web-Session");
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw Error("未收到有效的网页凭据，请检查本机服务版本");
    next.pairing = token;
    webSession(token);
  }
  const history = await api<HistoryPage>("list", {}, next);
  if (!Array.isArray(history.sessions)) throw Error("会话列表格式无效");
  if (!(await switchWorkspace(info.cwd, page, next))) return false;
  batch(() => {
    desktopAvailable.set(info.desktop === true);
    miniMode.set(info.miniMode);
    port.set(next.port);
    pairing.set(next.pairing);
    instance.set(next.instance);
    discover(history.sessions, history.dotSessionId !== undefined || history.dotUnavailable ? history : info);
    remote.set(history.sessions);
    cursor.set(history.nextCursor || "");
  });
  return true;
}
export async function connect(newPort = port(), secret = pairing()) {
  connectError.set("");
  await guarded(async () => {
    const page = visit();
    if (await attach(newPort, secret, page)) {
      if (!dotUnavailable()) tell("已连接 Peri");
    } else throw Error("连接已取消，请重试");
  });
  if (!busy() && !ready() && pending()) connectError.set(pending());
}
let attemptedLaunchToken = "";

function takeLaunchToken() {
  if (!web) return "";
  try {
    const current = UrlScheme.url();
    if (!current) return "";
    const url = new URL(current);
    const token = url.searchParams.get("token")?.trim() || "";
    if (!token || token === attemptedLaunchToken) return "";
    attemptedLaunchToken = token;
    url.searchParams.delete("token");
    try {
      UrlScheme.setUrl(url.toString(), { history: "replace" });
    } catch {
      // Address cleanup is best effort; never retry the same token.
    }
    return token;
  } catch {
    return "";
  }
}

export async function autoConnect(code = "") {
  if (!web || connecting() || busy()) return;
  const explicit = code.trim();
  const launch = takeLaunchToken();
  const secret = explicit || launch || webSession();
  if (!secret) return;
  connecting.set(true);
  connectError.set("");
  try {
    const page = visit();
    if (!(await attach(port(), secret, page))) throw Error("连接已取消，请重试");
  } catch (e) {
    connectError.set(e instanceof Error ? e.message : String(e));
  } finally {
    connecting.set(false);
  }
}
const MCP_TIMEOUT = 30000;
function readSignal(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(MCP_TIMEOUT);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
async function readMcp<T>(method: string, body: object, signal?: AbortSignal): Promise<T> {
  return (await post(method, body, readSignal(signal))).json() as Promise<T>;
}
async function writeMcp<T>(method: string, body: object): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MCP_TIMEOUT);
  try {
    return (await (await post(method, body, controller.signal)).json()) as T;
  } finally {
    clearTimeout(timer);
  }
}
export function mcpGlobal(signal?: AbortSignal) {
  return readMcp<McpGlobalResult>("mcp", {}, signal);
}
export function mcpSession(sessionId: string, signal?: AbortSignal) {
  return readMcp<McpSessionList>("mcp", { sessionId }, signal);
}
export function mcpSessionDetail(sessionId: string, serverName: string, signal?: AbortSignal) {
  return readMcp<McpSessionDetail>("mcp", { sessionId, serverName }, signal);
}
export function mcpMarketList(input: { q?: string; cursor?: string } = {}, signal?: AbortSignal) {
  const body: { q?: string; cursor?: string } = {};
  if (input.q) body.q = input.q;
  if (input.cursor) body.cursor = input.cursor;
  return readMcp<McpMarketList>("mcp/market/list", body, signal);
}
export function mcpMarketDetail(name: string, version: string, signal?: AbortSignal) {
  return readMcp<McpMarketDetail>("mcp/market/detail", { name, version }, signal);
}
export function mcpInstall(input: {
  name: string;
  version: string;
  localName: string;
  planTag: string;
  sessionId?: string;
}) {
  const body: Record<string, string> = {
    name: input.name,
    version: input.version,
    localName: input.localName,
    planTag: input.planTag,
  };
  if (input.sessionId) body.sessionId = input.sessionId;
  return writeMcp<McpReceipt>("mcp/install", body);
}
export function mcpUninstall(input: { localName: string; entryTag: string; sessionId?: string }) {
  const body: Record<string, string> = { localName: input.localName, entryTag: input.entryTag };
  if (input.sessionId) body.sessionId = input.sessionId;
  return writeMcp<McpReceipt>("mcp/uninstall", body);
}
export function mcpCheck(input: { localName?: string } = {}, signal?: AbortSignal) {
  const body: { localName?: string } = {};
  if (input.localName) body.localName = input.localName;
  return readMcp<McpCheckResult>("mcp/check", body, signal);
}
export function mcpUpdate(input: {
  localName: string;
  version: string;
  planTag: string;
  sessionId?: string;
}) {
  const body: Record<string, string> = {
    localName: input.localName,
    version: input.version,
    planTag: input.planTag,
  };
  if (input.sessionId) body.sessionId = input.sessionId;
  return writeMcp<McpReceipt>("mcp/update", body);
}
export function mcpDoctor(input: { localName?: string; deep?: boolean } = {}, signal?: AbortSignal) {
  if (input.deep && !input.localName) return Promise.reject(new Error("deep doctor requires localName"));
  const body: { localName?: string; deep?: boolean } = {};
  if (input.localName) body.localName = input.localName;
  if (input.deep) body.deep = true;
  return readMcp<McpDoctorResult>("mcp/doctor", body, signal);
}

export async function ensureSession(
  body: { sessionId: string } | { title?: string; model?: string },
  signal: AbortSignal,
  creationId?: string,
) {
  const result = (await (await post("prepare", body, signal, live(), creationId)).json()) as { sessionId: string; model?: string };
  if (!result.sessionId || typeof result.sessionId !== "string") throw Error("Peri 未返回会话标识");
  if ("sessionId" in body && result.sessionId !== body.sessionId) throw Error("Peri 未保持同一会话标识");
  return result;
}
