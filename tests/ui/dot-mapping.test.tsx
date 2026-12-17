import { expect, test } from "nsh/test";
import { workspace } from "../../src/domain";
import { endpoint, info, network, openWeb, webHeaders, workspaceKey, workspaceServer } from "./helpers";

const rows = [
  { sessionId: "private-dot", title: "助手会话" },
  { sessionId: "kept", title: "已有会话" },
  { sessionId: "found", title: "待导入会话" },
];

test("dot 映射不可用时保留已归属会话并暂停导入，刷新恢复后排除 dot", async () => {
  const saved = workspace();
  saved.sessions.kept = { project: "default" };
  let readable = false;
  const unavailable = { dotSessionId: "", dotUnavailable: true };
  const server = workspaceServer(saved);
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "info"]: { headers: webHeaders, body: { ...info, ...unavailable } },
      ["POST " + endpoint + "list"]: () => ({
        body: { sessions: rows, ...(readable ? { dotSessionId: "private-dot" } : unavailable) },
      }),
    }, server),
  });
  expect(a.shows("已有会话")).toBe(true);
  expect(a.shows("助手会话")).toBe(false);
  expect(a.shows("待导入会话")).toBe(false);
  await a.press("更多");
  await a.press("Peri 会话");
  await a.press("刷新 Peri 会话");
  await a.wait(300);
  expect(server.workspace!.sessions).toEqual(saved.sessions);
  expect(a.storage()[workspaceKey]).toBe(undefined);
  readable = true;
  await a.press("刷新 Peri 会话");
  await a.waitFor("待导入会话");
  await a.wait(300);
  expect(a.shows("助手会话")).toBe(false);
  expect(server.workspace!.sessions).toEqual({
    kept: { project: "default" }, found: { project: "default" },
  });
});

test("dot 在连接与列表之间创建，最新映射阻止导入并移除误存的归属", async () => {
  const saved = workspace();
  saved.sessions["private-dot"] = { project: "default" };
  const server = workspaceServer(saved);
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "info"]: { headers: webHeaders, body: { ...info, dotSessionId: "" } },
      ["POST " + endpoint + "list"]: { body: { sessions: rows, dotSessionId: "private-dot" } },
    }, server),
  });
  await a.wait(300);
  expect(a.shows("助手会话")).toBe(false);
  expect(a.shows("待导入会话")).toBe(true);
  expect(JSON.stringify(server.workspace)).not.toContain("private-dot");
  expect(a.storage()[workspaceKey]).toBe(undefined);
});
