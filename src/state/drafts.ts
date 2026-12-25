import { computed } from "nsh";
import { emptyDraft, type Draft } from "../domain";
import { current, data, histories, group, busy, change, sources } from "./workspace";

// Queued messages take precedence. A model preference alone is not a draft.
export function draftStatus(key: string) {
  if (data().queued?.[key]) return "待发";
  const item = data().drafts[key];
  return item && (item.text.trim() || item.sources.length) ? "草稿" : "";
}

export const draftKey = () => (current() ? "t:" + current() : "p:" + group());
export const draft = computed(() => data().drafts[draftKey()] ?? emptyDraft());
export const queued = computed(() => data().queued?.[draftKey()]);
// Text edits leave the references on the draft unchanged. Select them before
// deriving any arrays so each keystroke only invalidates the text input.
const fileIds = computed(() => draft().sources);
export function attachedSources(files: string[]) {
  if (!files.length) return [];
  const ids = new Set(files);
  return sources().filter((s) => ids.has(s.id));
}
export const attached = computed(() => attachedSources(fileIds()));
export const model = computed(() => current() ? histories()[current()]?.model || "" : draft().model || "");
export function setModel(id: string) {
  if (current() || busy()) return;
  edit({ model: id.trim() || undefined });
}
export function edit(delta: Partial<Draft>) {
  change({ drafts: { ...data().drafts, [draftKey()]: { ...draft(), ...delta } } });
}
export function toggleDraftSource(id: string) {
  const old = draft().sources;
  edit({ sources: old.includes(id) ? old.filter((x) => x !== id) : [...old, id] });
}
