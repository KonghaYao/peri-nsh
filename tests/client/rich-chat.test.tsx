import { expect, test } from "nsh/test";
import { done, endpoint, frame, network, openDesktop, started } from "../ui/helpers";

test("桌面端按需预览，默认保留可复制的源码", async () => {
  const text = "```mermaid\nflowchart LR\nA-->B\n```\n\n```openui\nroot = Stack([])\n```";
  const a = await openDesktop({
    network: network({
      ["POST " + endpoint + "send"]: { body: started + frame({ type: "delta", text }) + done(text) },
    }),
  });
  await a.type("消息", "显示图表");
  await a.submit("消息");
  await a.waitFor("复制回复");
  expect(a.shows("预览 Mermaid")).toBe(true);
  expect(a.shows("预览 OpenUI")).toBe(true);
  await a.press("复制源码 OpenUI");
  expect(a.clipboard()).toBe("root = Stack([])");
  await a.press("预览 Mermaid");
  await a.wait(8200);
  expect(a.shows("预览不可用，已保留源码。")).toBe(true);
  await a.press("复制源码 Mermaid");
  expect(a.clipboard()?.trim()).toBe("flowchart LR\nA-->B");
});
