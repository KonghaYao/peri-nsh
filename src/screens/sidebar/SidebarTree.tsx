import { transition } from "../../ui/motion";
import { Scroll, Text, View, computed, signal, type ViewRef, token } from "nsh";
import { openThread } from "../../chat/navigation";
import { ask } from "../../chat/turn";
import { draftStatus } from "../../state/drafts";
import { activeThread, allProjects, busy, current, data, group, navigate } from "../../state/workspace";
import { compact, page } from "../../state/shell";
import { newProject } from "../../state/projectDraft";
import { moveSidebarProject, moveSidebarThread, sidebarThreads } from "../../state/sessions";
import { hover, row } from "../../ui/controls";
import { Button, Icon, IconButton } from "../../ui/index";
import { adjacent, SidebarMenu } from "./SidebarMenu";
import { sidebarDrag } from "./sidebarDrag";
import { sidebarRows, type Insertion, type SidebarRow } from "./sidebarOrder";

const foldWidth = () => compact() ? 44 : 36;
const threadInset = () => 3 + foldWidth();

// Keep transient state out of the ordered rows and drag hit testing.
// Text edits only change the badge when a draft appears or disappears.
function SidebarStatus(p: { draftKey: string; session?: string }) {
  const pending = computed(() => draftStatus(p.draftKey));
  const running = computed(() => {
    if (!p.session || activeThread() !== p.session) return "";
    const request = ask();
    if (request?.type === "permission") return "待确认";
    if (request?.type === "question") return "待回答";
    return "生成中";
  });
  return (
    <>
      <If when={pending()}>
        <Text style={{ fontSize: 12, color: token("muted-foreground"), numberOfLines: 1 }}>{pending()}</Text>
      </If>
      <If when={running()}>
        <Text accessibilityLabel={running()} style={{
          fontSize: 12, numberOfLines: 1,
          color: running() === "生成中" ? token("link") : token("warning"),
        }}>{running()}</Text>
      </If>
    </>
  );
}

function Row(p: {
  item: SidebarRow;
  drag: ReturnType<typeof sidebarDrag>;
  move: (item: SidebarRow, to: Insertion) => void;
  fold: () => void;
}) {
  const project = () => p.item.kind === "project";
  const sortable = () => project() ? allProjects().length > 1 : (sidebarThreads().get(p.item.project)?.length ?? 0) > 1;
  const canTransfer = () => !project() && allProjects().length > 1 && !data().queued?.["t:" + p.item.id];
  const movable = computed(() => {
    if (project()) return sortable();
    if (busy() || activeThread() === p.item.id) return false;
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
            <Icon name={target() ? "folder-input" : "folder"} size={18} tone={selected() ? "default" : "secondary"} />
          </View>
        }>
          <IconButton
            accessibilityLabel={(p.item.folded ? "展开 " : "折叠 ") + p.item.title}
            icon={target() ? "folder-input" : controls() ? (p.item.folded ? "chevron-right" : "chevron-down")
              : p.item.folded ? "folder" : "folder-open"}
            iconSize={18} tone={selected() ? "default" : "secondary"}
            style={{ width: foldWidth(), height: p.item.height }}
            onPress={p.fold}
          />
        </If>
      </If>
      <View
        role="button"
        accessibilityLabel={p.item.title}
        testID={project() ? "sidebar-project" : "sidebar-session"}
        accessibilityState={{ selected: active() }}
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
        <If when={selected() && !project()}>
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: token("link") }} />
        </If>
        <Text style={{
          color: selected() || project() ? token("foreground") : token("secondary-foreground"),
          fontSize: project() || compact() ? 15 : 14,
          flex: 1, numberOfLines: 1,
        }}>
          {p.item.title}
        </Text>
        <SidebarStatus draftKey={(project() ? "p:" : "t:") + p.item.id} session={project() ? undefined : p.item.id} />
      </View>
      <If when={movable()} else={
        <If when={project()}>
          <Text style={{ fontSize: 12, marginHorizontal: 10, color: token("muted-foreground") }}>{p.item.count}</Text>
        </If>
      }>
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
          <If when={controls()} else={
            <If when={project()}>
              <Text style={{ fontSize: 12, color: token("muted-foreground") }}>{p.item.count}</Text>
            </If>
          }>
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
  const rows = computed(() => sidebarRows(allProjects(), sidebarThreads(), folded(), expanded(), compact()));
  function move(item: SidebarRow, to: Insertion) {
    if (item.kind === "project") {
      moveSidebarProject(item.id, to.before);
    } else {
      moveSidebarThread(item.id, to.project, to.before);
      if (folded().has(to.project)) folded.update((set) => toggle(set, to.project));
      if ((sidebarThreads().get(to.project)?.length ?? 0) > 6)
        expanded.update((set) => new Set(set).add(to.project));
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
        <If when={!allProjects().length}>
          <View style={{ padding: 14, borderColor: token("border"), borderWidth: 1, borderRadius: 10, gap: 8 }}>
            <Text style={{ fontSize: 13, color: token("secondary-foreground") }}>创建项目来整理会话和资料</Text>
            <Button accessibilityLabel="创建第一个项目" label="新建项目" icon="folder-plus" tone="primary" onPress={newProject} />
          </View>
        </If>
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
