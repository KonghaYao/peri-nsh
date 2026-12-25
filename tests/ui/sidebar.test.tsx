import { expect, test, type App } from "nsh/test";
import { endpoint, fixture, network, openWeb, workspaceKey, workspaceServer } from "./helpers";

function setup() {
  const workspace = fixture();
  workspace.projects = [
    { id: "super", title: "研发", instructions: "" },
    { id: "design", title: "产品", instructions: "" },
    { id: "empty", title: "空项目", instructions: "" },
  ];
  workspace.sessions = {
    spec: { project: "super" },
    log: { project: "super" },
    ops: { project: "design" },
  };
  const sessions = [
    { sessionId: "spec", title: "需求记录", updatedAt: "2026-01-09T10:00:00Z" },
    { sessionId: "log", title: "版本日志", updatedAt: "2026-01-08T10:00:00Z" },
    { sessionId: "ops", title: "上线准备", updatedAt: "2026-01-07T10:00:00Z" },
  ];
  const server = workspaceServer(workspace);
  return { server, network: network({ ["POST " + endpoint + "list"]: { body: { sessions } } }, server) };
}

function bounds(a: App, name: string) {
  const box = a.layout("label:" + name + " >> nth=0");
  if (!box) throw Error("未显示 " + name);
  return box;
}

function dy(a: App, from: string, to: string) {
  const center = (name: string) => {
    const box = bounds(a, name);
    return box.y + box.height / 2;
  };
  return center(to) - center(from);
}

test("唯一项目和唯一可见会话没有整理入口，仍能直接打开会话", async () => {
  const workspace = fixture();
  workspace.projects = workspace.projects.filter(p => p.id === "super");
  workspace.sessions = {
    "example-2": { project: "super" },
    "example-5": { project: "super", archived: true },
  };
  const a = await openWeb({ network: network({}, workspaceServer(workspace)) });
  const title = "Peri登录对接问题";
  for (const name of ["SuperAgent", title]) {
    expect(a.shows("整理 " + name)).toBe(false);
    await a.rightClick("id:sidebar >> label:" + name);
    expect(a.shows("移动 " + name)).toBe(false);
  }
  await a.press("id:sidebar >> label:" + title);
  await a.waitFor("先检查本地回调。");
});

test("仅一个项目时仍可整理同项目的多条会话", async () => {
  const workspace = fixture();
  workspace.projects = workspace.projects.filter(p => p.id === "super");
  const a = await openWeb({ network: network({}, workspaceServer(workspace)) });
  expect(a.shows("整理 SuperAgent")).toBe(false);
  await a.press("整理 Peri登录对接问题");
  await a.press("上移");
  expect(dy(a, "Peri登录对接问题", "Peri无头OAuth回调计划网")).toBeGreaterThan(0);
});

test("拖动会话显示插入位置，放下后保存顺序并允许移到空项目", async () => {
  const config = setup();
  const a = await openWeb({ network: config.network });
  expect(a.shows("折叠 空项目")).toBe(false);
  await a.dragAndHold("label:版本日志", { y: dy(a, "版本日志", "需求记录") - 8 });
  expect(a.shows("插入位置")).toBe(true);
  expect(dy(a, "版本日志", "需求记录")).toBeLessThan(0);
  await a.drop();
  expect(dy(a, "版本日志", "需求记录")).toBeGreaterThan(0);
  expect(a.shows("插入位置")).toBe(false);
  await a.drag("label:需求记录", { y: dy(a, "需求记录", "空项目") });
  expect(a.shows("折叠 空项目")).toBe(true);
  expect(dy(a, "空项目", "需求记录")).toBeGreaterThan(0);
  await a.wait(220);
  const saved = config.server.workspace!;
  expect(saved.sessions.spec.project).toBe("empty");
  expect(saved.sessions.log.position).toBe(0);
  expect(a.storage()[workspaceKey]).toBe(undefined);
  const b = await openWeb({ network: config.network });
  expect(dy(b, "空项目", "需求记录")).toBeGreaterThan(0);
});

test("项目拖动携带子会话，拖出列表取消，菜单同样可重排和移动", async () => {
  const a = await openWeb({ network: setup().network });
  await a.drag("label:产品", { y: dy(a, "产品", "研发") - 6 });
  expect(dy(a, "产品", "上线准备")).toBeGreaterThan(0);
  expect(dy(a, "上线准备", "研发")).toBeGreaterThan(0);
  await a.drag("label:产品", { x: 300, y: 110 });
  expect(dy(a, "上线准备", "研发")).toBeGreaterThan(0);
  await a.press("整理 产品");
  await a.press("下移");
  expect(dy(a, "研发", "产品")).toBeGreaterThan(0);
  await a.rightClick("label:上线准备");
  expect(a.shows("上移")).toBe(false);
  expect(a.shows("下移")).toBe(false);
  await a.press("label:移动 上线准备 >> label:空项目");
  expect(dy(a, "空项目", "上线准备")).toBeGreaterThan(0);
});

test("拖动分栏即时调整宽度，折叠和宽度在重新打开后保留", async () => {
  const config = setup();
  const a = await openWeb({ network: config.network });
  const before = bounds(a, "工作台侧栏").width;
  await a.dragAndHold("调整侧栏宽度", { x: 56 });
  expect(bounds(a, "工作台侧栏").width).toBe(before + 56);
  await a.drop();
  await a.press("收起侧栏");
  await a.wait(220);
  const b = await openWeb({ network: config.network });
  expect(b.shows("工作台侧栏")).toBe(false);
  await b.press("打开侧栏");
  expect(bounds(b, "工作台侧栏").width).toBe(before + 56);
  await b.drag("调整侧栏宽度", { x: -200 });
  expect(bounds(b, "工作台侧栏").width).toBe(224);
});

test("Escape 撤销拖动预览，松开鼠标不会继续提交", async () => {
  const a = await openWeb({ network: setup().network });
  await a.dragAndHold("label:版本日志", { y: dy(a, "版本日志", "需求记录") - 8 });
  expect(a.shows("插入位置")).toBe(true);
  await a.keyboard.press("escape");
  expect(a.shows("插入位置")).toBe(false);
  await a.drop();
  expect(dy(a, "需求记录", "版本日志")).toBeGreaterThan(0);
  const width = bounds(a, "工作台侧栏").width;
  await a.dragAndHold("调整侧栏宽度", { x: 38 });
  await a.keyboard.press("escape");
  await a.drop();
  expect(bounds(a, "工作台侧栏").width).toBe(width);
});

test("侧栏最窄时仍能折叠项目、打开会话并从同一项目新建聊天", async () => {
  const a = await openWeb({ network: setup().network, width: 840, height: 660 });
  await a.drag("调整侧栏宽度", { x: -160 });
  const rail = bounds(a, "工作台侧栏");
  expect(rail.width).toBe(224);
  expect(a.shows("text:Ki")).toBe(true);
  await a.press("折叠 研发");
  expect(a.shows("label:需求记录")).toBe(false);
  await a.press("展开 研发");
  await a.press("label:需求记录");
  await a.waitFor("分享聊天");
  for (const name of ["更多", "搜索会话", "收起侧栏", "MCP 管理", "资料空间", "新建项目", "连接设置", "个人设置"]) {
    const item = bounds(a, name);
    expect(item.clipped).toBe(false);
    expect(item.x + item.width <= rail.x + rail.width).toBe(true);
  }
  await a.press("新建会话");
  expect(a.shows("分享聊天")).toBe(false);
  expect(a.shows("打开 需求记录")).toBe(true);
});
