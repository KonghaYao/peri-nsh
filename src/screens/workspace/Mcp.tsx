import { Scroll, Text, View, cleanup, signal, windowSize, type ScrollRef, token } from "nsh";
import {
  ApiError,
  mcpCheck,
  mcpGlobal,
  mcpInstall,
  mcpMarketDetail,
  mcpMarketList,
  mcpUninstall,
  mcpUpdate,
  type McpCheckItem,
  type McpCheckResult,
  type McpGlobalResult,
  type McpGlobalServer,
  type McpInstallPlan,
  type McpMarketDetail,
  type McpMarketInstall,
  type McpMarketItem,
  type McpMarketList,
  type McpReceipt,
  type McpRegistryRef,
  type McpSourceOption,
} from "../../client/api";
import { instance } from "../../state/connection";
import { visit } from "../../state/shell";
import { hover, row } from "../../ui/controls";
import { Explain } from "../../ui/form";
import { Button, Empty, Field, ListItem, Separator } from "../../ui/index";
import { mcpLocalNameProblem } from "../../../shared/mcp-name.mjs";
import {
  MCP_CURSOR_MAX, MCP_DESCRIPTION_MAX, MCP_ERROR_MAX, MCP_LOCAL_NAME_MAX, MCP_NAME_MAX,
  MCP_PLAN_URL_MAX, MCP_SOURCE_LIMIT, MCP_SOURCE_MAX, MCP_TAG_MAX, MCP_VERSION_MAX,
  MCP_WARNING_MAX, MCP_WARNINGS_MAX,
} from "../../../shared/mcp-limits.mjs";

type WriteState = {
  kind: "pending" | "saved" | "partial" | "unknown" | "error";
  title: string;
  detail: string;
  code?: string;
};
type CheckState = { loading: boolean; error: string; result?: McpCheckItem };
type MarketAction = { kind: "first" | "search" | "more"; q: string; cursor?: string; source?: string };
type MarketDetailTarget = { name: string; version: string; source?: string };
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
function sanitizeGlobal(raw: unknown): McpGlobalResult | undefined {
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
  return { writable: r.writable, servers };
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
function sanitizeMarketList(raw: unknown): McpMarketList | undefined {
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
  if (Array.isArray(r.sources)) {
    const sources = r.sources.slice(0, MCP_SOURCE_LIMIT).flatMap((entry) => {
      const option = sanitizeSourceOption(entry);
      return option ? [option] : [];
    });
    if (sources.length) out.sources = sources;
  }
  const nextCursor = opaqueString(r.nextCursor, MCP_CURSOR_MAX);
  if (nextCursor) out.nextCursor = nextCursor;
  return out;
}
function sanitizeMarketDetail(raw: unknown): McpMarketDetail | undefined {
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
  if (planTag) install.planTag = planTag;
  if (installRaw.kind === "http" || installRaw.kind === "npm") install.kind = installRaw.kind;
  const warnings = warningList(installRaw.warnings);
  if (warnings) install.warnings = warnings;
  const plan = sanitizePlan(installRaw.plan);
  if (plan) install.plan = plan;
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
function sanitizeCheckResult(raw: unknown): McpCheckResult | undefined {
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
    case "PERI_SCOPE":
      return "当前会话不归属此工作区，无法读取或操作。";
    case "PERI_SESSION":
      return "会话标识无效，请重新打开会话后重试。";
    case "invalid_input":
      return "请求参数无效，请检查输入后重试。";
    case "mcp_config_read_only":
      return "全局配置由环境注入或文件不可写，不能修改 MCP 配置。";
    case "mcp_session_unsupported":
      return "当前版本不提供会话内 MCP 状态，仅支持查看和管理全局持久配置。";
    case "unknown_agent":
      return "找不到对应会话，请重新打开会话后重试。";
    case "mcp_server_not_found":
      return "找不到这个 MCP 服务，请刷新后重试。";
    case "mcp_market_not_found":
      return "找不到这个 Market 服务或版本。";
    case "mcp_session_not_live":
      return "当前会话没有运行中的宿主，无法读取其 MCP 服务状态。";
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
      return "无法读取全局 MCP 配置，请稍后重试。";
    case "mcp_market_disabled":
      return "Market 已被禁用，无法浏览。";
    case "mcp_market_timeout":
      return "Market 请求超时，请稍后重试。";
    case "mcp_catalog_timeout":
      return "MCP 目录请求超时，请稍后重试。";
    case "mcp_write_outcome_unknown":
      return "写入结果未确认，请不要直接重复提交；先刷新并核对配置。";
    case "mcp_mini_unsupported":
      return "当前版本不支持此 MCP 操作。";
    case "mcp_mini_unavailable":
      return "无法连接本机服务，请检查服务状态后重试。";
    case "mcp_mini_timeout":
      return "服务响应超时，请稍后重试。";
    case "mcp_mini_auth_failed":
      return "服务认证失败，请重新连接后重试。";
    case "mcp_mini_bad_response":
      return "服务返回了无法识别的响应，请稍后重试。";
    case "mcp_mini_error":
      return "服务暂时无法处理 MCP 请求，请稍后重试。";
    case "mcp_not_registry_managed":
      return "该服务不是 Registry 管理的条目，不能检查或更新。";
    case "mcp_install_method_changed":
      return "该服务的安装方式已变化，需先卸载后重新安装并确认。";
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
  return value.replace(/\s+/g, " ").trim().slice(0, MCP_ERROR_MAX);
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
function describeReceipt(raw: unknown): WriteState {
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
  const fromVersion = safeString(r.fromVersion, MCP_VERSION_MAX);
  const toVersion = safeString(r.toVersion, MCP_VERSION_MAX);
  const versionNote = fromVersion && toVersion && fromVersion !== toVersion
    ? "（" + fromVersion + " → " + toVersion + "）"
    : "";
  const reason = safeReason(runtimeRaw.reason);
  if (status === "skipped") {
    return {
      kind: "saved",
      title: "已保存",
      detail:
        "全局配置已保存" + versionNote + outcomeNote +
        "；将在新的宿主装配时生效，当前活跃会话不会热更新" + (reason ? "：" + reason : "") +
        "。未确认在当前会话生效，不会自动轮询或重启。",
    };
  }
  if (status === "applied") {
    return {
      kind: "saved",
      title: "已保存",
      detail: "全局配置已保存" + versionNote + outcomeNote + "；运行时报告应用成功。",
    };
  }
  if (status === "failed") {
    return {
      kind: "partial",
      title: "部分失败",
      detail:
        "全局配置已保存" + versionNote + outcomeNote + "，但运行时应用失败" + (reason ? "：" + reason : "") +
        "。不会自动回滚，请刷新核对配置。",
    };
  }
  return {
    kind: "saved",
    title: "已保存",
    detail:
      "全局配置已保存" + versionNote + outcomeNote + "；运行时状态仍在等待确认" + (reason ? "：" + reason : "") +
      "。不会自动轮询或重启。",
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
        backgroundColor: p.selected ? token("accent") : undefined,
      }}
    >
      <Text style={{ fontSize: 14, fontWeight: p.selected ? 600 : 400, color: p.selected ? token("foreground") : token("secondary-foreground") }}>
        {p.label}
      </Text>
    </View>
  );
}
function ErrorNote(p: { text: string }) {
  return (
    <Text style={{ marginHorizontal: 10, marginVertical: 5, fontSize: 13, lineHeight: 20, color: token("destructive"), userSelect: "text" }}>
      {p.text}
    </Text>
  );
}
function RetryBtn(p: { name: string; on: () => void }) {
  return (
    <Button
      accessibilityLabel={p.name}
      label="重试"
      icon="refresh-cw"
      iconSize={14}
      textSize={13}
      height={44}
      variant="outline"
      onPress={p.on}
      style={{ marginHorizontal: 8, alignSelf: "flex-start" }}
    />
  );
}
function Info(p: { label: string; value: string }) {
  return (
    <View style={{ paddingHorizontal: 12, paddingVertical: 3, gap: 2 }}>
      <Text style={{ fontSize: 12, color: token("muted-foreground") }}>{p.label}</Text>
      <Text style={{ fontSize: 14, lineHeight: 21, color: token("foreground"), userSelect: "text" }}>{p.value}</Text>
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
        backgroundColor: token("muted"),
        borderWidth: 1,
        borderColor: token("border"),
        gap: 2,
      }}
    >
      <Text style={{ fontSize: 14, fontWeight: 600, color: p.state.kind === "saved" || p.state.kind === "pending" ? token("foreground") : token("destructive") }}>
        {p.state.title}
      </Text>
      <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground"), userSelect: "text" }}>{p.state.detail}</Text>
    </View>
  );
}
function PlanNotice() {
  return (
    <Explain>
      nsh 不会执行命令或 npm；安装配置只写入 Peri 全局 settings，由 Peri 宿主在以后装配时运行。安装 npm/stdio 包将以本机用户权限运行，请确认来源可信；首版不接受需要认证输入的候选，也不会写入
      headers/env/凭据。安装计划仅来自受控内容（仅无需凭据的公网 HTTPS Streamable HTTP 或 npm/stdio）。
    </Explain>
  );
}
function PlanDetails(p: { plan: McpInstallPlan; warnings?: string[] }) {
  const warnings = Array.from(new Set([...(p.plan.warnings ?? []), ...(p.warnings ?? [])]));
  return (
    <View style={{ marginHorizontal: 8, marginVertical: 6, padding: 10, borderRadius: 12, backgroundColor: token("muted"), gap: 3 }}>
      <Text style={{ fontSize: 13, fontWeight: 600, color: token("foreground") }}>安装计划</Text>
      <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground") }}>{"kind：" + p.plan.kind}</Text>
      <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground") }}>{"transport：" + p.plan.transport}</Text>
      <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground") }}>{"targetDisplay：" + p.plan.targetDisplay}</Text>
      <If when={p.plan.registryType}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground") }}>{"registryType：" + p.plan.registryType}</Text>
      </If>
      <If when={p.plan.registryBaseUrl}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground"), userSelect: "text" }}>{"registryBaseUrl：" + p.plan.registryBaseUrl}</Text>
      </If>
      <If when={p.plan.identifier}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground"), userSelect: "text" }}>{"identifier：" + p.plan.identifier}</Text>
      </If>
      <If when={p.plan.version}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground") }}>{"version：" + p.plan.version}</Text>
      </If>
      <If when={p.plan.runtimeHint}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground") }}>{"runtimeHint：" + p.plan.runtimeHint}</Text>
      </If>
      <Each of={warnings} key={(w, i) => w + ":" + i}>
        {(w) => <Text style={{ fontSize: 13, lineHeight: 20, color: token("warning"), userSelect: "text" }}>{"warnings：" + w()}</Text>}
      </Each>
    </View>
  );
}

export function Mcp() {
  const pageVisit = visit();
  const bootInstance = instance();
  let disposed = false;

  let scroller: ScrollRef | undefined;
  let scrollPos = 0;
  const tabOffsets = { installed: 0, market: 0 };
  let marketDetailReturn = 0;
  const tab = signal<"installed" | "market">("installed");

  const globalData = signal<McpGlobalResult | undefined>(undefined);
  const globalLoading = signal(false);
  const globalError = signal("");
  let globalSeq = 0;
  let globalController: AbortController | undefined;
  const uninstallTarget = signal<McpGlobalServer | null>(null);

  const marketSources = signal<McpSourceOption[]>([]);
  const marketSelectedSource = signal("");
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

  const active = () => !disposed && visit() === pageVisit && instance() === bootInstance;
  const isReadOnly = () => globalData()?.writable === false;
  const installNameValid = () => {
    const value = installName().trim();
    return value.length <= MCP_LOCAL_NAME_MAX && mcpLocalNameProblem(value) === "";
  };
  const installNameError = () => {
    const value = installName().trim();
    if (value.length > MCP_LOCAL_NAME_MAX) return "本机名称不能超过 4096 个字符。";
    const problem = mcpLocalNameProblem(value);
    if (problem === "reserved") return "本机名称不能使用 Peri 保留名（如 peri、workspace 等）。";
    return "本机名称需为字母、数字、下划线或连字符，且不能为空。";
  };

  cleanup(() => {
    disposed = true;
    globalController?.abort();
    marketController?.abort();
    marketDetailController?.abort();
    checkControllers.forEach((controller) => controller.abort());
    checkControllers.clear();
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

  const activeMarketSource = () => (marketSources().length > 1 ? marketSelectedSource() : "");

  async function requestMarket(action: MarketAction) {
    marketController?.abort();
    const controller = new AbortController();
    marketController = controller;
    const seq = ++marketSeq;
    marketLoading.set(true);
    marketError.set("");
    marketRetry.set(null);
    try {
      const input: { q?: string; cursor?: string; source?: string } = {};
      if (action.q) input.q = action.q;
      if (action.cursor) input.cursor = action.cursor;
      const source = action.source ?? activeMarketSource();
      if (source) input.source = source;
      const raw = await mcpMarketList(input, controller.signal);
      if (controller.signal.aborted) return;
      if (seq !== marketSeq || !active()) return;
      const safe = sanitizeMarketList(raw);
      if (!safe) throw new BadMcpResponse();
      if (action.kind === "more") {
        const seen = new Set(marketItems().map((item) => item.name + "@" + item.version));
        marketItems.update((old) => [
          ...old,
          ...safe.items.filter((item) => !seen.has(item.name + "@" + item.version)),
        ]);
      } else {
        marketItems.set(safe.items);
        marketAppliedQuery.set(action.q);
      }
      const listed = safe.sources ?? (safe.source
        ? [{ source: safe.source, ...(safe.sourceAlias ? { sourceAlias: safe.sourceAlias } : {}) }]
        : []);
      marketSources.set(listed);
      marketSelectedSource.set(safe.source);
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
    const source = activeMarketSource();
    void requestMarket({ kind: "search", q: marketQuery().trim(), ...(source ? { source } : {}) });
  }
  function loadMarketMore() {
    if (marketLoading() || !marketNext()) return;
    const source = activeMarketSource();
    void requestMarket({
      kind: "more", q: marketAppliedQuery(), cursor: marketNext(),
      ...(source ? { source } : {}),
    });
  }
  function selectMarketSource(source: string) {
    if (!source || source === marketSelectedSource()) return;
    marketDetailController?.abort();
    marketDetailSeq++;
    marketDetailTarget.set(null);
    marketDetailData.set(undefined);
    marketDetailError.set("");
    marketDetailLoading.set(false);
    confirmInstall.set(false);
    installAttempted.set(false);
    marketNext.set("");
    marketItems.set([]);
    marketAppliedQuery.set("");
    marketSelectedSource.set(source);
    void requestMarket({ kind: "search", q: marketQuery().trim(), source });
  }
  async function fetchMarketDetail(target: MarketDetailTarget) {
    marketDetailController?.abort();
    const controller = new AbortController();
    marketDetailController = controller;
    const seq = ++marketDetailSeq;
    marketDetailLoading.set(true);
    marketDetailError.set("");
    try {
      const raw = await mcpMarketDetail(target.name, target.version, target.source, controller.signal);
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
    const source = marketSources().length > 1 ? (marketSource() || marketSelectedSource()) : "";
    marketDetailTarget.set({ name: item.name, version: item.version, ...(source ? { source } : {}) });
    marketDetailData.set(undefined);
    marketDetailError.set("");
    marketDetailLoading.set(false);
    installName.set("");
    installAttempted.set(false);
    confirmInstall.set(false);
    restoreScroll(0);
    void fetchMarketDetail({ name: item.name, version: item.version, ...(source ? { source } : {}) });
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
    const body = {
      name: d.name,
      version: d.version,
      localName: installName().trim(),
      planTag: d.install.planTag,
    };
    void runWrite(() => mcpInstall(body), (state) => {
      if (state.kind !== "error" || state.code === "mcp_plan_changed") confirmInstall.set(false);
    });
  }
  function confirmUninstallNow() {
    const target = uninstallTarget();
    if (!target || !target.canUninstall || !target.entryTag || isReadOnly() || writeState()?.kind === "pending") return;
    const body = { localName: target.name, entryTag: target.entryTag };
    void runWrite(() => mcpUninstall(body), (state) => {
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
    const body = {
      localName: target.localName,
      version: target.version,
      planTag: target.planTag,
    };
    void runWrite(() => mcpUpdate(body), (state) => {
      if (state.kind === "error") {
        if (state.code === "mcp_plan_changed" || state.code === "mcp_install_method_changed") updateTarget.set(null);
      } else {
        clearCheck(target.localName);
      }
    });
  }

  async function runWrite(
    request: () => Promise<McpReceipt>,
    onFinished: (state: WriteState) => void,
  ) {
    if (writeState()?.kind === "pending") return;
    writeState.set({ kind: "pending", title: "提交中", detail: "正在提交写入，请勿重复点击…" });
    let state: WriteState;
    try {
      const receipt = await request();
      state = describeReceipt(receipt);
    } catch (e) {
      state = writeFailureState(e);
    }
    const stillActive = active();
    if (stillActive) {
      writeState.set(state);
      onFinished(state);
    }
    void reloadGlobal(stillActive);
  }

  function chooseTab(next: "installed" | "market") {
    if (next === tab()) return;
    tabOffsets[tab()] = scrollPos;
    tab.set(next);
    scrollPos = tabOffsets[next];
    if (next === "market" && !marketRequested) {
      marketRequested = true;
      void requestMarket({ kind: "first", q: "" });
    }
    restoreScroll(tabOffsets[next]);
  }

  void reloadGlobal();

  return (
    <View style={{ height: Math.max(220, windowSize().height - 150) }}>
      <View style={{ ...row, gap: 6, paddingHorizontal: 8, paddingBottom: 6 }}>
        <TabButton label="Installed" selected={tab() === "installed"} on={() => chooseTab("installed")} />
        <TabButton label="Market" selected={tab() === "market"} on={() => chooseTab("market")} />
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
              <Text style={{ flex: 1, fontSize: 12, fontWeight: 500, color: token("muted-foreground") }}>Peri 全局配置</Text>
              <Button
                accessibilityLabel="刷新已保存"
                label="刷新"
                icon="refresh-cw"
                iconSize={14}
                textSize={12}
                height={44}
                paddingX={8}
                disabled={globalLoading()}
                onPress={() => void reloadGlobal()}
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
                    <Explain>全局配置由环境注入或文件不可写，当前只能查看，不能在此安装、卸载或更新 MCP 服务。</Explain>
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
                          backgroundColor: token("muted"),
                          gap: 4,
                        }}
                      >
                        <Text style={{ fontSize: 15, lineHeight: 21, color: token("foreground"), fontWeight: 500 }}>{s().name}</Text>
                        <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground") }}>
                          {"传输：" + (s().transport || "未知") + " · 状态：" + (s().disabled ? "已禁用" : "已启用")}
                        </Text>
                        <If when={s().registry}>
                          {(reg) => (
                            <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground"), userSelect: "text" }}>
                              {"Registry：" + (reg().sourceAlias ?? reg().source) + " / " + reg().name + " · 版本 " +
                                reg().version + " · 本机名 " + s().name}
                            </Text>
                          )}
                        </If>
                        <If when={s().registry}>
                          <Button
                            accessibilityLabel={"检查更新 " + s().name}
                            label="检查更新"
                            icon="refresh-cw"
                            iconSize={15}
                            textSize={13}
                            height={44}
                            variant="outline"
                            style={{ alignSelf: "flex-start" }}
                            disabled={checkStates()[s().name]?.loading === true}
                            onPress={() => void runCheck(s().name)}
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
                                        <Text style={{ fontSize: 13, lineHeight: 20, color: token("warning") }}>
                                          安装方式已变化，需先卸载后重新安装。
                                        </Text>
                                        <Text style={{ fontSize: 12, lineHeight: 18, color: token("muted-foreground") }}>
                                          已禁用直接更新，请先卸载当前版本，再重新确认安装计划。
                                        </Text>
                                      </View>
                                    </If>
                                    <If when={res().status === "up_to_date"}>
                                      <View>
                                        <Text style={{ fontSize: 13, lineHeight: 20, color: token("foreground") }}>
                                          {"已是最新版本 " + (res().latestVersion || res().registry.version)}
                                        </Text>
                                        <If when={res().installChanged}>
                                          <Text style={{ fontSize: 13, lineHeight: 20, color: token("warning") }}>
                                            同版本但安装声明已变化
                                          </Text>
                                          <Text style={{ fontSize: 12, lineHeight: 18, color: token("muted-foreground") }}>
                                            如需变更安装方式请卸载后重新安装。
                                          </Text>
                                        </If>
                                      </View>
                                    </If>
                                    <If when={res().status === "unavailable"}>
                                      <View>
                                        <Text style={{ fontSize: 13, lineHeight: 20, color: token("warning") }}>
                                          {"更新状态不可用：" + (res().reason || "暂时无法检查更新")}
                                        </Text>
                                        <RetryBtn name={"重试检查更新 " + s().name} on={() => void runCheck(s().name)} />
                                      </View>
                                    </If>
                                    <If when={res().status === "update_available"}>
                                      <View>
                                        <Text style={{ fontSize: 13, lineHeight: 20, color: token("foreground") }}>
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
                                          <Button
                                            accessibilityLabel={"更新 " + s().name}
                                            label="更新"
                                            icon="upload"
                                            iconSize={15}
                                            textSize={13}
                                            height={44}
                                            variant="outline"
                                            style={{ alignSelf: "flex-start" }}
                                            disabled={!g().writable || writeState()?.kind === "pending"}
                                            onPress={() => startUpdate(s().name, res())}
                                          />
                                        </If>
                                        <If when={!res().plan || !res().planTag || !res().latestVersion}>
                                          <Text style={{ fontSize: 13, lineHeight: 20, color: token("warning") }}>
                                            更新信息不完整，请重新检查更新。
                                          </Text>
                                        </If>
                                      </View>
                                    </If>
                                  </View>
                                )}
                              </If>
                            </View>
                          )}
                        </If>
                          <If when={updateTarget()?.localName === s().name}>
                            <View style={{ gap: 4, paddingTop: 6 }}>
                              <Explain>
                                {"将更新全局配置中的「" + s().name + "」到版本 " +
                                  (updateTarget()?.version ?? "") +
                                  "。仅写入 Peri 全局配置，影响新的宿主装配；当前活跃会话不会热更新，不会自动重启；更新时保留本地策略、未知字段及已有 env/headers。nsh 只写配置，不会执行命令或 npm；npm/stdio 包以本机用户权限运行，请确认来源可信；不会新增 headers/env/凭据。关闭面板不会撤回已提交的写入。"}
                              </Explain>
                              <If when={updateTarget()?.plan}>
                                {(plan) => (
                                  <View>
                                    <PlanDetails plan={plan()} warnings={updateTarget()?.warnings} />
                                    <PlanNotice />
                                  </View>
                                )}
                              </If>
                              <Button
                                variant="primary"
                                label={writeState()?.kind === "pending" ? "提交中" : "确认更新"}
                                disabled={writeState()?.kind === "pending" || !g().writable}
                                onPress={confirmUpdateNow}
                                style={{ marginHorizontal: 8, marginTop: 10 }}
                              />
                              <ListItem
                                label="取消更新"
                                icon="x"
                                disabled={writeState()?.kind === "pending"}
                                onPress={() => updateTarget.set(null)}
                              />
                            </View>
                          </If>
                        <If when={!s().canUninstall || !s().entryTag}>
                          <Text style={{ fontSize: 12, lineHeight: 18, color: token("muted-foreground") }}>
                            {s().registry
                              ? "该条目不可卸载（可能为内置或受来源保护）。"
                              : "手工配置或内置服务不能在此卸载。"}
                          </Text>
                        </If>
                        <If when={s().canUninstall && !!s().entryTag}>
                          <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
                            <Button
                              accessibilityLabel={"卸载 " + s().name}
                              label="卸载"
                              icon="x"
                              height={44}
                              variant="outline"
                              disabled={!g().writable || writeState()?.kind === "pending"}
                              onPress={() => uninstallTarget.set(s())}
                            />
                          </View>
                        </If>
                        <If when={uninstallTarget()?.name === s().name}>
                          <View style={{ gap: 4, paddingTop: 4 }}>
                            <Explain>
                              {"将从 Peri 全局配置移除「" + s().name +
                                "」。仅影响新的宿主装配；当前活跃会话不会热更新，不会自动重启。仅限 Registry 管理的受控安装条目（无凭据的公网 HTTPS Streamable HTTP 或 npm/stdio）；不会修改本地 env/headers，也不会处理手工或内置条目。"}
                            </Explain>
                            <Button
                              variant="danger"
                              label={writeState()?.kind === "pending" ? "提交中" : "确认卸载"}
                              disabled={writeState()?.kind === "pending" || !g().writable}
                              onPress={confirmUninstallNow}
                              style={{ marginHorizontal: 8, marginTop: 10 }}
                            />
                            <ListItem
                              label="取消卸载"
                              icon="x"
                              disabled={writeState()?.kind === "pending"}
                              onPress={() => uninstallTarget.set(null)}
                            />
                          </View>
                        </If>
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </If>
            <Separator />
            <View style={{ paddingLeft: 12, paddingRight: 8, marginTop: 12, gap: 4 }}>
              <Text style={{ fontSize: 12, fontWeight: 500, color: token("muted-foreground") }}>当前会话</Text>
              <Explain>
                当前版本不提供会话内 MCP 视图：无法查看在线工具、连接状态或热应用。这里只能查看和管理 Peri 全局持久配置，写入会在新的宿主装配时生效。
              </Explain>
            </View>
          </View>
        </If>

        <If when={tab() === "market"}>
          <View>
            <If when={marketDetailTarget()}>
              <View>
                <View style={{ ...row, gap: 8, paddingHorizontal: 8, paddingTop: 4 }}>
                  <Button accessibilityLabel="返回 Market 列表" label="返回" icon="chevron-left" height={44} onPress={closeMarketDetail} />
                  <Text style={{ flex: 1, fontSize: 15, fontWeight: 600, color: token("foreground") }}>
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
                      <Separator />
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
                                onChange={(value) => { installName.set(value); installAttempted.set(false); }}
                                placeholder={d().install.suggestedName ?? ""}
                              />
                              <Explain>
                                本机名称仅允许字母、数字、下划线或连字符（A–Z、a–z、0–9、_、-），不能为空，也不能使用
                                Peri 保留名（如 peri、workspace 等）；最多 4096 个字符。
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
                              <Button
                                variant="primary"
                                label="安装"
                                disabled={!d().install.suggestedName || !d().install.planTag || writeState()?.kind === "pending"}
                                onPress={beginInstall}
                                style={{ marginHorizontal: 8, marginTop: 10 }}
                              />
                            </View>
                          </If>
                          <If when={confirmInstall()}>
                            <View style={{ gap: 4, paddingTop: 6 }}>
                              <Explain>
                                {"将把「" + d().name + "」版本 " + d().version + " 安装为全局配置中的「" +
                                  installName().trim() +
                                  "」。仅写入 Peri 全局配置，影响新的宿主装配；当前活跃会话不会热更新，不会自动重启；关闭面板不会撤回已提交的写入。"}
                              </Explain>
                              <Explain>
                                nsh 不会执行命令或 npm；安装配置只写入 Peri 全局 settings，由 Peri 宿主在以后装配时运行。安装 npm/stdio 包将以本机用户权限运行，请确认来源可信；首版不接受需要认证输入的候选，也不会写入
                                headers/env/凭据。仅展示受控安装计划（仅无需凭据的公网 HTTPS Streamable HTTP 或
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
                              <Button
                                variant="primary"
                                label={writeState()?.kind === "pending" ? "提交中" : "确认安装"}
                                disabled={writeState()?.kind === "pending" || isReadOnly()}
                                onPress={performInstall}
                                style={{ marginHorizontal: 8, marginTop: 10 }}
                              />
                              <ListItem
                                label="取消安装"
                                icon="x"
                                disabled={writeState()?.kind === "pending"}
                                onPress={() => confirmInstall.set(false)}
                              />
                            </View>
                          </If>
                        </View>
                      </If>
                      <If when={!d().install.allowed}>
                        <Explain>{"该服务当前不可安装：" + (d().install.reason || "不满足安装条件")}</Explain>
                        <Button variant="primary" label="安装" disabled onPress={() => {}} style={{ marginHorizontal: 8, marginTop: 10 }} />
                      </If>
                      <If when={d().install.allowed && isReadOnly()}>
                        <Explain>全局配置由环境注入或文件不可写，不能安装 MCP 服务。</Explain>
                        <Button variant="primary" label="安装" disabled onPress={() => {}} style={{ marginHorizontal: 8, marginTop: 10 }} />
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
                  onChange={marketQuery.set}
                  placeholder="搜索服务名或关键词"
                  onSubmit={submitMarketSearch}
                />
                <View style={{ ...row, gap: 8, paddingHorizontal: 8, paddingBottom: 4, flexWrap: "wrap" }}>
                  <Button
                    label="搜索"
                    icon="search"
                    height={44}
                    variant="outline"
                    onPress={submitMarketSearch}
                  />
                  <Button
                    label="浏览全部"
                    icon="refresh-cw"
                    height={44}
                    variant="outline"
                    onPress={() => { marketQuery.set(""); void requestMarket({ kind: "search", q: "" }); }}
                  />
                </View>
                <Explain>
                  非空搜索至少需要 3 个字符；留空提交可浏览全部服务。Market 内容由 nsh 后端直接读取已配置的 Peri Registry；安装配置写入 Peri 全局 settings，由 Peri 宿主在以后装配时运行服务。
                </Explain>
                <If when={marketSources().length > 1}>
                  <View style={{ ...row, gap: 6, paddingHorizontal: 8, paddingBottom: 4, flexWrap: "wrap" }}>
                    <Each of={marketSources()} key={(item) => item.source}>
                      {(item) => (
                        <Button
                          accessibilityLabel={"切换 Market 来源 " + (item().sourceAlias ?? item().source)}
                          label={item().sourceAlias ?? item().source}
                          icon={marketSelectedSource() === item().source ? "check" : "globe"}
                          height={44}
                          variant="outline"
                          selected={marketSelectedSource() === item().source}
                          onPress={() => selectMarketSource(item().source)}
                        />
                      )}
                    </Each>
                  </View>
                </If>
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
                        <Text style={{ flex: 1, fontSize: 15, lineHeight: 21, color: token("foreground"), fontWeight: 500 }}>
                          {item().title || item().name}
                        </Text>
                        <Text style={{ fontSize: 13, color: token("muted-foreground") }}>{"v" + item().version}</Text>
                      </View>
                      <If when={item().title && item().title !== item().name}>
                        <Text style={{ fontSize: 12, color: token("muted-foreground") }}>{item().name}</Text>
                      </If>
                      <Text style={{ fontSize: 13, lineHeight: 20, color: token("secondary-foreground"), userSelect: "text" }}>
                        {item().description}
                      </Text>
                      <Text style={{ fontSize: 12, lineHeight: 18, color: item().status === "deprecated" ? token("warning") : token("muted-foreground") }}>
                        {"状态：" + marketStatusLabel(item().status)}
                      </Text>
                      <If when={installedLabelFor(marketSource(), item().name, globalData()?.servers ?? [])}>
                        {(label) => <Text style={{ fontSize: 12, lineHeight: 18, color: token("foreground") }}>{label()}</Text>}
                      </If>
                    </View>
                  )}
                </Each>
                <If when={marketLoading() && marketItems().length > 0}>
                  <Explain>正在加载更多…</Explain>
                </If>
                <If when={marketNext() && !marketError()}>
                  <Button
                    label="加载更多"
                    icon="chevron-down"
                    height={44}
                    variant="outline"
                    style={{ marginHorizontal: 8, alignSelf: "flex-start" }}
                    disabled={marketLoading()}
                    onPress={loadMarketMore}
                  />
                </If>
              </View>
            </If>
          </View>
        </If>
      </Scroll>
    </View>
  );
}
