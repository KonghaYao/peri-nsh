import { expect, test } from "nsh/test";
import { done, endpoint, frame, network, openWeb, started } from "./helpers";

const flow = "flowchart LR\n A[输入] --> B[提交]";
const diagram = "```mermaid\n" + flow + "\n```";
const program = 'root = Stack([title])\ntitle = Text("已核对")';
const card = "```openui-lang\n" + program + "\n```";

async function reply(text: string, prompt = "核对一下") {
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "send"]: { body: started + frame({ type: "delta", text }) + done(text) },
    }),
  });
  await a.type("消息", prompt);
  await a.submit("消息");
  await a.waitFor("复制回复");
  return a;
}

test("同一条助手消息混排 Markdown、图表与组件，切换源码后仍能复制完整原文", async () => {
  const text = ["## 操作说明", diagram, card, "请继续核对。"].join("\n\n");
  const a = await reply(text);
  expect(a.shows("操作说明")).toBe(true);
  expect(a.shows("请继续核对。")).toBe(true);
  await a.press("复制源码 Mermaid");
  expect(a.clipboard()?.trim()).toBe(flow);
  await a.press("查看源码 OpenUI");
  expect(a.shows("预览 OpenUI")).toBe(true);
  await a.press("复制源码 OpenUI");
  expect(a.clipboard()).toBe(program);
  await a.press("预览 OpenUI");
  await a.press("复制回复");
  expect(a.clipboard()).toBe(text);
});

test("用户示例、嵌套代码和多个 OpenUI 围栏不挂载预览", async () => {
  const text = ["````md", diagram, card, "````", card, card].join("\n");
  const a = await reply(text, diagram + "\n" + card);
  expect(a.shows("复制源码 OpenUI")).toBe(false);
  expect(a.shows("复制源码 Mermaid")).toBe(false);
  expect(a.shows("复制代码")).toBe(true);
});

test("流式 OpenUI 可以逐段显示，未闭合就结束时退回原生代码块", async () => {
  const text = "```openui\n" + program;
  const a = await openWeb({
    network: network({
      ["POST " + endpoint + "send"]: {
        body: started + frame({ type: "delta", text }),
        parts: [{ body: done(text), delay: 2500 }],
      },
    }),
  });
  await a.type("消息", "生成一张卡片");
  await a.submit("消息");
  await a.waitFor("复制源码 OpenUI");
  await a.wait(2700);
  expect(a.shows("复制源码 OpenUI")).toBe(false);
  await a.press("复制代码");
  expect(a.clipboard()?.trim()).toBe(program);
});
