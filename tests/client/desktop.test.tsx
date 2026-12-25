import { expect, open, test } from "nsh/test";
import {
  desktopLegacyMock,
  endpoint,
  fixture,
  info,
  network,
  openDesktop,
  sent,
  storageOf,
  testCode,
  workspaceKey,
  workspaceServer,
} from "../ui/helpers";

test("桌面启动不自动连接，保留配对入口", async () => {
  const a = await open("../../App.tsx", {
    width: 1365,
    height: 1022,
    platform: "linux",
    clock: {},
    storage: {},
    network: network(),
  });
  expect(a.shows("SuperAgent")).toBe(false);
  expect(a.requests()).toHaveLength(0);
  await a.press("连接 Peri");
  expect(a.shows("role:dialog[连接 Peri] >> label:桌面配对码")).toBe(true);
  expect(a.shows("id:settings-workspace")).toBe(false);
  await a.type("桌面配对码", testCode);
  await a.press("连接本机 Peri");
  await a.waitFor("消息");
  expect(a.shows("SuperAgent")).toBe(true);
});

test("关闭连接设置不改变活动请求地址与认证", async () => {
  const a = await openDesktop();
  await a.press("连接设置");
  expect(a.shows("role:dialog[连接 Peri]")).toBe(false);
  expect(a.accessibility("id:settings-workspace >> label:连接管理")?.selected).toBe(true);
  await a.clear("本机端口");
  await a.type("本机端口", "49169");
  await a.clear("桌面配对码");
  await a.type("桌面配对码", "cancelled-code");
  await a.keyboard.press("escape");
  await a.type("消息", "发送到最初的服务");
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(sent(a, "send")).toHaveLength(1);
  const headers = sent(a, "send")[0].headers;
  expect(Object.values(headers)).toContain("Bearer " + testCode);
  expect(Object.values(headers)).toContain(info.instanceId);
});

test("桌面端可从入口打开本机网页", async () => {
  const a = await openDesktop();
  await a.press("更多");
  expect(a.shows("打开桌面应用")).toBe(false);
  await a.press("打开网页版");
  expect(a.openedUrls()).toEqual(["http://127.0.0.1:49168/"]);
});

test("重开本机工作区先确认连接，不保存密钥或自动联网", async () => {
  const a = await openDesktop();
  await a.type("消息", "上次的草稿");
  await a.wait(300);
  const b = await open("../../App.tsx", {
    width: 1365,
    height: 1022,
    platform: "linux",
    clock: {},
    storage: a.storage(),
    network: network(),
  });
  expect(b.shows("连接你的工作区")).toBe(true);
  expect(b.requests()).toHaveLength(0);
  await b.press("连接 Peri");
  expect(b.value("桌面配对码")).toBe("");
  expect(JSON.stringify(a.storage())).not.toContain(testCode);
});

test("桌面端新工作区持久化统一走 bridge API 并在重开后恢复", async () => {
  const server = workspaceServer();
  const net = network({}, server);
  const a = await openDesktop({ network: net });
  expect(a.storage()).toEqual({});
  await a.type("消息", "桌面桥接草稿");
  await a.waitUntil(() => JSON.stringify(server.workspace).includes("桌面桥接草稿"));
  expect(a.storage()[workspaceKey]).toBe(undefined);
  expect(sent(a, "workspace/save").length).toBeGreaterThan(0);
  const b = await openDesktop({ network: net });
  expect(b.storage()).toEqual({});
  expect(b.value("消息")).toBe("桌面桥接草稿");
});

test("旧桌面快照迁移成功时通过 bridge API 保存并归档旧快照", async () => {
  const desktop = fixture();
  desktop.profile = "旧桌面用户";
  const mock = desktopLegacyMock(desktop);
  const stale = fixture();
  stale.profile = "过期存储";
  const server = workspaceServer(null);
  const a = await open("../../App.tsx", {
    width: 1365,
    height: 1022,
    platform: "linux",
    clock: {},
    storage: storageOf(stale),
    network: network({}, server),
    modules: mock.modules,
  });
  await a.press("连接 Peri");
  await a.type("桌面配对码", testCode);
  await a.press("连接本机 Peri");
  await a.waitUntil(() => server.workspace?.profile === "旧桌面用户");
  expect(server.workspace!.profile).toBe("旧桌面用户");
  expect(mock.renames).toEqual([[mock.dir, mock.archivedPath]]);
  expect(a.storage()[workspaceKey]).toBe(undefined);
  expect(a.shows("SuperAgent")).toBe(true);
});

test("旧桌面迁移保存失败时保留快照并在连接面板提供导出入口", async () => {
  const desktop = fixture();
  desktop.profile = "失败重试";
  const mock = desktopLegacyMock(desktop);
  const server = workspaceServer(null);
  const net = network({
    ["POST " + endpoint + "workspace/save"]: { status: 413, body: { error: "请求过大，请减少附件或文本" } },
  }, server);
  const a = await open("../../App.tsx", {
    width: 1365,
    height: 1022,
    platform: "linux",
    clock: {},
    storage: {},
    network: net,
    modules: mock.modules,
  });
  await a.press("连接 Peri");
  await a.type("桌面配对码", testCode);
  await a.press("连接本机 Peri");
  await a.waitFor("导出未读取的记录");
  expect(server.workspace).toBe(null);
  expect(mock.renames).toEqual([]);
  expect(mock.files.get(mock.snapshotPath)).toBe(mock.raw);
  await a.press("导出未读取的记录");
  expect(a.shows("导出未读取的记录")).toBe(true);
});
