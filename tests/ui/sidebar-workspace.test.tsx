import { expect, test } from "nsh/test";
import { done, endpoint, fixture, frame, network, openWeb, sent, started, workspaceServer } from "./helpers";

test("侧栏搜索显示当前平台的快捷键，窄屏选择会话后收起抽屉", async () => {
  const a = await openWeb();
  const row = "id:sidebar >> label:搜索会话";
  await a.hover(row);
  await a.waitUntil(() => a.shows("text:搜索会话 · Ctrl+K") || a.shows("text:搜索会话 · ⌘K"));
  await a.press(row);
  await a.waitFor("搜索内容");
  await a.keyboard.press("escape");
  expect(a.shows("搜索内容")).toBe(false);

  const phone = await openWeb({ width: 390, height: 844 });
  await phone.press("打开侧栏");
  await phone.press("id:sidebar >> label:架构审查报告");
  await phone.waitFor("依赖检查完毕。");
  expect(phone.shows("工作台侧栏")).toBe(false);
});

test("旧工作区中的团队成员字段按普通会话读取，不再显示首席执行官", async () => {
  const w = fixture();
  (w.sessions as Record<string, unknown>) = {
    director: { project: "", chief: true },
    "example-5": { project: "super", member: { name: "架构师", role: "负责设计", lead: true } },
    "example-6": { project: "super", member: { name: "发布工程师", role: "验收发布" } },
  };
  const a = await openWeb({ network: network({}, workspaceServer(w)) });
  expect(a.shows("id:sidebar >> label:SuperAgent >> text:2")).toBe(true);
  expect(a.shows("首席执行官")).toBe(false);
  expect(a.shows("id:sidebar >> label:架构审查报告")).toBe(true);
  expect(a.shows("id:sidebar >> label:测试修复计划")).toBe(true);
  expect(a.shows("id:sidebar >> text:首席")).toBe(false);
  expect(sent(a, "load")).toHaveLength(0);
  await a.press("id:sidebar >> label:架构审查报告");
  await a.waitFor("依赖检查完毕。");
});

test("短屏抽屉中新建项目和底部设置可直接使用", async () => {
  const w = fixture();
  w.sessions = {};
  const a = await openWeb({ width: 320, height: 568, network: network({}, workspaceServer(w)) });
  await a.press("打开侧栏");
  const sidebar = "id:sidebar >> label:";
  for (const label of ["更多", "搜索会话", "会话管理", "新建会话", "收起侧栏",
    "新建项目", "MCP 插件", "连接设置", "个人设置"]) {
    expect(a.layout(sidebar + label)).toMatchObject({ clipped: false, hidden: false });
  }
  await a.press(sidebar + "会话管理");
  await a.waitFor("id:sessions-workspace");
  expect(a.shows("工作台侧栏")).toBe(false);
  await a.press("打开侧栏");
  await a.press(sidebar + "新建项目");
  await a.waitFor("id:project-workspace-form");
  expect(a.shows("工作台侧栏")).toBe(false);
  expect(sent(a, "prepare")).toHaveLength(0);
});

test("从项目打开第七个会话会展开分组，手动折叠后输入不会重新展开", async () => {
  const w = fixture();
  w.sessions = {};
  const sessions = Array.from({ length: 7 }, (_, i) => {
    const id = "design-" + (i + 1);
    w.sessions[id] = { project: "super", position: i };
    return { sessionId: id, title: "设计师 " + (i + 1), updatedAt: new Date(1234567890000 + i).toISOString() };
  });
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "list"]: { body: { sessions } },
    ["POST " + endpoint + "load"]: (r) => {
      const { sessionId } = JSON.parse(r.body ?? "{}");
      return { body: {
        sessionId, status: "idle",
        messages: sessionId === "design-7" ? [{ role: "user", text: "负责模块 7" }] : [],
      } };
    },
  }, workspaceServer(w)) });
  const last = "id:sidebar >> label:设计师 7";
  expect(a.shows(last)).toBe(false);
  await a.press("折叠 SuperAgent");
  await a.press("打开 设计师 7");
  await a.waitFor(last);
  expect(a.accessibility(last)?.selected).toBe(true);
  await a.press("折叠 SuperAgent");
  await a.type("消息", "保留手动折叠");
  expect(a.shows(last)).toBe(false);
  expect(a.shows("展开 SuperAgent")).toBe(true);
});

test("侧栏区分项目草稿、会话草稿和附件，模型偏好不产生草稿", async () => {
  const workspace = fixture();
  workspace.drafts = {
    "p:super": { text: "", sources: [], model: "alpha" },
    "t:example-5": { text: "", sources: ["nsh"] },
  };
  const a = await openWeb({ network: network({}, workspaceServer(workspace)) });
  const badge = (label: string) => a.shows("id:sidebar >> label:" + label + " >> text:草稿");
  expect(badge("SuperAgent")).toBe(false);
  expect(badge("架构审查报告")).toBe(true);
  await a.type("消息", "新起草的任务");
  expect(badge("SuperAgent")).toBe(true);
  await a.press("id:sidebar >> label:测试修复计划");
  await a.waitFor("先复现失败。");
  expect(badge("测试修复计划")).toBe(false);
  await a.type("消息", "草稿留在原会话");
  expect(badge("测试修复计划")).toBe(true);
  await a.clear("消息");
  expect(badge("测试修复计划")).toBe(false);
  expect(badge("SuperAgent")).toBe(true);
  expect(sent(a, "send")).toHaveLength(0);
});

test("进行中的会话同时显示执行状态和待发状态，取回后恢复草稿标记", async () => {
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "send"]: { body: started, parts: [{ body: done("已完成"), delay: 6000 }] },
  }) });
  await a.type("消息", "检查版本");
  await a.press("发送");
  await a.waitFor("停止生成");
  await a.type("消息", "下一步");
  await a.press("加入队列");
  expect(a.shows("id:sidebar >> text:生成中")).toBe(true);
  expect(a.shows("id:sidebar >> text:待发")).toBe(true);
  await a.press("取回待发");
  expect(a.shows("id:sidebar >> text:待发")).toBe(false);
  expect(a.shows("id:sidebar >> text:草稿")).toBe(true);
  await a.wait(6200);
  expect(a.shows("id:sidebar >> text:生成中")).toBe(false);
  expect(sent(a, "send")).toHaveLength(1);
});

test("授权请求到达时侧栏显示待确认，展示状态不替用户作答", async () => {
  const permission = frame({
    type: "permission", requestId: "r1", title: "写入新文件",
    options: [
      { id: "approve", name: "允许本次", kind: "allow_once" },
      { id: "deny", name: "拒绝本次", kind: "reject_once" },
    ],
  });
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "send"]: { body: started + permission, parts: [{ body: done("完成"), delay: 6000 }] },
  }) });
  await a.type("消息", "新建笔记");
  await a.press("发送");
  await a.waitFor("仅允许本次");
  expect(a.shows("id:sidebar >> text:待确认")).toBe(true);
  expect(a.shows("id:sidebar >> text:生成中")).toBe(false);
  expect(sent(a, "permission")).toHaveLength(0);
});
