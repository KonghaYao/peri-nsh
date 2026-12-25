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
  expect(a.shows("逐级自动验收")).toBe(false);
  await a.press("完成后唤醒首席");
  await a.press("确认分派");
  await a.waitFor("排队 1");
  const body = payload(a, "tasks/create");
  expect(body).toMatchObject({ from: "boss", to: "worker", quest, wake: true });
  expect(body.askBack).toBe(undefined);
  expect(body.review).toBe(undefined);
  expect(body.text).not.toContain("ask_back");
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

const reviewServer = { headers: webHeaders, body: { ...info, coordination: true, taskReview: true } };
const sentTask = { from: "boss", to: "worker", quest, turn: "turn_input_work", created: 1,
  state: "waiting", summary: "核对约定", wake: false };
const reviewParent = {
  ...sentTask, quest: "turn_input_parent", turn: quest, to: "lead", review: true, state: "children",
  children: { total: 0, passed: 0, missing: 1, blocked: 0 },
};

test("逐级验收默认关闭，与唤醒互斥；只有派单附带主动追问指令", async () => {
  const a = await openWeb({ network: routes(setup(), {
    [api + "info"]: reviewServer,
    [api + "tasks/list"]: { body: { tasks: [] } },
    [api + "tasks/create"]: r => ({ body: { ...sentTask, turn: JSON.parse(r.body!).turn, state: "queued" } }),
  }) });
  await choose(a);
  expect(a.accessibility("逐级自动验收")?.selected).toBe(false);
  await a.press("逐级自动验收");
  expect(a.accessibility("逐级自动验收")?.selected).toBe(true);
  await a.press("完成后唤醒首席");
  expect(a.accessibility("逐级自动验收")?.selected).toBe(false);
  await a.press("逐级自动验收");
  expect(a.accessibility("完成后唤醒首席")?.selected).toBe(false);
  await a.press("确认分派");
  await a.waitUntil(() => sent(a, "tasks/create").length === 1);
  const body = payload(a, "tasks/create");
  expect(body).toMatchObject({ review: true, askBack: true, wake: false, quest });
  expect(body.text).toContain("ask_back");
  expect(body.text).toContain("交由用户确认");
  expect(sent(a, "send")).toHaveLength(0);
});

test("待确认的父任务默认沿用逐级验收，残余建议只能在用户确认后放弃", async () => {
  const server = setup();
  const a = await openWeb({ network: routes(server, {
    [api + "info"]: reviewServer,
    [api + "tasks/list"]: { body: { tasks: [reviewParent] } },
    [api + "tasks/create"]: r => ({ body: { ...sentTask, turn: JSON.parse(r.body!).turn, from: "lead", review: true } }),
    [api + "tasks/resume"]: { body: { ...reviewParent, state: "reviewing" } },
  }) });
  await a.press("label:技术负责人");
  await a.waitFor("分派给 工程师");
  await a.press("分派给 工程师");
  expect(a.accessibility("逐级自动验收")?.selected).toBe(true);
  await a.press("确认分派");
  await a.waitUntil(() => sent(a, "tasks/create").length === 1);
  expect(payload(a, "tasks/create")).toMatchObject({ review: true, wake: false, from: "lead", to: "worker", quest });
  await a.press("任务链");
  await a.press("查看任务 · 来自 首席执行官");
  await a.waitFor("1 项建议尚未确认分派");
  expect(sent(a, "tasks/resume")).toHaveLength(0);
  await a.press("放弃未确认的分派建议");
  await a.waitUntil(() => sent(a, "tasks/resume").length === 1);
  expect(payload(a, "tasks/resume")).toEqual({ turn: quest, waive: quest });
  expect(sent(a, "tasks/cancel")).toHaveLength(0);
});

test("追问绑定原回合和请求，自动回答期间不弹窗，上级交回用户后恢复输入", async () => {
  const task = { ...sentTask, ask: { id: "turn_input_answer", phase: "active", question: "应该核对哪个站点？", requestId: "elicit_0" } };
  const a = await openWeb({ network: routes(setup(), {
    [api + "info"]: reviewServer,
    [api + "tasks/list"]: () => ({ body: { tasks: [task] } }),
    [api + "load"]: { body: { sessionId: "worker", status: "requires_action", turnId: task.turn,
      messages: [{ turnId: task.turn, role: "user", text: task.summary }] } },
    [api + "resume"]: { body: start + frame({ type: "question", requestId: "elicit_0", title: "追问", questions: [
      { id: "ask_user_question_0", title: "ask_back", description: task.ask.question, multiple: false, options: [] },
    ] }), parts: [{ body: end, delay: 5500 }] },
    [api + "answer"]: { body: {} },
  }) });
  await a.waitFor("id:sidebar-chief >> text:回答追问");
  await a.press("label:工程师");
  await a.waitUntil(() => sent(a, "resume").length === 1);
  await a.wait(100);
  expect(a.shows("role:alertdialog")).toBe(false);
  expect(a.shows("id:sidebar >> label:工程师 >> text:等待上级回答")).toBe(true);
  task.ask.phase = "manual";
  await a.waitFor("回答成员追问");
  expect(a.shows(task.ask.question)).toBe(true);
  expect(sent(a, "answer")).toHaveLength(0);
  await a.type("回答成员追问", "预发布站点");
  await a.press("提交回答");
  await a.waitUntil(() => sent(a, "answer").length === 1);
  expect(payload(a, "answer")).toMatchObject({ sessionId: "worker", turnId: task.turn, requestId: "elicit_0",
    action: "accept", content: { ask_user_question_0: "预发布站点" } });
});

test("返工只计一项，辅助回合不再派单，详情使用原指令和最新执行结果", async () => {
  const done = {
    ...sentTask, review: true, workId: "turn_input_new", state: "completed", reworks: 1, verdict: "passed",
    evidence: "两个站点均已核对", conclusion: "交付通过", audit: { id: "turn_input_audit", phase: "completed" },
    exchanges: ["turn_input_old", "turn_input_rework"], ask: { id: "turn_input_ask", phase: "answered", question: "核对哪些站点？" },
  };
  const a = await openWeb({ network: routes(setup(), {
    [api + "info"]: reviewServer,
    [api + "tasks/list"]: { body: { tasks: [done] } },
    [api + "load"]: r => {
      const { sessionId, taskTurn } = JSON.parse(r.body!);
      if (taskTurn) return { body: { sessionId, turnId: taskTurn, taskStatus: "completed", messages: [
        { turnId: taskTurn, role: "user", text: taskTurn === done.turn ? "最初的任务" : "内部返工指令" },
        { turnId: taskTurn, role: "assistant", text: taskTurn === done.turn ? "失效的结论" : "修订后的交付" },
      ] } };
      return { body: { sessionId, status: "idle", messages: [
        { turnId: quest, role: "user", text: "核对服务" },
        { turnId: quest, role: "assistant", text: "已安排" },
        { turnId: done.exchanges[0], role: "user", text: "早期验收载荷" },
        { turnId: done.exchanges[0], role: "assistant", text: "分派给【技术负责人】：禁止派送" },
        { turnId: done.exchanges[1], role: "user", text: "早期验收载荷" },
        { turnId: done.exchanges[1], role: "assistant", text: '{"decision":"rework","reason":"**请补充第二个站点的证据**"}' },
        { turnId: done.ask.id, role: "user", text: "原始载荷" },
        { turnId: done.ask.id, role: "assistant", text: '{"answer":"预发布和生产站点"}' },
        { turnId: done.audit.id, role: "user", text: "验收载荷" },
        { turnId: done.audit.id, role: "assistant", text: '{"decision":"pass"}' },
      ] } };
    },
  }) });
  await a.press("id:sidebar-chief");
  await a.waitFor("1 / 1 已完成");
  await a.waitFor("◇  工程师的任务验收");
  expect(a.count("分派此 Quest")).toBe(1);
  expect(a.shows("分派给 技术负责人")).toBe(false);
  expect(a.shows("需人工核实")).toBe(true);
  expect(a.shows("退回返工 · **请补充第二个站点的证据**")).toBe(true);
  expect(a.shows("预发布和生产站点")).toBe(true);
  expect(a.shows('{"decision":"pass"}')).toBe(false);
  expect(a.shows("验收载荷")).toBe(false);
  await a.clear("消息");
  await a.keyboard.press("ArrowUp");
  expect(a.value("消息")).toBe("核对服务");
  await a.press("任务链");
  await a.press("查看任务 · 派给 工程师");
  await a.waitFor("最初的任务");
  for (const label of [done.evidence, done.conclusion, "修订后的交付"]) expect(a.shows("role:dialog >> text:" + label)).toBe(true);
  expect(a.shows("失效的结论")).toBe(false);
  await a.press("引用结果到输入框");
  expect(a.value("消息")).toContain("修订后的交付");
  expect(a.value("消息")).not.toContain("内部返工指令");
  expect(sent(a, "tasks/create")).toHaveLength(0);
});

test("验收暂停不计为完成，重验与取消都使用原任务标识，不重发成员任务", async () => {
  const task = { ...sentTask, state: "paused", review: true, workId: "turn_input_revision",
    reason: "缺少交付证据", ask: { id: "turn_input_handoff", phase: "manual", question: "站点是哪个？" } };
  const a = await openWeb({ network: routes(setup(), {
    [api + "info"]: reviewServer,
    [api + "tasks/list"]: () => ({ body: { tasks: [task] } }),
    [api + "tasks/resume"]: () => ({ body: { ...task, state: "reviewing" } }),
    [api + "tasks/cancel"]: () => {
      task.state = "cancelled";
      return { body: task };
    },
  }) });
  await a.press("id:sidebar-chief");
  await a.waitFor("0 / 1 已完成");
  await a.press("查看分派结果 工程师");
  await a.waitFor("缺少交付证据");
  expect(a.shows("成员追问 · 已转人工处理")).toBe(true);
  await a.press("重新验收");
  await a.waitUntil(() => sent(a, "tasks/resume").length === 1);
  expect(payload(a, "tasks/resume")).toEqual({ turn: task.turn });
  await a.wait(700);
  await a.press("查看分派结果 工程师");
  await a.press("取消验收");
  await a.waitUntil(() => sent(a, "tasks/cancel").length === 1);
  expect(payload(a, "tasks/cancel")).toEqual({ turn: task.turn });
  expect(sent(a, "send")).toHaveLength(0);
  expect(sent(a, "tasks/create")).toHaveLength(0);
});

test("同一成员多项受阻时须指定替换哪一项，普通再派单不替换任何子任务", async () => {
  const child = { ...sentTask, from: "lead", parent: reviewParent.turn, review: true, state: "failed" };
  const first = { ...child, turn: "turn_input_11111111", summary: "检查登录" };
  const second = { ...child, turn: "turn_input_22222222", summary: "检查退出", state: "cancelled" };
  const tasks = [
    { ...reviewParent, children: { total: 2, blocked: 2, missing: 0, passed: 0 } }, first, second,
    { ...child, turn: "turn_input_33333333", supersededBy: first.turn },
    { ...child, turn: "turn_input_44444444", parent: "another" },
    { ...child, turn: "turn_input_55555555", to: "math" },
  ];
  const a = await openWeb({ network: routes(setup(), {
    [api + "info"]: reviewServer,
    [api + "tasks/list"]: { body: { tasks } },
    [api + "tasks/create"]: r => ({ body: { ...child, turn: JSON.parse(r.body!).turn, state: "queued" } }),
  }) });
  await a.press("label:技术负责人");
  await a.waitFor("分派此 Quest");
  for (let n = 0; n < 2; ++n) {
    await a.press("分派此 Quest");
    await a.press("role:dialog >> label:工程师");
    await a.waitFor("替换受阻任务 · 11111111");
    expect(a.shows("失败 · 检查登录")).toBe(true);
    expect(a.shows("已停止 · 检查退出")).toBe(true);
    for (const id of ["33333333", "44444444", "55555555"]) expect(a.shows("替换受阻任务 · " + id)).toBe(false);
    expect(a.accessibility("替换受阻任务 · 11111111")?.selected).toBe(false);
    expect(a.accessibility("替换受阻任务 · 22222222")?.selected).toBe(false);
    if (n === 1) {
      await a.press("替换受阻任务 · 11111111");
      await a.press("替换受阻任务 · 22222222");
      expect(a.accessibility("替换受阻任务 · 11111111")?.selected).toBe(false);
      expect(a.accessibility("替换受阻任务 · 22222222")?.selected).toBe(true);
    }
    await a.press("确认分派");
    await a.waitUntil(() => sent(a, "tasks/create").length === n + 1);
    const body = payload(a, "tasks/create");
    if (n === 0) expect("replaces" in body).toBe(false);
    else expect(body.replaces).toBe(second.turn);
  }
});

const autoServer = { headers: webHeaders, body: { ...reviewServer.body, autonomous: true } };
const planJSON = '{"assignments":[{"to":"A1","task":"发布核对"}]}';
const planReceipt = { from: "boss", quest, project: "super", state: "dispatched" };

test("自主分派仅授权本次 CEO 需求和选定项目，其他消息仍走原来的手动分派", async () => {
  let input = "";
  const server = setup();
  const a = await openWeb({ network: routes(server, {
    [api + "info"]: autoServer,
    [api + "tasks/list"]: () => ({ body: { tasks: input ? [
      { ...sentTask, autonomous: true, quest: input, root: input, to: "lead", state: "queued", summary: "发布核对" },
    ] : [], plans: input ? [{ ...planReceipt, quest: input }] : [] } }),
    [api + "send"]: r => {
      const body = JSON.parse(r.body!);
      if (body.autonomous) input = "turn_input_" + body.turnId;
      return { body: frame({ type: "session", sessionId: "boss" }) +
        frame({ type: "done", sessionId: "boss", stopReason: "end_turn", text: body.autonomous ? planJSON : "正常回复" }) };
    },
  }) });
  await a.press("label:技术负责人");
  expect(a.shows("自主分派")).toBe(false);
  await a.press("id:sidebar-chief");
  await a.waitFor("自主分派");
  expect(a.accessibility("自主分派")?.selected).toBe(false);
  await a.press("自主分派");
  await a.waitFor("仅本次自主分派 · 请选择项目");
  await a.press("发送");
  expect(sent(a, "send")).toHaveLength(0);
  await a.press("选择项目 SuperAgent");
  await a.waitFor("仅本次自主分派 · SuperAgent");
  await a.press("发送");
  await a.waitFor("技术负责人 · 发布核对");
  expect(payload(a, "send")).toMatchObject({ sessionId: "boss", autonomous: "super", text: "原有提纲" });
  expect(a.shows(planJSON)).toBe(false);
  expect(a.shows("查看分派结果 技术负责人")).toBe(true);
  expect(a.shows("分派任务")).toBe(false);
  expect(sent(a, "tasks/create")).toHaveLength(0);
  await a.type("消息", "继续跟进");
  await a.press("发送");
  await a.waitFor("正常回复");
  expect(payload(a, "send").autonomous).toBe(undefined);
  expect(payload(a, "send").text).toContain("只有用户确认后");
  expect(a.shows("分派任务")).toBe(true);
});

test("只有一个团队时自动选中，切换会话和手动取消都不会沿用自主分派授权", async () => {
  const server = setup();
  server.workspace!.sessions.math.archived = true;
  const a = await openWeb({ network: routes(server, {
    [api + "info"]: autoServer, [api + "tasks/list"]: { body: { tasks: [], plans: [] } },
  }) });
  await a.press("id:sidebar-chief");
  await a.press("自主分派");
  await a.waitFor("仅本次自主分派 · SuperAgent");
  await a.press("取消自主分派");
  expect(a.shows("仅本次自主分派 · SuperAgent")).toBe(false);
  await a.press("自主分派");
  await a.press("label:技术负责人");
  await a.press("id:sidebar-chief");
  expect(a.shows("仅本次自主分派 · SuperAgent")).toBe(false);
  expect(sent(a, "send")).toHaveLength(0);
});

test("计划与最终交付按真实回合关联，重载后保留交付正文且不会再次分派", async () => {
  const task = { ...sentTask, autonomous: true, root: quest, returnId: "turn_input_r", returnState: "completed",
    state: "completed", review: true, verdict: "passed" };
  const a = await openWeb({ network: routes(setup(), {
    [api + "info"]: autoServer,
    [api + "tasks/list"]: { body: { tasks: [task], plans: [planReceipt] } },
    [api + "load"]: { body: { sessionId: "boss", status: "idle", messages: [
      { role: "user", text: "制定发布计划", turnId: quest },
      { role: "assistant", text: planJSON, turnId: quest },
      { role: "user", text: "内部汇总请求", turnId: task.returnId },
      { role: "assistant", text: "发布检查全部通过", turnId: task.returnId },
    ] } },
  }) });
  await a.press("id:sidebar-chief");
  await a.waitFor("◇  首席交付");
  await a.waitFor("发布检查全部通过");
  expect(a.shows("工程师 · 核对约定")).toBe(true);
  expect(a.shows("内部汇总请求")).toBe(false);
  expect(a.shows(planJSON)).toBe(false);
  expect(a.shows("分派此 Quest")).toBe(false);
  expect(a.shows("分派任务")).toBe(false);
  expect(sent(a, "tasks/create")).toHaveLength(0);
});

test("自主计划未派出时原 Quest 显示原因，允许改为手动，不猜测模型给出的接收人", async () => {
  const a = await openWeb({ network: routes(setup(), {
    [api + "info"]: autoServer,
    [api + "tasks/list"]: { body: { tasks: [], plans: [{ ...planReceipt, state: "failed", reason: "成员不存在" }] } },
  }) });
  await a.press("id:sidebar-chief");
  await a.waitFor("自主分派未完成 · 成员不存在");
  await a.press("分派此 Quest");
  await a.waitFor("role:dialog >> label:工程师");
  expect(sent(a, "tasks/create")).toHaveLength(0);
});

test("自主分派的上级任务打开详情精确读取 CEO 最终交付，禁用子项派单 JSON", async () => {
  const parent = { ...sentTask, to: "lead", state: "completed", autonomous: true, root: quest,
    review: true, verdict: "passed", children: { total: 1, passed: 1, missing: 0, blocked: 0 },
    returnId: "turn_input_finished", returnState: "completed" };
  const child = { ...parent, quest: parent.turn, parent: parent.turn, from: "lead", to: "worker",
    turn: "turn_input_child", returnId: undefined, returnState: "read", children: undefined };
  const a = await openWeb({ network: routes(setup(), {
    [api + "info"]: autoServer,
    [api + "tasks/list"]: { body: { tasks: [parent, child], plans: [{ ...planReceipt, state: "completed" }] } },
    [api + "load"]: r => {
      const { sessionId, taskTurn } = JSON.parse(r.body!);
      const turnId = taskTurn ?? quest;
      const messages = [
        { role: "user", turnId, text: "交付清单" },
        { role: "assistant", turnId, text: turnId === parent.returnId ? "最终交付结果" : planJSON },
      ];
      return { body: { sessionId, status: "idle", turnId, taskStatus: "completed", messages } };
    },
  }) });
  await a.press("id:sidebar-chief");
  await a.press("查看分派结果 技术负责人");
  await a.waitFor("首席交付");
  await a.waitFor("最终交付结果");
  expect(sent(a, "load").some(r => {
    const b = JSON.parse(r.body!);
    return b.sessionId === "boss" && b.taskTurn === parent.returnId;
  })).toBe(true);
  expect(a.shows(planJSON)).toBe(false);
});

test("自主任务中断后显示失败原因，保留已停止的任务行及手动恢复入口", async () => {
  const a = await openWeb({ network: routes(setup(), {
    [api + "info"]: autoServer,
    [api + "tasks/list"]: { body: {
      tasks: [{ ...sentTask, autonomous: true, root: quest, state: "cancelled" }],
      plans: [{ ...planReceipt, state: "failed", reason: "一项任务被取消" }],
    } },
  }) });
  await a.press("id:sidebar-chief");
  await a.waitFor("自主分派未完成 · 一项任务被取消");
  expect(a.shows("分派此 Quest")).toBe(true);
  expect(a.shows("查看分派结果 工程师")).toBe(true);
  expect(sent(a, "tasks/create")).toHaveLength(0);
});
