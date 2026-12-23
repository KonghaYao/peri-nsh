import { signal } from "nsh";
import type { ToolTodo, Usage, ToolEntry } from "../domain";

const streamingState = signal("");
const liveToolsState = signal<ToolEntry[]>([]);
const liveStartedAtState = signal(0);
const liveThoughtState = signal("");
const livePlanState = signal<ToolTodo[]>([]);
const liveUsageState = signal<Usage | undefined>(undefined);
const statusState = signal("");

/** Streamed reply text for the active turn (tracked where it is read). */
export const streaming = () => streamingState();
/** Tool entries observed in the active turn (tracked where they are read). */
export const liveTools = () => liveToolsState();
/** Start timestamp of the active turn (tracked where it is read). */
export const liveStartedAt = () => liveStartedAtState();
/** Streamed thought text for the active turn (tracked where it is read). */
export const liveThought = () => liveThoughtState();
/** Plan entries for the active turn (tracked where they are read). */
export const livePlan = () => livePlanState();
/** Usage reported for the active turn (tracked where it is read). */
export const liveUsage = () => liveUsageState();
/** Progress label for the active turn (tracked where it is read). */
export const status = () => statusState();

export function setStreaming(text: string) {
  streamingState.set(text);
}
export function appendStreaming(text: string) {
  streamingState.update((s) => s + text);
}
export function setLiveTools(tools: ToolEntry[]) {
  liveToolsState.set(tools);
}
export function updateLiveTools(fn: (tools: ToolEntry[]) => ToolEntry[]) {
  liveToolsState.update(fn);
}
export function setLiveStartedAt(at: number) {
  liveStartedAtState.set(at);
}
export function setLiveThought(text: string) {
  liveThoughtState.set(text);
}
export function updateLiveThought(fn: (text: string) => string) {
  liveThoughtState.update(fn);
}
export function setLivePlan(plan: ToolTodo[]) {
  livePlanState.set(plan);
}
export function setLiveUsage(usage: Usage | undefined) {
  liveUsageState.set(usage);
}
export function setStatus(text: string) {
  statusState.set(text);
}
