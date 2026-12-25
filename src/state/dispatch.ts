import { batch, computed, signal } from "nsh";
import { api } from "../client/http";
import type { TaskLink } from "../domain";
import { data, epoch } from "./workspace";
import { activeSessions, running } from "./live";

type Phase = "queued" | "submitting" | "active" | "waiting" | "completed" | "cancelled" | "failed" | "unknown";
type RecordRow = Omit<TaskLink, "status"> & {
  state: Phase;
  wake: boolean;
  parent?: string;
  summary?: string;
  reason?: string;
  returnId?: string;
  returnState?: Phase | "unread" | "read";
};
export type Dispatch = RecordRow & TaskLink;
export const coordinated = signal(false);
const rows = signal<Dispatch[]>([]);
export const dispatchError = signal("");
const linked = computed(() => data().sessions);
export const dispatches = computed(() => rows().filter((r) =>
  linked()[r.to]?.project && (linked()[r.from]?.chief || linked()[r.from]?.project)));
const index = computed(() => new Map(dispatches().map((r) => [r.turn, r])));
export const delivery = (turn: string) => index().get(turn);
const returns = computed(() => new Map(dispatches().filter((r) => r.returnId).map((r) => [r.returnId!, r])));
export const returnFor = (turn?: string) => turn ? returns().get(turn) : undefined;
const working = (state?: string) => state === "active" || state === "waiting";
const ongoing = (state?: string) => working(state) || state === "queued" || state === "submitting";
const owners = computed(() => {
  const sessions = new Map<string, { turn: string; waiting: boolean; returning: boolean }>();
  for (const row of dispatches()) {
    if (working(row.state)) sessions.set(row.to, { turn: row.turn, waiting: row.state === "waiting", returning: false });
    if (row.returnId && working(row.returnState))
      sessions.set(row.from, { turn: row.returnId, waiting: row.returnState === "waiting", returning: true });
  }
  return sessions;
});
export const jobFor = (id: string) => owners().get(id);
export const engaged = (id: string) => running(id) || owners().has(id);
export const engagedSessions = () => Array.from(new Set([...activeSessions(), ...owners().keys()]));
export const assigned = (id: string) => engaged(id) || dispatches().some((r) =>
  (r.to === id || r.from === id) && (ongoing(r.state) || ongoing(r.returnState)));
export const queueSize = (id: string) => dispatches().filter((r) => r.to === id && r.state === "queued").length;

function project(row: RecordRow): Dispatch {
  const status = row.state === "queued" || row.state === "submitting" ? "pending" :
    row.state === "waiting" ? "active" : row.state;
  return { ...row, status };
}

// The bridge owns delivery. Polling projects its receipts without sending an
// input, modifying a workspace revision or keeping an HTTP stream per member.
let sequence = 0, timer: number | undefined;
function later(delay: number) {
  clearTimeout(timer);
  timer = setTimeout(() => void refreshDispatches(), delay);
}
export async function refreshDispatches() {
  if (!coordinated()) return;
  const at = epoch(), request = ++sequence;
  try {
    const { tasks } = await api<{ tasks: RecordRow[] }>("tasks/list");
    if (at !== epoch() || sequence !== request) return;
    const prior = new Map(rows().map((r) => [r.turn, r]));
    const next = tasks.map((task) => {
      const row = project(task), old = prior.get(task.turn);
      if (!row.summary && old?.summary) row.summary = old.summary;
      return old && JSON.stringify(old) === JSON.stringify(row) ? old : row;
    });
    if (next.length !== rows().length || next.some((r, i) => rows()[i] !== r)) rows.set(next);
    dispatchError.set("");
    later(next.some((r) => ongoing(r.state) || ongoing(r.returnState)) ? 550 : 15000);
  } catch {
    if (at !== epoch() || sequence !== request) return;
    dispatchError.set("任务状态暂时无法同步，正在重试");
    later(4000);
  }
}
export function connectDispatch(enabled: boolean) {
  sequence++;
  clearTimeout(timer);
  batch(() => {
    coordinated.set(enabled);
    dispatchError.set("");
    rows.set([]);
  });
  if (enabled) void refreshDispatches();
}
export async function updateDispatch(method: "create" | "read" | "cancel", body: object) {
  const at = epoch();
  const receipt = await api<RecordRow>("tasks/" + method, body);
  if (at !== epoch()) return;
  sequence++;
  const row = project(receipt);
  row.summary ??= delivery(row.turn)?.summary;
  rows.update((list) => list.some((t) => t.turn === row.turn)
    ? list.map((t) => t.turn === row.turn ? row : t) : [...list, row]);
  later(80);
}
