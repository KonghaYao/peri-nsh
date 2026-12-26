import { running, activeSessions } from "../../state/live";
import { computed, cleanup, createAnimatedValue, effect, keymap, reduceMotion, signal, Text, token, untracked, View, type ViewRef } from "nsh";
import { observe, collapsed, current, ready, storageError } from "../../state/workspace";
import { closeDrawer, compact, drawer, openPage, page, settingsOpen, returnToWorkspace, panel, show, close, toast, clearToast } from "../../state/shell";
import { threads } from "../../state/sessions";
import { openThread } from "../../chat/navigation";
import { row, fill, maxWidth } from "../../ui/controls";
import { easeOut, entrance, expandLayout } from "../../ui/motion";
import { Button, IconButton } from "../../ui/index";
import { Sidebar, Topbar, shortcut, dismissSidebarDrag } from "../sidebar/Sidebar";
import { dismissComposerMenu } from "../chat/Composer";
import { ChatWorkspace, dismissThreadSearch } from "../chat/Thread";
import { Welcome } from "../connection/Welcome";
import { SettingsWorkspace } from "../workspace/Settings";
import { SessionsWorkspace } from "../workspace/Sessions";
import { ProjectForm } from "../workspace/ProjectSettings";
import { Mcp } from "../workspace/Mcp";
import { Dialog, dismiss } from "./Dialog";
import { autoConnect, web } from "../../client/api";
import { ask, stop, waitingFor } from "../../chat/turn";

function Drawer() {
  const mounted = signal(false);
  const progress = createAnimatedValue(0);
  const slide = progress.interpolate({ inputRange: [0, 1], outputRange: [-324, 0] });
  effect(() => {
    const open = drawer();
    if (reduceMotion()) {
      progress.set(open ? 1 : 0);
      mounted.set(open);
    } else if (open) {
      mounted.set(true);
      void progress.timing(1, { duration: 220, easing: easeOut });
    } else if (untracked(mounted)) {
      // Stop intercepting clicks at once. A re-open cancels this exit.
      void progress.timing(0, { duration: 155, easing: "easeIn" }).then(({ finished }) => {
        if (finished && !drawer()) mounted.set(false);
      });
    }
  });
  cleanup(() => {
    // Leaving the compact layout must also release the chat keyboard guard.
    // Closing an unrelated dialog here would cancel its outstanding request.
    closeDrawer();
    void progress.stop();
  });
  return (
    <If when={mounted()}>
      <View accessibilityElementsHidden={!drawer()} style={{ ...fill, pointerEvents: drawer() ? "auto" : "none" }}>
        <View style={{ ...fill, backgroundColor: token("scrim"), opacity: progress }} onPress={close} />
        <View style={{ height: "100%", alignSelf: "flex-start", transform: [{ translateX: slide }] }}>
          <Sidebar />
        </View>
      </View>
    </If>
  );
}

export function Workbench() {
  // Prefer a session needing a decision. Background controls bind to the
  // displayed owner, independently of the composer in the foreground.
  const background = computed(() => {
    const others = activeSessions().filter((id) => page() !== "chat" || id !== current());
    return others.find((id) => waitingFor(id)) ?? others[0] ?? "";
  });
  const notice = entrance("popup", () => !ask() && !panel() ? storageError() || toast() : "");
  let main: ViewRef | undefined;
  effect(() => {
    collapsed();
    if (!untracked(compact)) expandLayout(main);
  });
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
    if (page() !== "chat") return returnToWorkspace();
    if (dismissComposerMenu() || dismissThreadSearch()) return;
    if (running(current())) stop();
  }, { when: "always" });
  return (
    <View style={{ flex: 1, backgroundColor: token("background") }}>
      <If when={ready()}>
        <View accessibilityElementsHidden={compact() && drawer()} style={{ flex: 1, ...row }}>
          <If when={!compact() && !collapsed()}>
            <Sidebar />
          </If>
          <View ref={(r) => { main = r; }} style={{ flex: 1, height: "100%" }}>
            <If when={collapsed() || compact()}>
              <Topbar />
            </If>
            <If when={background()}>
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
                  label={(waitingFor(background()) || "生成中") + " · " + (threads().find((t) => t.id === background())?.title || "Peri")}
                  onPress={() => openThread(background())}
                  style={{ flex: 1 }}
                />
                <If when={running(background())}>
                  <IconButton accessibilityLabel={"停止后台生成 · " + (threads().find((t) => t.id === background())?.title || "Peri")} icon="square" iconSize={15} onPress={() => stop(background())} />
                </If>
              </View>
            </If>
            <ChatWorkspace />
            <If when={page() === "mcp"}><Mcp /></If>
            <If when={settingsOpen()}><SettingsWorkspace /></If>
            <If when={page() === "history" || page() === "archive"}><SessionsWorkspace /></If>
            <If when={page() === "newProject" || page() === "editProject"}><ProjectForm /></If>
          </View>
        </View>
        <If when={compact()}><Drawer /></If>
      </If>
      <If when={!ready()}>
        <Welcome />
      </If>
      <If when={panel() || ask()}>
        <Dialog />
      </If>
      <If when={!ask() && !panel() && ((storageError() && page() !== "storage") || toast())}>
        <View
          onPress={() => {
            if (storageError()) ready() ? openPage("storage") : show("storage");
            else clearToast();
          }}
          style={{
            ...notice,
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
