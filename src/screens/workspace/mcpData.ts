import {
  ApiError, type McpCheckItem, type McpCheckResult, type McpGlobalResult, type McpGlobalServer,
  type McpInstallPlan, type McpMarketDetail, type McpMarketInstall, type McpMarketItem,
  type McpMarketList, type McpRegistryRef, type McpSourceOption,
} from "../../client/api";
import {
  MCP_CURSOR_MAX, MCP_DESCRIPTION_MAX, MCP_ERROR_MAX, MCP_LOCAL_NAME_MAX, MCP_NAME_MAX,
  MCP_PLAN_URL_MAX, MCP_SOURCE_LIMIT, MCP_SOURCE_MAX, MCP_TAG_MAX, MCP_VERSION_MAX,
  MCP_WARNING_MAX, MCP_WARNINGS_MAX,
} from "../../../shared/mcp-limits.mjs";

export type WriteState = {
  kind: "pending" | "saved" | "unknown" | "error";
  title: string;
  detail: string;
  code?: string;
  committed?: boolean;
};
export class BadMcpResponse extends Error {
  constructor() {
    super("bad mcp response");
    this.name = "BadMcpResponse";
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
function safeString(value: unknown, max = MCP_ERROR_MAX): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\r\n/g, "\n").trim();
  if (!text) return undefined;
  return text.slice(0, max);
}
function opaqueString(value: unknown, max = MCP_TAG_MAX): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return value.slice(0, max);
}
function warningList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw.flatMap((entry) => {
    const text = safeString(entry, MCP_WARNING_MAX);
    return text ? [text] : [];
  }).slice(0, MCP_WARNINGS_MAX);
  return list.length ? list : undefined;
}
function sanitizeRegistry(raw: unknown): McpRegistryRef | undefined {
  const r = record(raw);
  if (!r) return undefined;
  const source = safeString(r.source, MCP_SOURCE_MAX);
  const name = safeString(r.name, MCP_NAME_MAX);
  const version = safeString(r.version, MCP_VERSION_MAX);
  if (!source || !name || !version) return undefined;
  const out: McpRegistryRef = { source, name, version };
  const sourceAlias = safeString(r.sourceAlias, MCP_SOURCE_MAX);
  if (sourceAlias) out.sourceAlias = sourceAlias;
  return out;
}
function sanitizePlan(raw: unknown): McpInstallPlan | undefined {
  const r = record(raw);
  if (!r) return undefined;
  const kind = r.kind === "http" || r.kind === "npm" ? r.kind : undefined;
  const transport = safeString(r.transport, 120);
  const targetDisplay = safeString(r.targetDisplay, MCP_PLAN_URL_MAX);
  if (!kind || !transport || !targetDisplay) return undefined;
  const out: McpInstallPlan = { kind, transport, targetDisplay };
  const registryType = safeString(r.registryType, 120);
  if (registryType) out.registryType = registryType;
  const registryBaseUrl = safeString(r.registryBaseUrl, MCP_PLAN_URL_MAX);
  if (registryBaseUrl) out.registryBaseUrl = registryBaseUrl;
  const identifier = safeString(r.identifier, MCP_PLAN_URL_MAX);
  if (identifier) out.identifier = identifier;
  const version = safeString(r.version, MCP_VERSION_MAX);
  if (version) out.version = version;
  const runtimeHint = safeString(r.runtimeHint, 128);
  if (runtimeHint) out.runtimeHint = runtimeHint;
  const warnings = warningList(r.warnings);
  if (warnings) out.warnings = warnings;
  return out;
}
export function sanitizeGlobal(raw: unknown): McpGlobalResult | undefined {
  const r = record(raw);
  if (!r || typeof r.writable !== "boolean" || !Array.isArray(r.servers)) return undefined;
  const servers = r.servers.flatMap((entry) => {
    const s = record(entry);
    if (!s) return [];
    const name = safeString(s.name, MCP_LOCAL_NAME_MAX);
    if (!name) return [];
    const out: McpGlobalServer = {
      name,
      transport: safeString(s.transport, 120) ?? "未知",
      disabled: s.disabled === true,
      canUninstall: s.canUninstall === true,
    };
    const registry = sanitizeRegistry(s.registry);
    if (registry) out.registry = registry;
    const entryTag = opaqueString(s.entryTag, MCP_TAG_MAX);
    if (entryTag) out.entryTag = entryTag;
    return [out];
  });
  const sources = sanitizeSources(r.sources);
  return { writable: r.writable, servers, ...(sources.length ? { sources } : {}) };
}
function sanitizeSourceOption(raw: unknown): McpSourceOption | undefined {
  const r = record(raw);
  if (!r) return undefined;
  const source = safeString(r.source, MCP_SOURCE_MAX);
  if (!source) return undefined;
  const out: McpSourceOption = { source };
  const sourceAlias = safeString(r.sourceAlias, MCP_SOURCE_MAX);
  if (sourceAlias) out.sourceAlias = sourceAlias;
  return out;
}
function sanitizeSources(raw: unknown): McpSourceOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MCP_SOURCE_LIMIT).flatMap((entry) => {
    const option = sanitizeSourceOption(entry);
    return option ? [option] : [];
  });
}
export function sanitizeMarketList(raw: unknown): McpMarketList | undefined {
  const r = record(raw);
  if (!r || !Array.isArray(r.items)) return undefined;
  const items = r.items.flatMap((entry) => {
    const item = record(entry);
    if (!item) return [];
    const name = safeString(item.name, MCP_NAME_MAX);
    const version = safeString(item.version, MCP_VERSION_MAX);
    if (!name || !version) return [];
    const out: McpMarketItem = {
      name,
      version,
      description: safeString(item.description, MCP_DESCRIPTION_MAX) ?? "",
      status: safeString(item.status, 100) ?? "",
    };
    const title = safeString(item.title, MCP_DESCRIPTION_MAX);
    if (title) out.title = title;
    return [out];
  });
  const out: McpMarketList = { source: safeString(r.source, MCP_SOURCE_MAX) ?? "", items };
  const sourceAlias = safeString(r.sourceAlias, MCP_SOURCE_MAX);
  if (sourceAlias) out.sourceAlias = sourceAlias;
  const sources = sanitizeSources(r.sources);
  if (sources.length) out.sources = sources;
  const nextCursor = opaqueString(r.nextCursor, MCP_CURSOR_MAX);
  if (nextCursor) out.nextCursor = nextCursor;
  return out;
}
export function sanitizeMarketDetail(raw: unknown): McpMarketDetail | undefined {
  const r = record(raw);
  if (!r) return undefined;
  const name = safeString(r.name, MCP_NAME_MAX);
  const version = safeString(r.version, MCP_VERSION_MAX);
  const installRaw = record(r.install);
  if (!name || !version || !installRaw) return undefined;
  const install: McpMarketInstall = { allowed: installRaw.allowed === true };
  const reason = safeString(installRaw.reason, MCP_ERROR_MAX);
  if (reason) install.reason = reason;
  const suggestedName = safeString(installRaw.suggestedName, MCP_LOCAL_NAME_MAX);
  if (suggestedName) install.suggestedName = suggestedName;
  const transport = safeString(installRaw.transport, 120);
  if (transport) install.transport = transport;
  const targetDisplay = safeString(installRaw.targetDisplay, MCP_PLAN_URL_MAX);
  if (targetDisplay) install.targetDisplay = targetDisplay;
  const planTag = opaqueString(installRaw.planTag, MCP_TAG_MAX);
  if (install.allowed && (!suggestedName || !planTag)) return undefined;
  if (planTag) install.planTag = planTag;
  if (installRaw.kind === "http" || installRaw.kind === "npm") install.kind = installRaw.kind;
  const warnings = warningList(installRaw.warnings);
  if (warnings) install.warnings = warnings;
  const plan = sanitizePlan(installRaw.plan);
  if (plan) install.plan = plan;
  if (install.allowed && !detailPlan(install)) return undefined;
  const out: McpMarketDetail = {
    source: safeString(r.source, MCP_SOURCE_MAX) ?? "",
    name,
    version,
    description: safeString(r.description, MCP_DESCRIPTION_MAX) ?? "",
    status: safeString(r.status, 100) ?? "",
    install,
  };
  const sourceAlias = safeString(r.sourceAlias, MCP_SOURCE_MAX);
  if (sourceAlias) out.sourceAlias = sourceAlias;
  const title = safeString(r.title, MCP_DESCRIPTION_MAX);
  if (title) out.title = title;
  return out;
}
export function sanitizeCheckResult(raw: unknown): McpCheckResult | undefined {
  const r = record(raw);
  if (!r || !Array.isArray(r.items)) return undefined;
  const items = r.items.flatMap((entry) => {
    const item = record(entry);
    if (!item) return [];
    const localName = safeString(item.localName, MCP_LOCAL_NAME_MAX);
    const registry = sanitizeRegistry(item.registry);
    const status = item.status === "up_to_date" || item.status === "update_available" || item.status === "unavailable"
      ? item.status
      : undefined;
    if (!localName || !registry || !status) return [];
    const out: McpCheckItem = { localName, registry, status };
    const latestVersion = safeString(item.latestVersion, MCP_VERSION_MAX);
    if (latestVersion) out.latestVersion = latestVersion;
    const planTag = opaqueString(item.planTag, MCP_TAG_MAX);
    if (planTag) out.planTag = planTag;
    const plan = sanitizePlan(item.plan);
    if (plan) out.plan = plan;
    const reason = safeString(item.reason, MCP_ERROR_MAX);
    if (reason) out.reason = reason;
    if (typeof item.installChanged === "boolean") out.installChanged = item.installChanged;
    if (typeof item.installMethodChanged === "boolean") out.installMethodChanged = item.installMethodChanged;
    const checkedAt = safeString(item.checkedAt, 120);
    if (checkedAt) out.checkedAt = checkedAt;
    return [out];
  });
  return { observedAt: safeString(r.observedAt, 120) ?? "", items };
}

function apiErrorText(e: ApiError): string {
  switch (e.code) {
    case "invalid_input":
      return "请求参数无效，请检查输入后重试。";
    case "mcp_config_read_only":
      return "全局配置由环境注入或文件不可写，不能修改 MCP 配置。";
    case "mcp_session_unsupported":
      return "当前版本不提供会话内 MCP 状态，仅支持查看和管理全局持久配置。";
    case "mcp_server_not_found":
      return "找不到这个 MCP 服务，请刷新后重试。";
    case "mcp_market_not_found":
      return "找不到这个市场插件或版本。";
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
        ? "市场请求过于频繁，请在 " + e.retryAfter + " 秒后重试。"
        : "市场请求过于频繁，请稍后重试。";
    case "mcp_market_unavailable":
      return "市场暂时不可用，请稍后重试。";
    case "mcp_market_bad_response":
      return "市场返回了无法识别的内容，请稍后重试。";
    case "mcp_catalog_unavailable":
      return "无法读取 MCP 目录，请稍后重试。";
    case "mcp_config_unavailable":
      return "无法读取全局 MCP 配置，请稍后重试。";
    case "mcp_market_disabled":
      return "市场已被禁用，无法浏览。";
    case "mcp_market_timeout":
      return "市场请求超时，请稍后重试。";
    case "mcp_catalog_timeout":
      return "MCP 目录请求超时，请稍后重试。";
    case "mcp_write_outcome_unknown":
      return "写入结果未确认，请不要直接重复提交；先刷新并核对配置。";
    case "mcp_not_registry_managed":
      return "此插件不由市场管理，无法检查或更新。";
    case "mcp_install_method_changed":
      return "该服务的安装方式已变化，需先卸载后重新安装并确认。";
    case "INPUT_REJECTED":
      return "请求被拒绝，请检查输入后重试。";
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
export function readError(e: unknown): string {
  if (e instanceof BadMcpResponse) return "服务返回了无法识别的内容，请稍后重试。";
  if (e instanceof ApiError) return apiErrorText(e);
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) return "请求超时，请重试。";
  return "无法连接本机服务，请检查连接后重试。";
}
export function writeFailureState(e: unknown): WriteState {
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
export function describeReceipt(raw: unknown): WriteState {
  const r = record(raw);
  const outcome = r?.outcome;
  const committed = r?.config === "committed" &&
    (outcome === "installed" || outcome === "removed" || outcome === "updated");
  const unchanged = r?.config === "unchanged" &&
    (outcome === "already_installed" || outcome === "already_absent" || outcome === "already_up_to_date");
  // The bridge writes global settings only. Never infer a live session change.
  if (
    !r || (!committed && !unchanged) || r.appliesTo !== "new_host_assemblies" ||
    record(r.runtime)?.status !== "skipped"
  ) {
    return {
      kind: "unknown",
      title: "提交未确认",
      detail: "提交回执无法识别，请不要直接重复提交；请先刷新并核对配置。",
      code: "bad_response",
    };
  }
  if (unchanged) {
    const reason = outcome === "already_installed" ? "该服务已安装"
      : outcome === "already_absent" ? "该服务未安装" : "已是最新版本";
    return { kind: "saved", title: "配置没有变化", detail: reason + "，无需重复更改。" };
  }
  const fromVersion = safeString(r.fromVersion, MCP_VERSION_MAX);
  const toVersion = safeString(r.toVersion, MCP_VERSION_MAX);
  const versionNote = fromVersion && toVersion && fromVersion !== toVersion
    ? "（" + fromVersion + " → " + toVersion + "）"
    : "";
  return {
    kind: "saved",
    committed: true,
    title: outcome === "installed" ? "安装成功" : outcome === "removed" ? "已卸载" : "更新成功",
    detail: "全局配置已保存" + versionNote + "。已有会话保持原配置。" +
      (outcome === "installed" ? "首次连接可能需要稍等片刻。" : ""),
  };
}

export function normalizeSource(value: string) {
  const text = value.trim();
  try {
    const url = new URL(text);
    return (url.origin + url.pathname.replace(/\/+$/, "")).replace(/\/+$/, "");
  } catch {
    return text.replace(/\/+$/, "");
  }
}
export function installedLabelFor(source: string, name: string, servers: McpGlobalServer[]) {
  const normalized = normalizeSource(source);
  const matches = servers.filter(
    (server) =>
      server.registry && normalizeSource(server.registry.source) === normalized && server.registry.name === name,
  );
  if (!matches.length) return "";
  return matches
    .map((server) => "已安装 · " + server.name + "  v" + server.registry!.version)
    .join("、");
}
export function marketSourceLabel(alias: string | undefined, source: string | undefined) {
  const label = (alias || source || "").trim();
  const address = (source || "").trim();
  if (!label) return "";
  return address && address !== label ? label + "（" + address + "）" : label;
}
export function marketStatusLabel(status: string) {
  if (status === "deprecated") return "已弃用";
  if (status === "deleted") return "已删除";
  return status === "active" ? "已发布" : status || "未知";
}
export function detailPlan(install: McpMarketInstall): McpInstallPlan | undefined {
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

export function managed(server: McpGlobalServer) {
  return !!(server.registry && server.canUninstall && server.entryTag);
}
