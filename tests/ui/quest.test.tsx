import { expect, test } from "nsh/test";
import { done, endpoint, fixture, frame, network, openWeb, sent, started, workspaceServer } from "./helpers";

const first = "turn_input_5bc19bc0-2271-4508-a251-843871259cad";
const second = "turn_input_5bc19bc0-2271-4508-a251-843871259cae";
const page = {
  sessionId: "example-5",
  status: "idle",
  messages: [
    { turnId: first, role: "user", text: "核对计划\n关注时间" },
    { turnId: first, role: "assistant", text: "本周发布", tools: [{ id: "one", name: "Read", status: "completed" }] },
    { turnId: second, role: "user", text: "核对计划" },
    { turnId: second, role: "assistant", text: "明天提交" },
  ],
};
const history = () => network({
  ["POST " + endpoint + "load"]: { body: page },
  ["POST " + endpoint + "search"]: { body: { ...page, total: 1, index: 0, focus: 1 } },
});

test("同名 Quest 按真实回合单独折叠，查找命中时展开回复及工具", async () => {
  const a = await openWeb({ network: history() });
  await a.press("打开 架构审查报告");
  await a.waitFor("本周发布");
  expect(a.count("id:quest-header")).toBe(2);
  expect(a.shows("工具 Read · 完成")).toBe(true);
  await a.press("收起 Quest · q_71259cad");
  expect(a.shows("本周发布")).toBe(false);
  expect(a.shows("工具 Read · 完成")).toBe(false);
  expect(a.shows("明天提交")).toBe(true);
  await a.press("收起 Quest · q_71259cae");
  await a.press("查找当前聊天");
  await a.type("查找聊天内容", "本周");
  await a.waitFor("本周发布");
  expect(a.shows("工具 Read · 完成")).toBe(true);
  expect(a.shows("明天提交")).toBe(false);
  await a.press("展开 Quest · q_71259cae");
  expect(a.shows("明天提交")).toBe(true);
});

test("在窄屏引用 Quest 提问，保留已有草稿并只写入文本", async () => {
  const a = await openWeb({ network: history(), width: 390, height: 844 });
  await a.press("打开侧栏");
  await a.press("label:架构审查报告 >> nth=0");
  await a.waitFor("本周发布");
  await a.type("消息", "准备回访");
  await a.press("引用 Quest >> nth=0");
  expect(a.value("消息")).toBe("准备回访\n\n> 核对计划\n> 关注时间\n\n");
  expect(sent(a, "send")).toHaveLength(0);
});

test("折叠运行中的 Quest 不会中止回复，收尾后可展开完整内容", async () => {
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "send"]: {
        body: started + frame({ type: "delta", text: "正在整理" }),
        parts: [{ body: done("整理完毕"), delay: 1800 }],
      },
    }),
  });
  await a.type("消息", "整理计划");
  await a.submit("消息");
  await a.waitFor("停止生成");
  const name = a.texts().find(t => t.startsWith("Quest · q_"));
  expect(!!name).toBe(true);
  await a.press("收起 " + name);
  await a.wait(2000);
  expect(sent(a, "cancel")).toHaveLength(0);
  expect(a.shows("整理完毕")).toBe(false);
  await a.press("展开 " + name);
  await a.waitFor("整理完毕");
  expect(a.count("id:quest-header")).toBe(1);
});

test("分派来源仅属于目标线程中的对应 Quest，切换会话重置折叠", async () => {
  const initial = fixture();
  initial.sessions.chief = { project: "", chief: true };
  initial.sessions["example-5"].member = { name: "研发负责人", role: "审阅代码", lead: true };
  initial.tasks = [{ from: "chief", to: "example-5", quest: second, turn: first, created: 42, status: "completed" }];
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "load"]: r => {
        const { sessionId } = JSON.parse(r.body ?? "{}");
        return { body: { ...page, sessionId } };
      },
    }, workspaceServer(initial)),
  });
  await a.press("label:研发负责人");
  await a.waitFor("本周发布");
  expect(a.texts().join(" ")).toContain("Task 来自 首席执行官");
  expect(a.count("分派此 Quest")).toBe(2);
  await a.press("收起 Quest · q_71259cad");
  await a.press("id:sidebar-chief");
  await a.waitFor("本周发布");
  expect(a.texts().join(" ").includes("Task 来自")).toBe(false);
  expect(a.layout("id:conversation-title")?.clipped).toBe(false);
  await a.press("label:研发负责人");
  await a.waitFor("本周发布");
  expect(a.shows("收起 Quest · q_71259cad")).toBe(true);
});

test("320 像素宽的首席会话保留标题、分派和引用按钮", async () => {
  const initial = fixture();
  initial.sessions.chief = { project: "", chief: true };
  const a = await openWeb({
    width: 320, height: 568,
    network: network({
      ["POST " + endpoint + "load"]: { body: { ...page, sessionId: "chief", messages: page.messages.slice(2) } },
    }, workspaceServer(initial)),
  });
  await a.press("打开侧栏");
  await a.press("id:sidebar-chief");
  await a.waitFor("明天提交");
  for (const selector of ["id:conversation-title", "label:分享聊天", "label:引用 Quest", "label:分派此 Quest"]) {
    const box = a.layout(selector);
    expect(box?.clipped).toBe(false);
    expect(box!.x + box!.width).toBeLessThan(321);
  }
});
