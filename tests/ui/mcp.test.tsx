import { expect, test, type App, type OpenOptions, type StubRequest, type StubResponse } from "nsh/test";
import { endpoint, network, openWeb, payload, savedWorkspace, sent, type Fixtures } from "./helpers";

const route = "POST " + endpoint;
type Handler = (body: Record<string, unknown>) => StubResponse;

function routeMcp(
  extra: Fixtures,
  global: StubResponse | Handler,
): Fixtures {
  return {
    [route + "mcp"]: (request: StubRequest) =>
      typeof global === "function" ? global(JSON.parse(request.body ?? "{}")) : global,
    ...extra,
  };
}

async function waitContains(a: App, text: string) {
  await a.waitUntil(() => a.texts().join(" ").includes(text), { timeout: 3000 });
}

async function openPage(fixtures: Fixtures, options: OpenOptions = {}) {
  const a = await openWeb({ ...options, network: network(fixtures) });
  await a.press("MCP 插件");
  await a.waitFor("本机全局配置");
  return a;
}

async function openSessionPage(
  fixtures: Fixtures,
  title: string,
  marker: string,
  options: OpenOptions = {},
) {
  const a = await openWeb({ ...options, network: network(fixtures) });
  await a.press("打开 " + title);
  await a.waitFor(marker);
  await a.press("MCP 插件");
  await a.waitFor("本机全局配置");
  return a;
}

const marketSource = "https://mcp-market.netlify.app";
const registry = (name: string, version: string) => ({
  source: marketSource,
  sourceAlias: "peri-market",
  name,
  version,
});

function skippedReceipt(outcome: string, extra: Record<string, unknown> = {}) {
  return {
    config: outcome.startsWith("already_") ? "unchanged" : "committed",
    outcome,
    name: "docs-local",
    appliesTo: "new_host_assemblies",
    runtime: { status: "skipped", reason: "当前版本不提供会话热应用；配置会在新的宿主装配时生效。" },
    ...extra,
  };
}

function detailedPlan(overrides: Record<string, unknown> = {}) {
  return {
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
      transport: "streamable-http",
      targetDisplay: "https://example.com/mcp",
      planTag: "plan-1",
      kind: "http",
      plan: {
        kind: "http",
        transport: "streamable-http",
        targetDisplay: "https://example.com/mcp",
        identifier: "https://example.com/mcp",
        version: "1.2.3",
      },
    },
    ...overrides,
  };
}

function installFixtures(
  install: Fixtures[string],
  opts: { writable?: boolean; detail?: Record<string, unknown>; listItems?: object[] } = {},
) {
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
      [route + "mcp/market/detail"]: { body: opts.detail ?? detailedPlan() },
      [route + "mcp/install"]: install,
    },
    { body: { writable: opts.writable ?? true, servers: [] } },
  );
}

async function openInstallConfirm(fixtures: Fixtures, options: OpenOptions = {}) {
  const a = await openPage(fixtures, options);
  await a.press("插件市场");
  await a.waitFor("Docs 文档");
  await a.press("Docs 文档");
  await a.waitFor("本机名称");
  await a.press("安装");
  await a.waitFor("确认安装");
  return a;
}

test("MCP 占据侧栏右侧工作区，窄屏从顶栏进入，均不打开对话框", async () => {
  const fixtures = routeMcp({}, { body: { writable: true, servers: [] } });
  const desktop = await openWeb({ network: network(fixtures) });
  expect(desktop.shows("id:sidebar >> text:MCP 插件")).toBe(true);
  await desktop.press("id:sidebar >> label:MCP 插件");
  await desktop.waitFor("id:mcp-workspace >> text:本机全局配置");
  const sidebar = desktop.layout("id:sidebar")!;
  const page = desktop.layout("id:mcp-workspace")!;
  expect(page.x).toBe(sidebar.x + sidebar.width);
  expect(page.width + sidebar.width).toBe(1365);
  expect(page.height).toBe(sidebar.height);
  const phone = await openPage(fixtures, { width: 390, height: 844 });
  expect(phone.shows("工作台侧栏")).toBe(false);
  expect(phone.layout("id:mcp-workspace")?.width).toBe(390);
  expect(sent(phone, "mcp")).toHaveLength(1);
  for (const app of [desktop, phone]) {
    expect(app.shows("role:dialog[MCP 插件]")).toBe(false);
    expect(app.shows("label:消息")).toBe(false);
    await app.press("id:mcp-workspace >> label:返回工作区");
    expect(app.shows("id:mcp-workspace")).toBe(false);
    expect(app.shows("label:消息")).toBe(true);
  }
});

test("无会话与活动会话打开插件页都只读全局配置，不发 session 请求也不预取 Market", async () => {
  const fixtures = routeMcp({}, {
    body: {
      writable: true,
      servers: [{ name: "docs", transport: "streamable-http", disabled: false, canUninstall: false }],
    },
  });
  const a = await openPage(fixtures);
  expect(a.shows("已安装")).toBe(true);
  expect(a.shows("本机全局配置")).toBe(true);
  expect(a.shows("当前会话")).toBe(false);
  expect(a.texts().join(" ")).toContain("新聊天可使用已启用的插件");
  expect(a.shows("docs")).toBe(true);
  expect(payload(a, "mcp")).toEqual({});
  expect(sent(a, "mcp/market/list")).toHaveLength(0);
  await a.keyboard.press("escape");
  expect(a.shows("已安装")).toBe(false);
  await a.type("消息", "/mcp");
  await a.submit("消息");
  await a.waitFor("id:mcp-workspace >> text:本机全局配置");
  expect(a.shows("role:dialog[MCP 插件]")).toBe(false);
  expect(sent(a, "send")).toHaveLength(0);
  await a.waitUntil(() => savedWorkspace(a)?.drafts["p:super"]?.text === "");
  await a.keyboard.press("escape");
  expect(a.value("消息")).toBe("");
  await a.type("消息", "继续编辑");
  expect(a.value("消息")).toBe("继续编辑");
  expect(a.enabled("发送")).toBe(true);
  expect(sent(a, "mcp").every((request) => request.body === "{}")).toBe(true);

  const b = await openSessionPage(fixtures, "Peri登录对接问题", "继续任务吧");
  expect(b.shows("当前会话")).toBe(false);
  expect(b.texts().join(" ")).toContain("已有会话可能继续使用原配置");
  for (const request of sent(b, "mcp")) {
    expect(JSON.parse(request.body ?? "{}")).toEqual({});
  }
  expect(sent(b, "mcp/market/list")).toHaveLength(0);
});

test("全局读取错误可重试且保留应用，只读配置禁用写入口并说明原因", async () => {
  let calls = 0;
  const fixtures = routeMcp({
    [route + "mcp/market/list"]: {
      body: {
        source: marketSource,
        sourceAlias: "peri-market",
        items: [{ name: "docs", version: "1.2.3", title: "Docs 文档", description: "文档服务", status: "active" }],
      },
    },
    [route + "mcp/market/detail"]: { body: detailedPlan() },
  }, () => {
    calls++;
    if (calls === 1) {
      return { status: 503, body: { error: "SECRET_CONFIG", code: "mcp_config_unavailable" } };
    }
    return {
      body: {
        writable: false,
        servers: [
          {
            name: "docs",
            transport: "streamable-http",
            disabled: false,
            canUninstall: true,
            entryTag: "tag-1",
            registry: registry("docs", "1.0.0"),
          },
          { name: "manual", transport: "stdio", disabled: true, canUninstall: false },
        ],
      },
    };
  });
  const a = await openPage(fixtures);
  await waitContains(a, "无法读取全局 MCP 配置，请稍后重试。");
  expect(a.texts().join(" ")).not.toContain("SECRET_CONFIG");
  await a.press("插件市场");
  await a.waitFor("Docs 文档");
  await a.press("Docs 文档");
  await waitContains(a, "重新读取全局配置");
  expect(a.shows("label:安装")).toBe(false);
  await a.press("返回插件市场");
  await a.press("已安装");
  await a.press("重试");
  await a.waitFor("docs");
  await waitContains(a, "全局配置由环境注入或文件不可写，当前只能查看");
  await waitContains(a, "手工配置或内置服务不能在此卸载");
  for (const action of ["配置", "检查更新", "卸载"]) {
    expect(a.shows("label:" + action + " manual")).toBe(false);
  }
  expect(a.enabled("label:卸载 docs")).toBe(false);
  expect(sent(a, "mcp").every((request) => request.body === "{}")).toBe(true);

  await a.press("插件市场");
  await a.waitFor("Docs 文档");
  await a.press("Docs 文档");
  await waitContains(a, "全局配置由环境注入或文件不可写，不能安装 MCP 服务");
  expect(a.shows("label:安装")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("是（可安装）");
  expect(sent(a, "mcp/install")).toHaveLength(0);
});

test("Market 进入才加载，支持搜索重试、分页失败重试、详情过滤与返回保留", async () => {
  let searchCalls = 0;
  let moreCalls = 0;
  let detailCalls = 0;
  const list = (body: Record<string, unknown>) => {
    if (body.q === "abc") {
      searchCalls++;
      return searchCalls === 1
        ? { status: 503, body: { error: "SECRET_SEARCH", code: "mcp_market_unavailable" } }
        : {
          body: {
            source: marketSource,
            sourceAlias: "peri-market",
            items: [{ name: "abc-item", version: "0.1.0", title: "ABC 服务", description: "搜索成功", status: "active" }],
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
    if (detailCalls === 1) {
      return { status: 503, body: { error: "SECRET_DETAIL", code: "mcp_market_unavailable" } };
    }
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
          transport: "streamable-http",
          targetDisplay: "https://example.com/mcp",
          planTag: "plan-1",
          kind: "http",
          warnings: ["只读提示"],
          plan: {
            kind: "http",
            transport: "streamable-http",
            targetDisplay: "https://example.com/mcp",
            identifier: "https://example.com/mcp",
            version: "1.2.3",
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
  const fixtures = installFixtures({ body: skippedReceipt("installed") }, {
    listItems: [],
  });
  fixtures[route + "mcp/market/list"] = (request: StubRequest) => list(JSON.parse(request.body ?? "{}"));
  fixtures[route + "mcp/market/detail"] = (request: StubRequest) => detail(JSON.parse(request.body ?? "{}"));
  fixtures[route + "mcp"] = {
    body: {
      writable: true,
      servers: [{
        name: "docs-local",
        transport: "streamable-http",
        disabled: false,
        canUninstall: false,
        registry: registry("docs", "1.2.0"),
      }],
    },
  };
  const a = await openPage(fixtures);
  expect(sent(a, "mcp/market/list")).toHaveLength(0);
  await a.press("插件市场");
  await a.waitFor("浏览项");
  expect(sent(a, "mcp/market/list")).toHaveLength(1);
  expect(payload(a, "mcp/market/list")).toEqual({});
  expect(a.texts().join(" ")).toContain("peri-market（" + marketSource + "）");
  expect(a.texts().join(" ")).toContain("已安装 · docs-local  v1.2.0");
  expect(a.texts().join(" ")).toContain("已弃用");
  expect(a.texts().join(" ")).toContain("市场来源 · peri-market");
  expect(a.texts().join(" ")).not.toContain("nsh 不直连 Registry");

  for (const [query, problem] of [["中🌙", "非空搜索至少需要 3 个字符，请调整关键词"], ["x".repeat(257), "关键词过长"]]) {
    await a.clear("搜索插件");
    await a.type("搜索插件", query);
    await a.press("搜索插件市场");
    await waitContains(a, problem);
    expect(sent(a, "mcp/market/list")).toHaveLength(1);
    expect(a.shows("重试市场列表")).toBe(false);
  }
  await a.clear("搜索插件");
  await a.type("搜索插件", "abc");
  await a.press("搜索插件市场");
  await a.waitFor("重试市场列表");
  expect(a.texts().join(" ")).not.toContain("SECRET_SEARCH");
  await a.press("重试市场列表");
  await a.waitFor("ABC 服务");
  expect(payload(a, "mcp/market/list")).toEqual({ q: "abc" });

  await a.clear("搜索插件");
  await a.type("搜索插件", "docs");
  await a.press("搜索插件市场");
  await a.waitFor("搜索结果");
  expect(sent(a, "mcp/market/list").at(-1)?.body).toBe(JSON.stringify({ q: "docs" }));
  expect(a.shows("AB 服务")).toBe(false);

  await a.press("加载更多");
  await waitContains(a, "市场暂时不可用");
  expect(sent(a, "mcp/market/list").at(-1)?.body).toBe(JSON.stringify({ q: "docs", cursor: "next-1" }));
  expect(a.texts().join(" ")).not.toContain("SECRET_MORE");
  await a.press("重试加载更多");
  await a.waitFor("第二页");
  expect(a.shows("Docs 文档")).toBe(true);
  expect(sent(a, "mcp/market/list").at(-1)?.body).toBe(JSON.stringify({ q: "docs", cursor: "next-1" }));

  await a.press("Docs 文档");
  await waitContains(a, "市场暂时不可用");
  expect(sent(a, "mcp/market/detail").at(-1)?.body).toBe(JSON.stringify({ name: "docs", version: "1.2.3" }));
  expect(a.texts().join(" ")).not.toContain("SECRET_DETAIL");
  await a.press("重试插件详情");
  await a.waitFor("text:https://example.com/mcp");
  const detailText = a.texts().join(" ");
  expect(detailText).toContain("只读提示");
  expect(detailText).toContain("请求内容会发送到上方的第三方服务");
  expect(detailText).toContain("不会写入密钥、请求头或环境变量");
  for (const leak of ["BEARER_LEAK", "ENV_LEAK", "CRED_LEAK", "RAW_LEAK"]) {
    expect(detailText).not.toContain(leak);
  }
  const listBeforeBack = sent(a, "mcp/market/list").length;
  await a.press("返回插件市场");
  await a.waitFor("搜索结果");
  expect(a.value("搜索插件")).toBe("docs");
  expect(sent(a, "mcp/market/list").length).toBe(listBeforeBack);
});

test("默认市场首次请求失败也能手动换源，用回车搜索并清空关键词", async () => {
  const source = "https://registry.modelcontextprotocol.io";
  const sources = [
    { source: marketSource, sourceAlias: "peri-market" },
    { source, sourceAlias: "MCP Registry" },
  ];
  const a = await openPage(routeMcp({
    [route + "mcp/market/list"]: (request: StubRequest) => {
      const body = JSON.parse(request.body ?? "{}");
      if (body.source !== source) return { status: 503, body: { code: "mcp_market_unavailable" } };
      return { body: { source, sources, items: body.q ? [] : [{ name: "memory", version: "1", status: "active" }] } };
    },
  }, { body: { writable: true, servers: [], sources } }));
  await a.waitFor("浏览插件市场");
  expect(sent(a, "mcp/market/list")).toHaveLength(0);
  await a.press("浏览插件市场");
  await a.waitFor("重试市场列表");
  await a.press("切换市场来源 MCP Registry");
  await a.waitFor("memory");
  expect(payload(a, "mcp/market/list")).toEqual({ source });
  await a.type("搜索插件", "books");
  await a.submit("搜索插件");
  await a.waitFor("没有找到插件");
  expect(payload(a, "mcp/market/list")).toEqual({ q: "books", source });
  await a.press("清空搜索");
  await a.waitFor("memory");
  expect(a.value("搜索插件")).toBe("");
  expect(payload(a, "mcp/market/list")).toEqual({ source });
});

test("插件标识、版本或来源与用户选择不符时拒绝展示安装入口", async () => {
  for (const mismatch of [{ name: "other" }, { version: "0.0.1" }, { source: "https://other.example" }]) {
    const a = await openPage(installFixtures({ body: skippedReceipt("installed") }, { detail: detailedPlan(mismatch) }));
    await a.press("插件市场");
    await a.waitFor("Docs 文档");
    await a.press("Docs 文档");
    await a.waitFor("重试插件详情");
    expect(a.shows("label:安装")).toBe(false);
    expect(sent(a, "mcp/install")).toHaveLength(0);
  }
});

test("多来源显示选择器并带 source，切换清空游标与详情；单来源不显示选择器", async () => {
  const sourceA = "https://a.example.com";
  const sourceB = "https://b.example.com";
  const bodies: Record<string, unknown>[] = [];
  const fixtures = routeMcp({
    [route + "mcp/market/list"]: (request: StubRequest) => {
      const body = JSON.parse(request.body ?? "{}") as Record<string, unknown>;
      bodies.push(body);
      if (body.source === sourceA) {
        return {
          body: {
            source: sourceA,
            sourceAlias: "one",
            sources: [
              { source: sourceA, sourceAlias: "one" },
              { source: sourceB, sourceAlias: "two" },
            ],
            items: [{ name: "from-a", version: "1.0.0", description: "来源 A", status: "active" }],
            nextCursor: "cursor-a",
          },
        };
      }
      return {
        body: {
          source: sourceB,
          sourceAlias: "two",
          sources: [
            { source: sourceA, sourceAlias: "one" },
            { source: sourceB, sourceAlias: "two" },
          ],
          items: [{ name: "from-b", version: "2.0.0", description: "来源 B", status: "active" }],
          nextCursor: "cursor-b",
        },
      };
    },
    [route + "mcp/market/detail"]: (request: StubRequest) => ({
      body: {
        ...detailedPlan({ name: "from-a", version: "1.0.0", title: "来源 A 详情" }),
        source: JSON.parse(request.body ?? "{}").source ?? sourceB,
        sourceAlias: "one",
      },
    }),
  }, { body: { writable: true, servers: [] } });
  const a = await openPage(fixtures);
  await a.press("插件市场");
  await a.waitFor("来源 B");
  expect(bodies[0]).toEqual({});
  expect(a.shows("切换市场来源 one")).toBe(true);
  await a.press("label:切换市场来源 one");
  await a.waitFor("来源 A");
  expect(bodies.at(-1)).toEqual({ source: sourceA });
  expect(a.shows("来源 B")).toBe(false);
  expect(a.shows("加载更多")).toBe(true);
  await a.press("from-a");
  await a.waitFor("来源 A 详情");
  expect(sent(a, "mcp/market/detail").at(-1)?.body).toBe(
    JSON.stringify({ name: "from-a", version: "1.0.0", source: sourceA }),
  );

  const single = routeMcp({
    [route + "mcp/market/list"]: {
      body: {
        source: marketSource,
        sourceAlias: "peri-market",
        items: [{ name: "docs", version: "1.2.3", description: "单项", status: "active" }],
      },
    },
  }, { body: { writable: true, servers: [] } });
  const b = await openPage(single);
  await b.press("插件市场");
  await b.waitFor("单项");
  expect(b.shows("切换市场来源 peri-market")).toBe(false);
});

test("长名称、版本、标签与游标不被 UI 截断，保留名和超长本机名会拒绝", async () => {
  const longName = "N".repeat(3000);
  const longVersion = "1.2.3-" + "v".repeat(110);
  const longTag = "t".repeat(500);
  const longCursor = "c".repeat(5000);
  let listCalls = 0;
  const fixtures = installFixtures({ body: skippedReceipt("installed") }, {
    detail: {
      source: marketSource,
      sourceAlias: "peri-market",
      name: "docs",
      version: longVersion,
      title: "Long Version",
      description: "长内容",
      status: "active",
      install: {
        allowed: true,
        suggestedName: longName,
        transport: "streamable-http",
        targetDisplay: "https://example.com/mcp",
        planTag: longTag,
        kind: "http",
        plan: {
          kind: "http",
          transport: "streamable-http",
          targetDisplay: "https://example.com/mcp",
          identifier: "https://example.com/mcp",
          version: longVersion,
        },
      },
    },
    listItems: [{ name: "docs", version: longVersion, title: "Long Version", description: "长版本", status: "active" }],
  });
  fixtures[route + "mcp/market/list"] = () => {
    listCalls++;
    return {
      body: {
        source: marketSource,
        sourceAlias: "peri-market",
        items: listCalls === 1
          ? [{ name: "docs", version: longVersion, title: "Long Version", description: "长版本", status: "active" }]
          : [{ name: "docs-2", version: "2.0.0", description: "第二页", status: "active" }],
        nextCursor: listCalls === 1 ? longCursor : undefined,
      },
    };
  };
  const a = await openSessionPage(fixtures, "Peri登录对接问题", "继续任务吧");
  await a.press("插件市场");
  await a.waitFor("Long Version");
  expect(payload(a, "mcp/market/list")).toEqual({});
  await a.press("加载更多");
  await a.waitFor("第二页");
  expect(JSON.parse(sent(a, "mcp/market/list").at(-1)?.body ?? "{}")).toEqual({ cursor: longCursor });
  await a.press("Long Version");
  await a.waitFor("本机名称");
  expect(a.value("本机名称")).toBe(longName);
  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await a.waitFor("安装成功");
  const install = JSON.parse(sent(a, "mcp/install")[0].body ?? "{}");
  expect(install).toEqual({
    name: "docs",
    version: longVersion,
    localName: longName,
    planTag: longTag,
  });

  const fixtures2 = installFixtures({ body: skippedReceipt("installed") }, {
    detail: detailedPlan({
      install: {
        allowed: true,
        suggestedName: "docs-local",
        transport: "streamable-http",
        targetDisplay: "https://example.com/mcp",
        planTag: "plan-1",
        kind: "http",
        plan: {
          kind: "http", transport: "streamable-http", targetDisplay: "https://example.com/mcp",
          identifier: "https://example.com/mcp", version: "1.2.3",
        },
      },
    }),
  });
  const b = await openPage(fixtures2);
  await b.press("插件市场");
  await b.waitFor("Docs 文档");
  await b.press("Docs 文档");
  await b.waitFor("本机名称");
  await waitContains(b, "最多 4096 个字符");
  await b.clear("本机名称");
  await b.type("本机名称", "PERI");
  await b.press("安装");
  await waitContains(b, "本机名称不能使用 Peri 保留名");
  await b.clear("本机名称");
  await b.type("本机名称", "n".repeat(4097));
  await b.press("安装");
  await waitContains(b, "本机名称不能超过 4096 个字符");
  expect(sent(b, "mcp/install")).toHaveLength(0);
});

test("安装确认文案、skipped 回执与写后重读全局，写请求不带 sessionId", async () => {
  let installs = 0;
  const fixtures = installFixtures(() => {
    installs++;
    return { delay: 200, body: skippedReceipt("installed") };
  });
  const a = await openSessionPage(fixtures, "Peri登录对接问题", "继续任务吧");
  await a.press("插件市场");
  await a.waitFor("Docs 文档");
  await a.press("Docs 文档");
  await a.waitFor("本机名称");
  await a.clear("本机名称");
  await a.press("安装");
  await waitContains(a, "本机名称需为字母、数字、下划线或连字符，且不能为空");
  await a.type("本机名称", "bad name!");
  await a.press("安装");
  await waitContains(a, "本机名称需为字母、数字、下划线或连字符，且不能为空");
  await a.clear("本机名称");
  await a.type("本机名称", "docs-local");
  await a.press("安装");
  await a.waitFor("确认安装");
  const confirmText = a.texts().join(" ");
  expect(confirmText).toContain("仅写入 Peri 全局配置");
  expect(confirmText).toContain("已有会话保持原配置");
  expect(confirmText).toContain("不会自动重启");
  expect(confirmText).toContain("不会写入");
  expect(confirmText).toContain("请求内容会发送到上方的第三方服务");
  expect(confirmText).not.toContain("由 Mini 处理");
  expect(sent(a, "mcp/install")).toHaveLength(0);
  const mcpBefore = sent(a, "mcp").length;
  await a.press("确认安装");
  await a.waitFor("提交中");
  expect(a.enabled("label:提交中")).toBe(false);
  await a.waitFor("安装成功");
  await waitContains(a, "已有会话保持原配置");
  expect(a.texts().join(" ")).toContain("首次连接可能需要稍等片刻");
  expect(a.shows("本机全局配置")).toBe(true);
  expect(a.shows("返回插件市场")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("当前会话已连接");
  expect(a.texts().join(" ")).not.toContain("已应用到当前会话");
  expect(JSON.parse(sent(a, "mcp/install")[0].body ?? "{}")).toEqual({
    name: "docs",
    version: "1.2.3",
    localName: "docs-local",
    planTag: "plan-1",
  });
  expect(sent(a, "mcp/install")).toHaveLength(1);
  const afterMcp = sent(a, "mcp").slice(mcpBefore).map((request) => JSON.parse(request.body ?? "{}"));
  expect(afterMcp).toEqual([{}]);
  await a.wait(250);
  expect(sent(a, "mcp/install")).toHaveLength(1);
  expect(installs).toBe(1);
});

test("异常写入回执不报告成功或回显运行时内容", async () => {
  for (const extra of [
    ...["applied", "failed", "pending"].map(status => ({ runtime: { status, reason: "SECRET" } })),
    { appliesTo: "current_session" },
    { config: "unchanged" },
  ]) {
    const a = await openInstallConfirm(installFixtures({ body: skippedReceipt("installed", extra) }));
    await a.press("确认安装");
    await a.waitFor("提交未确认");
    await waitContains(a, "提交回执无法识别");
    expect(a.texts().join(" ")).not.toContain("SECRET");
    expect(a.texts().some((t) => ["安装成功", "已卸载", "更新成功"].includes(t))).toBe(false);
    expect(sent(a, "mcp/install")).toHaveLength(1);
  }
});

test("重复安装不宣称保存变更，写入错误显示可操作提示", async () => {
  const responses: StubResponse[] = [
    { body: skippedReceipt("already_installed") },
    { status: 504, body: { error: "UPSTREAM_SECRET", code: "mcp_write_outcome_unknown" } },
    { status: 403, body: { error: "UPSTREAM_SECRET", code: "mcp_config_read_only" } },
    { status: 409, body: { error: "UPSTREAM_SECRET", code: "mcp_plan_changed" } },
    { error: "socket reset by peer" },
  ];
  let call = 0;
  const fixtures = installFixtures(() => responses[call++]);
  const a = await openInstallConfirm(fixtures);
  await a.press("确认安装");
  await a.waitFor("配置没有变化");
  await waitContains(a, "无需重复更改");
  expect(a.texts().some((t) => ["安装成功", "已卸载", "更新成功"].includes(t))).toBe(false);

  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await a.waitFor("提交未确认");
  await waitContains(a, "写入结果未确认，请不要直接重复提交");
  expect(sent(a, "mcp/install")).toHaveLength(2);

  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await waitContains(a, "全局配置由环境注入或文件不可写，不能修改 MCP 配置");
  expect(a.shows("确认安装")).toBe(true);
  await a.press("确认安装");
  await waitContains(a, "服务详情或安装计划已变化");
  expect(a.shows("确认安装")).toBe(false);

  await a.press("安装");
  await a.waitFor("确认安装");
  await a.press("确认安装");
  await a.waitFor("提交未确认");
  expect(a.texts().join(" ")).not.toContain("UPSTREAM_SECRET");
  expect(a.texts().join(" ")).not.toContain("socket reset by peer");
  expect(sent(a, "mcp/install")).toHaveLength(5);
});

test("卸载确认文案、写请求不含 sessionId 且重复卸载提示无需重复更改", async () => {
  let uninstallCalls = 0;
  const fixtures = routeMcp(
    {
      [route + "mcp/uninstall"]: () => {
        uninstallCalls++;
        return uninstallCalls === 1
          ? { body: skippedReceipt("removed") }
          : { body: skippedReceipt("already_absent") };
      },
    },
    {
      body: {
        writable: true,
        servers: [{
          name: "docs",
          transport: "streamable-http",
          disabled: false,
          canUninstall: true,
          entryTag: "tag-1",
          registry: registry("docs", "1.0.0"),
        }],
      },
    },
  );
  const a = await openSessionPage(fixtures, "Peri登录对接问题", "继续任务吧");
  await a.waitFor("docs");
  const mcpBefore = sent(a, "mcp").length;
  await a.press("label:卸载 docs");
  await waitContains(a, "旧会话可能仍可调用此插件");
  await waitContains(a, "已有会话保持原配置");
  await waitContains(a, "不会自动重启");
  expect(a.shows("确认卸载")).toBe(true);
  await a.press("确认卸载");
  await a.waitFor("已卸载");
  await waitContains(a, "全局配置已保存");
  await waitContains(a, "已有会话保持原配置");
  expect(JSON.parse(sent(a, "mcp/uninstall")[0].body ?? "{}")).toEqual({
    localName: "docs",
    entryTag: "tag-1",
  });
  expect(sent(a, "mcp/uninstall")).toHaveLength(1);
  const after = sent(a, "mcp").slice(mcpBefore).map((request) => JSON.parse(request.body ?? "{}"));
  expect(after).toEqual([{}]);
  await a.press("label:卸载 docs");
  await a.press("确认卸载");
  await waitContains(a, "无需重复更改");
  expect(sent(a, "mcp/uninstall")).toHaveLength(2);
});

test("检查更新与更新确认：错误重试、installChanged、installMethodChanged、写请求不含 sessionId", async () => {
  let checkCalls = 0;
  const fixtures = routeMcp(
    {
      [route + "mcp/check"]: (request: StubRequest) => {
        checkCalls++;
        expect(JSON.parse(request.body ?? "{}")).toEqual({ localName: "docs" });
        if (checkCalls === 1) {
          return { status: 503, body: { error: "CHECK_SECRET", code: "mcp_market_unavailable" } };
        }
        if (checkCalls === 2) {
          return {
            body: {
              observedAt: "2026-01-01T00:00:00Z",
              items: [{
                localName: "docs", registry: registry("docs", "1.0.0"), status: "up_to_date",
                latestVersion: "1.0.0", installChanged: true, checkedAt: "2026-01-01T00:00:00Z",
              }],
            },
          };
        }
        if (checkCalls === 3) {
          return {
            body: {
              observedAt: "2026-01-01T00:00:00Z",
              items: [{
                localName: "docs", registry: registry("docs", "1.0.0"), status: "update_available",
                latestVersion: "2.0.0", planTag: "update-plan-1", installMethodChanged: true,
                plan: {
                  kind: "http", transport: "streamable-http", targetDisplay: "https://example.com/mcp",
                  identifier: "https://example.com/mcp", version: "2.0.0",
                },
              }],
            },
          };
        }
        return {
          body: {
            observedAt: "2026-01-01T00:00:00Z",
            items: [{
              localName: "docs", registry: registry("docs", "1.0.0"), status: "update_available",
              latestVersion: "2.0.0", planTag: "update-plan-1",
              installMethodChanged: false, installChanged: true,
              plan: {
                kind: "http", transport: "streamable-http",
                targetDisplay: "https://example.com/mcp",
              },
            }],
          },
        };
      },
      [route + "mcp/update"]: (request: StubRequest) => {
        expect(JSON.parse(request.body ?? "{}")).toEqual({
          localName: "docs",
          version: "2.0.0",
          planTag: "update-plan-1",
        });
        return { delay: 150, body: skippedReceipt("updated", { fromVersion: "1.0.0", toVersion: "2.0.0" }) };
      },
    },
    {
      body: {
        writable: true,
        servers: [
          {
            name: "docs", transport: "streamable-http", disabled: false, canUninstall: true,
            entryTag: "tag-docs", registry: registry("docs", "1.0.0"),
          },
          { name: "manual", transport: "stdio", disabled: false, canUninstall: false },
        ],
      },
    },
  );
  const a = await openSessionPage(fixtures, "Peri登录对接问题", "继续任务吧", { width: 1200, height: 1800 });
  await a.waitFor("docs");
  expect(a.shows("label:检查更新 manual")).toBe(false);
  await a.press("检查更新 docs");
  await waitContains(a, "市场暂时不可用");
  expect(a.texts().join(" ")).not.toContain("CHECK_SECRET");
  await a.press("重试检查更新 docs");
  await a.waitFor("已是最新版本 1.0.0");
  await waitContains(a, "同版本但安装声明已变化");
  await a.press("检查更新 docs");
  await waitContains(a, "安装方式已变化");
  expect(a.shows("label:更新 docs")).toBe(false);
  await a.press("检查更新 docs");
  await waitContains(a, "当前版本 1.0.0 → 最新版本 2.0.0");
  await a.press("label:更新 docs");
  await a.wait(100);
  expect(sent(a, "mcp/check")).toHaveLength(4);
  await a.waitFor("确认更新");
  await waitContains(a, "仅写入 Peri 全局配置");
  await a.press("确认更新");
  await a.waitFor("更新成功");
  await waitContains(a, "（1.0.0 → 2.0.0）");
  expect(JSON.parse(sent(a, "mcp/update")[0].body ?? "{}")).toEqual({
    localName: "docs",
    version: "2.0.0",
    planTag: "update-plan-1",
  });
  expect(sent(a, "mcp/check").every((request) => !request.body?.includes("sessionId"))).toBe(true);
});

test("错误码展示不提示升级 Mini，限流显示 Retry-After，Market 禁用与超时文案正确", async () => {
  const fixtures = routeMcp(
    {
      [route + "mcp/market/list"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as { q?: string };
        if (body.q === "rate") {
          return { status: 429, body: { error: "SECRET", code: "mcp_market_rate_limited", retryAfter: 7 } };
        }
        if (body.q === "off") {
          return { status: 503, body: { error: "SECRET", code: "mcp_market_disabled" } };
        }
        if (body.q === "slow") {
          return { status: 504, body: { error: "SECRET", code: "mcp_market_timeout" } };
        }
        if (body.q === "unsupported") {
          return { status: 403, body: { error: "SECRET", code: "mcp_session_unsupported" } };
        }
        return {
          body: {
            source: marketSource,
            sourceAlias: "peri-market",
            items: [{ name: "docs", version: "1.2.3", description: "正常", status: "active" }],
          },
        };
      },
    },
    { body: { writable: true, servers: [] } },
  );
  const a = await openPage(fixtures);
  await a.press("插件市场");
  await a.waitFor("正常");
  for (const [query, expected] of [
    ["rate", "市场请求过于频繁，请在 7 秒后重试。"],
    ["off", "市场已被禁用，无法浏览。"],
    ["slow", "市场请求超时，请稍后重试。"],
    ["unsupported", "当前版本不提供会话内 MCP 状态，仅支持查看和管理全局持久配置。"],
  ] as const) {
    await a.clear("搜索插件");
    await a.type("搜索插件", query);
    await a.press("搜索插件市场");
    await waitContains(a, expected);
    expect(a.texts().join(" ")).not.toContain("升级 Mini");
    expect(a.texts().join(" ")).toContain("重试");
  }
});

test("旧搜索响应迟到不会覆盖新结果，打开详情随后切换来源会丢弃旧请求", async () => {
  const fixtures = routeMcp({
    [route + "mcp/market/list"]: (request: StubRequest) => {
      const body = JSON.parse(request.body ?? "{}") as { q?: string; source?: string };
      if (body.q === "slow") {
        return {
          delay: 300,
          body: {
            source: marketSource,
            sourceAlias: "peri-market",
            items: [{ name: "slow-item", version: "1.0.0", description: "慢结果", status: "active" }],
          },
        };
      }
      return {
        body: {
          source: marketSource,
          sourceAlias: "peri-market",
          items: [{ name: "fast-item", version: "2.0.0", description: "快结果", status: "active" }],
        },
      };
    },
  }, { body: { writable: true, servers: [] } });
  const a = await openPage(fixtures);
  await a.press("插件市场");
  await a.waitFor("快结果");
  await a.type("搜索插件", "slow");
  await a.press("搜索插件市场");
  await a.clear("搜索插件");
  await a.type("搜索插件", "fast");
  await a.press("搜索插件市场");
  await a.waitFor("快结果");
  await a.wait(350);
  expect(a.shows("快结果")).toBe(true);
  expect(a.shows("慢结果")).toBe(false);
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
  const a = await openPage(fixtures);
  await a.press("插件市场");
  await a.waitFor("Docs 文档");
  await a.press("加载更多");
  await waitContains(a, "分页游标无效或已过期");
  expect(a.shows("重试加载更多")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("CURSOR_SECRET");
  expect(moreCalls).toBe(1);
  expect(payload(a, "mcp/market/list")).toEqual({ cursor: "bad-cursor" });
});

test("Market 详情展示 npm/stdio 计划与安全提示，过滤未知字段，allowed=false 禁止安装", async () => {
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
        const body = JSON.parse(request.body ?? "{}") as { name?: string };
        return { body: body.name === "blocked" ? deniedDetail : npmDetail };
      },
    },
    { body: { writable: true, servers: [] } },
  );
  const a = await openPage(fixtures);
  await a.press("插件市场");
  await a.waitFor("NPM 文档服务");
  await a.press("NPM 文档服务");
  await a.waitFor("本机名称");
  const text = a.texts().join(" ");
  expect(text).toContain("本地 npm · stdio");
  expect(text).toContain("npm · https://registry.npmjs.org/");
  expect(text).toContain("@acme/docs-mcp");
  expect(text).toContain("运行工具");
  expect(text).toContain("计划警告");
  expect(text).toContain("顶层警告");
  expect(text).toContain("以当前用户身份运行第三方代码");
  expect(text).toContain("安装时不运行 npm");
  expect(text).toContain("不会写入密钥、请求头或环境变量");
  for (const leak of ["NPM_BEARER", "NPM_ENV", "NPM_CRED", "NPM_UNKNOWN"]) {
    expect(text).not.toContain(leak);
  }
  expect(a.value("本机名称")).toBe("npm-docs-local");
  await a.press("返回插件市场");
  await a.waitFor("blocked");
  await a.press("blocked");
  await waitContains(a, "该服务当前不可安装");
  expect(a.texts().join(" ")).toContain("缺少可安装的受控计划");
  expect(a.shows("label:安装")).toBe(false);
  expect(sent(a, "mcp/install")).toHaveLength(0);
});

test("离开插件页后不撤回写入，也不再请求全局配置", async () => {
  const fixtures = installFixtures({ delay: 400, body: skippedReceipt("installed") });
  const a = await openInstallConfirm(fixtures);
  await a.press("确认安装");
  await a.waitFor("提交中");
  expect(sent(a, "mcp/install")).toHaveLength(1);
  await a.keyboard.press("escape");
  expect(a.shows("插件市场")).toBe(false);
  await a.wait(650);
  expect(sent(a, "mcp/install")).toHaveLength(1);
  expect(sent(a, "mcp")).toHaveLength(1);
  expect(a.texts().join(" ")).not.toContain("撤回");
  expect(a.texts().some((t) => ["安装成功", "已卸载", "更新成功"].includes(t))).toBe(false);
});

test("重进插件页不会收到上次访问的写入状态", async () => {
  const fixtures = installFixtures({ delay: 400, body: skippedReceipt("installed") });
  const a = await openInstallConfirm(fixtures);
  await a.press("确认安装");
  await a.waitFor("提交中");
  await a.keyboard.press("escape");
  await a.press("MCP 插件");
  await a.waitFor("本机全局配置");
  expect(a.shows("提交中")).toBe(false);
  await a.wait(650);
  expect(a.shows("提交中")).toBe(false);
  expect(a.texts().some((t) => ["安装成功", "已卸载", "更新成功"].includes(t))).toBe(false);
  expect(sent(a, "mcp")).toHaveLength(2);
  expect(sent(a, "mcp/install")).toHaveLength(1);
});

test("迟到全局读取、检查与 Market 搜索响应不会覆盖新访问结果", async () => {
  let globalCalls = 0;
  const fixtures = routeMcp(
    {
      [route + "mcp/market/list"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as { q?: string };
        if (body.q === "first") {
          return {
            delay: 500,
            body: {
              source: marketSource, sourceAlias: "peri-market",
              items: [{ name: "old-item", version: "1.0.0", title: "Old 服务", description: "旧", status: "active" }],
            },
          };
        }
        if (body.q === "second") {
          return {
            body: {
              source: marketSource, sourceAlias: "peri-market",
              items: [{ name: "new-item", version: "2.0.0", title: "New 服务", description: "新", status: "active" }],
            },
          };
        }
        return {
          body: {
            source: marketSource, sourceAlias: "peri-market",
            items: [{ name: "browse", version: "1.0.0", title: "Browse 服务", description: "浏览", status: "active" }],
          },
        };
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
          body: { writable: true, servers: [{ name: "old-server", transport: "streamable-http", disabled: false, canUninstall: false }] },
        };
      }
      return {
        body: {
          writable: true,
          servers: [{
            name: "new-server", transport: "streamable-http", disabled: false, canUninstall: true, entryTag: "new",
            registry: registry("docs", "1.0.0"),
          }],
        },
      };
    },
  );
  const a = await openWeb({ network: network(fixtures) });
  await a.press("MCP 插件");
  await a.waitFor("本机全局配置");
  await a.keyboard.press("escape");
  await a.press("MCP 插件");
  await a.waitFor("new-server");
  await a.wait(600);
  expect(a.shows("old-server")).toBe(false);
  expect(a.shows("new-server")).toBe(true);

  await a.press("检查更新 new-server");
  await a.keyboard.press("escape");
  await a.wait(600);
  await a.press("MCP 插件");
  await a.waitFor("new-server");
  expect(a.shows("已是最新版本 1.0.0")).toBe(false);

  await a.press("插件市场");
  await a.waitFor("Browse 服务");
  await a.type("搜索插件", "first");
  await a.press("搜索插件市场");
  await a.clear("搜索插件");
  await a.type("搜索插件", "second");
  await a.press("搜索插件市场");
  await a.waitFor("New 服务");
  await a.wait(600);
  expect(a.shows("Old 服务")).toBe(false);
  expect(a.shows("New 服务")).toBe(true);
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
          transport: "streamable-http",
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
  await a.press("id:sidebar >> label:MCP 插件");
  await a.waitFor("本机全局配置");
  await a.waitFor("docs");
  for (const name of ["已安装", "插件市场", "刷新已安装插件", "卸载 docs"]) {
    const box = a.layout("label:" + name);
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.clipped).toBe(false);
  }
  await a.press("插件市场");
  await a.waitFor("Docs 文档");
  const row = a.layout("label:Docs 文档");
  expect(row).not.toBeNull();
  expect(row!.height).toBeGreaterThanOrEqual(44);
  expect(row!.clipped).toBe(false);
  expect(a.layout("label:搜索插件")?.height).toBeGreaterThanOrEqual(44);
  expect(a.layout("label:搜索插件市场")?.height).toBeGreaterThanOrEqual(44);
  expect(a.accessibility("label:已安装")?.selected).toBe(false);
  expect(a.accessibility("label:插件市场")?.selected).toBe(true);
});
