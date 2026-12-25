import { expect, test, type App } from "nsh/test";
import { endpoint, fixture, frame, network, openWeb, payload, sent, workspaceServer, webHeaders, info, type Fixtures } from "./helpers";

const api = "POST " + endpoint;
const quest = "turn_input_3aa16a05-60fb-4995-b3cc-079ae724447f";
const start = frame({ type: "session", sessionId: "worker" });
const end = frame({ type: "done", sessionId: "worker", stopReason: "end_turn", text: "核对完毕" });

function setup() {
  const w = fixture();
  w.sessions = {
    boss: { project: "", chief: true },
    lead: { project: "super", member: { name: "技术负责人", role: "拆解开发需求", lead: true } },
    worker: { project: "super", member: { name: "工程师", role: "负责接口" } },
    math: { project: "math", member: { name: "研究员", role: "负责算法" } },
    gone: { project: "super", member: { name: "已归档成员", role: "" }, archived: true },
  };
  w.projects[1].instructions = "优先测试";
  w.drafts["t:worker"] = { text: "不发送草稿", sources: ["nsh"] };
  w.drafts["t:boss"] = { text: "原有提纲", sources: [] };
  w.queued = { "t:worker": { text: "保留待发", sources: [] } };
  return workspaceServer(w);
}

function routes(server: ReturnType<typeof setup>, extra: Fixtures = {}) {
  return network({
    [api + "list"]: { body: { sessions: [] } },
    [api + "load"]: r => {
      const { sessionId, taskTurn } = JSON.parse(r.body!);
      if (taskTurn) return { body: { sessionId, turnId: taskTurn, taskStatus: "completed", messages: [
        { role: "user", text: "核对约定", turnId: taskTurn },
        { role: "assistant", text: "核对完毕", turnId: taskTurn },
      ] } };
      return { body: { sessionId, status: "idle", messages: sessionId === "worker" ? [] : [
        { turnId: quest, role: "user", text: "制定发布计划" },
        { turnId: quest, role: "assistant", text: "分派给【工程师】：核对约定" },
      ] } };
    },
    [api + "send"]: { body: start + end },
    ...extra,
  }, server);
}
async function choose(a: App) {
  await a.press("id:sidebar-chief");
  await a.waitFor("分派此 Quest");
  await a.press("分派此 Quest");
  await a.press("role:dialog >> label:工程师");
  await a.waitFor("确认分派");
}
test("同一 Quest 分派到已有线程，审批前没有发出任务，保留双方草稿和成员待发", async () => {
  const server = setup();
  const a = await openWeb({ network: routes(server) });
  await choose(a);
  expect(a.value("任务内容")).toBe("核对约定");
  expect(sent(a, "send")).toHaveLength(0);
  await a.press("确认分派");
  await a.waitFor("1 / 1 已完成");
  const { turnId, sessionId, text } = payload(a, "send");
  expect(sessionId).toBe("worker");
  expect(text).toContain("核对约定");
  expect(text).toContain("由首席执行官分派");
  expect(text).toContain("负责接口");
  expect(text).toContain("优先测试");
  expect(text.includes("不发送草稿")).toBe(false);
  await a.waitUntil(() => server.workspace?.tasks?.[0].status === "completed");
  expect(server.workspace!.tasks![0]).toMatchObject({ quest, from: "boss", to: "worker", turn: "turn_input_" + turnId });
  expect(server.workspace!.drafts["t:worker"].text).toBe("不发送草稿");
  expect(server.workspace!.queued!["t:worker"].text).toBe("保留待发");
  expect(JSON.stringify(server.workspace).includes("核对约定")).toBe(false);
  const b = await openWeb({ network: routes(server) });
  await b.press("id:sidebar-chief");
  await b.waitFor("分派此 Quest");
  await b.press("任务链");
  await b.press("查看任务 · 派给 工程师");
  await b.waitFor("核对完毕");
  expect(payload(b, "load")).toEqual({ sessionId: "worker", taskTurn: "turn_input_" + turnId });
  await b.press("引用结果到输入框");
  expect(b.value("消息")).toContain("原有提纲");
  expect(b.value("消息")).toContain("核对完毕");
  expect(sent(b, "send")).toHaveLength(0);
});

test("项目首席只能选择同项目其他未归档会话，普通成员没有分派操作", async () => {
  const a = await openWeb({ network: routes(setup()) });
  await a.press("label:技术负责人");
  await a.waitFor("分派任务");
  await a.press("分派任务");
  expect(a.shows("role:dialog >> label:工程师")).toBe(true);
  for (const name of ["研究员", "技术负责人", "已归档成员", "首席执行官"])
    expect(a.shows("role:dialog >> label:" + name)).toBe(false);
  await a.press("关闭");
  await a.press("label:研究员");
  await a.waitFor("制定发布计划");
  expect(a.shows("分派此 Quest")).toBe(false);
  expect(a.shows("任务链")).toBe(false);
});

test("任务关联写入冲突时不提交，也不覆盖对方输入", async () => {
  const server = setup();
  const a = await openWeb({ network: routes(server) });
  await choose(a);
  server.revision = "other-window";
  await a.press("确认分派");
  await a.waitFor("尚未保存 · 其他窗口已修改数据。请先备份当前内容，再重新打开。");
  expect(sent(a, "send")).toHaveLength(0);
  expect(server.workspace?.tasks).toBe(undefined);
  expect(a.value("任务内容")).toBe("核对约定");
});

test("后台成员待回答时首席能跳转处理，停止后任务未计为完成", async () => {
  const server = setup();
  const a = await openWeb({ network: routes(server, { [api + "send"]: {
    body: start + frame({ type: "question", requestId: "ask-worker", title: "确认环境", questions: [
      { id: "env", title: "环境", options: [{ id: "dev", label: "开发环境" }] },
    ] }),
    parts: [{ body: frame({ type: "done", sessionId: "worker", stopReason: "cancelled", text: "" }), delay: 2500 }],
  } }) });
  await choose(a);
  await a.press("确认分派");
  await a.waitFor("待回答");
  expect(a.shows("确认环境")).toBe(false);
  await a.press("返回运行中的聊天");
  await a.waitFor("开发环境");
  await a.press("跳过问题");
  await a.waitUntil(() => sent(a, "answer").length === 1);
  await a.press("停止生成");
  await a.wait(3000);
  expect(server.workspace!.tasks![0].status).toBe("cancelled");
  expect(payload(a, "cancel").turnId).toBe(payload(a, "send").turnId);
  expect(sent(a, "send")).toHaveLength(1);
});

test("未确认任务保留原回合关联，按该回合核实结果，重开时不自动重发", async () => {
  const server = setup();
  const a = await openWeb({ network: routes(server, {
    [api + "send"]: { body: start + frame({ type: "error", error: "连接中断" }) },
  }) });
  await choose(a);
  await a.press("确认分派");
  await a.waitUntil(() => server.workspace?.tasks?.[0].status === "unknown");
  expect(server.workspace!.drafts["t:worker"].text).toBe("不发送草稿");
  await a.press("任务链");
  await a.waitFor("待核实");
  await a.press("查看任务 · 派给 工程师");
  await a.waitFor("核对完毕");
  await a.waitUntil(() => server.workspace?.tasks?.[0].status === "completed");
  expect(sent(a, "send")).toHaveLength(1);
});

test("重连后用本次工作区凭据读取首席历史，不创建新会话", async () => {
  const server = setup();
  server.workspace!.project = "";
  const a = await openWeb({ network: routes(server) });
  await a.waitFor("分派给 工程师");
  expect(sent(a, "load")).toHaveLength(1);
  expect(payload(a, "load")).toEqual({ sessionId: "boss" });
  const headers = Object.values(sent(a, "load")[0].headers);
  expect(headers).toContain("Bearer " + webHeaders["X-Peri-Web-Session"]);
  expect(headers).toContain(info.instanceId);
  expect(sent(a, "prepare")).toHaveLength(0);
  expect(sent(a, "send")).toHaveLength(0);
  await a.press("分派给 工程师");
  expect(a.value("任务内容")).toBe("核对约定");
  await a.press("关闭");
  expect(sent(a, "send")).toHaveLength(0);
});
