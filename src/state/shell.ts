import { batch, signal, windowSize } from "nsh";

export type Sheet =
  | ""
  | "manage"
  | "connect"
  | "search"
  | "github"
  | "more"
  | "share"
  | "extensions"
  | "extension"
  | "files"
  | "add"
  | "model"
  | "options"
  | "source"
  | "note"
  | "member"
  | "editMember"
  | "assign"
  | "task"
  | "thread"
  | "delete"
  | "restore"
  | "storage";

const drawerState = signal(false);
// Pages occupy the main region. An independent sheet may cover any of them.
type Page = "chat" | "mcp" | "profile" | "connect" | "storage" | "help" | "history" | "archive" | "newProject" | "editProject";
const pageState = signal<Page>("chat");
const panelState = signal<Sheet>("");
const tabState = signal<"chats" | "sources">("chats");
const sourceIdState = signal("");
const toastState = signal("");
const addToDraftState = signal(true);

export const compact = () => windowSize().width < 840;
export const phone = () => windowSize().width < 560;
/** Whether the compact sidebar drawer is open (tracked where it is read). */
export const drawer = () => drawerState();
/** The open sheet, or empty when no sheet is open (tracked where it is read). */
export const panel = () => panelState();
export const page = () => pageState();
export const settingsOpen = () => page() === "profile" || page() === "connect" || page() === "storage" || page() === "help";
export const chatCovered = () => page() !== "chat" || !!panel() || drawer();
export function openPage(next: Page) {
  batch(() => {
    close();
    pageState.set(next);
  });
}
export const returnToWorkspace = () => openPage("chat");
/** The project workspace tab (tracked where it is read). */
export const tab = () => tabState();
/** The source selected for the source sheet (tracked where it is read). */
export const sourceId = () => sourceIdState();
/** The current transient toast message (tracked where it is read). */
export const toast = () => toastState();
/** Whether a newly added source attaches to the draft (tracked where it is read). */
export const addToDraft = () => addToDraftState();

let timer: ReturnType<typeof setTimeout>;
export function tell(s: string) {
  clearTimeout(timer);
  toastState.set(s);
  timer = setTimeout(() => toastState.set(""), 3800);
}
export function fail(e: unknown) {
  tell(e instanceof Error ? e.message : String(e));
}
export function clearToast() {
  toastState.set("");
}

// An outstanding request belongs to one visit, even if the same dialog opens again.
const revision = signal(0);
export const visit = () => revision();
export function show(s: Sheet) {
  revision.update((n) => n + 1);
  closeDrawer();
  panelState.set(s);
}
export function setTab(next: "chats" | "sources") {
  tabState.set(next);
}
export function setSourceId(id: string) {
  sourceIdState.set(id);
}
export function closeDrawer() {
  drawerState.set(false);
}
export function toggleDrawer() {
  drawerState.update((v) => !v);
}
export function adding(attach: boolean) {
  addToDraftState.set(attach);
  show("add");
}
export function close() {
  show("");
}
