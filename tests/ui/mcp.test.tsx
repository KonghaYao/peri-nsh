import { expect, test, type App, type OpenOptions, type StubRequest, type StubResponse } from "nsh/test";
import { endpoint, network, openWeb, payload, sent, workspaceKey, workspaceServer, type Fixtures } from "./helpers";

const route = "POST " + endpoint;
type Handler = (body: Record<string, unknown>) => StubResponse;

function routeMcp(
  extra: Fixtures,
  global: StubResponse | Handler,
  session?: StubResponse | Handler,
): Fixtures {
  return {
    [route + "mcp"]: (request: StubRequest) => {
      const body = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
      if (body.sessionId) {
        if (!session) {
          return { body: { logicalId: "logical-1", initPhase: "ready", servers: [], truncated: false } };
        }
        return typeof session === "function" ? session(body) : session;
      }
      return typeof global === "function" ? global(body) : global;
    },
    ...extra,
  };
}

async function waitContains(a: App, text: string) {
  await a.waitUntil(() => a.texts().join(" ").includes(text), { timeout: 3000 });
}

async function openPanel(fixtures: Fixtures, options: OpenOptions = {}) {
  const a = await openWeb({ ...options, network: network(fixtures) });
  await a.press("MCP 管理");
  await a.waitFor("已保存到此 Mini");
  return a;
}

async function openSessionPanel(
  fixtures: Fixtures,
  title: string,
  marker: string,
  options: OpenOptions = {},
) {
  const a = await openWeb({ ...options, network: network(fixtures) });
  await a.press("打开 " + title);
  await a.waitFor(marker);
  await a.press("MCP 管理");
  await a.waitFor("已保存到此 Mini");
  return a;
}

const marketSource = "https://mcp-market.netlify.app";
const registry = (name: string, version: string) => ({
  source: marketSource,
  sourceAlias: "peri-market",
  name,
  version,
});

test("无会话可从 Sidebar、More 与 /mcp 打开 MCP 管理，默认 Installed 且不预取 Market/Doctor", async () => {
  const fixtures = routeMcp({}, {
    body: {
      writable: true,
      servers: [{ name: "docs", transport: "http", disabled: false, canUninstall: false }],
    },
  });
  const a = await openPanel(fixtures);
  expect(a.shows("Installed")).toBe(true);
  expect(a.shows("已保存到此 Mini")).toBe(true);
  expect(a.shows("当前会话")).toBe(true);
  expect(a.texts().join(" ")).toContain("未选择会话");
  expect(a.shows("docs")).toBe(true);
  expect(payload(a, "mcp")).toEqual({});
  expect(sent(a, "mcp/market/list")).toHaveLength(0);
  expect(sent(a, "mcp/doctor")).toHaveLength(0);
  await a.keyboard.press("escape");
  expect(a.shows("Installed")).toBe(false);
  await a.press("更多");
  await a.press("text:MCP 管理");
  await a.waitFor("已保存到此 Mini");
  await a.keyboard.press("escape");
  await a.type("消息", "/mcp");
  await a.submit("消息");
  await a.waitFor("已保存到此 Mini");
  expect(a.value("消息")).toBe("");
  expect(a.shows("Installed")).toBe(true);
});

test("全局与当前会话独立加载，会话错误不伪装空列表且全局不受影响，支持重试与截断提示", async () => {
  let sessionCalls = 0;
  const fixtures = routeMcp(
    {},
    { body: { writable: true, servers: [{ name: "docs", transport: "http", disabled: false, canUninstall: false }] } },
    (body) => {
      if (body.serverName) return { body: { logicalId: "logical-1", initPhase: "ready", server: { name: "docs", status: "connected" } } };
      sessionCalls++;
      if (sessionCalls === 1) return { status: 409, body: { error: "SECRET_UPSTREAM", code: "mcp_session_not_live" } };
      if (sessionCalls === 2) return { status: 403, body: { error: "SECRET_UPSTREAM", code: "PERI_SCOPE" } };
      if (sessionCalls === 3) return { status: 403, body: { error: "SECRET_UPSTREAM", code: "mcp_session_unsupported" } };
      return {
        body: {
          logicalId: "logical-1",
          initPhase: "ready",
          truncated: true,
          servers: [{ name: "srv-a", status: "connected", transport: "http", version: "1.0.0", toolCount: 3 }],
        },
      };
    },
  );
  const a = await openSessionPanel(fixtures, "Peri登录对接问题", "继续任务吧");
  await a.waitFor("docs");
  await waitContains(a, "当前会话未在线或尚未启动");
  expect(a.shows("docs")).toBe(true);
  expect(a.texts().join(" ")).not.toContain("SECRET_UPSTREAM");
  expect(a.shows("当前会话没有 MCP 服务")).toBe(false);
  await a.press("重试读取当前会话");
  await waitContains(a, "当前会话不归属此工作区");
  await a.press("重试读取当前会话");
  await waitContains(a, "当前会话不支持 MCP 运行控制");
  expect(a.shows("当前会话没有 MCP 服务")).toBe(false);
  await a.press("重试读取当前会话");
  await a.waitFor("srv-a");
  expect(a.texts().join(" ")).toContain("已截断");
  expect(payload(a, "mcp")).toEqual({ sessionId: "example-2" });
  expect(sent(a, "mcp")).toHaveLength(5);
});

test("全局读取失败不影响当前会话，可分别重试且保留已有列表", async () => {
  let globalCalls = 0;
  const fixtures = routeMcp(
    {},
    () => {
      globalCalls++;
      return globalCalls === 1
        ? { status: 503, body: { error: "SECRET_GLOBAL", code: "mcp_config_unavailable" } }
        : { body: { writable: true, servers: [{ name: "docs", transport: "http", disabled: false, canUninstall: false }] } };
    },
    {
      body: {
        logicalId: "logical-1",
        initPhase: "ready",
        truncated: false,
        servers: [{ name: "srv-a", status: "connected", transport: "http", version: "2.0.0" }],
      },
    },
  );
  const a = await openSessionPanel(fixtures, "Peri登录对接问题", "继续任务吧");
  await a.waitFor("srv-a");
  await waitContains(a, "无法读取或写入此 Mini 的全局配置");
  expect(a.texts().join(" ")).not.toContain("SECRET_GLOBAL");
  expect(a.shows("srv-a")).toBe(true);
  await a.press("重试读取已保存");
  await a.waitFor("docs");
  expect(sent(a, "mcp")).toHaveLength(3);
});

test("会话详情支持工具资源折叠，按白名单展示且不泄露额外字段，返回不重复请求", async () => {
  const leaks = ["LEAK_GLOBAL", "LEAK_DETAIL", "LEAK_TOOL", "BEARER_LEAK", "ENV_LEAK", "CRED_LEAK", "RAW_LEAK"];
  const fixtures = routeMcp(
    {},
    {
      body: {
        writable: true,
        servers: [{
          name: "docs",
          transport: "http",
          disabled: false,
          canUninstall: false,
          headers: { Authorization: "BEARER_LEAK" },
          env: { TOKEN: "ENV_LEAK" },
          credentials: "CRED_LEAK",
          raw: "LEAK_GLOBAL",
        }],
      },
    },
    (body) => {
      if (body.serverName === "docs") {
        return {
          body: {
            logicalId: "logical-1",
            initPhase: "ready",
            server: {
              name: "docs",
              status: "connected",
              transport: "http",
              version: "1.0.0",
              toolCount: 1,
              resourceCount: 1,
              protocolVersion: "2025-03-26",
              connectedAt: "2026-01-01T00:00:00Z",
              cached: true,
              endpoint: "https://example.com/mcp",
              tools: [{ name: "search", description: "搜索文档", secret: "LEAK_TOOL" }],
              resources: [{ name: "guide", description: "使用指南", raw: "RAW_LEAK" }],
              toolsTruncated: true,
              resourcesTruncated: true,
              headers: { Authorization: "BEARER_LEAK" },
              env: { TOKEN: "ENV_LEAK" },
              credentials: "CRED_LEAK",
              raw: "LEAK_DETAIL",
            },
          },
        };
      }
      return {
        body: {
          logicalId: "logical-1",
          initPhase: "ready",
          truncated: false,
          servers: [{ name: "docs", status: "connected", transport: "http", version: "1.0.0", toolCount: 1, resourceCount: 1 }],
        },
      };
    },
  );
  const a = await openSessionPanel(fixtures, "Peri登录对接问题", "继续任务吧");
  await a.waitFor("docs");
  const beforeList = sent(a, "mcp").length;
  await a.press("docs");
  await a.waitFor("协议版本");
  expect(payload(a, "mcp")).toEqual({ sessionId: "example-2", serverName: "docs" });
  const detailText = a.texts().join(" ");
  expect(detailText).toContain("2025-03-26");
  expect(detailText).toContain("https://example.com/mcp");
  expect(detailText).toContain("已缓存");
  expect(detailText).toContain("1");
  expect(a.shows("工具 (1) · 已截断")).toBe(true);
  expect(a.shows("资源 (1) · 已截断")).toBe(true);
  expect(a.shows("搜索文档")).toBe(false);
  await a.press("工具");
  await a.waitFor("搜索文档");
  expect(a.shows("search")).toBe(true);
  await a.press("工具");
  expect(a.shows("搜索文档")).toBe(false);
  await a.press("资源");
  await a.waitFor("使用指南");
  await a.press("资源");
  expect(a.shows("使用指南")).toBe(false);
  const allText = a.texts().join(" ");
  for (const leak of leaks) expect(allText).not.toContain(leak);
  await a.press("返回会话列表");
  await a.waitFor("docs");
  expect(a.shows("协议版本")).toBe(false);
  expect(sent(a, "mcp").length).toBe(beforeList + 1);
});

test("Market 进入才联网，支持来源别名、短搜索 400 重试、搜索重置、分页追加与失败重试、详情精确版本和返回保留", async () => {
  let shortCalls = 0;
  let moreCalls = 0;
  let detailCalls = 0;
  let listCalls = 0;
  const list = (body: Record<string, unknown>) => {
    listCalls++;
    if (body.q === "ab") {
      shortCalls++;
      return shortCalls === 1
        ? { status: 400, body: { error: "SECRET_SEARCH", code: "invalid_input" } }
        : {
          body: {
            source: marketSource,
            sourceAlias: "peri-market",
            items: [{ name: "ab-item", version: "0.1.0", title: "AB 服务", description: "短搜索成功", status: "active" }],
          },
        };
    }
    if (body.q === "docs" && body.cursor === "next-1") {
      moreCalls++;
      return moreCalls === 1
        ? { status: 503, body: { error: "SECRET_MORE", code: "mcp_market_unavailable" } }
        : {
          body: {
            source: marketSource,
            sourceAlias: "peri-market",
            items: [{ name: "docs-extra", version: "2.0.0", description: "第二页", status: "active" }],
          },
        };
    }
    if (body.q === "docs") {
      return {
        body: {
          source: marketSource,
          sourceAlias: "peri-market",
          items: [{ name: "docs", version: "1.2.3", title: "Docs 文档", description: "搜索结果", status: "active" }],
          nextCursor: "next-1",
        },
      };
    }
    return {
      body: {
        source: marketSource,
        sourceAlias: "peri-market",
        items: [
          { name: "docs", version: "1.2.3", title: "Docs 文档", description: "浏览项", status: "active" },
          { name: "old", version: "0.9.0", description: "已弃用项", status: "deprecated" },
        ],
        nextCursor: "cursor-1",
      },
    };
  };
  const detail = (body: Record<string, unknown>) => {
    detailCalls++;
    if (detailCalls === 1) return { status: 503, body: { error: "SECRET_DETAIL", code: "mcp_market_unavailable" } };
    return {
      body: {
        source: marketSource,
        sourceAlias: "peri-market",
        name: body.name,
        version: body.version,
        title: "Docs 文档",
        description: "Market 详情",
        status: "active",
        install: {
          allowed: true,
          suggestedName: "docs",
          transport: "http",
          targetDisplay: "https://example.com/mcp",
          planTag: "plan-1",
          kind: "http",
          warnings: ["只读提示"],
          plan: {
            kind: "http",
            transport: "http",
            targetDisplay: "https://example.com/mcp",
            registryType: "http",
            registryBaseUrl: marketSource,
            identifier: "docs",
            version: "1.2.3",
            runtimeHint: "remote",
            warnings: ["只读提示"],
          },
        },
        headers: { Authorization: "BEARER_LEAK" },
        env: { TOKEN: "ENV_LEAK" },
        credentials: "CRED_LEAK",
        raw: "RAW_LEAK",
      },
    };
  };
  const fixtures = routeMcp(
    {
      [route + "mcp/market/list"]: (request: StubRequest) => list(JSON.parse(request.body ?? "{}")),
      [route + "mcp/market/detail"]: (request: StubRequest) => detail(JSON.parse(request.body ?? "{}")),
    },
    {
      body: {
        writable: true,
        servers: [{
          name: "docs-local",
          transport: "http",
          disabled: false,
          canUninstall: false,
          registry: registry("docs", "1.2.0"),
        }],
      },
    },
  );
  const a = await openPanel(fixtures);
  expect(sent(a, "mcp/market/list")).toHaveLength(0);
  await a.press("Market");
  await a.waitFor("浏览项");
  expect(sent(a, "mcp/market/list")).toHaveLength(1);
  expect(payload(a, "mcp/market/list")).toEqual({});
  expect(a.texts().join(" ")).toContain("peri-market（" + marketSource + "）");
  expect(a.texts().join(" ")).toContain("已安装 · 版本 1.2.0 · 本机名 docs-local");
  expect(a.texts().join(" ")).toContain("deprecated（已弃用）");
  expect(a.texts().join(" ")).not.toContain("modelcontextprotocol.io");

  await a.type("搜索 Market", "ab");
  await a.press("搜索");
  await waitContains(a, "非空搜索至少需要 3 个字符");
  expect(payload(a, "mcp/market/list")).toEqual({ q: "ab" });
  expect(a.shows("Docs 文档")).toBe(true);
  expect(a.texts().join(" ")).not.toContain("SECRET_SEARCH");
  await a.press("重试 Market 列表");
  await a.waitFor("AB 服务");
  expect(payload(a, "mcp/market/list")).toEqual({ q: "ab" });
  expect(a.shows("Docs 文档")).toBe(false);

  await a.clear("搜索 Market");
  await a.type("搜索 Market", "docs");
  await a.press("搜索");
  await a.waitFor("搜索结果");
  expect(payload(a, "mcp/market/list")).toEqual({ q: "docs" });
  expect(a.shows("AB 服务")).toBe(false);

  const listBeforeMore = sent(a, "mcp/market/list").length;
  await a.press("加载更多");
  await waitContains(a, "Market 暂时不可用");
  expect(payload(a, "mcp/market/list")).toEqual({ q: "docs", cursor: "next-1" });
  expect(a.shows("Docs 文档")).toBe(true);
  expect(a.texts().join(" ")).not.toContain("SECRET_MORE");
  await a.press("重试加载更多");
  await a.waitFor("第二页");
  expect(sent(a, "mcp/market/list").length).toBe(listBeforeMore + 2);
  expect(a.shows("Docs 文档")).toBe(true);
  expect(payload(a, "mcp/market/list")).toEqual({ q: "docs", cursor: "next-1" });

  await a.press("Docs 文档");
  await waitContains(a, "Market 暂时不可用");
  expect(payload(a, "mcp/market/detail")).toEqual({ name: "docs", version: "1.2.3" });
  expect(a.texts().join(" ")).not.toContain("SECRET_DETAIL");
  await a.press("重试 Market 详情");
  await a.waitFor("text:runtimeHint：remote");
  expect(a.texts().join(" ")).toContain("版本");
  expect(a.texts().join(" ")).toContain("https://example.com/mcp");
  expect(a.texts().join(" ")).toContain("runtimeHint：remote");
  expect(a.texts().join(" ")).toContain("只读提示");
  expect(a.texts().join(" ")).toContain("nsh 不会执行命令或 npm");
  expect(a.texts().join(" ")).toContain("不会写入 headers/env/凭据");
  const detailText = a.texts().join(" ");
  for (const leak of ["BEARER_LEAK", "ENV_LEAK", "CRED_LEAK", "RAW_LEAK"]) {
    expect(detailText).not.toContain(leak);
  }
  const listBeforeBack = sent(a, "mcp/market/list").length;
  const detailBeforeBack = sent(a, "mcp/market/detail").length;
  await a.press("返回 Market 列表");
  await a.waitFor("搜索结果");
  expect(a.value("搜索 Market")).toBe("docs");
  expect(a.shows("Docs 文档")).toBe(true);
  expect(a.shows("第二页")).toBe(true);
  expect(sent(a, "mcp/market/list").length).toBe(listBeforeBack);
  expect(sent(a, "mcp/market/detail").length).toBe(detailBeforeBack);
  expect(listCalls).toBeGreaterThan(0);
});

function installFixtures(
  install: Fixtures[string],
  opts: { writable?: boolean; detail?: Record<string, unknown>; listItems?: object[] } = {},
) {
  const detail = opts.detail ?? {
    source: marketSource,
    sourceAlias: "peri-market",
    name: "docs",
    version: "1.2.3",
    title: "Docs 文档",
    description: "文档服务",
    status: "active",
    install: {
      allowed: true,
      suggestedName: "docs-local",
      transport: "http",
      targetDisplay: "https://example.com/mcp",
      planTag: "plan-1",
      kind: "http",
      plan: {
        kind: "http",
        transport: "http",
        targetDisplay: "https://example.com/mcp",
        registryType: "http",
        registryBaseUrl: marketSource,
        identifier: "docs",
        version: "1.2.3",
        runtimeHint: "remote",
      },
    },
  };
  return routeMcp(
    {
      [route + "mcp/market/list"]: {
        body: {
          source: marketSource,
          sourceAlias: "peri-market",
          items: opts.listItems ?? [
            { name: "docs", version: "1.2.3", title: "Docs 文档", description: "文档服务", status: "active" },
          ],
        },
      },
      [route + "mcp/market/detail"]: { body: detail },
      [route + "mcp/install"]: install,
    },
    { body: { writable: opts.writable ?? true, servers: [] } },
  );
}
async function openInstallConfirm(fixtures: Fixtures, options: OpenOptions = {}) {
  const a = await openPanel(fixtures, options);
  await a.press("Market");
  await a.waitFor("Docs 文档");
  await a.press("Docs 文档");
  await a.waitFor("本机名称");
  await a.press("安装");
  await a.waitFor("确认安装");
  return a;
}

test("只读配置禁用安装与卸载并显示说明，非受管项说明原因", async () => {
  const fixtures = installFixtures(
    { body: { config: "committed", outcome: "installed", name: "docs", appliesTo: "new_host_assemblies", runtime: { status: "applied" } } },
    { writable: false },
  );
  // 覆盖全局服务器，使其包含可卸载与不可卸载条目。
  const merged = routeMcp(
    {
      [route + "mcp/market/list"]: fixtures[route + "mcp/market/list"],
      [route + "mcp/market/detail"]: fixtures[route + "mcp/market/detail"],
      [route + "mcp/install"]: fixtures[route + "mcp/install"],
    },
    {
      body: {
        writable: false,
        servers: [
          {
            name: "docs",
            transport: "http",
            disabled: false,
            canUninstall: true,
            entryTag: "tag-1",
            registry: registry("docs", "1.0.0"),
          },
          { name: "manual", transport: "stdio", disabled: true, canUninstall: false },
        ],
      },
    },
  );
  const a = await openPanel(merged);
  await a.waitFor("docs");
  await waitContains(a, "全局配置为只读");
  await waitContains(a, "手工配置或内置服务不能在此卸载");
  expect(a.enabled("label:卸载 docs")).toBe(false);
  expect(a.shows("label:卸载 manual")).toBe(false);
  await a.press("Market");
  await a.waitFor("Docs 文档");
  await a.press("Docs 文档");
  await waitContains(a, "此 Mini 的全局配置为只读，不能安装 MCP 服务");
  expect(a.enabled("安装")).toBe(false);
  expect(sent(a, "mcp/install")).toHaveLength(0);
});

test("卸载需要确认并展示全局影响，收据与重复卸载提示无需重复更改，写后重读全局", async () => {
  let uninstallCalls = 0;
  const fixtures = routeMcp(
    {
      [route + "mcp/uninstall"]: () => {
        uninstallCalls++;
        return uninstallCalls === 1
          ? {
            body: {
              config: "committed",
              outcome: "removed",
              name: "docs",
              appliesTo: "new_host_assemblies",
              runtime: { status: "skipped", reason: "no_live_session" },
            },
          }
          : {
            body: {
              config: "unchanged",
              outcome: "already_absent",
              name: "docs",
              appliesTo: "new_host_assemblies",
              runtime: { status: "skipped", reason: "no_live_session" },
            },
          };
      },
    },
    {
      body: {
        writable: true,
        servers: [{
          name: "docs",
          transport: "http",
          disabled: false,
          canUninstall: true,
          entryTag: "tag-1",
          registry: registry("docs", "1.0.0"),
        }],
      },
    },
  );
  const a = await openPanel(fixtures);
  await a.waitFor("docs");
  const mcpBefore = sent(a, "mcp").length;
  await a.press("label:卸载 docs");
  await waitContains(a, "已打开的会话不保证立即变化");
  await waitContains(a, "不会自动重启");
  await waitContains(a, "不会向其他会话扇出");
  await waitContains(a, "无需凭据的公网 HTTPS Streamable HTTP 或 npm/stdio");
  expect(a.shows("确认卸载")).toBe(true);
  await a.press("确认卸载");
  await a.waitFor("已保存");
  await waitContains(a, "当前会话未应用此变更");
  await waitContains(a, "no_live_session");
  expect(payload(a, "mcp/uninstall")).toEqual({ localName: "docs", entryTag: "tag-1" });
  expect(sent(a, "mcp/uninstall")).toHaveLength(1);
  expect(sent(a, "mcp").length).toBe(mcpBefore + 1);
  await a.press("label:卸载 docs");
  await a.press("确认卸载");
  await waitContains(a, "无需重复更改");
  expect(payload(a, "mcp/uninstall")).toEqual({ localName: "docs", entryTag: "tag-1" });
  expect(sent(a, "mcp/uninstall")).toHaveLength(2);
});

test("超长合法本机名称（含建议名）可安装并原样提交，保留名被拒绝", async () => {
  const longName = "n".repeat(120);
  const fixtures = installFixtures({
    body: {
      config: "committed",
      outcome: "installed",
      name: longName,
      appliesTo: "new_host_assemblies",
      runtime: { status: "skipped", reason: "no selected session" },
    },
  }, {
    detail: {
      source: marketSource,
      sourceAlias: "peri-market",
      name: "docs",
      version: "1.2.3",
      title: "Docs 文档",
      description: "文档服务",
      status: "active",
      install: {
        allowed: true,
        suggestedName: longName,
        transport: "http",
        targetDisplay: "https://example.com/mcp",
        planTag: "plan-1",
        kind: "http",
      },
    },
  });
  const a = await openPanel(fixtures);
  await a.press("Market");
  await a.waitFor("Docs 文档");
  await a.press("Docs 文档");
  await a.waitFor("本机名称");
  expect(a.value("本机名称")).toBe(longName);
  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await a.waitFor("已保存");
  expect(payload(a, "mcp/install").localName).toBe(longName);
  expect(sent(a, "mcp/install")).toHaveLength(1);
});

test("installMethodChanged 时隐藏更新按钮并给出原因", async () => {
  const fixtures = routeMcp(
    {
      [route + "mcp/check"]: {
        body: {
          observedAt: "t",
          items: [{
            localName: "docs",
            registry: registry("docs", "1.0.0"),
            status: "update_available",
            latestVersion: "2.0.0",
            planTag: "update-plan-1",
            installMethodChanged: true,
            plan: {
              kind: "http",
              transport: "streamable-http",
              identifier: "https://example.com/mcp",
              version: "2.0.0",
              targetDisplay: "https://example.com/mcp",
              warnings: [],
            },
          }],
        },
      },
      [route + "mcp/update"]: {
        body: {
          config: "committed",
          outcome: "updated",
          name: "docs",
          appliesTo: "new_host_assemblies",
          runtime: { status: "skipped" },
        },
      },
    },
    {
      body: {
        writable: true,
        servers: [{
          name: "docs",
          transport: "stdio",
          disabled: false,
          canUninstall: true,
          entryTag: "tag-docs",
          registry: registry("docs", "1.0.0"),
        }],
      },
    },
  );
  const a = await openPanel(fixtures);
  await a.waitFor("docs");
  await a.press("检查更新 docs");
  await waitContains(a, "安装方式已变化，需先卸载后重新安装");
  await waitContains(a, "已禁用直接更新");
  expect(a.shows("更新 docs")).toBe(false);
  expect(a.texts().join(" ")).toContain("已禁用直接更新");
  expect(sent(a, "mcp/update")).toHaveLength(0);
});

test("Market 分页游标 invalid_input 使用游标提示，不误导为短搜索", async () => {
  let moreCalls = 0;
  const fixtures = routeMcp(
    {
      [route + "mcp/market/list"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as { cursor?: string };
        if (body.cursor) {
          moreCalls++;
          return { status: 400, body: { error: "CURSOR_SECRET", code: "invalid_input" } };
        }
        return {
          body: {
            source: marketSource,
            sourceAlias: "peri-market",
            items: [{ name: "docs", version: "1.0.0", title: "Docs 文档", description: "分页测试", status: "active" }],
            nextCursor: "bad-cursor",
          },
        };
      },
    },
    { body: { writable: true, servers: [] } },
  );
  const a = await openPanel(fixtures);
  await a.press("Market");
  await a.waitFor("Docs 文档");
  await a.press("加载更多");
  await waitContains(a, "分页游标无效或已过期");
  expect(a.shows("非空搜索至少需要 3 个字符，请调整关键词后重试。")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("CURSOR_SECRET");
  expect(moreCalls).toBe(1);
  expect(payload(a, "mcp/market/list")).toEqual({ cursor: "bad-cursor" });
});

test("安装本机名称校验、确认步骤、提交中防重复、已保存与写后重读全局和选中的会话", async () => {
  let installs = 0;
  const fixtures = installFixtures(
    () => {
      installs++;
      return {
        delay: 300,
        body: {
          config: "committed",
          outcome: "installed",
          name: "docs-local",
          appliesTo: "new_host_assemblies",
          runtime: { status: "applied", result: "connected" },
        },
      };
    },
  );
  const a = await openSessionPanel(fixtures, "Peri登录对接问题", "继续任务吧");
  await a.press("Market");
  await a.waitFor("Docs 文档");
  await a.press("Docs 文档");
  await a.waitFor("本机名称");
  expect(a.value("本机名称")).toBe("docs-local");
  await a.clear("本机名称");
  await a.press("安装");
  await waitContains(a, "本机名称需为字母、数字、下划线或连字符，且不能为空");
  await a.type("本机名称", "bad name!");
  await a.press("安装");
  await waitContains(a, "本机名称需为字母、数字、下划线或连字符，且不能为空");
  await a.clear("本机名称");
  await a.type("本机名称", "PERI");
  await a.press("安装");
  await waitContains(a, "本机名称不能使用 Peri 保留名");
  expect(sent(a, "mcp/install")).toHaveLength(0);
  await a.clear("本机名称");
  await a.type("本机名称", "docs-local");
  await a.press("安装");
  await a.waitFor("确认安装");
  const confirmText = a.texts().join(" ");
  expect(confirmText).toContain("全局配置");
  expect(confirmText).toContain("不会自动重启");
  expect(confirmText).toContain("不会写入");
  expect(confirmText).toContain("nsh 不会执行命令或 npm");
  expect(sent(a, "mcp/install")).toHaveLength(0);
  const mcpBefore = sent(a, "mcp").length;
  await a.press("确认安装");
  await a.waitFor("提交中");
  expect(a.enabled("label:提交中")).toBe(false);
  expect(sent(a, "mcp/install")).toHaveLength(1);
  await a.wait(100);
  expect(sent(a, "mcp/install")).toHaveLength(1);
  await waitContains(a, "当前会话已连接");
  await a.waitFor("已保存");
  expect(payload(a, "mcp/install")).toEqual({
    name: "docs",
    version: "1.2.3",
    localName: "docs-local",
    planTag: "plan-1",
    sessionId: "example-2",
  });
  const after = sent(a, "mcp").slice(mcpBefore).map((r) => JSON.parse(r.body ?? "{}"));
  expect(after).toEqual([{}, { sessionId: "example-2" }]);
  await a.wait(500);
  expect(sent(a, "mcp").slice(mcpBefore)).toHaveLength(2);
  expect(installs).toBe(1);
});

test("安装收据处理部分失败、跳过、待应用、幂等与提交未确认（504/网络/超时）", async () => {
  let calls = 0;
  const responses: StubResponse[] = [
    {
      body: {
        config: "committed",
        outcome: "installed",
        name: "docs-local",
        appliesTo: "new_host_assemblies",
        runtime: { status: "failed", reason: "policy denied" },
      },
    },
    {
      body: {
        config: "committed",
        outcome: "installed",
        name: "docs-local",
        appliesTo: "new_host_assemblies",
        runtime: { status: "skipped", reason: "session_busy" },
      },
    },
    {
      body: {
        config: "committed",
        outcome: "installed",
        name: "docs-local",
        appliesTo: "new_host_assemblies",
        runtime: { status: "pending", reason: "applying" },
      },
    },
    {
      body: {
        config: "unchanged",
        outcome: "already_installed",
        name: "docs-local",
        appliesTo: "new_host_assemblies",
        runtime: { status: "applied", result: "connected" },
      },
    },
    { status: 504, body: { error: "UPSTREAM_SECRET", code: "mcp_write_outcome_unknown" } },
    { error: "socket reset by peer" },
  ];
  const fixtures = installFixtures(() => responses[calls++]);
  const a = await openInstallConfirm(fixtures);
  // 部分失败
  await a.press("确认安装");
  await a.waitFor("部分失败");
  await waitContains(a, "全局配置已保存");
  await waitContains(a, "policy denied");
  await waitContains(a, "不会自动回滚");
  // skipped
  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await waitContains(a, "当前会话未应用此变更");
  await waitContains(a, "session_busy");
  await a.waitFor("已保存");
  // pending
  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await waitContains(a, "当前会话仍在应用（待生效）");
  await waitContains(a, "applying");
  // already_installed
  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await waitContains(a, "无需重复更改");
  await waitContains(a, "当前会话已连接");
  // 504 unknown
  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await a.waitFor("提交未确认");
  await waitContains(a, "不要直接重复提交");
  await waitContains(a, "先刷新并核对配置");
  expect(a.texts().join(" ")).not.toContain("UPSTREAM_SECRET");
  // network error unknown
  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await waitContains(a, "请求超时或网络异常");
  expect(a.texts().join(" ")).not.toContain("socket reset");
  expect(sent(a, "mcp/install")).toHaveLength(6);
  expect(sent(a, "mcp").length).toBeGreaterThanOrEqual(7);
});

test("安装写请求超时显示提交未确认，不自动重试", async () => {
  const fixtures = installFixtures({
    delay: 31000,
    body: {
      config: "committed",
      outcome: "installed",
      name: "docs-local",
      appliesTo: "new_host_assemblies",
      runtime: { status: "applied" },
    },
  });
  const a = await openInstallConfirm(fixtures);
  await a.press("确认安装");
  await a.waitFor("提交中");
  await a.wait(31050);
  await a.waitFor("提交未确认");
  await waitContains(a, "请求超时或网络异常");
  expect(sent(a, "mcp/install")).toHaveLength(1);
  await a.wait(500);
  expect(sent(a, "mcp/install")).toHaveLength(1);
});

test("写入失败显示中文安全消息且可重试，不泄露上游正文", async () => {
  let calls = 0;
  const responses: StubResponse[] = [
    { status: 409, body: { error: "WRITE_SECRET", code: "mcp_config_conflict" } },
    { status: 403, body: { error: "WRITE_SECRET", code: "mcp_config_read_only" } },
    { status: 422, body: { error: "WRITE_SECRET", code: "mcp_not_installable" } },
    { status: 429, body: { error: "WRITE_SECRET", code: "mcp_market_rate_limited", retryAfter: 9 } },
    {
      body: {
        config: "committed",
        outcome: "installed",
        name: "docs-local",
        appliesTo: "new_host_assemblies",
        runtime: { status: "applied", result: "connected" },
      },
    },
  ];
  const fixtures = installFixtures(() => responses[calls++]);
  const a = await openInstallConfirm(fixtures);
  await a.press("确认安装");
  await waitContains(a, "配置在确认后发生变化");
  await a.press("确认安装");
  await waitContains(a, "全局配置为只读");
  await a.press("确认安装");
  await waitContains(a, "该服务当前不可安装");
  await a.press("确认安装");
  await waitContains(a, "请在 9 秒后重试");
  expect(a.texts().join(" ")).not.toContain("WRITE_SECRET");
  await a.press("确认安装");
  await waitContains(a, "当前会话已连接");
  expect(sent(a, "mcp/install")).toHaveLength(5);
});

test("计划变化错误提示重新检查并关闭旧确认", async () => {
  const fixtures = installFixtures({
    status: 409,
    body: { error: "PLAN_SECRET", code: "mcp_plan_changed" },
  });
  const a = await openInstallConfirm(fixtures);
  await a.press("确认安装");
  await waitContains(a, "重新检查更新或详情后确认");
  expect(a.shows("确认安装")).toBe(false);
  expect(a.shows("本机名称")).toBe(true);
  expect(a.texts().join(" ")).not.toContain("PLAN_SECRET");
});

test("检查更新支持错误重试、最新/声明变化/可更新计划、更新确认与提交中及写后重读", async () => {
  let checkCalls = 0;
  let updateCalls = 0;
  const fixtures = routeMcp(
    {
      [route + "mcp/check"]: (request: StubRequest) => {
        checkCalls++;
        const body = JSON.parse(request.body ?? "{}") as { localName?: string };
        expect(body).toEqual({ localName: "docs" });
        if (checkCalls === 1) return { status: 503, body: { error: "CHECK_SECRET", code: "mcp_market_unavailable" } };
        if (checkCalls === 2) {
          return {
            body: {
              observedAt: "2026-01-01T00:00:00Z",
              items: [{
                localName: "docs",
                registry: registry("docs", "1.0.0"),
                status: "up_to_date",
                latestVersion: "1.0.0",
                installChanged: true,
                checkedAt: "2026-01-01T00:00:00Z",
              }],
            },
          };
        }
        if (checkCalls === 3) {
          return {
            body: {
              observedAt: "2026-01-01T00:00:00Z",
              items: [{
                localName: "docs",
                registry: registry("docs", "1.0.0"),
                status: "update_available",
                latestVersion: "2.0.0",
                planTag: "update-plan-1",
                plan: {
                  kind: "npm",
                  transport: "stdio",
                  targetDisplay: "npx @acme/docs-mcp@2.0.0",
                  registryType: "npm",
                  registryBaseUrl: "https://registry.npmjs.org/",
                  identifier: "@acme/docs-mcp",
                  version: "2.0.0",
                  runtimeHint: "npx",
                  warnings: ["npm 计划警告"],
                },
                checkedAt: "2026-01-01T00:00:00Z",
              }],
              headers: { Authorization: "CHECK_LEAK" },
            },
          };
        }
        if (checkCalls === 4) {
          return {
            body: {
              observedAt: "2026-01-01T00:00:00Z",
              items: [{
                localName: "docs",
                registry: registry("docs", "1.0.0"),
                status: "unavailable",
                reason: "Registry 暂不可达",
              }],
            },
          };
        }
        return {
          body: {
            observedAt: "2026-01-01T00:00:00Z",
            items: [{
              localName: "docs",
              registry: registry("docs", "1.0.0"),
              status: "up_to_date",
              latestVersion: "2.0.0",
            }],
          },
        };
      },
      [route + "mcp/update"]: (request: StubRequest) => {
        updateCalls++;
        expect(JSON.parse(request.body ?? "{}")).toEqual({
          localName: "docs",
          version: "2.0.0",
          planTag: "update-plan-1",
        });
        return {
          delay: 300,
          body: {
            config: "committed",
            outcome: "updated",
            name: "docs",
            fromVersion: "1.0.0",
            toVersion: "2.0.0",
            appliesTo: "new_host_assemblies",
            runtime: { status: "applied", result: "connected" },
          },
        };
      },
    },
    {
      body: {
        writable: true,
        servers: [
          {
            name: "docs",
            transport: "http",
            disabled: false,
            canUninstall: true,
            entryTag: "tag-docs",
            registry: registry("docs", "1.0.0"),
          },
          { name: "manual", transport: "stdio", disabled: false, canUninstall: false },
        ],
      },
    },
  );
  const a = await openPanel(fixtures);
  await a.waitFor("docs");
  expect(a.shows("label:检查更新 manual")).toBe(false);
  await a.press("检查更新 docs");
  await waitContains(a, "Market 暂时不可用");
  expect(a.texts().join(" ")).not.toContain("CHECK_SECRET");
  await a.press("重试检查更新 docs");
  await a.waitFor("已是最新版本 1.0.0");
  await waitContains(a, "同版本但安装声明已变化");
  expect(a.shows("更新 docs")).toBe(false);
  await a.press("检查更新 docs");
  await waitContains(a, "当前版本 1.0.0 → 最新版本 2.0.0");
  const checkText = a.texts().join(" ");
  expect(checkText).toContain("kind：npm");
  expect(checkText).toContain("identifier：@acme/docs-mcp");
  expect(checkText).toContain("warnings：npm 计划警告");
  expect(checkText).toContain("nsh 不会执行命令或 npm");
  expect(checkText).not.toContain("CHECK_LEAK");
  await a.press("更新 docs");
  await a.waitFor("确认更新");
  const updateConfirmText = a.texts().join(" ");
  expect(updateConfirmText).toContain("全局配置");
  expect(updateConfirmText).toContain("保留本地策略/配置由 Mini 合并");
  expect(updateConfirmText).toContain("nsh 只提交受控计划");
  expect(updateConfirmText).toContain("关闭面板不会撤回已提交的写入");
  const mcpBefore = sent(a, "mcp").length;
  await a.press("确认更新");
  await a.waitFor("提交中");
  expect(sent(a, "mcp/update")).toHaveLength(1);
  await waitContains(a, "全局配置已保存（1.0.0 → 2.0.0）");
  await a.waitFor("已保存");
  expect(sent(a, "mcp").length).toBe(mcpBefore + 1);
  expect(a.shows("当前版本 1.0.0 → 最新版本 2.0.0")).toBe(false);
  expect(updateCalls).toBe(1);
  await a.press("检查更新 docs");
  await waitContains(a, "Registry 暂不可达");
  await a.press("重试检查更新 docs");
  await a.waitFor("已是最新版本 2.0.0");
});

test("更新计划变化与安装方式变化给出明确提示，收据部分失败/无需重复更改/提交未确认", async () => {
  let checks = 0;
  let updates = 0;
  const checkBody = {
    body: {
      observedAt: "t",
      items: [{
        localName: "docs",
        registry: registry("docs", "1.0.0"),
        status: "update_available",
        latestVersion: "2.0.0",
        planTag: "update-plan-1",
        plan: { kind: "http", transport: "http", targetDisplay: "https://example.com/mcp" },
      }],
    },
  };
  const updateResponses: StubResponse[] = [
    { status: 409, body: { error: "UPDATE_SECRET", code: "mcp_plan_changed" } },
    { status: 409, body: { error: "UPDATE_SECRET", code: "mcp_install_method_changed" } },
    { status: 504, body: { error: "UPDATE_SECRET", code: "mcp_write_outcome_unknown" } },
    {
      body: {
        config: "committed",
        outcome: "updated",
        name: "docs",
        appliesTo: "new_host_assemblies",
        runtime: { status: "failed", reason: "apply failed" },
      },
    },
    {
      body: {
        config: "unchanged",
        outcome: "already_up_to_date",
        name: "docs",
        appliesTo: "new_host_assemblies",
        runtime: { status: "skipped" },
      },
    },
  ];
  const fixtures = routeMcp(
    {
      [route + "mcp/check"]: () => { checks++; return checkBody; },
      [route + "mcp/update"]: () => updateResponses[updates++],
    },
    {
      body: {
        writable: true,
        servers: [{
          name: "docs",
          transport: "http",
          disabled: false,
          canUninstall: true,
          entryTag: "tag-docs",
          registry: registry("docs", "1.0.0"),
        }],
      },
    },
  );
  const a = await openPanel(fixtures);
  await a.waitFor("docs");
  await a.press("检查更新 docs");
  await a.waitFor("更新 docs");
  await a.press("更新 docs");
  await a.waitFor("确认更新");
  await a.press("确认更新");
  await waitContains(a, "重新检查更新或详情后确认");
  expect(a.shows("确认更新")).toBe(false);
  await a.press("检查更新 docs");
  await a.waitFor("更新 docs");
  await a.press("更新 docs");
  await a.waitFor("确认更新");
  await a.press("确认更新");
  await waitContains(a, "先卸载后重新安装并确认");
  expect(a.shows("确认更新")).toBe(false);
  await a.press("检查更新 docs");
  await a.waitFor("更新 docs");
  await a.press("更新 docs");
  await a.waitFor("确认更新");
  await a.press("确认更新");
  await a.waitFor("提交未确认");
  await waitContains(a, "不要直接重复提交");
  expect(a.shows("确认更新")).toBe(false);
  expect(a.shows("更新 docs")).toBe(false);
  await a.press("检查更新 docs");
  await a.waitFor("更新 docs");
  await a.press("更新 docs");
  await a.waitFor("确认更新");
  await a.press("确认更新");
  await a.waitFor("部分失败");
  await waitContains(a, "apply failed");
  expect(a.texts().join(" ")).not.toContain("UPDATE_SECRET");
  await a.press("检查更新 docs");
  await a.waitFor("更新 docs");
  await a.press("更新 docs");
  await a.waitFor("确认更新");
  await a.press("确认更新");
  await waitContains(a, "无需重复更改");
  expect(updates).toBe(5);
  expect(checks).toBeGreaterThanOrEqual(5);
});

test("Doctor 进入才联网，展示静态诊断树、折叠、重试与深度诊断选择及竞态丢弃", async () => {
  let staticCalls = 0;
  let deepDocsCalls = 0;
  const deepHandler = (body: Record<string, unknown>): StubResponse => {
    if (body.localName === "other") {
      return {
        delay: 500,
        body: {
          mode: "deep",
          observedAt: "t",
          roots: [{ id: "probe", instance: "other", status: "pass", blocking: false, message: "旧的其他结果", observedAt: "t", mode: "deep" }],
        },
      };
    }
    deepDocsCalls++;
    if (deepDocsCalls === 1) {
      return { status: 503, body: { error: "DOCTOR_SECRET", code: "mcp_doctor_timeout" } };
    }
    return {
      body: {
        mode: "deep",
        observedAt: "t",
        roots: [{
          id: "probe",
          instance: "docs",
          status: "pass",
          blocking: false,
          message: deepDocsCalls === 2 ? "深度探测通过" : "最新 docs 深度结果",
          observedAt: "t",
          mode: "deep",
          headers: { Authorization: "DOCTOR_LEAK" },
          env: { TOKEN: "DOCTOR_LEAK" },
          credentials: "DOCTOR_LEAK",
        }],
      },
    };
  };
  const fixtures = routeMcp(
    {
      [route + "mcp/doctor"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
        if (body.deep) return deepHandler(body);
        staticCalls++;
        return {
          body: {
            mode: "static",
            observedAt: "2026-01-01T00:00:00Z",
            roots: [
              {
                id: "server:docs",
                instance: "docs",
                scope: "global",
                transport: "http",
                status: "pass",
                blocking: false,
                message: "静态检查通过",
                remediation: "无需处理",
                observedAt: "2026-01-01T00:00:00Z",
                mode: "static",
                children: [{
                  id: "dep",
                  instance: "docs:dep",
                  scope: "project",
                  transport: "stdio",
                  status: "warn",
                  blocking: true,
                  message: "依赖警告",
                  remediation: "安装依赖",
                  observedAt: "2026-01-01T00:00:00Z",
                  mode: "static",
                }],
                headers: { Authorization: "DOCTOR_LEAK" },
              },
              {
                id: "server:bad",
                instance: "bad",
                scope: "builtin",
                transport: "stdio",
                status: "fail",
                blocking: true,
                message: "配置失败",
                remediation: "修复配置",
                observedAt: "2026-01-01T00:00:00Z",
                mode: "static",
              },
            ],
            env: { TOKEN: "DOCTOR_LEAK" },
          },
        };
      },
    },
    {
      body: {
        writable: true,
        servers: [
          { name: "docs", transport: "http", disabled: false, canUninstall: false },
          { name: "other", transport: "http", disabled: false, canUninstall: false },
        ],
      },
    },
  );
  const a = await openPanel(fixtures);
  await a.waitFor("docs");
  expect(sent(a, "mcp/doctor")).toHaveLength(0);
  await a.press("Doctor");
  await a.waitFor("静态检查通过");
  expect(payload(a, "mcp/doctor")).toEqual({});
  expect(sent(a, "mcp/doctor")).toHaveLength(1);
  const texts = a.texts().join(" ");
  expect(texts).toContain("诊断模式：静态 (static)");
  expect(texts).toContain("通过");
  expect(texts).toContain("pass");
  expect(texts).toContain("警告");
  expect(texts).toContain("warn");
  expect(texts).toContain("失败");
  expect(texts).toContain("fail");
  expect(texts).toContain("阻塞：是");
  expect(texts).toContain("范围：global");
  expect(texts).toContain("传输：http");
  expect(texts).toContain("修复建议：无需处理");
  expect(texts).toContain("修复建议：安装依赖");
  expect(texts).toContain("观测时间：2026-01-01T00:00:00Z");
  expect(texts).not.toContain("DOCTOR_LEAK");
  expect(a.shows("依赖警告")).toBe(true);
  await a.press("折叠");
  expect(a.shows("依赖警告")).toBe(false);
  await a.press("展开");
  expect(a.shows("依赖警告")).toBe(true);
  await a.press("Installed");
  await a.press("Doctor");
  expect(sent(a, "mcp/doctor")).toHaveLength(1);
  expect(a.shows("静态检查通过")).toBe(true);

  await a.press("深度诊断 docs");
  await waitContains(a, "Doctor 诊断超时");
  expect(payload(a, "mcp/doctor")).toEqual({ localName: "docs", deep: true });
  await a.press("重试深度诊断");
  await a.waitFor("深度探测通过");
  expect(a.texts().join(" ")).toContain("诊断模式：深度 (deep)");
  expect(a.texts().join(" ")).not.toContain("DOCTOR_LEAK");

  await a.press("深度诊断 other");
  await a.press("深度诊断 docs");
  await a.waitFor("最新 docs 深度结果");
  await a.wait(600);
  expect(a.shows("旧的其他结果")).toBe(false);
  expect(a.shows("最新 docs 深度结果")).toBe(true);
  const doctorRequests = sent(a, "mcp/doctor").map((r) => JSON.parse(r.body ?? "{}"));
  for (const body of doctorRequests) {
    if (body.deep === true) expect(typeof body.localName).toBe("string");
  }
  expect(doctorRequests.every((body) => !("deep" in body) || body.localName)).toBe(true);
});

test("Doctor 静态诊断错误不伪装空报告，可重试，空报告显示空态", async () => {
  let calls = 0;
  const fixtures = routeMcp(
    {
      [route + "mcp/doctor"]: () => {
        calls++;
        return calls === 1
          ? { status: 503, body: { error: "DOCTOR_SECRET", code: "mcp_doctor_unavailable" } }
          : { body: { mode: "static", observedAt: "t", roots: [] } };
      },
    },
    { body: { writable: true, servers: [] } },
  );
  const a = await openPanel(fixtures);
  await a.press("Doctor");
  await waitContains(a, "暂不支持 Doctor 诊断");
  expect(a.texts().join(" ")).not.toContain("DOCTOR_SECRET");
  expect(a.shows("没有诊断结果")).toBe(false);
  await a.press("重试运行静态诊断");
  await a.waitFor("没有诊断结果");
  expect(sent(a, "mcp/doctor").map((r) => JSON.parse(r.body ?? "{}"))).toEqual([{}, {}]);
});

test("Market 搜索、检查请求与旧访问的迟到响应按 requestSeq 与 visit 丢弃", async () => {
  let globalCalls = 0;
  const fixtures = routeMcp(
    {
      [route + "mcp/market/list"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as { q?: string };
        if (body.q === "first") {
          return { delay: 500, body: { source: marketSource, sourceAlias: "peri-market", items: [{ name: "old-item", version: "1.0.0", title: "Old 服务", description: "旧", status: "active" }] } };
        }
        if (body.q === "second") {
          return { body: { source: marketSource, sourceAlias: "peri-market", items: [{ name: "new-item", version: "2.0.0", title: "New 服务", description: "新", status: "active" }] } };
        }
        return { body: { source: marketSource, sourceAlias: "peri-market", items: [{ name: "browse", version: "1.0.0", title: "Browse 服务", description: "浏览", status: "active" }] } };
      },
      [route + "mcp/check"]: {
        delay: 500,
        body: {
          observedAt: "t",
          items: [{ localName: "new-server", registry: registry("docs", "1.0.0"), status: "up_to_date", latestVersion: "1.0.0" }],
        },
      },
    },
    () => {
      globalCalls++;
      if (globalCalls === 1) {
        return {
          delay: 500,
          body: { writable: true, servers: [{ name: "old-server", transport: "http", disabled: false, canUninstall: false }] },
        };
      }
      return {
        body: {
          writable: true,
          servers: [{ name: "new-server", transport: "http", disabled: false, canUninstall: false, registry: registry("docs", "1.0.0") }],
        },
      };
    },
  );
  const a = await openWeb({ network: network(fixtures) });
  await a.press("MCP 管理");
  await a.waitFor("已保存到此 Mini");
  await a.keyboard.press("escape");
  await a.press("MCP 管理");
  await a.waitFor("new-server");
  await a.wait(600);
  expect(a.shows("old-server")).toBe(false);
  expect(a.shows("new-server")).toBe(true);

  await a.press("检查更新 new-server");
  await a.keyboard.press("escape");
  await a.wait(600);
  await a.press("MCP 管理");
  await a.waitFor("new-server");
  expect(a.shows("已是最新版本 1.0.0")).toBe(false);

  await a.press("Market");
  await a.waitFor("Browse 服务");
  await a.type("搜索 Market", "first");
  await a.press("搜索");
  await a.clear("搜索 Market");
  await a.type("搜索 Market", "second");
  await a.press("搜索");
  await a.waitFor("New 服务");
  await a.wait(600);
  expect(a.shows("Old 服务")).toBe(false);
  expect(a.shows("New 服务")).toBe(true);
});

test("关闭弹窗不中止写入也不宣称撤回；切到另一会话后不重读旧会话，重开重新读取", async () => {
  const fixtures = installFixtures({
    delay: 400,
    body: {
      config: "committed",
      outcome: "installed",
      name: "docs-local",
      appliesTo: "new_host_assemblies",
      runtime: { status: "applied", result: "connected" },
    },
  });
  const a = await openSessionPanel(fixtures, "Peri登录对接问题", "继续任务吧");
  await a.press("Market");
  await a.waitFor("Docs 文档");
  await a.press("Docs 文档");
  await a.waitFor("本机名称");
  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await a.waitFor("提交中");
  expect(sent(a, "mcp/install")).toHaveLength(1);
  await a.keyboard.press("escape");
  expect(a.shows("提交中")).toBe(false);
  await a.press("Peri无头OAuth回调计划网");
  await a.waitFor("规划登录流程");
  await a.wait(650);
  const mcpBodies = sent(a, "mcp").map((r) => JSON.parse(r.body ?? "{}"));
  expect(mcpBodies.filter((body) => body.sessionId === "example-2")).toHaveLength(1);
  expect(mcpBodies.some((body) => body.sessionId === "example-1")).toBe(false);
  expect(mcpBodies.filter((body) => !body.sessionId).length).toBeGreaterThanOrEqual(2);
  expect(sent(a, "mcp/install")).toHaveLength(1);
  expect(a.texts().join(" ")).not.toContain("撤回");
  await a.press("MCP 管理");
  await a.waitFor("已保存到此 Mini");
  await a.waitFor("当前会话");
  expect(sent(a, "mcp").some((r) => JSON.parse(r.body ?? "{}").sessionId === "example-1")).toBe(true);
  expect(a.shows("已保存")).toBe(false);
});

test("重开弹窗不会收到旧 visit 写入的状态更新", async () => {
  const fixtures = installFixtures({
    delay: 400,
    body: {
      config: "committed",
      outcome: "installed",
      name: "docs-local",
      appliesTo: "new_host_assemblies",
      runtime: { status: "applied", result: "connected" },
    },
  });
  const a = await openInstallConfirm(fixtures);
  await a.press("确认安装");
  await a.waitFor("提交中");
  await a.keyboard.press("escape");
  await a.press("MCP 管理");
  await a.waitFor("已保存到此 Mini");
  expect(a.shows("提交中")).toBe(false);
  await a.wait(650);
  expect(a.shows("提交中")).toBe(false);
  expect(a.shows("已保存")).toBe(false);
  expect(a.shows("部分失败")).toBe(false);
  expect(sent(a, "mcp/install")).toHaveLength(1);
});

test("精确 /tools 命令被拦截且不入队，含 /tools 的普通文本照常发送", async () => {
  const fixtures: Fixtures = {
    [route + "send"]: (request: StubRequest) => {
      const body = JSON.parse(request.body ?? "{}") as { text?: string };
      if (body.text?.includes("长任务")) {
        return {
          body: JSON.stringify({ type: "session", sessionId: "session-a" }) + "\n",
          parts: [{
            body: JSON.stringify({ type: "done", sessionId: "session-a", stopReason: "end_turn", text: "完成" }) + "\n",
            delay: 6000,
          }],
        };
      }
      return {
        body: JSON.stringify({ type: "session", sessionId: "session-a" }) + "\n" +
          JSON.stringify({ type: "done", sessionId: "session-a", stopReason: "end_turn", text: "已收到" }) + "\n",
      };
    },
  };
  const server = workspaceServer();
  const a = await openWeb({ network: network(fixtures, server) });
  await a.type("消息", "/tools");
  await a.submit("消息");
  await waitContains(a, "已移除，请用 /mcp");
  expect(a.value("消息")).toBe("/tools");
  expect(sent(a, "send")).toHaveLength(0);
  await a.clear("消息");
  await a.type("消息", "/tools foo");
  await a.submit("消息");
  await a.waitFor("复制回复");
  expect(payload(a, "send").text).toBe("/tools foo");
  expect(sent(a, "send")).toHaveLength(1);
  await a.type("消息", "请用 /tools 做说明");
  await a.submit("消息");
  await a.waitUntil(() => sent(a, "send").length === 2);
  expect(payload(a, "send").text).toContain("请用 /tools 做说明");
  await a.waitFor("复制回复");
  await a.type("消息", "长任务");
  await a.submit("消息");
  await a.waitFor("停止生成");
  await a.type("消息", "/tools");
  await a.press("加入队列");
  await waitContains(a, "已移除，请用 /mcp");
  await a.wait(250);
  expect(sent(a, "send")).toHaveLength(3);
  const saved = server.workspace!;
  const queued = Object.values(saved.queued ?? {});
  expect(queued.some((item) => item.text === "/tools")).toBe(false);
  expect(a.storage()[workspaceKey]).toBe(undefined);
});

test("窄屏与触控尺寸、可访问标签抽查", async () => {
  const fixtures = routeMcp(
    {
      [route + "mcp/market/list"]: {
        body: {
          source: marketSource,
          sourceAlias: "peri-market",
          items: [{
            name: "docs",
            version: "1.2.3",
            title: "Docs 文档",
            description: "这是一段很长很长的 Market 服务描述，用于确认窄屏下换行而不是横向挤压或截断。",
            status: "active",
          }],
        },
      },
    },
    {
      body: {
        writable: true,
        servers: [{
          name: "docs",
          transport: "http",
          disabled: false,
          canUninstall: true,
          entryTag: "tag-1",
          registry: registry("docs", "1.0.0"),
        }],
      },
    },
  );
  const a = await openWeb({ width: 390, height: 844, network: network(fixtures) });
  await a.press("打开侧栏");
  await a.press("MCP 管理");
  await a.waitFor("已保存到此 Mini");
  await a.waitFor("docs");
  for (const name of ["Installed", "Market", "Doctor", "刷新已保存", "卸载 docs"]) {
    const box = a.layout("label:" + name);
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.clipped).toBe(false);
  }
  await a.press("Market");
  await a.waitFor("Docs 文档");
  const row = a.layout("label:Docs 文档");
  expect(row).not.toBeNull();
  expect(row!.height).toBeGreaterThanOrEqual(44);
  expect(row!.clipped).toBe(false);
  expect(a.layout("label:搜索 Market")?.height).toBeGreaterThanOrEqual(44);
  expect(a.layout("label:搜索")?.height).toBeGreaterThanOrEqual(44);
  expect(a.accessibility("label:Installed")?.selected).toBe(false);
  expect(a.accessibility("label:Market")?.selected).toBe(true);
});

test("Market 详情展示 npm/stdio 计划与安全提示，过滤未知字段，allowed=false 禁止安装", async () => {
  let detailCalls = 0;
  const npmDetail = {
    source: marketSource,
    sourceAlias: "peri-market",
    name: "npm-docs",
    version: "3.1.4",
    title: "NPM 文档服务",
    description: "npm/stdio 候选",
    status: "active",
    install: {
      allowed: true,
      suggestedName: "npm-docs-local",
      transport: "stdio",
      targetDisplay: "npx @acme/docs-mcp@3.1.4",
      planTag: "npm-plan-1",
      kind: "npm",
      warnings: ["顶层警告"],
      plan: {
        kind: "npm",
        transport: "stdio",
        targetDisplay: "npx @acme/docs-mcp@3.1.4",
        registryType: "npm",
        registryBaseUrl: "https://registry.npmjs.org/",
        identifier: "@acme/docs-mcp",
        version: "3.1.4",
        runtimeHint: "npx",
        warnings: ["计划警告"],
      },
    },
    headers: { Authorization: "NPM_BEARER" },
    env: { NPM_TOKEN: "NPM_ENV" },
    credentials: "NPM_CRED",
    unknown: "NPM_UNKNOWN",
  };
  const deniedDetail = {
    source: marketSource,
    sourceAlias: "peri-market",
    name: "blocked",
    version: "1.0.0",
    description: "不可安装",
    status: "deprecated",
    install: {
      allowed: false,
      reason: "缺少可安装的受控计划",
      suggestedName: "blocked",
      transport: "sse",
      targetDisplay: "https://example.com/sse",
      planTag: "blocked-plan",
    },
  };
  const fixtures = routeMcp(
    {
      [route + "mcp/market/list"]: {
        body: {
          source: marketSource,
          sourceAlias: "peri-market",
          items: [
            { name: "npm-docs", version: "3.1.4", title: "NPM 文档服务", description: "npm/stdio 候选", status: "active" },
            { name: "blocked", version: "1.0.0", description: "不可安装", status: "deprecated" },
          ],
        },
      },
      [route + "mcp/market/detail"]: (request: StubRequest) => {
        detailCalls++;
        const body = JSON.parse(request.body ?? "{}") as { name?: string };
        return { body: body.name === "blocked" ? deniedDetail : npmDetail };
      },
    },
    { body: { writable: true, servers: [] } },
  );
  const a = await openPanel(fixtures);
  await a.press("Market");
  await a.waitFor("NPM 文档服务");
  await a.press("NPM 文档服务");
  await a.waitFor("本机名称");
  const text = a.texts().join(" ");
  expect(text).toContain("kind：npm");
  expect(text).toContain("registryType：npm");
  expect(text).toContain("registryBaseUrl：https://registry.npmjs.org/");
  expect(text).toContain("identifier：@acme/docs-mcp");
  expect(text).toContain("runtimeHint：npx");
  expect(text).toContain("warnings：计划警告");
  expect(text).toContain("warnings：顶层警告");
  expect(text).toContain("本机用户权限运行");
  expect(text).toContain("nsh 不会执行命令或 npm");
  expect(text).toContain("不会写入 headers/env/凭据");
  for (const leak of ["NPM_BEARER", "NPM_ENV", "NPM_CRED", "NPM_UNKNOWN"]) {
    expect(text).not.toContain(leak);
  }
  expect(a.value("本机名称")).toBe("npm-docs-local");
  expect(sent(a, "mcp/install")).toHaveLength(0);
  await a.press("返回 Market 列表");
  await a.waitFor("blocked");
  await a.press("blocked");
  await waitContains(a, "该服务当前不可安装");
  expect(a.texts().join(" ")).toContain("缺少可安装的受控计划");
  expect(a.enabled("安装")).toBe(false);
  expect(detailCalls).toBe(2);
});

test("会话列表、Market 详情与翻页的迟到响应不会覆盖新结果", async () => {
  let sessionCalls = 0;
  const fixtures = routeMcp(
    {
      [route + "mcp/market/list"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as { q?: string; cursor?: string };
        if (body.q === "docs" && body.cursor === "more-1") {
          return {
            delay: 800,
            body: {
              source: marketSource,
              sourceAlias: "peri-market",
              items: [{ name: "late-page", version: "1.0.0", title: "Late Page", description: "迟到分页", status: "active" }],
            },
          };
        }
        if (body.q === "docs") {
          return {
            body: {
              source: marketSource,
              sourceAlias: "peri-market",
              items: [
                { name: "slow", version: "1.0.0", title: "Slow 服务", description: "慢详情", status: "active" },
                { name: "fast", version: "2.0.0", title: "Fast 服务", description: "快详情", status: "active" },
              ],
              nextCursor: "more-1",
            },
          };
        }
        if (body.q === "fresh") {
          return {
            body: {
              source: marketSource,
              sourceAlias: "peri-market",
              items: [{ name: "fresh", version: "3.0.0", title: "Fresh 服务", description: "新搜索", status: "active" }],
            },
          };
        }
        return { body: { source: marketSource, sourceAlias: "peri-market", items: [] } };
      },
      [route + "mcp/market/detail"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as { name?: string };
        if (body.name === "slow") {
          return {
            delay: 800,
            body: {
              source: marketSource,
              sourceAlias: "peri-market",
              name: "slow",
              version: "1.0.0",
              title: "Slow 详情",
              description: "LATE_DETAIL",
              status: "active",
              install: { allowed: false, reason: "慢" },
            },
          };
        }
        return {
          body: {
            source: marketSource,
            sourceAlias: "peri-market",
            name: "fast",
            version: "2.0.0",
            title: "Fast 详情",
            description: "即时详情",
            status: "active",
            install: { allowed: false, reason: "快" },
          },
        };
      },
    },
    { body: { writable: true, servers: [] } },
    (body) => {
      if (body.serverName) return { body: { logicalId: "logical-1", initPhase: "ready", server: { name: "docs", status: "connected" } } };
      sessionCalls++;
      if (sessionCalls === 1) {
        return {
          delay: 800,
          body: {
            logicalId: "logical-1",
            initPhase: "ready",
            truncated: false,
            servers: [{ name: "old-session-server", status: "connected", transport: "http" }],
          },
        };
      }
      return {
        body: {
          logicalId: "logical-1",
          initPhase: "ready",
          truncated: false,
          servers: [{ name: "new-session-server", status: "connected", transport: "http" }],
        },
      };
    },
  );
  const a = await openWeb({ network: network(fixtures) });
  await a.press("打开 Peri登录对接问题");
  await a.waitFor("继续任务吧");
  await a.press("MCP 管理");
  await a.waitFor("已保存到此 Mini");
  await a.keyboard.press("escape");
  await a.press("MCP 管理");
  await a.waitFor("已保存到此 Mini");
  await a.waitFor("new-session-server");
  await a.wait(900);
  expect(a.shows("old-session-server")).toBe(false);
  expect(a.shows("new-session-server")).toBe(true);

  await a.press("Market");
  await a.type("搜索 Market", "docs");
  await a.press("搜索");
  await a.waitFor("Slow 服务");
  await a.press("Slow 服务");
  await a.press("返回 Market 列表");
  await a.press("Fast 服务");
  await a.waitFor("text:即时详情");
  await a.wait(900);
  expect(a.texts().join(" ")).not.toContain("LATE_DETAIL");
  expect(a.texts().join(" ")).toContain("即时详情");
  await a.press("返回 Market 列表");
  await a.press("加载更多");
  await a.clear("搜索 Market");
  await a.type("搜索 Market", "fresh");
  await a.press("搜索");
  await a.waitFor("Fresh 服务");
  await a.wait(900);
  expect(a.shows("Late Page")).toBe(false);
  expect(a.shows("Fresh 服务")).toBe(true);
});
