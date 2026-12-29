import { expect, test } from "nsh/test";
import { done, endpoint, fixture, network, openWeb, sent, started, workspaceServer } from "./helpers";

const settings = (label: string) => "id:settings-workspace >> label:" + label;
const sessions = (label: string) => "id:sessions-workspace >> label:" + label;
const sidebar = (label: string) => "id:sidebar >> label:" + label;

test("头像可预览、跨标签保留，保存后同步到侧栏，离开时丢弃未保存的选择", async () => {
  const server = workspaceServer();
  const a = await openWeb({ network: network({}, server) });
  await a.press(sidebar("个人设置"));
  expect(a.accessibility(settings("知更鸟头像"))?.pressed).toBe("true");
  await a.press(settings("黑猫头像"));
  await a.press(settings("本地数据"));
  await a.press(settings("个人设置"));
  expect(a.accessibility(settings("黑猫头像"))?.pressed).toBe("true");
  expect(server.workspace?.avatar).toBe(undefined);
  await a.press(settings("保存"));
  await a.waitUntil(() => server.workspace?.avatar === "cat");
  await a.press(settings("帆船头像"));
  await a.press(settings("返回工作区"));
  await a.press(sidebar("个人设置"));
  expect(a.accessibility(settings("黑猫头像"))?.pressed).toBe("true");
  await a.press(settings("名字首字头像"));
  await a.press(settings("保存"));
  await a.waitUntil(() => server.workspace?.avatar === "initial");
  expect(a.shows("id:sidebar >> text:K")).toBe(true);
});

test("插画资源不可用时显示名字首字，原有选择不变", async () => {
  const server = workspaceServer({ ...fixture(), avatar: "sail" });
  const a = await openWeb({ network: network({}, server) });
  await a.failImages("asset:/*.webp");
  await a.press(sidebar("个人设置"));
  expect(a.shows(settings("帆船头像") + " >> text:K")).toBe(true);
  expect(a.accessibility(settings("帆船头像"))?.pressed).toBe("true");
  expect(server.saves).toBe(0);
});

test("320 像素窄屏可逐一选择全部头像", async () => {
  const a = await openWeb({ width: 320, height: 640 });
  await a.press("打开侧栏");
  await a.press(sidebar("个人设置"));
  for (const name of ["知更鸟", "黑猫", "橄榄树", "帆船", "名字首字"]) {
    const target = settings(name + "头像");
    expect(a.layout(target)).toMatchObject({ width: 48, height: 48, clipped: false });
    await a.press(target);
    expect(a.accessibility(target)?.pressed).toBe("true");
  }
});

test("设置页保存显示名，搜索层不丢输入，返回聊天不重载、不误发", async () => {
  const server = workspaceServer();
  const a = await openWeb({ network: network({}, server) });
  await a.press("打开 架构审查报告");
  await a.waitFor("依赖检查完毕。");
  await a.type("消息", "再检查一遍");
  await a.press(sidebar("个人设置"));
  expect(a.shows("label:消息")).toBe(false);
  expect(a.accessibility(sidebar("架构审查报告"))?.selected).toBe(false);
  await a.clear("本地显示名");
  await a.type("本地显示名", "林川");
  await a.keyboard.press("mod+k");
  await a.waitFor("role:dialog[搜索]");
  await a.keyboard.press("escape");
  expect(a.value("本地显示名")).toBe("林川");
  await a.press(settings("连接管理"));
  await a.type("本次配对码", "暂未提交");
  await a.press(settings("个人设置"));
  expect(a.value("本地显示名")).toBe("林川");
  await a.press(settings("连接管理"));
  expect(a.value("本次配对码")).toBe("");
  await a.press(settings("个人设置"));
  expect(server.workspace?.profile).toBe("Ki");
  await a.press(settings("保存"));
  await a.waitUntil(() => server.workspace?.profile === "林川");
  expect(a.shows("id:sidebar >> text:林川")).toBe(true);
  expect(a.shows("id:settings-workspace")).toBe(true);
  await a.keyboard.press("mod+enter");
  await a.keyboard.press("mod+f");
  await a.press(settings("返回工作区"));
  expect(a.shows("查找聊天内容")).toBe(false);
  expect(a.value("消息")).toBe("再检查一遍");
  expect(a.accessibility(sidebar("架构审查报告"))?.selected).toBe(true);
  expect(sent(a, "load")).toHaveLength(1);
  expect(sent(a, "prepare")).toHaveLength(0);
  expect(sent(a, "send")).toHaveLength(0);
});

test("窄屏从侧栏直达连接管理，切换设置标签与收起抽屉不离开设置", async () => {
  const a = await openWeb({ width: 390, height: 844 });
  await a.type("消息", "稍后再发");
  await a.press("打开侧栏");
  await a.press(sidebar("连接设置"));
  expect(a.shows("id:sidebar")).toBe(false);
  expect(a.shows("role:dialog[连接 Peri]")).toBe(false);
  expect(a.layout("id:settings-workspace")).toMatchObject({ x: 0, width: 390, clipped: false });
  expect(a.accessibility(settings("连接管理"))?.selected).toBe(true);
  expect(a.value("本次配对码")).toBe("");
  for (const tab of ["本地数据", "快捷键与帮助", "个人设置"]) {
    expect(a.layout(settings(tab))?.clipped).toBe(false);
    await a.press(settings(tab));
    expect(a.accessibility(settings(tab))?.selected).toBe(true);
    expect(a.shows("label:本次配对码")).toBe(false);
  }
  await a.press("打开侧栏");
  await a.keyboard.press("escape");
  expect(a.shows("id:sidebar")).toBe(false);
  expect(a.value("本地显示名")).toBe("Ki");
  await a.keyboard.press("escape");
  expect(a.value("消息")).toBe("稍后再发");
});

test("全局搜索、插件与设置复用主区域，可直接通过侧栏切换项目", async () => {
  const a = await openWeb({
    network: network({ ["POST " + endpoint + "mcp"]: { body: { writable: true, servers: [] } } }),
  });
  await a.press(sidebar("MCP 插件"));
  await a.waitFor("还没有安装插件");
  await a.keyboard.press("mod+k");
  await a.type("搜索内容", "个人设置");
  await a.press("id:search-results >> label:个人设置");
  expect(a.shows("role:dialog[搜索]")).toBe(false);
  expect(a.shows("id:mcp-workspace")).toBe(false);
  expect(a.accessibility(sidebar("MCP 插件"))?.selected).toBe(false);
  expect(a.accessibility(settings("个人设置"))?.selected).toBe(true);
  await a.press(sidebar("Math Agent"));
  expect(a.shows("id:settings-workspace")).toBe(false);
  expect(a.accessibility(sidebar("Math Agent"))?.selected).toBe(true);
  expect(a.shows("消息")).toBe(true);
});

test("会话管理按归档状态分栏，刷新和切换标签不会自动恢复或读取历史", async () => {
  const w = fixture();
  w.sessions["example-5"].archived = true;
  const server = workspaceServer(w);
  const a = await openWeb({ network: network({}, server) });
  await a.press(sidebar("个人设置"));
  await a.press(settings("归档聊天"));
  expect(a.shows("id:settings-workspace")).toBe(false);
  expect(a.shows("role:dialog[已归档]")).toBe(false);
  expect(a.accessibility(sessions("已归档"))?.selected).toBe(true);
  expect(a.shows(sessions("架构审查报告"))).toBe(true);
  await a.press(sessions("Peri 会话"));
  expect(a.shows(sessions("打开会话 架构审查报告"))).toBe(false);
  expect(a.shows(sessions("打开会话 Peri登录对接问题"))).toBe(true);
  const before = sent(a, "list").length;
  await a.press(sessions("刷新 Peri 会话"));
  await a.waitUntil(() => sent(a, "list").length === before + 1 && a.enabled(sessions("刷新 Peri 会话")));
  await a.press(sessions("已归档"));
  expect(server.workspace?.sessions["example-5"].archived).toBe(true);
  expect(sent(a, "load")).toHaveLength(0);
  await a.press(sessions("架构审查报告"));
  await a.waitFor("依赖检查完毕。");
  expect(a.shows("id:sessions-workspace")).toBe(false);
  expect(sent(a, "load")).toHaveLength(1);
  await a.waitUntil(() => !server.workspace?.sessions["example-5"].archived);
  expect(server.workspace?.sessions["example-5"].project).toBe("super");
});

test("项目设置上方的仓库选择器单独关闭，切换项目不误改上个项目", async () => {
  const server = workspaceServer();
  const a = await openWeb({ network: network({}, server) });
  await a.press("编辑项目说明与 Git 绑定");
  expect(a.shows("id:project-workspace-form")).toBe(true);
  expect(a.shows("role:dialog[项目设置]")).toBe(false);
  await a.type("项目说明", "未保存的说明");
  await a.press("从 GitHub 选择");
  await a.waitFor("role:dialog[选择 GitHub 仓库]");
  await a.keyboard.press("escape");
  expect(a.value("项目说明")).toBe("未保存的说明");
  await a.press(sidebar("Math Agent"));
  expect(a.shows("id:project-workspace-form")).toBe(false);
  await a.press("编辑项目说明与 Git 绑定");
  expect(a.value("项目名称")).toBe("Math Agent");
  expect(a.value("项目说明")).toBe("");
  await a.press("返回工作区");
  expect(a.shows("最近聊天")).toBe(true);
  expect(server.workspace?.projects.find((p) => p.id === "super")?.instructions).toBe("");
});

test("从项目设置直接新建项目，原项目不被覆盖", async () => {
  const server = workspaceServer();
  const a = await openWeb({ network: network({}, server) });
  await a.press("编辑项目说明与 Git 绑定");
  await a.type("项目说明", "只在编辑页输入");
  await a.press(sidebar("新建项目"));
  expect(a.value("项目名称")).toBe("");
  expect(a.value("项目说明")).toBe("");
  expect(a.shows("保存更改")).toBe(false);
  await a.type("项目名称", "交付记录");
  await a.press("创建项目");
  await a.waitUntil(() => server.workspace?.projects.some((p) => p.title === "交付记录") === true);
  expect(server.workspace?.projects).toHaveLength(3);
  expect(server.workspace?.projects.find((p) => p.id === "super")).toMatchObject({
    title: "SuperAgent",
    instructions: "",
  });
});

test("生成期间离开连接设置，Esc 不会中断后台回合", async () => {
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "send"]: { body: started, parts: [{ body: done("完成"), delay: 5000 }] },
    }),
  });
  await a.type("消息", "继续工作");
  await a.press("发送");
  await a.waitFor("停止生成");
  await a.press(sidebar("连接设置"));
  expect(a.enabled(settings("重新连接"))).toBe(false);
  await a.keyboard.press("escape");
  expect(a.shows("id:settings-workspace")).toBe(false);
  expect(a.shows("停止生成")).toBe(true);
  expect(sent(a, "cancel")).toHaveLength(0);
  await a.press("停止生成");
});

test("减少动态效果时可连续开关抽屉和设置，返回后能立即继续输入", async () => {
  const a = await openWeb({ width: 390, height: 844, reducedMotion: true });
  for (let pass = 0; pass < 2; pass++) {
    await a.press("打开侧栏");
    await a.press(sidebar("个人设置"));
    expect(a.shows("id:sidebar")).toBe(false);
    await a.press(settings("快捷键与帮助"));
    await a.press(settings("个人设置"));
    await a.keyboard.press("escape");
    expect(a.shows("id:settings-workspace")).toBe(false);
  }
  await a.type("消息", "继续写草稿");
  expect(a.value("消息")).toBe("继续写草稿");
  expect(sent(a, "send")).toHaveLength(0);
});
