import { running } from "./live";
import { assigned, conversationText, dispatches } from "./dispatch";
import { batch, computed } from "nsh";
import type { SessionInfo, Thread, ThreadState, Message } from "../domain";
import {
  current,
  data,
  remote,
  histories,
  allProjects,
  group,
  busy,
  navigate,
  flush,
  change,
  updateHistories,
} from "./workspace";
import { tell } from "./shell";

// A keystroke replaces the workspace snapshot but not its session links.
const sessionLinks = computed(() => data().sessions);
const assignments = computed(() => [...(data().tasks ?? []), ...dispatches()]);

export const chiefId = computed(() => Object.keys(sessionLinks()).find((id) => sessionLinks()[id].chief) ?? "");
export const isChief = () => !!current() && current() === chiefId();
export const canAssign = () => isChief() || !!sessionLinks()[current()]?.member?.lead;

function snippet(messages: Message[]) {
  const last = messages.at(-1);
  return (last && conversationText(last) || last?.files?.join("、") || "").slice(0, 150).replace(/\s+/g, " ").trim();
}

export const threads = computed(() => {
  const links = sessionLinks();
  const states = histories();
  const projects = new Set(allProjects().map((p) => p.id));
  const list: Thread[] = [];
  const seen = new Set<string>();
  function add(id: string, item?: SessionInfo) {
    const link = links[id];
    if (seen.has(id) || !link || (!link.chief && !projects.has(link.project))) return;
    seen.add(id);
    const state = states[id];
    const original = item?.title || state?.title;
    const title = link.chief ? "首席执行官" : link.member?.name || original || "会话 " + id;
    list.push({
      id, sessionId: id, project: link.project, archived: link.archived, title,
      preview: snippet(state?.messages ?? []) || state?.preview ||
        (original && original !== title ? original : link.member?.role),
      updated: Math.max(Date.parse(item?.updatedAt || "") || 0, state?.updated || 0),
      messages: state?.messages ?? [], loading: state?.loading, error: state?.error ?? "",
    });
  }
  for (const item of remote()) add(item.sessionId, item);
  for (const id of Object.keys(states)) add(id);
  // A member can be outside Mini's first page, even if they have no messages yet.
  for (const [id, link] of Object.entries(links)) if (link.member || link.chief) add(id);
  for (const task of assignments() ?? []) { add(task.from); add(task.to); }
  return list;
});
export const thread = computed(() => threads().find((t) => t.id === current()));
export const recents = computed(() => threads()
  .filter((t) => !t.archived)
  .sort((a, b) => b.updated - a.updated));
export const sidebarThreads = computed(() => {
  const grouped = new Map<string, Thread[]>();
  const links = sessionLinks();
  for (const t of recents()) {
    if (!t.project) continue; // The executive has a permanent slot above the groups.
    const rows = grouped.get(t.project) ?? [];
    rows.push(t);
    grouped.set(t.project, rows);
  }
  // Keep people still as replies arrive. Explicit drag order wins.
  const order = new Map(Object.keys(links).map((id, i) => [id, i]));
  const rank = (id: string) => links[id].member?.lead ? 0 : links[id].member ? 1 : 2;
  for (const rows of grouped.values())
    rows.sort((a, b) => (links[a.id].position ?? Number.MAX_SAFE_INTEGER) - (links[b.id].position ?? Number.MAX_SAFE_INTEGER) ||
      rank(a.id) - rank(b.id) || (links[a.id].member ? order.get(a.id)! - order.get(b.id)! : 0));
  return grouped;
});
export function moveSidebarProject(id: string, before?: string) {
  const item = allProjects().find((p) => p.id === id);
  if (!item || before === id) return;
  const projects = allProjects().filter((p) => p.id !== id);
  const index = before === undefined ? projects.length : projects.findIndex((p) => p.id === before);
  if (index < 0) return;
  projects.splice(index, 0, item);
  change({ projects });
  void flush();
}
export function nameConflict(project: string, id: string, name = data().sessions[id]?.member?.name) {
  return !!name && Object.entries(data().sessions).some(([key, link]) =>
    key !== id && link.project === project && link.member?.name === name);
}
export function moveSidebarThread(id: string, projectId: string, before?: string) {
  if (id === chiefId() || before === id || !allProjects().some((p) => p.id === projectId)) return;
  if (!recents().some((t) => t.id === id)) return;
  if (assigned(id) || busy()) return tell("请先结束当前操作");
  if (data().sessions[id].project !== projectId && data().queued?.["t:" + id])
    return tell("请先取回待发消息，再移动会话");
  if (nameConflict(projectId, id)) return tell("目标项目已有同名成员，请先修改名称");
  const ids = (sidebarThreads().get(projectId) ?? [])
    .map((t) => t.id)
    .filter((t) => t !== id);
  const index = before === undefined ? ids.length : ids.indexOf(before);
  if (index < 0) return;
  ids.splice(index, 0, id);
  batch(() => {
    linkSession(id, projectId);
    const sessions = { ...data().sessions };
    ids.forEach((item, position) => (sessions[item] = { ...sessions[item], position }));
    change({ sessions });
  });
  void flush();
}
export const chats = computed(() => recents().filter((t) => t.project === group()));
export function mergeHistory(id: string, delta: Partial<ThreadState>) {
  updateHistories((all) => {
    const old = all[id] ?? { messages: [] };
    const next = { ...all, [id]: { ...old, ...delta } };
    // Sidebar metadata outlives the message buffers. Only the reader and an
    // active background turn can still use their latest page.
    if (delta.messages) {
      for (const [other, state] of Object.entries(next)) {
        if (other !== id && other !== current() && !running(other) && state.messages.length) {
          next[other] = { ...state, preview: snippet(state.messages), messages: [], older: undefined, loaded: false };
        }
      }
    }
    return next;
  });
}
export function updateHistory(id: string, fn: (old: ThreadState) => Partial<ThreadState>) {
  updateHistories((all) => {
    const old = all[id] ?? { messages: [] };
    return { ...all, [id]: { ...old, ...fn(old) } };
  });
}
export function linkSession(id: string, projectId: string) {
  const old = data().sessions[id];
  if (old?.chief || old?.project === projectId) return;
  if (!allProjects().some((p) => p.id === projectId)) return;
  const drafts = { ...data().drafts };
  const key = "t:" + id, saved = drafts[key];
  if (saved) {
    const sources = saved.sources.filter((key) => data().sources.some((s) => s.id === key && s.project === projectId));
    drafts[key] = { ...saved, sources };
    if (sources.length !== saved.sources.length) tell("已移除原项目的附件，草稿文字已保留");
  }
  batch(() => {
    change({ sessions: { ...data().sessions, [id]: { project: projectId, archived: old?.archived, member: old?.member } }, drafts });
    if (current() === id) navigate(projectId, id);
  });
}
export function archiveSession(id: string, archived: boolean) {
  const old = data().sessions[id];
  if (old?.chief || old?.archived === archived) return;
  change({ sessions: { ...data().sessions, [id]: { ...old, project: old?.project ?? "", archived } } });
}
export function unlinkSession(id: string) {
  const sessions = { ...data().sessions };
  // A local tombstone prevents a refresh from re-importing a forgotten session.
  if (allProjects().some((p) => p.id === "default")) sessions[id] = { project: "" };
  else delete sessions[id];
  change({ sessions, tasks: data().tasks?.filter((t) => t.from !== id && t.to !== id) });
}
// The bridge lists only sessions scoped to this workspace. Keep explicit local
// moves, archives and tombstones when discovering sessions from another device.
export function discover(items: SessionInfo[]) {
  if (!allProjects().some((p) => p.id === "default")) return;
  const sessions = { ...data().sessions };
  let changed = false;
  for (const { sessionId } of items) {
    if (!sessionId || sessions[sessionId]) continue;
    sessions[sessionId] = { project: "default" };
    changed = true;
  }
  if (changed) change({ sessions });
}
