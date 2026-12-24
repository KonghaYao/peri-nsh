import { signal } from "nsh";
import { gitClone, type GitCloneState } from "../client/api";
import { epoch } from "./workspace";
import { instance } from "./connection";

type Entry = { epoch: number; instance: string; state: GitCloneState };

const statesState = signal<Record<string, Entry>>({});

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

/** Starts a clone for a saved project binding and records its state. */
export async function requestClone(projectId: string, url: string): Promise<GitCloneState> {
  const requestEpoch = epoch();
  const requestInstance = instance();
  try {
    const response = await gitClone(projectId, url);
    const state = { ...response, projectId };
    setCloneState(projectId, state, { epoch: requestEpoch, instance: requestInstance });
    return state;
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : "无法开始克隆，请重试。";
    const failed: GitCloneState = {
      projectId,
      status: "failed",
      code: "clone_request_failed",
      error: message,
      url,
      updatedAt: Date.now(),
    };
    setCloneState(projectId, failed, { epoch: requestEpoch, instance: requestInstance });
    return failed;
  }
}
