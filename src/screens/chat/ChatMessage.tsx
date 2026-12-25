import { DisclosureArrow, expandLayout, Reveal } from "../../ui/motion";
import { Scroll, Text, View, type ViewRef, signal, effect, computed, token } from "nsh";
import type { Message, ToolEntry, ToolTodo, Usage } from "../../domain";
import { browse, copy } from "../../client/system";
import { ask, recover } from "../../chat/turn";
import { fail, panel, phone } from "../../state/shell";
import { live } from "../../state/live";
import { conversationText, exchangeFor, planText } from "../../state/dispatch";
import { current } from "../../state/workspace";
import { hover, row } from "../../ui/controls";
import { Button, Icon, IconButton, RichText } from "../../ui/index";
import { reading } from "../../ui/rich-text";
import { PlanRows, ToolCard } from "./ToolCard";
import { focusDraft } from "./Composer";

const rich = (text: string) => /[\x60*_[\]#>|$~]|^(?:- |root\s*=\s*Stack\s*\(|\d+[.)] )|https?:\/\//m.test(text);
const body = { fontSize: 16, lineHeight: 27 };

function MessageBody(p: { text: string; live?: boolean; literal?: boolean; plain?: boolean }) {
  const markdown = computed(() => !p.literal && !p.plain && rich(p.text));
  return (
    <View>
      <Text style={{ ...(p.literal ? body : reading), color: p.literal ? token("primary-foreground") : token("foreground"), userSelect: "text", display: markdown() ? "none" : "flex" }}>
        {markdown() ? "" : p.text}
        <If when={p.live}><Text style={{ color: token("primary") }}>▍</Text></If>
      </Text>
      <RichText
        style={{ display: markdown() ? "flex" : "none" }}
        markdown={markdown() ? p.text : ""}
        live={p.live}
        onLinkPress={(url) => void browse(url).catch(fail)}
      />
    </View>
  );
}

function Elapsed() {
  const now = signal(Date.now());
  effect(() => {
    const id = setInterval(() => now.set(Date.now()), 1000);
    return () => clearInterval(id);
  });
  const seconds = () => Math.max(0, Math.floor((now() - (live(current())?.startedAt ?? 0)) / 1000));
  const text = () => seconds() < 60
    ? seconds() + " 秒"
    : Math.floor(seconds() / 60) + " 分 " + seconds() % 60 + " 秒";
  return <Text style={{ color: token("muted-foreground"), fontSize: 12 }}>{text()}</Text>;
}

function Thought(p: { text: string; live: boolean; owner?: Message }) {
  const open = signal(false);
  let card: ViewRef | undefined;
  function toggle() {
    expandLayout(card);
    open.update((v) => !v);
  }
  // Historical cells can change owners without leaving the view.
  effect(() => {
    if (p.owner) open.set(false);
  });
  return (
    <View ref={(r) => { card = r; }} style={{ gap: 5, borderLeftWidth: 2, borderLeftColor: token("border"), paddingLeft: 12 }}>
      <View class={hover} role="button" accessibilityLabel={open() ? "收起思考" : "查看思考"}
        style={{ ...row, gap: 6, alignSelf: "flex-start", paddingVertical: 4, borderRadius: 4 }}
        accessibilityState={{ expanded: open() }} onPress={toggle}>
        <Text style={{ fontSize: 13, color: token("secondary-foreground") }}>{p.live ? "正在思考" : "思考过程"}</Text>
        <DisclosureArrow open={open()} size={14} />
      </View>
      <If when={open()} else={
        <If when={p.live}>
          <Text style={{ color: token("muted-foreground"), fontSize: 13.5, lineHeight: 21, numberOfLines: 3 }}>
            {p.text.length > 120 ? "…" + p.text.slice(-120) : p.text}
          </Text>
        </If>
      }>
        <Reveal>
          <Scroll style={{ maxHeight: 280 }}>
            <Text style={{ color: token("secondary-foreground"), fontSize: 14, lineHeight: 22, userSelect: "text" }}>{p.text}</Text>
          </Scroll>
        </Reveal>
      </If>
    </View>
  );
}

function UsageNote(p: { value: Usage }) {
  const ratio = () => Math.round(p.value.used * 100 / p.value.size);
  const compact = (n: number) => n >= 1000 ? Math.round(n / 100) / 10 + "k" : "" + n;
  return (
    <Text style={{ fontSize: 12, color: ratio() >= 90 ? token("warning") : token("muted-foreground"), userSelect: "text" }}>
      {"上下文 " + compact(p.value.used) + " / " + compact(p.value.size) + " · " + ratio() + "%"}
    </Text>
  );
}

function MessageTools(p: { tools?: ToolEntry[]; plan?: ToolTodo[]; live?: boolean }) {
  const plan = () => p.plan ?? [];
  const completed = () => plan().filter((item) => item.status === "completed").length;
  return (
    <>
      <If when={plan().length}>
        <View style={{ gap: 9, borderRadius: 10, borderWidth: 1, borderColor: token("border"), padding: 12 }}>
          <View style={{ ...row, gap: 8 }}>
            <Icon name="list-checks" tone="primary" size={16} />
            <Text style={{ fontSize: 13.5, color: token("foreground"), flex: 1 }}>任务计划</Text>
            <Text style={{ fontSize: 12, color: token("muted-foreground") }}>{completed() + " / " + plan().length}</Text>
          </View>
          <PlanRows items={plan()} />
        </View>
      </If>
      <If when={p.tools?.length}>
        <View style={{ gap: 6 }}>
          <Each of={p.tools ?? []} key={(t) => p.live ? t.id : t}>
            {(t) => <ToolCard tool={t} live={p.live} planVisible={!!plan().length} />}
          </Each>
        </View>
      </If>
    </>
  );
}

// A virtual cell changes owners and roles many times. Keep its body and
// common actions mounted instead of disposing a subtree on every jump.
export function ChatMessage(p: { message: () => Message; live?: boolean; retry?: () => void }) {
  const projected = computed(() => planText(p.message()));
  const m = computed(() => {
    const message = p.message();
    const plan = projected();
    if (plan) return { ...message, text: plan, thought: undefined };
    if (!exchangeFor(message.turnId)) return message;
    return { ...message, text: conversationText(message), thought: undefined };
  });
  const user = () => m().role === "user";
  const plain = () => {
    const kind = exchangeFor(m().turnId)?.kind;
    return (!!kind && kind !== "return") || !!projected();
  };
  // Keep rich surfaces wide enough to measure embedded diagrams and tables.
  const block = computed(() => !user() && !plain() && rich(m().text));
  function reuse() {
    recover({ text: m().text, sources: [] });
    if (!panel()) focusDraft();
  }
  const state = () => ask() ? "等待你的确认" : live(current())?.status() || (m().text ? "正在回复" : "处理中");
  return (
    <View style={{ gap: user() ? 3 : 7, paddingBottom: user() ? 6 : 14, alignItems: user() ? "flex-end" : "stretch" }}>
      <If when={p.live}>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ fontSize: 14, color: token("secondary-foreground"), flexShrink: 1, numberOfLines: 2 }}>{state()}</Text>
          <If when={(live(current())?.startedAt ?? 0)}><Elapsed /></If>
        </View>
      </If>
      <If when={m().thought}>
        <Thought owner={p.live ? undefined : m()} text={m().thought ?? ""} live={!!p.live && !m().text && !ask()} />
      </If>
      <MessageTools live={p.live} tools={m().tools} plan={m().plan} />
      <View testID={user() ? "user-bubble" : "reply-bubble"} style={{
        display: user() || m().text ? "flex" : "none", flexDirection: "column",
        backgroundColor: user() ? token("primary") : token("user-surface"),
        paddingVertical: 9, paddingHorizontal: phone() ? 13 : 16, borderRadius: 14,
        maxWidth: user() ? phone() ? "93%" : "78%" : phone() ? "100%" : "84%",
        alignSelf: user() ? "flex-end" : block() ? "stretch" : "flex-start",
        gap: user() ? 5 : 0,
      }}>
        <Each of={m().files ?? []}>
          {(file) => (
            <View style={{ ...row, gap: 6 }}>
              <Icon name="paperclip" size={14} tone={user() ? "inverse" : "primary"} />
              <Text style={{ fontSize: 13, color: user() ? token("primary-foreground") : token("primary"), flexShrink: 1, userSelect: "text" }}>{file()}</Text>
            </View>
          )}
        </Each>
        <If when={m().failed} else={<MessageBody text={m().text} live={p.live} literal={user()} plain={plain()} />}>
          <Text style={{ ...body, color: token("destructive"), userSelect: "text" }}>{m().text}</Text>
        </If>
      </View>
      <If when={(!p.live && (!user() || m().text)) || m().usage}>
        <View style={{ ...row, gap: user() ? 0 : 6 }}>
          <IconButton accessibilityLabel={user() ? "复制消息" : "复制回复"} icon="copy" size={29} iconSize={15.5}
            style={{ display: !p.live && m().text ? "flex" : "none" }} tone="muted" onPress={() => void copy(m().text).catch(fail)} />
          <IconButton accessibilityLabel="重新编辑文字" icon="pencil" size={28} iconSize={15}
            style={{ display: user() && !exchangeFor(m().turnId) ? "flex" : "none" }} tone="muted" onPress={reuse} />
          <If when={m().failed && p.retry}>
            <Button accessibilityLabel="恢复输入" label="恢复输入" icon="rotate-ccw" tone="secondary"
              iconSize={15} textSize={13} size="sm" height={29} onPress={() => p.retry?.()} />
          </If>
          <If when={(m().usage?.size ?? 0) > 0}><UsageNote value={m().usage!} /></If>
        </View>
      </If>
    </View>
  );
}

export function LiveReply() {
  return (
    <ChatMessage live message={() => ({
      role: "assistant", turnId: live(current())?.durableId, text: live(current())?.text() ?? "", thought: live(current())?.thought(),
      tools: live(current())?.tools(), plan: live(current())?.plan(), usage: live(current())?.usage(),
    })} />
  );
}
