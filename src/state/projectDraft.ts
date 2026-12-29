import { computed, signal } from "nsh";
import { uid, type Member } from "../domain";
import { data, project as currentProject } from "./workspace";
import { openPage } from "./shell";

export type ProjectTemplate = { id: string; title: string; instructions: string; members: Member[] };
export type AgentDraft = Member & { key: string };
export type ProjectDraft = {
  mode: "new" | "edit";
  projectId: string;
  title: string;
  instructions: string;
  gitUrl: string;
  templateId: string;
  customInstructions: boolean;
  teams: Record<string, AgentDraft[]>;
};

function blank(): ProjectDraft {
  return {
    mode: "new", projectId: "", title: "", instructions: "", gitUrl: "",
    templateId: "", customInstructions: false, teams: { "": [] },
  };
}
const draftState = signal<ProjectDraft>(blank());

/** The form and GitHub picker edit the same draft. */
export const projectDraft = () => draftState();
export const agentDrafts = computed(() => projectDraft().teams[projectDraft().templateId]);

export function editProjectDraft(delta: Partial<ProjectDraft>) {
  draftState.update((draft) => ({ ...draft, ...delta }));
}

// Trying another template must not discard custom roles or the user's brief.
export function selectTemplate(t?: ProjectTemplate) {
  const id = t?.id ?? "";
  const draft = projectDraft();
  if (id === draft.templateId) return;
  const members = Object.hasOwn(draft.teams, id) ? draft.teams[id]
    : (t?.members ?? []).map((m) => ({ ...m, key: uid() }));
  editProjectDraft({
    templateId: id,
    instructions: draft.customInstructions ? draft.instructions : t?.instructions ?? "",
    teams: { ...draft.teams, [id]: members },
  });
}

export function editAgents(members: AgentDraft[]) {
  const draft = projectDraft();
  editProjectDraft({ teams: { ...draft.teams, [draft.templateId]: members } });
}

export function newProject() {
  draftState.set(blank());
  openPage("newProject");
}

export function editProjectSettings() {
  const current = currentProject();
  draftState.set({
    ...blank(),
    mode: "edit",
    projectId: current?.id ?? data().project,
    title: current?.title ?? "",
    instructions: current?.instructions ?? "",
    gitUrl: current?.git?.url ?? "",
  });
  openPage("editProject");
}
