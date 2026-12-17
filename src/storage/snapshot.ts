import { workspace, type Source, type Workspace } from "../domain";
import {
  checkSources as checkSourcesShared,
  cleanWorkspace,
  parseWorkspace,
  snapshotWorkspace,
} from "../../shared/workspace.mjs";

// A bad record must never be replaced by a fresh workspace just because it failed to decode.
export const workspaceKey = (path: string) => "peri.nsh.mini:" + path;

export function cleanWorkspaceValue(value: unknown): Workspace {
  return cleanWorkspace(value) as unknown as Workspace;
}
export const snapshot = (w: Workspace) => snapshotWorkspace(w);
export function readWorkspace(raw: string | null): Workspace {
  if (raw === null) return workspace();
  return parseWorkspace(raw) as unknown as Workspace;
}
export function checkSources(next: Source[]) {
  checkSourcesShared(next);
}
