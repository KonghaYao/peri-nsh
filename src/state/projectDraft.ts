import { signal } from "nsh";
import { data, project as currentProject } from "./workspace";
import { show } from "./shell";

export type ProjectDraft = {
  mode: "new" | "edit";
  projectId: string;
  title: string;
  instructions: string;
  gitUrl: string;
};

const draftState = signal<ProjectDraft>({
  mode: "new",
  projectId: "",
  title: "",
  instructions: "",
  gitUrl: "",
});

/** The project form draft, kept outside the dialog so the GitHub picker can return to it. */
export const projectDraft = () => draftState();

export function editProjectDraft(delta: Partial<ProjectDraft>) {
  draftState.update((draft) => ({ ...draft, ...delta }));
}

export function newProject() {
  draftState.set({
    mode: "new",
    projectId: "",
    title: "",
    instructions: "",
    gitUrl: "",
  });
  show("project");
}

export function editProjectSettings() {
  const current = currentProject();
  draftState.set({
    mode: "edit",
    projectId: current?.id ?? data().project,
    title: current?.title ?? "",
    instructions: current?.instructions ?? "",
    gitUrl: current?.git?.url ?? "",
  });
  show("settings");
}

export function returnToProjectForm() {
  show(draftState().mode === "new" ? "project" : "settings");
}
