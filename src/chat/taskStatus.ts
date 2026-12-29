import type { TaskLink } from "../domain";
import { taskLinks, taskPreview } from "../state/tasks";
import { delivery, dispatches, exchangeFor, jobFor, questionStatusText, workFor } from "../state/dispatch";
import { histories } from "../state/workspace";
import { activeTurn, waitingFor } from "./turn";

// A saved "active" record alone does not mean the turn is still running.
// Match the live stream, independent of which thread is currently on screen.
export function activeTask(to: string) {
  const turn = activeTurn(to) || jobFor(to)?.turn;
  if (!to || !turn) return;
  const work = workFor(turn);
  if (work?.to === to && (work.workId ?? work.turn) === turn &&
      (work.state === "active" || work.state === "waiting")) return work;
  const exchange = exchangeFor(turn);
  if (exchange?.row.from === to) return exchange.row;
  return taskLinks().find((t) => t.to === to && t.turn === turn && !delivery(t.turn) &&
    (t.status === "pending" || t.status === "active"));
}

export function waitingTask(id: string) {
  return dispatches().findLast((t) => t.to === id &&
    (t.state === "children" || t.state === "paused" || t.state === "reviewing"));
}

const states = {
  pending: "准备中", active: "执行中", completed: "已完成", failed: "失败", cancelled: "已停止", unknown: "待核实",
};
export function taskStatus(t: TaskLink) {
  const record = delivery(t.turn);
  if (record?.supersededBy) return "已替换";
  if (record?.state === "children") return record.children?.blocked ? "子任务受阻" :
    record.children?.missing ? "待确认分派" : "等待子任务";
  if (record?.state === "paused") return "验收暂停";
  if (record?.state === "reviewing") return record.audit?.phase === "unknown" ? "验收待核实" :
    record.audit?.phase === "waiting" ? "验收待处理" :
    record.audit?.phase === "active" ? "验收中" : "等待验收";
  if (record?.state === "completed" && record.verdict === "passed") return "验收通过";
  if (record?.state === "queued") return record.reworks ? "返工排队中" : "排队中";
  if (record?.state === "submitting") return "投递中";
  if (record?.state === "waiting") return waitingFor(t.to) || questionStatusText(record) || "待处理";
  if (record?.state === "active" && record.reworks) return waitingFor(t.to) || "返工中";
  if (t.status === "active" || t.status === "pending") {
    if (activeTask(t.to) !== t) return "待核实";
    if (waitingFor(t.to)) return waitingFor(t.to);
  }
  return states[t.status];
}

export function runningLabel(id: string) {
  const job = jobFor(id);
  if (job?.task.from === id && (!activeTurn(id) || activeTurn(id) === job.turn)) {
    const kind = exchangeFor(job.turn)?.kind;
    return waitingFor(id) || (job.waiting ? "待处理" : kind === "audit" ? "验收中" : kind === "ask" ? "回答追问" : "汇总中");
  }
  const task = activeTask(id);
  return task ? taskStatus(task) : waitingFor(id) || "生成中";
}

// Never substitute the thread's latest reply for the requested turn.
export function taskSummary(task: TaskLink) {
  const known = delivery(task.turn)?.summary || taskPreview(task);
  if (known) return known;
  const input = histories()[task.to]?.messages.find((m) => m.turnId === task.turn && m.role === "user");
  return input?.text.trim().slice(0, 96).replace(/\s+/g, " ") || "Task " + task.turn.slice(-8);
}
