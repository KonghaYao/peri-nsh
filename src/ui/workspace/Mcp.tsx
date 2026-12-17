import { Scroll, Text, View, cleanup, effect, signal, windowSize, type ScrollRef } from "nsh";
import {
  ApiError,
  mcpCheck,
  mcpDoctor,
  mcpGlobal,
  mcpInstall,
  mcpMarketDetail,
  mcpMarketList,
  mcpSession,
  mcpSessionDetail,
  mcpUninstall,
  mcpUpdate,
  type McpCheckItem,
  type McpCheckResult,
  type McpDiagnosticNode,
  type McpDoctorResult,
  type McpGlobalResult,
  type McpGlobalServer,
  type McpInstallPlan,
  type McpMarketDetail,
  type McpMarketInstall,
  type McpMarketItem,
  type McpMarketList,
  type McpReceipt,
  type McpRegistryRef,
  type McpSessionDetail,
  type McpSessionList,
  type McpSessionServerDetail,
  type McpSessionServerSummary,
} from "../../client/api";
import { instance } from "../../state/connection";
import { visit } from "../../state/shell";
import { current } from "../../state/workspace";
import { Btn, Empty, danger, gray, hover, ink, line, muted, paper, rail, row, warning } from "../shared/controls";
import { Action, Explain, Field, Primary, Rule, Section } from "../shared/form";
import { mcpLocalNameProblem } from "../../../shared/mcp-name.mjs";

type WriteState = {
  kind: "pending" | "saved" | "partial" | "unknown" | "error";
  title: string;
  detail: string;
  code?: string;
};
type CheckState = { loading: boolean; error: string; result?: McpCheckItem };
type MarketAction = { kind: "first" | "search" | "more"; q: string; cursor?: string };
type MarketDetailTarget = { name: string; version: string };
type UpdateTarget = {
  localName: string;
  version: string;
  planTag: string;
  plan?: McpInstallPlan;
  warnings?: string[];
  fromVersion?: string;
};

class BadMcpResponse extends Error {
  constructor() {
    super("bad mcp response");
    this.name = "BadMcpResponse";
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
function safeString(value: unknown, max = 500): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\r\n/g, "\n").trim();
  if (!text) return undefined;
  return text.slice(0, max);
}
function opaqueString(value: unknown, max = 500): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return value.slice(0, max);
}
function safeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function warningList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw.flatMap((entry) => {
    const text = safeString(entry, 400);
    return text ? [text] : [];
  });
  return list.length ? list : undefined;
}
function sanitizeRegistry(raw: unknown): McpRegistryRef | undefined {
  const r = record(raw);
  if (!r) return undefined;
  const source = safeString(r.source, 500);
  const name = safeString(r.name, 200);
  const version = safeString(r.version, 120);
  if (!source || !name || !version) return undefined;
  const out: McpRegistryRef = { source, name, version };
  const sourceAlias = safeString(r.sourceAlias, 200);
  if (sourceAlias) out.sourceAlias = sourceAlias;
  return out;
}
function sanitizePlan(raw: unknown): McpInstallPlan | undefined {
  const r = record(raw);
  if (!r) return undefined;
  const kind = r.kind === "http" || r.kind === "npm" ? r.kind : undefined;
  const transport = safeString(r.transport, 120);
  const targetDisplay = safeString(r.targetDisplay, 500);
  if (!kind || !transport || !targetDisplay) return undefined;
  const out: McpInstallPlan = { kind, transport, targetDisplay };
  const registryType = safeString(r.registryType, 120);
  if (registryType) out.registryType = registryType;
  const registryBaseUrl = safeString(r.registryBaseUrl, 500);
  if (registryBaseUrl) out.registryBaseUrl = registryBaseUrl;
  const identifier = safeString(r.identifier, 300);
  if (identifier) out.identifier = identifier;
  const version = safeString(r.version, 120);
  if (version) out.version = version;
  const runtimeHint = safeString(r.runtimeHint, 120);
  if (runtimeHint) out.runtimeHint = runtimeHint;
  const warnings = warningList(r.warnings);
  if (warnings) out.warnings = warnings;
  return out;
}
function sanitizeGlobal(raw: unknown): McpGlobalResult | undefined {
  const r = record(raw);
  if (!r || typeof r.writable !== "boolean" || !Array.isArray(r.servers)) return undefined;
  const servers = r.servers.flatMap((entry) => {
    const s = record(entry);
    if (!s) return [];
    const name = safeString(s.name, 4096);
    if (!name) return [];
    const out: McpGlobalServer = {
      name,
      transport: safeString(s.transport, 120) ?? "未知",
      disabled: s.disabled === true,
      canUninstall: s.canUninstall === true,
    };
    const registry = sanitizeRegistry(s.registry);
    if (registry) out.registry = registry;
    const entryTag = opaqueString(s.entryTag, 500);
    if (entryTag) out.entryTag = entryTag;
    return [out];
  });
  return { writable: r.writable, servers };
}
function sanitizeSummary(raw: unknown): McpSessionServerSummary | undefined {
  const r = record(raw);
  if (!r) return undefined;
  const name = safeString(r.name, 4096);
  if (!name) return undefined;
  const out: McpSessionServerSummary = { name, status: safeString(r.status, 100) ?? "unknown" };
  const transport = safeString(r.transport, 120);
  if (transport) out.transport = transport;
  const version = safeString(r.version, 120);
  if (version) out.version = version;
  const toolCount = safeNumber(r.toolCount);
  if (toolCount !== undefined) out.toolCount = toolCount;
  const resourceCount = safeNumber(r.resourceCount);
  if (resourceCount !== undefined) out.resourceCount = resourceCount;
  if (typeof r.disabled === "boolean") out.disabled = r.disabled;
  const error = safeString(r.error, 500);
  if (error) out.error = error;
  const registry = sanitizeRegistry(r.registry);
  if (registry) out.registry = registry;
  return out;
}
function sanitizeSessionList(raw: unknown): McpSessionList | undefined {
  const r = record(raw);
  if (!r || !Array.isArray(r.servers)) return undefined;
  const servers = r.servers.flatMap((entry) => {
    const s = sanitizeSummary(entry);
    return s ? [s] : [];
  });
  return {
    logicalId: safeString(r.logicalId, 200) ?? "",
    initPhase: safeString(r.initPhase, 100) ?? "",
    servers,
    truncated: r.truncated === true,
  };
}
function sanitizeSessionDetail(raw: unknown): McpSessionDetail | undefined {
  const r = record(raw);
  const serverRaw = record(r?.server);
  if (!r || !serverRaw) return undefined;
  const base = sanitizeSummary(serverRaw);
  if (!base) return undefined;
  const server: McpSessionServerDetail = { ...base };
  const protocolVersion = safeString(serverRaw.protocolVersion, 120);
  if (protocolVersion) server.protocolVersion = protocolVersion;
  const connectedAt = safeString(serverRaw.connectedAt, 120);
  if (connectedAt) server.connectedAt = connectedAt;
  if (typeof serverRaw.cached === "boolean") server.cached = serverRaw.cached;
  const endpoint = safeString(serverRaw.endpoint, 800);
  if (endpoint) server.endpoint = endpoint;
  if (Array.isArray(serverRaw.tools)) {
    server.tools = serverRaw.tools.flatMap((entry) => {
      const t = record(entry);
      if (!t) return [];
      const name = safeString(t.name, 300);
      if (!name) return [];
      const item: { name: string; description?: string } = { name };
      const description = safeString(t.description, 1000);
      if (description) item.description = description;
      return [item];
    });
  }
  if (Array.isArray(serverRaw.resources)) {
    server.resources = serverRaw.resources.flatMap((entry) => {
      const t = record(entry);
      if (!t) return [];
      const name = safeString(t.name, 300);
      const description = safeString(t.description, 1000);
      if (!name && !description) return [];
      const item: { name?: string; description?: string } = {};
      if (name) item.name = name;
      if (description) item.description = description;
      return [item];
    });
  }
  if (typeof serverRaw.toolsTruncated === "boolean") server.toolsTruncated = serverRaw.toolsTruncated;
  if (typeof serverRaw.resourcesTruncated === "boolean") server.resourcesTruncated = serverRaw.resourcesTruncated;
  return {
    logicalId: safeString(r.logicalId, 200) ?? "",
    initPhase: safeString(r.initPhase, 100) ?? "",
    server,
  };
}
function sanitizeMarketList(raw: unknown): McpMarketList | undefined {
  const r = record(raw);
  if (!r || !Array.isArray(r.items)) return undefined;
  const items = r.items.flatMap((entry) => {
    const item = record(entry);
    if (!item) return [];
    const name = safeString(item.name, 200);
    const version = safeString(item.version, 120);
    if (!name || !version) return [];
    const out: McpMarketItem = {
      name,
      version,
      description: safeString(item.description, 1200) ?? "",
      status: safeString(item.status, 100) ?? "",
    };
    const title = safeString(item.title, 300);
    if (title) out.title = title;
    return [out];
  });
  const out: McpMarketList = { source: safeString(r.source, 500) ?? "", items };
  const sourceAlias = safeString(r.sourceAlias, 200);
  if (sourceAlias) out.sourceAlias = sourceAlias;
  const nextCursor = opaqueString(r.nextCursor, 500);
  if (nextCursor) out.nextCursor = nextCursor;
  return out;
}
function sanitizeMarketDetail(raw: unknown): McpMarketDetail | undefined {
  const r = record(raw);
  if (!r) return undefined;
  const name = safeString(r.name, 200);
  const version = safeString(r.version, 120);
  const installRaw = record(r.install);
  if (!name || !version || !installRaw) return undefined;
  const install: McpMarketInstall = { allowed: installRaw.allowed === true };
  const reason = safeString(installRaw.reason, 500);
  if (reason) install.reason = reason;
  const suggestedName = safeString(installRaw.suggestedName, 200);
  if (suggestedName) install.suggestedName = suggestedName;
  const transport = safeString(installRaw.transport, 120);
  if (transport) install.transport = transport;
  const targetDisplay = safeString(installRaw.targetDisplay, 500);
  if (targetDisplay) install.targetDisplay = targetDisplay;
  const planTag = opaqueString(installRaw.planTag, 500);
  if (planTag) install.planTag = planTag;
  if (installRaw.kind === "http" || installRaw.kind === "npm") install.kind = installRaw.kind;
  const warnings = warningList(installRaw.warnings);
  if (warnings) install.warnings = warnings;
  const plan = sanitizePlan(installRaw.plan);
  if (plan) install.plan = plan;
  const out: McpMarketDetail = {
    source: safeString(r.source, 500) ?? "",
    name,
    version,
    description: safeString(r.description, 1200) ?? "",
    status: safeString(r.status, 100) ?? "",
    install,
  };
  const sourceAlias = safeString(r.sourceAlias, 200);
  if (sourceAlias) out.sourceAlias = sourceAlias;
  const title = safeString(r.title, 300);
  if (title) out.title = title;
  return out;
}
function sanitizeCheckResult(raw: unknown): McpCheckResult | undefined {
  const r = record(raw);
  if (!r || !Array.isArray(r.items)) return undefined;
  const items = r.items.flatMap((entry) => {
    const item = record(entry);
    if (!item) return [];
    const localName = safeString(item.localName, 4096);
    const registry = sanitizeRegistry(item.registry);
    const status = item.status === "up_to_date" || item.status === "update_available" || item.status === "unavailable"
      ? item.status
      : undefined;
    if (!localName || !registry || !status) return [];
    const out: McpCheckItem = { localName, registry, status };
    const latestVersion = safeString(item.latestVersion, 120);
    if (latestVersion) out.latestVersion = latestVersion;
    const planTag = opaqueString(item.planTag, 500);
    if (planTag) out.planTag = planTag;
    const plan = sanitizePlan(item.plan);
    if (plan) out.plan = plan;
    const reason = safeString(item.reason, 500);
    if (reason) out.reason = reason;
    if (typeof item.installChanged === "boolean") out.installChanged = item.installChanged;
    if (typeof item.installMethodChanged === "boolean") out.installMethodChanged = item.installMethodChanged;
    const checkedAt = safeString(item.checkedAt, 120);
    if (checkedAt) out.checkedAt = checkedAt;
    return [out];
  });
  return { observedAt: safeString(r.observedAt, 120) ?? "", items };
}
function sanitizeDoctorNode(raw: unknown, fallbackMode: "static" | "deep"): McpDiagnosticNode | undefined {
  const r = record(raw);
  if (!r) return undefined;
  const id = safeString(r.id, 300);
  if (!id) return undefined;
  const status = r.status === "pass" || r.status === "warn" || r.status === "fail" ||
      r.status === "unknown" || r.status === "skip"
    ? r.status
    : undefined;
  if (!status) return undefined;
  const mode: "static" | "deep" = r.mode === "deep" ? "deep" : r.mode === "static" ? "static" : fallbackMode;
  const out: McpDiagnosticNode = {
    id,
    status,
    blocking: r.blocking === true,
    message: safeString(r.message, 1200) ?? "",
    observedAt: safeString(r.observedAt, 120) ?? "",
    mode,
  };
  const instance = safeString(r.instance, 300);
  if (instance) out.instance = instance;
  const scope = r.scope === "global" || r.scope === "project" || r.scope === "plugin" ||
      r.scope === "builtin" || r.scope === "acp" || r.scope === "workspace_remote" ||
      r.scope === "unknown"
    ? r.scope
    : undefined;
  if (scope) out.scope = scope;
  const transport = safeString(r.transport, 120);
  if (transport) out.transport = transport;
  const remediation = safeString(r.remediation, 1200);
  if (remediation) out.remediation = remediation;
  if (Array.isArray(r.children)) {
    const children = r.children.flatMap((entry) => {
      const child = sanitizeDoctorNode(entry, mode);
      return child ? [child] : [];
    });
    if (children.length) out.children = children;
  }
  return out;
}
function sanitizeDoctorResult(raw: unknown): McpDoctorResult | undefined {
  const r = record(raw);
  if (!r || !Array.isArray(r.roots) || (r.mode !== "static" && r.mode !== "deep")) return undefined;
  const mode: "static" | "deep" = r.mode;
  const roots = r.roots.flatMap((entry) => {
    const node = sanitizeDoctorNode(entry, mode);
    return node ? [node] : [];
  });
  return {
    mode,
    observedAt: safeString(r.observedAt, 120) ?? "",
    roots,
  };
}

function apiErrorText(e: ApiError): string {
  switch (e.code) {
    case "PERI_SCOPE":
      return "当前会话不归属此工作区，无法读取或操作。";
    case "PERI_SESSION":
      return "会话标识无效，请重新打开会话后重试。";
    case "invalid_input":
      return "请求参数无效，请检查输入后重试。";
    case "mcp_config_read_only":
      return "此 Mini 的全局配置为只读，不能修改 MCP 配置。";
    case "mcp_session_unsupported":
      return "当前会话不支持 MCP 运行控制。";
    case "unknown_agent":
      return "找不到对应会话，请重新打开会话后重试。";
    case "mcp_server_not_found":
      return "找不到这个 MCP 服务，请刷新后重试。";
    case "mcp_market_not_found":
      return "找不到这个 Market 服务或版本。";
    case "mcp_session_not_live":
      return "当前会话未在线或尚未启动，无法读取其 MCP 服务。请稍后重试。";
    case "mcp_name_conflict":
      return "同名服务已存在，请换一个本机名称后重试。";
    case "mcp_config_conflict":
      return "配置在确认后发生变化，请刷新后重试。";
    case "mcp_plan_changed":
      return "服务详情或安装计划已变化，请重新检查更新或详情后确认。";
    case "mcp_write_busy":
      return "另一个配置写入正在进行，请稍后重试。";
    case "mcp_not_installable":
      return "该服务当前不可安装，请查看服务详情中的原因。";
    case "mcp_market_rate_limited":
      return e.retryAfter !== undefined
        ? "Market 请求过于频繁，请在 " + e.retryAfter + " 秒后重试。"
        : "Market 请求过于频繁，请稍后重试。";
    case "mcp_market_unavailable":
      return "Market 暂时不可用，请稍后重试。";
    case "mcp_market_bad_response":
      return "Market 返回了无法识别的内容，请稍后重试。";
    case "mcp_catalog_unavailable":
      return "无法读取 MCP 目录，请稍后重试。";
    case "mcp_config_unavailable":
      return "无法读取或写入此 Mini 的全局配置，请稍后重试。";
    case "mcp_market_disabled":
      return "Market 已被禁用，无法浏览。";
    case "mcp_market_timeout":
      return "Market 请求超时，请稍后重试。";
    case "mcp_catalog_timeout":
      return "MCP 目录请求超时，请稍后重试。";
    case "mcp_write_outcome_unknown":
      return "写入结果未确认，请不要直接重复提交；先刷新并核对配置。";
    case "mcp_mini_unsupported":
      return "当前 Mini 版本不支持此 MCP 操作，请升级 Mini 后重试。";
    case "mcp_mini_unavailable":
      return "无法连接 Mini，请检查本机服务后重试。";
    case "mcp_mini_timeout":
      return "Mini 响应超时，请稍后重试。";
    case "mcp_mini_auth_failed":
      return "Mini 认证失败，请重新连接后重试。";
    case "mcp_mini_bad_response":
      return "Mini 返回了无法识别的响应，请稍后重试。";
    case "mcp_mini_error":
      return "Mini 暂时无法处理 MCP 请求，请稍后重试。";
    case "mcp_not_registry_managed":
      return "该服务不是 Registry 管理的条目，不能检查或更新。";
    case "mcp_install_method_changed":
      return "该服务的安装方式已变化，需先卸载后重新安装并确认。";
    case "mcp_doctor_unavailable":
      return "当前 Mini 暂不支持 Doctor 诊断，请稍后重试。";
    case "mcp_doctor_timeout":
      return "Doctor 诊断超时，请稍后重试。";
    case "INPUT_REJECTED":
      return "请求被拒绝，请检查输入后重试。";
    case "TURN_FAILED":
      return "会话暂时无法处理请求，请稍后重试。";
    default:
      break;
  }
  if (e.status === 401) return "连接凭据已失效，请重新连接。";
  if (e.status === 403) return "当前操作不被允许。";
  if (e.status === 404) return "找不到请求的内容，请刷新后重试。";
  if (e.status === 409) return "状态已变化，请刷新后重试。";
  if (e.status === 422) return "当前请求无法处理。";
  if (e.status === 429) {
    return e.retryAfter !== undefined
      ? "请求过于频繁，请在 " + e.retryAfter + " 秒后重试。"
      : "请求过于频繁，请稍后重试。";
  }
  if (e.status === 502 || e.status === 503 || e.status === 504) return "服务暂时不可用，请稍后重试。";
  return "请求失败，请稍后重试。";
}
function readError(e: unknown): string {
  if (e instanceof BadMcpResponse) return "服务返回了无法识别的内容，请稍后重试。";
  if (e instanceof ApiError) return apiErrorText(e);
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) return "请求超时，请重试。";
  return "无法连接本机服务，请检查连接后重试。";
}
function marketErrorText(e: unknown, action: MarketAction): string {
  if (e instanceof ApiError && e.code === "invalid_input") {
    if (action.kind === "more") {
      return "分页游标无效或已过期，请重新搜索或浏览全部后重试。";
    }
    if (action.q) return "非空搜索至少需要 3 个字符，请调整关键词后重试。";
    return "Market 请求参数无效，请重新搜索或浏览全部。";
  }
  return readError(e);
}
function safeReason(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 240);
}
function writeFailureState(e: unknown): WriteState {
  if (e instanceof ApiError) {
    if (e.code === "mcp_write_outcome_unknown" || e.status === 504) {
      return {
        kind: "unknown",
        title: "提交未确认",
        detail: "写入结果未确认，请不要直接重复提交；请先刷新并核对配置，不会自动重试。",
        code: e.code,
      };
    }
    return { kind: "error", title: "提交失败", detail: apiErrorText(e), code: e.code };
  }
  return {
    kind: "unknown",
    title: "提交未确认",
    detail: "写入结果未确认（请求超时或网络异常），请不要直接重复提交；请先刷新并核对配置，不会自动重试。",
    code: "network",
  };
}
function describeReceipt(raw: unknown, selectedSession: string): WriteState {
  const r = record(raw);
  const runtimeRaw = record(r?.runtime);
  const config = r?.config;
  const status = runtimeRaw?.status;
  if (
    !r || (config !== "committed" && config !== "unchanged") || !runtimeRaw ||
    (status !== "applied" && status !== "failed" && status !== "skipped" && status !== "pending")
  ) {
    return {
      kind: "unknown",
      title: "提交未确认",
      detail: "提交回执无法识别，请不要直接重复提交；请先刷新并核对配置。",
      code: "bad_response",
    };
  }
  const outcome = typeof r.outcome === "string" ? r.outcome : "";
  const outcomeNote = outcome === "already_installed"
    ? "；该服务已安装，无需重复更改"
    : outcome === "already_absent"
    ? "；该服务本就不存在，无需重复更改"
    : outcome === "updated"
    ? "；版本已更新"
    : outcome === "already_up_to_date"
    ? "；已是最新版本，无需重复更改"
    : "";
  const fromVersion = safeString(r.fromVersion, 120);
  const toVersion = safeString(r.toVersion, 120);
  const versionNote = fromVersion && toVersion && fromVersion !== toVersion
    ? "（" + fromVersion + " → " + toVersion + "）"
    : "";
  const result = typeof runtimeRaw.result === "string" ? runtimeRaw.result : undefined;
  const reason = safeReason(runtimeRaw.reason);
  if (status === "applied") {
    const resultText = result === "connected"
      ? "当前会话已连接"
      : result === "removed"
      ? "当前会话已移除该服务"
      : result === "deferred"
      ? "当前会话稍后应用（未确认生效）"
      : result === "needs_authorization"
      ? "当前会话需要授权后才能使用"
      : result === "unchanged" || result === "already_applied"
      ? "当前会话无需变更"
      : "";
    const tail = resultText || (selectedSession ? "已应用到当前会话。" : "将应用于新装配和后续会话。");
    return { kind: "saved", title: "已保存", detail: "全局配置已保存" + versionNote + outcomeNote + "；" + tail };
  }
  if (status === "failed") {
    return {
      kind: "partial",
      title: "部分失败",
      detail:
        "全局配置已保存" + versionNote + outcomeNote + "，但当前会话应用失败" + (reason ? "：" + reason : "") +
        "。不会自动回滚，可稍后刷新当前会话核对。",
    };
  }
  const what = status === "skipped" ? "当前会话未应用此变更" : "当前会话仍在应用（待生效）";
  return {
    kind: "saved",
    title: "已保存",
    detail:
      "全局配置已保存" + versionNote + outcomeNote + "；" + what + (reason ? "：" + reason : "") +
      "。未确认在当前会话生效，不会自动轮询或重启。",
  };
}

function normalizeSource(value: string) {
  const text = value.trim();
  try {
    const url = new URL(text);
    return (url.origin + url.pathname.replace(/\/+$/, "")).replace(/\/+$/, "");
  } catch {
    return text.replace(/\/+$/, "");
  }
}
function installedLabelFor(source: string, name: string, servers: McpGlobalServer[]) {
  const normalized = normalizeSource(source);
  const matches = servers.filter(
    (server) =>
      server.registry && normalizeSource(server.registry.source) === normalized && server.registry.name === name,
  );
  if (!matches.length) return "";
  return matches
    .map((server) => "已安装 · 版本 " + server.registry!.version + " · 本机名 " + server.name)
    .join("；");
}
function marketSourceLabel(alias: string | undefined, source: string | undefined) {
  const label = (alias || source || "").trim();
  const address = (source || "").trim();
  if (!label) return "";
  return address && address !== label ? label + "（" + address + "）" : label;
}
function marketStatusLabel(status: string) {
  if (status === "deprecated") return "deprecated（已弃用）";
  if (status === "deleted") return "deleted（已删除）";
  return status || "未知";
}
function detailPlan(install: McpMarketInstall): McpInstallPlan | undefined {
  if (install.plan) {
    const warnings = install.plan.warnings ?? install.warnings;
    return warnings ? { ...install.plan, warnings } : install.plan;
  }
  if (!install.kind || !install.transport || !install.targetDisplay) return undefined;
  const plan: McpInstallPlan = {
    kind: install.kind,
    transport: install.transport,
    targetDisplay: install.targetDisplay,
  };
  if (install.warnings) plan.warnings = install.warnings;
  return plan;
}
function sessionSummaryLine(s: McpSessionServerSummary) {
  const parts = ["状态：" + s.status];
  if (s.transport) parts.push("传输：" + s.transport);
  if (s.version) parts.push("版本：" + s.version);
  if (s.toolCount !== undefined) parts.push("工具：" + s.toolCount);
  if (s.resourceCount !== undefined) parts.push("资源：" + s.resourceCount);
  if (s.disabled) parts.push("已禁用");
  if (s.registry) {
    parts.push(
      "Registry：" + (s.registry.sourceAlias ?? s.registry.source) + " / " + s.registry.name + " " + s.registry.version,
    );
  }
  return parts.join(" · ");
}
function doctorStatusChinese(status: McpDiagnosticNode["status"]) {
  if (status === "pass") return "通过";
  if (status === "warn") return "警告";
  if (status === "fail") return "失败";
  if (status === "unknown") return "未知";
  return "跳过";
}

function TabButton(p: { label: string; selected: boolean; on: () => void }) {
  return (
    <View
      role="button"
      accessibilityLabel={p.label}
      accessibilityState={{ selected: p.selected }}
      onPress={p.on}
      class={hover}
      style={{
        ...row,
        justifyContent: "center",
        height: 44,
        paddingHorizontal: 14,
        borderRadius: 10,
        backgroundColor: p.selected ? "#EDEDED" : undefined,
      }}
    >
      <Text style={{ fontSize: 14, fontWeight: p.selected ? 600 : 400, color: p.selected ? ink : gray }}>
        {p.label}
      </Text>
    </View>
  );
}
function ErrorNote(p: { text: string }) {
  return (
    <Text style={{ marginHorizontal: 10, marginVertical: 5, fontSize: 13, lineHeight: 20, color: danger, userSelect: "text" }}>
      {p.text}
    </Text>
  );
}
function RetryBtn(p: { name: string; on: () => void }) {
  return (
    <Btn
      name={p.name}
      label="重试"
      icon="refresh-cw"
      size={14}
      font={13}
      height={44}
      click={p.on}
      style={{ marginHorizontal: 8, alignSelf: "flex-start", borderWidth: 1, borderColor: line, backgroundColor: paper }}
    />
  );
}
function Info(p: { label: string; value: string }) {
  return (
    <View style={{ paddingHorizontal: 12, paddingVertical: 3, gap: 2 }}>
      <Text style={{ fontSize: 12, color: muted }}>{p.label}</Text>
      <Text style={{ fontSize: 14, lineHeight: 21, color: ink, userSelect: "text" }}>{p.value}</Text>
    </View>
  );
}
function WriteStatusCard(p: { state: WriteState }) {
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        marginHorizontal: 8,
        marginBottom: 6,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 12,
        backgroundColor: rail,
        borderWidth: 1,
        borderColor: line,
        gap: 2,
      }}
    >
      <Text style={{ fontSize: 14, fontWeight: 600, color: p.state.kind === "saved" || p.state.kind === "pending" ? ink : danger }}>
        {p.state.title}
      </Text>
      <Text style={{ fontSize: 13, lineHeight: 20, color: gray, userSelect: "text" }}>{p.state.detail}</Text>
    </View>
  );
}
function PlanNotice() {
  return (
    <Explain>
      nsh 不会执行命令或 npm；由 Mini 处理安装与运行。安装 npm/stdio 包将以本机用户权限运行，请确认来源可信；不会写入
      headers/env/凭据。安装计划仅来自 Mini 投影的受控内容（仅无需凭据的公网 HTTPS Streamable HTTP 或 npm/stdio）。
    </Explain>
  );
}
function PlanDetails(p: { plan: McpInstallPlan; warnings?: string[] }) {
  const warnings = Array.from(new Set([...(p.plan.warnings ?? []), ...(p.warnings ?? [])]));
  return (
    <View style={{ marginHorizontal: 8, marginVertical: 6, padding: 10, borderRadius: 12, backgroundColor: rail, gap: 3 }}>
      <Text style={{ fontSize: 13, fontWeight: 600, color: ink }}>安装计划</Text>
      <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>{"kind：" + p.plan.kind}</Text>
      <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>{"transport：" + p.plan.transport}</Text>
      <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>{"targetDisplay：" + p.plan.targetDisplay}</Text>
      <If when={p.plan.registryType}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>{"registryType：" + p.plan.registryType}</Text>
      </If>
      <If when={p.plan.registryBaseUrl}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: gray, userSelect: "text" }}>{"registryBaseUrl：" + p.plan.registryBaseUrl}</Text>
      </If>
      <If when={p.plan.identifier}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: gray, userSelect: "text" }}>{"identifier：" + p.plan.identifier}</Text>
      </If>
      <If when={p.plan.version}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>{"version：" + p.plan.version}</Text>
      </If>
      <If when={p.plan.runtimeHint}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>{"runtimeHint：" + p.plan.runtimeHint}</Text>
      </If>
      <Each of={warnings} key={(w, i) => w + ":" + i}>
        {(w) => <Text style={{ fontSize: 13, lineHeight: 20, color: warning, userSelect: "text" }}>{"warnings：" + w()}</Text>}
      </Each>
    </View>
  );
}
function DoctorNode(p: {
  node: McpDiagnosticNode;
  path: string;
  collapsed: () => Record<string, boolean>;
  toggle: (key: string) => void;
}) {
  const key = p.path + "/" + p.node.id;
  const children = () => p.node.children ?? [];
  const closed = () => !!p.collapsed()[key];
  const label = p.node.instance || p.node.id;
  return (
    <View style={{ marginLeft: 8, paddingLeft: 10, paddingVertical: 6, borderLeftWidth: 1, borderColor: line, gap: 3 }}>
      <View style={{ ...row, gap: 8, alignItems: "flex-start" }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: 14, fontWeight: 600, color: ink }}>{label}</Text>
          <Text style={{ fontSize: 12, color: muted }}>{"ID：" + p.node.id}</Text>
        </View>
        <If when={children().length > 0}>
          <Btn
            name={"切换诊断节点 " + label}
            label={closed() ? "展开" : "折叠"}
            icon={closed() ? "chevron-down" : "chevron-up"}
            height={44}
            click={() => p.toggle(key)}
          />
        </If>
      </View>
      <View style={{ ...row, gap: 4, flexWrap: "wrap" }}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>状态：</Text>
        <Text style={{ fontSize: 13, lineHeight: 20, color: p.node.status === "fail" ? danger : p.node.status === "warn" ? warning : gray }}>
          {doctorStatusChinese(p.node.status)}
        </Text>
        <Text style={{ fontSize: 12, lineHeight: 20, color: muted }}>{p.node.status}</Text>
      </View>
      <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>{"阻塞：" + (p.node.blocking ? "是" : "否")}</Text>
      <If when={p.node.scope}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>{"范围：" + p.node.scope}</Text>
      </If>
      <If when={p.node.transport}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>{"传输：" + p.node.transport}</Text>
      </If>
      <If when={p.node.message}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: ink, userSelect: "text" }}>{p.node.message}</Text>
      </If>
      <If when={p.node.remediation}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: gray, userSelect: "text" }}>
          {"修复建议：" + p.node.remediation}
        </Text>
      </If>
      <If when={p.node.observedAt}>
        <Text style={{ fontSize: 12, lineHeight: 18, color: muted }}>{"观测时间：" + p.node.observedAt}</Text>
      </If>
      <If when={children().length > 0 && !closed()}>
        <Each of={children()} key={(child, i) => (child.id || "node") + ":" + i}>
          {(child, i) => (
            <DoctorNode node={child()} path={key + ":" + i()} collapsed={p.collapsed} toggle={p.toggle} />
          )}
        </Each>
      </If>
    </View>
  );
}
function DoctorReport(p: {
  result: McpDoctorResult;
  collapsed: () => Record<string, boolean>;
  toggle: (key: string) => void;
}) {
  return (
    <View>
      <Text style={{ fontSize: 13, lineHeight: 20, color: gray, marginHorizontal: 10, marginVertical: 4 }}>
        {"诊断模式：" + (p.result.mode === "deep" ? "深度 (deep)" : "静态 (static)") + " · 观测时间：" +
          (p.result.observedAt || "未知")}
      </Text>
      <If when={p.result.roots.length === 0}>
        <Empty
          icon="shield-check"
          title="没有诊断结果"
          detail={p.result.mode === "deep" ? "该实例没有返回诊断节点。" : "当前没有可诊断的 MCP 服务条目。"}
        />
      </If>
      <If when={p.result.roots.length > 0}>
        <View style={{ marginHorizontal: 4, gap: 4 }}>
          <Each of={p.result.roots} key={(node, i) => (node.id || "root") + ":" + i}>
            {(node, i) => (
              <DoctorNode node={node()} path={"root:" + i()} collapsed={p.collapsed} toggle={p.toggle} />
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

export function Mcp() {
  const pageVisit = visit();
  const bootInstance = instance();
  let disposed = false;

  let scroller: ScrollRef | undefined;
  let scrollPos = 0;
  const tabOffsets = { installed: 0, market: 0, doctor: 0 };
  let sessionDetailReturn = 0;
  let marketDetailReturn = 0;
  const tab = signal<"installed" | "market" | "doctor">("installed");

  const globalData = signal<McpGlobalResult | undefined>(undefined);
  const globalLoading = signal(false);
  const globalError = signal("");
  let globalSeq = 0;
  let globalController: AbortController | undefined;

  const sessionList = signal<McpSessionList | undefined>(undefined);
  const sessionLoading = signal(false);
  const sessionError = signal("");
  let sessionSeq = 0;
  let sessionController: AbortController | undefined;
  const detailName = signal("");
  const detailData = signal<McpSessionDetail | undefined>(undefined);
  const detailLoading = signal(false);
  const detailError = signal("");
  const toolsOpen = signal(false);
  const resourcesOpen = signal(false);
  let detailSeq = 0;
  let detailController: AbortController | undefined;
  const uninstallTarget = signal<McpGlobalServer | null>(null);

  const marketItems = signal<McpMarketItem[]>([]);
  const marketSource = signal("");
  const marketSourceAlias = signal("");
  const marketNext = signal("");
  const marketAppliedQuery = signal("");
  const marketQuery = signal("");
  const marketLoading = signal(false);
  const marketError = signal("");
  const marketRetry = signal<MarketAction | null>(null);
  let marketSeq = 0;
  let marketController: AbortController | undefined;
  let marketRequested = false;
  const marketDetailTarget = signal<MarketDetailTarget | null>(null);
  const marketDetailData = signal<McpMarketDetail | undefined>(undefined);
  const marketDetailLoading = signal(false);
  const marketDetailError = signal("");
  let marketDetailSeq = 0;
  let marketDetailController: AbortController | undefined;
  const installName = signal("");
  const installAttempted = signal(false);
  const confirmInstall = signal(false);

  const checkStates = signal<Record<string, CheckState>>({});
  const checkControllers = new Map<string, AbortController>();
  const checkSeqs: Record<string, number> = {};
  const updateTarget = signal<UpdateTarget | null>(null);
  const writeState = signal<WriteState | undefined>(undefined);

  const doctorResult = signal<McpDoctorResult | undefined>(undefined);
  const doctorLoading = signal(false);
  const doctorError = signal("");
  let doctorSeq = 0;
  let doctorController: AbortController | undefined;
  let doctorRequested = false;
  const collapsedNodes = signal<Record<string, boolean>>({});
  const deepName = signal("");
  const deepResult = signal<McpDoctorResult | undefined>(undefined);
  const deepLoading = signal(false);
  const deepError = signal("");
  let deepSeq = 0;
  let deepDoctorController: AbortController | undefined;

  const active = () => !disposed && visit() === pageVisit && instance() === bootInstance;
  const isReadOnly = () => globalData()?.writable === false;
  const installNameValid = () => mcpLocalNameProblem(installName().trim()) === "";
  const installNameError = () => {
    const problem = mcpLocalNameProblem(installName().trim());
    if (problem === "reserved") return "本机名称不能使用 Peri 保留名（如 peri、workspace 等）。";
    return "本机名称需为字母、数字、下划线或连字符，且不能为空。";
  };

  cleanup(() => {
    disposed = true;
    globalController?.abort();
    sessionController?.abort();
    detailController?.abort();
    marketController?.abort();
    marketDetailController?.abort();
    checkControllers.forEach((controller) => controller.abort());
    checkControllers.clear();
    doctorController?.abort();
    deepDoctorController?.abort();
    scroller = undefined;
  });

  function restoreScroll(y: number) {
    const target = Math.max(0, Math.round(y));
    scrollPos = target;
    queueMicrotask(() => scroller?.scrollTo({ y: target, animated: false }));
    setTimeout(() => scroller?.scrollTo({ y: target, animated: false }), 0);
  }

  async function reloadGlobal(apply = true) {
    if (!apply) {
      void mcpGlobal().catch(() => {});
      return;
    }
    globalController?.abort();
    const controller = new AbortController();
    globalController = controller;
    const seq = ++globalSeq;
    globalLoading.set(true);
    globalError.set("");
    try {
      const raw = await mcpGlobal(controller.signal);
      if (controller.signal.aborted) return;
      if (seq !== globalSeq || !active()) return;
      const safe = sanitizeGlobal(raw);
      if (!safe) throw new BadMcpResponse();
      globalData.set(safe);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (seq !== globalSeq || !active()) return;
      globalError.set(readError(e));
    } finally {
      if (seq === globalSeq && active()) globalLoading.set(false);
    }
  }

  async function loadSession(id: string, apply = true) {
    if (!apply) {
      void mcpSession(id).catch(() => {});
      return;
    }
    if (!active() || id !== current()) return;
    sessionController?.abort();
    const controller = new AbortController();
    sessionController = controller;
    const seq = ++sessionSeq;
    sessionLoading.set(true);
    sessionError.set("");
    try {
      const raw = await mcpSession(id, controller.signal);
      if (controller.signal.aborted) return;
      if (seq !== sessionSeq || !active() || id !== current()) return;
      const safe = sanitizeSessionList(raw);
      if (!safe) throw new BadMcpResponse();
      sessionList.set(safe);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (seq !== sessionSeq || !active() || id !== current()) return;
      sessionError.set(readError(e));
    } finally {
      if (seq === sessionSeq && active() && id === current()) sessionLoading.set(false);
    }
  }

  function clearSessionDetail() {
    detailController?.abort();
    detailSeq++;
    detailName.set("");
    detailData.set(undefined);
    detailError.set("");
    detailLoading.set(false);
    toolsOpen.set(false);
    resourcesOpen.set(false);
  }
  function clearSessionData() {
    sessionController?.abort();
    sessionSeq++;
    sessionList.set(undefined);
    sessionError.set("");
    sessionLoading.set(false);
  }
  async function fetchSessionDetail(name: string) {
    const id = current();
    if (!id) return;
    detailController?.abort();
    const controller = new AbortController();
    detailController = controller;
    const seq = ++detailSeq;
    detailLoading.set(true);
    detailError.set("");
    try {
      const raw = await mcpSessionDetail(id, name, controller.signal);
      if (controller.signal.aborted) return;
      if (seq !== detailSeq || !active() || id !== current() || detailName() !== name) return;
      const safe = sanitizeSessionDetail(raw);
      if (!safe) throw new BadMcpResponse();
      detailData.set(safe);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (seq !== detailSeq || !active() || id !== current() || detailName() !== name) return;
      detailError.set(readError(e));
    } finally {
      if (seq === detailSeq && active() && id === current() && detailName() === name) detailLoading.set(false);
    }
  }
  function openSessionDetail(name: string) {
    sessionDetailReturn = scrollPos;
    detailName.set(name);
    detailData.set(undefined);
    detailError.set("");
    detailLoading.set(false);
    toolsOpen.set(false);
    resourcesOpen.set(false);
    restoreScroll(0);
    void fetchSessionDetail(name);
  }
  function closeSessionDetail() {
    clearSessionDetail();
    restoreScroll(sessionDetailReturn);
  }

  async function requestMarket(action: MarketAction) {
    marketController?.abort();
    const controller = new AbortController();
    marketController = controller;
    const seq = ++marketSeq;
    marketLoading.set(true);
    marketError.set("");
    marketRetry.set(null);
    try {
      const input: { q?: string; cursor?: string } = {};
      if (action.q) input.q = action.q;
      if (action.cursor) input.cursor = action.cursor;
      const raw = await mcpMarketList(input, controller.signal);
      if (controller.signal.aborted) return;
      if (seq !== marketSeq || !active()) return;
      const safe = sanitizeMarketList(raw);
      if (!safe) throw new BadMcpResponse();
      if (action.kind === "more") {
        marketItems.update((old) => [...old, ...safe.items]);
      } else {
        marketItems.set(safe.items);
        marketAppliedQuery.set(action.q);
      }
      marketSource.set(safe.source);
      marketSourceAlias.set(safe.sourceAlias ?? "");
      marketNext.set(safe.nextCursor ?? "");
    } catch (e) {
      if (controller.signal.aborted) return;
      if (seq !== marketSeq || !active()) return;
      marketError.set(marketErrorText(e, action));
      marketRetry.set(action);
    } finally {
      if (seq === marketSeq && active()) marketLoading.set(false);
    }
  }
  function submitMarketSearch() {
    void requestMarket({ kind: "search", q: marketQuery().trim() });
  }
  function loadMarketMore() {
    if (marketLoading() || !marketNext()) return;
    void requestMarket({ kind: "more", q: marketAppliedQuery(), cursor: marketNext() });
  }
  async function fetchMarketDetail(target: MarketDetailTarget) {
    marketDetailController?.abort();
    const controller = new AbortController();
    marketDetailController = controller;
    const seq = ++marketDetailSeq;
    marketDetailLoading.set(true);
    marketDetailError.set("");
    try {
      const raw = await mcpMarketDetail(target.name, target.version, controller.signal);
      if (controller.signal.aborted) return;
      if (seq !== marketDetailSeq || !active()) return;
      if (marketDetailTarget()?.name !== target.name || marketDetailTarget()?.version !== target.version) return;
      const safe = sanitizeMarketDetail(raw);
      if (!safe) throw new BadMcpResponse();
      marketDetailData.set(safe);
      installName.set(safe.install.suggestedName ?? "");
      installAttempted.set(false);
      confirmInstall.set(false);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (seq !== marketDetailSeq || !active()) return;
      if (marketDetailTarget()?.name !== target.name || marketDetailTarget()?.version !== target.version) return;
      marketDetailError.set(readError(e));
    } finally {
      if (
        seq === marketDetailSeq && active() && marketDetailTarget()?.name === target.name &&
        marketDetailTarget()?.version === target.version
      ) marketDetailLoading.set(false);
    }
  }
  function openMarketDetail(item: McpMarketItem) {
    marketDetailReturn = scrollPos;
    marketDetailTarget.set({ name: item.name, version: item.version });
    marketDetailData.set(undefined);
    marketDetailError.set("");
    marketDetailLoading.set(false);
    installName.set("");
    installAttempted.set(false);
    confirmInstall.set(false);
    restoreScroll(0);
    void fetchMarketDetail({ name: item.name, version: item.version });
  }
  function closeMarketDetail() {
    marketDetailController?.abort();
    marketDetailSeq++;
    marketDetailTarget.set(null);
    marketDetailData.set(undefined);
    marketDetailError.set("");
    marketDetailLoading.set(false);
    confirmInstall.set(false);
    installAttempted.set(false);
    restoreScroll(marketDetailReturn);
  }
  function beginInstall() {
    const d = marketDetailData();
    if (!d || !d.install.allowed || !d.install.suggestedName || !d.install.planTag || isReadOnly() || writeState()?.kind === "pending") {
      return;
    }
    if (!installNameValid()) {
      installAttempted.set(true);
      return;
    }
    confirmInstall.set(true);
  }
  function performInstall() {
    const d = marketDetailData();
    if (
      !d || !d.install.allowed || !d.install.suggestedName || !d.install.planTag || isReadOnly() ||
      writeState()?.kind === "pending"
    ) return;
    if (!installNameValid()) {
      installAttempted.set(true);
      confirmInstall.set(false);
      return;
    }
    const sessionId = current();
    const body = {
      name: d.name,
      version: d.version,
      localName: installName().trim(),
      planTag: d.install.planTag,
    } as { name: string; version: string; localName: string; planTag: string; sessionId?: string };
    if (sessionId) body.sessionId = sessionId;
    void runWrite(() => mcpInstall(body), sessionId, (state) => {
      if (state.kind !== "error" || state.code === "mcp_plan_changed") confirmInstall.set(false);
    });
  }
  function confirmUninstallNow() {
    const target = uninstallTarget();
    if (!target || !target.canUninstall || !target.entryTag || isReadOnly() || writeState()?.kind === "pending") return;
    const sessionId = current();
    const body = { localName: target.name, entryTag: target.entryTag } as {
      localName: string;
      entryTag: string;
      sessionId?: string;
    };
    if (sessionId) body.sessionId = sessionId;
    void runWrite(() => mcpUninstall(body), sessionId, (state) => {
      if (state.kind !== "error") {
        clearCheck(target.name);
        uninstallTarget.set(null);
      }
    });
  }

  function setCheckState(localName: string, patch: Partial<CheckState>) {
    checkStates.update((old) => {
      const previous = old[localName] ?? { loading: false, error: "" };
      return { ...old, [localName]: { ...previous, ...patch } };
    });
  }
  async function runCheck(localName: string) {
    checkControllers.get(localName)?.abort();
    const controller = new AbortController();
    checkControllers.set(localName, controller);
    const seq = (checkSeqs[localName] ?? 0) + 1;
    checkSeqs[localName] = seq;
    setCheckState(localName, { loading: true, error: "", result: undefined });
    try {
      const raw = await mcpCheck({ localName }, controller.signal);
      if (controller.signal.aborted) return;
      if (seq !== checkSeqs[localName] || !active()) return;
      const safe = sanitizeCheckResult(raw);
      if (!safe) throw new BadMcpResponse();
      const item = safe.items.find((entry) => entry.localName === localName) ??
        (safe.items.length === 1 ? safe.items[0] : undefined);
      if (!item) throw new BadMcpResponse();
      setCheckState(localName, { loading: false, error: "", result: item });
    } catch (e) {
      if (controller.signal.aborted) return;
      if (seq !== checkSeqs[localName] || !active()) return;
      setCheckState(localName, { loading: false, error: readError(e), result: undefined });
    } finally {
      if (checkControllers.get(localName) === controller) checkControllers.delete(localName);
    }
  }
  function clearCheck(localName: string) {
    checkControllers.get(localName)?.abort();
    checkControllers.delete(localName);
    checkSeqs[localName] = (checkSeqs[localName] ?? 0) + 1;
    checkStates.update((old) => {
      if (!(localName in old)) return old;
      const next = { ...old };
      delete next[localName];
      return next;
    });
    if (updateTarget()?.localName === localName) updateTarget.set(null);
  }
  function startUpdate(localName: string, item: McpCheckItem) {
    if (item.installMethodChanged || item.status !== "update_available" ||
        !item.latestVersion || !item.planTag || !item.plan) return;
    updateTarget.set({
      localName,
      version: item.latestVersion,
      planTag: item.planTag,
      plan: item.plan,
      warnings: item.plan.warnings,
      fromVersion: item.registry.version,
    });
  }
  function confirmUpdateNow() {
    const target = updateTarget();
    if (!target || writeState()?.kind === "pending") return;
    const sessionId = current();
    const body = {
      localName: target.localName,
      version: target.version,
      planTag: target.planTag,
    } as { localName: string; version: string; planTag: string; sessionId?: string };
    if (sessionId) body.sessionId = sessionId;
    void runWrite(() => mcpUpdate(body), sessionId, (state) => {
      if (state.kind === "error") {
        if (state.code === "mcp_plan_changed" || state.code === "mcp_install_method_changed") updateTarget.set(null);
      } else {
        clearCheck(target.localName);
      }
    });
  }

  async function runStaticDoctor() {
    doctorController?.abort();
    const controller = new AbortController();
    doctorController = controller;
    const seq = ++doctorSeq;
    doctorLoading.set(true);
    doctorError.set("");
    try {
      const raw = await mcpDoctor({}, controller.signal);
      if (controller.signal.aborted) return;
      if (seq !== doctorSeq || !active()) return;
      const safe = sanitizeDoctorResult(raw);
      if (!safe) throw new BadMcpResponse();
      doctorResult.set(safe);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (seq !== doctorSeq || !active()) return;
      doctorError.set(readError(e));
    } finally {
      if (seq === doctorSeq && active()) doctorLoading.set(false);
    }
  }
  async function runDeepDoctor(localName: string) {
    if (!localName) return;
    deepDoctorController?.abort();
    const controller = new AbortController();
    deepDoctorController = controller;
    const seq = ++deepSeq;
    deepName.set(localName);
    deepResult.set(undefined);
    deepError.set("");
    deepLoading.set(true);
    try {
      const raw = await mcpDoctor({ localName, deep: true }, controller.signal);
      if (controller.signal.aborted) return;
      if (seq !== deepSeq || !active() || deepName() !== localName) return;
      const safe = sanitizeDoctorResult(raw);
      if (!safe) throw new BadMcpResponse();
      deepResult.set(safe);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (seq !== deepSeq || !active() || deepName() !== localName) return;
      deepError.set(readError(e));
    } finally {
      if (seq === deepSeq && active() && deepName() === localName) deepLoading.set(false);
    }
  }
  function toggleDoctorNode(key: string) {
    collapsedNodes.update((old) => ({ ...old, [key]: !old[key] }));
  }

  async function runWrite(
    request: () => Promise<McpReceipt>,
    selectedSession: string,
    onFinished: (state: WriteState) => void,
  ) {
    if (writeState()?.kind === "pending") return;
    writeState.set({ kind: "pending", title: "提交中", detail: "正在提交写入，请勿重复点击…" });
    let state: WriteState;
    try {
      const receipt = await request();
      state = describeReceipt(receipt, selectedSession);
    } catch (e) {
      state = writeFailureState(e);
    }
    const stillActive = active();
    if (stillActive) {
      writeState.set(state);
      onFinished(state);
    }
    void reloadGlobal(stillActive);
    if (selectedSession && current() === selectedSession) {
      void loadSession(selectedSession, stillActive);
    }
  }

  function chooseTab(next: "installed" | "market" | "doctor") {
    if (next === tab()) return;
    tabOffsets[tab()] = scrollPos;
    tab.set(next);
    scrollPos = tabOffsets[next];
    if (next === "market" && !marketRequested) {
      marketRequested = true;
      void requestMarket({ kind: "first", q: "" });
    }
    if (next === "doctor" && !doctorRequested) {
      doctorRequested = true;
      void runStaticDoctor();
    }
    restoreScroll(tabOffsets[next]);
  }

  let boundSession: string | undefined;
  effect(() => {
    const id = current();
    if (boundSession === undefined) {
      boundSession = id;
      if (id) void loadSession(id);
      return;
    }
    if (id === boundSession) return;
    boundSession = id;
    clearSessionData();
    clearSessionDetail();
    if (id) void loadSession(id);
  });

  void reloadGlobal();

  return (
    <View style={{ height: Math.max(220, windowSize().height - 150) }}>
      <View style={{ ...row, gap: 6, paddingHorizontal: 8, paddingBottom: 6 }}>
        <TabButton label="Installed" selected={tab() === "installed"} on={() => chooseTab("installed")} />
        <TabButton label="Market" selected={tab() === "market"} on={() => chooseTab("market")} />
        <TabButton label="Doctor" selected={tab() === "doctor"} on={() => chooseTab("doctor")} />
      </View>
      <If when={writeState()}>{(state) => <WriteStatusCard state={state()} />}</If>
      <Scroll
        ref={(r) => { scroller = r; }}
        onScroll={(e) => { scrollPos = e.offset.y; }}
        style={{ flex: 1 }}
        contentStyle={{ paddingBottom: 9 }}
      >
        <If when={tab() === "installed"}>
          <View>
            <View style={{ ...row, paddingLeft: 12, paddingRight: 8, marginTop: 10, gap: 8 }}>
              <Text style={{ flex: 1, fontSize: 12, fontWeight: 500, color: muted }}>已保存到此 Mini</Text>
              <Btn
                name="刷新已保存"
                label="刷新"
                icon="refresh-cw"
                size={14}
                font={12}
                height={44}
                style={{ paddingHorizontal: 8 }}
                disabled={globalLoading()}
                click={() => void reloadGlobal()}
              />
            </View>
            <If when={globalLoading() && !globalData()}>
              <Explain>正在读取已保存的 MCP 配置…</Explain>
            </If>
            <If when={globalError()}>
              <ErrorNote text={globalError()} />
              <RetryBtn name="重试读取已保存" on={() => void reloadGlobal()} />
            </If>
            <If when={globalData()}>
              {(g) => (
                <View>
                  <If when={!g().writable}>
                    <Explain>当前 Mini 的全局配置为只读（例如注入模式），不能在此安装或卸载 MCP 服务。</Explain>
                  </If>
                  <If when={g().servers.length === 0}>
                    <Empty
                      icon="plug"
                      title="还没有保存的 MCP 服务"
                      detail="可在 Market 浏览并安装，或通过 Peri 配置添加。"
                    />
                  </If>
                  <Each of={g().servers} key={(s) => s.name}>
                    {(s) => (
                      <View
                        style={{
                          marginHorizontal: 4,
                          marginVertical: 1,
                          paddingHorizontal: 12,
                          paddingVertical: 8,
                          borderRadius: 10,
                          backgroundColor: rail,
                          gap: 4,
                        }}
                      >
                        <Text style={{ fontSize: 15, lineHeight: 21, color: ink, fontWeight: 500 }}>{s().name}</Text>
                        <Text style={{ fontSize: 13, lineHeight: 20, color: gray }}>
                          {"传输：" + (s().transport || "未知") + " · 状态：" + (s().disabled ? "已禁用" : "已启用")}
                        </Text>
                        <If when={s().registry}>
                          {(reg) => (
                            <Text style={{ fontSize: 13, lineHeight: 20, color: gray, userSelect: "text" }}>
                              {"Registry：" + (reg().sourceAlias ?? reg().source) + " / " + reg().name + " · 版本 " +
                                reg().version + " · 本机名 " + s().name}
                            </Text>
                          )}
                        </If>
                        <If when={s().registry}>
                          <Btn
                            name={"检查更新 " + s().name}
                            label="检查更新"
                            icon="refresh-cw"
                            size={15}
                            font={13}
                            height={44}
                            style={{ alignSelf: "flex-start", borderWidth: 1, borderColor: line, backgroundColor: paper }}
                            disabled={checkStates()[s().name]?.loading === true}
                            click={() => void runCheck(s().name)}
                          />
                        </If>
                        <If when={checkStates()[s().name]}>
                          {(entry) => (
                            <View style={{ paddingTop: 4, gap: 4 }}>
                              <If when={entry().loading}>
                                <Explain>正在检查更新…</Explain>
                              </If>
                              <If when={entry().error}>
                                <ErrorNote text={entry().error} />
                                <RetryBtn name={"重试检查更新 " + s().name} on={() => void runCheck(s().name)} />
                              </If>
                              <If when={entry().result}>
                                {(res) => (
                                  <View style={{ gap: 4 }}>
                                    <If when={res().installMethodChanged}>
                                      <View>
                                        <Text style={{ fontSize: 13, lineHeight: 20, color: warning }}>
                                          安装方式已变化，需先卸载后重新安装。
                                        </Text>
                                        <Text style={{ fontSize: 12, lineHeight: 18, color: muted }}>
                                          已禁用直接更新，请先卸载当前版本，再重新确认安装计划。
                                        </Text>
                                      </View>
                                    </If>
                                    <If when={res().status === "up_to_date"}>
                                      <View>
                                        <Text style={{ fontSize: 13, lineHeight: 20, color: ink }}>
                                          {"已是最新版本 " + (res().latestVersion || res().registry.version)}
                                        </Text>
                                        <If when={res().installChanged}>
                                          <Text style={{ fontSize: 13, lineHeight: 20, color: warning }}>
                                            同版本但安装声明已变化
                                          </Text>
                                          <Text style={{ fontSize: 12, lineHeight: 18, color: muted }}>
                                            如需变更安装方式请卸载后重新安装。
                                          </Text>
                                        </If>
                                      </View>
                                    </If>
                                    <If when={res().status === "unavailable"}>
                                      <View>
                                        <Text style={{ fontSize: 13, lineHeight: 20, color: warning }}>
                                          {"更新状态不可用：" + (res().reason || "暂时无法检查更新")}
                                        </Text>
                                        <RetryBtn name={"重试检查更新 " + s().name} on={() => void runCheck(s().name)} />
                                      </View>
                                    </If>
                                    <If when={res().status === "update_available"}>
                                      <View>
                                        <Text style={{ fontSize: 13, lineHeight: 20, color: ink }}>
                                          {"当前版本 " + res().registry.version + " → 最新版本 " +
                                            (res().latestVersion ?? "")}
                                        </Text>
                                        <If when={res().plan}>
                                          {(plan) => (
                                            <View>
                                              <PlanDetails plan={plan()} warnings={res().plan?.warnings} />
                                              <PlanNotice />
                                            </View>
                                          )}
                                        </If>
                                        <If when={!res().installMethodChanged && !!res().planTag &&
                                            !!res().latestVersion && !!res().plan}>
                                          <Btn
                                            name={"更新 " + s().name}
                                            label="更新"
                                            icon="upload"
                                            size={15}
                                            font={13}
                                            height={44}
                                            style={{ alignSelf: "flex-start", borderWidth: 1, borderColor: line, backgroundColor: paper }}
                                            disabled={!g().writable || writeState()?.kind === "pending"}
                                            click={() => startUpdate(s().name, res())}
                                          />
                                        </If>
                                        <If when={!res().plan || !res().planTag || !res().latestVersion}>
                                          <Text style={{ fontSize: 13, lineHeight: 20, color: warning }}>
                                            更新信息不完整，请重新检查更新。
                                          </Text>
                                        </If>
                                        <If when={updateTarget()?.localName === s().name}>
                                          <View style={{ gap: 4, paddingTop: 6 }}>
                                            <Explain>
                                              {"将更新全局配置中的「" + s().name + "」到版本 " +
                                                (updateTarget()?.version ?? "") +
                                                "。影响新装配和后续会话；仅当前在线且选中的会话可能热应用，其他会话不会轮询、不会自动重启或新开；保留本地策略/配置由 Mini 合并。nsh 只提交受控计划，不会执行命令或 npm；npm/stdio 包以本机用户权限运行，请确认来源可信；不会写入 headers/env/凭据。关闭面板不会撤回已提交的写入。"}
                                            </Explain>
                                            <If when={updateTarget()?.plan}>
                                              {(plan) => (
                                                <View>
                                                  <PlanDetails plan={plan()} warnings={updateTarget()?.warnings} />
                                                  <PlanNotice />
                                                </View>
                                              )}
                                            </If>
                                            <Primary
                                              label={writeState()?.kind === "pending" ? "提交中" : "确认更新"}
                                              disabled={writeState()?.kind === "pending" || !g().writable}
                                              on={confirmUpdateNow}
                                            />
                                            <Action
                                              label="取消更新"
                                              icon="x"
                                              disabled={writeState()?.kind === "pending"}
                                              on={() => updateTarget.set(null)}
                                            />
                                          </View>
                                        </If>
                                      </View>
                                    </If>
                                  </View>
                                )}
                              </If>
                            </View>
                          )}
                        </If>
                        <If when={!s().canUninstall || !s().entryTag}>
                          <Text style={{ fontSize: 12, lineHeight: 18, color: muted }}>
                            {s().registry
                              ? "该条目不可卸载（可能为内置或受来源保护）。"
                              : "手工配置或内置服务不能在此卸载。"}
                          </Text>
                        </If>
                        <If when={s().canUninstall && !!s().entryTag}>
                          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
                            <Btn
                              name={"卸载 " + s().name}
                              label="卸载"
                              icon="x"
                              height={44}
                              style={{ borderWidth: 1, borderColor: line, backgroundColor: paper }}
                              disabled={!g().writable || writeState()?.kind === "pending"}
                              click={() => uninstallTarget.set(s())}
                            />
                          </View>
                        </If>
                        <If when={uninstallTarget()?.name === s().name}>
                          <View style={{ gap: 4, paddingTop: 4 }}>
                            <Explain>
                              {"将从本机 Mini 的全局配置移除「" + s().name +
                                "」。影响所有新装配的会话和后续会话；已打开的会话不保证立即变化，不会自动重启，也不会向其他会话扇出。仅限 Mini 投影的受控安装计划（仅无需凭据的公网 HTTPS Streamable HTTP 或 npm/stdio）；不会写入 headers/env/凭据，也不会处理手工或内置条目。"}
                            </Explain>
                            <Primary
                              label={writeState()?.kind === "pending" ? "提交中" : "确认卸载"}
                              danger
                              disabled={writeState()?.kind === "pending" || !g().writable}
                              on={confirmUninstallNow}
                            />
                            <Action
                              label="取消卸载"
                              icon="x"
                              disabled={writeState()?.kind === "pending"}
                              on={() => uninstallTarget.set(null)}
                            />
                          </View>
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </If>
            <Rule />
            <View style={{ ...row, paddingLeft: 12, paddingRight: 8, marginTop: 12, gap: 8 }}>
              <Text style={{ flex: 1, fontSize: 12, fontWeight: 500, color: muted }}>当前会话</Text>
              <If when={current()}>
                <Btn
                  name="刷新当前会话"
                  label="刷新"
                  icon="refresh-cw"
                  size={14}
                  font={12}
                  height={44}
                  style={{ paddingHorizontal: 8 }}
                  disabled={sessionLoading()}
                  click={() => { const id = current(); if (id) void loadSession(id); }}
                />
              </If>
            </View>
            <If when={!current()}>
              <Explain>未选择会话。打开一个会话后可查看其 MCP 服务；已保存配置与 Market 仍可使用。</Explain>
            </If>
            <If when={current()}>
              <If when={detailName()}>
                <View>
                  <View style={{ ...row, gap: 8, paddingHorizontal: 8, paddingTop: 4 }}>
                    <Btn name="返回会话列表" label="返回" icon="chevron-left" height={44} click={closeSessionDetail} />
                    <Text style={{ flex: 1, fontSize: 15, fontWeight: 600, color: ink }}>{detailName()}</Text>
                  </View>
                  <If when={detailLoading()}>
                    <Explain>正在读取服务详情…</Explain>
                  </If>
                  <If when={detailError()}>
                    <ErrorNote text={detailError()} />
                    <RetryBtn name="重试读取详情" on={() => void fetchSessionDetail(detailName())} />
                  </If>
                  <If when={detailData()}>
                    {(d) => (
                      <View style={{ gap: 2 }}>
                        <Info label="状态" value={d().server.status} />
                        <Info label="传输" value={d().server.transport ?? "未知"} />
                        <If when={d().server.version}>
                          <Info label="版本" value={d().server.version || ""} />
                        </If>
                        <If when={d().server.toolCount !== undefined}>
                          <Info label="工具数量" value={String(d().server.toolCount ?? 0)} />
                        </If>
                        <If when={d().server.resourceCount !== undefined}>
                          <Info label="资源数量" value={String(d().server.resourceCount ?? 0)} />
                        </If>
                        <If when={d().server.disabled}>
                          <Info label="禁用状态" value="已禁用" />
                        </If>
                        <If when={d().server.protocolVersion}>
                          <Info label="协议版本" value={d().server.protocolVersion || ""} />
                        </If>
                        <If when={d().server.connectedAt}>
                          <Info label="连接时间" value={d().server.connectedAt || ""} />
                        </If>
                        <If when={d().server.cached !== undefined}>
                          <Info label="缓存" value={d().server.cached ? "已缓存" : "未缓存"} />
                        </If>
                        <If when={d().server.endpoint}>
                          <Info label="端点" value={d().server.endpoint || ""} />
                        </If>
                        <If when={d().server.registry}>
                          {(reg) => (
                            <Info
                              label="Registry"
                              value={(reg().sourceAlias ?? reg().source) + " / " + reg().name + " · " + reg().version}
                            />
                          )}
                        </If>
                        <If when={d().server.error}>
                          <Info label="错误摘要" value={d().server.error || ""} />
                        </If>
                        <Rule />
                        <If when={(d().server.tools?.length ?? 0) > 0 || !!d().server.toolsTruncated}>
                          <View>
                            <Btn
                              name="工具"
                              label={"工具 (" + (d().server.tools?.length ?? 0) + ")" +
                                (d().server.toolsTruncated ? " · 已截断" : "")}
                              icon={toolsOpen() ? "chevron-up" : "chevron-down"}
                              height={44}
                              click={() => toolsOpen.update((v) => !v)}
                            />
                            <If when={d().server.toolsTruncated}>
                              <Explain>工具列表已截断，仅显示部分条目。</Explain>
                            </If>
                            <If when={toolsOpen()}>
                              <Each of={d().server.tools ?? []} key={(t, i) => t.name + ":" + i}>
                                {(t) => (
                                  <View style={{ paddingHorizontal: 12, paddingVertical: 4, gap: 2 }}>
                                    <Text style={{ fontSize: 14, color: ink, userSelect: "text" }}>{t().name}</Text>
                                    <If when={t().description}>
                                      <Text style={{ fontSize: 13, lineHeight: 20, color: gray, userSelect: "text" }}>
                                        {t().description || ""}
                                      </Text>
                                    </If>
                                  </View>
                                )}
                              </Each>
                              <If when={(d().server.tools?.length ?? 0) === 0}>
                                <Explain>没有可显示的工具。</Explain>
                              </If>
                            </If>
                          </View>
                        </If>
                        <If when={(d().server.resources?.length ?? 0) > 0 || !!d().server.resourcesTruncated}>
                          <View>
                            <Btn
                              name="资源"
                              label={"资源 (" + (d().server.resources?.length ?? 0) + ")" +
                                (d().server.resourcesTruncated ? " · 已截断" : "")}
                              icon={resourcesOpen() ? "chevron-up" : "chevron-down"}
                              height={44}
                              click={() => resourcesOpen.update((v) => !v)}
                            />
                            <If when={d().server.resourcesTruncated}>
                              <Explain>资源列表已截断，仅显示部分条目。</Explain>
                            </If>
                            <If when={resourcesOpen()}>
                              <Each of={d().server.resources ?? []} key={(r, i) => (r.name || "resource") + ":" + i}>
                                {(r) => (
                                  <View style={{ paddingHorizontal: 12, paddingVertical: 4, gap: 2 }}>
                                    <If when={r().name}>
                                      <Text style={{ fontSize: 14, color: ink, userSelect: "text" }}>{r().name || ""}</Text>
                                    </If>
                                    <If when={r().description}>
                                      <Text style={{ fontSize: 13, lineHeight: 20, color: gray, userSelect: "text" }}>
                                        {r().description || ""}
                                      </Text>
                                    </If>
                                  </View>
                                )}
                              </Each>
                              <If when={(d().server.resources?.length ?? 0) === 0}>
                                <Explain>没有可显示的资源。</Explain>
                              </If>
                            </If>
                          </View>
                        </If>
                      </View>
                    )}
                  </If>
                </View>
              </If>
              <If when={!detailName()}>
                <View>
                  <If when={sessionLoading() && !sessionList()}>
                    <Explain>正在读取当前会话的 MCP 服务…</Explain>
                  </If>
                  <If when={sessionError()}>
                    <ErrorNote text={sessionError()} />
                    <RetryBtn
                      name="重试读取当前会话"
                      on={() => { const id = current(); if (id) void loadSession(id); }}
                    />
                  </If>
                  <If when={sessionList()}>
                    {(list) => (
                      <View>
                        <If when={list().truncated}>
                          <Explain>当前会话的 MCP 服务列表已截断，仅显示部分条目。</Explain>
                        </If>
                        <If when={list().servers.length === 0 && !sessionError()}>
                          <Empty
                            icon="plug"
                            title="当前会话没有 MCP 服务"
                            detail="会话尚未连接任何 MCP 服务，或仍在初始化。"
                          />
                        </If>
                        <Each of={list().servers} key={(s) => s.name}>
                          {(s) => (
                            <View
                              role="button"
                              accessibilityLabel={s().name}
                              onPress={() => openSessionDetail(s().name)}
                              class={hover}
                              style={{
                                marginHorizontal: 4,
                                marginVertical: 1,
                                paddingHorizontal: 12,
                                paddingVertical: 10,
                                minHeight: 46,
                                borderRadius: 10,
                                gap: 3,
                              }}
                            >
                              <Text style={{ fontSize: 15, lineHeight: 21, color: ink, fontWeight: 500 }}>
                                {s().name}
                              </Text>
                              <Text style={{ fontSize: 13, lineHeight: 20, color: gray, userSelect: "text" }}>
                                {sessionSummaryLine(s())}
                              </Text>
                              <If when={s().error}>
                                <Text style={{ fontSize: 13, lineHeight: 20, color: danger, userSelect: "text" }}>
                                  {"错误摘要：" + (s().error || "")}
                                </Text>
                              </If>
                            </View>
                          )}
                        </Each>
                        <If when={sessionLoading() && !!sessionList()}>
                          <Explain>正在刷新当前会话…</Explain>
                        </If>
                      </View>
                    )}
                  </If>
                </View>
              </If>
            </If>
          </View>
        </If>

        <If when={tab() === "market"}>
          <View>
            <If when={marketDetailTarget()}>
              <View>
                <View style={{ ...row, gap: 8, paddingHorizontal: 8, paddingTop: 4 }}>
                  <Btn name="返回 Market 列表" label="返回" icon="chevron-left" height={44} click={closeMarketDetail} />
                  <Text style={{ flex: 1, fontSize: 15, fontWeight: 600, color: ink }}>
                    {marketDetailData()?.title || marketDetailData()?.name || marketDetailTarget()?.name || ""}
                  </Text>
                </View>
                <If when={marketDetailLoading()}>
                  <Explain>正在读取 Market 服务详情…</Explain>
                </If>
                <If when={marketDetailError()}>
                  <ErrorNote text={marketDetailError()} />
                  <RetryBtn
                    name="重试 Market 详情"
                    on={() => { const target = marketDetailTarget(); if (target) void fetchMarketDetail(target); }}
                  />
                </If>
                <If when={marketDetailData()}>
                  {(d) => (
                    <View style={{ gap: 2 }}>
                      <Info label="名称" value={d().name} />
                      <If when={d().title}><Info label="标题" value={d().title || ""} /></If>
                      <Info label="版本" value={d().version} />
                      <Info label="状态" value={marketStatusLabel(d().status)} />
                      <Info label="来源" value={marketSourceLabel(d().sourceAlias, d().source)} />
                      <If when={d().description}><Info label="描述" value={d().description} /></If>
                      <If when={installedLabelFor(d().source, d().name, globalData()?.servers ?? [])}>
                        {(label) => <Info label="安装状态" value={label()} />}
                      </If>
                      <Rule />
                      <Info label="可安装" value={d().install.allowed ? "是（可安装）" : "否（不可安装）"} />
                      <If when={d().install.reason}>
                        <Info label="原因" value={d().install.reason || ""} />
                      </If>
                      <If when={d().install.transport}>
                        <Info label="传输" value={d().install.transport || ""} />
                      </If>
                      <If when={d().install.targetDisplay}>
                        <Info label="目标" value={d().install.targetDisplay || ""} />
                      </If>
                      <If when={d().install.suggestedName}>
                        <Info label="建议本机名" value={d().install.suggestedName || ""} />
                      </If>
                      <If when={detailPlan(d().install)}>
                        {(plan) => (
                          <View>
                            <PlanDetails plan={plan()} warnings={d().install.warnings} />
                            <PlanNotice />
                          </View>
                        )}
                      </If>
                      <If when={d().install.allowed && !isReadOnly()}>
                        <View>
                          <If when={!confirmInstall()}>
                            <View>
                              <Field
                                label="本机名称"
                                value={installName()}
                                set={(value) => { installName.set(value); installAttempted.set(false); }}
                                placeholder={d().install.suggestedName ?? ""}
                              />
                              <Explain>
                                本机名称仅允许字母、数字、下划线或连字符（A–Z、a–z、0–9、_、-），不能为空，也不能使用
                                Peri 保留名（如 peri、workspace 等）；不限制长度。
                              </Explain>
                              <If when={!d().install.suggestedName}>
                                <Explain>详情缺少建议本机名称（suggestedName），请返回后重新打开详情。</Explain>
                              </If>
                              <If when={!d().install.planTag}>
                                <Explain>详情缺少确认标记（planTag），请返回后重新打开详情。</Explain>
                              </If>
                              <If when={installAttempted() && !installNameValid()}>
                                <ErrorNote text={installNameError()} />
                              </If>
                              <Primary
                                label="安装"
                                disabled={!d().install.suggestedName || !d().install.planTag || writeState()?.kind === "pending"}
                                on={beginInstall}
                              />
                            </View>
                          </If>
                          <If when={confirmInstall()}>
                            <View style={{ gap: 4, paddingTop: 6 }}>
                              <Explain>
                                {"将把「" + d().name + "」版本 " + d().version + " 安装为全局配置中的「" +
                                  installName().trim() +
                                  "」。将写入此 Mini 的全局配置，影响新装配和后续会话；当前在线且选中的会话可能热应用，其他会话不会轮询、不会自动重启或自动新开；关闭面板不会撤回已提交的写入。"}
                              </Explain>
                              <Explain>
                                nsh 不会执行命令或 npm；由 Mini 处理安装与运行。安装 npm/stdio 包将以本机用户权限运行，请确认来源可信；不会写入
                                headers/env/凭据。仅展示 Mini 投影的受控安装计划（仅无需凭据的公网 HTTPS Streamable HTTP 或
                                npm/stdio）。
                              </Explain>
                              <If when={detailPlan(d().install)}>
                                {(plan) => (
                                  <View>
                                    <PlanDetails plan={plan()} warnings={d().install.warnings} />
                                    <PlanNotice />
                                  </View>
                                )}
                              </If>
                              <Primary
                                label={writeState()?.kind === "pending" ? "提交中" : "确认安装"}
                                disabled={writeState()?.kind === "pending" || isReadOnly()}
                                on={performInstall}
                              />
                              <Action
                                label="取消安装"
                                icon="x"
                                disabled={writeState()?.kind === "pending"}
                                on={() => confirmInstall.set(false)}
                              />
                            </View>
                          </If>
                        </View>
                      </If>
                      <If when={!d().install.allowed}>
                        <Explain>{"该服务当前不可安装：" + (d().install.reason || "不满足安装条件")}</Explain>
                        <Primary label="安装" disabled on={() => {}} />
                      </If>
                      <If when={d().install.allowed && isReadOnly()}>
                        <Explain>此 Mini 的全局配置为只读，不能安装 MCP 服务。</Explain>
                        <Primary label="安装" disabled on={() => {}} />
                      </If>
                    </View>
                  )}
                </If>
              </View>
            </If>
            <If when={!marketDetailTarget()}>
              <View>
                <Field
                  label="搜索 Market"
                  value={marketQuery()}
                  set={marketQuery.set}
                  placeholder="搜索服务名或关键词"
                  submit={submitMarketSearch}
                />
                <View style={{ ...row, gap: 8, paddingHorizontal: 8, paddingBottom: 4, flexWrap: "wrap" }}>
                  <Btn
                    name="搜索"
                    label="搜索"
                    icon="search"
                    height={44}
                    style={{ borderWidth: 1, borderColor: line, backgroundColor: paper }}
                    click={submitMarketSearch}
                  />
                  <Btn
                    name="浏览全部"
                    label="浏览全部"
                    icon="refresh-cw"
                    height={44}
                    style={{ borderWidth: 1, borderColor: line, backgroundColor: paper }}
                    click={() => { marketQuery.set(""); void requestMarket({ kind: "search", q: "" }); }}
                  />
                </View>
                <Explain>
                  非空搜索至少需要 3 个字符；留空提交可浏览全部服务。Market 内容来自 Mini 投影，nsh 不直连 Registry。
                </Explain>
                <If when={marketSourceLabel(marketSourceAlias(), marketSource())}>
                  <Explain>{"Market 来源：" + marketSourceLabel(marketSourceAlias(), marketSource())}</Explain>
                </If>
                <If when={marketLoading() && marketItems().length === 0}>
                  <Explain>正在读取 Market…</Explain>
                </If>
                <If when={marketError()}>
                  <ErrorNote text={marketError()} />
                  <If when={marketRetry()}>
                    {(action) => (
                      <RetryBtn
                        name={action().kind === "more" ? "重试加载更多" : "重试 Market 列表"}
                        on={() => { const value = action(); if (value) void requestMarket(value); }}
                      />
                    )}
                  </If>
                </If>
                <If when={!marketLoading() && !marketError() && marketItems().length === 0}>
                  <Empty
                    icon="plug"
                    title="没有找到 Market 服务"
                    detail={marketAppliedQuery() ? "可调整关键词后重试。" : "Market 暂时没有可显示的服务。"}
                  />
                </If>
                <Each of={marketItems()} key={(item, i) => item.name + "@" + item.version + ":" + i}>
                  {(item) => (
                    <View
                      role="button"
                      accessibilityLabel={item().title || item().name}
                      onPress={() => openMarketDetail(item())}
                      class={hover}
                      style={{
                        marginHorizontal: 4,
                        marginVertical: 1,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        minHeight: 46,
                        borderRadius: 10,
                        gap: 3,
                      }}
                    >
                      <View style={{ ...row, gap: 8, alignItems: "flex-start" }}>
                        <Text style={{ flex: 1, fontSize: 15, lineHeight: 21, color: ink, fontWeight: 500 }}>
                          {item().title || item().name}
                        </Text>
                        <Text style={{ fontSize: 13, color: muted }}>{"v" + item().version}</Text>
                      </View>
                      <If when={item().title && item().title !== item().name}>
                        <Text style={{ fontSize: 12, color: muted }}>{item().name}</Text>
                      </If>
                      <Text style={{ fontSize: 13, lineHeight: 20, color: gray, userSelect: "text" }}>
                        {item().description}
                      </Text>
                      <Text style={{ fontSize: 12, lineHeight: 18, color: item().status === "deprecated" ? warning : muted }}>
                        {"状态：" + marketStatusLabel(item().status)}
                      </Text>
                      <If when={installedLabelFor(marketSource(), item().name, globalData()?.servers ?? [])}>
                        {(label) => <Text style={{ fontSize: 12, lineHeight: 18, color: ink }}>{label()}</Text>}
                      </If>
                    </View>
                  )}
                </Each>
                <If when={marketLoading() && marketItems().length > 0}>
                  <Explain>正在加载更多…</Explain>
                </If>
                <If when={marketNext() && !marketError()}>
                  <Btn
                    name="加载更多"
                    label="加载更多"
                    icon="chevron-down"
                    height={44}
                    style={{ marginHorizontal: 8, alignSelf: "flex-start", borderWidth: 1, borderColor: line, backgroundColor: paper }}
                    disabled={marketLoading()}
                    click={loadMarketMore}
                  />
                </If>
              </View>
            </If>
          </View>
        </If>

        <If when={tab() === "doctor"}>
          <View>
            <Section title="静态诊断" />
            <View style={{ ...row, gap: 8, paddingHorizontal: 8, paddingBottom: 4 }}>
              <Btn
                name="运行静态诊断"
                label={doctorResult() ? "重新检查" : "运行静态诊断"}
                icon="refresh-cw"
                height={44}
                style={{ borderWidth: 1, borderColor: line, backgroundColor: paper }}
                disabled={doctorLoading()}
                click={() => void runStaticDoctor()}
              />
            </View>
            <If when={doctorLoading()}>
              <Explain>正在运行静态诊断…</Explain>
            </If>
            <If when={doctorError()}>
              <ErrorNote text={doctorError()} />
              <RetryBtn name="重试运行静态诊断" on={() => void runStaticDoctor()} />
            </If>
            <If when={doctorResult()}>
              {(report) => <DoctorReport result={report()} collapsed={collapsedNodes} toggle={toggleDoctorNode} />}
            </If>
            <Rule />
            <Section title="深度诊断" />
            <Explain>
              深度诊断可能主动连接或探测所选服务器，仅针对单个已保存的本机实例；不会自动运行，需要你选择实例后触发。
            </Explain>
            <If when={globalData()}>
              {(g) => (
                <View>
                  <If when={g().servers.length === 0}>
                    <Explain>已保存列表中还没有可深度诊断的实例。</Explain>
                  </If>
                  <Each of={g().servers} key={(s) => s.name}>
                    {(s) => (
                      <View style={{ ...row, gap: 8, marginHorizontal: 6, marginVertical: 1, paddingHorizontal: 6, minHeight: 48 }}>
                        <Text style={{ flex: 1, fontSize: 14, color: ink }}>{s().name}</Text>
                        <Btn
                          name={"深度诊断 " + s().name}
                          label="深度诊断"
                          icon="shield-check"
                          height={44}
                          style={{ borderWidth: 1, borderColor: line, backgroundColor: paper }}
                          disabled={deepLoading() && deepName() === s().name}
                          click={() => void runDeepDoctor(s().name)}
                        />
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </If>
            <If when={!globalData()}>
              <If when={globalLoading()}>
                <Explain>正在读取已保存的服务以选择深度诊断实例…</Explain>
              </If>
              <If when={globalError()}>
                <ErrorNote text={globalError()} />
                <RetryBtn name="重试读取已保存" on={() => void reloadGlobal()} />
              </If>
            </If>
            <If when={deepName()}>
              <Rule />
              <Section title={"深度诊断结果 · " + deepName()} />
              <If when={deepLoading()}>
                <Explain>{"正在深度诊断 " + deepName() + "…"}</Explain>
              </If>
              <If when={deepError()}>
                <ErrorNote text={deepError()} />
                <RetryBtn
                  name="重试深度诊断"
                  on={() => { const name = deepName(); if (name) void runDeepDoctor(name); }}
                />
              </If>
              <If when={deepResult()}>
                {(report) => <DoctorReport result={report()} collapsed={collapsedNodes} toggle={toggleDoctorNode} />}
              </If>
            </If>
          </View>
        </If>
      </Scroll>
    </View>
  );
}
