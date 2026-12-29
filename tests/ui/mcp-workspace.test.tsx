import { expect, test } from "nsh/test";
import { done, endpoint, frame, network, openWeb, payload, sent, started, type Fixtures } from "./helpers";

const route = "POST " + endpoint;
const installed = { [route + "mcp"]: { body: { writable: true, servers: [] } } };

function workspace(extra: Fixtures = {}) {
  return openWeb({ network: network({ ...installed, ...extra }) });
}

test("从当前聊天进入插件页，返回后保留原会话和草稿", async () => {
  const a = await workspace();
  await a.press("打开 架构审查报告");
  await a.waitFor("依赖检查完毕。");
  await a.type("消息", "等我选好工具再继续");
  await a.press("id:sidebar >> label:MCP 插件");
  await a.waitFor("id:mcp-workspace");
  expect(a.accessibility("id:sidebar >> label:MCP 插件")?.selected).toBe(true);
  expect(a.accessibility("id:sidebar >> label:架构审查报告")?.selected).toBe(false);
  expect(a.shows("label:查找当前聊天")).toBe(false);
  await a.keyboard.press("mod+enter");
  expect(sent(a, "prepare")).toHaveLength(0);
  expect(sent(a, "send")).toHaveLength(0);
  await a.keyboard.press("mod+f");
  await a.press("返回工作区");
  await a.waitFor("依赖检查完毕。");
  expect(a.accessibility("id:sidebar >> label:MCP 插件")?.selected).toBe(false);
  expect(a.accessibility("id:sidebar >> label:架构审查报告")?.selected).toBe(true);
  expect(a.shows("查找聊天内容")).toBe(false);
  expect(a.value("消息")).toBe("等我选好工具再继续");
  expect(sent(a, "load")).toHaveLength(1);
  expect(sent(a, "send")).toHaveLength(0);
});

test("从插件页可直接使用左侧栏切换聊天、项目或新建会话", async () => {
  const a = await workspace();
  await a.press("id:sidebar >> label:MCP 插件");
  await a.waitFor("id:mcp-workspace");
  await a.press("id:sidebar >> label:架构审查报告");
  await a.waitFor("依赖检查完毕。");
  expect(a.shows("id:mcp-workspace")).toBe(false);

  await a.press("id:sidebar >> label:MCP 插件");
  await a.press("id:sidebar >> label:Math Agent");
  await a.waitFor("最近聊天");
  expect(a.accessibility("id:sidebar >> label:Math Agent")?.selected).toBe(true);
  expect(a.shows("id:mcp-workspace")).toBe(false);

  await a.press("id:sidebar >> label:MCP 插件");
  await a.press("id:sidebar >> label:新建会话");
  await a.waitFor("消息");
  expect(a.shows("id:mcp-workspace")).toBe(false);
  expect(sent(a, "send")).toHaveLength(0);
});

test("全局搜索可进入插件页，再次打开并关闭搜索不丢失市场请求和关键词", async () => {
  const a = await workspace({
    [route + "mcp/market/list"]: (req) => {
      const { q } = JSON.parse(req.body!);
      return {
        delay: q ? 300 : 0,
        body: {
          source: "https://mcp-market.netlify.app",
          items: [{ name: "docs", version: "1.0.0", title: q ? "文档检索" : "全部文档", description: "", status: "active" }],
        },
      };
    },
  });
  await a.keyboard.press("mod+k");
  await a.type("搜索内容", "MCP");
  await a.press("id:search-results >> label:MCP 插件");
  await a.waitFor("id:mcp-workspace");
  expect(a.shows("role:dialog[搜索]")).toBe(false);
  await a.press("插件市场");
  await a.waitFor("全部文档");
  await a.type("搜索插件", "docs");
  await a.press("搜索插件市场");
  await a.keyboard.press("mod+k");
  await a.waitFor("role:dialog[搜索]");
  await a.keyboard.press("escape");
  await a.waitFor("id:mcp-workspace >> label:文档检索");
  expect(a.value("搜索插件")).toBe("docs");
  expect(sent(a, "mcp")).toHaveLength(1);
  expect(sent(a, "mcp/market/list")).toHaveLength(2);
  expect(payload(a, "mcp/market/list").q).toBe("docs");
  await a.keyboard.press("escape");
  expect(a.shows("id:mcp-workspace")).toBe(false);
  expect(a.shows("消息")).toBe(true);
});

test("生成中按 Esc 离开插件页，保留后台会话", async () => {
  const a = await workspace({
    [route + "send"]: {
      body: started + frame({ type: "delta", text: "正在查看资料" }),
      parts: [{ body: done("完成"), delay: 5000 }],
    },
  });
  await a.type("消息", "查看资料");
  await a.press("发送");
  await a.waitFor("停止生成");
  await a.press("id:sidebar >> label:MCP 插件");
  await a.waitFor("id:mcp-workspace");
  await a.keyboard.press("escape");
  expect(a.shows("id:mcp-workspace")).toBe(false);
  expect(a.shows("停止生成")).toBe(true);
  expect(sent(a, "cancel")).toHaveLength(0);
  await a.press("停止生成");
});

test("主动向上翻阅长会话后，访问插件页再返回保留阅读位置", async () => {
  const messages = Array.from({ length: 64 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    text: "历史消息 " + (i + 1),
  }));
  const a = await workspace({
    [route + "load"]: { body: { sessionId: "example-5", status: "idle", messages } },
  });
  await a.press("打开 架构审查报告");
  await a.waitFor("历史消息 64");
  await a.scroll("id:conversation", -1500);
  await a.waitFor("回到底部");
  const anchor = a.texts().find(t => t.startsWith("历史消息 ") && a.layout("text:" + t)?.clipped === false);
  if (!anchor) throw Error("没有可见的历史消息");
  const y = a.layout("text:" + anchor)!.y;
  await a.press("id:sidebar >> label:MCP 插件");
  await a.waitFor("本机全局配置");
  await a.press("返回工作区");
  await a.waitFor("回到底部");
  expect(a.layout("text:" + anchor)?.y).toBe(y);
  expect(sent(a, "load")).toHaveLength(1);
});
