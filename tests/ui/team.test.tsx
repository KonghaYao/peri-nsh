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

test("任务链和成员第二行同步显示确认后的任务，跨会话仍可见，结束后恢复摘要", async () => {
  const server = setup();
  for (let i = 0; i < 6; i++) {
    server.workspace!.sessions["other-" + i] = {
      project: "super", position: i, member: { name: "协作者 " + i, role: "" },
    };
  }
  const a = await openWeb({ network: routes(server, {
    [api + "send"]: { body: start, parts: [{ body: end, delay: 5000 }] },
  }) });
  const worker = "id:sidebar >> label:工程师 >> ";
  expect(a.shows("id:sidebar >> label:工程师")).toBe(false);
  await a.press("折叠 SuperAgent");
  await choose(a);
  await a.clear("任务内容");
  await a.type("任务内容", "核对   交付清单");
  expect(a.shows("id:sidebar-task")).toBe(false);
  await a.press("确认分派");
  await a.waitFor(worker + "text:执行中");
  expect(a.shows(worker + "id:sidebar-task >> text:核对 交付清单")).toBe(true);
  expect(a.shows(worker + "text:待发")).toBe(true);
  expect(a.shows("id:sidebar >> label:技术负责人 >> id:sidebar-task")).toBe(false);
  await a.press("任务链");
  expect(a.shows("id:task-chain >> text:执行中")).toBe(true);
  expect(a.shows("id:task-chain >> text:q_e724447f   ·   核对 交付清单")).toBe(true);
  await a.press("id:sidebar >> label:研究员");
  await a.waitFor("制定发布计划");
  expect(a.shows(worker + "id:sidebar-task >> text:核对 交付清单")).toBe(true);
  expect(JSON.stringify(server.workspace)).not.toContain("交付清单");
  await a.wait(5200);
  expect(a.shows("id:sidebar-task")).toBe(false);
  expect(a.shows(worker + "text:核对完毕")).toBe(true);
  expect(a.shows(worker + "text:待发")).toBe(true);
  expect(sent(a, "send")).toHaveLength(1);
});

test("重连时仅展示与实时回合匹配的任务，摘要来自本回合输入", async () => {
  const server = setup(), turn = "turn_input_recovered";
  server.workspace!.tasks = [
    { from: "boss", to: "worker", quest, turn, created: 1, status: "active" },
    { from: "boss", to: "worker", quest, turn: "turn_input_other", created: 2, status: "active" },
  ];
  const a = await openWeb({ network: routes(server, {
    [api + "load"]: { body: { sessionId: "worker", status: "in_progress", turnId: turn, messages: [
      { role: "user", turnId: "turn_input_other", text: "旧任务" },
      { role: "user", turnId: turn, text: "本轮核验" },
      { role: "assistant", turnId: turn, text: "临时进度" },
    ] } },
    [api + "resume"]: { body: start, parts: [{ body: end, delay: 4000 }] },
  }) });
  expect(a.shows("id:sidebar-task")).toBe(false);
  await a.press("id:sidebar >> label:工程师");
  await a.waitFor("id:sidebar-task >> text:本轮核验");
  expect(a.shows("id:sidebar >> text:临时进度")).toBe(false);
  await a.press("任务链");
  expect(a.shows("id:task-chain >> text:待核实")).toBe(true);
  expect(a.shows("id:task-chain >> text:执行中")).toBe(true);
  expect(sent(a, "load")).toHaveLength(1);
  expect(sent(a, "send")).toHaveLength(0);
  await a.wait(4200);
  expect(a.shows("id:sidebar-task")).toBe(false);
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
  expect(a.shows("id:sidebar >> label:工程师 >> text:待回答")).toBe(true);
  expect(a.shows("id:sidebar-task >> text:核对约定")).toBe(true);
  expect(a.shows("确认环境")).toBe(false);
  await a.press("返回运行中的聊天");
  await a.waitFor("开发环境");
  await a.press("跳过问题");
  await a.waitUntil(() => sent(a, "answer").length === 1);
  await a.press("停止生成");
  await a.wait(3000);
  expect(a.shows("id:sidebar-task")).toBe(false);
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
  expect(a.shows("id:sidebar-task")).toBe(false);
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

test("服务接管派单，取消尚未投递的任务不会停止成员正在执行的回合", async () => {
  const server = setup();
  const first = {
    from: "boss", to: "worker", quest, turn: "turn_input_first", created: 1,
    state: "active", summary: "第一项核对", wake: false,
  };
  let tasks = [first];
  const a = await openWeb({ network: routes(server, {
    [api + "info"]: { headers: webHeaders, body: { ...info, coordination: true } },
    [api + "tasks/list"]: () => ({ body: { tasks } }),
    [api + "tasks/create"]: r => {
      const body = JSON.parse(r.body!);
      const next = { ...first, turn: body.turn, summary: "第二项检查", created: 2, state: "queued", wake: body.wake };
      tasks = [first, next];
      return { body: next };
    },
    [api + "tasks/cancel"]: () => {
      tasks = [first, { ...tasks[1], state: "cancelled" }];
      return { body: tasks[1] };
    },
  }) });
  await choose(a);
  await a.clear("任务内容");
  await a.type("任务内容", "第二项检查");
  await a.press("完成后唤醒首席");
  await a.press("确认分派");
  await a.waitFor("排队 1");
  const body = payload(a, "tasks/create");
  expect(body).toMatchObject({ from: "boss", to: "worker", quest, wake: true });
  expect(body.text).toContain("第二项检查");
  expect(a.shows("id:sidebar-task >> text:第一项核对")).toBe(true);
  await a.press("查看分派结果 工程师 · 排队中 · 第二项检查");
  await a.waitFor("撤销排队任务");
  await a.press("撤销排队任务");
  await a.waitUntil(() => sent(a, "tasks/cancel").length === 1);
  expect(payload(a, "tasks/cancel")).toEqual({ turn: body.turn });
  expect(sent(a, "send")).toHaveLength(0);
  expect(sent(a, "cancel")).toHaveLength(0);
  expect(a.shows("id:sidebar-task >> text:第一项核对")).toBe(true);
  expect(server.workspace!.drafts["t:worker"].text).toBe("不发送草稿");
});

test("首席查看未读结果只确认当前任务，自动回报关联原 Quest 且不能再次分派", async () => {
  const server = setup();
  const done = { from: "boss", to: "worker", quest, turn: "turn_input_done", created: 1,
    state: "completed", returnState: "unread", wake: false };
  const summary = { ...done, to: "lead", turn: "turn_input_child", returnId: "turn_input_summary",
    created: 2, wake: true, returnState: "completed" };
  const a = await openWeb({ network: routes(server, {
    [api + "info"]: { headers: webHeaders, body: { ...info, coordination: true } },
    [api + "tasks/list"]: () => ({ body: { tasks: [done, summary] } }),
    [api + "tasks/read"]: () => {
      done.returnState = "read";
      return { body: done };
    },
    [api + "load"]: r => {
      const { sessionId, taskTurn } = JSON.parse(r.body!);
      if (taskTurn) return { body: { sessionId, turnId: taskTurn, taskStatus: "completed", messages: [
        { role: "user", text: "核对约定", turnId: done.turn },
        { role: "assistant", text: "验证通过", turnId: done.turn },
      ] } };
      return { body: { sessionId, status: "idle", messages: [
        { role: "user", text: "上线前检查", turnId: quest },
        { role: "assistant", text: "已拆解", turnId: quest },
        { role: "user", text: "成员任务回报", turnId: summary.returnId },
        { role: "assistant", text: "已汇总", turnId: summary.returnId },
      ] } };
    },
  }) });
  await a.press("id:sidebar-chief");
  await a.waitFor("1 项新结果");
  await a.waitFor("◇  技术负责人的任务回报");
  expect(a.count("分派此 Quest")).toBe(1);
  await a.press("查看分派结果 工程师");
  await a.waitFor("验证通过");
  await a.waitUntil(() => sent(a, "tasks/read").length === 1);
  expect(payload(a, "tasks/read")).toEqual({ turn: done.turn });
  expect(sent(a, "send")).toHaveLength(0);
  expect(sent(a, "tasks/create")).toHaveLength(0);
});
