import { expect, test } from "nsh/test";
import { fixture, network, openWeb, payload, sent, workspaceServer } from "./helpers";

test("点击引用与键入 @ 共用项目资料，预览不移除引用，关闭后仍可单独移除", async () => {
  const w = fixture();
  w.sources.push({ id: "math-note", project: "math", kind: "note", title: "数学笔记", body: "另一个项目" });
  const a = await openWeb({ network: network({}, workspaceServer(w)) });
  await a.type("消息", "保留正文");
  await a.press("label:文件");
  expect(a.shows("多选资料")).toBe(true);
  expect(a.shows("数学笔记")).toBe(false);
  await a.keyboard.press("ArrowDown");
  expect(a.accessibility("label:Native Shell")?.selected).toBe(true);
  await a.submit("消息");
  expect(a.value("消息")).toBe("保留正文");
  await a.press("label:Native Shell");
  await a.waitFor("role:dialog[来源详情]");
  expect(a.shows("text:https://nsh.dev/")).toBe(true);
  await a.keyboard.press("escape");
  expect(a.shows("移除引用 Native Shell")).toBe(true);
  await a.type("消息", " @Peri");
  await a.submit("消息");
  expect(a.shows("移除引用 Peri · GitHub")).toBe(true);
  await a.press("移除引用 Native Shell");
  expect(a.shows("移除引用 Native Shell")).toBe(false);
  await a.submit("消息");
  await a.waitFor("复制回复");
  expect(payload(a, "send").text).toContain("保留正文");
  expect(payload(a, "send").text).toContain("https://github.com/KonghaYao/peri");
  expect(payload(a, "send").text).not.toContain("https://nsh.dev/");
});

test("窄屏引用菜单保留多选入口，普通邮箱不触发引用，命令可撤回", async () => {
  const a = await openWeb({ width: 390, height: 844 });
  await a.type("消息", "me@Peri");
  expect(a.shows("关闭建议")).toBe(false);
  await a.press("label:文件");
  expect(a.layout("label:多选资料")?.clipped).toBe(false);
  await a.press("多选资料");
  await a.press("Native Shell");
  await a.press("Peri · GitHub");
  await a.press("完成 · 已选 2 项");
  expect(a.shows("移除引用 Native Shell")).toBe(true);
  await a.press("会话命令");
  await a.keyboard.press("escape");
  expect(a.shows("关闭建议")).toBe(false);
  expect(a.value("消息")).toBe("me@Peri");
  expect(sent(a, "send")).toHaveLength(0);
});

test("工具栏打开后可继续输入筛选，不把关键字交给模型", async () => {
  const a = await openWeb();
  await a.type("消息", "待核对");
  await a.press("label:文件");
  await a.type("消息", "Native");
  expect(a.shows("Peri · GitHub")).toBe(false);
  await a.submit("消息");
  expect(a.shows("移除引用 Native Shell")).toBe(true);
  expect(a.value("消息")).toBe("待核对");
  await a.press("会话命令");
  await a.type("消息", "help");
  await a.submit("消息");
  await a.waitFor("快捷键与帮助");
  await a.keyboard.press("escape");
  expect(a.value("消息")).toBe("待核对");
  expect(sent(a, "send")).toHaveLength(0);
});

test("手动筛选无结果时回车不发送，起草建议替换菜单而不吞掉正文", async () => {
  const a = await openWeb();
  await a.type("消息", "暂存内容");
  await a.press("label:文件");
  await a.type("消息", "unknown-reference");
  await a.submit("消息");
  expect(sent(a, "send")).toHaveLength(0);
  expect(a.shows("关闭建议")).toBe(true);
  await a.press("规划任务");
  expect(a.shows("关闭建议")).toBe(false);
  expect(a.value("消息")).toContain("暂存内容unknown-reference");
  expect(a.value("消息")).toContain("帮我拆解");
});
