import { ExtensionShortcut } from "../../extensions/Slots";
import { running } from "../../state/live";
import { exchangeFor } from "../../state/dispatch";
import { List, Text, View, cleanup, keymap, type InputRef, token } from "nsh";
import { historyWindow } from "./historyWindow";
import { current, group, histories, navigate, project } from "../../state/workspace";
import { compact, chatCovered, page, phone, show } from "../../state/shell";
import { thread } from "../../state/sessions";
import { taskSource, isChief } from "../../state/team";
import { ask, recover, loadHistory } from "../../chat/turn";
import { entrance } from "../../ui/motion";
import { Brand, fill, conversationWidth, row, shadows } from "../../ui/controls";
import { Illustration } from "../../ui/illustration";
import { Button, Icon, IconButton, Input } from "../../ui/index";
import { focusDraft } from "./Composer";
import { Project } from "../workspace/Project";
import { ChatMessage, LiveReply } from "./ChatMessage";
import { QuestTasks } from "./TaskChain";
import { QuestHeader, questWindow } from "./Quest";

let closeSearch: (() => boolean) | undefined;
export const dismissThreadSearch = () => closeSearch?.() ?? false;

function Conversation() {
  const view = historyWindow();
  const { messages, following, searching, query, total, hit, marked, move, pending } = view;
  const quests = questWindow(messages, marked);
  const last = () => messages().at(-1);
  const isActive = () => !!current() && running(current());
  // An empty viewport while fetching history or restoring a turn is transient.
  const empty = () => !!current() && !messages().length && histories()[current()]?.loaded &&
    !isActive() && !searching() && !pending() && view.live() && !view.error() && !view.older() && !view.newer();
  let findField: InputRef | undefined;
  function find() {
    if (!current() || chatCovered() || ask()) return;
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
  closeSearch = dismiss;
  cleanup(() => { if (closeSearch === dismiss) closeSearch = undefined; });
  keymap.bind("mod+f", find, { when: "always" });
  function retryAction(index: number) {
    if (!view.live() || index !== messages().length - 1) return;
    const message = messages()[index];
    if (!message?.failed || taskSource(message) || exchangeFor(message.turnId)) return;
    const previous = messages()[index - 1];
    const input = message.retry ?? (previous?.role === "user" && previous.text &&
      (!message.turnId || previous.turnId === message.turnId) ? { text: previous.text, sources: [] } : undefined);
    if (!input) return;
    return () => {
      recover(input);
      if (!chatCovered()) focusDraft();
    };
  }

  return (
    <View style={{ flex: 1 }}>
      <View style={{ ...row, height: phone() ? 46 : 58, gap: 5 }}>
        <View style={{ ...row, flex: 1, minWidth: project() ? 30 : 0, gap: 5 }}>
          <If when={project()}>
            <IconButton accessibilityLabel="返回项目" icon="folder" iconSize={19} tone="secondary" tooltip="返回项目"
              style={{ width: 30 }} onPress={() => navigate(project()!.id)} />
            <If when={!compact()}>
              <Text style={{ fontSize: 14, flexShrink: 1, numberOfLines: 1, color: token("muted-foreground") }}>
                {project()?.title}
              </Text>
            </If>
          </If>
        </View>
        <View testID="conversation-title" style={{ ...row, flexShrink: 1, maxWidth: phone() ? "48%" : "46%", gap: 7,
          backgroundColor: token("background"), borderRadius: 20, paddingHorizontal: phone() ? 10 : 14, height: phone() ? 33 : 37,
          borderWidth: 1, borderColor: token("border"), boxShadow: shadows.floating() }}>
          <If when={isChief()}><Brand size={19} /></If>
          <Text style={{ fontSize: phone() ? 14 : 15, flexShrink: 1, color: token("foreground"), numberOfLines: 1 }}>
            {thread()?.title}
          </Text>
        </View>
        <View style={{ ...row, flex: 1, minWidth: isChief() ? 72 : 108, justifyContent: "flex-end" }}>
          <ExtensionShortcut />
          <IconButton accessibilityLabel="查找当前聊天" icon="search" iconSize={19} tone="default" tooltip="查找当前聊天"
            selected={searching()} onPress={() => searching() ? dismiss() : find()} />
          <IconButton accessibilityLabel="分享聊天" icon="upload" iconSize={19} tone="default" tooltip="分享聊天"
            onPress={() => show("share")} />
          <If when={!isChief()}>
            <IconButton accessibilityLabel="聊天选项" icon="ellipsis" iconSize={21} tone="default" tooltip="聊天选项"
              onPress={() => show("thread")} />
          </If>
        </View>
      </View>
      <If when={searching()}>
        <View style={{ ...row, ...conversationWidth, paddingLeft: 12, gap: 5, borderColor: token("border"), borderWidth: 1, borderRadius: 11, height: 42 }}>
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
        <View style={{ ...conversationWidth, paddingTop: 8 }}>
          <Text style={{ width: "88%", color: token("secondary-foreground"), fontSize: 14, lineHeight: 21, userSelect: "text" }}>
            {"工具预览外的匹配 · " + view.excerpt()}
          </Text>
        </View>
      </If>
      <If when={thread()?.loading}>
        <Text style={{ ...conversationWidth, color: token("secondary-foreground"), fontSize: 14, paddingVertical: 10 }}>正在从 Peri 读取历史…</Text>
      </If>
      <If when={thread()?.error}>
        <View style={{ ...row, ...conversationWidth, gap: 10 }}>
          <Text style={{ color: token("destructive"), fontSize: 14, flex: 1 }}>{thread()!.error}</Text>
          <Button accessibilityLabel="重试读取历史" label="重试" icon="refresh-cw" onPress={() => {
            const item = thread();
            if (item) void loadHistory(item.id, true);
          }} />
        </View>
      </If>
      <If when={view.error()}>
        <View style={{ ...row, ...conversationWidth, gap: 10 }}>
          <Text style={{ color: token("destructive"), fontSize: 14, flex: 1 }}>{view.error()?.message}</Text>
          <If when={view.error()?.retry}>
            {(retry) => <Button accessibilityLabel="重试本次读取" label="重试" icon="refresh-cw" onPress={retry()} />}
          </If>
        </View>
      </If>
      <If when={empty()}>
        <View style={{ ...fill, top: phone() ? 46 : 58, alignItems: "center", justifyContent: "center",
          gap: 12, overflow: "hidden", pointerEvents: "none" }}>
          <Illustration scene="birds" width={phone() ? 136 : 176} />
          <Text style={{ fontSize: 14, lineHeight: 22, color: token("muted-foreground") }}>
            {isChief() ? "说说你的目标，再从 Quest 分派任务。" : "发送第一条消息，开始对话。"}
          </Text>
        </View>
      </If>
      <List testID="conversation" each={messages()} ref={view.attach}
        style={{ flex: 1 }} contentStyle={{ paddingTop: 12 + view.topSpace(), paddingBottom: 6 }}
        estimatedItemSize={140} initialScrollAtEnd
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 72 }}
        onScroll={(e) => {
          if (page() === "chat" && e.size.height > 0) view.scroll(e.offset.y, e.size.height, e.contentSize.height);
        }}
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
            <If when={view.live() && isActive() && !quests.folded(last())}>
              <View style={conversationWidth}><LiveReply /></View>
            </If>
          </View>
        )}>
        {(item, index) => (
          <View ref={view.cell(item)} style={{ ...conversationWidth, backgroundColor: marked() === item() ? token("marked") : token("background"), borderRadius: 10 }}>
            <If when={item()?.role === "user"}>
              <QuestHeader input={item()} reply={quests.reply(item())}
                active={isActive() && view.live() && last() === item()}
                folded={quests.folded(item())} toggle={() => quests.toggle(item())} />
            </If>
            <If when={messages().length && !quests.folded(item())}>
              <ChatMessage message={item} retry={retryAction(index())} />
              <If when={item()?.role === "assistant" && !!quests.input(item())?.turnId}>
                <QuestTasks input={quests.input(item())!} reply={item()} />
              </If>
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
  const motion = entrance("tab", () => page() === "chat" ? current() || group() || "home" : "");
  // Keep the history window, editor and current draft mounted while another page is visible.
  return (
    <View accessibilityElementsHidden={page() !== "chat"} style={{ ...motion, flex: 1, display: page() !== "chat" ? "none" : "flex", flexDirection: "column" }}>
      <View accessibilityElementsHidden={!current()}
        style={{ display: current() ? "flex" : "none", flex: 1, paddingHorizontal: phone() ? 12 : 22 }}>
        <Conversation />
      </View>
      <Project />
    </View>
  );
}
