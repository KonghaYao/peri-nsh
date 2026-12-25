export type WorkspaceSourceKind = "note" | "link" | "file";
export type AvatarId = "robin" | "cat" | "olive" | "sail" | "initial";
export interface WorkspaceProjectGit {
  url: string;
}
export interface WorkspaceProject {
  id: string;
  title: string;
  instructions: string;
  git?: WorkspaceProjectGit;
}
export interface WorkspaceSource {
  id: string;
  project: string;
  title: string;
  kind: WorkspaceSourceKind;
  body: string;
  mime?: string;
}
export interface WorkspaceDraft {
  text: string;
  sources: string[];
  model?: string;
  unconfirmed?: { turnId: string; digest: string };
}
export interface WorkspaceMember {
  name: string;
  role: string;
  lead?: boolean;
}
export interface WorkspaceSessionLink {
  project: string;
  archived?: boolean;
  position?: number;
  chief?: true;
  member?: WorkspaceMember;
}
export interface TaskLink {
  from: string;
  to: string;
  quest: string;
  turn: string;
  created: number;
  status: "pending" | "active" | "completed" | "cancelled" | "failed" | "unknown";
}
export interface WorkspaceData {
  version: 2;
  projects: WorkspaceProject[];
  sources: WorkspaceSource[];
  drafts: Record<string, WorkspaceDraft>;
  queued?: Record<string, WorkspaceDraft>;
  project: string;
  profile: string;
  avatar?: AvatarId;
  sessions: Record<string, WorkspaceSessionLink>;
  tasks?: TaskLink[];
  lastProject?: string | null;
  sidebarWidth?: number;
  collapsed?: boolean;
}
export const WORKSPACE_VERSION: 2;
export const MEMBER_NAME_MAX: 40;
export const MEMBER_ROLE_MAX: 500;
export const SOURCE_LIMIT_BYTES: number;
export const WORKSPACE_LIMIT_BYTES: number;
export function checkSources(next: unknown): void;
export function cleanWorkspace(value: unknown): WorkspaceData;
export function parseWorkspace(raw: string): WorkspaceData;
export function snapshotWorkspace(value: unknown): string;
