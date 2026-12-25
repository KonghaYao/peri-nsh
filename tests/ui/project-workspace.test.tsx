import { expect, test } from "nsh/test";
import { endpoint, fixture, network, openWeb, payload, sent, workspaceServer } from "./helpers";

test("新建项目插画随可用高度收起，输入、创建和返回项目不受影响", async () => {
  const a = await openWeb();
  const notebook = "id:project-workspace-form >> id:spot-notebook";
  expect(a.shows("id:spot-birds")).toBe(false);
  await a.press("id:sidebar >> label:新建项目");
  expect(a.layout(notebook)).toMatchObject({ clipped: false, hidden: false });
  await a.type("项目名称", "春季走访");
  await a.setViewport(839, 740);
  expect(a.shows(notebook)).toBe(false);
  expect(a.layout("label:创建项目")?.clipped).toBe(false);
  await a.setViewport(390, 700);
  expect(a.shows(notebook)).toBe(false);
  expect(a.value("项目名称")).toBe("春季走访");
  await a.press("创建项目");
  await a.setViewport(1280, 800);
  await a.waitFor("id:spot-birds");
  expect(a.shows("只有选中的资料会随消息发送。")).toBe(true);
  await a.type("消息", "列出访谈提纲");
  await a.press("编辑项目说明与 Git 绑定");
  expect(a.value("项目名称")).toBe("春季走访");
  expect(a.shows(notebook)).toBe(false);
  await a.keyboard.press("escape");
  expect(a.value("消息")).toBe("列出访谈提纲");
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(a.shows("id:spot-birds")).toBe(false);
});

test("历史确认无消息才显示插画，加载、出错和会话内查找时隐藏", async () => {
  let attempts = 0;
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "load"]: () => ++attempts === 1
      ? { status: 503, delay: 600, body: { error: "历史读取失败" } }
      : { body: { sessionId: "example-5", status: "idle", messages: [] } },
  }) });
  await a.press("打开 架构审查报告");
  await a.waitFor("正在从 Peri 读取历史…");
  expect(a.shows("id:spot-birds")).toBe(false);
  await a.waitFor("重试读取历史");
  expect(a.shows("id:spot-birds")).toBe(false);
  await a.press("重试读取历史");
  await a.waitFor("id:spot-birds");
  await a.press("查找当前聊天");
  expect(a.shows("id:spot-birds")).toBe(false);
  await a.press("关闭查找");
  expect(a.shows("id:spot-birds")).toBe(true);
});

test("移除最后一个项目后，无项目、无会话和无归档各显示对应插画", async () => {
  const w = fixture();
  w.projects = w.projects.filter((p) => p.id === w.project);
  const a = await openWeb({ network: network({}, workspaceServer(w)) });
  await a.press("项目选项");
  await a.press("移除项目");
  await a.press("确认移除项目");
  await a.waitFor("id:spot-sail");
  await a.press("id:sidebar >> label:个人设置");
  await a.press("id:settings-workspace >> label:Peri 会话");
  expect(a.shows("id:sessions-workspace >> id:spot-birds")).toBe(true);
  await a.press("id:sessions-workspace >> label:已归档");
  expect(a.shows("id:sessions-workspace >> id:spot-letters")).toBe(true);
});

test("项目说明、引用和文字草稿跟随所属项目，发出前允许预览和撤回", async () => {
  const w = fixture();
  w.projects[1].instructions = "先复核输入再提交";
  const a = await openWeb({ network: network({}, workspaceServer(w)) });
  expect(a.shows("先复核输入再提交")).toBe(true);
  await a.press("编辑项目说明与 Git 绑定");
  expect(a.value("项目说明")).toBe("先复核输入再提交");
  await a.keyboard.press("escape");
  await a.type("消息", "整理要点");
  await a.press("项目来源");
  await a.press("引用 Native Shell");
  expect(a.shows("取消引用 Native Shell")).toBe(true);
  expect(a.shows("移除引用 Native Shell")).toBe(true);
  await a.press("取消引用 Native Shell");
  expect(a.shows("移除引用 Native Shell")).toBe(false);
  await a.press("引用 Native Shell");
  await a.press("id:sidebar >> label:Math Agent");
  expect(a.value("消息")).toBe("");
  expect(a.shows("移除引用 Native Shell")).toBe(false);
  await a.press("id:sidebar >> label:SuperAgent");
  expect(a.value("消息")).toBe("整理要点");
  expect(a.shows("移除引用 Native Shell")).toBe(true);
  await a.press("Native Shell");
  await a.waitFor("来源详情");
  await a.keyboard.press("escape");
  expect(sent(a, "send")).toHaveLength(0);
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(payload(a, "send").text).toContain("先复核输入再提交");
  expect(payload(a, "send").text).toContain("https://nsh.dev/");
});

test("新项目可以先保存资料或起草请求，不自动附加或发送", async () => {
  const w = fixture();
  w.sessions = {};
  w.sources = [];
  const a = await openWeb({ width: 390, height: 844, network: network({}, workspaceServer(w)) });
  expect(a.layout("id:spot-birds")).toMatchObject({ clipped: false, hidden: false });
  await a.press("添加项目说明");
  expect(a.value("项目名称")).toBe("SuperAgent");
  await a.keyboard.press("escape");
  await a.press("添加项目资料");
  await a.press("粘贴文字");
  await a.type("名称", "今日计划");
  await a.type("正文", "准备清单");
  await a.press("保存来源");
  expect(a.shows("id:spot-birds")).toBe(true);
  await a.press("规划任务");
  expect(a.value("消息")).toContain("拆解下面的任务");
  expect(a.shows("移除引用 今日计划")).toBe(false);
  await a.press("项目来源");
  await a.press("引用 今日计划");
  expect(a.shows("移除引用 今日计划")).toBe(true);
  expect(sent(a, "send")).toHaveLength(0);
});
