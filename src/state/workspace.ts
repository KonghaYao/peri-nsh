import { batch, computed, effect, lifecycle, signal, untracked } from "nsh";
import { cleanWorkspaceValue, readWorkspace, snapshot, workspaceKey } from "../storage/snapshot";
import { clearLegacyStorage, LegacyWorkspaceError, openLegacyWorkspace } from "../storage/legacy";
import { workspace, type Workspace, type SessionInfo, type ThreadState } from "../domain";
import { close, compact, setTab, tell, toggleDrawer, visit } from "./shell";
import { setCwd } from "./connection";
import { api, ApiError } from "../client/http";

const currentState = signal("");
const dotSessionState = signal("");
const dotUnavailableState = signal(false);
const dotLoadingState = signal(false);
const dataState = signal(workspace());
const historiesState = signal<Record<string, ThreadState>>({});
const readyState = signal(false);
const unreadableState = signal<string | null>(null);
const activeThreadState = signal("");
const epochState = signal(0);
const storageErrorState = signal("");

// The dot session id comes from the bridge config, never from workspace data.
export type DotMapping = { dotSessionId?: string; dotUnavailable?: boolean };
/** The active conversation id (tracked where it is read). */
export const current = () => currentState();
/** The dot session id reported by the bridge config (tracked where it is read). */
export const dotSession = () => dotSessionState();
/** Whether the bridge dot mapping is unavailable (tracked where it is read). */
export const dotUnavailable = () => dotUnavailableState();
/** Whether the dot session id is being fetched (tracked where it is read). */
export const dotLoading = () => dotLoadingState();
export const dotActive = computed(() => !!dotSessionState() && currentState() === dotSessionState());

/** The local workspace snapshot (tracked where it is read). */
export const data = () => dataState();
export const collapsed = computed(() => dataState().collapsed ?? false);
export const sidebarWidth = computed(() => dataState().sidebarWidth ?? 280);
export function setSidebarWidth(width: number) {
  if (!Number.isFinite(width)) return;
  const value = Math.max(224, Math.min(Math.round(width), 440));
  if (value !== sidebarWidth()) change({ sidebarWidth: value });
}

// The Mini session list and the loaded messages both live only in
// memory. The bridge keeps projects, sources, drafts and session ownership.
const remoteState = signal<SessionInfo[]>([]);
const cursorState = signal("");
/** The Mini session list loaded from the server (tracked where it is read). */
export const remote = () => remoteState();
/** The cursor for loading older sessions, or empty when exhausted (tracked where it is read). */
export const cursor = () => cursorState();
/** Loaded thread histories keyed by session id (tracked where it is read). */
export const histories = () => historiesState();
export const allProjects = computed(() => dataState().projects);
export const group = computed(() => dataState().project);
export const project = computed(() => allProjects().find((p) => p.id === group()));
const allSources = computed(() => dataState().sources);
export const sources = computed(() => allSources().filter((s) => s.project === group()));

/** Whether a workspace has been loaded (tracked where it is read). */
export const ready = () => readyState();
/** The unreadable workspace payload, or null when none was found (tracked where it is read). */
export const unreadable = () => unreadableState();
const busyState = signal(false);
/** Whether a request is in flight (tracked where it is read). */
export const busy = () => busyState();
/** The conversation currently running a turn (tracked where it is read). */
export const activeThread = () => activeThreadState();
/** The workspace load generation (tracked where it is read). */
export const epoch = () => epochState();
/** The latest workspace save error (tracked where it is read). */
export const storageError = () => storageErrorState();

/** Selects the active conversation. */
export function setCurrent(next: string) {
  currentState.set(next);
}
/** Records the dot session id supplied by the bridge config. */
export function setDotSession(next: string) {
  dotSessionState.set(next);
}
/** Records whether the bridge dot mapping is unavailable. */
export function setDotUnavailable(next: boolean) {
  dotUnavailableState.set(next);
}
/** Records whether the dot session id is being fetched. */
export function setDotLoading(next: boolean) {
  dotLoadingState.set(next);
}
/** Selects the conversation currently running a turn. */
export function setActiveThread(next: string) {
  activeThreadState.set(next);
}
/** Applies a transform to the loaded thread histories. */
export function updateHistories(fn: (all: Record<string, ThreadState>) => Record<string, ThreadState>) {
  historiesState.update(fn);
}
/** Records the Mini session list loaded from the server. */
export function setRemote(next: SessionInfo[]) {
  remoteState.set(next);
}
/** Records the cursor for loading older sessions. */
export function setCursor(next: string) {
  cursorState.set(next);
}
/** Records whether a request is in flight. */
export function setBusy(next: boolean) {
  busyState.set(next);
}

export function navigate(id: string, t = "") {
  batch(() => {
    if (data().project !== id) change({ project: id, lastProject: id || null });
    setCurrent(t);
    setTab("chats");
    close();
  });
}
export function toggleSide() {
  if (compact()) toggleDrawer();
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
    storageErrorState.set("尚未保存 · " + String(e));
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
      storageErrorState.set("");
      return true;
    } catch (e) {
      dirty = true;
      if (
        e instanceof ApiError &&
        (e.code === "workspace_conflict" || (e.status === 409 && /其他窗口已修改/.test(e.message)))
      ) {
        changedElsewhere = true;
        storageErrorState.set("尚未保存 · 其他窗口已修改数据。请先备份当前内容，再重新打开。");
      } else {
        storageErrorState.set("尚未保存 · " + String(e));
      }
      return false;
    }
  });
  return writing;
}
export async function flushAndNotify(message: string) {
  const generation = epoch(), page = visit();
  if (await flush() && generation === epoch() && page === visit()) tell(message);
}
export function observe() {
  effect(() => {
    if (lifecycle() !== "active") untracked(() => void flush());
  });
}
export function change(delta: Partial<Workspace>) {
  dataState.update((d) => ({ ...d, ...delta }));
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
      unreadableState.set(error.raw ?? error.message);
    }
    throw error;
  }
  if (response.workspace === null) {
    let legacy: Awaited<ReturnType<typeof openLegacyWorkspace>>;
    try {
      legacy = await openLegacyWorkspace(path);
    } catch (error) {
      if (error instanceof LegacyWorkspaceError && error.raw !== undefined) unreadableState.set(error.raw);
      else unreadableState.set(error instanceof Error ? error.message : String(error));
      throw error;
    }
    if (legacy.raw !== null) {
      let migrated: Workspace;
      try {
        migrated = readWorkspace(legacy.raw);
      } catch (error) {
        unreadableState.set(legacy.raw);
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
            unreadableState.set(JSON.stringify(fresh.workspace));
            throw invalid;
          }
          loadedRevision = fresh.revision;
        } else {
          // Keep the old copy and make it exportable instead of dropping it
          // or falling back to the default workspace.
          unreadableState.set(legacy.raw);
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
      unreadableState.set(JSON.stringify(response.workspace));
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
    storageErrorState.set("");
    unreadableState.set(null);
    setCwd(path);
    dataState.set(loaded);
    historiesState.set({});
    setRemote([]);
    setCursor("");
    dotSessionState.set("");
    dotUnavailableState.set(false);
    epochState.update((n) => n + 1);
    navigate(loaded.project || loaded.projects[0]?.id || "");
    readyState.set(true);
  });
  if (response.workspace !== null) {
    await clearLegacyStorage(path).catch(() => {});
  }
  return true;
}
