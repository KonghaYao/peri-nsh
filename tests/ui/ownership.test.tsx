import { expect, test } from "nsh/test";
import { endpoint, fixture, network, openWeb, payload, workspaceServer } from "./helpers";

const sessions = [
  { sessionId: "kept", title: "保留会话", updatedAt: "2026-06-01T10:00:00" },
  { sessionId: "orphan", title: "孤立会话", updatedAt: "2026-06-02T10:00:00" },
  { sessionId: "lost", title: "失主会话", updatedAt: "2026-06-03T10:00:00" },
  { sessionId: "lost-archived", title: "失主归档", updatedAt: "2026-06-04T10:00:00" },
];
const hidden = ["孤立会话", "失主会话", "失主归档"];

function workspace() {
  const w = fixture();
  w.sessions = {
    kept: { project: "super" },
    lost: { project: "missing" },
    "lost-archived": { project: "missing", archived: true },
  };
  return w;
}

function servers(server = workspaceServer()) {
  return network({
    ["POST " + endpoint + "list"]: { body: { sessions } },
    ["POST " + endpoint + "load"]: { body: { sessionId: "kept", status: "idle", messages: [{ role: "user", text: "保留历史" }] } },
  }, server);
}

test("未归属和失效归属的 Peri 会话不出现在列表与选择器", async () => {
  const a = await openWeb({ network: servers(workspaceServer(workspace())) });
  expect(a.shows("保留会话")).toBe(true);
  for (const title of hidden) expect(a.shows(title)).toBe(false);
  expect(a.shows("未归属")).toBe(false);

  await a.press("保留会话 >> nth=0");
  await a.waitFor("保留历史");
  expect(payload(a, "load")).toEqual({ sessionId: "kept" });
  await a.press("返回项目");
  expect(a.shows("打开 保留会话")).toBe(true);
  for (const title of hidden) expect(a.shows(title)).toBe(false);

  await a.press("搜索聊天");
  await a.type("搜索内容", "孤立");
  await a.waitFor("没有找到匹配项");
  expect(a.shows("孤立会话")).toBe(false);
  await a.keyboard.press("escape");

  await a.press("更多");
  await a.press("已归档");
  expect(a.shows("暂无已归档的聊天")).toBe(true);
  expect(a.shows("失主归档")).toBe(false);
  await a.keyboard.press("escape");

  await a.press("更多");
  await a.press("Peri 会话");
  expect(a.shows("id:sessions-workspace >> label:打开会话 保留会话")).toBe(true);
  for (const title of hidden) expect(a.shows(title)).toBe(false);
  expect(a.shows("未归属")).toBe(false);
});

test("默认项目接收未归属的 Mini 历史，保留原归属、归档和移除记录", async () => {
  const initial = workspace();
  initial.projects.push({ id: "default", title: "我的项目", instructions: "" });
  initial.sessions.lost = { project: "" };
  initial.sessions["lost-archived"] = { project: "super", archived: true };
  const server = workspaceServer(initial);
  const a = await openWeb({ network: servers(server) });
  await a.waitFor("孤立会话");
  await a.waitUntil(() => server.workspace?.sessions.orphan?.project === "default");
  expect(server.workspace!.sessions).toEqual({ ...initial.sessions, orphan: { project: "default" } });
  expect(a.shows("失主会话")).toBe(false);
  expect(a.shows("失主归档")).toBe(false);
});

test("只隐藏空的初始分组，留有草稿或已改名的项目始终可见", async () => {
  const initial = workspace();
  initial.projects.unshift({ id: "default", title: "我的项目", instructions: "" });
  const server = workspaceServer(initial);
  const app = () => openWeb({ network: network({ ["POST " + endpoint + "list"]: { body: { sessions: [] } } }, server) });
  const a = await app();
  expect(a.shows("id:sidebar >> label:我的项目")).toBe(false);
  expect(a.shows("id:sidebar >> label:SuperAgent")).toBe(true);
  expect(server.workspace!.projects[0].id).toBe("default");
  server.workspace!.drafts["p:default"] = { text: "草稿", sources: [] };
  const b = await app();
  expect(b.shows("id:sidebar >> label:我的项目")).toBe(true);
  await b.press("id:sidebar >> label:我的项目");
  expect(b.value("消息")).toBe("草稿");
  await b.clear("消息");
  expect(b.shows("id:sidebar >> label:我的项目")).toBe(false);
  await b.press("编辑项目说明与 Git 绑定");
  await b.clear("项目名称");
  await b.type("项目名称", "仓储管理");
  await b.press("保存更改");
  expect(b.shows("id:sidebar >> label:仓储管理")).toBe(true);
});
