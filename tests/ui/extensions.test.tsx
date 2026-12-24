import { expect, open, test } from "nsh/test";
import { endpoint, network, pairWeb, payload, sent, testCode } from "./helpers";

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

const source = "example/plugins#review";

async function github(automatic = false, width = 1365) {
  let offered = automatic ? 2 : 1;
  let accepted = automatic ? 1 : 0;
  let policy = automatic ? "auto" : "notify";
  let failedSha256 = "";
  let tracked = source;
  let staged = source;
  let revision = "current";
  const prefix = "POST " + endpoint + "extensions/";
  const ok = { body: { ok: true } };
  const a = await open("../../ExtensionTest.tsx", {
    platform: "web", width, height: 812, storage: {}, clock: {},
    network: network({
      [prefix + "list"]: () => ({ body: {
        github: true, enabled: false, items: [], checkIntervalMs: 1500,
        installed: accepted ? [pkg(accepted)] : [],
        subscriptions: accepted ? [{ ...pkg(accepted), source: tracked, policy, failedSha256, revision: "current" }] : [],
      } }),
      [prefix + "resolve"]: r => {
        staged = JSON.parse(r.body!).source;
        if (staged === "example/plugins") return { body: { items: [], choices: [source, "example/plugins#git"] } };
        return { body: { items: offered > accepted ? [{
          ...pkg(offered), source: staged, name: "review", version: "1.0." + offered, ticket: "ticket-" + offered,
          revision: accepted ? revision : undefined,
          url: "https://github.com/example/plugins/releases/download/review-v1.0." + offered + "/latest.json",
        }] : [], choices: [] } };
      },
      [prefix + "stage"]: r => {
        policy = JSON.parse(r.body!).policy;
        return ok;
      },
      [prefix + "prepare"]: r => ({
        body: { ...pkg(Number(JSON.parse(r.body!).sha256[0])), host: "e".repeat(64), digest },
      }),
      [prefix + "accept"]: r => {
        accepted = Number(JSON.parse(r.body!).sha256[0]);
        failedSha256 = "";
        tracked = staged;
        return ok;
      },
      [prefix + "policy"]: r => {
        policy = JSON.parse(r.body!).policy;
        if (policy !== "pinned") tracked = tracked.split("@")[0];
        return ok;
      },
      [prefix + "failed"]: () => {
        failedSha256 = pkg(offered).sha256;
        return ok;
      },
      [prefix + "remove"]: () => {
        accepted = 0;
        return ok;
      },
    }),
  });
  await pairWeb(a);
  await a.waitFor("消息");
  return { a, offer: (build: number, rev = "current") => { offered = build; revision = rev; } };
}

test("GitHub 同仓多插件可选系列，安装前只查清单，默认仅通知更新，可手动更新和卸载", async () => {
  const { a, offer } = await github();
  await a.press("界面插件");
  await a.press("从 GitHub 安装");
  await a.type("GitHub 仓库", "example/plugins");
  await a.press("查找插件");
  await a.press(source);
  await a.waitFor("安装并启用");
  expect(payload(a, "extensions/resolve")).toEqual({ source });
  expect(sent(a, "extensions/stage")).toHaveLength(0);
  await a.press("安装并启用");
  await a.waitFor("已启用 · 构建 1");
  expect(payload(a, "extensions/stage")).toEqual({ ticket: "ticket-1", policy: "notify" });
  expect(payload(a, "extensions/prepare")).toEqual({ sha256: pkg(1).sha256, ticket: "ticket-1" });
  offer(2);
  await a.press("关闭");
  await a.wait(2000);
  expect(sent(a, "extensions/stage")).toHaveLength(1);
  await a.press("界面插件");
  await a.press("更新…");
  await a.press("更新并启用");
  await a.waitFor("已启用 · 构建 2");
  await a.press("手动检查");
  expect(payload(a, "extensions/policy")).toEqual({ id, policy: "manual" });
  await a.press("卸载…");
  await a.press("确认卸载");
  await a.waitFor("暂无界面插件");
  await a.press("关闭");
  const checks = sent(a, "extensions/resolve").length;
  await a.wait(3500);
  expect(sent(a, "extensions/resolve")).toHaveLength(checks);
  expect(a.shows("审阅 2")).toBe(false);
});

test("GitHub 自动更新仅在空闲时执行，激活失败保留上版并跳过同一失败包", async () => {
  const { a, offer } = await github(true);
  await a.waitFor("审阅清单");
  await a.press("审阅清单");
  await a.wait(2200);
  expect(sent(a, "extensions/stage")).toHaveLength(0);
  await a.press("关闭");
  await a.waitFor("审阅 2");
  expect(payload(a, "extensions/stage")).toEqual({ ticket: "ticket-2", policy: "auto" });
  offer(3);
  await a.wait(5000);
  expect(sent(a, "extensions/failed")).toHaveLength(1);
  expect(payload(a, "extensions/failed")).toEqual({ ticket: "ticket-3" });
  expect(sent(a, "extensions/accept")).toHaveLength(1);
  expect(a.shows("审阅 2")).toBe(true);
  await a.press("界面插件");
  await a.waitFor("更新失败，已保留构建 2，自动更新将跳过此包。");
  await a.press("关闭");
  offer(5);
  await a.waitFor("审阅 5");
});

test("后台检查期间其他窗口更改了订阅，旧更新偏好失效", async () => {
  const { a, offer } = await github(true);
  offer(2, "changed");
  await a.wait(3500);
  expect(sent(a, "extensions/resolve").length > 0).toBe(true);
  expect(sent(a, "extensions/stage")).toHaveLength(0);
  expect(a.shows("审阅清单")).toBe(true);
});

test("首次启用失败释放暂存，仍可安装同系列其他版本", async () => {
  const { a, offer } = await github();
  offer(3);
  await a.press("界面插件");
  await a.press("从 GitHub 安装");
  await a.type("GitHub 仓库", source);
  await a.press("查找插件");
  await a.press("安装并启用");
  await a.waitFor("暂无界面插件");
  expect(payload(a, "extensions/failed")).toEqual({ ticket: "ticket-3" });
  expect(sent(a, "extensions/accept")).toHaveLength(0);
  offer(2);
  await a.press("从 GitHub 安装");
  await a.type("GitHub 仓库", source);
  await a.press("查找插件");
  await a.press("安装并启用");
  await a.waitFor("已启用 · 构建 2");
});

test("已安装的插件可以直接更新并固定到同系列的指定版本", async () => {
  const { a } = await github(true);
  await a.press("界面插件");
  await a.press("从 GitHub 安装");
  await a.type("GitHub 仓库", source + "@1.0.2");
  await a.press("查找插件");
  await a.waitFor("已固定指定版本，停止检查更新。");
  await a.press("更新并启用");
  await a.waitFor("已启用 · 构建 2");
  expect(payload(a, "extensions/stage")).toEqual({ ticket: "ticket-2", policy: "pinned" });
});

test("GitHub 指定版本安装不自动查询更新，更改偏好后可以手动检查", async () => {
  const { a, offer } = await github(false, 390);
  await a.press("打开侧栏");
  await a.press("界面插件");
  await a.press("从 GitHub 安装");
  await a.type("GitHub 仓库", source + "@1.0.1");
  await a.press("查找插件");
  await a.waitFor("已固定指定版本，停止检查更新。");
  expect(a.shows("自动更新")).toBe(false);
  await a.press("安装并启用");
  await a.waitFor("已启用 · 构建 1");
  expect(payload(a, "extensions/stage")).toEqual({ ticket: "ticket-1", policy: "pinned" });
  await a.press("关闭");
  await a.wait(4500);
  expect(sent(a, "extensions/resolve")).toHaveLength(1);
  offer(2);
  await a.press("打开侧栏");
  await a.press("界面插件");
  expect(a.shows("检查更新")).toBe(false);
  await a.press("手动检查");
  await a.press("检查更新");
  await a.waitFor("更新…");
  expect(payload(a, "extensions/resolve")).toEqual({ source });
  expect(sent(a, "extensions/stage")).toHaveLength(1);
});

async function nativeTrial(failure: "activation" | "changed" | "expired") {
  const url = "https://github.com/example/plugins/releases/download/review-v1.0.1/latest.json";
  const offered = { id, version: "1.0.1", build: 1, size: 1234 };
  const calls: string[] = [];
  const a = await open("../../Desktop.tsx", {
    platform: "linux", width: 1365, height: 940, storage: {}, clock: {},
    modules: {
      "nsh/extensions": {
        "Extensions.list": [],
        "Extensions.activate": [],
        "Extensions.install": (key: string) => {
          calls.push("install " + key);
          return { id, ok: false };
        },
      },
      "nsh/updater": {
        checkForExtension: (key: string, options: { url: string }) => {
          calls.push("check " + key + " " + options.url);
          return failure === "changed" && calls.length > 1 ? { ...offered, size: 1235 } : offered;
        },
        downloadExtension: (item: typeof offered) => { calls.push("download " + item.build); },
      },
    },
    network: network({
      ["POST " + endpoint + "extensions/list"]: { body: {
        github: true, enabled: true, items: [], installed: [], subscriptions: [],
      } },
      ["POST " + endpoint + "extensions/resolve"]: { body: {
        items: [{ ...offered, source, url, sha256: "a".repeat(64), name: "review", ticket: "t", native: true }], choices: [],
      } },
      ["POST " + endpoint + "extensions/stage"]: () => {
        calls.push("stage");
        if (failure === "expired") return { status: 409, body: { error: "过期" } };
        return { body: { ok: true } };
      },
      ["POST " + endpoint + "extensions/discard"]: { body: { ok: true } },
      ["POST " + endpoint + "extensions/failed"]: { body: { ok: true } },
    }),
  });
  await a.press("连接 Peri");
  await a.type("桌面配对码", testCode);
  await a.press("连接本机 Peri");
  await a.waitFor("消息");
  await a.press("界面插件");
  await a.press("从 GitHub 安装");
  await a.type("GitHub 仓库", source);
  await a.press("查找插件");
  await a.waitFor("安装并启用");
  const check = "check " + id + " " + url;
  expect(calls).toEqual([check]);
  await a.press("安装并启用");
  await a.waitFor("操作未完成。请刷新清单，核对安装状态及插件兼容性。");
  const expected = [check, "stage"];
  if (failure !== "expired") expected.push(check);
  if (failure === "activation") expected.push("download 1", "install " + id);
  expect(calls).toEqual(expected);
  expect(payload(a, "extensions/stage")).toEqual({ ticket: "t", policy: "notify" });
  expect(payload(a, failure === "activation" ? "extensions/failed" : "extensions/discard")).toEqual({ ticket: "t" });
  for (const path of ["bytes", "installed"]) expect(sent(a, "extensions/" + path)).toHaveLength(0);
}

test("桌面使用 NSH 检查签名清单，用户同意后才下载，试运行失败不保存订阅", () => nativeTrial("activation"));
test("桌面在安装前重新确认清单，拒绝下载大小已变化的插件包", () => nativeTrial("changed"));
test("桌面安装凭据已过期时不启动 NSH 下载", () => nativeTrial("expired"));
