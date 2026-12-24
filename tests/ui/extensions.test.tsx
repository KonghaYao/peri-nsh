import { expect, open, test } from "nsh/test";
import { endpoint, network, pairWeb, payload, sent } from "./helpers";

const id = "dev.example.review";
const digest = "d".repeat(64);
const pkg = (build: number) => ({ id, build, sha256: String(build).repeat(64) });

async function launch(accepted = 0, width = 1365) {
  let build = accepted || 1;
  let conflict = false;
  const prefix = "POST " + endpoint + "extensions/";
  const a = await open("../../ExtensionTest.tsx", {
    platform: "web", width, height: 940, storage: {}, clock: {},
    network: network({
      [prefix + "list"]: () => ({ body: {
        enabled: true,
        items: [{ ...pkg(build), name: "Review", version: "1.0" }],
        installed: accepted ? [pkg(accepted)] : [],
      } }),
      [prefix + "prepare"]: (r) => ({
        body: { ...pkg(Number(JSON.parse(r.body!).sha256[0])), host: "e".repeat(64), digest },
      }),
      [prefix + "accept"]: () => {
        if (conflict) return { status: 409, body: { error: "回执已过期" } };
        accepted = build;
        return { body: { ok: true } };
      },
      [prefix + "remove"]: () => {
        accepted = 0;
        return { body: { ok: true } };
      },
    }),
  });
  await pairWeb(a);
  await a.waitFor("消息");
  return {
    a,
    setBuild: (next: number) => { build = next; },
    expireReceipt: () => { conflict = true; },
  };
}

test("插件安装需要确认，示例面板可交互且仅追加草稿，卸载清除入口", async () => {
  const { a } = await launch();
  await a.type("消息", "已有草稿");
  await a.press("界面插件");
  await a.press("安装…");
  await a.press("取消");
  expect(sent(a, "extensions/prepare")).toHaveLength(0);
  await a.press("安装…");
  await a.press("安装并启用");
  await a.waitFor("卸载…");
  expect(payload(a, "extensions/accept")).toEqual({ sha256: pkg(1).sha256, digest });
  await a.press("关闭");
  await a.press("审阅清单");
  await a.press("已检查 0 项");
  expect(a.shows("已检查 1 项")).toBe(true);
  await a.press("加入审阅提示");
  expect(a.value("消息")).toBe("已有草稿\n请审阅本次修改并检查遗漏的测试。");
  expect(sent(a, "send")).toHaveLength(0);
  await a.press("界面插件");
  await a.press("卸载…");
  await a.press("确认卸载");
  expect(payload(a, "extensions/remove")).toEqual({ id, sha256: pkg(1).sha256 });
  await a.press("关闭");
  expect(a.shows("审阅清单")).toBe(false);
});

test("配对后恢复 Web 已安装版本，热更新撤销旧入口，失败保留可用版本", async () => {
  const { a, setBuild } = await launch(1);
  await a.waitFor("审阅清单");
  expect(sent(a, "extensions/accept")).toHaveLength(0);
  setBuild(2);
  await a.press("界面插件");
  await a.press("更新…");
  await a.press("更新并启用");
  await a.waitFor("已启用 · 构建 2");
  await a.press("关闭");
  expect(a.shows("审阅清单")).toBe(false);
  await a.press("审阅 2");
  await a.press("关闭");
  setBuild(3);
  await a.press("界面插件");
  await a.press("更新…");
  await a.press("更新并启用");
  await a.waitFor("操作未完成。请刷新清单，核对安装状态及插件兼容性。");
  expect(sent(a, "extensions/accept")).toHaveLength(1);
  await a.press("关闭");
  expect(a.shows("审阅 3")).toBe(false);
  await a.press("审阅 2");
  await a.press("过期操作");
  expect(a.value("消息")).toBe("");
  await a.press("追加提示");
  expect(a.value("消息")).toBe("新提示");
});

test("窄屏从侧栏打开插件面板，首页替换必须主动选择，卸载恢复内置提示", async () => {
  const { a } = await launch(2, 390);
  expect(a.shows("审阅代码")).toBe(true);
  expect(a.shows("核对变更")).toBe(false);
  expect(a.shows("审阅 2")).toBe(false);
  await a.press("打开侧栏");
  await a.press("界面插件");
  await a.press("首页改用「核对变更」");
  await a.press("审阅 2");
  await a.press("关闭");
  expect(a.shows("审阅代码")).toBe(false);
  await a.press("核对变更");
  expect(a.value("消息")).toBe("检查全部变更。");
  await a.press("打开侧栏");
  await a.press("界面插件");
  await a.press("卸载…");
  await a.press("确认卸载");
  await a.press("关闭");
  expect(a.shows("审阅代码")).toBe(true);
  expect(a.shows("核对变更")).toBe(false);
  expect(a.value("消息")).toBe("检查全部变更。");
  expect(sent(a, "send")).toHaveLength(0);
});

test("插件面板渲染失败允许退出且保留草稿", async () => {
  const { a } = await launch(4);
  await a.type("消息", "保留");
  await a.press("审阅 4");
  await a.waitFor("重试打开面板");
  await a.keyboard.press("escape");
  expect(a.value("消息")).toBe("保留");
  await a.press("界面插件");
  expect(a.shows("卸载…")).toBe(true);
});

test("启用后服务拒绝过期回执，撤销候选版本并保留原面板", async () => {
  const { a, setBuild, expireReceipt } = await launch(1);
  await a.waitFor("审阅清单");
  setBuild(2);
  expireReceipt();
  await a.press("界面插件");
  await a.press("更新…");
  await a.press("更新并启用");
  await a.waitFor("操作未完成。请刷新清单，核对安装状态及插件兼容性。");
  expect(payload(a, "extensions/accept")).toEqual({ sha256: pkg(2).sha256, digest });
  expect(a.shows("已启用 · 构建 1")).toBe(true);
  await a.press("关闭");
  expect(a.shows("审阅 2")).toBe(false);
  await a.press("审阅清单");
  expect(a.shows("已检查 0 项")).toBe(true);
});
