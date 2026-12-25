import type { TaskLink } from "../domain";
import { taskLinks, taskPreview } from "../state/tasks";
import { delivery, jobFor } from "../state/dispatch";
import { histories } from "../state/workspace";
import { activeTurn, waitingFor } from "./turn";

// A saved "active" record alone does not mean the turn is still running.
// Match the live stream, independent of which thread is currently on screen.
export function activeTask(to: string) {
  const turn = activeTurn(to) || jobFor(to)?.turn;
  if (!to || !turn) return;
  return taskLinks().find((t) => t.to === to && t.turn === turn &&
    (t.status === "pending" || t.status === "active"));
}

const states = {
  pending: "准备中", active: "执行中", completed: "已完成", failed: "失败", cancelled: "已停止", unknown: "待核实",
};
export function taskStatus(t: TaskLink) {
  const record = delivery(t.turn);
  if (record?.state === "queued") return "排队中";
  if (record?.state === "submitting") return "投递中";
  if (record?.state === "waiting") return waitingFor(t.to) || "待处理";
  if (t.status === "active" || t.status === "pending") {
    if (activeTask(t.to) !== t) return "待核实";
    if (waitingFor(t.to)) return waitingFor(t.to);
  }
  return states[t.status];
}

export function runningLabel(id: string) {
  if (jobFor(id)?.returning) return waitingFor(id) || (jobFor(id)?.waiting ? "待处理" : "汇总中");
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
