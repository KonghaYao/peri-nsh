import { Scroll, Text, View, cleanup, signal, type ScrollRef, token } from "nsh";
import {
  ApiError, mcpCheck, mcpGlobal, mcpInstall, mcpMarketDetail, mcpMarketList, mcpUninstall, mcpUpdate,
  type McpCheckItem, type McpGlobalResult, type McpGlobalServer, type McpInstallPlan,
  type McpMarketDetail, type McpMarketItem, type McpReceipt, type McpSourceOption,
} from "../../client/api";
import { instance, miniMode } from "../../state/connection";
import { mcpOpen, phone, returnToWorkspace } from "../../state/shell";
import { row } from "../../ui/controls";
import { Button, Icon, IconButton, Input } from "../../ui/index";
import { mcpLocalNameProblem } from "../../../shared/mcp-name.mjs";
import { MCP_LOCAL_NAME_MAX, MCP_QUERY_MAX } from "../../../shared/mcp-limits.mjs";
import {
  BadMcpResponse, describeReceipt, detailPlan, installedLabelFor, managed, marketSourceLabel, marketStatusLabel,
  normalizeSource, readError, sanitizeCheckResult, sanitizeGlobal, sanitizeMarketDetail, sanitizeMarketList,
  writeFailureState, type WriteState,
} from "./mcpData";
import { Badge, Confirm, EmptyPlugins, Feedback, Hint, Info, MarketItem, Plan, Receipt, Tab } from "./McpWidgets";
import { McpSettings } from "./McpSettings";

type CheckState = { loading: boolean; error: string; result?: McpCheckItem };
type MarketAction = { kind: "first" | "search" | "more"; q: string; cursor?: string; source?: string };
type MarketDetailTarget = { name: string; version: string; source?: string };
type UpdateTarget = {
  localName: string;
  version: string;
  planTag: string;
  plan: McpInstallPlan;
};

export function Mcp() {
  const contentWidth = signal(0);
  const roomy = () => contentWidth() >= 752;
  const bootInstance = instance();
  let disposed = false;

  let scroller: ScrollRef | undefined;
  let scrollPos = 0;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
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
  // Keep the locally configured choices available even if the first registry is offline.
  const sourceOptions = () => marketSources().length ? marketSources() : globalData()?.sources ?? [];
  const selectedOption = () => marketSelectedSource() || sourceOptions()[0]?.source;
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
  const checkSeqs: Record<string, number> = Object.create(null);
  const updateTarget = signal<UpdateTarget | null>(null);
  const writeState = signal<WriteState | undefined>(undefined);

  const active = () => !disposed && mcpOpen() && instance() === bootInstance;
  const isReadOnly = () => !!globalError() || globalData()?.writable !== true;
  const savingPolicy = signal(false);
  const pending = () => savingPolicy() || writeState()?.kind === "pending";
  const settings = signal<McpGlobalServer | null>(null);
  let settingsReturn = 0;
  let composing = false;
  const scope = (confirming = false) => miniMode() === "external"
    ? "外接 Mini 不会自动同步本机配置，请在服务端单独设置。"
    : confirming ? "安装后请新建聊天，首次连接可能需要稍等。" : "新聊天可使用已启用的插件。已有会话可能继续使用原配置。";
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
    clearTimeout(scrollTimer);
    scroller = undefined;
  });

  function restoreScroll(y: number | "end") {
    clearTimeout(scrollTimer);
    if (y !== "end") scrollPos = Math.max(0, Math.round(y));
    const target = scrollPos;
    const move = () => y === "end"
      ? scroller?.scrollToEnd({ animated: false })
      : scroller?.scrollTo({ y: target, animated: false });
    // Repeat after the new panel has been measured, including on small screens.
    queueMicrotask(move);
    scrollTimer = setTimeout(move, 32);
  }

  async function reloadGlobal() {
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

  const activeMarketSource = () => (sourceOptions().length > 1 ? marketSelectedSource() : "");

  async function requestMarket(action: MarketAction) {
    marketController?.abort();
    const controller = new AbortController();
    marketController = controller;
    const seq = ++marketSeq;
    marketRetry.set(null);
    if (action.q.length > MCP_QUERY_MAX || (action.q && Array.from(action.q).length < 3)) {
      marketLoading.set(false);
      marketError.set(action.q.length > MCP_QUERY_MAX
        ? "关键词过长，请缩短到 " + MCP_QUERY_MAX + " 个字符以内。"
        : "非空搜索至少需要 3 个字符，请调整关键词。");
      return;
    }
    if (action.kind !== "more") {
      restoreScroll(0);
      marketItems.set([]);
      marketNext.set("");
    }
    marketLoading.set(true);
    marketError.set("");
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
      if (!safe?.source || (source && normalizeSource(safe.source) !== normalizeSource(source))) {
        throw new BadMcpResponse();
      }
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
      if (e instanceof ApiError && e.code === "invalid_input") {
        marketError.set(action.kind === "more"
          ? "分页游标无效或已过期，请重新搜索或浏览全部。"
          : "市场请求参数无效，请重新搜索或浏览全部。");
      } else {
        marketError.set(readError(e));
        marketRetry.set(action);
      }
    } finally {
      if (seq === marketSeq && active()) marketLoading.set(false);
    }
  }
  function submitMarketSearch() {
    if (composing) return;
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
    if (!source || source === selectedOption()) return;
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
    marketSource.set("");
    marketSourceAlias.set("");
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
      if (!safe || safe.name !== target.name || safe.version !== target.version ||
          normalizeSource(safe.source) !== normalizeSource(marketSource())) throw new BadMcpResponse();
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
    writeState.set(undefined);
    marketDetailReturn = scrollPos;
    const source = activeMarketSource();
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
    if (pending()) return;
    writeState.set(undefined);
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
    writeState.set(undefined);
    confirmInstall.set(true);
    restoreScroll("end");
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
      if (state.kind !== "error" || state.code === "mcp_plan_changed" || state.code === "mcp_name_conflict") {
        confirmInstall.set(false);
      }
      if (state.committed) {
        closeMarketDetail();
        chooseTab("installed");
        restoreScroll(0);
        writeState.set(state);
      }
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
      const item = safe.items.find((entry) => entry.localName === localName);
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
    writeState.set(undefined);
    uninstallTarget.set(null);
    updateTarget.set({
      localName,
      version: item.latestVersion,
      planTag: item.planTag,
      plan: item.plan,
    });
  }
  function confirmUpdateNow() {
    const target = updateTarget();
    if (!target || isReadOnly() || pending()) return;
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
    if (!active()) return;
    writeState.set(state);
    onFinished(state);
    void reloadGlobal();
  }

  function chooseTab(next: "installed" | "market") {
    if (next === tab() || pending()) return;
    composing = false;
    uninstallTarget.set(null);
    updateTarget.set(null);
    writeState.set(undefined);
    if (marketDetailTarget()) closeMarketDetail();
    tabOffsets[tab()] = scrollPos;
    tab.set(next);
    scrollPos = tabOffsets[next];
    if (next === "market" && !marketRequested) {
      marketRequested = true;
      void requestMarket({ kind: "first", q: "" });
    }
    restoreScroll(tabOffsets[next]);
  }

  function editSettings(server: McpGlobalServer) {
    if (!managed(server) || pending()) return;
    writeState.set(undefined);
    uninstallTarget.set(null);
    updateTarget.set(null);
    settingsReturn = scrollPos;
    settings.set(server);
    restoreScroll(0);
  }
  function exitSettings(saved: boolean) {
    if (!active()) return;
    savingPolicy.set(false);
    if (saved) {
      clearCheck(settings()!.name);
      writeState.set({ kind: "saved", title: "配置已保存", detail: miniMode() === "external"
        ? "请在外接 Mini 上同步配置。" : "新聊天会使用更新后的配置。" });
      void reloadGlobal();
    }
    settings.set(null);
    restoreScroll(settingsReturn);
  }

  function browse() {
    marketQuery.set("");
    submitMarketSearch();
  }
  const selectedSource = () => marketSourceLabel(marketSourceAlias(), marketSource());
  const currentDetail = () => tab() === "market" && !!marketDetailTarget();
  const showMarket = () => tab() === "market" && !currentDetail();
  const blocked = () => pending() || isReadOnly();
  const installed = (name: string) => installedLabelFor(marketSource(), name, globalData()?.servers ?? []);
  void reloadGlobal();

  function CheckResult(p: { server: McpGlobalServer; item: McpCheckItem }) {
    const canUpdate = () => !p.item.installMethodChanged && !!p.item.planTag && !!p.item.latestVersion && !!p.item.plan;
    return (
      <View style={{ gap: 9 }}>
        <If when={p.item.installMethodChanged}>
          <Hint text="安装方式已变化，需先卸载再重新安装。" warning />
        </If>
        <If when={p.item.status === "up_to_date"}>
          <Hint text={"已是最新版本 " + (p.item.latestVersion || p.item.registry.version)} />
          <If when={p.item.installChanged}>
            <Hint text="同版本但安装声明已变化。如需应用，请卸载后重新安装。" warning />
          </If>
        </If>
        <If when={p.item.status === "unavailable"}>
          <Feedback text={p.item.reason || "暂时无法检查更新"} label={"重试检查更新 " + p.server.name}
            retry={() => void runCheck(p.server.name)} />
        </If>
        <If when={p.item.status === "update_available" && !p.item.installMethodChanged}>
          <Hint text={"当前版本 " + p.item.registry.version + " → 最新版本 " + (p.item.latestVersion ?? "")} />
          <If when={canUpdate()} else={<Hint text="更新信息不完整，请重新检查更新。" warning />}>
            <Button accessibilityLabel={"更新 " + p.server.name} label="查看更新" icon="download"
              height={44} variant="outline" style={{ alignSelf: "flex-start" }} disabled={blocked()}
              onPress={() => startUpdate(p.server.name, p.item)} />
          </If>
        </If>
      </View>
    );
  }

  function InstalledItem(p: { server: McpGlobalServer }) {
    const s = () => p.server;
    const updating = () => updateTarget()?.localName === s().name;
    const removing = () => uninstallTarget()?.name === s().name;
    const canManage = () => managed(s()) && !updating() && !removing();
    return (
      <View style={{ borderRadius: 14, borderWidth: 1, borderColor: token("border"), padding: roomy() ? 18 : 14, gap: 10 }}>
        <View style={{ flexDirection: roomy() ? "row" : "column", alignItems: roomy() ? "center" : "stretch", gap: 12 }}>
          <View style={{ ...row, gap: 12, flex: roomy() ? 1 : undefined }}>
            <View style={{ ...row, justifyContent: "center", width: 38, height: 38, borderRadius: 11, backgroundColor: token("muted") }}>
              <Icon name={s().transport === "stdio" ? "terminal" : s().transport === "streamable-http" ? "globe" : "plug"}
                tone="secondary" size={20} />
            </View>
            <View style={{ flex: 1, gap: 3 }}>
              <View style={{ ...row, gap: 8 }}>
                <Text style={{ flexShrink: 1, fontSize: 16, fontWeight: 500, color: token("foreground"), numberOfLines: 2, userSelect: "text" }}>
                  {s().name}
                </Text>
                <Badge active={!s().disabled} label={s().disabled ? "已停用" : "已启用"} />
              </View>
              <Text style={{ fontSize: 13, numberOfLines: 2, color: token("secondary-foreground") }}>
                {(s().transport === "stdio" ? "本地 · stdio" : s().transport === "streamable-http" ? "远程 · HTTP" : s().transport)
                  + (s().registry ? "   /   v" + s().registry!.version : "")}
              </Text>
              <If when={s().registry}>
                {(reg) => (
                  <Text style={{ fontSize: 13, lineHeight: 20, color: token("muted-foreground"), userSelect: "text" }}>
                    {(reg().sourceAlias || reg().source) + "   /   " + reg().name}
                  </Text>
                )}
              </If>
            </View>
          </View>
          <If when={canManage()}>
            <View style={{ ...row, flexWrap: "wrap", gap: 8 }}>
              <Button accessibilityLabel={"配置 " + s().name} label="配置" variant="outline" icon="settings-2"
                iconSize={16} height={phone() ? 44 : 36} onPress={() => editSettings(s())} disabled={pending()} />
              <Button accessibilityLabel={"检查更新 " + s().name} label="检查更新" icon="refresh-cw"
                iconSize={15} height={phone() ? 44 : 36} tone="secondary"
                disabled={pending() || checkStates()[s().name]?.loading === true}
                onPress={() => void runCheck(s().name)} />
              <If when={!roomy()}><View style={{ flex: 1 }} /></If>
              <Button accessibilityLabel={"卸载 " + s().name} label="卸载" tone="danger" height={phone() ? 44 : 36}
                disabled={blocked()} onPress={() => {
                  writeState.set(undefined);
                  updateTarget.set(null);
                  uninstallTarget.set(s());
                }} />
            </View>
          </If>
        </View>
        <If when={!managed(s())}>
          <Hint text={s().registry ? "此插件仅可查看，无法在此修改。" : "手工配置或内置服务不能在此卸载。"} />
        </If>
        <If when={canManage()}>
          <If when={checkStates()[s().name]}>
            {(entry) => (
              <View>
                <If when={entry().loading}><Hint text="正在检查更新…" /></If>
                <If when={entry().error}>
                  <Feedback text={entry().error} label={"重试检查更新 " + s().name} retry={() => void runCheck(s().name)} />
                </If>
                <If when={entry().result}>{(result) => <CheckResult server={s()} item={result()} />}</If>
              </View>
            )}
          </If>
        </If>
        <If when={updating()}>
          <Hint text={"更新「" + s().name + "」至 " + updateTarget()?.version + "，保留本地策略和已有凭据。"} />
          <If when={updateTarget()?.plan}>
            {(plan) => <Plan plan={plan()} />}
          </If>
          <Confirm action="更新" pending={pending()} disabled={isReadOnly()}
            onConfirm={confirmUpdateNow} onCancel={() => updateTarget.set(null)} />
        </If>
        <If when={removing()}>
          <Hint text={"从全局配置移除「" + s().name + "」？旧会话可能仍可调用此插件。"} warning />
          <Confirm action="卸载" pending={pending()} disabled={isReadOnly()}
            onConfirm={confirmUninstallNow} onCancel={() => uninstallTarget.set(null)} />
        </If>
      </View>
    );
  }

  function Installed() {
    return (
      <View style={{ gap: 10 }}>
        <If when={globalError()}>
          <Feedback text={globalError()} label="重试读取已安装插件" retry={() => void reloadGlobal()} />
        </If>
        <If when={globalData()}>
          {(g) => (
            <View style={{ gap: 10 }}>
              <If when={!g().writable}>
                <Hint text="全局配置由环境注入或文件不可写，当前只能查看。" warning />
              </If>
              <If when={!globalError() && g().servers.length === 0}>
                <EmptyPlugins icon="plug" title="还没有安装插件" action="浏览插件市场"
                  detail="通过 MCP，让聊天可以调用第三方工具与服务。" onPress={() => chooseTab("market")} />
              </If>
              <Each of={g().servers} key={(s) => s.name}>
                {(s) => <InstalledItem server={s()} />}
              </Each>
            </View>
          )}
        </If>
        <If when={globalData()?.servers.length || miniMode() === "external"}><Hint text={scope()} /></If>
      </View>
    );
  }

  function Detail(p: { item: McpMarketDetail }) {
    const d = () => p.item;
    return (
      <View style={{ gap: 12 }}>
        <View style={{ gap: 5 }}>
          <Text style={{ fontSize: 18, lineHeight: 25, fontWeight: 500, color: token("foreground"), userSelect: "text" }}>
            {d().title || d().name}
          </Text>
          <If when={d().title && d().title !== d().name}><Hint text={d().name} /></If>
          <If when={d().description && !confirmInstall()}><Hint text={d().description} /></If>
        </View>
        <View style={{ gap: 5 }}>
          <Info label="插件版本" value={d().version + " · " + marketStatusLabel(d().status)} />
          <Info label="市场来源" value={marketSourceLabel(d().sourceAlias, d().source)} />
          <Info label="安装状态" value={installed(d().name)} />
        </View>
        <If when={detailPlan(d().install)}>
          {(plan) => <Plan plan={plan()} warnings={d().install.warnings} />}
        </If>
        <If when={!d().install.allowed}>
          <Hint text={"该服务当前不可安装。" + (d().install.reason || "未提供支持的安装方式。")} warning />
        </If>
        <If when={d().install.allowed && d().install.reason}><Hint text={d().install.reason || ""} warning /></If>
        <If when={d().install.allowed && (!globalData() || !!globalError())}>
          <Hint text={globalLoading() ? "正在读取全局配置…" : "请先在「已安装」中重新读取全局配置。"} />
        </If>
        <If when={d().install.allowed && globalData()?.writable === false}>
          <Hint text="全局配置由环境注入或文件不可写，不能安装 MCP 服务。" warning />
        </If>
        <If when={d().install.allowed && !isReadOnly()}>
          <If when={!confirmInstall()} else={
            <View style={{ gap: 10 }}>
              <Info label="本机名称" value={installName().trim()} />
              <Hint text={scope(true)} />
              <Confirm action="安装" pending={pending()} disabled={isReadOnly()} onConfirm={performInstall}
                onCancel={() => { confirmInstall.set(false); writeState.set(undefined); }} />
            </View>
          }>
            <View style={{ gap: 8 }}>
              <Text style={{ color: token("foreground"), fontSize: 14 }}>本机名称</Text>
              <Input accessibilityLabel="本机名称" value={installName()} autoCorrect={false}
                placeholder={d().install.suggestedName}
                onChange={(value) => { installName.set(value); installAttempted.set(false); }}
                onSubmit={beginInstall} />
              <If when={installAttempted() && !installNameValid()} else={
                <Hint text="仅限字母、数字、下划线和连字符，最多 4096 个字符。" />
              }>
                <Feedback text={installNameError()} />
              </If>
              <Button label="安装" icon="download" iconSize={16} variant="primary" paddingX={22}
                disabled={pending()} onPress={beginInstall} style={{ alignSelf: phone() ? "stretch" : "flex-end" }} />
            </View>
          </If>
        </If>
      </View>
    );
  }

  function MarketSearch() {
    return (
      <View style={{ ...row, gap: 8, width: roomy() ? 392 : "100%", paddingVertical: 10 }}>
        <View style={{
          ...row, flex: 1, borderWidth: 1, borderColor: token("input"), borderRadius: 12, gap: 5,
          paddingLeft: 12, backgroundColor: token("muted"),
        }}>
          <Icon name="search" tone="secondary" size={17} />
          <Input variant="inline" accessibilityLabel="搜索插件" placeholder="搜索插件名称或关键词" value={marketQuery()}
            onChange={marketQuery.set} autoCorrect={false} autoFocus={!phone()} submitBehavior="submit"
            onCompositionChange={(value) => { composing = value; }} onSubmit={submitMarketSearch}
            style={{ flex: 1, height: 44, placeholderColor: token("muted-foreground") }} />
          <If when={marketQuery()}>
            <IconButton accessibilityLabel="清空搜索" size={44} icon="x" iconSize={16} onPress={browse} />
          </If>
        </View>
        <Button accessibilityLabel="搜索插件市场" label="搜索" variant="primary" height={44} paddingX={phone() ? 14 : 20} onPress={submitMarketSearch} />
      </View>
    );
  }

  function Market() {
    return (
      <View style={{ gap: 10 }}>
        <View style={{ ...row, flexWrap: "wrap", gap: 10, marginBottom: phone() ? 4 : 10 }}>
          <If when={sourceOptions().length > 1}>
            <View style={{ ...row, gap: 7, flexWrap: "wrap", maxWidth: "100%" }}>
              <Each of={sourceOptions()} key={(item) => item.source}>
                {(item) => (
                  <Button accessibilityLabel={"切换市场来源 " + (item().sourceAlias ?? item().source)}
                    label={item().sourceAlias ?? item().source}
                    icon={selectedOption() === item().source ? "check" : "globe"} iconSize={15}
                    height={phone() ? 44 : 36} variant="outline" style={{ maxWidth: "100%" }}
                    selected={selectedOption() === item().source} onPress={() => selectMarketSource(item().source)} />
                )}
              </Each>
            </View>
          </If>
          <If when={selectedSource()}>
            <Text style={{ color: token("muted-foreground"), fontSize: 12, lineHeight: 18, userSelect: "text",
              flexShrink: 1, marginLeft: roomy() ? "auto" : 0, numberOfLines: 2 }}>
              {"市场来源 · " + selectedSource()}
            </Text>
          </If>
        </View>
        <If when={marketAppliedQuery() || marketError()}>
          <View style={{ ...row, gap: 8 }}>
            <Text style={{ flex: 1, color: token("secondary-foreground"), fontSize: 13, numberOfLines: 1 }}>
              {marketItems().length && marketAppliedQuery() ? "“" + marketAppliedQuery() + "” 的结果" : ""}
            </Text>
            <Button label="浏览全部" onPress={browse} height={phone() ? 44 : 36} variant="outline" />
          </View>
        </If>
        <If when={marketError()}>
          <Feedback text={marketError()} label={marketRetry()?.kind === "more" ? "重试加载更多" : "重试市场列表"}
            retry={marketRetry() ? () => { const retry = marketRetry(); if (retry) void requestMarket(retry); } : undefined} />
        </If>
        <If when={!marketLoading() && !marketError() && !marketItems().length}>
          <EmptyPlugins icon="search" title="没有找到插件"
            detail={marketAppliedQuery() ? "换个关键词，或浏览全部插件。" : "这个市场暂时没有可显示的插件。"} />
        </If>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14 }}>
          <Each of={marketItems()} key={(item, i) => item.name + "@" + item.version + ":" + i}>
            {(item) => <MarketItem item={item()} width={roomy() ? Math.floor((contentWidth() - 14) / 2) : undefined}
              installed={installed(item().name)} open={() => openMarketDetail(item())} />}
          </Each>
        </View>
        <If when={marketLoading()}>
          <Hint text={marketItems().length ? "正在加载更多…" : "正在读取插件市场…"} />
        </If>
        <If when={marketNext() && !marketError()}>
          <Button label="加载更多" icon="chevron-down" height={44} variant="outline" disabled={marketLoading()}
            onPress={loadMarketMore} />
        </If>
      </View>
    );
  }

  const inDetail = () => !!settings() || currentDetail();
  const backLabel = () => settings() ? "返回已安装" : currentDetail() ? "返回插件市场" : "返回工作区";
  function goBack() {
    if (settings()) exitSettings(false);
    else if (currentDetail()) closeMarketDetail();
    else returnToWorkspace();
  }
  return (
    <View testID="mcp-workspace" style={{ flex: 1, backgroundColor: token("background") }}>
      <View style={{ ...row, gap: 6, height: phone() ? 48 : 58, paddingHorizontal: phone() ? 8 : 20,
        borderBottomWidth: 1, borderColor: token("border") }}>
        <IconButton accessibilityLabel={backLabel()} tooltip={backLabel()} icon="chevron-left" iconSize={20}
          tone="default" size={phone() ? 44 : 36} disabled={pending() && inDetail()} onPress={goBack} />
        <Text role="header" style={{ color: token("foreground"), fontSize: 16, flex: 1 }}>
          {settings() ? "插件配置" : currentDetail() ? "插件详情" : "MCP 插件"}
        </Text>
        <If when={tab() === "installed" && !settings()}>
          <Text style={{ fontSize: 13, color: token("muted-foreground") }}>本机全局配置</Text>
          <IconButton accessibilityLabel="刷新已安装插件" icon="refresh-cw" tone="secondary" iconSize={16}
            tooltip="刷新已安装插件" size={phone() ? 44 : 36} disabled={pending() || globalLoading()}
            onPress={() => void reloadGlobal()} />
        </If>
      </View>
      <View style={{ flex: 1, paddingHorizontal: phone() ? 16 : 32, paddingTop: phone() ? 6 : 22 }}>
        <View onLayout={(event) => contentWidth.set(event.bounds.size.width)}
          style={{ flex: 1, alignSelf: "center", width: "100%", maxWidth: inDetail() ? 760 : 980 }}>
          <If when={!inDetail()}>
            <View style={{ gap: 6, flexDirection: roomy() ? "row" : "column", justifyContent: "space-between",
              alignItems: roomy() ? "center" : "stretch", borderBottomWidth: 1, borderColor: token("border") }}>
              <View style={{ ...row, gap: 12, height: roomy() ? 66 : 48 }}>
                <Tab label="已安装" count={globalData()?.servers.length} selected={tab() === "installed"}
                  disabled={pending()} on={() => chooseTab("installed")} />
                <Tab label="插件市场" selected={tab() === "market"} disabled={pending()} on={() => chooseTab("market")} />
              </View>
              <If when={showMarket()}><MarketSearch /></If>
            </View>
          </If>
          <If when={writeState()}>{(state) => <Receipt state={state()} />}</If>
          <Scroll
            ref={(r) => { scroller = r; }}
            onScroll={(e) => { scrollPos = e.offset.y; }}
            style={{ flex: 1 }}
            contentStyle={{ paddingBottom: 32, paddingTop: phone() ? 14 : 22 }}
          >
            <If when={settings()}>
              {(server) => (
                <McpSettings server={server()} writable={!isReadOnly()}
                  onSaving={(v: boolean) => savingPolicy.set(v)} onClose={() => exitSettings(false)} onSaved={() => exitSettings(true)} />
              )}
            </If>
            <If when={tab() === "installed" && !settings()}><Installed /></If>
            <If when={showMarket()}><Market /></If>
            <If when={currentDetail()}>
              <View>
                <If when={marketDetailLoading()}><Hint text="正在读取插件详情…" /></If>
                <If when={marketDetailError()}>
                  <Feedback text={marketDetailError()} label="重试插件详情"
                    retry={() => { const target = marketDetailTarget(); if (target) void fetchMarketDetail(target); }} />
                </If>
                <If when={marketDetailData()}>{(d) => <Detail item={d()} />}</If>
              </View>
            </If>
          </Scroll>
        </View>
      </View>
    </View>
  );
}
