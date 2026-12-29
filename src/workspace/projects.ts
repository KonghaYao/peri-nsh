import { assigned } from "../state/dispatch";
import { type Project, type Thread, uid } from "../domain";
import { busy, epoch, change, data, navigate, flush, flushAndNotify } from "../state/workspace";
import { close, tell, visit } from "../state/shell";
import { requestClone } from "../state/git";
import { thread, nameConflict, archiveSession, linkSession, unlinkSession } from "../state/sessions";
import { gitUrlProblem, normalizeGitUrl, sameGitUrl } from "../../shared/git-url.mjs";
import { agentDrafts, editProjectDraft, projectDraft } from "../state/projectDraft";
import { membersProblem, prepareMembers } from "../state/team";

export async function saveProject(): Promise<boolean> {
  const { title, instructions, mode, gitUrl, projectId } = projectDraft();
  const create = mode === "new";
  const members = agentDrafts();
  const generation = epoch(), page = visit();
  if (members.length) {
    const problem = membersProblem(members);
    if (problem || busy()) {
      tell(problem || "请先结束当前操作");
      return false;
    }
  }
  const name = title.trim();
  if (!name) {
    tell("请填写项目名");
    return false;
  }
  const rawGit = gitUrl.trim();
  if (rawGit) {
    const problem = gitUrlProblem(rawGit);
    if (problem) {
      tell(problem);
      return false;
    }
  }
  const normalizedGit = rawGit ? normalizeGitUrl(rawGit) : "";
  if (rawGit && !normalizedGit) {
    tell("请检查 Git 仓库地址");
    return false;
  }
  const id = projectId || uid();
  if (data().projects.some((p) => p.title === name && p.id !== id)) {
    tell("这个项目名已在使用");
    return false;
  }
  const previous = data().projects.find((p) => p.id === id);
  if (projectId && (!previous || (!create && data().project !== id))) {
    tell("项目已变更，请重新打开");
    return false;
  }
  const next: Project = {
    id,
    title: name,
    instructions: instructions.trim(),
    ...(normalizedGit ? { git: { url: normalizedGit } } : {}),
  };
  const shouldClone =
    !!normalizedGit &&
    (create || !previous?.git || !sameGitUrl(previous.git.url, normalizedGit));
  if (!create || !previous) {
    change({
      projects: create ? [...data().projects, next] : data().projects.map((p) => (p.id === id ? next : p)),
    });
  }
  if (members.length) {
    // Freeze the submitted plan. A retry resumes this exact group, never
    // creates a second project or rewrites a member who has already started.
    editProjectDraft({ projectId: id });
    if (!(await prepareMembers(id, members)) || epoch() !== generation) return false;
    const first = members.find((m) => m.lead) ?? members[0];
    const session = Object.keys(data().sessions).find((key) => {
      const link = data().sessions[key];
      return link.project === id && link.member?.name === first.name.trim();
    });
    if (visit() === page) navigate(id, session);
  } else {
    navigate(id);
  }
  if (!(await flush()) || generation !== epoch()) return false;
  if (shouldClone && normalizedGit) await requestClone(id, normalizedGit);
  return true;
}
export function discardProject() {
  if (busy() || Object.entries(data().sessions).some(([id, link]) => link.project === data().project && assigned(id))) return tell("请先结束当前任务");
  const id = data().project;
  if (Object.entries(data().sessions).some(([key, s]) => s.project === id && data().queued?.["t:" + key]))
    return tell("请先取回项目中的待发消息");
  const drafts = { ...data().drafts };
  delete drafts["p:" + id];
  const next = data().projects.find((p) => p.id !== id)?.id ?? "";
  const sessions = Object.fromEntries(
    Object.entries(data().sessions).map(([session, link]) => [
      session,
      link.project === id ? { project: "" } : link,
    ]),
  );
  change({
    projects: data().projects.filter((p) => p.id !== id),
    sessions,
    tasks: data().tasks?.filter((t) => data().sessions[t.from]?.project !== id && data().sessions[t.to]?.project !== id),
    sources: data().sources.map((s) => (s.project === id ? { ...s, project: "" } : s)),
    drafts,
  });
  navigate(next);
  void flushAndNotify("项目已移除，项目聊天不再显示，资料保留为未分组");
}
export function updateThread(t: Thread, fields: Partial<Pick<Thread, "project" | "archived">>) {
  if (assigned(t.id)) {
    tell("请先停止生成");
    return false;
  }
  if (fields.project !== undefined && fields.project !== t.project && data().queued?.["t:" + t.id]) {
    tell("请先取回待发消息，再移动会话");
    return false;
  }
  if (fields.project !== undefined && nameConflict(fields.project, t.id)) {
    tell("目标项目已有同名成员，请先修改名称");
    return false;
  }
  if (fields.project !== undefined) linkSession(t.id, fields.project);
  if (fields.archived !== undefined) archiveSession(t.id, fields.archived);
  close();
  flush();
  return true;
}
// Only local ownership and its unsent draft are removed. The Mini session
// belongs to Peri and is not a client deletion target.
export function forgetThread(id: string) {
  const current = thread();
  if (!current || current.id !== id) return;
  if (assigned(id) || busy()) return tell("请先结束当前操作");
  if (data().queued?.["t:" + id]) return tell("请先取回待发消息");
  const drafts = { ...data().drafts };
  delete drafts["t:" + id];
  unlinkSession(id);
  change({ drafts });
  navigate(current.project);
  void flushAndNotify("已移除本地归属，Peri 会话仍保留");
}
