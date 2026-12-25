import { transition } from "../../ui/motion";
import { Text, View, computed, keymap, signal, windowSize, token } from "nsh";
import {
  allProjects,
  data,
  group,
  navigate,
  ready,
  sidebarWidth,
  toggleSide,
} from "../../state/workspace";
import { compact, page, openPage, settingsOpen, show } from "../../state/shell";
import { newProject } from "../../state/projectDraft";
import { miniMode } from "../../state/connection";
import {
  Brand,
  centered,
  hover,
  row,
} from "../../ui/controls";
import { Button, Icon, IconButton, type Glyph, type IconTone } from "../../ui/index";
import { SidebarTree } from "./SidebarTree";
import { SidebarResize } from "./SidebarResize";
import { railWidth } from "./sidebarOrder";

export { dismissSidebarDrag } from "./sidebarDrag";

export function shortcut() {
  const project = group() || data().lastProject || allProjects()[0]?.id;
  if (project && allProjects().some((entry) => entry.id === project)) navigate(project);
  else newProject();
}

function Link(p: { icon: Glyph; title: string; label: string; selected?: boolean; click: () => void }) {
  return (
    <View
      role="button"
      accessibilityLabel={p.label}
      accessibilityState={{ selected: p.selected }}
      onPress={p.click}
      class={hover}
      style={{
        ...transition(), ...row, height: compact() ? 44 : 40, gap: 10, backgroundColor: p.selected ? token("accent") : undefined, borderRadius: 9, paddingHorizontal: 11,
      }}
    >
      <Icon name={p.icon} size={18} tone={p.selected ? "primary" : "secondary"} />
      <Text style={{ color: token("foreground"), fontSize: 15, flex: 1 }}>
        {p.title}
      </Text>
    </View>
  );
}

function SearchLink() {
  const shortcutLabel = keymap.label("mod+k");
  return (
    <View role="button" accessibilityLabel="搜索会话" accessibilityHint={shortcutLabel}
      class={hover} onPress={() => show("search")} style={{
        ...row, height: compact() ? 44 : 36, gap: 10, marginHorizontal: 3, marginBottom: 6,
        paddingHorizontal: 9, borderWidth: 1, borderColor: token("border"), borderRadius: 9,
        backgroundColor: token("background"),
      }}>
      <Icon name="search" size={17} tone="muted" />
      <Text style={{ flex: 1, fontSize: 14, color: token("secondary-foreground") }}>搜索</Text>
      <If when={!compact()}>
        <Text style={{ fontSize: 12, color: token("muted-foreground") }}>{shortcutLabel}</Text>
      </If>
    </View>
  );
}

function RailButton(p: { name: string; icon: Glyph; tone?: IconTone; size?: number; selected?: boolean; click: () => void }) {
  const side = () => compact() ? 44 : 36;
  return <IconButton accessibilityLabel={p.name} icon={p.icon} tone={p.tone ?? "muted"} iconSize={p.size ?? 20}
    size={side()} selected={p.selected} tooltip={p.name} onPress={p.click} />;
}

function Footer() {
  const label = () => !ready() ? "服务未连接" : miniMode() === "managed" ? "本机托管" : miniMode() === "external" ? "外部服务" : "已连接";
  const name = computed(() => data().profile.trim() || "本地用户");
  return (
    <View style={{ ...row, paddingHorizontal: 8, paddingVertical: 7, gap: 3, borderTopWidth: 1, borderColor: token("border") }}>
      <View
        role="button"
        accessibilityLabel="个人设置"
        accessibilityState={{ selected: settingsOpen() && page() !== "connect" }}
        onPress={() => openPage("profile")}
        class={hover}
        style={{ ...transition(), ...row, height: 54, paddingHorizontal: 10, gap: 10, flex: 1, borderRadius: 10,
          backgroundColor: settingsOpen() && page() !== "connect" ? token("accent") : undefined }}
      >
        <View style={{ ...centered, width: 30, height: 30, borderRadius: 15, backgroundColor: token("avatar-surface") }}>
          <Text style={{ color: token("avatar-foreground"), fontSize: 14 }}>{Array.from(name())[0].toUpperCase()}</Text>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: 14, color: token("foreground"), numberOfLines: 1 }}>{name()}</Text>
          <Text style={{ fontSize: 12, color: token("muted-foreground"), numberOfLines: 1 }}>Mini · {label()}</Text>
        </View>
      </View>
      <RailButton name="连接设置" selected={page() === "connect"} click={() => openPage("connect")} icon="settings" size={19} tone="secondary" />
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
      <View style={{ ...row, height: 58, paddingHorizontal: 9, gap: 3 }}>
        <Button accessibilityLabel="更多" onPress={() => show("more")} height={compact() ? 44 : 40} style={{ paddingHorizontal: 7, gap: 8 }}>
          <Brand size={24} />
          <Text style={{ fontSize: 19, fontWeight: 500, color: token("foreground"), letterSpacing: -0.5 }}>Peri</Text>
          <Icon name="chevron-down" size={14} tone="muted" />
        </Button>
        <View style={{ flex: 1 }} />
        <RailButton name="收起侧栏" icon="panel-left" click={toggleSide} />
      </View>
      <View style={{ paddingHorizontal: 8 }}>
        <SearchLink />
        <Link title="新聊天" label="新建会话" icon="square-pen" click={shortcut} />
        <Link title="MCP 插件" label="MCP 插件" icon="plug" selected={page() === "mcp"} click={() => openPage("mcp")} />
      </View>
      <View style={{ height: 1, backgroundColor: token("border"), marginTop: 6, marginHorizontal: 12 }} />
      <View style={{ ...row, paddingLeft: 19, paddingRight: 10, height: 44, marginTop: 6 }}>
        <Text role="header" style={{ flex: 1, fontSize: 13, color: token("muted-foreground") }}>项目</Text>
        <RailButton name="新建项目" icon="folder-plus" size={18} click={newProject} />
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
