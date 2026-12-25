import { assigned, canDelegateFrom } from "./dispatch";
import { batch, signal } from "nsh";
import { type Message, type Member, type TaskLink, uid } from "../domain";
import { MEMBER_NAME_MAX, MEMBER_ROLE_MAX } from "../../shared/workspace.mjs";
import { ensureSession } from "../client/api";
import { openThread } from "../chat/navigation";
import { busy, setBusy, current, data, change, epoch, flush, navigate, storageError } from "./workspace";
import { show, tell, visit } from "./shell";
import { canAssign, chiefId, mergeHistory, nameConflict, thread } from "./sessions";
export { canAssign, chiefId, isChief } from "./sessions";
export { taskSource } from "./tasks";

export const memberEditor = signal({ project: "", id: "" });
export const assignment = signal<{ from: string; input: Message; answer: string; to?: string } | undefined>(undefined);
export const selectedTask = signal<TaskLink | undefined>(undefined);
export function assignQuest(input: Message, reply?: Message, to?: string) {
  if (!canAssign() || input.role !== "user" || !canDelegateFrom(input.turnId)) return tell("请选择有记录的 Quest");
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
function definitionProblem(name: string, role: string) {
  if (!name.trim()) return "请填写成员名称";
  if (name.trim().length > MEMBER_NAME_MAX || /[\x00-\x1f\x7f]/.test(name.trim())) return "名称限 40 字以内的单行文字";
  if (role.trim().length > MEMBER_ROLE_MAX) return "职责说明不能超过 500 字";
  if (name.trim() === "首席执行官") return "该名称已在使用";
  return "";
}
export function memberProblem(project: string, id: string, name: string, role: string) {
  return definitionProblem(name, role) || (nameConflict(project, id, name.trim()) ? "该名称已在使用" : "");
}
export function membersProblem(members: readonly Member[]) {
  const names = new Set<string>();
  for (const [index, member] of members.entries()) {
    const name = member.name.trim();
    const problem = definitionProblem(name, member.role);
    if (problem) return "第 " + (index + 1) + " 位成员 · " + problem;
    if (names.has(name)) return "成员名称「" + name + "」重复";
    names.add(name);
  }
  return "";
}
function normalizeMember(value: Member): Member {
  return { name: value.name.trim(), role: value.role.trim(), ...(value.lead ? { lead: true } : {}) };
}
export async function saveMember(value: Member) {
  const { project, id } = memberEditor();
  const problem = memberProblem(project, id, value.name, value.role);
  if (problem) return tell(problem);
  const member = normalizeMember(value);
  if (!id) return preparePerson(project, member);
  const link = data().sessions[id];
  if (!link || id !== current() || link.project !== project || link.chief) return tell("会话已变更");
  if (busy() || assigned(id)) return tell("请先结束当前操作");
  change({ sessions: { ...data().sessions, [id]: { ...link, member } } });
  navigate(project, id);
  await flush();
}

// Retry only missing sessions. A previous attempt may have committed part
// of the team, or lost the acknowledgement for the next Mini session.
export async function prepareMembers(projectId: string, members: readonly Member[]): Promise<boolean> {
  const problem = membersProblem(members);
  if (problem) {
    tell(problem);
    return false;
  }
  const pending: Member[] = [];
  const sessions = Object.values(data().sessions).filter((link) => link.project === projectId);
  for (const member of members.map(normalizeMember)) {
    const existing = sessions.find((link) => link.member?.name === member.name);
    if (!existing) pending.push(member);
    else if (existing.archived || existing.member?.role !== member.role || !!existing.member.lead !== !!member.lead) {
      tell("「" + member.name + "」已归档或职责不同，未覆盖已有成员");
      return false;
    }
  }
  return prepareSessions(projectId, { kind: "template", members: pending });
}

function preparePerson(projectId: string, member?: Member) {
  return prepareSessions(projectId, { kind: "single", member });
}

let retryEpoch = -1;
const retryKeys = new Map<string, string>();
type Creation = { kind: "single"; member?: Member } | { kind: "template"; members: Member[] };

async function prepareSessions(projectId: string, creation: Creation) {
  if (busy()) {
    tell("请先结束当前操作");
    return false;
  }
  const group = data().projects.find((p) => p.id === projectId);
  const single = creation.kind === "single";
  if (!group && (!single || creation.member)) {
    tell("请先选择项目");
    return false;
  }
  // Project creation may still be cloning the repo. An empty template
  // session gets its worktree on first send or delegation.
  const git = single ? group?.git?.url : undefined;
  const generation = epoch(), page = visit();
  if (retryEpoch !== generation) {
    retryEpoch = generation;
    retryKeys.clear();
  }
  let preparing = "";
  setBusy(true);
  try {
    if (!(await flush())) throw Error(storageError() || "未能保存工作区");
    if (generation !== epoch() || (single && page !== visit())) return false;
    for (const member of single ? [creation.member] : creation.members) {
      const title = member?.name ?? "首席执行官";
      if (!single) preparing = title;
      const identity = JSON.stringify([projectId, title, git]);
      const key = retryKeys.get(identity) ?? String(Date.now()).padStart(13, "0") + "-" + uid();
      retryKeys.set(identity, key);
      const result = await ensureSession({ title, projectId: git ? projectId : undefined }, AbortSignal.timeout(30000), key);
      if (generation !== epoch()) return false;
      const id = result.sessionId;
      if (data().sessions[id] || (!member && chiefId())) throw Error("会话已存在，请重新载入");
      if (member && (!data().projects.some((p) => p.id === projectId) || nameConflict(projectId, "", title)))
        throw Error("项目或成员已变更，请重新核对");
      retryKeys.delete(identity);
      batch(() => {
        const link = member ? { project: projectId, member } : { project: "", chief: true as const };
        change({ sessions: { ...data().sessions, [id]: link } });
        mergeHistory(id, { title, model: result.model, messages: [], loaded: true, updated: Date.now() });
        if (single && visit() === page) navigate(projectId, id);
      });
      if (!(await flush())) throw Error(storageError() || "未能保存工作区");
      if (generation !== epoch()) return false;
    }
    return true;
  } catch (error) {
    if (generation === epoch()) {
      const prefix = preparing ? "「" + preparing + "」尚未就绪 · " : "";
      const message = error instanceof Error ? error.name === "TimeoutError" ? "创建超时，请重试" : error.message : String(error);
      tell(prefix + message);
    }
    return false;
  } finally {
    setBusy(false);
  }
}
