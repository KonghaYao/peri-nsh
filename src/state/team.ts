import { batch, signal } from "nsh";
import { type Message, type Member, type TaskLink, uid } from "../domain";
import { MEMBER_NAME_MAX, MEMBER_ROLE_MAX } from "../../shared/workspace.mjs";
import { ensureSession } from "../client/api";
import { openThread } from "../chat/navigation";
import { busy, activeThread, setBusy, current, data, change, epoch, flush, navigate, storageError } from "./workspace";
import { show, tell, fail, visit } from "./shell";
import { canAssign, chiefId, mergeHistory, nameConflict, thread } from "./sessions";
export { canAssign, chiefId, isChief } from "./sessions";
export { taskSource } from "./tasks";

export const memberEditor = signal({ project: "", id: "" });
export const assignment = signal<{ from: string; input: Message; answer: string; to?: string } | undefined>(undefined);
export const selectedTask = signal<TaskLink | undefined>(undefined);
export function assignQuest(input: Message, reply?: Message, to?: string) {
  if (!canAssign() || input.role !== "user" || !input.turnId) return tell("请选择有记录的 Quest");
  const answer = reply ?? thread()?.messages.find((m) => m.role === "assistant" && m.turnId === input.turnId);
  assignment.set({ from: current(), input, to, answer: answer?.text ?? "" });
  show("assign");
}
export function newMember(project: string) {
  memberEditor.set({ project, id: "" });
  show("member");
}
export function editMember() {
  const t = thread();
  if (!t?.project) return;
  memberEditor.set({ project: t.project, id: t.id });
  show("editMember");
}
export function openChief() {
  const id = chiefId();
  if (id) return openThread(id);
  void preparePerson("");
}
export function memberProblem(project: string, id: string, name: string, role: string) {
  if (!name.trim()) return "请填写成员名称";
  if (name.trim().length > MEMBER_NAME_MAX || /[\x00-\x1f\x7f]/.test(name.trim())) return "名称限 40 字以内的单行文字";
  if (role.trim().length > MEMBER_ROLE_MAX) return "职责说明不能超过 500 字";
  if (name.trim() === "首席执行官" || nameConflict(project, id, name.trim())) return "该名称已在使用";
  return "";
}
export async function saveMember(value: Member) {
  const { project, id } = memberEditor();
  const problem = memberProblem(project, id, value.name, value.role);
  if (problem) return tell(problem);
  const member = { ...value, name: value.name.trim(), role: value.role.trim() };
  if (!id) return preparePerson(project, member);
  const link = data().sessions[id];
  if (!link || id !== current() || link.project !== project || link.chief) return tell("会话已变更");
  if (busy() || activeThread() === id) return tell("请先结束当前操作");
  change({ sessions: { ...data().sessions, [id]: { ...link, member } } });
  navigate(project, id);
  await flush();
}

// Keep the creation key for a lost acknowledgement. Never attach a second
// identity to a session already owned by this workspace.
let retry: { generation: number; identity: string; key: string } | undefined;
async function preparePerson(projectId: string, member?: Member) {
  if (busy() || activeThread()) return tell("请先结束当前操作");
  const group = data().projects.find((p) => p.id === projectId);
  if (member && !group) return tell("请先选择项目");
  const title = member?.name ?? "首席执行官";
  const generation = epoch(), page = visit();
  const identity = JSON.stringify([projectId, title, group?.git?.url]);
  if (retry?.generation !== generation || retry.identity !== identity)
    retry = { generation, identity, key: String(Date.now()).padStart(13, "0") + "-" + uid() };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  setBusy(true);
  try {
    if (!(await flush())) return tell(storageError() || "未能保存工作区");
    if (generation !== epoch() || page !== visit()) return;
    const result = await ensureSession({ title, projectId: group?.git ? projectId : undefined }, controller.signal, retry.key);
    if (generation !== epoch()) return;
    const id = result.sessionId;
    retry = undefined;
    if (data().sessions[id] || (!member && chiefId())) return tell("会话已存在，请重新载入");
    batch(() => {
      const link = member ? { project: projectId, member } : { project: "", chief: true as const };
      change({ sessions: { ...data().sessions, [id]: link } });
      mergeHistory(id, { title, model: result.model, messages: [], loaded: true, updated: Date.now() });
      if (visit() === page) navigate(projectId, id);
    });
    await flush();
  } catch (error) {
    if (generation === epoch()) fail(controller.signal.aborted ? "创建超时，请重试" : error);
  } finally {
    clearTimeout(timer);
    setBusy(false);
  }
}
