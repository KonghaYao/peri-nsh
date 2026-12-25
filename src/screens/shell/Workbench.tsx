import { untracked, View, Text, keymap, token } from "nsh";
import { observe, activeThread, collapsed, current, ready, storageError } from "../../state/workspace";
import { compact, drawer, mcpOpen, returnToWorkspace, panel, show, close, toast, clearToast } from "../../state/shell";
import { threads } from "../../state/sessions";
import { openThread } from "../../chat/navigation";
import { row, fill, maxWidth } from "../../ui/controls";
import { Button, IconButton } from "../../ui/index";
import { Sidebar, Topbar, shortcut, dismissSidebarDrag } from "../sidebar/Sidebar";
import { dismissComposerMenu } from "../chat/Composer";
import { ChatWorkspace, dismissThreadSearch } from "../chat/Thread";
import { Welcome } from "../connection/Welcome";
import { Mcp } from "../workspace/Mcp";
import { Dialog, dismiss } from "./Dialog";
import { autoConnect, web } from "../../client/api";
import { ask, stop } from "../../chat/turn";

export function Workbench() {
  untracked(() => {
    observe();
    if (web) void autoConnect();
  });
  keymap.bind(
    "mod+k",
    () => {
      if (ready() && !ask() && !panel()) show("search");
    },
    { when: "always" },
  );
  keymap.bind("mod+shift+o", () => {
    if (ready() && !ask() && !panel()) shortcut();
  }, { when: "always" });
  keymap.bind("escape", () => {
    if (dismissSidebarDrag()) return;
    if (ask() || panel() || drawer()) return dismiss();
    if (mcpOpen()) return returnToWorkspace();
    if (dismissComposerMenu() || dismissThreadSearch()) return;
    if (activeThread() && activeThread() === current()) stop();
  }, { when: "always" });
  return (
    <View style={{ flex: 1, backgroundColor: token("background") }}>
      <If when={ready()}>
        <View accessibilityElementsHidden={compact() && drawer()} style={{ flex: 1, ...row }}>
          <If when={!compact() && !collapsed()}>
            <Sidebar />
          </If>
          <View style={{ flex: 1, height: "100%" }}>
            <If when={collapsed() || compact()}>
              <Topbar />
            </If>
            <If when={activeThread() && (mcpOpen() || activeThread() !== current())}>
              <View
                style={{
                  ...row,
                  ...maxWidth,
                  backgroundColor: token("accent"),
                  paddingHorizontal: 10,
                  borderRadius: 12,
                }}
              >
                <Button
                  accessibilityLabel="返回运行中的聊天"
                  label={"生成中 · " + (threads().find((t) => t.id === activeThread())?.title || "Peri")}
                  onPress={() => openThread(activeThread())}
                  style={{ flex: 1 }}
                />
                <IconButton accessibilityLabel="停止生成" icon="square" iconSize={15} onPress={stop} />
              </View>
            </If>
            <ChatWorkspace />
            <If when={mcpOpen()}><Mcp /></If>
          </View>
        </View>
        <If when={compact() && drawer()}>
          <View style={fill}>
            <View style={{ ...fill, backgroundColor: token("scrim") }} onPress={close} />
            <Sidebar />
          </View>
        </If>
      </If>
      <If when={!ready()}>
        <Welcome />
      </If>
      <If when={panel() || ask()}>
        <Dialog />
      </If>
      <If when={!ask() && !panel() && (storageError() || toast())}>
        <View
          onPress={() => {
            if (storageError()) show("storage");
            else clearToast();
          }}
          style={{
            position: "absolute",
            zIndex: 25,
            maxWidth: "90%",
            bottom: 28,
            alignSelf: "center",
            backgroundColor: token("foreground"),
            paddingHorizontal: 18,
            paddingVertical: 12,
            borderRadius: 14,
          }}
        >
          <Text style={{ color: token("background"), fontSize: 13 }}>{storageError() || toast()}</Text>
        </View>
      </If>
    </View>
  );
}
