import { Scroll, Text, View, signal, effect, computed, token } from "nsh";
import { TextView } from "nsh/base";
import type { Message, Usage } from "../../domain";
import { browse, copy } from "../../client/system";
import { ask, recover } from "../../chat/turn";
import { fail, panel, phone } from "../../state/shell";
import { livePlan, liveStartedAt, liveThought, liveTools, liveUsage, status, streaming } from "../../state/live";
import { hover, row } from "../shared/controls";
import { Button, Icon, IconButton } from "../index";
import { PlanRows, ToolCard } from "./ToolCard";
import { focusDraft } from "./Composer";

const mono = "Menlo, ui-monospace, monospace";
const rich = (text: string) => /[\x60*_[\]#>|$~]|^(?:- |\d+[.)] )|https?:\/\//m.test(text);
const body = { fontSize: 16, lineHeight: 27 };

function MessageBody(p: { text: string; live?: boolean; literal?: boolean }) {
  const markdown = computed(() => !p.literal && rich(p.text));
  return (
    <View>
      <Text style={{ ...body, color: token("foreground"), userSelect: "text", display: markdown() ? "none" : "flex" }}>
        {markdown() ? "" : p.text}
        <If when={p.live}><Text style={{ color: token("primary") }}>▍</Text></If>
      </Text>
      <TextView
        style={{ display: markdown() ? "flex" : "none" }}
        markdown={markdown() ? p.text : ""}
        selectable
        links="report"
        onLinkPress={(e) => void browse(e.url).catch(fail)}
        codeBlockActions={[{ id: "copy", label: "复制代码" }]}
        contextMenu={[
          { id: "copy", label: "复制" },
          { id: "openLink", label: "打开链接" },
          { id: "copyLink", label: "复制链接" },
        ]}
        streamingCaret={p.live ? <Text style={{ color: token("primary") }}>▍</Text> : undefined}
        styles={{
          root: { ...body, color: token("foreground"), gap: 14 },
          paragraph: { ...body, color: token("foreground") },
          heading: { fontWeight: 600, color: token("foreground"), marginTop: 5 },
          heading1: { fontSize: 24, lineHeight: 34 },
          heading2: { fontSize: 21, lineHeight: 31 },
          heading3: { fontSize: 18, lineHeight: 28 },
          link: { color: token("link") },
          blockquote: { borderLeftColor: token("input"), paddingLeft: 14, color: token("secondary-foreground") },
          listMarker: { color: token("primary") },
          tableHeaderCell: { backgroundColor: token("muted"), color: token("foreground"), fontWeight: 550 },
          codeBlock: { borderRadius: 11, borderColor: token("border"), borderWidth: 1, backgroundColor: token("code-surface") },
          codeBlockHeader: { color: token("muted-foreground"), fontSize: 12 },
          codeBlockCode: { fontSize: 13, lineHeight: 21, fontFamily: mono },
          code: { fontSize: 13.5, backgroundColor: token("muted"), fontFamily: mono },
        }}
        renderImage={(img) => <Text style={{ fontSize: 13, color: token("muted-foreground") }}>{img.alt || "远程图片已隐藏"}</Text>}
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
  const seconds = () => Math.max(0, Math.floor((now() - liveStartedAt()) / 1000));
  const text = () => seconds() < 60
    ? seconds() + " 秒"
    : Math.floor(seconds() / 60) + " 分 " + seconds() % 60 + " 秒";
  return <Text style={{ color: token("muted-foreground"), fontSize: 12 }}>{text()}</Text>;
}

function Thought(p: { text: string; live: boolean; owner?: Message }) {
  const open = signal(false);
  // Historical cells can change owners without leaving the view.
  effect(() => {
    if (p.owner) open.set(false);
  });
  return (
    <View style={{ gap: 5, borderLeftWidth: 2, borderLeftColor: token("border"), paddingLeft: 12 }}>
      <View class={hover} role="button" accessibilityLabel={open() ? "收起思考" : "查看思考"}
        style={{ ...row, gap: 6, alignSelf: "flex-start", paddingVertical: 4, borderRadius: 4 }}
        onPress={() => open.update((v) => !v)}>
        <Text style={{ fontSize: 13, color: token("secondary-foreground") }}>{p.live ? "正在思考" : "思考过程"}</Text>
        <Icon name={open() ? "chevron-down" : "chevron-right"} tone="muted" size={14} />
      </View>
      <If when={open()} else={
        <If when={p.live}>
          <Text style={{ color: token("muted-foreground"), fontSize: 13.5, lineHeight: 21, numberOfLines: 3 }}>
            {p.text.length > 120 ? "…" + p.text.slice(-120) : p.text}
          </Text>
        </If>
      }>
        <Scroll style={{ maxHeight: 280 }}>
          <Text style={{ color: token("secondary-foreground"), fontSize: 14, lineHeight: 22, userSelect: "text" }}>{p.text}</Text>
        </Scroll>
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

// A virtual cell changes owners and roles many times. Keep its body and
// common actions mounted instead of disposing a subtree on every jump.
export function ChatMessage(p: { message: () => Message; live?: boolean; retry?: () => void }) {
  const m = () => p.message();
  const user = () => m().role === "user";
  function reuse() {
    recover({ text: m().text, sources: [] });
    if (!panel()) focusDraft();
  }
  // Lazily allocate one reusable tool slot per cell. Do not pin tools
  // from earlier messages or allocate an entire empty tool list.
  const hasSlot = signal(false);
  effect(() => { if (m().tools?.length) hasSlot.set(true); });
  const plan = () => m().plan ?? [];
  const completed = () => plan().filter((item) => item.status === "completed").length;
  const state = () => ask() ? "等待你的确认" : status() || (m().text ? "正在回复" : "处理中");
  return (
    <View style={{ gap: user() ? 4 : 10, alignItems: user() ? "flex-end" : "stretch" }}>
      <If when={p.live}>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ fontSize: 14, color: token("secondary-foreground"), flexShrink: 1, numberOfLines: 2 }}>{state()}</Text>
          <If when={liveStartedAt()}><Elapsed /></If>
        </View>
      </If>
      <If when={m().thought}>
        <Thought owner={p.live ? undefined : m()} text={m().thought ?? ""} live={!!p.live && !m().text && !ask()} />
      </If>
      <If when={plan().length}>
        <View style={{ gap: 9, borderRadius: 10, borderWidth: 1, borderColor: token("border"), padding: 12 }}>
          <View style={{ ...row, gap: 8 }}>
            <Icon name="list-checks" tone="primary" size={16} />
            <Text style={{ fontSize: 13.5, color: token("foreground"), fontWeight: 550, flex: 1 }}>任务计划</Text>
            <Text style={{ fontSize: 12, color: token("muted-foreground") }}>{completed() + " / " + plan().length}</Text>
          </View>
          <PlanRows items={plan()} />
        </View>
      </If>
      <If when={hasSlot()}>
        <View style={{ gap: 6, flexDirection: "column", display: m().tools?.length ? "flex" : "none" }}>
          <ToolCard tool={() => m().tools?.[0]} live={p.live} planVisible={!!plan().length} />
          <Each of={m().tools?.slice(1) ?? []} key={(t) => p.live ? t.id : t}>
            {(t) => <ToolCard tool={t} live={p.live} planVisible={!!plan().length} />}
          </Each>
        </View>
      </If>
      <View style={{
        display: user() || m().text ? "flex" : "none", flexDirection: "column",
        backgroundColor: user() ? token("user-surface") : "transparent",
        paddingVertical: user() ? 10 : 0, paddingHorizontal: user() ? 17 : 0,
        borderRadius: user() ? 22 : 0, maxWidth: user() ? phone() ? "93%" : "78%" : "100%",
        gap: user() ? 5 : 0,
      }}>
        <Each of={m().files ?? []}>
          {(file) => (
            <View style={{ ...row, gap: 6 }}>
              <Icon name="paperclip" size={14} tone="primary" />
              <Text style={{ fontSize: 13, color: token("primary"), flexShrink: 1, userSelect: "text" }}>{file()}</Text>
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

export function LiveReply() {
  return (
    <ChatMessage live message={() => ({
      role: "assistant", text: streaming(), thought: liveThought(),
      tools: liveTools(), plan: livePlan(), usage: liveUsage(),
    })} />
  );
}
