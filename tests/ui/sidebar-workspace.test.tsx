import { expect, test } from "nsh/test";
import { done, endpoint, fixture, frame, network, openWeb, sent, started, workspaceServer } from "./helpers";

test("侧栏搜索显示当前平台的快捷键，窄屏选择会话后收起抽屉", async () => {
  const a = await openWeb();
  const row = "id:sidebar >> label:搜索会话";
  expect(a.shows(row + " >> text:Ctrl+K") || a.shows(row + " >> text:⌘K")).toBe(true);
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

test("侧栏区分项目、会话、附件和 dot 草稿，模型偏好不产生草稿", async () => {
  const workspace = fixture();
  workspace.drafts = {
    "p:super": { text: "", sources: [], model: "alpha" },
    "t:example-5": { text: "", sources: ["nsh"] },
    dot: { text: "继续昨天的工作", sources: [] },
  };
  const a = await openWeb({ network: network({}, workspaceServer(workspace)) });
  const badge = (label: string) => a.shows("id:sidebar >> label:" + label + " >> text:草稿");
  expect(badge("dot")).toBe(true);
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
