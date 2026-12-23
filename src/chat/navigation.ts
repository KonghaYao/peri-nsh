import { signal } from "nsh";
import { close, tell } from "../state/shell";
import { navigate, setCurrent } from "../state/workspace";
import { threads } from "../state/sessions";
import { loadHistory } from "./turn";

const searchIntentState = signal<{ id: string; query: string } | undefined>(undefined);
/** The search to apply after navigating to its conversation (tracked where it is read). */
export const searchIntent = () => searchIntentState();
/** Records the search to apply after navigating to its conversation. */
export function setSearchIntent(next: { id: string; query: string } | undefined) {
  searchIntentState.set(next);
}
export function openThread(id: string, query = "") {
  const target = threads().find((t) => t.id === id);
  if (!target) return tell("找不到这个 Peri 会话");
  if (target.dot) {
    setCurrent(id);
    close();
  } else navigate(target.project, id);
  // Consume the intent on navigation. A slow load must never overwrite a
  // newer query typed inside this same conversation.
  setSearchIntent(query ? { id, query } : undefined);
  void loadHistory(id, true);
}
