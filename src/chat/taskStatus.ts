import { computed } from "nsh";
import type { TaskLink } from "../domain";
import { taskLinks, taskPreview } from "../state/tasks";
import { activeThread, histories } from "../state/workspace";
import { activeTurn, waitingFor } from "./turn";

// A saved "active" record alone does not mean the turn is still running.
// Match the live stream, independent of which thread is currently on screen.
export const activeTask = computed(() => {
  const to = activeThread(), turn = activeTurn();
  if (!to || !turn) return;
  return taskLinks().find((t) => t.to === to && t.turn === turn &&
    (t.status === "pending" || t.status === "active"));
});

const states = {
  pending: "准备中", active: "执行中", completed: "已完成", failed: "失败", cancelled: "已停止", unknown: "待核实",
};
export function taskStatus(t: TaskLink) {
  if (t.status === "active" || t.status === "pending") {
    if (activeTask() !== t) return "待核实";
    if (waitingFor()) return waitingFor();
  }
  return states[t.status];
}

export function runningLabel() {
  const task = activeTask();
  return task ? taskStatus(task) : waitingFor() || "生成中";
}

// Never substitute the thread's latest reply for the requested turn.
export function taskSummary(task: TaskLink) {
  const known = taskPreview(task);
  if (known) return known;
  const input = histories()[task.to]?.messages.find((m) => m.turnId === task.turn && m.role === "user");
  return input?.text.trim().slice(0, 96).replace(/\s+/g, " ") || "Task " + task.turn.slice(-8);
}
