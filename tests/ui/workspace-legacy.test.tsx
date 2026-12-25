import { expect, open, test } from "nsh/test";
import {
  desktopLegacyMock,
  endpoint,
  fixture,
  network,
  pairWeb,
  sent,
  testCode,
  workspaceKey,
  workspaceServer,
  storageOf,
} from "./helpers";

const app = (options: Record<string, unknown>) => open("../../App.tsx", {
  width: 1365,
  height: 1022,
  platform: "web",
  clock: {},
  ...options,
});

test("合法旧桌面快照优先于过期 Storage 导入，成功后归档并移除旧键", async () => {
  const desktop = fixture();
  desktop.profile = "旧桌面用户";
  const mock = desktopLegacyMock(desktop);
  const stale = fixture();
  stale.profile = "过期存储";
  const staleRaw = JSON.stringify(stale);
  const server = workspaceServer(null);
  const a = await app({
    storage: { [workspaceKey]: staleRaw },
    network: network({}, server),
    modules: mock.modules,
  });
  await pairWeb(a);
  await a.waitUntil(() => server.workspace?.profile === "旧桌面用户");
  // The bridge can finish writing the snapshot before the client has mounted the workspace.
  await a.waitFor("SuperAgent");
  expect(server.workspace!.profile).toBe("旧桌面用户");
  expect(a.storage()[workspaceKey]).toBe(undefined);
  expect(mock.renames).toEqual([[mock.dir, mock.archivedPath]]);
  expect(mock.files.get(mock.archivedPath + "/" + mock.id + ".json")).toBe(mock.raw);
  expect(a.shows("SuperAgent")).toBe(true);

  // The archived snapshot is not imported again if the bridge has no record.
  const fresh = workspaceServer(null);
  const b = await app({
    storage: {},
    network: network({}, fresh),
    modules: mock.modules,
  });
  await pairWeb(b);
  await b.waitFor("消息");
  await b.wait(200);
  expect(fresh.workspace!.profile).toBe("本地用户");
  expect(fresh.workspace!.projects).toEqual([{ id: "default", title: "我的项目", instructions: "" }]);
  expect(JSON.stringify(fresh.workspace)).not.toContain("旧桌面用户");
  expect(b.shows("SuperAgent")).toBe(false);
});

test("服务端已有记录时旧桌面快照不覆盖后端，旧 localStorage 仍被清理", async () => {
  const desktop = fixture();
  desktop.profile = "旧桌面用户";
  desktop.projects = [{ id: "oldp", title: "旧桌面项目", instructions: "" }];
  desktop.project = "oldp";
  desktop.sessions = {};
  desktop.drafts = {};
  const mock = desktopLegacyMock(desktop);
  const backend = fixture();
  backend.profile = "后端用户";
  const stale = fixture();
  stale.profile = "过期存储";
  const server = workspaceServer(backend);
  const a = await app({
    storage: storageOf(stale),
    network: network({}, server),
    modules: mock.modules,
  });
  await pairWeb(a);
  await a.waitFor("消息");
  await a.wait(200);
  expect(server.workspace!.profile).toBe("后端用户");
  expect(server.saves).toBe(0);
  expect(mock.renames).toEqual([]);
  expect(mock.files.get(mock.snapshotPath)).toBe(mock.raw);
  expect(a.shows("旧桌面项目")).toBe(false);
  expect(a.storage()[workspaceKey]).toBe(undefined);
  expect(JSON.stringify(a.storage())).not.toContain("过期存储");
});

test("损坏的旧桌面快照保留原字节并进入导出路径，不回退过期 Storage", async () => {
  const broken = "{\"version\":2,\"projects\":[";
  const mock = desktopLegacyMock(broken);
  const stale = fixture();
  stale.profile = "过期存储";
  const staleRaw = JSON.stringify(stale);
  const server = workspaceServer(null);
  const a = await app({
    storage: { [workspaceKey]: staleRaw },
    network: network({}, server),
    modules: mock.modules,
  });
  await pairWeb(a);
  await a.waitFor("检查本地数据");
  expect(server.workspace).toBe(null);
  expect(server.saves).toBe(0);
  expect(mock.renames).toEqual([]);
  expect(mock.files.get(mock.snapshotPath)).toBe(broken);
  expect(a.storage()[workspaceKey]).toBe(staleRaw);
  await a.press("检查本地数据");
  await a.waitFor("导出未读取的记录");
  await a.press("导出未读取的记录");
  expect(a.shows("导出未读取的记录")).toBe(true);
});

test("旧桌面快照结构非法时同样保留并进入导出恢复路径", async () => {
  const invalid = JSON.stringify({ version: 9, secret: "DESKTOP_RAW" });
  const mock = desktopLegacyMock(invalid);
  const server = workspaceServer(null);
  const a = await app({
    storage: {},
    network: network({}, server),
    modules: mock.modules,
  });
  await pairWeb(a);
  await a.waitFor("检查本地数据");
  expect(server.workspace).toBe(null);
  expect(server.saves).toBe(0);
  expect(mock.renames).toEqual([]);
  expect(mock.files.get(mock.snapshotPath)).toBe(invalid);
  await a.press("检查本地数据");
  await a.waitFor("导出未读取的记录");
});

test("旧桌面快照迁移保存失败时保留快照与导出入口，重试成功后才归档清理", async () => {
  const desktop = fixture();
  desktop.profile = "桌面重试";
  const mock = desktopLegacyMock(desktop);
  const stale = fixture();
  stale.profile = "过期存储";
  const staleRaw = JSON.stringify(stale);
  const server = workspaceServer(null);
  let attempts = 0;
  const net = network({
    ["POST " + endpoint + "workspace/save"]: (r) => {
      attempts += 1;
      if (attempts === 1) return { status: 503, body: { error: "后端暂不可用" } };
      const body = JSON.parse(r.body ?? "{}");
      if (body.baseRevision !== server.revision) {
        return {
          status: 409,
          body: { error: "其他窗口已修改数据。请先备份当前内容，再重新打开。", code: "workspace_conflict" },
        };
      }
      server.saves += 1;
      server.revision = "rev-" + (server.saves + 1);
      server.workspace = body.workspace ?? null;
      return { body: { revision: server.revision } };
    },
  }, server);
  const a = await app({
    storage: { [workspaceKey]: staleRaw },
    network: net,
    modules: mock.modules,
  });
  await pairWeb(a);
  await a.waitUntil(() => attempts === 1 && a.texts().join(" ").includes("后端暂不可用"));
  expect(server.workspace).toBe(null);
  expect(mock.renames).toEqual([]);
  expect(mock.files.get(mock.snapshotPath)).toBe(mock.raw);
  expect(a.storage()[workspaceKey]).toBe(staleRaw);
  await a.waitFor("检查本地数据");
  await a.press("检查本地数据");
  await a.waitFor("导出未读取的记录");
  await a.press("关闭");
  await a.clear("本次配对码");
  await a.type("本次配对码", testCode);
  await a.press("重试连接");
  await a.waitUntil(() => server.workspace?.profile === "桌面重试");
  expect(attempts).toBe(2);
  expect(server.workspace!.profile).toBe("桌面重试");
  expect(mock.renames).toEqual([[mock.dir, mock.archivedPath]]);
  expect(a.storage()[workspaceKey]).toBe(undefined);
  expect(sent(a, "workspace/save").some((r) => r.body?.includes("过期存储"))).toBe(false);
});

test("兼容 current/<uuid>.json 形式的旧桌面快照导入", async () => {
  const desktop = fixture();
  desktop.profile = "旧桌面扁平快照";
  const mock = desktopLegacyMock(desktop, undefined, "current-json");
  const server = workspaceServer(null);
  const a = await app({
    storage: {},
    network: network({}, server),
    modules: mock.modules,
  });
  await pairWeb(a);
  await a.waitUntil(() => server.workspace?.profile === "旧桌面扁平快照");
  expect(mock.renames).toEqual([[mock.dir, mock.archivedPath]]);
  expect(mock.files.get(mock.archivedPath + "/current/" + mock.id + ".json")).toBe(mock.raw);
});
