import { connectDispatch } from "../state/dispatch";
import { hasActivity } from "../state/live";
import { batch, UrlScheme, signal } from "nsh";
import {
  desktopAvailable,
  port,
  pairing,
  instance,
  setDesktopAvailable,
  setMiniMode,
  setPort,
  setPairing,
  setInstance,
} from "../state/connection";
import { api, live, post, web, webSession } from "./http";
export { ApiError, origin, post, api, web } from "./http";
import {
  switchWorkspace,
  busy,
  ready,
  setBusy,
  setCursor,
  setRemote,
} from "../state/workspace";
import { tell, fail, visit } from "../state/shell";
import { discover } from "../state/sessions";
import type { SessionInfo } from "../domain";

const pendingState = signal("");
const connectingState = signal(false);
const connectErrorState = signal("");

/** The latest pending operation error (tracked where it is read). */
export const pending = () => pendingState();
/** Whether the client is connecting automatically (tracked where it is read). */
export const connecting = () => connectingState();
/** The last connection error message (tracked where it is read). */
export const connectError = () => connectErrorState();

/** Records the latest pending operation error. */
export function setPending(next: string) {
  pendingState.set(next);
}
/** Records whether the client is connecting automatically. */
export function setConnecting(next: boolean) {
  connectingState.set(next);
}
/** Records the last connection error message. */
export function setConnectError(next: string) {
  connectErrorState.set(next);
}
export type McpRegistryRef = { source: string; sourceAlias?: string; name: string; version: string };
export type McpGlobalServer = {
  name: string;
  transport: string;
  disabled: boolean;
  registry?: McpRegistryRef;
  canUninstall: boolean;
  entryTag?: string;
};
export type McpGlobalResult = { writable: boolean; servers: McpGlobalServer[]; sources?: McpSourceOption[] };
export type McpSourceOption = { source: string; sourceAlias?: string };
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
  sources?: McpSourceOption[];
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
  runtime: { status: "skipped"; reason?: string };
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
export type HistoryPage = { sessions: SessionInfo[]; nextCursor?: string };
export async function launchDesktop() {
  if (!desktopAvailable() || !instance()) throw Error("本机服务未配置桌面应用");
  return api("desktop");
}
export async function guarded(f: () => Promise<void>) {
  if (hasActivity() || busy()) {
    tell("请先等待当前操作完成，或停止生成");
    return;
  }
  setBusy(true);
  setPending("");
  try {
    await f();
  } catch (e) {
    setPending(String(e));
    fail(e);
  } finally {
    setBusy(false);
  }
}
// Session storage is scoped to this tab and origin. Disabled storage only
// means the user will be asked to pair again after reloading.
async function attach(newPort: string, secret: string, page: number) {
  const next = { port: newPort.trim(), pairing: secret.trim(), instance: "" };
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(next.pairing)) throw Error("请输入终端显示的配对码");
  const response = await post("info", {}, undefined, next);
  const info = (await response.json()) as {
    cwd: string;
    version: string;
    instanceId: string;
    backend: string;
    desktop: boolean;
    miniMode: "managed" | "external";
    coordination?: boolean;
    taskReview?: boolean;
    autonomous?: boolean;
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
    setDesktopAvailable(info.desktop === true);
    setMiniMode(info.miniMode);
    setPort(next.port);
    setPairing(next.pairing);
    setInstance(next.instance);
    discover(history.sessions);
    setRemote(history.sessions);
    setCursor(history.nextCursor || "");
    connectDispatch(info.coordination === true, info.taskReview === true, info.autonomous === true);
  });
  return true;
}
export async function connect(newPort = port(), secret = pairing()) {
  setConnectError("");
  await guarded(async () => {
    const page = visit();
    if (await attach(newPort, secret, page)) {
      tell("已连接 Peri");
    } else throw Error("连接已取消，请重试");
  });
  if (!busy() && !ready() && pending()) setConnectError(pending());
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
  setConnecting(true);
  setConnectError("");
  try {
    const page = visit();
    if (!(await attach(port(), secret, page))) throw Error("连接已取消，请重试");
  } catch (e) {
    setConnectError(e instanceof Error ? e.message : String(e));
  } finally {
    setConnecting(false);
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
export type McpSettingsData = { name: string; disabled: boolean; direct: boolean; configTag: string };
export function mcpSettings(localName: string, signal?: AbortSignal) {
  return readMcp<McpSettingsData>("mcp/settings", { localName }, signal);
}
export function mcpConfigure({ name, disabled, direct, configTag }: McpSettingsData) {
  return writeMcp<McpSettingsData>("mcp/configure", { localName: name, disabled, direct, configTag });
}
export function mcpMarketList(
  input: { q?: string; cursor?: string; source?: string } = {},
  signal?: AbortSignal,
) {
  const body: { q?: string; cursor?: string; source?: string } = {};
  if (input.q) body.q = input.q;
  if (input.cursor) body.cursor = input.cursor;
  if (input.source) body.source = input.source;
  return readMcp<McpMarketList>("mcp/market/list", body, signal);
}
export function mcpMarketDetail(name: string, version: string, source?: string, signal?: AbortSignal) {
  const body: { name: string; version: string; source?: string } = { name, version };
  if (source) body.source = source;
  return readMcp<McpMarketDetail>("mcp/market/detail", body, signal);
}
export function mcpInstall(input: {
  name: string;
  version: string;
  localName: string;
  planTag: string;
}) {
  return writeMcp<McpReceipt>("mcp/install", {
    name: input.name,
    version: input.version,
    localName: input.localName,
    planTag: input.planTag,
  });
}
export function mcpUninstall(input: { localName: string; entryTag: string }) {
  return writeMcp<McpReceipt>("mcp/uninstall", { localName: input.localName, entryTag: input.entryTag });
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
}) {
  return writeMcp<McpReceipt>("mcp/update", {
    localName: input.localName,
    version: input.version,
    planTag: input.planTag,
  });
}

export type GitRepo = {
  nameWithOwner: string;
  description: string;
  isPrivate: boolean;
  url: string;
};
export type GitHubReason =
  | "gh_missing"
  | "gh_not_logged_in"
  | "gh_failed"
  | "gh_timeout"
  | "gh_bad_response"
  | "gh_output_limit";
export type GitHubReposResult =
  | { status: "ready"; repos: GitRepo[] }
  | { status: "unavailable"; reason: GitHubReason; message: string };
export type GitCloneStatus = "queued" | "cloning" | "ready" | "failed";
export type GitCloneState = {
  projectId?: string;
  status: GitCloneStatus;
  path?: string;
  error?: string;
  code?: string;
  url?: string;
  updatedAt: number;
};
export type GitStatusResult = { states: Record<string, GitCloneState> };

function readGit<T>(method: string, body: object, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(MCP_TIMEOUT);
  const merged = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return post(method, body, merged).then((response) => response.json() as Promise<T>);
}
function writeGit<T>(method: string, body: object): Promise<T> {
  return post(method, body).then((response) => response.json() as Promise<T>);
}
export function gitGithub(signal?: AbortSignal) {
  return readGit<GitHubReposResult>("git/github", {}, signal);
}
export function gitClone(projectId: string, url: string) {
  return writeGit<GitCloneState>("git/clone", { projectId, url });
}
export function gitStatus(projectIds?: string[], signal?: AbortSignal) {
  const body: { projectIds?: string[] } = {};
  if (projectIds?.length) body.projectIds = projectIds;
  return readGit<GitStatusResult>("git/status", body, signal);
}

export async function ensureSession(
  body: ({ sessionId: string } | { title?: string; model?: string }) & { projectId?: string },
  signal: AbortSignal,
  creationId?: string,
) {
  const result = (await (await post("prepare", body, signal, live(), creationId)).json()) as { sessionId: string; model?: string };
  if (!result.sessionId || typeof result.sessionId !== "string") throw Error("Peri 未返回会话标识");
  if ("sessionId" in body && result.sessionId !== body.sessionId) throw Error("Peri 未保持同一会话标识");
  return result;
}
