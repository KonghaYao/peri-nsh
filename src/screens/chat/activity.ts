import { effect, signal } from "nsh";
import type { Message } from "../../domain";
import { current, epoch } from "../../state/workspace";

export type ActivityState = {
  expanded: (message: Message) => boolean;
  toggle: (message: Message) => void;
};

export function hasActivity(message: Pick<Message, "thought" | "tools" | "plan">) {
  return !!message.thought || !!message.tools?.length || !!message.plan?.length;
}

// One assistant turn owns its thought, plan and tool activity. Virtual cells
// are recycled, so expansion lives here keyed by turn identity.
export function activityWindow(
  messages: () => Message[],
  marked: () => Message | undefined,
  hiddenHit: () => boolean = () => true,
) {
  const expanded = signal(new Set<string>());
  const legacy = new WeakMap<Message, string>();
  let serial = 0;
  function key(message?: Message) {
    if (!message || message.role !== "assistant") return "";
    if (message.turnId) return "assistant:" + message.turnId;
    if (!legacy.has(message)) legacy.set(message, "legacy:" + ++serial);
    return legacy.get(message)!;
  }
  effect(() => {
    current();
    epoch();
    expanded.set(new Set());
  });
  function toggle(message: Message) {
    const id = key(message);
    if (!id) return;
    expanded.update((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  function isExpanded(message?: Message) {
    const id = key(message);
    return !!id && expanded().has(id);
  }
  // A search hit in hidden thought, plan or tool content must reveal the
  // activity group that owns it. A hit in the visible message body needs no
  // expansion.
  effect(() => {
    const hit = marked();
    if (!hit || hit.role !== "assistant" || !hasActivity(hit) ||
        !hiddenHit() || !messages().includes(hit)) return;
    const id = key(hit);
    if (!id) return;
    expanded.update((set) => (set.has(id) ? set : new Set(set).add(id)));
  });
  return { expanded: isExpanded, toggle } satisfies ActivityState;
}
