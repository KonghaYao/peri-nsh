import { expect, test } from "nsh/test";
import {
  done,
  endpoint,
  fixture,
  frame,
  network,
  openWeb,
  started,
  workspaceServer,
} from "./helpers";

const tool = (value: object) => frame({ type: "tool", ...value });

test("工具事件渲染为可折叠卡片并合并到回复", async () => {
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "send"]: {
        body:
          started +
          tool({
            phase: "start",
            id: "t1",
            name: "Bash",
            kind: "execute",
            status: "in_progress",
            rawInput: { command: "npm test" },
          }) +
          tool({
            phase: "end",
            id: "t1",
            name: "Bash",
            kind: "execute",
            status: "completed",
            rawInput: { command: "npm test" },
            output: "line1\nline2\nline3\nline4\nline5",
            isError: false,
          }) +
          tool({
            phase: "start",
            id: "t2",
            name: "Write",
            kind: "edit",
            status: "in_progress",
            rawInput: { file_path: "/tmp/a.ts" },
          }) +
          tool({
            phase: "end",
            id: "t2",
            name: "Write",
            kind: "edit",
            status: "failed",
            rawInput: { file_path: "/tmp/a.ts" },
            output: "permission denied",
            isError: true,
          }) +
          tool({
            phase: "start",
            id: "t3",
            name: "TodoWrite",
            status: "in_progress",
            rawInput: {
              todos: [
                { content: "检查", status: "completed" },
                { content: "修复", status: "in_progress", activeForm: "修复中" },
              ],
            },
          }) +
          tool({
            phase: "end",
            id: "t3",
            name: "TodoWrite",
            status: "completed",
            output: "updated",
            isError: false,
            todos: [
              { content: "检查", status: "completed" },
              { content: "修复", status: "in_progress", activeForm: "修复中" },
            ],
          }) +
          frame({ type: "delta", text: "完成" }) +
          done("完成"),
      },
    }),
  });
  await a.type("消息", "执行工具");
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(a.shows("3 次工具调用")).toBe(true);
  expect(a.shows("1 次失败")).toBe(true);
  expect(a.count("id:tool-card")).toBe(0);
  expect(a.shows("工具 Shell · 完成")).toBe(false);
  expect(a.shows("npm test")).toBe(false);
  expect(a.shows("permission denied")).toBe(false);
  await a.press("id:activity-summary");
  await a.waitFor("工具 Shell · 完成");
  expect(a.shows("工具 Write · 失败")).toBe(true);
  expect(a.shows("工具 TodoWrite · 完成")).toBe(true);
  expect(a.shows("npm test")).toBe(true);
  expect(a.shows("permission denied")).toBe(true);
  expect(a.shows("/tmp/a.ts")).toBe(true);
  await a.press("工具 Write · 失败");
  expect(a.texts().join(" ")).toContain("/tmp/a.ts");
  expect(a.shows("执行输出")).toBe(true);
  expect(a.shows("检查")).toBe(true);
  expect(a.shows("修复")).toBe(true);
  await a.press("工具 Shell · 完成");
  expect(a.texts().join(" ")).toContain("line5");
});

test("工具卡片在 done 前即可看到", async () => {
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "send"]: {
        body:
          started +
          tool({
            phase: "start",
            id: "live",
            name: "Bash",
            kind: "execute",
            status: "in_progress",
            rawInput: { command: "sleep 1" },
          }) +
          tool({
            phase: "end",
            id: "live",
            name: "Bash",
            kind: "execute",
            status: "completed",
            rawInput: { command: "sleep 1" },
            output: "done",
            isError: false,
          }),
        parts: [{ body: done("完成"), delay: 5000 }],
      },
    }),
  });
  await a.type("消息", "执行");
  await a.press("发送");
  await a.waitFor("1 次工具调用");
  expect(a.shows("运行中")).toBe(true);
  await a.press("id:activity-summary");
  await a.waitFor("工具 Shell · 完成");
  expect(a.shows("停止生成")).toBe(true);
  await a.press("停止生成");
});

test("历史工具条目可回放，本地旧消息不再显示", async () => {
  const history = {
    sessionId: "old", status: "idle",
    messages: [
      { role: "user", text: "请求" },
      {
        role: "assistant",
        text: "答案",
        tools: [
          {
            id: "call-1",
            name: "Read",
            kind: "read",
            status: "completed",
            rawInput: { file_path: "/tmp/a.rs" },
            inputTruncated: false,
            output: "file body",
            outputTruncated: false,
            isError: false,
          },
        ],
      },
    ],
  };
  const w = fixture();
  w.sessions["old"] = { project: "super" };
  const server = workspaceServer(w);
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "list"]: { body: { sessions: [{ sessionId: "old", title: "旧会话" }] } },
      ["POST " + endpoint + "load"]: { body: history },
    }, server),
  });
  await a.press("更多");
  await a.press("Peri 会话");
  await a.press("id:sessions-workspace >> label:打开会话 旧会话");
  await a.waitFor("1 次工具调用");
  expect(a.count("id:tool-card")).toBe(0);
  expect(a.shows("读取文件")).toBe(false);
  await a.press("id:activity-summary");
  await a.waitFor("工具 Read · 完成");
  expect(a.shows("读取文件")).toBe(true);
  expect(a.shows("file body")).toBe(false);
  await a.press("工具 Read · 完成");
  await a.waitFor("file body");
  expect(a.shows("/tmp/a.rs")).toBe(true);

  expect(JSON.stringify(server.workspace)).not.toContain("file body");
  expect(JSON.stringify(a.storage())).not.toContain("file body");
});

test("仅完整 Edit 请求展开后显示替换预览，Write 和截断输入不推断差异", async () => {
  const rawInput = { file_path: "app.ts", old_string: "旧内容\n旧末行", new_string: "新内容" };
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "send"]: {
        body: started +
          tool({ phase: "end", id: "edit", name: "Edit", status: "failed", rawInput }) +
          tool({ phase: "end", id: "write", name: "Write", status: "completed", rawInput }) +
          tool({ phase: "end", id: "cut", name: "Edit", status: "completed", rawInput, inputTruncated: true }) +
          done("写入完成，首次替换失败"),
      },
    }),
  });
  await a.type("消息", "检查替换");
  await a.submit("消息");
  await a.waitFor("复制回复");
  expect(a.shows("3 次工具调用")).toBe(true);
  expect(a.shows("1 次失败")).toBe(true);
  expect(a.count("id:tool-card")).toBe(0);
  expect(a.shows("替换请求预览")).toBe(false);
  expect(a.shows("0ms")).toBe(false);
  await a.press("id:activity-summary");
  await a.waitFor("工具 Edit · 失败");
  expect(a.shows("替换请求预览")).toBe(false);
  await a.press("工具 Edit · 失败");
  expect(a.shows("替换请求预览")).toBe(true);
  expect(a.texts().join(" ")).toContain("− 旧内容\n− 旧末行");
  expect(a.shows("+ 新内容")).toBe(true);
  await a.press("工具 Edit · 失败");
  await a.press("工具 Write · 完成");
  await a.press("工具 Edit · 完成");
  expect(a.shows("替换请求预览")).toBe(false);
});

test("插件调用在名称解析后保留单张卡，展开后可复制插件结果和实际参数", async () => {
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "send"]: {
        body: started +
          tool({ phase: "end", id: "lookup", name: "ToolSearch", status: "completed",
            rawInput: { query: "select:mcp__palette__export_palette" }, output: "找到工具" }) +
          tool({ phase: "start", id: "p1", name: "ToolInvoke", status: "in_progress" }) +
          tool({ phase: "end", id: "p1", name: "mcp__palette__export_palette", status: "completed",
            rawInput: { colors: "#365794" }, output: "--color-1: #365794;" }) + done("已生成样式"),
      },
    }),
  });
  await a.type("消息", "生成配色");
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(a.shows("2 次工具调用")).toBe(true);
  expect(a.count("id:tool-card")).toBe(0);
  await a.press("id:activity-summary");
  await a.waitFor("text:palette · export_palette");
  expect(a.count("插件 palette · export_palette · 完成")).toBe(1);
  expect(a.shows("工具 ToolInvoke · 完成")).toBe(false);
  await a.press("插件 palette · export_palette · 完成");
  await a.press("复制插件结果");
  expect(a.clipboard()).toBe("--color-1: #365794;");
  await a.press("复制调用参数");
  expect(JSON.parse(a.clipboard()!)).toEqual({ colors: "#365794" });
});
