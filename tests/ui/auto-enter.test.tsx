import { expect, open, test, type OpenOptions, type StubRequest } from "nsh/test";
import { endpoint, info, network, sent, testCode, webHeaders, type Fixtures } from "./helpers";

const launchToken = "launch-token";

function launchOptions(extra: Fixtures = {}): OpenOptions {
  return {
    width: 1365,
    height: 1022,
    platform: "web",
    clock: {},
    storage: {},
    network: network(extra),
  };
}

test("带 token 的地址自动进入工作台并清理地址栏", async () => {
  const a = await open("../../App.launch-fixture.tsx", launchOptions());
  await a.waitFor("SuperAgent");
  expect(a.shows("连接你的工作区")).toBe(false);
  const calls = sent(a, "info");
  expect(calls).toHaveLength(1);
  expect(Object.values(calls[0].headers)).toContain("Bearer " + launchToken);
  await a.press("读取地址");
  expect(a.texts().join(" ")).toContain("http://127.0.0.1:49168");
  expect(a.texts().join(" ")).not.toContain("token=");
});

test("已失效的 token 回落到配对入口且手动配对仍可用", async () => {
  let tokenAttempts = 0;
  const a = await open("../../App.launch-fixture.tsx", launchOptions({
    ["POST " + endpoint + "info"]: (request: StubRequest) => {
      if (Object.values(request.headers).includes("Bearer " + launchToken)) {
        tokenAttempts++;
        return { status: 401, body: { error: "请核对本次启动时终端显示的配对码" } };
      }
      return { body: info, headers: webHeaders };
    },
  }));
  await a.waitFor("暂时无法打开工作区");
  expect(a.shows("本次配对码")).toBe(true);
  expect(tokenAttempts).toBe(1);
  await a.type("本次配对码", testCode);
  await a.press("重试连接");
  await a.waitFor("消息");
  expect(a.shows("SuperAgent")).toBe(true);
});
