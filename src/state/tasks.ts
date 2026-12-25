import { computed } from "nsh";
import type { Message, TaskLink } from "../domain";
import { current, data, change, allProjects } from "./workspace";
import { delivery, dispatches } from "./dispatch";
import { threads } from "./sessions";

// Retain a short label while this link is live, even after switching the
// bounded history buffer to another recipient. No task text in snapshots.
const previews = new WeakMap<TaskLink, string>();
export function rememberTask(task: TaskLink, text: string) {
  previews.set(task, text.trim().slice(0, 96).replace(/\s+/g, " "));
}
export const taskPreview = (task: TaskLink) => previews.get(task);

const empty: TaskLink[] = [];
const localLinks = computed(() => data().tasks ?? empty);
export const taskLinks = computed<TaskLink[]>(() => {
  const remote = dispatches();
  if (!remote.length) return localLinks();
  return [...localLinks().filter((t) => !delivery(t.turn)), ...remote];
});
export const chain = computed(() => taskLinks().filter((t) => t.from === current() || t.to === current()).reverse());
export const participant = (id: string) => threads().find((t) => t.id === id);
export const person = (id: string) => participant(id)?.title || "已移除的成员";

export function recipients(from: string) {
  const sender = data().sessions[from];
  if (!sender || sender.archived || !(sender.chief || sender.member?.lead)) return [];
  return threads().filter((t) => !t.archived && t.id !== from && !!t.project &&
    (sender.chief || sender.project === t.project));
}

export function taskSource(message: Message) {
  const parent = chain().find((t) => t.to === current() && t.turn === message.turnId);
  return parent ? person(parent.from) : "";
}

// Ordinary chats keep the exact old envelope. Only named sessions receive a
// role and only named members are advertised to their lead, never transcripts.
export function instructionsFor(id: string, instructions: string, sender?: string) {
  const link = data().sessions[id];
  const parts = [instructions.trim()];
  if (link?.chief) parts.push("你是首席执行官，负责协调各项目的工作。");
  if (link?.member) parts.push("你的身份是" + link.member.name + "。", link.member.role);
  if (sender) parts.push("本次任务由" + person(sender) + "分派。请按职责完成，并给出可核验的结果，说明仍需处理的事项。");
  if (link?.chief || link?.member?.lead) {
    const projects = new Map(allProjects().map((p) => [p.id, p.title]));
    const roster = recipients(id).filter((t) => data().sessions[t.id].member).map((t) =>
      [projects.get(t.project), t.title, data().sessions[t.id].member?.lead ? "项目首席" : "成员"]);
    if (!link.chief) parts.push("你是项目首席，负责协调本项目的工作。");
    if (roster.length) parts.push("可分派的项目和成员名称：" + JSON.stringify(roster),
      "需要协作时，每项建议单独一行，格式为「分派给【成员名称】：任务内容」。仅使用名单中的名称，写清目标和交付要求。");
    parts.push("只有用户确认后工作台才会发送任务。不要声称已经派发或完成尚未确认的任务。");
  }
  return parts.filter(Boolean).join("\n");
}

// Recommendations are editable text only. Never execute model output.
export function proposedWork(answer: string, name: string) {
  const prefix = "分派给【" + name + "】";
  for (const line of answer.split("\n")) {
    const plain = line.replace(/^\s*(?:[-*]|\d+\.)?\s*/, "");
    if (!plain.startsWith(prefix)) continue;
    const match = plain.slice(prefix.length).match(/^\s*[：:]\s*(.+)$/);
    if (match?.[1].trim()) return match[1].trim();
  }
  return "";
}

export function markTask(to: string, turn: string, status: TaskLink["status"]) {
  if (delivery(turn)) return;
  const previous = localLinks().find((t) => t.turn === turn && t.to === to);
  if (!previous || previous.status === status) return;
  const next = { ...previous, status };
  const preview = taskPreview(previous);
  if (preview) rememberTask(next, preview);
  change({ tasks: localLinks().map((t) => t === previous ? next : t) });
}
