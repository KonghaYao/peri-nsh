import { computed, signal } from "nsh";
import { Button } from "../ui/button";
import type { Contribution, HeaderAction, PeriUiApi, Panel } from "./api";

export type Action = HeaderAction & { extensionId: string };
export type Registration = {
  id: string;
  actions: Action[];
  replacement?: Contribution["replacement"];
  panels: Map<string, Panel>;
  release: () => void;
  released: boolean;
};

const entries = signal<Registration[]>([]);
const ui = Object.freeze({ Button });
const chosenReview = signal<Registration | undefined>(undefined);

// Visibility is a per-window preference. A hidden extension remains installed.
const hidden = signal<string[]>([]);
export const isHidden = (id: string) => hidden().includes(id);
export function toggleVisibility(id: string) {
  if (!registered(id)) return;
  hidden.update((ids) => ids.includes(id) ? ids.filter((key) => key !== id) : [...ids, id]);
}
export const reviewStarter = computed(() => {
  const item = chosenReview();
  return item && !isHidden(item.id) ? item.replacement : undefined;
});

export function selectReview(id: string) {
  const item = registered(id);
  if (item?.replacement) chosenReview.set(chosenReview() === item ? undefined : item);
}

export const usesReview = (id: string) => chosenReview()?.id === id;

/** Keep a stable identity on unrelated updates. A replacement gets new action objects. */
export const actions = computed(() => entries().flatMap((e) => isHidden(e.id) ? [] : e.actions).sort((a, b) =>
  (a.order ?? 100) - (b.order ?? 100) ||
  a.extensionId.localeCompare(b.extensionId) || a.id.localeCompare(b.id)));

export function panelFor(action: Action) {
  if (isHidden(action.extensionId)) return;
  return entries().find((e) => e.actions.includes(action))?.panels.get(action.panelId);
}

export function registered(id: string) {
  return entries().find((e) => e.id === id);
}

function checkList(list: readonly { id: string }[]) {
  if (!Array.isArray(list) || !list.length || list.length > 16 ||
    list.some((item) => typeof item?.id !== "string" || !/^[a-zA-Z0-9_.-]{1,64}$/.test(item.id)) ||
    new Set(list.map((item) => item.id)).size !== list.length) throw Error("插件入口或面板标识无效");
}

function label(value: string) {
  if (typeof value !== "string" || !value.trim() || value.length > 64 || /[\u0000-\u001f]/.test(value))
    throw Error("插件名称无效");
  return value.trim();
}

function stage(c: Contribution): Registration {
  if (c?.api !== "1.0" || typeof c.id !== "string" || !c.id) throw Error("插件接口版本或标识无效");
  checkList(c.actions);
  checkList(c.panels);
  const panels = new Map<string, Panel>();
  for (const p of c.panels) {
    if (typeof p.render !== "function") throw Error("插件面板缺少内容");
    panels.set(p.id, { id: p.id, title: label(p.title), render: p.render });
  }
  const items = c.actions.map((a) => {
    if (!panels.has(a.panelId) || !Number.isFinite(a.order ?? 100)) throw Error("插件入口无效");
    return { id: a.id, label: label(a.label), panelId: a.panelId, order: a.order, extensionId: c.id };
  });
  let replacement: Contribution["replacement"];
  if (c.replacement !== undefined) {
    const item = c.replacement;
    if (item?.target !== "core.review" || typeof item.prompt !== "string" ||
        !item.prompt.trim() || item.prompt.length > 1024) throw Error("插件首页提示无效");
    replacement = { target: item.target, label: label(item.label), prompt: item.prompt };
  }
  const registration: Registration = {
    id: c.id, actions: items, panels, replacement, released: false,
    release() {
      if (registration.released) return;
      registration.released = true;
      if (chosenReview() === registration) chosenReview.set(undefined);
      if (registered(registration.id) === registration) entries.update((all) => all.filter((e) => e !== registration));
    },
  };
  return registration;
}

/** A failed or late activation must never publish partial contributions. */
export function hostApi(collect: (registration: Registration) => void): PeriUiApi {
  return Object.freeze({
    ui,
    register(contribution: Contribution) {
      const candidate = stage(contribution);
      collect(candidate);
      return candidate.release;
    },
  });
}

export function publish(next: Registration) {
  if (next.released) throw Error("插件在启用前已注销");
  entries.update((all) => [...all.filter((e) => e.id !== next.id), next]);
}
