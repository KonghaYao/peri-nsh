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
  await app.waitFor("工具 Read · 完成");
  return app;
}

test("宽屏可按需把最近的工具详情移到右侧，切换会话不保留旧面板", async () => {
  const a = await replay(1365);
  expect(a.shows("id:execution-panel")).toBe(false);
  await a.press("label:执行记录");
  await a.waitFor("最近执行");
  const chat = a.layout("id:conversation")!;
  const panel = a.layout("id:execution-panel")!;
  expect(panel.x >= chat.x + chat.width).toBe(true);
  expect(a.shows("id:conversation >> label:工具 Read · 完成")).toBe(false);
  await a.press("id:execution-panel >> label:工具 Read · 完成");
  expect(a.shows("搜索框源码")).toBe(true);
  await a.press("id:sidebar >> label:测试修复计划");
  await a.waitFor("先复现失败。");
  expect(a.shows("id:execution-panel")).toBe(false);
  expect(a.shows("label:执行记录")).toBe(false);
  await a.press("id:sidebar >> label:架构审查报告");
  await a.waitFor("工具 Read · 完成");
  expect(a.shows("id:execution-panel")).toBe(false);
  expect(a.shows("搜索框源码")).toBe(false);
});

test("窄屏执行记录在消息区下方展开，关闭后仍可在原位查阅", async () => {
  const a = await replay(390);
  await a.press("label:执行记录");
  await a.waitFor("最近执行");
  const chat = a.layout("id:conversation")!;
  const panel = a.layout("id:execution-panel")!;
  expect(panel.y >= chat.y + chat.height).toBe(true);
  expect(panel.width).toBe(chat.width);
  await a.press("关闭执行记录");
  await a.press("id:conversation >> label:工具 Read · 完成");
  expect(a.shows("搜索框源码")).toBe(true);
});

test("纯文本流不出现执行记录，收到计划后才可展开", async () => {
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "send"]: {
      body: started + frame({ type: "delta", text: "正在整理" }),
      parts: [
        { delay: 1200, body: frame({ type: "plan", entries: [{ content: "梳理主题", status: "in_progress" }] }) },
        { delay: 3000, body: done("整理完毕") },
      ],
    },
  }) });
  await a.type("消息", "整理材料");
  await a.press("发送");
  await a.waitUntil(() => a.texts().join("").includes("正在整理"));
  expect(a.shows("label:执行记录")).toBe(false);
  await a.waitFor("梳理主题");
  await a.press("label:执行记录");
  expect(a.shows("id:execution-panel >> text:梳理主题")).toBe(true);
  expect(a.shows("0 次调用")).toBe(false);
  expect(a.shows("详情见执行记录")).toBe(false);
  await a.press("停止生成");
});

test("运行中按 Esc 先关执行记录，不中断任务", async () => {
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "send"]: {
      body: started + frame({ type: "tool", phase: "end", ...record }),
      parts: [{ body: done("已检查"), delay: 5000 }],
    },
  }) });
  await a.type("消息", "检查搜索框");
  await a.press("发送");
  await a.waitFor("工具 Read · 完成");
  await a.press("label:执行记录");
  await a.waitFor("本轮执行");
  expect(a.shows("id:execution-panel >> label:工具 Read · 完成")).toBe(true);
  await a.keyboard.press("escape");
  expect(a.shows("id:execution-panel")).toBe(false);
  expect(sent(a, "cancel").length).toBe(0);
  expect(a.shows("停止生成")).toBe(true);
  await a.press("停止生成");
});

test("面板跟随当前回合的计划和工具状态，不把执行失败显示为成功", async () => {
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
  await a.type("消息", "检查输入逻辑");
  await a.press("发送");
  await a.waitFor("工具 Read · 运行中");
  await a.press("label:执行记录");
  expect(a.shows("id:execution-panel >> text:检查输入逻辑")).toBe(true);
  await a.wait(1800);
  await a.waitFor("最近执行");
  expect(a.shows("id:execution-panel >> label:工具 Read · 失败")).toBe(true);
  expect(a.shows("1 次调用 · 1 次失败")).toBe(true);
  expect(a.shows("读取失败")).toBe(true);
});
