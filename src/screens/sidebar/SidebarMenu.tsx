import { entrance } from "../../ui/motion";
import { Overlay, Scroll, Text, View, windowSize, type ViewRef, token } from "nsh";
import { BaseButton } from "../../ui/base";
import { visibleProjects } from "../../state/workspace";
import { sidebarThreads } from "../../state/sessions";
import { hover, row, shadows } from "../../ui/controls";
import { Icon, type Glyph } from "../../ui/index";
import type { Insertion, SidebarRow } from "./sidebarOrder";

export function adjacent(item: SidebarRow, direction: -1 | 1): Insertion | undefined {
  const siblings = item.kind === "project" ? visibleProjects() : sidebarThreads().get(item.project) ?? [];
  const i = siblings.findIndex((s) => s.id === item.id);
  if (i < 0 || !siblings[i + direction]) return;
  return { project: item.project, before: siblings[direction < 0 ? i - 1 : i + 2]?.id };
}

function MenuRow(p: { title: string; icon: Glyph; onPress: () => void }) {
  return (
    <BaseButton
      role="menuitem"
      accessibilityLabel={p.title}
      onPress={p.onPress}
      class={hover}
      style={{ ...row, borderRadius: 7, height: 38, gap: 9, paddingHorizontal: 9 }}
    >
      <Icon name={p.icon} size={15} tone="secondary" />
      <Text style={{ fontSize: 14, flex: 1, numberOfLines: 1, color: token("foreground") }}>{p.title}</Text>
    </BaseButton>
  );
}

export function SidebarMenu(p: {
  item: SidebarRow;
  canTransfer: boolean;
  anchor: ViewRef;
  close: () => void;
  move: (target: Insertion) => void;
}) {
  const motion = entrance("popup");
  return (
    <Overlay
      anchor={p.anchor}
      placement="bottom"
      align="end"
      offset={3}
      margin={10}
      onPressOutside={p.close}
      onCancel={p.close}
      role="menu"
      accessibilityLabel={"移动 " + p.item.title}
      style={{
        ...motion, width: 206, padding: 5, borderRadius: 12, borderWidth: 1, borderColor: token("border"),
        backgroundColor: token("popover"), boxShadow: shadows.menu(),
      }}
    >
      <If when={adjacent(p.item, -1)}>
        {(to) => <MenuRow title="上移" icon="arrow-up" onPress={() => p.move(to())} />}
      </If>
      <If when={adjacent(p.item, 1)}>
        {(to) => <MenuRow title="下移" icon="arrow-down" onPress={() => p.move(to())} />}
      </If>
      <If when={p.canTransfer}>
        <View style={{ marginHorizontal: 8, marginTop: 5, paddingTop: 10, borderTopWidth: 1, borderColor: token("border") }}>
          <Text style={{ color: token("muted-foreground"), fontSize: 12, marginBottom: 4 }}>移到项目</Text>
        </View>
        <Scroll style={{ maxHeight: Math.min(204, windowSize().height * 0.34) }}>
          <Each of={visibleProjects().filter((project) => project.id !== p.item.project)} key={(v) => v.id}>
            {(v) => (
              <MenuRow
                title={v().title}
                icon="folder-input"
                onPress={() => p.move({ project: v().id })}
              />
            )}
          </Each>
        </Scroll>
      </If>
    </Overlay>
  );
}
