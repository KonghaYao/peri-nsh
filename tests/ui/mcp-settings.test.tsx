import { expect, test } from "nsh/test";
import { endpoint, network, openWeb, payload, sent, type Fixtures } from "./helpers";

const route = "POST " + endpoint + "mcp";
const localName = "docs-local";
const settings = { name: localName, disabled: false, direct: false, configTag: "config-1" };
const server = {
  name: localName, transport: "stdio", disabled: false, canUninstall: true, entryTag: "uninstall-only",
  registry: { source: "https://mcp-market.netlify.app", name: "docs", version: "1.2.3" },
};

async function openSettings(read: Fixtures[string], write?: Fixtures[string], writable = true) {
  const a = await openWeb({
    network: network({
      [route]: { body: { writable, servers: [server] } },
      [route + "/settings"]: read,
      ...(write ? { [route + "/configure"]: write } : {}),
    }),
  });
  await a.press("MCP 插件");
  await a.waitFor("配置 " + localName);
  expect(sent(a, "mcp/settings")).toHaveLength(0);
  await a.press("配置 " + localName);
  return a;
}

test("MCP 配置仅提交名称、开关和配置标签，保存后刷新已安装列表", async () => {
  const a = await openSettings({
    body: {
      ...settings, localName: "wrong", entryTag: "UNINSTALL_SECRET", command: "COMMAND_SECRET",
      headers: { Authorization: "HEADER_SECRET" }, env: { TOKEN: "ENV_SECRET" },
    },
  }, { delay: 250, body: { ...settings, direct: true, configTag: "config-2" } });
  await a.waitFor("按需查找");
  expect(payload(a, "mcp/settings")).toEqual({ localName });
  expect(a.texts().join(" ")).not.toContain("_SECRET");
  expect(a.accessibility("label:按需查找")?.selected).toBe(true);
  expect(a.enabled("保存配置")).toBe(false);
  await a.press("直接提供给模型");
  expect(a.accessibility("label:直接提供给模型")?.selected).toBe(true);
  expect(a.enabled("保存配置")).toBe(true);
  await a.press("保存配置");
  await a.waitFor("保存中…");
  for (const label of ["按需查找", "停用插件", "取消", "返回已安装", "保存中…"]) {
    expect(a.enabled("label:" + label)).toBe(false);
  }
  await a.waitFor("配置已保存");
  await a.waitFor("配置 " + localName);
  expect(sent(a, "mcp/configure")).toHaveLength(1);
  expect(payload(a, "mcp/configure")).toEqual({ localName, disabled: false, direct: true, configTag: "config-1" });
  expect(sent(a, "mcp")).toHaveLength(2);
});

test("MCP 配置冲突后锁定旧表单，重新读取服务端状态和新标签再保存", async () => {
  let reads = 0;
  let writes = 0;
  const a = await openSettings(
    () => ({ body: ++reads === 1 ? settings : { ...settings, direct: true, configTag: "config-2" } }),
    () => ++writes === 1
      ? { status: 409, body: { code: "mcp_config_conflict", error: "SECRET_CONFLICT" } }
      : { body: { ...settings, direct: true, disabled: true, configTag: "config-3" } },
  );
  await a.waitFor("停用插件");
  await a.press("停用插件");
  expect(a.shows("按需查找")).toBe(false);
  await a.press("保存配置");
  await a.waitFor("重新读取");
  expect(a.texts().join(" ")).not.toContain("SECRET_CONFLICT");
  expect(a.shows("插件配置已变化，请重新读取后再修改。")).toBe(true);
  expect(a.enabled("启用插件")).toBe(false);
  expect(a.shows("保存配置")).toBe(false);
  expect(payload(a, "mcp/configure")).toEqual({ localName, disabled: true, direct: false, configTag: "config-1" });
  await a.press("重新读取");
  await a.waitFor("停用插件");
  expect(a.accessibility("label:直接提供给模型")?.selected).toBe(true);
  expect(a.enabled("保存配置")).toBe(false);
  expect(writes).toBe(1);
  await a.press("停用插件");
  await a.press("保存配置");
  await a.waitFor("配置已保存");
  expect(payload(a, "mcp/configure")).toEqual({ localName, disabled: true, direct: true, configTag: "config-2" });
  expect(writes).toBe(2);
});

test("MCP 读取失败可重试，保存断网后重新核对已生效的配置，不重复提交", async () => {
  let reads = 0;
  const a = await openSettings(() => {
    if (++reads === 1) return { status: 503, body: { code: "mcp_config_unavailable", error: "SECRET_READ" } };
    return { body: { ...settings, disabled: reads === 2, configTag: "config-" + reads } };
  }, { error: "SECRET_NETWORK" });
  await a.waitFor("重新读取");
  expect(a.texts().join(" ")).not.toContain("SECRET_READ");
  expect(a.shows("保存配置")).toBe(false);
  await a.press("重新读取");
  await a.waitFor("启用插件");
  await a.press("启用插件");
  await a.press("保存配置");
  await a.waitFor("重新读取");
  expect(a.texts().join(" ")).not.toContain("SECRET_NETWORK");
  expect(a.shows("保存结果未确认，请重新读取后核对。")).toBe(true);
  expect(a.shows("配置已保存")).toBe(false);
  expect(a.shows("保存配置")).toBe(false);
  await a.press("重新读取");
  await a.waitFor("保存配置");
  expect(a.shows("停用插件")).toBe(true);
  expect(a.enabled("保存配置")).toBe(false);
  await a.press("取消");
  await a.waitFor("配置 " + localName);
  expect(sent(a, "mcp/settings")).toHaveLength(3);
  expect(sent(a, "mcp/configure")).toHaveLength(1);
});

test("MCP 只读时可查看工具加载方式，但不能修改或保存", async () => {
  const a = await openSettings({ body: { ...settings, direct: true } }, undefined, false);
  await a.waitFor("当前配置只读。");
  expect(a.accessibility("label:直接提供给模型")?.selected).toBe(true);
  for (const label of ["按需查找", "直接提供给模型", "停用插件"]) {
    expect(a.enabled("label:" + label)).toBe(false);
  }
  expect(a.shows("保存配置")).toBe(false);
  await a.press("返回已安装");
  await a.waitFor("配置 " + localName);
  expect(sent(a, "mcp/configure")).toHaveLength(0);
});

test("MCP 读取到其他插件或保存回执与请求不匹配时不显示成功", async () => {
  let reads = 0;
  const a = await openSettings(
    () => ({ body: ++reads === 1 ? { ...settings, name: "other" } : settings }),
    { body: { ...settings, direct: false, configTag: "config-2" } },
  );
  await a.waitFor("重新读取");
  expect(a.shows("保存配置")).toBe(false);
  await a.press("重新读取");
  await a.waitFor("直接提供给模型");
  await a.press("直接提供给模型");
  await a.press("保存配置");
  await a.waitFor("重新读取");
  expect(a.shows("配置已保存")).toBe(false);
  expect(sent(a, "mcp")).toHaveLength(1);
  expect(sent(a, "mcp/configure")).toHaveLength(1);
});
