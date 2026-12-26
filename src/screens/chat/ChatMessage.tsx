import { DisclosureArrow, expandLayout, Reveal } from "../../ui/motion";
import { Scroll, Text, View, type ViewRef, signal, effect, computed, token } from "nsh";
import type { Message, ToolTodo, Usage } from "../../domain";
import { browse, copy } from "../../client/system";
import { ask, recover } from "../../chat/turn";
import { fail, panel, phone } from "../../state/shell";
import { live } from "../../state/live";
import { current } from "../../state/workspace";
import { row } from "../../ui/controls";
import { Button, Icon, IconButton, RichText } from "../../ui/index";
import { reading } from "../../ui/rich-text";
import { PlanRows, ToolCard } from "./ToolCard";
import { focusDraft } from "./Composer";
import { hasActivity, type ActivityState } from "./activity";

const rich = (text: string) => /[\x60*_[\]#>|$~]|^(?:- |root\s*=\s*Stack\s*\(|\d+[.)] )|https?:\/\//m.test(text);
const body = { fontSize: 16, lineHeight: 27 };

function MessageBody(p: { text: string; live?: boolean; literal?: boolean }) {
  const markdown = computed(() => !p.literal && rich(p.text));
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

function UsageNote(p: { value: Usage }) {
  const ratio = () => Math.round(p.value.used * 100 / p.value.size);
  const compact = (n: number) => n >= 1000 ? Math.round(n / 100) / 10 + "k" : "" + n;
  return (
    <Text style={{ fontSize: 12, color: ratio() >= 90 ? token("warning") : token("muted-foreground"), userSelect: "text" }}>
      {"上下文 " + compact(p.value.used) + " / " + compact(p.value.size) + " · " + ratio() + "%"}
    </Text>
  );
}

function planDone(items: readonly ToolTodo[]) {
  return items.filter((item) => item.status === "completed").length;
}

// These two live labels only restate what the activity summary already says.
function genericStatus(text: string) {
  return text === "正在思考…" || text === "正在调用工具…";
}

function independentStatus() {
  const text = live(current())?.status() ?? "";
  return !!text && !genericStatus(text);
}

// Thought, plan and tool calls share one collapsed activity row. Streaming
// updates keep the row collapsed unless the user opens it; only that manual
// action may schedule a layout transition.
function Activity(p: {
  message: () => Message;
  live: boolean;
  open: () => boolean;
  toggle: () => void;
}) {
  const msg = p.message;
  const thought = () => msg().thought ?? "";
  const tools = computed(() => {
    const seen = new Set<string>();
    return (msg().tools ?? []).filter((tool) => {
      if (seen.has(tool.id)) return false;
      seen.add(tool.id);
      return true;
    });
  });
  const plan = () => msg().plan ?? [];
  const toolCount = () => tools().length;
  const failed = () => tools().filter((tool) => tool.isError || tool.status === "failed").length;
  const cancelled = () => tools().filter((tool) => tool.status === "cancelled").length;
  const unfinished = () => tools().some((tool) => tool.status === "pending" || tool.status === "in_progress");
  const planLabel = () => {
    const items = plan();
    return items.length ? "计划 " + planDone(items) + "/" + items.length : "";
  };
  const summary = () => {
    const hasThought = !!thought();
    const count = toolCount();
    const base = hasThought && count ? "思考与 " + count + " 次工具调用"
      : hasThought ? (p.live ? "正在思考" : "思考过程")
      : count ? count + " 次工具调用" : "";
    const planText = planLabel();
    if (base && planText) return base + " · " + planText;
    return base || planText;
  };
  const thinkingOnly = () => !!thought() && !toolCount() && !msg().text;
  const statusLabel = () => {
    if (failed()) return failed() + " 次失败";
    if (cancelled()) return cancelled() + " 次已取消";
    if (p.live) return ask() ? "等待你的确认" : independentStatus() || thinkingOnly() ? "" : "运行中";
    if (unfinished()) return "未完成";
    return "已完成";
  };
  const label = () => {
    const head = (p.open() ? "收起" : "展开") + summary();
    const status = statusLabel();
    return status && status !== summary() ? head + "，" + status : head;
  };
  let card: ViewRef | undefined;
  function toggle() {
    expandLayout(card);
    p.toggle();
  }
  return (
    <View ref={(r) => { card = r; }} style={{ gap: 7 }}>
      <Button
        testID="activity-summary"
        variant="ghost"
        accessibilityLabel={label()}
        expanded={p.open()}
        onPress={toggle}
        height={30}
        paddingX={4}
        style={{ ...row, width: "100%", minWidth: 0, justifyContent: "flex-start", gap: 6, borderRadius: 6 }}
      >
        <DisclosureArrow open={p.open()} size={14} />
        <Text style={{ fontSize: 13, color: token("secondary-foreground"), flex: 1, minWidth: 0, numberOfLines: 1 }}>
          {summary()}
        </Text>
        <If when={failed()}>
          <Icon name="x" tone="danger" size={12} />
          <Text style={{ fontSize: 12, color: token("destructive"), numberOfLines: 1 }}>{failed() + " 次失败"}</Text>
        </If>
        <If when={!failed() && cancelled()}>
          <Text style={{ fontSize: 12, color: token("muted-foreground"), numberOfLines: 1 }}>{cancelled() + " 次已取消"}</Text>
        </If>
        <If when={!failed() && !cancelled() && p.live && !ask() && statusLabel()}>
          <Text style={{ fontSize: 12, color: token("muted-foreground"), numberOfLines: 1 }}>{statusLabel()}</Text>
        </If>
        <If when={!failed() && !cancelled() && !p.live && unfinished()}>
          <Text style={{ fontSize: 12, color: token("warning"), numberOfLines: 1 }}>未完成</Text>
        </If>
        <If when={!failed() && !cancelled() && !p.live && !unfinished()}>
          <Icon name="check" tone="muted" size={13} />
        </If>
        <If when={p.live && !ask() && !independentStatus() && (live(current())?.startedAt ?? 0)}><Elapsed /></If>
      </Button>
      <If when={p.open()}>
        <Reveal gap={7}>
          <If when={thought()}>
            <View style={{ gap: 5, borderLeftWidth: 2, borderLeftColor: token("border"), paddingLeft: 12 }}>
              <Scroll style={{ maxHeight: 280 }}>
                <Text style={{ color: token("secondary-foreground"), fontSize: 14, lineHeight: 22, userSelect: "text" }}>
                  {thought()}
                </Text>
              </Scroll>
            </View>
          </If>
          <If when={plan().length}>
            <View style={{ gap: 9, borderRadius: 10, borderWidth: 1, borderColor: token("border"), padding: 12 }}>
              <View style={{ ...row, gap: 8 }}>
                <Icon name="list-checks" tone="primary" size={16} />
                <Text style={{ fontSize: 13.5, color: token("foreground"), flex: 1 }}>任务计划</Text>
                <Text style={{ fontSize: 12, color: token("muted-foreground") }}>{planDone(plan()) + " / " + plan().length}</Text>
              </View>
              <PlanRows items={plan()} />
            </View>
          </If>
          <If when={tools().length}>
            <View style={{ gap: 6 }}>
              <Each of={tools()} key={(tool) => tool.id}>
                {(tool) => <ToolCard tool={tool} live={p.live} planVisible={!!plan().length} />}
              </Each>
            </View>
          </If>
        </Reveal>
      </If>
    </View>
  );
}

// A virtual cell changes owners and roles many times. Keep its body and
// common actions mounted instead of disposing a subtree on every jump.
export function ChatMessage(p: {
  message: () => Message;
  live?: boolean;
  retry?: () => void;
  activity: ActivityState;
}) {
  const m = computed(() => p.message());
  const user = () => m().role === "user";
  // Keep rich surfaces wide enough to measure embedded diagrams and tables.
  const block = computed(() => !user() && rich(m().text));
  const activity = () => !user() && hasActivity(m());
  const open = () => activity() && p.activity.expanded(m());
  function reuse() {
    recover({ text: m().text, sources: [] });
    if (!panel()) focusDraft();
  }
  const state = () => ask() ? "等待你的确认" : live(current())?.status() || (m().text ? "正在回复" : "处理中");
  return (
    <View style={{ gap: user() ? 3 : 7, paddingBottom: user() ? 6 : 14, alignItems: user() ? "flex-end" : "stretch" }}>
      <If when={!!p.live && (!!ask() || !activity() || independentStatus())}>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ fontSize: 14, color: token("secondary-foreground"), flexShrink: 1, numberOfLines: 2 }}>{state()}</Text>
          <If when={(live(current())?.startedAt ?? 0)}><Elapsed /></If>
        </View>
      </If>
      <If when={activity()}>
        <Activity message={m} live={!!p.live} open={open} toggle={() => p.activity.toggle(m())} />
      </If>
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
        <If when={m().failed} else={<MessageBody text={m().text} live={p.live} literal={user()} />}>
          <Text style={{ ...body, color: token("destructive"), userSelect: "text" }}>{m().text}</Text>
        </If>
      </View>
      <If when={(!p.live && (!user() || m().text)) || m().usage}>
        <View style={{ ...row, gap: user() ? 0 : 6 }}>
          <IconButton accessibilityLabel={user() ? "复制消息" : "复制回复"} icon="copy" size={29} iconSize={15.5}
            style={{ display: !p.live && m().text ? "flex" : "none" }} tone="muted" onPress={() => void copy(m().text).catch(fail)} />
          <IconButton accessibilityLabel="重新编辑文字" icon="pencil" size={28} iconSize={15}
            style={{ display: user() ? "flex" : "none" }} tone="muted" onPress={reuse} />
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

export function LiveReply(p: { activity: ActivityState }) {
  return (
    <ChatMessage live activity={p.activity} message={() => ({
      role: "assistant", turnId: live(current())?.durableId, text: live(current())?.text() ?? "", thought: live(current())?.thought(),
      tools: live(current())?.tools(), plan: live(current())?.plan(), usage: live(current())?.usage(),
    })} />
  );
}
