import { batch, computed, signal } from "nsh";
import { api } from "../client/http";
import type { Message, TaskLink } from "../domain";
import { data, epoch } from "./workspace";
import { activeSessions, running } from "./live";

type Phase = "queued" | "submitting" | "active" | "waiting" | "completed" | "cancelled" | "failed" | "unknown";
type Exchange = { id: string; phase: Phase | "manual" | "answered" };
type RecordRow = Omit<TaskLink, "status"> & {
  state: Phase | "children" | "reviewing" | "paused";
  workId?: string;
  attempts?: string[];
  supersededBy?: string;
  review?: boolean;
  autonomous?: boolean;
  root?: string;
  ask?: Exchange & { question: string; requestId?: string };
  audit?: Exchange;
  exchanges?: string[];
  verdict?: "passed" | "rework" | "paused";
  evidence?: string;
  conclusion?: string;
  reworks?: number;
  children?: { total: number; passed: number; missing: number; blocked: number };
  wake: boolean;
  parent?: string;
  summary?: string;
  reason?: string;
  returnId?: string;
  returnState?: Phase | "unread" | "read";
};
export type Dispatch = RecordRow & TaskLink;
export const coordinated = signal(false);
export const taskReview = signal(false);
export const autonomous = signal(false);
type Plan = {
  quest: string;
  from: string;
  project: string;
  state: "pending" | "dispatched" | "failed" | "completed";
  reason?: string;
};
const plans = signal<Plan[]>([]);
const sending = signal<Plan[]>([]);
const planIndex = computed(() => new Map([...sending(), ...plans()].map((p) => [p.quest, p])));
export const planFor = (id?: string) => id ? planIndex().get(id) : undefined;
// Cover the time between send and the first receipt, including a streamed
// plan. The local hint has no authority to create or repeat an assignment.
export function beginPlan(quest: string, from: string, project: string) {
  sending.update((list) => [...list, { quest, from, project, state: "pending" }]);
  return () => sending.update((list) => list.filter((p) => p.quest !== quest));
}
const rows = signal<Dispatch[]>([]);
export const dispatchError = signal("");
const linked = computed(() => data().sessions);
export const dispatches = computed(() => rows().filter((r) =>
  linked()[r.to]?.project && (linked()[r.from]?.chief || linked()[r.from]?.project)));
const index = computed(() => new Map(dispatches().map((r) => [r.turn, r])));
export const delivery = (turn: string) => index().get(turn);
// Rework runs in the recipient's session. The original turn stays the key for
// cancellation, read receipts and the dependency tree, even after a revision.
const work = computed(() => {
  const items = new Map(index());
  for (const row of dispatches()) {
    if (row.workId) items.set(row.workId, row);
    for (const id of row.attempts ?? []) items.set(id, row);
  }
  return items;
});
export const workFor = (turn?: string) => turn ? work().get(turn) : undefined;
type ExchangeKind = "return" | "ask" | "audit" | "history";
const exchanges = computed(() => {
  const items = new Map<string, { row: Dispatch; kind: ExchangeKind }>();
  for (const row of dispatches()) {
    for (const id of row.exchanges ?? []) items.set(id, { row, kind: "history" });
    if (row.returnId) items.set(row.returnId, { row, kind: "return" });
    if (row.ask?.id) items.set(row.ask.id, { row, kind: "ask" });
    if (row.audit?.id) items.set(row.audit.id, { row, kind: "audit" });
  }
  return items;
});
export const exchangeFor = (turn?: string) => turn ? exchanges().get(turn) : undefined;
export function canDelegateFrom(turn?: string) {
  if (!turn || exchangeFor(turn)) return false;
  const plan = planFor(turn);
  if (plan && plan.state !== "failed") return false;
  const row = workFor(turn);
  if (row?.autonomous && !row.children?.blocked && !row.children?.missing) return false;
  return !row?.review || ((row.workId ?? row.turn) === turn &&
    (row.state === "children" || row.state === "active" || row.state === "waiting"));
}
export const exchangeNames = { ask: "追问", audit: "验收", history: "协作记录", return: "回报" };

// Old exchanges have a durable id but no cached content. Decode only the
// exact historical schemas, for display. They cannot change a task verdict.
function priorReply(text: string) {
  const field = (value: unknown) => typeof value === "string" && value.length <= 4096 && value.trim();
  if (text.length > 24000) return "需人工核实";
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return "需人工核实";
    const keys = Object.keys(value).length;
    if (keys === 1 && field(value.answer)) return value.answer.trim();
    if (keys === 1 && value.manual === true) return "已转人工处理";
    if (keys === 2 && value.decision === "rework" && field(value.reason))
      return "退回返工 · " + value.reason.trim();
    if (keys === 3 && value.decision === "pass" && field(value.summary) && field(value.evidence))
      return "验收通过 · " + value.summary.trim() + "\n依据 · " + value.evidence.trim();
  } catch { /* Do not echo malformed protocol messages into the conversation. */ }
  return "需人工核实";
}

// Only the bridge's receipts identify an autonomous plan. Its raw JSON
// must never trigger work in the UI or be confused with an ordinary answer.
export function planText(message: Message) {
  const id = message.turnId;
  if (!id || message.role !== "assistant" || message.failed) return;
  const plan = planFor(id);
  const row = workFor(id);
  if (!plan && !row?.autonomous) return;
  if (plan?.state === "failed") return "自主分派未完成 · " + (plan.reason || "请核对需求后手动分派");
  const jobs = dispatches().filter((t) => t.quest === id && t.autonomous && !t.supersededBy);
  if (jobs.length) return jobs.map((t) => {
    const name = linked()[t.to]?.member?.name || "成员";
    return name + " · " + (t.summary || "任务 " + t.turn.slice(-8));
  }).join("\n");
  if (plan?.state === "pending") return "正在拆解需求…";
  if (plan?.state === "completed") return "自主分派已完成，请查看首席交付";
  if (plan?.state === "dispatched") return "已自主分派，请查看任务链";
  if (row?.autonomous && linked()[row.to]?.member?.lead && /^\s*(?:```(?:json)?\s*)?\{\s*(?:"assignments"|$)/i.test(message.text))
    return row.reason || "正在核对分派计划…";
}

// Never infer task metadata from the model's text. Hide the protocol payload
// for identified internal turns only, including partial JSON while streaming.
export function conversationText(message: Message) {
  const plan = planText(message);
  if (plan) return plan;
  const exchange = exchangeFor(message.turnId);
  if (exchange?.kind === "return" && exchange.row.autonomous && message.role === "user")
    return "汇总任务链的交付结果与验收依据";
  if (!exchange || exchange.kind === "return") return message.text;
  const { row, kind } = exchange;
  if (message.role === "user") {
    if (kind === "ask") return row.ask?.question || "成员追问";
    return row.summary || "任务 " + row.turn.slice(-8);
  }
  if (message.failed) return exchangeNames[kind] + "未完成，请在任务链查看详情";
  if (kind === "history") return priorReply(message.text);
  if (kind === "ask") {
    if (row.ask?.phase === "answered" || row.ask?.phase === "completed") {
      try {
        const answer = JSON.parse(message.text)?.answer;
        if (typeof answer === "string" && answer.trim()) return answer.trim();
      } catch { /* A partial response is not an answer. */ }
    }
    return questionStatusText(row);
  }
  if (row.audit?.phase === "active" || row.audit?.phase === "submitting") return "正在核对交付结果…";
  const verdict = row.verdict === "passed" ? "验收通过" : row.verdict === "rework" ? "需要返工" : "验收待核实";
  return [verdict, row.conclusion || row.reason, row.evidence && "依据 · " + row.evidence].filter(Boolean).join("\n");
}

export function questionStatusText(row?: Dispatch) {
  switch (row?.ask?.phase) {
    case "queued":
    case "submitting": return "追问排队中";
    case "active": return "等待上级回答";
    case "waiting": return "上级待处理";
    case "answered":
    case "completed": return "上级已回答";
    case "unknown": return "追问待核实";
    case "manual":
    case "failed":
    case "cancelled": return row.state === "waiting" ? "需人工回答" : "已转人工处理";
    default: return "";
  }
}
const working = (state?: string) => state === "active" || state === "waiting";
const ongoing = (state?: string) => working(state) || state === "queued" || state === "submitting";
export function answeringUpstream(session: string, turn: string, request: string) {
  const row = workFor(turn);
  return row?.to === session && (row.workId ?? row.turn) === turn && row.ask?.requestId === request &&
    (ongoing(row.ask.phase) || row.ask.phase === "unknown" || row.ask.phase === "answered");
}
const inProgress = (r: Dispatch) => ongoing(r.state) || ongoing(r.returnState) ||
  ongoing(r.ask?.phase) || ongoing(r.audit?.phase) || r.state === "reviewing" || r.state === "children";
const owners = computed(() => {
  const sessions = new Map<string, { turn: string; waiting: boolean; task: Dispatch }>();
  for (const row of dispatches()) {
    if (working(row.state)) sessions.set(row.to, {
      turn: row.workId ?? row.turn, waiting: row.state === "waiting" && !ongoing(row.ask?.phase), task: row,
    });
    const auxiliary = [row.ask, row.audit, { id: row.returnId, phase: row.returnState }].find((job) => working(job?.phase));
    if (auxiliary?.id) sessions.set(row.from, {
      turn: auxiliary.id, waiting: auxiliary.phase === "waiting", task: row,
    });
  }
  return sessions;
});
export const jobFor = (id: string) => owners().get(id);
export const engaged = (id: string) => running(id) || owners().has(id);
export const engagedSessions = () => Array.from(new Set([...activeSessions(), ...owners().keys()]));
export const assigned = (id: string) => engaged(id) || dispatches().some((r) =>
  (r.to === id || r.from === id) && (inProgress(r) || r.state === "paused"));
export const queueSize = (id: string) => dispatches().filter((r) => r.to === id && r.state === "queued").length;

function project(row: RecordRow): Dispatch {
  const status = row.state === "queued" || row.state === "submitting" ? "pending" :
    row.state === "waiting" || row.state === "children" || row.state === "reviewing" ? "active" :
    row.state === "paused" ? "unknown" : row.state;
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
    const { tasks, plans: received = [] } = await api<{ tasks: RecordRow[]; plans?: Plan[] }>("tasks/list");
    if (at !== epoch() || sequence !== request) return;
    const prior = new Map(rows().map((r) => [r.turn, r]));
    const next = tasks.map((task) => {
      const row = project(task), old = prior.get(task.turn);
      if (!row.summary && old?.summary) row.summary = old.summary;
      return old && JSON.stringify(old) === JSON.stringify(row) ? old : row;
    });
    if (next.length !== rows().length || next.some((r, i) => rows()[i] !== r)) rows.set(next);
    dispatchError.set("");
    if (JSON.stringify(received) !== JSON.stringify(plans())) plans.set(received);
    later(next.some(inProgress) || received.some((p) => p.state === "pending" || p.state === "dispatched" &&
      next.some((r) => r.root === p.quest && !r.parent && !r.returnId && r.state === "completed")) ? 550 : 15000);
  } catch {
    if (at !== epoch() || sequence !== request) return;
    dispatchError.set("任务状态暂时无法同步，正在重试");
    later(4000);
  }
}
export function connectDispatch(enabled: boolean, review: boolean, auto: boolean) {
  sequence++;
  clearTimeout(timer);
  batch(() => {
    coordinated.set(enabled);
    taskReview.set(enabled && review);
    autonomous.set(enabled && review && auto);
    plans.set([]);
    sending.set([]);
    dispatchError.set("");
    rows.set([]);
  });
  if (enabled) void refreshDispatches();
}
export async function updateDispatch(method: "create" | "read" | "cancel" | "resume", body: object) {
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
