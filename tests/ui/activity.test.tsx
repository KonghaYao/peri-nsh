import { expect, test, type StubRequest } from "nsh/test";
import { done, endpoint, frame, historyFor, network, openWeb, started } from "./helpers";
import type { Message } from "../../src/domain";

const turn = "turn_input_5bc19bc0-2271-4508-a251-843871259cad";
const other = "turn_input_5bc19bc0-2271-4508-a251-843871259cae";

function sessionLoad(messages: Message[]) {
  return {
    ["POST " + endpoint + "load"]: (req: StubRequest) => {
      const { sessionId } = JSON.parse(req.body ?? "{}");
      return { body: { sessionId, status: "idle", messages: sessionId === "example-5" ? messages : historyFor(sessionId) } };
    },
  };
}

async function openConversation(messages: Message[]) {
  const a = await openWeb({ network: network(sessionLoad(messages)) });
  await a.press("id:sidebar >> label:架构审查报告");
  const ready = messages.find((message) => message.role === "assistant")?.text ?? "检查项目";
  await a.waitFor(ready);
  return a;
}

test("历史消息默认折叠为单行摘要，展开后依次显示思考、计划和工具卡", async () => {
  const messages: Message[] = [
    { turnId: turn, role: "user", text: "检查项目" },
    {
      turnId: turn, role: "assistant", text: "检查完成", thought: "先看日志",
      plan: [{ content: "核对日志", status: "completed" }, { content: "运行测试", status: "pending" }],
      tools: [
        { id: "t1", name: "Read", status: "completed", rawInput: { file_path: "src/a.ts" }, output: "A文件内容" },
        { id: "t2", name: "Bash", status: "failed", rawInput: { command: "npm test" }, output: "失败输出", isError: true },
      ],
    },
  ];
  const a = await openConversation(messages);
  expect(a.shows("思考与 2 次工具调用 · 计划 1/2")).toBe(true);
  expect(a.shows("1 次失败")).toBe(true);
  expect(a.spanStyle("text:1 次失败")?.color).toBe("#aa362aff");
  expect(a.layout("id:activity-summary")!.height).toBeLessThan(40);
  expect(a.shows("先看日志")).toBe(false);
  expect(a.shows("任务计划")).toBe(false);
  expect(a.shows("核对日志")).toBe(false);
  expect(a.count("id:tool-card")).toBe(0);
  expect(a.shows("工具 Read · 完成")).toBe(false);
  expect(a.shows("A文件内容")).toBe(false);
  expect(a.shows("失败输出")).toBe(false);

  const closed = a.accessibility("id:activity-summary");
  expect(closed).toMatchObject({
    role: "button",
    label: "展开思考与 2 次工具调用 · 计划 1/2，1 次失败",
    expanded: false,
  });

  await a.press("id:activity-summary");
  await a.waitFor("先看日志");
  expect(a.shows("核对日志")).toBe(true);
  expect(a.shows("运行测试")).toBe(true);
  expect(a.count("id:tool-card")).toBe(2);
  expect(a.shows("工具 Read · 完成")).toBe(true);
  expect(a.shows("工具 Shell · 失败")).toBe(true);
  expect(a.shows("A文件内容")).toBe(false);
  expect(a.shows("执行输出")).toBe(false);
  const texts = a.texts();
  expect(texts.indexOf("先看日志")).toBeLessThan(texts.indexOf("任务计划"));
  expect(texts.indexOf("任务计划")).toBeLessThan(texts.indexOf("读取文件"));
  const opened = a.accessibility("id:activity-summary");
  expect(opened).toMatchObject({
    role: "button",
    label: "收起思考与 2 次工具调用 · 计划 1/2，1 次失败",
    expanded: true,
  });

  await a.press("工具 Read · 完成");
  await a.waitFor("A文件内容");
  expect(a.shows("执行输出")).toBe(true);
  expect(a.shows("复制调用参数")).toBe(true);
  expect(a.shows("复制执行输出")).toBe(true);

  await a.press("id:activity-summary");
  await a.waitFor("先看日志", { state: "gone" });
  expect(a.count("id:tool-card")).toBe(0);
  expect(a.shows("工具 Read · 完成")).toBe(false);
  expect(a.shows("A文件内容")).toBe(false);
});

test("仅思考、仅工具、仅计划和取消状态使用各自的摘要", async () => {
  const messages: Message[] = [
    { turnId: "turn_a", role: "assistant", text: "只有思考", thought: "内部想法" },
    { turnId: "turn_b", role: "assistant", text: "只有工具",
      tools: [{ id: "r1", name: "Read", status: "completed", output: "内容" }] },
    { turnId: "turn_c", role: "assistant", text: "只有计划",
      plan: [{ content: "第一步", status: "completed" }, { content: "第二步", status: "pending" }] },
    { turnId: "turn_d", role: "assistant", text: "被停止",
      tools: [{ id: "r2", name: "Bash", status: "cancelled", rawInput: { command: "sleep 1" } }] },
    { turnId: "turn_e", role: "assistant", text: "未完成",
      tools: [{ id: "r3", name: "Read", status: "in_progress", output: "半截" }] },
    { turnId: "turn_f", role: "assistant", text: "复用标识",
      tools: [
        { id: "same", name: "Read", status: "completed" },
        { id: "same", name: "Read", status: "completed" },
      ] },
  ];
  const a = await openConversation(messages);
  expect(a.shows("思考过程")).toBe(true);
  expect(a.shows("1 次工具调用")).toBe(true);
  expect(a.shows("计划 1/2")).toBe(true);
  expect(a.shows("1 次已取消")).toBe(true);
  expect(a.shows("未完成")).toBe(true);
  expect(a.count("id:activity-summary")).toBe(6);
  expect(a.shows("1 次工具调用")).toBe(true);
  expect(a.accessibility("id:activity-summary >> nth=3")).toMatchObject({
    label: "展开1 次工具调用，1 次已取消",
  });
  expect(a.accessibility("id:activity-summary >> nth=5")).toMatchObject({
    label: "展开1 次工具调用，已完成",
  });
  expect(a.shows("内部想法")).toBe(false);
  expect(a.shows("第一步")).toBe(false);
  expect(a.shows("内容")).toBe(false);
});

test("流式活动默认折叠，手动展开后保持到最终消息并实时更新", async () => {
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "send"]: {
      body: started +
        frame({ type: "thought", text: "分析中" }) +
        frame({ type: "tool", phase: "start", id: "s1", name: "Read", status: "in_progress", rawInput: { file_path: "x.ts" } }),
      parts: [
        {
          body: frame({ type: "thought", text: "分析完了", replace: true }) +
            frame({ type: "tool", phase: "end", id: "s1", name: "Read", status: "completed",
              rawInput: { file_path: "x.ts" }, output: "内容X" }),
          delay: 900,
        },
        { body: done("完成"), delay: 1800 },
      ],
    },
  }) });
  await a.type("消息", "开始");
  await a.press("发送");
  await a.waitFor("思考与 1 次工具调用");
  expect(a.shows("运行中")).toBe(true);
  expect(a.shows("分析中")).toBe(false);
  expect(a.shows("工具 Read · 运行中")).toBe(false);
  expect(a.count("id:tool-card")).toBe(0);
  await a.press("id:activity-summary");
  await a.waitFor("工具 Read · 运行中");
  expect(a.shows("分析中")).toBe(true);
  await a.waitFor("分析完了");
  await a.waitFor("工具 Read · 完成");
  await a.waitFor("复制回复");
  expect(a.count("id:activity-summary")).toBe(1);
  expect(a.shows("分析完了")).toBe(true);
  expect(a.count("id:tool-card")).toBe(1);
  await a.press("id:activity-summary");
  await a.waitFor("分析完了", { state: "gone" });
  expect(a.count("id:tool-card")).toBe(0);
});

test("等待确认的状态仍然可见，不被活动折叠吞掉", async () => {
  const permission = frame({
    type: "permission", requestId: "r1", title: "写入新文件",
    options: [
      { id: "approve", name: "允许本次", kind: "allow_once" },
      { id: "deny", name: "拒绝本次", kind: "reject_once" },
    ],
  });
  const a = await openWeb({ network: network({
    ["POST " + endpoint + "send"]: {
      body: started +
        frame({ type: "thought", text: "准备写入" }) +
        frame({ type: "tool", phase: "start", id: "w1", name: "Write", status: "in_progress", rawInput: { file_path: "a.ts" } }) +
        permission,
      parts: [{ body: done("已拒绝"), delay: 6000 }],
    },
  }) });
  await a.type("消息", "写入");
  await a.press("发送");
  await a.waitFor("等待你的确认");
  expect(a.shows("等待你的确认")).toBe(true);
  expect(a.shows("思考与 1 次工具调用")).toBe(true);
  expect(a.shows("准备写入")).toBe(false);
  expect(a.shows("仅允许本次")).toBe(true);
  await a.press("拒绝本次请求");
  await a.waitFor("仅允许本次", { state: "gone" });
  await a.press("id:activity-summary");
  await a.waitFor("准备写入");
});

test("展开状态按回合隔离，键盘可切换且会话切换后清空", async () => {
  const messages: Message[] = [
    { turnId: turn, role: "user", text: "第一轮" },
    { turnId: turn, role: "assistant", text: "第一段回复", thought: "第一段思考",
      tools: [{ id: "read", name: "Read", status: "completed", output: "第一段输出" }] },
    { turnId: other, role: "user", text: "第二轮" },
    { turnId: other, role: "assistant", text: "第二段回复", thought: "第二段思考",
      tools: [{ id: "read", name: "Read", status: "completed", output: "第二段输出" }] },
  ];
  const a = await openConversation(messages);
  expect(a.count("id:activity-summary")).toBe(2);
  await a.press("id:activity-summary >> nth=0");
  await a.waitFor("第一段思考");
  expect(a.shows("第二段思考")).toBe(false);
  await a.press("id:activity-summary >> nth=1");
  await a.waitFor("第二段思考");
  await a.press("id:activity-summary >> nth=0");
  await a.waitFor("第一段思考", { state: "gone" });
  expect(a.shows("第二段思考")).toBe(true);

  // Keyboard focus reaches the summary with a visible focus state, and Enter
  // and Space toggle it.
  for (let i = 0; i < 80 && !a.viewStyle("id:activity-summary >> nth=0")?.backgroundColor; i++) {
    await a.keyboard.press("Tab");
  }
  expect(a.viewStyle("id:activity-summary >> nth=0")?.backgroundColor).toBeTruthy();
  await a.keyboard.press("Enter");
  await a.waitFor("第一段思考");
  await a.keyboard.press("Space");
  await a.waitFor("第一段思考", { state: "gone" });

  await a.press("id:sidebar >> label:测试修复计划");
  await a.waitFor("先复现失败。");
  await a.press("id:sidebar >> label:架构审查报告");
  await a.waitFor("第一段回复");
  expect(a.count("id:activity-summary")).toBe(2);
  expect(a.shows("第一段思考")).toBe(false);
  expect(a.shows("第二段思考")).toBe(false);
  expect(a.count("id:tool-card")).toBe(0);
});

test("查找命中隐藏的思考或工具时自动展开活动组，命中正文则保持折叠", async () => {
  const messages: Message[] = [
    { turnId: turn, role: "user", text: "开始检查" },
    {
      turnId: turn, role: "assistant", text: "正文内容",
      thought: "隐藏思考线索",
      plan: [{ content: "隐藏计划步骤", status: "completed" }],
      tools: [{ id: "t1", name: "Read", status: "completed", rawInput: { file_path: "a.ts" }, output: "工具隐藏线索" }],
    },
  ];
  const a = await openWeb({ network: network({
    ...sessionLoad(messages),
    ["POST " + endpoint + "search"]: (req: StubRequest) => {
      const { sessionId, query } = JSON.parse(req.body ?? "{}");
      return { body: { sessionId, status: "idle", messages, total: 1, index: 0, focus: 1, query } };
    },
  }) });
  await a.press("id:sidebar >> label:架构审查报告");
  await a.waitFor("正文内容");
  expect(a.shows("隐藏思考线索")).toBe(false);
  expect(a.shows("工具 Read · 完成")).toBe(false);

  await a.keyboard.press("mod+f");
  await a.type("查找聊天内容", "隐藏思考线索");
  await a.waitFor("id:conversation >> text:隐藏思考线索");
  expect(a.shows("id:conversation >> label:工具 Read · 完成")).toBe(true);
  expect(a.shows("id:conversation >> text:隐藏计划步骤")).toBe(true);

  await a.press("id:activity-summary");
  await a.waitFor("id:conversation >> text:隐藏思考线索", { state: "gone" });
  await a.clear("查找聊天内容");
  await a.type("查找聊天内容", "正文内容");
  await a.wait(250);
  expect(a.shows("id:conversation >> text:隐藏思考线索")).toBe(false);
  expect(a.shows("id:conversation >> label:工具 Read · 完成")).toBe(false);

  await a.clear("查找聊天内容");
  await a.type("查找聊天内容", "工具隐藏线索");
  await a.waitFor("id:conversation >> label:工具 Read · 完成");
  expect(a.shows("id:conversation >> text:隐藏思考线索")).toBe(true);
});
