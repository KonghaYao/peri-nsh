import { expect, test, type App, type StubRequest } from "nsh/test";
import {
  endpoint,
  fixture,
  frame,
  network,
  openWeb,
  payload,
  savedWorkspace,
  sent,
  workspaceServer,
  type Fixtures,
} from "./helpers";

const route = "POST " + endpoint;

type CloneState = {
  projectId?: string;
  status: "queued" | "cloning" | "ready" | "failed";
  path?: string;
  error?: string;
  code?: string;
  url?: string;
  updatedAt: number;
};

function workspaceWithGit(url = "https://github.com/acme/demo", instructions = "") {
  const workspace = fixture();
  const project = workspace.projects.find((entry) => entry.id === "super")!;
  project.instructions = instructions;
  project.git = { url };
  return workspace;
}

function cloneFixture(
  states: Record<string, CloneState>,
  onClone?: (body: { projectId: string; url: string }) => CloneState,
): Fixtures {
  return {
    [route + "git/clone"]: (request: StubRequest) => {
      const body = JSON.parse(request.body ?? "{}") as { projectId: string; url: string };
      const state: CloneState = onClone
        ? onClone(body)
        : { projectId: body.projectId, status: "queued", url: body.url, updatedAt: 10 };
      states[body.projectId] = state;
      return { body: state };
    },
  };
}

function statusFixture(states: Record<string, CloneState>, advance?: (ids: string[]) => void): Fixtures {
  return {
    [route + "git/status"]: (request: StubRequest) => {
      const body = JSON.parse(request.body ?? "{}") as { projectIds?: string[] };
      const ids = body.projectIds ?? Object.keys(states);
      advance?.(ids);
      const result: Record<string, CloneState> = {};
      for (const id of ids) if (states[id]) result[id] = states[id];
      return { body: { states: result } };
    },
  };
}

function inDialog(dialog: string, label: string) {
  return `role:dialog[${dialog}] >> label:${label}`;
}

function githubRepos() {
  return [
    {
      nameWithOwner: "acme/demo",
      description: "演示仓库",
      isPrivate: false,
      url: "https://github.com/acme/demo",
    },
    {
      nameWithOwner: "acme/secret",
      description: "",
      isPrivate: true,
      url: "https://github.com/acme/secret",
    },
  ];
}

async function openGitHubPicker() {
  const server = workspaceServer();
  const net = network(
    { [route + "git/github"]: { body: { status: "ready", repos: githubRepos() } } },
    server,
  );
  const a = await openWeb({ network: net });
  await a.press("label:新建项目 >> nth=0");
  await a.type("项目名称", "GitHub 项目");
  await a.press("从 GitHub 选择");
  await a.waitFor("acme/demo");
  return a;
}

test("新建项目填写 Git 地址：保存快照含绑定并自动经历排队、克隆、完成状态", async () => {
  const server = workspaceServer();
  let newId = "";
  const states: Record<string, CloneState> = {};
  let polls = 0;
  let cloneStarted = false;
  const net = network(
    {
      [route + "git/clone"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as { projectId: string; url: string };
        cloneStarted = true;
        newId = body.projectId;
        const state: CloneState = {
          projectId: body.projectId,
          status: "queued",
          url: body.url,
          updatedAt: 10,
        };
        states[body.projectId] = state;
        return { body: state };
      },
      ...statusFixture(states, (ids) => {
        if (!cloneStarted || !newId || ids.length !== 1 || ids[0] !== newId) return;
        polls += 1;
        if (polls === 1) {
          states[newId] = {
            projectId: newId,
            status: "cloning",
            url: "https://github.com/acme/demo",
            updatedAt: 11,
          };
        } else {
          states[newId] = {
            projectId: newId,
            status: "ready",
            path: "/tmp/repos/acme/demo",
            url: "https://github.com/acme/demo",
            updatedAt: 12,
          };
        }
      }),
    },
    server,
  );
  const a = await openWeb({ network: net });
  await a.press("label:新建项目 >> nth=0");
  await a.waitFor("可选。仓库会集中克隆到本机。克隆完成后，托管 Mini 会在项目会话原有的工作目录中使用 Git worktree。");
  await a.type("项目名称", "Git 项目");
  await a.type("Git 仓库地址", "https://github.com/acme/demo");
  expect(a.accessibility("label:Git 仓库地址")).toMatchObject({ label: "Git 仓库地址" });
  await a.press("创建项目");
  await a.waitUntil(() => sent(a, "git/clone").length === 1);
  const created = savedWorkspace(a)!.projects.find((entry) => entry.title === "Git 项目")!;
  newId = created.id;
  expect(created.git).toEqual({ url: "https://github.com/acme/demo" });
  expect(payload(a, "git/clone")).toEqual({
    projectId: created.id,
    url: "https://github.com/acme/demo",
  });
  expect(a.texts().join(" ")).toContain("等待克隆 demo");
  await a.waitFor("正在克隆 demo", { timeout: 3000 });
  await a.waitUntil(() => !a.shows("正在克隆 demo"), { timeout: 4000 });
  expect(a.shows("已克隆")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("/tmp/repos/acme/demo");
  await a.waitFor("仅发送你选中的资料。托管 Mini 在克隆就绪后可在会话原工作目录中使用 Git worktree。");
});

test("非法 Git 地址在表单内提示，不保存也不启动克隆", async () => {
  const server = workspaceServer();
  const a = await openWeb({ network: network({}, server) });
  await a.press("label:新建项目 >> nth=0");
  await a.type("项目名称", "非法地址");
  await a.type("Git 仓库地址", "https://user:token@github.com/acme/demo");
  await a.press("创建项目");
  await a.wait(200);
  expect(a.texts().join(" ")).toContain("不能包含密码或访问令牌");
  expect(sent(a, "workspace/save")).toHaveLength(0);
  expect(sent(a, "git/clone")).toHaveLength(0);
  expect(server.saves).toBe(0);
  expect(a.shows("项目名称")).toBe(true);
});

test("工作区保存失败时不启动克隆", async () => {
  const server = workspaceServer();
  const net = network(
    {
      [route + "workspace/save"]: () => ({
        status: 409,
        body: {
          error: "其他窗口已修改数据。请先备份当前内容，再重新打开。",
          code: "workspace_conflict",
        },
      }),
    },
    server,
  );
  const a = await openWeb({ network: net });
  await a.press("label:新建项目 >> nth=0");
  await a.type("项目名称", "保存失败");
  await a.type("Git 仓库地址", "https://github.com/acme/demo");
  await a.press("创建项目");
  await a.wait(500);
  expect(sent(a, "git/clone")).toHaveLength(0);
  expect(server.saves).toBe(0);
  expect(a.texts().join(" ")).toContain("其他窗口已修改数据");
});

test("无 gh 时选择器说明降级，返回后保留草稿并可手动填写克隆", async () => {
  const server = workspaceServer();
  const states: Record<string, CloneState> = {};
  const net = network(
    {
      [route + "git/github"]: {
        body: {
          status: "unavailable",
          reason: "gh_missing",
          message: "未检测到 GitHub CLI（gh），可手动填写 Git 仓库地址。",
        },
      },
      ...cloneFixture(states),
    },
    server,
  );
  const a = await openWeb({ network: net });
  await a.press("label:新建项目 >> nth=0");
  await a.type("项目名称", "手动项目");
  await a.type("项目说明", "保留说明");
  expect(sent(a, "git/github")).toHaveLength(0);
  await a.press("从 GitHub 选择");
  await a.waitFor("无法列出 GitHub 仓库");
  expect(a.texts().join(" ")).toContain("未检测到 GitHub CLI");
  expect(sent(a, "git/github")).toHaveLength(1);
  await a.press(inDialog("选择 GitHub 仓库", "返回项目表单"));
  expect(a.value("项目名称")).toBe("手动项目");
  expect(a.value("项目说明")).toBe("保留说明");
  await a.type("Git 仓库地址", "ssh://git@gitlab.com/acme/demo.git");
  await a.press("创建项目");
  await a.waitUntil(() => sent(a, "git/clone").length === 1);
  const saved = savedWorkspace(a)!;
  const created = saved.projects.find((entry) => entry.title === "手动项目")!;
  expect(created.git).toEqual({ url: "ssh://git@gitlab.com/acme/demo.git" });
  expect(payload(a, "git/clone")).toEqual({
    projectId: created.id,
    url: "ssh://git@gitlab.com/acme/demo.git",
  });
});

test("GitHub 列表显示加载与仓库信息，选择后填入地址并保持选中", async () => {
  const server = workspaceServer();
  const states: Record<string, CloneState> = {};
  const repos = githubRepos();
  const net = network(
    {
      [route + "git/github"]: { body: { status: "ready", repos }, delay: 600 },
      ...cloneFixture(states),
    },
    server,
  );
  const a = await openWeb({ network: net });
  await a.press("label:新建项目 >> nth=0");
  await a.type("项目名称", "GitHub 项目");
  await a.press("从 GitHub 选择");
  await a.waitFor("正在读取 GitHub 仓库…");
  expect(a.shows("搜索仓库")).toBe(false);
  await a.waitFor("acme/demo", { timeout: 2500 });
  expect(a.shows("搜索仓库")).toBe(true);
  expect(a.texts().join(" ")).not.toContain("公开");
  expect(a.texts().join(" ")).not.toContain("演示仓库");
  expect(a.texts().join(" ")).toContain("私有");
  await a.press(inDialog("选择 GitHub 仓库", "acme/demo"));
  expect(a.value("Git 仓库地址")).toBe("https://github.com/acme/demo");
  await a.press("从 GitHub 选择");
  await a.waitFor("acme/demo", { timeout: 2500 });
  expect(a.accessibility(inDialog("选择 GitHub 仓库", "acme/demo"))?.selected).toBe(true);
  expect(a.accessibility(inDialog("选择 GitHub 仓库", "acme/secret"))?.selected).toBe(false);
  await a.press(inDialog("选择 GitHub 仓库", "返回项目表单"));
  expect(a.value("Git 仓库地址")).toBe("https://github.com/acme/demo");
  await a.press("创建项目");
  await a.waitUntil(() => sent(a, "git/clone").length === 1);
  expect(payload(a, "git/clone")).toMatchObject({
    url: "https://github.com/acme/demo",
  });
});

test("GitHub 仓库按名称与描述本地筛选，大小写不敏感且不重新请求", async () => {
  const a = await openGitHubPicker();
  expect(sent(a, "git/github")).toHaveLength(1);
  expect(a.shows("acme/demo")).toBe(true);
  expect(a.shows("acme/secret")).toBe(true);

  await a.type("搜索仓库", "SECRET");
  expect(a.shows("acme/secret")).toBe(true);
  expect(a.shows("acme/demo")).toBe(false);
  expect(sent(a, "git/github")).toHaveLength(1);

  await a.clear("搜索仓库");
  await a.type("搜索仓库", "secret");
  expect(a.shows("acme/secret")).toBe(true);
  expect(a.shows("acme/demo")).toBe(false);
  expect(sent(a, "git/github")).toHaveLength(1);

  await a.clear("搜索仓库");
  await a.type("搜索仓库", "演示");
  expect(a.shows("acme/demo")).toBe(true);
  expect(a.shows("acme/secret")).toBe(false);
  expect(sent(a, "git/github")).toHaveLength(1);

  await a.clear("搜索仓库");
  expect(a.shows("acme/demo")).toBe(true);
  expect(a.shows("acme/secret")).toBe(true);
  expect(sent(a, "git/github")).toHaveLength(1);
});

test("GitHub 仓库搜索无匹配时显示空态，可清除搜索恢复列表", async () => {
  const a = await openGitHubPicker();
  await a.type("搜索仓库", "zzzz");
  await a.waitFor("没有匹配的仓库");
  expect(a.texts().join(" ")).toContain("换个关键词，或清除搜索后查看全部仓库。");
  expect(a.shows("acme/demo")).toBe(false);
  expect(a.shows("acme/secret")).toBe(false);
  expect(a.shows("搜索仓库")).toBe(true);

  await a.press(inDialog("选择 GitHub 仓库", "清除搜索"));
  expect(a.value("搜索仓库")).toBe("");
  expect(a.shows("acme/demo")).toBe(true);
  expect(a.shows("acme/secret")).toBe(true);

  await a.type("搜索仓库", "zzzz");
  await a.waitFor("没有匹配的仓库");
  await a.clear("搜索仓库");
  expect(a.shows("acme/demo")).toBe(true);
  expect(a.shows("acme/secret")).toBe(true);
});

test("筛选后选择私有仓库回填地址，重新打开时搜索重置且选中态保留", async () => {
  const a = await openGitHubPicker();
  await a.type("搜索仓库", "secret");
  expect(a.shows("acme/secret")).toBe(true);
  expect(a.shows("acme/demo")).toBe(false);
  await a.press(inDialog("选择 GitHub 仓库", "acme/secret"));
  expect(a.value("Git 仓库地址")).toBe("https://github.com/acme/secret");

  await a.press("从 GitHub 选择");
  await a.waitFor("acme/demo");
  expect(a.value("搜索仓库")).toBe("");
  expect(a.shows("acme/demo")).toBe(true);
  expect(a.shows("acme/secret")).toBe(true);
  expect(a.accessibility(inDialog("选择 GitHub 仓库", "acme/secret"))?.selected).toBe(true);
  expect(a.accessibility(inDialog("选择 GitHub 仓库", "acme/demo"))?.selected).toBe(false);
});

test("GitHub 仓库列表简化：不显示公开与描述，保留私有标记和选中态", async () => {
  const a = await openGitHubPicker();
  const text = a.texts().join(" ");
  expect(text).not.toContain("公开");
  expect(text).not.toContain("演示仓库");
  expect(text).toContain("私有");
  expect(a.accessibility(inDialog("选择 GitHub 仓库", "acme/demo"))).toMatchObject({
    label: "acme/demo",
    selected: false,
  });
  expect(a.accessibility(inDialog("选择 GitHub 仓库", "acme/secret"))).toMatchObject({
    label: "acme/secret",
    selected: false,
  });
});

test("GitHub 列表错误可重试，空态与未登录均可返回手动填写", async () => {
  let attempts = 0;
  const net = network({
    [route + "git/github"]: () => {
      attempts += 1;
      if (attempts === 1) return { status: 502, body: { error: "服务暂时不可用" } };
      if (attempts === 2) return { body: { status: "ready", repos: [] } };
      return {
        body: {
          status: "unavailable",
          reason: "gh_not_logged_in",
          message: "GitHub CLI 尚未登录，请运行 gh auth login 后重试，或手动填写 Git 仓库地址。",
        },
      };
    },
  });
  const a = await openWeb({ network: net });
  await a.press("label:新建项目 >> nth=0");
  await a.press("从 GitHub 选择");
  await a.waitFor("无法读取 GitHub 仓库");
  expect(a.shows("搜索仓库")).toBe(false);
  await a.press(inDialog("选择 GitHub 仓库", "重试"));
  await a.waitFor("没有可选的 GitHub 仓库");
  expect(a.shows("搜索仓库")).toBe(false);
  await a.press(inDialog("选择 GitHub 仓库", "返回项目表单"));
  await a.press("从 GitHub 选择");
  await a.waitFor("无法列出 GitHub 仓库");
  expect(a.shows("搜索仓库")).toBe(false);
  expect(a.texts().join(" ")).toContain("GitHub CLI 尚未登录");
  await a.press(inDialog("选择 GitHub 仓库", "返回项目表单"));
  expect(a.value("项目名称")).toBe("");
});

test("项目设置显示、修改和清除绑定，不删除本地状态也不丢失其他字段", async () => {
  const server = workspaceServer(workspaceWithGit("https://github.com/acme/demo", "保留说明"));
  const states: Record<string, CloneState> = {
    super: {
      projectId: "super",
      status: "ready",
      path: "/tmp/repos/super/demo",
      url: "https://github.com/acme/demo",
      updatedAt: 5,
    },
  };
  const net = network(
    {
      ...statusFixture(states),
      ...cloneFixture(states, (body) => ({
        projectId: body.projectId,
        status: "ready",
        path: "/tmp/repos/super/next",
        url: body.url,
        updatedAt: 20,
      })),
    },
    server,
  );
  const a = await openWeb({ network: net });
  await a.waitUntil(() => sent(a, "git/status").length === 1);
  await a.wait(100);
  expect(a.shows("已克隆")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("/tmp/repos/super/demo");

  await a.press("项目选项");
  await a.press("项目设置");
  expect(a.value("项目名称")).toBe("SuperAgent");
  expect(a.value("项目说明")).toBe("保留说明");
  expect(a.value("Git 仓库地址")).toBe("https://github.com/acme/demo");
  expect(a.texts().join(" ")).toContain("已克隆 demo");
  expect(a.texts().join(" ")).toContain("/tmp/repos/super/demo");
  await a.clear("Git 仓库地址");
  await a.type("Git 仓库地址", "https://github.com/acme/next");
  await a.press("保存更改");
  await a.waitUntil(() => JSON.stringify(server.workspace).includes("acme/next"));
  const changed = server.workspace!.projects.find((entry) => entry.id === "super")!;
  expect(changed).toMatchObject({
    title: "SuperAgent",
    instructions: "保留说明",
    git: { url: "https://github.com/acme/next" },
  });
  expect(sent(a, "git/clone")).toHaveLength(1);
  await a.wait(100);
  expect(a.shows("已克隆")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("/tmp/repos/super/next");

  const saves = sent(a, "workspace/save").length;
  await a.press("项目选项");
  await a.press("项目设置");
  expect(a.value("Git 仓库地址")).toBe("https://github.com/acme/next");
  await a.press("保存更改");
  await a.waitUntil(() => sent(a, "workspace/save").length > saves);
  await a.wait(200);
  expect(sent(a, "git/clone")).toHaveLength(1);

  await a.press("项目选项");
  await a.press("项目设置");
  await a.clear("Git 仓库地址");
  await a.press("保存更改");
  await a.waitUntil(() => {
    const project = server.workspace!.projects.find((entry) => entry.id === "super")!;
    return !("git" in project);
  });
  const cleared = server.workspace!.projects.find((entry) => entry.id === "super")! as unknown as Record<
    string,
    unknown
  >;
  expect(Object.keys(cleared).sort()).toEqual(["id", "instructions", "title"]);
  expect(cleared.instructions).toBe("保留说明");
  expect(sent(a, "git/clone")).toHaveLength(1);
  expect(a.requests().filter((request) => /delete|remove/i.test(request.url))).toHaveLength(0);
  expect(a.shows("已克隆")).toBe(false);
  await a.press("项目选项");
  await a.press("项目设置");
  expect(a.texts().join(" ")).toContain("已克隆 next");
  expect(a.texts().join(" ")).toContain("/tmp/repos/super/next");
});

test("克隆失败显示原因，重试后再次请求并转为完成", async () => {
  const server = workspaceServer(workspaceWithGit());
  const states: Record<string, CloneState> = {
    super: {
      projectId: "super",
      status: "failed",
      code: "clone_auth_failed",
      error: "Git 认证失败，请检查本机 Git 凭据或 SSH 密钥后重试。",
      url: "https://github.com/acme/demo",
      updatedAt: 5,
    },
  };
  let cloneStarted = false;
  let polls = 0;
  const net = network(
    {
      ...statusFixture(states, (ids) => {
        if (!cloneStarted || ids.length !== 1 || ids[0] !== "super") return;
        polls += 1;
        if (polls === 1) {
          states.super = {
            projectId: "super",
            status: "cloning",
            url: "https://github.com/acme/demo",
            updatedAt: 11,
          };
        } else {
          states.super = {
            projectId: "super",
            status: "ready",
            path: "/tmp/repos/super/demo",
            url: "https://github.com/acme/demo",
            updatedAt: 12,
          };
        }
      }),
      ...cloneFixture(states, (body) => {
        cloneStarted = true;
        return { projectId: body.projectId, status: "queued", url: body.url, updatedAt: 10 };
      }),
    },
    server,
  );
  const a = await openWeb({ network: net });
  await a.waitFor("克隆失败 demo");
  expect(a.texts().join(" ")).toContain("Git 认证失败");
  await a.press("重试");
  await a.waitUntil(() => sent(a, "git/clone").length === 1);
  expect(payload(a, "git/clone")).toEqual({
    projectId: "super",
    url: "https://github.com/acme/demo",
  });
  expect(a.texts().join(" ")).toContain("等待克隆 demo");
  await a.waitFor("正在克隆 demo", { timeout: 3000 });
  await a.waitUntil(() => !a.shows("正在克隆 demo"), { timeout: 4000 });
  expect(a.shows("已克隆")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("/tmp/repos/super/demo");
});

test("离开项目后停止状态轮询，返回项目后恢复并完成", async () => {
  const server = workspaceServer(workspaceWithGit());
  const states: Record<string, CloneState> = {
    super: {
      projectId: "super",
      status: "cloning",
      url: "https://github.com/acme/demo",
      updatedAt: 1,
    },
  };
  let polls = 0;
  const net = network(
    {
      ...statusFixture(states, (ids) => {
        if (ids.length === 1 && ids[0] === "super") {
          polls += 1;
          if (polls >= 3) {
            states.super = {
              projectId: "super",
              status: "ready",
              path: "/tmp/repos/super/demo",
              url: "https://github.com/acme/demo",
              updatedAt: 2,
            };
          }
        }
      }),
    },
    server,
  );
  const a = await openWeb({ network: net });
  await a.waitFor("正在克隆 demo");
  await a.press("Math Agent");
  const before = sent(a, "git/status").length;
  await a.wait(3000);
  expect(sent(a, "git/status")).toHaveLength(before);
  expect(a.shows("正在克隆 demo")).toBe(false);
  await a.press("SuperAgent");
  await a.waitFor("正在克隆 demo");
  await a.waitUntil(() => !a.shows("正在克隆 demo"), { timeout: 5000 });
  expect(a.shows("已克隆")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("/tmp/repos/super/demo");
});

test("无绑定项目保持原有项目页面且不请求克隆状态", async () => {
  const a: App = await openWeb();
  expect(sent(a, "git/status")).toHaveLength(0);
  expect(a.shows("已克隆")).toBe(false);
  expect(a.shows("正在克隆")).toBe(false);
  expect(a.shows("克隆失败")).toBe(false);
});

test("克隆请求网络错误显示中文提示并可重试", async () => {
  const server = workspaceServer();
  const states: Record<string, CloneState> = {};
  let fail = true;
  const net = network(
    {
      [route + "git/clone"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as { projectId: string; url: string };
        if (fail) return { error: "Failed to fetch" };
        const state: CloneState = {
          projectId: body.projectId,
          status: "ready",
          path: "/tmp/repos/acme/demo",
          url: body.url,
          updatedAt: Date.now() + 60_000,
        };
        states[body.projectId] = state;
        return { body: state };
      },
      ...statusFixture(states),
    },
    server,
  );
  const a = await openWeb({ network: net });
  await a.press("label:新建项目 >> nth=0");
  await a.type("项目名称", "网络错误");
  await a.type("Git 仓库地址", "https://github.com/acme/demo");
  await a.press("创建项目");
  await a.waitUntil(() => sent(a, "git/clone").length === 1);
  await a.waitFor("克隆失败 demo");
  expect(a.texts().join(" ")).toContain("无法连接本机服务，请检查服务状态后重试。");
  expect(a.texts().join(" ")).not.toContain("Failed to fetch");
  fail = false;
  await a.press("重试");
  await a.waitUntil(() => sent(a, "git/clone").length === 2);
  await a.waitUntil(() => !a.shows("克隆失败 demo"));
  expect(a.shows("已克隆")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("/tmp/repos/acme/demo");
});

test("活动克隆期间修改绑定 URL：保存成功但 clone 409 显示待重试，稍后可重试", async () => {
  const oldUrl = "https://github.com/acme/one";
  const newUrl = "https://github.com/acme/two";
  const server = workspaceServer(workspaceWithGit(oldUrl));
  const states: Record<string, CloneState> = {
    super: {
      projectId: "super",
      status: "cloning",
      url: oldUrl,
      updatedAt: Date.now() - 10_000,
    },
  };
  let busy = true;
  const net = network(
    {
      ...statusFixture(states),
      [route + "git/clone"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as { projectId: string; url: string };
        if (busy) {
          return {
            status: 409,
            body: {
              error: "该项目正在克隆其他仓库，请等待结束后重试",
              code: "clone_in_progress",
            },
          };
        }
        const state: CloneState = {
          projectId: body.projectId,
          status: "ready",
          path: "/tmp/repos/super/two",
          url: body.url,
          updatedAt: Date.now() + 60_000,
        };
        states.super = state;
        return { body: state };
      },
    },
    server,
  );
  const a = await openWeb({ network: net });
  await a.waitFor("正在克隆 one");
  await a.press("项目选项");
  await a.press("项目设置");
  expect(a.value("Git 仓库地址")).toBe(oldUrl);
  await a.clear("Git 仓库地址");
  await a.type("Git 仓库地址", newUrl);
  await a.press("保存更改");
  await a.waitUntil(() => JSON.stringify(server.workspace).includes("acme/two"));
  await a.waitUntil(() => sent(a, "git/clone").length === 1);
  expect(payload(a, "git/clone")).toEqual({ projectId: "super", url: newUrl });
  await a.waitFor("克隆失败 two");
  expect(a.texts().join(" ")).toContain("该项目正在克隆其他仓库，请等待结束后重试。");
  expect(a.shows("已克隆 one")).toBe(false);
  busy = false;
  await a.press("重试");
  await a.waitUntil(() => sent(a, "git/clone").length === 2);
  await a.waitUntil(() => !a.shows("克隆失败 two"));
  expect(a.shows("已克隆")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("/tmp/repos/super/two");
});

test("状态或响应 URL 与当前绑定不一致时不显示为已克隆并可重试", async () => {
  const oldUrl = "https://github.com/acme/one";
  const newUrl = "https://github.com/acme/two";
  const server = workspaceServer(workspaceWithGit(newUrl));
  const states: Record<string, CloneState> = {
    super: {
      projectId: "super",
      status: "ready",
      path: "/tmp/repos/super/one",
      url: oldUrl,
      updatedAt: Date.now() - 10_000,
    },
  };
  let attempts = 0;
  const net = network(
    {
      ...statusFixture(states),
      [route + "git/clone"]: (request: StubRequest) => {
        const body = JSON.parse(request.body ?? "{}") as { projectId: string; url: string };
        attempts += 1;
        if (attempts === 1) {
          return {
            body: {
              projectId: body.projectId,
              status: "ready",
              path: "/tmp/repos/super/one",
              url: oldUrl,
              updatedAt: Date.now() + 60_000,
            },
          };
        }
        const state: CloneState = {
          projectId: body.projectId,
          status: "ready",
          path: "/tmp/repos/super/two",
          url: newUrl,
          updatedAt: Date.now() + 120_000,
        };
        states.super = state;
        return { body: state };
      },
    },
    server,
  );
  const a = await openWeb({ network: net });
  await a.waitFor("克隆待重试 two");
  expect(a.texts().join(" ")).toContain("本地克隆状态与当前绑定的仓库不一致");
  expect(a.shows("已克隆 one")).toBe(false);
  expect(a.shows("已克隆 two")).toBe(false);
  await a.press("重试");
  await a.waitUntil(() => sent(a, "git/clone").length === 1);
  expect(payload(a, "git/clone")).toEqual({ projectId: "super", url: newUrl });
  await a.waitFor("克隆失败 two");
  expect(a.texts().join(" ")).toContain("该项目正在克隆其他仓库，请等待结束后重试。");
  expect(a.shows("已克隆 one")).toBe(false);
  await a.press("重试");
  await a.waitUntil(() => sent(a, "git/clone").length === 2);
  await a.waitUntil(() => !a.shows("克隆待重试 two"));
  expect(a.shows("已克隆")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("/tmp/repos/super/two");
});

test("多项目工作区只查询当前绑定项目的状态，不触发 projectIds 上限", async () => {
  const workspace = fixture();
  workspace.projects = Array.from({ length: 260 }, (_, i) => ({
    id: "p" + i,
    title: "项目 " + i,
    instructions: "",
    ...(i === 259 ? { git: { url: "https://github.com/acme/demo" } } : {}),
  }));
  workspace.project = "p259";
  workspace.sessions = {};
  workspace.drafts = {};
  const server = workspaceServer(workspace);
  const states: Record<string, CloneState> = {
    p259: {
      projectId: "p259",
      status: "ready",
      path: "/tmp/repos/p259/demo",
      url: "https://github.com/acme/demo",
      updatedAt: Date.now() - 10_000,
    },
  };
  const a = await openWeb({ network: network(statusFixture(states), server) });
  await a.waitUntil(() => sent(a, "git/status").length === 1);
  await a.wait(100);
  expect(a.shows("已克隆")).toBe(false);
  expect(a.texts().join(" ")).not.toContain("/tmp/repos/p259/demo");
  expect(sent(a, "git/status")).toHaveLength(1);
  expect(payload(a, "git/status")).toEqual({ projectIds: ["p259"] });
});

function readyClone(path: string, projectId = "super", url = "https://github.com/acme/demo"): CloneState {
  return { projectId, status: "ready", path, url, updatedAt: 20 };
}

test("带 Git 绑定的新会话在 prepare 传项目标识，消息保留项目说明和正文", async () => {
  const server = workspaceServer(workspaceWithGit(undefined, "先查看测试"));
  const states: Record<string, CloneState> = { super: readyClone("/tmp/repos/super/demo") };
  const a = await openWeb({ network: network(statusFixture(states), server) });
  await a.waitUntil(() => sent(a, "git/status").length === 1);
  await a.wait(100);
  expect(a.shows("已克隆")).toBe(false);
  const before = sent(a, "git/status").length;

  await a.type("消息", "查看仓库文件");
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(payload(a, "prepare")).toEqual({ title: "查看仓库文件", projectId: "super" });
  const sentInput = payload(a, "send");
  expect(sentInput.text).toContain("查看仓库文件\n\n");
  expect(sentInput.text).toContain(JSON.stringify({ 项目说明: "先查看测试" }));
  expect(sent(a, "git/status")).toHaveLength(before);
  expect(a.shows("查看仓库文件")).toBe(true);
});

test("未克隆完成的项目也传 projectId，无 Git 绑定时不传", async () => {
  const cloning = workspaceServer(workspaceWithGit());
  const cloningStates: Record<string, CloneState> = {
    super: { projectId: "super", status: "cloning", url: "https://github.com/acme/demo", updatedAt: 10 },
  };
  const a = await openWeb({ network: network(statusFixture(cloningStates), cloning) });
  await a.waitFor("正在克隆 demo");
  await a.type("消息", "进行中消息");
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(payload(a, "prepare").projectId).toBe("super");
  expect(payload(a, "send").text).toBe("进行中消息");

  const failed = workspaceServer(workspaceWithGit());
  const failedStates: Record<string, CloneState> = {
    super: {
      projectId: "super",
      status: "failed",
      code: "clone_auth_failed",
      error: "Git 认证失败",
      path: "/tmp/repos/super/stale",
      url: "https://github.com/acme/demo",
      updatedAt: 10,
    },
  };
  const b = await openWeb({ network: network(statusFixture(failedStates), failed) });
  await b.waitFor("克隆失败 demo");
  await b.type("消息", "失败消息");
  await b.press("发送");
  await b.waitFor("复制回复");
  expect(payload(b, "prepare").projectId).toBe("super");
  expect(payload(b, "send").text).toBe("失败消息");

  const c = await openWeb();
  await c.type("消息", "无绑定消息");
  await c.press("发送");
  await c.waitFor("复制回复");
  expect(payload(c, "prepare")).toEqual({ title: "无绑定消息" });
  expect(payload(c, "send").text).toBe("无绑定消息");
});

test("打开已有 Git 项目会话发送时携带项目标识，不等克隆状态请求", async () => {
  const states: Record<string, CloneState> = { super: readyClone("/tmp/repos/super/demo") };
  const existingSend = frame({ type: "session", sessionId: "example-2" }) +
    frame({ type: "done", sessionId: "example-2", stopReason: "end_turn", text: "已读取仓库" });
  const a = await openWeb({
    network: network({
      [route + "git/status"]: { delay: 60000, body: { states } },
      [route + "send"]: { body: existingSend },
    }, workspaceServer(workspaceWithGit())),
  });
  await a.press("打开 Peri登录对接问题");
  await a.waitFor("继续任务吧");
  await a.type("消息", "继续并读取文件");
  await a.press("发送");
  await a.waitFor("已读取仓库");
  expect(payload(a, "prepare")).toEqual({ sessionId: "example-2", projectId: "super" });
  expect(payload(a, "send").text).toBe("继续并读取文件");
  expect(sent(a, "git/status")).toHaveLength(1);
  expect(payload(a, "git/status")).toEqual({ projectIds: ["super"] });
});

test("切换项目后 prepare 传当前项目标识", async () => {
  const workspace = workspaceWithGit();
  workspace.projects.find((entry) => entry.id === "math")!.git = { url: "https://github.com/acme/math" };
  const states: Record<string, CloneState> = { super: readyClone("/tmp/repos/super/demo") };
  const a = await openWeb({ network: network(statusFixture(states), workspaceServer(workspace)) });
  await a.waitUntil(() => sent(a, "git/status").length === 1);
  await a.wait(100);
  expect(a.shows("已克隆")).toBe(false);
  await a.press("Math Agent");
  await a.type("消息", "数学问题");
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(payload(a, "prepare").projectId).toBe("math");
  expect(payload(a, "send").text).toBe("数学问题");
});

test("dot 会话的 prepare 不传 projectId", async () => {
  const states: Record<string, CloneState> = { super: readyClone("/tmp/repos/super/demo") };
  const dotId = "dot-git";
  const a = await openWeb({
    network: network({
      ...statusFixture(states),
      [route + "dot"]: { body: { sessionId: dotId, recovered: false } },
      [route + "load"]: {
        body: { sessionId: dotId, status: "idle", messages: [{ role: "user", text: "dot 历史" }] },
      },
      [route + "prepare"]: { body: { model: "alpha", sessionId: dotId } },
      [route + "send"]: {
        body: frame({ type: "session", sessionId: dotId }) +
          frame({ type: "done", sessionId: dotId, stopReason: "end_turn", text: "dot 完成" }),
      },
    }, workspaceServer(workspaceWithGit())),
  });
  await a.waitUntil(() => sent(a, "git/status").length === 1);
  await a.wait(100);
  expect(a.shows("已克隆")).toBe(false);
  await a.press("dot");
  await a.waitFor("dot 历史");
  await a.type("消息", "dot 消息");
  await a.press("发送");
  await a.waitFor("dot 完成");
  expect(payload(a, "prepare")).toEqual({ sessionId: dotId });
  expect(payload(a, "send").text).toBe("dot 消息");
});

test("克隆状态查询失败不影响发送或 prepare 中的项目标识", async () => {
  const a = await openWeb({
    network: network({
      [route + "git/status"]: { error: "Failed to fetch" },
    }, workspaceServer(workspaceWithGit())),
  });
  await a.wait(100);
  await a.type("消息", "无状态消息");
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(sent(a, "send")).toHaveLength(1);
  expect(payload(a, "prepare").projectId).toBe("super");
  expect(payload(a, "send").text).toBe("无状态消息");
});

test("克隆状态 URL 不匹配时仍由 bridge 按项目标识判断能否准备工作树", async () => {
  const states: Record<string, CloneState> = {
    super: readyClone("/tmp/repos/super/old", "super", "https://github.com/acme/old"),
  };
  const a = await openWeb({
    network: network(statusFixture(states), workspaceServer(workspaceWithGit("https://github.com/acme/demo"))),
  });
  await a.waitFor("克隆待重试 demo");
  await a.type("消息", "当前绑定消息");
  await a.press("发送");
  await a.waitFor("复制回复");
  expect(payload(a, "prepare").projectId).toBe("super");
  expect(payload(a, "send").text).toBe("当前绑定消息");
});

test("prepare 无法就位工作树时提示冲突，保留草稿且不发送", async () => {
  const message = "会话工作目录已被占用，未覆盖现有文件。请新建项目会话。";
  const a = await openWeb({
    network: network({
      [route + "prepare"]: { status: 409, body: { error: message, code: "worktree_conflict" } },
    }, workspaceServer(workspaceWithGit())),
  });
  await a.type("消息", "保留这一条草稿");
  await a.press("发送");
  await a.waitFor(message);
  expect(payload(a, "prepare").projectId).toBe("super");
  expect(a.value("消息")).toBe("保留这一条草稿");
  expect(sent(a, "send")).toHaveLength(0);
});
