import { expect, test } from "nsh/test";
import { done, endpoint, frame, historyFor, network, openWeb, sent, started } from "./helpers";

const record = {
  id: "read-1", name: "Read", rawInput: { file_path: "src/SearchBox.tsx" },
  status: "completed", output: "搜索框源码",
};

async function replay(width: number) {
  const app = await openWeb({
    width, height: 844,
    network: network({
      ["POST " + endpoint + "load"]: (req) => {
        const id = JSON.parse(req.body!).sessionId;
        return { body: {
          sessionId: id, status: "idle",
          messages: historyFor(id).map((m) => id === "example-5" && m.role === "assistant"
            ? { ...m, tools: [record] } : m),
        } };
      },
    }),
  });
  if (width < 840) await app.press("打开侧栏");
  await app.press("id:sidebar >> label:架构审查报告");
  await app.waitFor("1 次工具调用");
  return app;
}

for (const width of [1365, 390]) {
  test(width + "px 下工具默认折叠在单行摘要内，展开只影响所属回复", async () => {
    const a = await replay(width);
    const chat = "id:conversation";
    const card = chat + " >> label:工具 Read · 完成";
    const before = a.layout(chat)!.width;
    expect(a.count("id:tool-card")).toBe(0);
    expect(a.shows("工具 Read · 完成")).toBe(false);
    await a.press("id:activity-summary");
    await a.waitFor("工具 Read · 完成");
    expect(a.count("id:tool-card")).toBe(1);
    expect(a.shows("搜索框源码")).toBe(false);
    await a.press(card);
    expect(a.shows(chat + " >> text:搜索框源码")).toBe(true);
    expect(a.layout(chat)!.width).toBe(before);
    await a.press(card);
    expect(a.shows("搜索框源码")).toBe(false);
    await a.press("id:activity-summary");
    expect(a.count("id:tool-card")).toBe(0);
  });
}

test("切换聊天不带走展开的工具详情", async () => {
  const a = await replay(1365);
  await a.press("id:activity-summary");
  await a.press("工具 Read · 完成");
  expect(a.shows("搜索框源码")).toBe(true);
  await a.press("id:sidebar >> label:测试修复计划");
  await a.waitFor("先复现失败。");
  expect(a.shows("id:tool-card")).toBe(false);
  await a.press("id:sidebar >> label:架构审查报告");
  await a.waitFor("1 次工具调用");
  expect(a.count("id:tool-card")).toBe(0);
  expect(a.shows("搜索框源码")).toBe(false);
});

test("工具输出已展开时，流式回复结束后仍在原位显示", async () => {
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "send"]: {
      body: started + frame({ type: "tool", phase: "start", id: record.id, name: record.name, status: "in_progress" }),
      parts: [
        { body: frame({ type: "tool", phase: "end", ...record }), delay: 700 },
        { body: done("已检查"), delay: 1000 },
      ],
    },
  }) });
  await a.type("消息", "核对搜索框");
  await a.press("发送");
  await a.waitFor("1 次工具调用");
  expect(a.count("id:tool-card")).toBe(0);
  await a.press("id:activity-summary");
  await a.waitFor("工具 Read · 运行中");
  await a.press("工具 Read · 运行中");
  await a.waitFor("搜索框源码");
  expect(a.shows("停止生成")).toBe(true);
  await a.waitFor("已检查");
  await a.waitFor("发送");
  expect(a.count("id:tool-card")).toBe(1);
  expect(a.shows("搜索框源码")).toBe(true);
  await a.press("工具 Read · 完成");
  expect(a.shows("搜索框源码")).toBe(false);
});

test("运行中按 Esc 先关聊天查找，不中断工具", async () => {
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "send"]: {
      body: started + frame({ type: "tool", phase: "end", ...record }),
      parts: [{ body: done("已检查"), delay: 5000 }],
    },
  }) });
  await a.type("消息", "检查搜索框");
  await a.press("发送");
  await a.waitFor("1 次工具调用");
  await a.keyboard.press("mod+f");
  await a.waitFor("查找聊天内容");
  await a.keyboard.press("escape");
  expect(a.shows("查找聊天内容")).toBe(false);
  expect(sent(a, "cancel").length).toBe(0);
  expect(a.shows("停止生成")).toBe(true);
  await a.press("停止生成");
});

test("任务计划和工具状态折叠为单行摘要，失败信息保持折叠直到手动展开", async () => {
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "send"]: {
      body: started +
        frame({ type: "plan", entries: [{ content: "检查输入逻辑", status: "in_progress" }] }) +
        frame({ type: "tool", phase: "start", id: record.id, name: record.name, status: "in_progress" }),
      parts: [{
        delay: 1500,
        body: frame({ type: "tool", phase: "end", ...record, output: "读取失败", status: "failed" }) + done("无法读取"),
      }],
    },
  }) });
  await a.type("消息", "请检查输入框");
  await a.press("发送");
  await a.waitFor("1 次工具调用 · 计划 0/1");
  expect(a.count("id:tool-card")).toBe(0);
  expect(a.shows("id:conversation >> text:检查输入逻辑")).toBe(false);
  await a.waitFor("1 次失败");
  expect(a.count("id:conversation >> id:tool-card")).toBe(0);
  expect(a.shows("id:conversation >> text:读取失败")).toBe(false);
  await a.press("id:activity-summary");
  expect(a.shows("id:conversation >> text:检查输入逻辑")).toBe(true);
  expect(a.count("id:conversation >> id:tool-card")).toBe(1);
  await a.press("工具 Read · 失败");
  expect(a.shows("id:conversation >> text:读取失败")).toBe(true);
});
