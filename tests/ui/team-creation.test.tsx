import { expect, test, type App } from "nsh/test";
import { membersProblem } from "../../src/state/team";
import { endpoint, network, openWeb, sent, workspaceServer } from "./helpers";

test("模板成员共用名称和职责校验，名称在同组去空格后唯一", () => {
  const lead = { name: "项目负责人", role: "协调开发", lead: true };
  expect(membersProblem([])).toBe("");
  expect(membersProblem([lead, { name: "工程师", role: "" }])).toBe("");
  expect(membersProblem([lead, { name: " 项目负责人 ", role: "交付" }])).toContain("重复");
  for (const name of [" ", "首席执行官", "名\n称", "人".repeat(41)])
    expect(membersProblem([{ name, role: "" }])).toBeTruthy();
  expect(membersProblem([{ ...lead, role: "人".repeat(501) }])).toContain("职责说明");
});

const api = "POST " + endpoint;
const project = "发布演练";
const lead = "项目负责人";
const engineer = "全栈工程师";
const qa = "质量与发布工程师";

async function create(a: App, git?: string) {
  await a.press("id:sidebar >> label:新建项目");
  await a.type("项目名称", project);
  await a.waitFor("软件研发");
  await a.press("软件研发");
  if (git) {
    await a.press("展开 Git 绑定");
    await a.type("Git 仓库地址", git);
  }
  await a.press("创建项目");
}

test("模板创建中断保留已保存的会话，原地重试沿用创建标识且仅补齐剩余成员", async () => {
  const server = workspaceServer();
  let attempt = 0;
  const a = await openWeb({ network: network({
    [api + "prepare"]: () => ++attempt === 2
      ? { status: 503, body: { error: "响应中断" } }
      : { body: { sessionId: "new-" + attempt } },
  }, server) });
  await create(a);
  await a.waitFor("继续创建");
  const id = server.workspace!.projects.find((p) => p.title === project)!.id;
  expect(server.workspace!.sessions["new-1"]).toMatchObject({ project: id, member: { name: lead, lead: true } });
  expect(a.shows("id:project-workspace-form")).toBe(true);
  expect(sent(a, "prepare")).toHaveLength(2);
  await a.press("继续创建");
  await a.waitUntil(() => a.accessibility("id:sidebar >> label:" + lead)?.selected === true);
  const requests = sent(a, "prepare");
  expect(requests.map((r) => JSON.parse(r.body!))).toEqual([lead, engineer, engineer, qa].map((title) => ({ title })));
  const keys = requests.map((r) => Object.entries(r.headers).find(([k]) => k.toLowerCase() === "idempotency-key")?.[1]);
  expect(keys[1]).toBeTruthy();
  expect(keys[1]).toBe(keys[2]);
  expect(new Set(keys).size).toBe(3);
  expect(server.workspace!.projects.filter((p) => p.title === project)).toHaveLength(1);
  expect(Object.values(server.workspace!.sessions).filter((s) => s.project === id).map((s) => s.member?.name))
    .toEqual([lead, engineer, qa]);
  expect(sent(a, "send")).toHaveLength(0);
});

test("模板创建收到已归属其他项目的会话时保留原归属并停止后续请求", async () => {
  const server = workspaceServer();
  const original = server.workspace!.sessions["example-3"];
  const a = await openWeb({ network: network({
    [api + "prepare"]: { body: { sessionId: "example-3" } },
  }, server) });
  await create(a);
  await a.waitFor("继续创建");
  expect(server.workspace!.sessions["example-3"]).toEqual(original);
  expect(sent(a, "prepare")).toHaveLength(1);
  expect(sent(a, "send")).toHaveLength(0);
});

test("Git 模板先创建空会话，首轮请求才准备项目工作树，未克隆就绪时不发消息", async () => {
  const server = workspaceServer();
  let n = 0;
  const a = await openWeb({ network: network({
    [api + "git/clone"]: (r) => ({ body: { ...JSON.parse(r.body!), status: "queued", updatedAt: 1 } }),
    [api + "prepare"]: (r) => JSON.parse(r.body!).sessionId
      ? { status: 409, body: { error: "正在克隆" } }
      : { body: { sessionId: "new-" + ++n } },
  }, server) });
  await create(a, "https://github.com/acme/demo");
  await a.waitUntil(() => a.accessibility("id:sidebar >> label:" + lead)?.selected === true);
  await a.waitUntil(() => sent(a, "git/clone").length === 1);
  const id = server.workspace!.projects.find((p) => p.title === project)!.id;
  expect(sent(a, "prepare").map((r) => JSON.parse(r.body!))).toEqual([lead, engineer, qa].map((title) => ({ title })));
  expect(sent(a, "send")).toHaveLength(0);
  await a.type("消息", "开始审查");
  await a.press("发送");
  await a.waitUntil(() => sent(a, "prepare").length === 4);
  expect(JSON.parse(sent(a, "prepare")[3].body!)).toEqual({ sessionId: "new-1", projectId: id });
  expect(sent(a, "send")).toHaveLength(0);
});

test("切换模板保留每组修改，创建时只提交选中成员，编辑时不重新套用模板", async () => {
  const server = workspaceServer();
  let seq = 0;
  const a = await openWeb({ network: network({
    [api + "prepare"]: () => ({ body: { sessionId: "person-" + ++seq } }),
  }, server) });
  await a.press("id:sidebar >> label:新建项目");
  await a.type("项目名称", project);
  await a.waitFor("软件研发");
  await a.press("软件研发");
  expect(a.value("项目说明")).toBe("核对实现和验证结果。");
  await a.press("编辑 全栈工程师");
  await a.clear("职责说明");
  await a.type("职责说明", "编写接口测试");
  await a.press("收起");
  await a.press("移除 质量与发布工程师");
  await a.press("调研分析");
  expect(a.value("项目说明")).toBe("给出来源和日期。");
  await a.clear("项目说明");
  await a.type("项目说明", "检查交付条件");
  await a.press("软件研发");
  expect(a.shows("编写接口测试")).toBe(true);
  expect(a.shows("编辑 质量与发布工程师")).toBe(false);
  expect(a.value("项目说明")).toBe("检查交付条件");
  expect(sent(a, "prepare")).toHaveLength(0);
  await a.press("添加 Agent");
  await a.type("成员名称", engineer);
  expect(a.shows("成员名称「全栈工程师」重复")).toBe(true);
  await a.press("移除");
  await a.press("创建项目");
  await a.waitUntil(() => a.accessibility("id:sidebar >> label:" + lead)?.selected === true);
  expect(sent(a, "prepare")).toHaveLength(2);
  expect(server.workspace!.sessions["person-2"].member).toEqual({ name: engineer, role: "编写接口测试" });
  expect(sent(a, "send")).toHaveLength(0);
  await a.press("返回项目");
  await a.press("编辑项目说明与 Git 绑定");
  expect(a.value("项目说明")).toBe("检查交付条件");
  expect(a.shows("软件研发")).toBe(false);
  await a.press("保存更改");
  expect(sent(a, "prepare")).toHaveLength(2);
  expect(sent(a, "templates")).toHaveLength(1);
});

test("模板读取失败时仍可在手机上定义 Agent，第一位默认首席可取消", async () => {
  const server = workspaceServer();
  const a = await openWeb({ width: 390, height: 844, network: network({
    [api + "templates"]: { status: 503, body: { error: "暂不可用" } },
  }, server) });
  await a.press("打开侧栏");
  await a.press("id:sidebar >> label:新建项目");
  await a.waitFor("重新读取");
  await a.type("项目名称", "中文校样");
  await a.press("添加 Agent");
  await a.type("成员名称", "校对");
  await a.type("职责说明", "核实引用");
  expect(a.accessibility("label:设为项目首席")?.selected).toBe(true);
  await a.press("设为项目首席");
  expect(a.layout("label:创建项目")?.clipped).toBe(false);
  await a.press("创建项目");
  await a.waitFor("id:conversation-title");
  expect(server.workspace!.sessions["session-a"].member).toEqual({ name: "校对", role: "核实引用" });
  expect(sent(a, "prepare")).toHaveLength(1);
  expect(sent(a, "send")).toHaveLength(0);
});
