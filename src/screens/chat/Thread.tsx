import { List, Scroll, Text, View, cleanup, keymap, type InputRef, token } from "nsh";
import { historyWindow } from "./historyWindow";
import { activeThread, current, dotActive, navigate, project, setCurrent } from "../../state/workspace";
import { drawer, panel, phone, show } from "../../state/shell";
import { draft, edit } from "../../state/drafts";
import { thread } from "../../state/sessions";
import { ask, recover, loadHistory } from "../../chat/turn";
import { dotTemplates } from "../../chat/dot";
import { maxWidth, row, shadows } from "../../ui/controls";
import { Button, Icon, IconButton, Input } from "../../ui/index";
import { focusDraft } from "./Composer";
import { ExecutionPanel, ExecutionToggle, executionPanel } from "./ExecutionPanel";
import { Project } from "../workspace/Project";
import { ChatMessage, LiveReply } from "./ChatMessage";

let closeOverlay: (() => boolean) | undefined;
export const dismissThreadOverlay = () => closeOverlay?.() ?? false;

function Conversation(p: { view: ReturnType<typeof historyWindow>; run: ReturnType<typeof executionPanel> }) {
  const { view, run } = p;
  const { messages, following, searching, query, total, hit, marked, move, pending } = view;
  const isActive = () => !!current() && activeThread() === current();
  let findField: InputRef | undefined;
  function find() {
    if (!current() || panel() || drawer() || ask()) return;
    searching.set(true);
    findField?.focus();
  }
  function dismiss() {
    if (!searching()) return false;
    view.change("");
    searching.set(false);
    focusDraft();
    return true;
  }
  const close = () => dismiss() || run.dismiss();
  closeOverlay = close;
  cleanup(() => { if (closeOverlay === close) closeOverlay = undefined; });
  keymap.bind("mod+f", find, { when: "always" });
  function retryAction(index: number) {
    if (!view.live() || index !== messages().length - 1) return;
    const message = messages()[index];
    if (!message?.failed) return;
    const previous = messages()[index - 1];
    const input = message.retry ?? (previous?.role === "user" && previous.text &&
      (!message.turnId || previous.turnId === message.turnId) ? { text: previous.text, sources: [] } : undefined);
    if (!input) return;
    return () => {
      recover(input);
      if (!panel()) focusDraft();
    };
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={{ ...row, height: phone() ? 46 : 58, gap: 6, borderBottomWidth: 1, borderBottomColor: token("border") }}>
        <If when={project()}>
          <IconButton accessibilityLabel="返回项目" icon="folder" iconSize={21} tone="default" tooltip="返回项目"
            style={{ width: 30 }} onPress={() => navigate(project()!.id)} />
        </If>
        <If when={project() && run.docked()}>
          <Text style={{ fontSize: 14, maxWidth: 156, numberOfLines: 1, color: token("muted-foreground") }}>
            {project()?.title}
          </Text>
          <Icon name="chevron-right" tone="muted" size={14} />
        </If>
        <Text style={{ fontSize: 15, flex: 1, color: token("foreground"), fontWeight: 600, numberOfLines: 1 }}>
          {thread()?.title}
        </Text>
        <ExecutionToggle panel={run} />
        <IconButton accessibilityLabel="查找当前聊天" icon="search" iconSize={19} tone="default" tooltip="查找当前聊天"
          selected={searching()} onPress={() => searching() ? dismiss() : find()} />
        <IconButton accessibilityLabel="分享聊天" icon="upload" iconSize={19} tone="default" tooltip="分享聊天"
          onPress={() => show("share")} />
        <If when={!dotActive()}>
          <IconButton accessibilityLabel="聊天选项" icon="ellipsis" iconSize={21} tone="default" tooltip="聊天选项"
            onPress={() => show("thread")} />
        </If>
        <If when={dotActive() && !project()}>
          <IconButton accessibilityLabel="关闭 dot" icon="x" onPress={() => setCurrent("")} />
        </If>
      </View>
      <If when={searching()}>
        <View style={{ ...row, ...maxWidth, paddingLeft: 12, gap: 5, borderColor: token("border"), borderWidth: 1, borderRadius: 11, height: 42 }}>
          <Icon name="search" tone="muted" size={16} />
          <Input variant="inline" accessibilityLabel="查找聊天内容" placeholder="查找消息和工具输出" value={query()}
            ref={(ref) => { findField = ref; }} autoFocus autoCorrect={false} style={{ flex: 1 }}
            onChange={view.change}
            onSubmit={() => move(1)} submitBehavior="submit" />
          <Text style={{ color: token("muted-foreground"), fontSize: 12 }}>
            {pending() === "search" ? "查找中…" : query().trim() && !view.error() ? total() ? (hit() + 1) + " / " + total() : "无结果" : ""}
          </Text>
          <IconButton accessibilityLabel="上一个结果" icon="chevron-up" iconSize={16} disabled={!total()}
            style={{ width: 28 }} onPress={() => move(-1)} />
          <IconButton accessibilityLabel="下一个结果" icon="chevron-down" iconSize={16} disabled={!total()}
            style={{ width: 28 }} onPress={() => move(1)} />
          <IconButton accessibilityLabel="关闭查找" icon="x" iconSize={16} onPress={dismiss} />
        </View>
      </If>
      <If when={searching() && view.excerpt()}>
        <View style={{ ...maxWidth, paddingTop: 8 }}>
          <Text style={{ width: "88%", color: token("secondary-foreground"), fontSize: 14, lineHeight: 21, userSelect: "text" }}>
            {"工具预览外的匹配 · " + view.excerpt()}
          </Text>
        </View>
      </If>
      <If when={thread()?.loading}>
        <Text style={{ ...maxWidth, color: token("secondary-foreground"), fontSize: 14, paddingVertical: 10 }}>正在从 Peri 读取历史…</Text>
      </If>
      <If when={thread()?.error}>
        <View style={{ ...row, ...maxWidth, gap: 10 }}>
          <Text style={{ color: token("destructive"), fontSize: 14, flex: 1 }}>{thread()!.error}</Text>
          <Button accessibilityLabel="重试读取历史" label="重试" icon="refresh-cw" onPress={() => {
            const item = thread();
            if (item) void loadHistory(item.id, true);
          }} />
        </View>
      </If>
      <If when={view.error()}>
        <View style={{ ...row, ...maxWidth, gap: 10 }}>
          <Text style={{ color: token("destructive"), fontSize: 14, flex: 1 }}>{view.error()?.message}</Text>
          <If when={view.error()?.retry}>
            {(retry) => <Button accessibilityLabel="重试本次读取" label="重试" icon="refresh-cw" onPress={retry()} />}
          </If>
        </View>
      </If>
      <List testID="conversation" each={messages()} ref={view.attach}
        style={{ flex: 1 }} contentStyle={{ paddingTop: 20 + view.topSpace(), paddingBottom: 14, gap: 20 }}
        estimatedItemSize={124} initialScrollAtEnd
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 72 }}
        onScroll={(e) => view.scroll(e.offset.y, e.size.height, e.contentSize.height)}
        header={() => (
          <If when={view.older()}>
            <View style={{ alignItems: "center" }}>
              <Button accessibilityLabel="加载较早消息" label={pending() === "older" ? "读取中…" : "加载较早消息"}
                icon="chevron-up" disabled={!!pending()} onPress={() => view.more("older")} />
            </View>
          </If>
        )}
        footer={() => (
          <View>
            <If when={view.newer()}>
              <View style={{ alignItems: "center" }}>
                <Button accessibilityLabel="加载较新消息" label={pending() === "newer" ? "读取中…" : "加载较新消息"}
                  icon="chevron-down" disabled={!!pending()} onPress={() => view.more("newer")} />
              </View>
            </If>
            <If when={view.live() && isActive()}><View style={maxWidth}><LiveReply inPanel={run.visible()} /></View></If>
          </View>
        )}>
        {(item, index) => (
          <View ref={view.cell(item)} style={{ ...maxWidth, backgroundColor: marked() === item() ? token("marked") : token("background"), borderRadius: 10 }}>
            <If when={messages().length}>
              <ChatMessage inPanel={run.visible() && item() === run.recent()} message={item} retry={retryAction(index())} />
            </If>
          </View>
        )}
      </List>
      <If when={current() && (!following() || !view.live())}>
        <IconButton accessibilityLabel="回到底部" icon="arrow-down" iconSize={17} tone="primary" variant="outline" shape="pill"
          style={{ position: "absolute", bottom: 8, alignSelf: "center", boxShadow: shadows.floating() }} onPress={view.bottom} />
      </If>
    </View>
  );
}

export function ChatWorkspace() {
  const view = historyWindow();
  const run = executionPanel(view.messages);
  return (
    <View style={{ flex: 1, flexDirection: "row" }} onLayout={(event) => run.layout(event.bounds.size.width)}>
      {/* Keep the same composer and recycler when docking or resizing the panel. */}
      <View style={{ flex: 1, flexDirection: "column" }}>
        <View accessibilityElementsHidden={!current()}
          style={{ display: current() ? "flex" : "none", flexDirection: "column", flex: 1, paddingHorizontal: phone() ? 12 : 22 }}>
          <Conversation view={view} run={run} />
          <If when={run.visible() && !run.docked()}><ExecutionPanel panel={run} /></If>
          <If when={dotActive()}><DotTemplates /></If>
        </View>
        <Project />
      </View>
      <If when={run.visible() && run.docked()}><ExecutionPanel panel={run} /></If>
    </View>
  );
}

function DotTemplates() {
  return (
    <View style={{ ...maxWidth, paddingTop: 8 }}>
      <View style={{ ...row, gap: 6, paddingBottom: 8 }}>
        <Text style={{ fontSize: 12, color: token("muted-foreground") }}>dot 模板</Text>
        <Scroll horizontal scrollbar={false} style={{ flex: 1 }} contentStyle={{ ...row, gap: 6 }}>
          <Each of={dotTemplates} key={(t) => t}>
            {(t) => (
              <Button variant="chip" label={t()} onPress={() => {
                edit({ text: [draft().text, t()].filter(Boolean).join("\n") });
                focusDraft();
              }} />
            )}
          </Each>
        </Scroll>
      </View>
    </View>
  );
}
