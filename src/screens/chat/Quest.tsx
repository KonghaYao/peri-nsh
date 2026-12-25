import { computed, effect, signal, Text, token, View } from "nsh";
import { questId, questRows } from "../../chat/quest";
import type { Message } from "../../domain";
import { draft, edit } from "../../state/drafts";
import { phone } from "../../state/shell";
import { assignQuest, canAssign, taskSource } from "../../state/team";
import { canDelegateFrom, conversationText, exchangeFor, exchangeNames } from "../../state/dispatch";
import { chain, person } from "../../state/tasks";
import { current, epoch } from "../../state/workspace";
import { hover, row } from "../../ui/controls";
import { IconButton } from "../../ui/index";
import { DisclosureArrow, transition } from "../../ui/motion";
import { focusDraft } from "./Composer";

export function questWindow(messages: () => Message[], marked: () => Message | undefined) {
  const rows = computed(() => questRows(messages()));
  // Old transcripts without turn ids are only foldable within the loaded page.
  const legacy = new WeakMap<Message, string>();
  let serial = 0;
  function key(item?: Message) {
    const input = item && rows().get(item)?.input;
    if (!input) return "";
    if (input.turnId) return input.turnId;
    if (!legacy.has(input)) legacy.set(input, "legacy:" + ++serial);
    return legacy.get(input)!;
  }
  const folded = signal(new Set<string>());
  effect(() => {
    current();
    epoch();
    folded.set(new Set());
  });
  function toggle(item: Message) {
    const id = key(item);
    if (!id) return;
    const next = new Set(folded());
    if (!next.delete(id)) next.add(id);
    folded.set(next);
  }
  // A search result may point to a previously folded reply.
  effect(() => {
    const id = key(marked());
    if (id) folded.update((old) => {
      if (!old.has(id)) return old;
      const next = new Set(old);
      next.delete(id);
      return next;
    });
  });
  return {
    toggle,
    folded: (item?: Message) => folded().size > 0 && folded().has(key(item)),
    input: (item: Message) => rows().get(item)?.input,
    reply: (item: Message) => rows().get(item)?.reply,
  };
}

export function QuestHeader(p: {
  input: Message;
  reply?: Message;
  folded: boolean;
  toggle: () => void;
  active: boolean;
}) {
  const id = () => p.input.turnId ? " · " + questId(p.input.turnId) : "";
  const origin = () => exchangeFor(p.input.turnId);
  const title = computed(() => {
    const source = origin();
    if (source?.kind === "return" && source.row.autonomous) return "首席交付";
    if (source) return person(source.row.to) + "的任务" + exchangeNames[source.kind];
    const line = p.input.text.trim().split(/\r?\n/, 1)[0] || p.input.files?.join("、") || "附件";
    return line.length > 160 ? line.slice(0, 160) + "…" : line;
  });
  const source = computed(() => taskSource(p.input));
  const sent = computed(() => chain().filter((t) => t.from === current() && t.quest === p.input.turnId).length);
  const metadata = () => origin() ? "原 Quest · " + questId(origin()!.row.quest) : "Quest" + id() + (sent() ? "  ·  已分派 " + sent() + " 项" : "") +
    (source() ? (phone() ? "\n" : "  ·  ") + "Task 来自 " + source() : "");
  const state = () => p.active ? "进行中" : p.reply?.failed ? "未完成" : p.folded && p.reply ? "已回复" : "";
  function quote() {
    const body = conversationText(p.input).trim() || title();
    const prefix = draft().text;
    edit({ text: (prefix ? prefix + "\n\n" : "") + "> " + body.replace(/\n/g, "\n> ") + "\n\n" });
    focusDraft();
  }
  return (
    <View testID="quest-header" style={{ ...row, borderRadius: 9, paddingRight: 5, marginBottom: p.folded ? 9 : 16,
      ...transition(), backgroundColor: p.active || p.folded ? token("user-surface") : token("muted"),
      borderBottomWidth: 1, borderBottomColor: token("border") }}>
      <View role="button" accessibilityLabel={(p.folded ? "展开" : "收起") + " Quest" + id()}
        accessibilityState={{ expanded: !p.folded }} onPress={p.toggle} class={hover}
        style={{ ...row, ...transition(), flex: 1, gap: 6, paddingVertical: 10, paddingHorizontal: 7, borderRadius: 9 }}>
        <DisclosureArrow open={!p.folded} size={15} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ fontSize: phone() ? 14 : 15, lineHeight: 21, color: token("foreground"), numberOfLines: 1 }}>
            {"◇  " + title()}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: token("muted-foreground"), numberOfLines: phone() && source() ? 2 : 1 }}>
            {metadata()}
          </Text>
        </View>
        <If when={state()}>
          <Text style={{ fontSize: 12, color: p.reply?.failed ? token("destructive") : token("muted-foreground") }}>{state()}</Text>
        </If>
      </View>
      <IconButton accessibilityLabel="引用 Quest" tooltip="引用提问到输入框" icon="text-quote" iconSize={16}
        size={phone() ? 36 : 32} tone="muted" onPress={quote} />
      <If when={canAssign() && canDelegateFrom(p.input.turnId)}>
        <IconButton accessibilityLabel="分派此 Quest" tooltip="分派任务" icon="git-branch" iconSize={16}
          size={phone() ? 36 : 32} tone="secondary" onPress={() => assignQuest(p.input, p.reply)} />
      </If>
    </View>
  );
}
