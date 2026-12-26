import { transition } from "../../ui/motion";
import { Scroll, Text, View, computed, effect, signal, untracked, type ViewRef, token } from "nsh";
import { openThread } from "../../chat/navigation";
import { waitingFor } from "../../chat/turn";
import { dateLabel } from "../../domain";
import { running } from "../../state/live";
import { draftStatus } from "../../state/drafts";
import { visibleProjects, busy, current, data, group, navigate } from "../../state/workspace";
import { compact, page } from "../../state/shell";
import { moveSidebarProject, moveSidebarThread, sidebarThreads } from "../../state/sessions";
import { hover, row } from "../../ui/controls";
import { Icon, IconButton } from "../../ui/index";
import { adjacent, SidebarMenu } from "./SidebarMenu";
import { sidebarDrag } from "./sidebarDrag";
import { sidebarRows, threadLimit, type Insertion, type SidebarRow } from "./sidebarOrder";

const foldWidth = () => compact() ? 44 : 30;
const threadInset = () => foldWidth() - 10;

// Keep transient state out of the ordered rows and drag hit testing.
// Text edits only change the badge when a draft appears or disappears.
function SidebarStatus(p: { draftKey: string; session?: string }) {
  const pending = computed(() => draftStatus(p.draftKey));
  const badge = computed(() => {
    if (!p.session || !running(p.session)) return "";
    return waitingFor(p.session) || "生成中";
  });
  return (
    <>
      <If when={pending()}>
        <Text style={{ fontSize: 12, color: token("muted-foreground"), numberOfLines: 1 }}>{pending()}</Text>
      </If>
      <If when={badge()}>
        <Text accessibilityLabel={badge()} style={{
          fontSize: 12, numberOfLines: 1,
          color: waitingFor(p.session ?? "") ? token("warning") : token("link"),
        }}>{badge()}</Text>
      </If>
    </>
  );
}

function ThreadRow(p: { item: SidebarRow }) {
  const active = () => running(p.item.id);
  const subtitle = computed(() => p.item.updated ? dateLabel(p.item.updated) : "");
  return (
    <View style={{ flex: 1, gap: 3 }}>
      <View style={{ ...row, gap: 6 }}>
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: active() ? token("link") : token("accent-focus") }} />
        <Text style={{ color: token("foreground"), fontSize: 15, lineHeight: 21, numberOfLines: 1, flexShrink: 1 }}>
          {p.item.title}
        </Text>
        <SidebarStatus draftKey={"t:" + p.item.id} session={p.item.id} />
      </View>
      <If when={subtitle()}>
        <View style={{ ...row, gap: 5 }}>
          <Text style={{ flex: 1, color: token("muted-foreground"),
            fontSize: 13, lineHeight: 18, numberOfLines: 1 }}>
            {subtitle()}
          </Text>
        </View>
      </If>
    </View>
  );
}

function Row(p: {
  item: SidebarRow;
  drag: ReturnType<typeof sidebarDrag>;
  move: (item: SidebarRow, to: Insertion) => void;
  fold: () => void;
}) {
  const project = () => p.item.kind === "project";
  const sortable = () => project() ? visibleProjects().length > 1 : (sidebarThreads().get(p.item.project)?.length ?? 0) > 1;
  const canTransfer = () => !project() && visibleProjects().length > 1 && !data().queued?.["t:" + p.item.id];
  const movable = computed(() => {
    if (project()) return sortable();
    if (busy() || running(p.item.id)) return false;
    return sortable() || canTransfer();
  });
  const draggable = () => movable() && !compact();
  const active = () => page() === "chat" && (project() ? group() === p.item.id && !current() : current() === p.item.id);
  const menu = signal(false);
  const over = signal(false);
  const focus = signal(false);
  let anchor!: ViewRef;
  const target = () => project() && p.drag.target()?.project === p.item.id && p.drag.target()?.line === undefined;
  const selected = () => target() || active();
  const dragging = () => p.drag.source()?.key === p.item.key;
  const controls = () => over() || focus() || compact() || menu();
  const move = (to: Insertion) => {
    menu.set(false);
    p.move(p.item, to);
  };
  const open = () => {
    if (project()) {
      if (p.item.folded) p.fold();
      navigate(p.item.id);
    } else void openThread(p.item.id);
  };
  return (
    <View
      onMouseEnter={() => over.set(true)}
      onMouseLeave={() => over.set(false)}
      onContextMenu={movable() ? () => menu.set(true) : undefined}
      style={{
        ...transition(), ...row, height: p.item.height, paddingLeft: project() ? 3 : threadInset(), paddingRight: 3,
        borderRadius: 9, opacity: dragging() ? 0.48 : 1,
        backgroundColor: target() ? token("border") : active() || over() ? token("accent") : undefined,
      }}
    >
      <If when={project()}>
        <If when={p.item.count} else={
          <View style={{ ...row, justifyContent: "center", width: foldWidth() }}>
            <Icon name={target() ? "folder-input" : "folder"} size={15} tone={selected() ? "default" : "muted"} />
          </View>
        }>
          <IconButton
            accessibilityLabel={(p.item.folded ? "展开 " : "折叠 ") + p.item.title}
            icon={target() ? "folder-input" : p.item.folded ? "chevron-right" : "chevron-down"}
            iconSize={15} tone={selected() ? "default" : "muted"}
            style={{ width: foldWidth(), height: p.item.height }}
            onPress={p.fold}
          />
        </If>
      </If>
      <View
        role="button"
        accessibilityLabel={p.item.title}
        testID={project() ? "sidebar-project" : "sidebar-session"}
        accessibilityState={{ selected: active(), expanded: p.item.count ? !p.item.folded : undefined }}
        accessibilityHint={draggable() ? sortable() ? "拖动排序，或按 Alt 加上下方向键移动" : "拖动到其他项目" : undefined}
        focusVisibleStyle={{ backgroundColor: token("border") }}
        style={{ ...row, height: "100%", flex: 1, gap: 7, borderRadius: 6, cursor: dragging() ? "grabbing" : draggable() ? "grab" : "pointer" }}
        onPress={open}
        onFocus={() => focus.set(true)}
        onBlur={() => focus.set(false)}
        onKeyDown={(e) => {
          if (!e.modifiers.alt || (e.key !== "ArrowUp" && e.key !== "ArrowDown") || !movable()) return;
          const to = adjacent(p.item, e.key === "ArrowUp" ? -1 : 1);
          if (to) move(to);
        }}
        pan={draggable() ? p.drag.pan : undefined}
        onPanStart={(e) => p.drag.start(p.item, e)}
        onTouchMove={(e) => p.drag.track(e.pageX, e.pageY)}
        onPanEnd={p.drag.end}
      >
        <If when={project()}>
          <Text style={{
            color: selected() ? token("foreground") : token("secondary-foreground"),
            fontSize: 14, flexShrink: 1, numberOfLines: 1,
          }}>
            {p.item.title}
          </Text>
          <Text style={{ fontSize: 12, color: token("muted-foreground") }}>{p.item.count}</Text>
          <SidebarStatus draftKey={"p:" + p.item.id} />
        </If>
        <If when={!project()}>
          <ThreadRow item={p.item} />
        </If>
      </View>
      <If when={movable()}>
        <View
          ref={(v) => { anchor = v; }}
          role="button"
          accessibilityLabel={"整理 " + p.item.title}
          onPress={() => menu.update((v) => !v)}
          onFocus={() => focus.set(true)}
          onBlur={() => focus.set(false)}
          class={hover}
          style={{ ...row, justifyContent: "center", width: compact() ? 44 : 30, height: compact() ? 44 : 30, borderRadius: 8 }}
        >
          <If when={controls()}>
            <Icon name="ellipsis" size={16} tone="secondary" />
          </If>
        </View>
        <If when={menu()}>
          <SidebarMenu item={p.item} canTransfer={canTransfer()} anchor={anchor} close={() => menu.set(false)} move={move} />
        </If>
      </If>
    </View>
  );
}

function toggle(set: Set<string>, id: string) {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function SidebarTree() {
  const folded = signal(new Set<string>());
  const expanded = signal(new Set<string>());
  const rows = computed(() => sidebarRows(visibleProjects(), sidebarThreads(), folded(), expanded(), compact()));
  function reveal(project: string, id: string) {
    if (folded().has(project)) folded.update((set) => toggle(set, project));
    const index = sidebarThreads().get(project)?.findIndex((t) => t.id === id) ?? -1;
    if (index >= threadLimit && !expanded().has(project)) expanded.update((set) => new Set(set).add(project));
  }
  // Reveal the selected conversation even when the group was folded.
  effect(() => {
    const id = current();
    if (id) untracked(() => {
      if (group()) reveal(group(), id);
    });
  });
  function move(item: SidebarRow, to: Insertion) {
    if (item.kind === "project") {
      moveSidebarProject(item.id, to.before);
    } else {
      moveSidebarThread(item.id, to.project, to.before);
      if (data().sessions[item.id]?.project === to.project) reveal(to.project, item.id);
    }
  }
  const drag = sidebarDrag(rows, move);
  return (
    <Scroll
      ref={drag.ref}
      role="list"
      accessibilityLabel="项目和会话"
      style={{ flex: 1 }}
      contentStyle={{ paddingHorizontal: 8, paddingBottom: 14 }}
      onLayout={(e) => drag.layout(e.bounds)}
      onScroll={drag.scrolled}
    >
      <View>
        <Each of={rows()} key={(entry) => entry.key}>
          {(entry) => (
            <If when={entry().kind !== "more"} else={
              <View
                role="button"
                accessibilityLabel={entry().title}
                onPress={() => expanded.update((set) => toggle(set, entry().project))}
                style={{ ...row, height: entry().height, paddingLeft: threadInset(), borderRadius: 9 }}
                class={hover}
              >
                <Text style={{ fontSize: 14, color: token("muted-foreground") }}>{entry().title}</Text>
              </View>
            }>
              <Row
                item={entry()} drag={drag} move={move}
                fold={() => folded.update((set) => toggle(set, entry().project))}
              />
            </If>
          )}
        </Each>
        <If when={drag.target()?.line !== undefined}>
          <View
            accessibilityLabel="插入位置"
            testID="sidebar-insertion"
            style={{
              position: "absolute", pointerEvents: "none", left: drag.source()?.kind === "thread" ? threadInset() : 0,
              right: 3, top: Math.max(0, (drag.target()?.line ?? 0) - 1), height: 2,
              borderRadius: 1, backgroundColor: token("primary"),
            }}
          />
        </If>
      </View>
    </Scroll>
  );
}
