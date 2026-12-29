import { transition } from "../../ui/motion";
import { Text, View, computed, keymap, signal, windowSize, token } from "nsh";
import {
  visibleProjects,
  data,
  group,
  navigate,
  ready,
  sidebarWidth,
  toggleSide,
} from "../../state/workspace";
import { compact, page, openPage, settingsOpen, show } from "../../state/shell";
import { newProject } from "../../state/projectDraft";
import { chiefId, isChief } from "../../state/sessions";
import { openChief } from "../../state/team";
import { miniMode } from "../../state/connection";
import { Brand, hover, row } from "../../ui/controls";
import { Avatar, defaultAvatar } from "../../ui/avatar";
import { Button, Icon, IconButton, type Glyph, type IconTone } from "../../ui/index";
import { SidebarTree, SidebarStatus } from "./SidebarTree";
import { SidebarResize } from "./SidebarResize";
import { railWidth } from "./sidebarOrder";

export { dismissSidebarDrag } from "./sidebarDrag";

export function shortcut() {
  const last = group() || data().lastProject;
  const project = visibleProjects().find((entry) => entry.id === last) ?? visibleProjects()[0];
  if (project) navigate(project.id);
  else if (data().projects.length) navigate(data().projects[0].id);
  else newProject();
}

function Link(p: { icon: Glyph; label: string; selected?: boolean; click: () => void }) {
  return (
    <View
      role="button"
      accessibilityLabel={p.label}
      accessibilityState={{ selected: p.selected }}
      onPress={p.click}
      class={hover}
      style={{
        ...transition(), ...row, height: compact() ? 44 : 40, gap: 9, backgroundColor: p.selected ? token("accent") : undefined, borderRadius: 9, paddingHorizontal: 11,
      }}
    >
      <Icon name={p.icon} size={17} tone={p.selected ? "primary" : "muted"} />
      <Text style={{ color: p.selected ? token("foreground") : token("secondary-foreground"), fontSize: 14, flex: 1 }}>
        {p.label}
      </Text>
    </View>
  );
}

function Chief() {
  const selected = () => page() === "chat" && isChief();
  return (
    <View
      role="button"
      testID="sidebar-chief"
      accessibilityLabel="首席执行官"
      accessibilityState={{ selected: selected() }}
      onPress={openChief}
      class={hover}
      style={{
        ...transition(), ...row, gap: 13, height: 74, marginVertical: 8, paddingHorizontal: 14, borderRadius: 16,
        backgroundColor: selected() ? token("accent-active") : token("user-surface"),
      }}
    >
      <Brand size={35} />
      <View style={{ flex: 1, gap: 5 }}>
        <Text style={{ color: token("foreground"), fontSize: 16, fontWeight: 500, numberOfLines: 1 }}>首席执行官</Text>
        <View style={{ ...row, gap: 6 }}>
          <Text style={{ color: token("muted-foreground"), fontSize: 12, flexShrink: 1, numberOfLines: 1 }}>跨项目分派任务</Text>
          <If when={chiefId()}>
            <SidebarStatus draftKey={"t:" + chiefId()} session={chiefId()} />
          </If>
        </View>
      </View>
    </View>
  );
}

function RailButton(p: { name: string; icon: Glyph; tone?: IconTone; size?: number; selected?: boolean; hint?: string; click: () => void }) {
  const side = () => compact() ? 44 : 36;
  return <IconButton accessibilityLabel={p.name} icon={p.icon} tone={p.tone ?? "muted"} iconSize={p.size ?? 20}
    size={side()} selected={p.selected} tooltip={p.hint ? p.name + " · " + p.hint : p.name} onPress={p.click} />;
}

function Footer() {
  const label = () => !ready() ? "服务未连接" : miniMode() === "managed" ? "本机托管" : miniMode() === "external" ? "外部服务" : "已连接";
  const name = computed(() => data().profile.trim() || "本地用户");
  return (
    <View style={{ paddingHorizontal: 8, paddingTop: 5, paddingBottom: 7, borderTopWidth: 1, borderColor: token("border") }}>
      <Link label="界面插件" icon="layers" click={() => show("extensions")} />
      <Link label="MCP 插件" icon="plug" selected={page() === "mcp"} click={() => openPage("mcp")} />
      <View style={{ ...row, gap: 3 }}>
        <View
          role="button"
          accessibilityLabel="个人设置"
          accessibilityState={{ selected: settingsOpen() && page() !== "connect" }}
          onPress={() => openPage("profile")}
          class={hover}
          style={{ ...transition(), ...row, height: 54, paddingHorizontal: 10, gap: 10, flex: 1, borderRadius: 10,
            backgroundColor: settingsOpen() && page() !== "connect" ? token("accent") : undefined }}
        >
          <Avatar avatar={data().avatar ?? defaultAvatar} name={name()} size={30} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontSize: 14, color: token("foreground"), numberOfLines: 1 }}>{name()}</Text>
            <Text style={{ fontSize: 12, color: token("muted-foreground"), numberOfLines: 1 }}>Mini · {label()}</Text>
          </View>
        </View>
        <RailButton name="连接设置" selected={page() === "connect"} click={() => openPage("connect")} icon="settings" size={19} tone="secondary" />
      </View>
    </View>
  );
}

export function Sidebar() {
  const preview = signal<number | undefined>(undefined);
  const width = () => compact()
    ? Math.min(324, windowSize().width - 40)
    : railWidth(preview() ?? sidebarWidth(), windowSize().width);
  return (
    <View
      role="navigation"
      testID="sidebar"
      accessibilityLabel="工作台侧栏"
      style={{ backgroundColor: token("muted"), width: width(), height: "100%", borderRightWidth: 1, borderColor: token("border") }}
    >
      <View style={{ ...row, height: 52, paddingHorizontal: 8 }}>
        <Button accessibilityLabel="更多" onPress={() => show("more")} height={compact() ? 44 : 40} style={{ paddingHorizontal: 7, gap: 6 }}>
          <Brand size={22} />
          <If when={width() >= (compact() ? 296 : 264)}>
            <Text style={{ fontSize: 17, fontWeight: 500, color: token("foreground"), letterSpacing: -0.5 }}>Peri</Text>
          </If>
          <Icon name="chevron-down" size={13} tone="muted" />
        </Button>
        <View style={{ flex: 1 }} />
        <RailButton name="搜索会话" icon="search" size={17} hint={keymap.label("mod+k")} click={() => show("search")} />
        <RailButton name="会话管理" icon="archive" size={17} selected={page() === "history" || page() === "archive"}
          click={() => openPage("history")} />
        <RailButton name="新建会话" icon="plus" hint={keymap.label("mod+shift+o")} click={shortcut} />
        <RailButton name="收起侧栏" icon="panel-left" size={17} click={toggleSide} />
      </View>
      <View style={{ paddingHorizontal: 10 }}>
        <Chief />
        <Link label="新建项目" icon="folder-plus" selected={page() === "newProject"} click={newProject} />
      </View>
      <SidebarTree />
      <Footer />
      <If when={!compact()}>
        <SidebarResize width={width()} preview={preview.set} />
      </If>
    </View>
  );
}

export function Topbar() {
  return (
    <View style={{ height: 46, ...row, paddingHorizontal: 9, gap: 7 }}>
      <RailButton name="打开侧栏" icon="panel-left" tone="secondary" click={toggleSide} />
      <Brand size={21} />
      <Text style={{ fontSize: 18, fontWeight: 500, letterSpacing: -0.4, color: token("foreground"), flex: 1 }}>Peri</Text>
      <RailButton name="MCP 插件" icon="plug" size={18} tone="secondary" selected={page() === "mcp"} click={() => openPage("mcp")} />
      <RailButton name="搜索聊天" icon="search" tone="secondary" click={() => show("search")} />
      <RailButton name="新建会话" icon="square-pen" tone="primary" click={shortcut} />
    </View>
  );
}
