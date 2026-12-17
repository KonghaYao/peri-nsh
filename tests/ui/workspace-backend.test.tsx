import { expect, open, test } from "nsh/test";
import { endpoint, fixture, network, openWeb, pairWeb, payload, sent, testCode, workspaceKey, workspaceServer, storageOf } from "./helpers";

test("工作区编辑只保存到 bridge 后端，不写入浏览器存储", async () => {
  const server = workspaceServer();
  const a = await openWeb({ network: network({}, server) });
  await a.type("消息", "只进入后端");
  await a.waitUntil(() => JSON.stringify(server.workspace).includes("只进入后端"));
  expect(a.storage()[workspaceKey]).toBe(undefined);
  expect(JSON.stringify(a.storage())).not.toContain("只进入后端");
  expect(sent(a, "workspace/save").length).toBeGreaterThan(0);
});

test("合法旧 localStorage 数据一次性迁移到后端并移除旧键", async () => {
  const legacy = fixture();
  legacy.profile = "旧浏览器用户";
  const server = workspaceServer(null);
  const a = await openWeb({
    storage: storageOf(legacy),
    network: network({}, server),
  });
  await a.waitUntil(() => JSON.stringify(server.workspace).includes("旧浏览器用户"));
  expect(server.workspace!.profile).toBe("旧浏览器用户");
  expect(a.storage()[workspaceKey]).toBe(undefined);
  const body = sent(a, "workspace/save")[0].body ?? "{}";
  expect(JSON.parse(body).baseRevision).toBe("");
});

test("后端已有记录时以后端为准，加载后清理旧 localStorage 键", async () => {
  const backend = fixture();
  backend.profile = "后端用户";
  const legacy = fixture();
  legacy.profile = "旧浏览器用户";
  const server = workspaceServer(backend);
  const a = await openWeb({
    storage: storageOf(legacy),
    network: network({}, server),
  });
  await a.wait(300);
  expect(server.workspace!.profile).toBe("后端用户");
  expect(server.saves).toBe(0);
  expect(a.storage()[workspaceKey]).toBe(undefined);
  expect(JSON.stringify(a.storage())).not.toContain("旧浏览器用户");
});

test("其他窗口先写入时保存返回冲突，不静默覆盖且保留内存草稿", async () => {
  const server = workspaceServer();
  const a = await openWeb({ network: network({}, server) });
  server.revision = "rev-other-window";
  server.workspace = { ...fixture(), profile: "其他窗口" };
  await a.type("消息", "本地未保存");
  await a.wait(400);
  expect(a.texts().join(" ")).toContain("其他窗口已修改数据");
  expect(a.value("消息")).toBe("本地未保存");
  expect(server.workspace!.profile).toBe("其他窗口");
  expect(JSON.stringify(server.workspace)).not.toContain("本地未保存");
});


test("旧 localStorage 迁移保存遇 413 时保留旧键并可导出与重试", async () => {
  const legacy = fixture();
  legacy.profile = "迁移大旧数据";
  const raw = JSON.stringify(legacy);
  const server = workspaceServer(null);
  let attempts = 0;
  const net = network({
    ["POST " + endpoint + "workspace/save"]: (r) => {
      attempts += 1;
      if (attempts === 1) {
        return { status: 413, body: { error: "请求过大，请减少附件或文本" } };
      }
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
  const a = await open("../../App.tsx", {
    width: 1365,
    height: 1022,
    platform: "web",
    clock: {},
    storage: { [workspaceKey]: raw },
    network: net,
  });
  await pairWeb(a);
  await a.waitFor("检查本地数据");
  expect(a.storage()[workspaceKey]).toBe(raw);
  expect(server.workspace).toBe(null);
  await a.press("检查本地数据");
  await a.waitFor("导出未读取的记录");
  await a.press("导出未读取的记录");
  expect(a.shows("导出未读取的记录")).toBe(true);
  await a.press("关闭");
  await a.clear("本次配对码");
  await a.type("本次配对码", testCode);
  await a.press("重试连接");
  await a.waitUntil(() => server.workspace?.profile === "迁移大旧数据");
  expect(attempts).toBe(2);
  expect(a.storage()[workspaceKey]).toBe(undefined);
  expect(payload(a, "workspace/save").baseRevision).toBe("");
});

test("服务端记录损坏时提示并可备份原记录，不覆盖原字节", async () => {
  const raw = "{\n  \"version\": 1,\n  \"revision\": \"broken\"\n";
  const server = workspaceServer();
  server.corrupt = raw;
  const a = await open("../../App.tsx", {
    width: 1365,
    height: 1022,
    platform: "web",
    clock: {},
    storage: {},
    network: network({}, server),
  });
  await pairWeb(a);
  await a.waitFor("检查本地数据");
  await a.press("检查本地数据");
  await a.waitFor("导出未读取的记录");
  expect(server.corrupt).toBe(raw);
  expect(server.saves).toBe(0);
  expect(JSON.stringify(a.storage())).not.toContain(raw);
  expect(sent(a, "workspace/save")).toHaveLength(0);
});
