import type { AvatarId, TaskLink, WorkspaceSessionLink as SessionLink } from "../shared/workspace.mjs";

export type { AvatarId, TaskLink, SessionLink };
export type { WorkspaceMember as Member } from "../shared/workspace.mjs";
type ToolStatus = "pending" | "in_progress" | "completed" | "failed" | "cancelled";
export type ToolTodo = { content: string; status: string; activeForm?: string };
export type ToolEntry = {
  id: string;
  name: string;
  status: ToolStatus;
  rawInput?: unknown;
  inputTruncated?: boolean;
  output?: string;
  outputTruncated?: boolean;
  isError?: boolean;
  todos?: ToolTodo[];
  locations?: { path: string }[];
};
export type Usage = { used: number; size: number };
export type Message = {
  turnId?: string;
  role: "assistant" | "user";
  text: string;
  files?: string[];
  tools?: ToolEntry[];
  failed?: boolean;
  retry?: Draft;
  thought?: string;
  plan?: ToolTodo[];
  usage?: Usage;
};
// The session id is the thread identity. Messages live in memory only; a
// Thread is a projection of Peri's session list plus local ownership.
export type Thread = {
  id: string;
  project: string;
  title: string;
  preview?: string;
  updated: number;
  messages: Message[];
  sessionId: string;
  archived?: boolean;
  loading?: boolean;
  error?: string;
};
export type Source = {
  id: string;
  project: string;
  title: string;
  kind: "note" | "link" | "file";
  body: string;
  mime?: string;
};
export type ProjectGit = { url: string };
export type Project = { id: string; title: string; instructions: string; git?: ProjectGit };
export type Draft = {
  text: string;
  sources: string[];
  model?: string;
  unconfirmed?: { turnId: string; digest: string };
};
export type SessionInfo = { sessionId: string; title: string; updatedAt?: string };
export type ThreadState = {
  older?: string;
  preview?: string;
  title?: string;
  messages: Message[];
  model?: string;
  loaded?: boolean;
  loading?: boolean;
  error?: string;
  updated?: number;
};
// Member settings and task links live here. The messages and tool results
// themselves stay in Mini, including the contents of delegated tasks.
export type Workspace = {
  version: 2;
  projects: Project[];
  sources: Source[];
  drafts: Record<string, Draft>;
  queued?: Record<string, Draft>;
  project: string;
  profile: string;
  avatar?: AvatarId;
  sessions: Record<string, SessionLink>;
  tasks?: TaskLink[];
  lastProject?: string | null;
  sidebarWidth?: number;
  collapsed?: boolean;
};
export const emptyDraft = (): Draft => ({ text: "", sources: [] });
export const uid = () => crypto.randomUUID();
export function workspace(): Workspace {
  return {
    version: 2,
    projects: [{ id: "default", title: "我的项目", instructions: "" }],
    sources: [],
    drafts: {},
    project: "default",
    profile: "本地用户",
    sessions: {},
  };
}
export function preview(t: { id: string; messages?: Message[]; loading?: boolean; error?: string }) {
  const messages = t.messages ?? [];
  const first = messages[0]?.text || messages[0]?.files?.join("、") || "";
  return (
    first.replace(/\s+/g, " ").trim() ||
    (t.loading ? "正在从 Peri 读取历史…" : t.error ? "历史读取失败" : "从 Peri 读取历史")
  );
}
export function dateLabel(n: number) {
  const d = new Date(n);
  return d.getMonth() + 1 + "月" + d.getDate() + "日";
}
export function markdown(t: Thread) {
  return [
    "# " + t.title,
    ...t.messages.map(
      (m) =>
        "## " +
        (m.role === "user" ? "我" : "Peri") +
        "\n\n" +
        [m.files?.length ? "附件 · " + m.files.join("、") : "", m.text].filter(Boolean).join("\n\n"),
    ),
  ].join("\n\n");
}
