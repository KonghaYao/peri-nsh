import { batch, computed, effect, lifecycle, signal, untracked } from "nsh";
import { cleanWorkspaceValue, readWorkspace, snapshot, workspaceKey } from "../storage/snapshot";
import { clearLegacyStorage, LegacyWorkspaceError, openLegacyWorkspace } from "../storage/legacy";
import { workspace, type Workspace, type SessionInfo, type ThreadState } from "../domain";
import { close, compact, drawer, tab, visit } from "./shell";
import { setCwd } from "./connection";
import { api, ApiError } from "../client/http";

export const current = signal("");
// The dot session id comes from the bridge config, never from workspace data.
export type DotMapping = { dotSessionId?: string; dotUnavailable?: boolean };
export const dotSession = signal("");
export const dotUnavailable = signal(false);
export const dotLoading = signal(false);
export const dotActive = computed(() => !!dotSession() && current() === dotSession());

export const data = signal(workspace());
export const collapsed = computed(() => data().collapsed ?? false);
export const sidebarWidth = computed(() => data().sidebarWidth ?? 280);
export function setSidebarWidth(width: number) {
  if (!Number.isFinite(width)) return;
  const value = Math.max(224, Math.min(Math.round(width), 440));
  if (value !== sidebarWidth()) change({ sidebarWidth: value });
}

// The Mini session list and the loaded messages both live only in
// memory. The bridge keeps projects, sources, drafts and session ownership.
export const remote = signal<SessionInfo[]>([]);
export const cursor = signal("");
export const histories = signal<Record<string, ThreadState>>({});
export const allProjects = computed(() => data().projects);
export const group = computed(() => data().project);
export const project = computed(() => allProjects().find((p) => p.id === group()));
export const sources = computed(() => data().sources.filter((s) => s.project === group()));

export const ready = signal(false);
export const unreadable = signal<string | null>(null);
export const busy = signal(false);
export const activeThread = signal("");
export const epoch = signal(0);
export const storageError = signal("");

export function navigate(id: string, t = "") {
  batch(() => {
    if (data().project !== id) change({ project: id, lastProject: id || null });
    current.set(t);
    tab.set("chats");
    close();
  });
}
export function toggleSide() {
  if (compact()) drawer.update((v) => !v);
  else change({ collapsed: !collapsed() });
}

type Target = { port: string; pairing: string; instance: string };
type WorkspaceResponse = { revision: string; workspace: Workspace | null };

let flushTimer: number | undefined;
let dirty = false;
let changeVersion = 0;
let storeKey = "";
let revision = "";
let writing: Promise<boolean> = Promise.resolve(true);
let changedElsewhere = false;
export function flush(): Promise<boolean> {
  clearTimeout(flushTimer);
  if (!dirty || !ready()) return writing;
  let body: string;
  try {
    body = snapshot(data());
  } catch (e) {
    storageError.set("尚未保存 · " + String(e));
    return writing.then(() => false);
  }
  dirty = false;
  const target = storeKey;
  const savedVersion = changeVersion;
  writing = writing.then(async () => {
    try {
      if (changedElsewhere) throw Error("其他窗口已修改数据。请先备份当前内容，再重新打开。");
      const saved = await api<{ revision: string }>("workspace/save", {
        baseRevision: revision,
        workspace: JSON.parse(body),
      });
      if (storeKey === target) revision = saved.revision;
      if (changeVersion === savedVersion) dirty = false;
      storageError.set("");
      return true;
    } catch (e) {
      dirty = true;
      if (
        e instanceof ApiError &&
        (e.code === "workspace_conflict" || (e.status === 409 && /其他窗口已修改/.test(e.message)))
      ) {
        changedElsewhere = true;
        storageError.set("尚未保存 · 其他窗口已修改数据。请先备份当前内容，再重新打开。");
      } else {
        storageError.set("尚未保存 · " + String(e));
      }
      return false;
    }
  });
  return writing;
}
export function observe() {
  effect(() => {
    if (lifecycle() !== "active") untracked(() => void flush());
  });
}
export function change(delta: Partial<Workspace>) {
  data.update((d) => ({ ...d, ...delta }));
  changeVersion += 1;
  dirty = true;
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => void flush(), 150);
}

export async function switchWorkspace(path = "", expected = visit(), target?: Target) {
  if (activeThread()) throw Error("请先结束当前任务");
  const pending = flush();
  if (!(await pending)) throw Error("当前工作区未保存，无法切换");
  const key = workspaceKey(path);
  let loaded!: Workspace;
  let loadedRevision = "";
  let response: WorkspaceResponse;
  try {
    response = await api<WorkspaceResponse>("workspace", {}, target);
  } catch (error) {
    if (error instanceof ApiError && error.code === "workspace_unreadable") {
      unreadable.set(error.raw ?? error.message);
    }
    throw error;
  }
  if (response.workspace === null) {
    let legacy: Awaited<ReturnType<typeof openLegacyWorkspace>>;
    try {
      legacy = await openLegacyWorkspace(path);
    } catch (error) {
      if (error instanceof LegacyWorkspaceError && error.raw !== undefined) unreadable.set(error.raw);
      else unreadable.set(error instanceof Error ? error.message : String(error));
      throw error;
    }
    if (legacy.raw !== null) {
      let migrated: Workspace;
      try {
        migrated = readWorkspace(legacy.raw);
      } catch (error) {
        unreadable.set(legacy.raw);
        throw error;
      }
      try {
        const saved = await api<{ revision: string }>("workspace/save", {
          baseRevision: response.revision,
          workspace: migrated,
        }, target);
        loadedRevision = saved.revision;
        loaded = migrated;
        await legacy.remove();
      } catch (error) {
        if (error instanceof ApiError && error.code === "workspace_conflict") {
          const fresh = await api<WorkspaceResponse>("workspace", {}, target);
          if (!fresh.workspace) throw error;
          try {
            loaded = cleanWorkspaceValue(fresh.workspace);
          } catch (invalid) {
            unreadable.set(JSON.stringify(fresh.workspace));
            throw invalid;
          }
          loadedRevision = fresh.revision;
        } else {
          // Keep the old copy and make it exportable instead of dropping it
          // or falling back to the default workspace.
          unreadable.set(legacy.raw);
          throw error;
        }
      }
    } else {
      loaded = workspace();
      loadedRevision = response.revision;
    }
  } else {
    try {
      loaded = cleanWorkspaceValue(response.workspace);
    } catch (error) {
      unreadable.set(JSON.stringify(response.workspace));
      throw error;
    }
    loadedRevision = response.revision;
  }
  if (expected !== visit() || activeThread()) return false;
  if (dirty || writing !== pending) throw Error("当前工作区已更改，请保存后重试");
  batch(() => {
    storeKey = key;
    revision = loadedRevision;
    changedElsewhere = false;
    storageError.set("");
    unreadable.set(null);
    setCwd(path);
    data.set(loaded);
    histories.set({});
    remote.set([]);
    cursor.set("");
    dotSession.set("");
    dotUnavailable.set(false);
    epoch.update((n) => n + 1);
    navigate(loaded.project || loaded.projects[0]?.id || "");
    ready.set(true);
  });
  if (response.workspace !== null) {
    await clearLegacyStorage(path).catch(() => {});
  }
  return true;
}
