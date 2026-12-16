import { expect, open, test } from "nsh/test";
import {
  info,
  network,
  openDesktop,
  sent,
  storageOf,
  testCode,
} from "../ui/helpers";

test("桌面启动不自动连接，保留配对入口", async () => {
  const a = await open("../../App.tsx", {
    width: 1365,
    height: 1022,
    platform: "linux",
    clock: {},
    storage: storageOf(),
    network: network(),
  });
  expect(a.shows("SuperAgent")).toBe(false);
  expect(a.requests()).toHaveLength(0);
  await a.press("连接 Peri");
  expect(a.shows("桌面配对码")).toBe(true);
  await a.type("桌面配对码", testCode);
  await a.press("连接本机 Peri");
  await a.waitFor("消息");
  expect(a.shows("SuperAgent")).toBe(true);
});

test("关闭连接设置不改变活动请求地址与认证", async () => {
  const a = await openDesktop();
  await a.press("连接设置");
  await a.clear("本机端口");
  await a.type("本机端口", "49169");
  await a.clear("桌面配对码");
  await a.type("桌面配对码", "cancelled-code");
  await a.keyboard.press("escape");
  await a.type("消息", "发送到最初的服务");
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(sent(a, "send")).toHaveLength(1);
  const headers = sent(a, "send")[0].headers;
  expect(Object.values(headers)).toContain("Bearer " + testCode);
  expect(Object.values(headers)).toContain(info.instanceId);
});

test("桌面端可从入口打开本机网页", async () => {
  const a = await openDesktop();
  await a.press("更多");
  await a.press("打开桌面应用");
  await a.press("打开网页版");
  expect(a.openedUrls()).toEqual(["http://127.0.0.1:49168/"]);
});

test("重开本机工作区先确认连接，不保存密钥或自动联网", async () => {
  const a = await openDesktop();
  await a.type("消息", "上次的草稿");
  await a.wait(300);
  const b = await open("../../App.tsx", {
    width: 1365,
    height: 1022,
    platform: "linux",
    clock: {},
    storage: a.storage(),
    network: network(),
  });
  expect(b.shows("连接你的工作区")).toBe(true);
  expect(b.requests()).toHaveLength(0);
  await b.press("连接 Peri");
  expect(b.value("桌面配对码")).toBe("");
  expect(JSON.stringify(a.storage())).not.toContain(testCode);
});
