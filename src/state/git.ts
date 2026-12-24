import { signal, untracked } from "nsh";
import { ApiError, gitClone, gitStatus, type GitCloneState } from "../client/api";
import { sameGitUrl } from "../../shared/git-url.mjs";
import { epoch, ready } from "./workspace";
import { instance } from "./connection";

type Entry = { epoch: number; instance: string; state: GitCloneState };

const statesState = signal<Record<string, Entry>>({});
const pendingLoads = new Map<string, Promise<GitCloneState | undefined>>();

function sameState(a: GitCloneState, b: GitCloneState) {
  return (
    a.status === b.status &&
    a.path === b.path &&
    a.error === b.error &&
    a.code === b.code &&
    a.url === b.url &&
    a.updatedAt === b.updatedAt
  );
}

/** The clone state for one project in the current workspace (tracked where it is read). */
export function cloneState(projectId: string): GitCloneState | undefined {
  const entry = statesState()[projectId];
  if (!entry) return undefined;
  if (entry.epoch !== epoch() || entry.instance !== instance()) return undefined;
  return entry.state;
}

/** The absolute local path of a ready clone matching this project's repository, if available. */
export function clonePath(projectId: string, url: string): string {
  const state = cloneState(projectId);
  if (!state || state.status !== "ready") return "";
  if (state.url && url && !sameGitUrl(state.url, url)) return "";
  const path = typeof state.path === "string" ? state.path.trim() : "";
  if (!path || /[\u0000-\u001f\u007f]/.test(path)) return "";
  return path;
}

/** Loads one project's clone state in the current workspace, reusing known or in-flight results. */
export function loadCloneState(
  projectId: string,
  options?: { epoch: number; instance: string; refresh?: boolean },
): Promise<GitCloneState | undefined> {
  const requestEpoch = options?.epoch ?? untracked(() => epoch());
  const requestInstance = options?.instance ?? untracked(() => instance());
  if (!requestEpoch || !requestInstance || !untracked(() => ready())) return Promise.resolve(undefined);
  const known = untracked(() => cloneState(projectId));
  if (known && !options?.refresh) return Promise.resolve(known);
  const key = requestEpoch + ":" + requestInstance + ":" + projectId;
  const pending = pendingLoads.get(key);
  if (pending) return pending;
  let load: Promise<GitCloneState | undefined>;
  try {
    load = gitStatus([projectId])
      .then((result) => {
        if (requestEpoch !== epoch() || requestInstance !== instance()) return undefined;
        const states = result?.states;
        if (!states || typeof states !== "object") return undefined;
        mergeCloneStates(states, requestEpoch, requestInstance);
        return cloneState(projectId);
      })
      .catch(() => undefined)
      .finally(() => {
        if (pendingLoads.get(key) === load) pendingLoads.delete(key);
      });
  } catch {
    return Promise.resolve(undefined);
  }
  pendingLoads.set(key, load);
  return load;
}

/** Records a clone state if the workspace connection has not changed meanwhile. */
export function setCloneState(
  projectId: string,
  state: GitCloneState,
  scope?: { epoch: number; instance: string },
) {
  const requestEpoch = scope?.epoch ?? epoch();
  const requestInstance = scope?.instance ?? instance();
  if (requestEpoch !== epoch() || requestInstance !== instance()) return;
  const existing = statesState()[projectId];
  if (
    existing &&
    existing.epoch === requestEpoch &&
    existing.instance === requestInstance &&
    existing.state.updatedAt > state.updatedAt
  ) {
    return;
  }
  if (
    existing &&
    existing.epoch === requestEpoch &&
    existing.instance === requestInstance &&
    sameState(existing.state, state)
  ) {
    return;
  }
  statesState.update((all) => ({
    ...all,
    [projectId]: { epoch: requestEpoch, instance: requestInstance, state },
  }));
}

/** Merges a status response for the current workspace without replacing newer local state. */
export function mergeCloneStates(
  states: Record<string, GitCloneState>,
  requestEpoch: number,
  requestInstance: string,
) {
  if (requestEpoch !== epoch() || requestInstance !== instance()) return;
  const current = statesState();
  const next: Record<string, Entry> = {};
  let changed = false;
  for (const [id, entry] of Object.entries(current)) {
    if (entry.epoch === requestEpoch && entry.instance === requestInstance) next[id] = entry;
    else changed = true;
  }
  for (const [id, state] of Object.entries(states)) {
    const existing = next[id];
    if (existing && existing.state.updatedAt > state.updatedAt) continue;
    if (existing && sameState(existing.state, state)) continue;
    next[id] = { epoch: requestEpoch, instance: requestInstance, state };
    changed = true;
  }
  if (changed) statesState.set(next);
}

function cloneRequestFailure(error: unknown): { code: string; error: string } {
  if (error instanceof ApiError) {
    if (error.code === "git_target_unsafe") {
      return { code: "git_target_unsafe", error: "本地克隆目录不安全，请检查 --repos-dir 配置后重试。" };
    }
    if (error.code === "clone_in_progress") {
      return { code: "clone_in_progress", error: "该项目正在克隆其他仓库，请等待结束后重试。" };
    }
    if (error.status === 409) {
      return { code: error.code || "clone_conflict", error: error.message || "状态已变化，请稍后重试。" };
    }
    if (error.status === 400) {
      return { code: "invalid_input", error: error.message || "Git 仓库地址无效，请检查后重试。" };
    }
    if (error.status === 401) return { code: "clone_unauthorized", error: "连接凭据已失效，请重新连接。" };
    if (error.status === 403) return { code: "clone_forbidden", error: "当前操作不被允许。" };
    if (error.status === 429) return { code: "clone_rate_limited", error: "请求过于频繁，请稍后重试。" };
    return { code: "clone_unavailable", error: "本机服务暂时不可用，请稍后重试。" };
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { code: "clone_request_timeout", error: "克隆请求超时，请稍后重试。" };
  }
  return { code: "clone_request_failed", error: "无法连接本机服务，请检查服务状态后重试。" };
}

/** Starts a clone for a saved project binding and records its state. */
export async function requestClone(projectId: string, url: string): Promise<GitCloneState> {
  const requestEpoch = epoch();
  const requestInstance = instance();
  const fail = (failure: { code: string; error: string }): GitCloneState => {
    const failed: GitCloneState = {
      projectId,
      status: "failed",
      code: failure.code,
      error: failure.error,
      url,
      updatedAt: Date.now(),
    };
    setCloneState(projectId, failed, { epoch: requestEpoch, instance: requestInstance });
    return failed;
  };
  try {
    const response = await gitClone(projectId, url);
    if (response.url && !sameGitUrl(response.url, url)) {
      return fail({
        code: "clone_url_mismatch",
        error: "该项目正在克隆其他仓库，请等待结束后重试。",
      });
    }
    const state = { ...response, projectId };
    setCloneState(projectId, state, { epoch: requestEpoch, instance: requestInstance });
    return state;
  } catch (error) {
    return fail(cloneRequestFailure(error));
  }
}
