import { open, type App, type OpenOptions, type StubRequest, type StubResponse } from "nsh/test";
import { emptyDraft, type Source, type Message, type SessionInfo, type Workspace } from "../../src/domain";

export const cwd = "/tmp/peri-nsh-test";
export const endpoint = "http://127.0.0.1:49168/api/";
export const testCode = "temporary-test-token";
export const webHeaders = { "X-Peri-Web-Session": "s".repeat(43) };
export const workspaceKey = "peri.nsh.mini:" + cwd;
export const lastKey = "peri.nsh.mini.port";
export const info = { version: "1", cwd, desktop: true, backend: "mini", miniMode: "managed", instanceId: "test-instance-a" };
export const choices = { model: "alpha" };
const frame = (value: object) => JSON.stringify(value) + "\n";
export { frame };
const started = frame({ type: "session", sessionId: "session-a" });
export { started };
export const done = (text: string) =>
  frame({ type: "done", sessionId: "session-a", stopReason: "end_turn", text });
export const answer = { body: started + frame({ type: "delta", text: "第一" }) + done("第一段内容") };

const cases = [
  ["Peri无头OAuth回调计划网", "规划登录流程", "请确认回调地址。", "super"],
  ["Peri登录对接问题", "继续任务吧", "先检查本地回调。", "super"],
  ["形式化数学贡献 plan", "如何安排验证？", "可以单独验证每个引理。", "math"],
  ["连接 Sandbox方式", "检查部署情况", "服务已启动。", "super"],
  ["架构审查报告", "请检查模块依赖", "依赖检查完毕。", "super"],
  ["测试修复计划", "继续修复 H01，检查结束后的终端状态。", "先复现失败。", "super"],
];
const sampleThreads = cases.map(([title, user, reply, project], i) => ({
  id: "example-" + (i + 1),
  title,
  project,
  updated: new Date(2026, 11, [9, 9, 8, 8, 8, 8][i], 14 - i).getTime(),
  messages: [
    { role: "user", text: user },
    { role: "assistant", text: reply },
  ] as Message[],
}));
const sample = {
  projects: [
    { id: "math", title: "Math Agent", instructions: "" },
    { id: "super", title: "SuperAgent", instructions: "" },
  ],
  sources: [
    { id: "peri", project: "super", kind: "link", title: "Peri · GitHub", body: "https://github.com/KonghaYao/peri" },
    { id: "nsh", project: "super", kind: "link", title: "Native Shell", body: "https://nsh.dev/" },
  ] as Source[],
};
export const sampleSessions: SessionInfo[] = sampleThreads.map((t) => ({
  sessionId: t.id,
  title: t.title,
  updatedAt: new Date(t.updated).toISOString(),
}));
const sampleHistory = new Map<string, Message[]>(sampleThreads.map((t) => [t.id, t.messages]));
export function historyFor(id: string): Message[] {
  return sampleHistory.get(id) ?? [];
}

export type Fixtures = Record<string, StubResponse | ((r: StubRequest) => StubResponse)>;

export function fixture(): Workspace {
  return {
    version: 2,
    projects: sample.projects.map((p) => ({ ...p })),
    sources: sample.sources.map((s) => ({ ...s })),
    drafts: { "p:super": { ...emptyDraft() } },
    project: "super",
    profile: "Ki",
    sessions: Object.fromEntries(sampleThreads.map((t) => [t.id, { project: t.project }])),
  };
}


const desktopCwdHash = "89590c71f96e720f54d1a563c9ffcbe37d3a11afd6a097b3ad52f4c61e8fb1b6";

export type DesktopLegacyMock = {
  root: string;
  dir: string;
  id: string;
  raw: string;
  snapshotPath: string;
  markerPath: string;
  archivedPath: string;
  files: Map<string, string>;
  dirs: Map<string, string[]>;
  renames: [string, string][];
  modules: Record<string, Record<string, {} | null | ((...args: any[]) => unknown)>>;
};

export function desktopLegacyMock(
  raw: string | Workspace,
  id = "11111111-1111-1111-1111-111111111111",
  layout: "record" | "current-json" = "record",
): DesktopLegacyMock {
  const root = "/fake/data";
  const dir = root + "/workspaces/" + desktopCwdHash;
  const snapshotPath = layout === "current-json" ? dir + "/current/" + id + ".json" : dir + "/" + id + ".json";
  const markerPath = layout === "current-json" ? snapshotPath : dir + "/current/" + id;
  const archivedPath = dir + ".migrated";
  const text = typeof raw === "string" ? raw : JSON.stringify(raw);
  const files = new Map<string, string>(
    layout === "current-json"
      ? [[snapshotPath, text]]
      : [[snapshotPath, text], [markerPath, ""]],
  );
  const dirs = new Map<string, string[]>([
    [root, ["workspaces"]],
    [root + "/workspaces", [desktopCwdHash]],
    [dir, layout === "current-json" ? ["current"] : [id + ".json", "current"]],
    [dir + "/current", [layout === "current-json" ? id + ".json" : id]],
  ]);
  const renames: [string, string][] = [];
  const enoent = () => Object.assign(Error("ENOENT"), { code: "ENOENT" });
  const moveKey = <T,>(map: Map<string, T>, from: string, to: string) => {
    for (const [key, value] of [...map.entries()]) {
      if (key === from) {
        map.delete(key);
        map.set(to, value);
      } else if (key.startsWith(from + "/")) {
        map.delete(key);
        map.set(to + key.slice(from.length), value);
      }
    }
  };
  const modules: Record<string, Record<string, {} | null | ((...args: any[]) => unknown)>> = {
    process: { default: { dataDir: root } },
    "fs/promises": {
      readdir: async (path: string) => {
        const names = dirs.get(path);
        if (!names) throw enoent();
        return [...names];
      },
      readFile: async (path: string) => {
        const value = files.get(path);
        if (value === undefined) throw enoent();
        return value;
      },
      rename: async (from: string, to: string) => {
        renames.push([from, to]);
        if (dirs.has(from)) {
          if (dirs.has(to)) throw Object.assign(Error("EEXIST"), { code: "EEXIST" });
          moveKey(dirs, from, to);
          moveKey(files, from, to);
          return;
        }
        if (!files.has(from)) throw enoent();
        moveKey(files, from, to);
      },
      unlink: async (path: string) => {
        if (!files.delete(path)) throw enoent();
      },
      rmdir: async (path: string) => {
        if (!dirs.delete(path)) throw enoent();
      },
      mkdir: async () => {},
      writeFile: async () => {},
    },
  };
  return {
    root,
    dir,
    id,
    raw: text,
    snapshotPath,
    markerPath,
    archivedPath,
    files,
    dirs,
    renames,
    modules,
  };
}

export function storageOf(w: Workspace = fixture()): Record<string, string> {
  return { [workspaceKey]: JSON.stringify(w) };
}

export type WorkspaceServer = {
  workspace: Workspace | null;
  revision: string;
  corrupt?: string;
  saves: number;
};

export function workspaceServer(initial: Workspace | null = fixture()): WorkspaceServer {
  return { workspace: initial, revision: initial ? "rev-1" : "", saves: 0 };
}

export function network(extra: Fixtures = {}, server: WorkspaceServer = workspaceServer()): Fixtures {
  const key = "POST " + endpoint;
  const corrupt = () => ({
    status: 500,
    body: { error: "工作区记录无法识别，已保留原数据", code: "workspace_unreadable", raw: server.corrupt },
  });
  return {
    [key + "info"]: { body: info, headers: webHeaders },
    [key + "list"]: { body: { sessions: sampleSessions } },
    [key + "workspace"]: () => {
      if (server.corrupt !== undefined) return corrupt();
      return { body: { revision: server.revision, workspace: server.workspace } };
    },
    [key + "templates"]: { body: { templates: [
      { id: "01-software", title: "软件研发", instructions: "核对实现和验证结果。", members: [
        { name: "项目负责人", role: "明确范围与验收条件。", lead: true },
        { name: "全栈工程师", role: "交付实现和测试。" },
        { name: "质量与发布工程师", role: "独立核对发布条件。" },
      ] },
      { id: "02-research", title: "调研分析", instructions: "给出来源和日期。", members: [
        { name: "调研负责人", role: "确定范围。", lead: true },
        { name: "资料研究员", role: "整理来源。" },
      ] },
    ] } },
    [key + "git/status"]: { body: { states: {} } },
    [key + "git/github"]: {
      body: {
        status: "unavailable",
        reason: "gh_missing",
        message: "未检测到 GitHub CLI（gh），可手动填写 Git 仓库地址。",
      },
    },
    [key + "workspace/save"]: (r: StubRequest) => {
      if (server.corrupt !== undefined) return corrupt();
      let body: { baseRevision?: string; workspace?: Workspace };
      try {
        body = JSON.parse(r.body ?? "{}");
      } catch {
        return { status: 400, body: { error: "请求体不是有效的 UTF-8 JSON" } };
      }
      if (body.baseRevision !== server.revision) {
        return {
          status: 409,
          body: {
            error: "其他窗口已修改数据。请先备份当前内容，再重新打开。",
            code: "workspace_conflict",
          },
        };
      }
      server.saves += 1;
      server.revision = "rev-" + (server.saves + 1);
      server.workspace = body.workspace ?? null;
      return { body: { revision: server.revision } };
    },
    [key + "load"]: (r: StubRequest) => {
      let id = "";
      try {
        id = JSON.parse(r.body ?? "{}").sessionId ?? "";
      } catch {
        id = "";
      }
      return { body: { sessionId: id, status: "idle", messages: historyFor(id) } };
    },
    [key + "contains"]: (r) => ({
      body: { sessionId: JSON.parse(r.body ?? "{}").sessionId, matched: false },
    }),
    [key + "prepare"]: (r) => {
      const body = JSON.parse(r.body ?? "{}");
      return { body: { model: body.model || "alpha", sessionId: body.sessionId || "session-a" } };
    },
    [key + "answer"]: { body: { ok: true } },
    [key + "send"]: answer,
    [key + "permission"]: { body: { ok: true } },
    [key + "cancel"]: { body: { ok: true } },
    ...extra,
  };
}

export async function pairWeb(a: App) {
  await a.type("本次配对码", testCode);
  await a.press("连接 Peri");
}

export async function openWeb(options: OpenOptions = {}) {
  const a = await open("../../App.tsx", {
    width: 1365,
    height: 1022,
    platform: "web",
    clock: {},
    storage: {},
    network: network(),
    ...options,
  });
  await pairWeb(a);
  await a.waitFor("消息", { timeout: 1500 });
  return a;
}

export async function openDesktop(options: OpenOptions = {}) {
  const a = await open("../../App.tsx", {
    width: 1365,
    height: 1022,
    platform: "linux",
    clock: {},
    storage: {},
    network: network(),
    ...options,
  });
  await a.press("连接 Peri");
  await a.type("桌面配对码", testCode);
  await a.press("连接本机 Peri");
  await a.waitFor("消息", { timeout: 1500 });
  return a;
}

export const sent = (a: App, route: string) => a.requests().filter((r) => r.url === endpoint + route);
export const payload = (a: App, route: string) => JSON.parse(sent(a, route).at(-1)?.body ?? "null");
export function savedWorkspace(a: App): Workspace | null {
  const body = payload(a, "workspace/save");
  return body?.workspace ?? null;
}
export function savedBody(a: App): { baseRevision: string; workspace: Workspace } | null {
  return payload(a, "workspace/save");
}
