import { running } from "../state/live";
import { batch } from "nsh";
import { api, post, type HistoryPage } from "../client/api";
import { current, cursor, epoch, histories, remote, setCursor, setRemote } from "../state/workspace";
import { discover, mergeHistory, threads } from "../state/sessions";
import type { Message } from "../domain";

export type History = {
  older?: string;
  newer?: string;
  sessionId: string;
  messages: Message[];
  status: string;
  turnId?: string;
  model?: string;
};

export async function readPage<T extends History>(
  method: "load" | "search", sessionId: string, params: object, controller: AbortController,
): Promise<T> {
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await post(method, { sessionId, ...params }, controller.signal);
    const page = await res.json() as T;
    if (page.sessionId !== sessionId || !Array.isArray(page.messages)) throw Error("历史与所选会话不匹配");
    return page;
  } finally {
    clearTimeout(timeout);
  }
}

const loads = new Map<string, { controller: AbortController; task: Promise<boolean> }>();

export function leaveHistory(id: string, generation: number) {
  const key = generation + ":" + id;
  const load = loads.get(key);
  if (!load) return;
  loads.delete(key);
  load.controller.abort();
  if (generation === epoch() && histories()[id]?.loading) mergeHistory(id, { loading: false });
}

// Share requests inside a single workspace. Never overlay a live stream with
// a stale response, even when two servers use the same session identifier.
export async function loadTail(
  id: string, force: boolean, resume: (id: string, turnId: string) => Promise<void>,
): Promise<boolean> {
  if (running(id)) return false;
  const generation = epoch(), key = generation + ":" + id;
  const existing = loads.get(key);
  if (existing) return existing.task;
  const cached = histories()[id];
  // Periodically fold locally appended turns into a fresh server page.
  if (!force && cached?.loaded && cached.messages.length < 128) return true;
  const controller = new AbortController();
  const valid = () => generation === epoch() && !running(id) && threads().some((t) => t.id === id);
  if (!valid()) return false;
  mergeHistory(id, { loading: true, loaded: false, error: "" });
  const owns = () => loads.get(key)?.controller === controller;
  const task = (async () => {
    try {
      const result = await readPage<History>("load", id, {}, controller);
      if (!owns() || !valid()) return false;
      const pending = result.status === "in_progress" || result.status === "requires_action";
      if (pending && !result.turnId) throw Error("缺少活动回合标识，请重新读取历史");
      mergeHistory(id, {
        messages: result.messages,
        older: result.older,
        model: result.model,
        loaded: !pending,
        loading: false,
        error: "",
      });
      if (pending && current() === id) void resume(id, result.turnId!);
      return !pending;
    } catch (e) {
      if (owns() && valid()) mergeHistory(id, { loading: false, loaded: false, error: e instanceof Error ? e.message : String(e) });
      return false;
    } finally {
      if (owns()) loads.delete(key);
    }
  })();
  loads.set(key, { controller, task });
  return task;
}

let refresh = 0;
export async function refreshSessions(more = false) {
  const generation = epoch(), sequence = ++refresh;
  const result = await api<HistoryPage>("list", more ? { cursor: cursor() } : {});
  if (sequence !== refresh || generation !== epoch()) return;
  const items = more ? remote().slice() : [];
  const seen = new Set(items.map((t) => t.sessionId));
  for (const t of result.sessions) {
    if (seen.has(t.sessionId)) continue;
    items.push(t);
    seen.add(t.sessionId);
  }
  batch(() => {
    discover(items);
    setRemote(items);
    setCursor(result.nextCursor || "");
  });
}
