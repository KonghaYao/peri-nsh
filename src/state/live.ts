import { signal } from "nsh";
import type { Draft, ToolTodo, Usage, ToolEntry } from "../domain";

type Permission = {
  type: "permission";
  title: string;
  input?: unknown;
  requestId: string;
  options: { id: string; name: string; kind: string }[];
};
export type Question = {
  type: "question";
  title: string;
  requestId: string;
  questions: {
    id: string;
    title: string;
    description?: string;
    multiple: boolean;
    options: { value: string; label: string; description?: string }[];
  }[];
};
export type Action = Permission | Question;
export type Turn = ReturnType<typeof turnState> & {
  id: string;
  turnId: string;
  controller: AbortController;
  ready: boolean;
  existing?: boolean;
  retryAsNew?: boolean;
  stopping: boolean;
  stopError?: string;
  timeout?: number;
};

// Keep mutable stream state on its owner. Only opening/closing a stream
// invalidates the registry, never an individual token or tool update.
function turnState(durableId: string, sending: boolean) {
  return {
    durableId,
    startedAt: Date.now(),
    text: signal(""),
    thought: signal(""),
    tools: signal<ToolEntry[]>([]),
    plan: signal<ToolTodo[]>([]),
    usage: signal<Usage | undefined>(undefined),
    status: signal(sending ? "正在等待 Peri…" : "正在恢复回合…"),
    pending: signal<Action | null>(null),
    answering: signal(false),
    automatic: signal<{ item: Draft; page: number; generation: number } | null>(null),
  };
}
const registry = signal<ReadonlyMap<string, Turn>>(new Map());
export const live = (id: string) => registry().get(id);
export const running = (id: string) => registry().has(id);
export const activeSessions = () => Array.from(registry().keys());
export const hasActivity = () => registry().size > 0 || preparations().size > 0;
export function startTurn(id: string, turnId: string, sending: boolean): Turn | undefined {
  if (running(id)) return;
  const turn: Turn = {
    ...turnState(sending ? "turn_input_" + turnId : turnId, sending),
    id, turnId, controller: new AbortController(), ready: false, stopping: false,
  };
  registry.update((all) => new Map(all).set(id, turn));
  return turn;
}
export function finishTurn(turn: Turn) {
  if (live(turn.id) !== turn) return;
  const next = new Map(registry());
  next.delete(turn.id);
  registry.set(next);
}

// A preparation can be cancelled without changing the state of a new tab or session.
export const preparations = signal<ReadonlyMap<string, AbortController>>(new Map());
export function endPreparation(key: string, request: AbortController) {
  if (preparations().get(key) !== request) return;
  const next = new Map(preparations());
  next.delete(key);
  preparations.set(next);
}
