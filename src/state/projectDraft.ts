import { signal } from "nsh";
import { data, project as currentProject } from "./workspace";
import { openPage } from "./shell";

export type ProjectDraft = {
  mode: "new" | "edit";
  projectId: string;
  title: string;
  instructions: string;
  gitUrl: string;
};

function blank(): ProjectDraft {
  return {
    mode: "new", projectId: "", title: "", instructions: "", gitUrl: "",
  };
}
const draftState = signal<ProjectDraft>(blank());

/** The form and GitHub picker edit the same draft. */
export const projectDraft = () => draftState();

export function editProjectDraft(delta: Partial<ProjectDraft>) {
  draftState.update((draft) => ({ ...draft, ...delta }));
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
