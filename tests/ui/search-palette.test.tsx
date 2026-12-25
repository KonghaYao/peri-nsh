import { expect, test } from "nsh/test";
import { endpoint, fixture, network, openWeb, payload, sent, workspaceServer } from "./helpers";

const result = (label: string) => "id:search-results >> label:" + label;

test("搜索面板的方向键与回车只打开选择的聊天，保留项目草稿", async () => {
  const a = await openWeb();
  await a.type("消息", "还在起草");
  await a.keyboard.press("mod+k");
  await a.type("搜索内容", "Peri");
  expect(a.accessibility(result("Peri无头OAuth回调计划网"))?.selected).toBe(true);
  await a.keyboard.press("ArrowDown");
  expect(a.accessibility(result("Peri登录对接问题"))?.selected).toBe(true);
  await a.submit("搜索内容");
  await a.waitFor("先检查本地回调。");
  expect(payload(a, "load").sessionId).toBe("example-2");
  expect(sent(a, "send").length).toBe(0);
  await a.press("返回项目");
  expect(a.value("消息")).toBe("还在起草");
});

test("窄屏可跨项目跳转或预览资料，不能把其他项目资料直接附到消息中", async () => {
  const a = await openWeb({ width: 390, height: 844 });
  await a.keyboard.press("mod+k");
  await a.type("搜索内容", "Math Agent");
  await a.submit("搜索内容");
  await a.waitFor("Math Agent");
  await a.keyboard.press("mod+k");
  await a.type("搜索内容", "Native Shell");
  await a.submit("搜索内容");
  await a.waitFor("来源详情");
  expect(a.shows("在当前消息中引用")).toBe(false);
  await a.keyboard.press("escape");
  expect(sent(a, "load").length).toBe(0);
});

test("操作可按标题执行，组合输入时不接管候选词方向键", async () => {
  const a = await openWeb();
  await a.keyboard.press("mod+k");
  await a.type("搜索内容", "新建");
  await a.compose("搜索内容", "x");
  await a.keyboard.press("ArrowDown");
  await a.compose("搜索内容", "");
  expect(a.accessibility(result("新建聊天"))?.selected).toBe(true);
  await a.keyboard.press("ArrowUp");
  await a.keyboard.press("ArrowUp");
  expect(a.accessibility(result("新建项目"))?.selected).toBe(true);
  await a.submit("搜索内容");
  await a.waitFor("项目名称");
  expect(sent(a, "send").length).toBe(0);
});

test("正文异步命中后保持已选来源，搜索中不会抢走光标", async () => {
  const workspace = fixture();
  workspace.sources.push({ id: "copy", kind: "note", title: "示例摘要", body: "检查", project: "super" });
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "contains"]: { delay: 600, body: { sessionId: "example-2", matched: true } },
  }, workspaceServer(workspace)) });
  await a.press("打开 Peri登录对接问题");
  await a.waitFor("先检查本地回调。");
  await a.keyboard.press("mod+k");
  await a.type("搜索内容", "检查");
  await a.waitFor("聊天正文中有匹配");
  await a.submit("搜索内容");
  await a.waitFor("来源详情");
  expect(a.shows("在当前消息中引用")).toBe(true);
});

test("键盘循环选中跨过多组结果时滚动面板，输入框仍在原位", async () => {
  const a = await openWeb({ width: 390, height: 640 });
  await a.keyboard.press("mod+k");
  const input = a.layout("label:搜索内容")!;
  await a.keyboard.press("ArrowUp");
  const last = result("显示更多");
  expect(a.accessibility(last)?.selected).toBe(true);
  expect(a.layout(last)?.clipped).toBe(false);
  expect(a.layout("label:搜索内容")?.y).toBe(input.y);
  await a.keyboard.press("ArrowDown");
  expect(a.layout(result("Peri无头OAuth回调计划网"))?.clipped).toBe(false);
  await a.keyboard.press("escape");
  expect(a.shows("搜索内容")).toBe(false);
});

test("重复打开同一聊天的正文命中使用新词，打开其他聊天不继承查找状态", async () => {
  const sessionId = "example-2";
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "contains"]: { body: { sessionId, matched: true } },
    ["POST " + endpoint + "search"]: r => {
      const { query } = JSON.parse(r.body!);
      const messages = [{ role: "assistant", text: query + "的结果" }];
      return { body: { sessionId, index: 0, total: 1, focus: 0, messages } };
    },
  }) });
  await a.press("打开 Peri登录对接问题");
  await a.waitFor("先检查本地回调。");
  for (const term of ["当前关键词", "另一个词"]) {
    await a.keyboard.press("mod+k");
    await a.type("搜索内容", term);
    await a.waitFor("聊天正文中有匹配");
    await a.submit("搜索内容");
    await a.waitFor(term + "的结果");
    expect(a.value("查找聊天内容")).toBe(term);
  }
  await a.keyboard.press("mod+k");
  await a.type("搜索内容", "测试修复");
  await a.submit("搜索内容");
  await a.waitFor("先复现失败。");
  expect(a.shows("查找聊天内容")).toBe(false);
});
