import { cleanup, computed, effect, keymap, Scroll, signal, Text, token, View, windowSize, type ScrollRef, type ViewRef } from "nsh";
import { preview } from "../../domain";
import { visibleProjects, data, epoch, histories, navigate } from "../../state/workspace";
import { panel, openPage, phone, show, setSourceId } from "../../state/shell";
import { newProject } from "../../state/projectDraft";
import { ask } from "../../chat/turn";
import { shortcut } from "../sidebar/Sidebar";
import { recents, threads } from "../../state/sessions";
import { openThread } from "../../chat/navigation";
import { searchBodies, type SearchFailure } from "../../chat/transcript";
import { Explain, Section } from "../../ui/form";
import { hover, row } from "../../ui/controls";
import { Empty, Icon, Input, type Glyph } from "../../ui/index";

type Result = {
  id: string;
  section: string;
  icon: Glyph;
  label: string;
  detail?: string;
  project?: string;
  run: () => void;
};

const actions: Result[] = [
  { id: "new", section: "操作", icon: "square-pen", label: "新建聊天", run: shortcut },
  { id: "project", section: "操作", icon: "folder-plus", label: "新建项目", run: newProject },
  { id: "mcp", section: "操作", icon: "plug", label: "MCP 插件", run: () => openPage("mcp") },
  { id: "profile", section: "操作", icon: "settings", label: "个人设置", run: () => openPage("profile") },
];

function ResultRow(p: { item: Result; selected: boolean; register: (ref: ViewRef) => void }) {
  return (
    <View role="button" accessibilityLabel={p.item.label} accessibilityState={{ selected: p.selected }}
      ref={p.register} onPress={() => p.item.run()} class={hover}
      style={{ ...row, minHeight: 44, gap: 11, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 8,
        backgroundColor: p.selected ? token("accent") : "transparent" }}>
      <Icon name={p.item.icon} size={18} tone={p.selected ? "primary" : "secondary"} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 15, lineHeight: 21, color: token("foreground"), numberOfLines: 1 }}>{p.item.label}</Text>
        <If when={p.item.detail}>
          <Text style={{ fontSize: 13, lineHeight: 19, color: token("secondary-foreground"),
            numberOfLines: p.item.id === "retry" ? 3 : 1 }}>{p.item.detail}</Text>
        </If>
      </View>
      <If when={p.item.project}>
        <Text style={{ fontSize: 12, color: token("muted-foreground"), maxWidth: "30%", numberOfLines: 1 }}>{p.item.project}</Text>
      </If>
      <If when={p.selected && !phone()}>
        <Text style={{ fontSize: 15, color: token("link") }}>↵</Text>
      </If>
    </View>
  );
}

export function Search() {
  const query = signal("");
  const take = signal(4);
  const selected = signal("");
  const focused = signal(false);
  const composing = signal(false);
  let results: ScrollRef | undefined;
  const needle = computed(() => query().trim().toLowerCase());
  const match = (s: string) => s.toLowerCase().includes(needle());
  const bodies = signal(new Set<string>());
  const pending = signal(false);
  const failed = signal<SearchFailure[]>([]);
  function failureDetail() {
    const first = failed()[0];
    if (!first) return "";
    const title = threads().find(t => t.id === first.sessionId)?.title || first.sessionId;
    const reason = first.error instanceof Error ? first.error.message : String(first.error);
    return failed().length + " 个聊天未能搜索 · " + title + " · " + reason;
  }
  const more = signal(false);
  const batchSize = 12;
  let queued: string[] = [];
  const unopened = signal<string[]>([]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  function cancel() {
    clearTimeout(timer);
    controller?.abort();
  }
  cleanup(cancel);
  async function scan(retry = false) {
    const generation = epoch();
    const ids = retry ? failed().slice(0, batchSize).map(f => f.sessionId) : queued.splice(0, batchSize);
    controller = new AbortController();
    const { signal } = controller;
    pending.set(true);
    const errors = await searchBodies(ids, query().trim(), signal, (id) => {
      if (generation === epoch()) bodies.update((old) => new Set(old).add(id));
    });
    if (signal.aborted || generation !== epoch()) return;
    failed.set([...(retry ? failed().slice(batchSize) : failed()), ...errors]);
    more.set(queued.length > 0);
    pending.set(false);
  }
  function changeQuery(value: string) {
    cancel();
    query.set(value);
    results?.scrollTo({ y: 0, animated: false });
    take.set(value.trim() ? 24 : 4);
    bodies.set(new Set());
    failed.set([]);
    more.set(false);
    // Snapshot IDs only. Streaming updates must not restart a search or retain
    // an old page of messages. Title, project and source hits remain immediate.
    const visited = histories();
    const candidates = needle() && value.trim().length <= 4096
      ? recents().filter(t => !match(t.title)).map(t => t.id)
      : [];
    queued = candidates.filter(id => Object.hasOwn(visited, id));
    unopened.set(candidates.filter(id => !Object.hasOwn(visited, id)));
    pending.set(queued.length > 0);
    selected.set(rows()[0]?.id ?? "");
    if (queued.length) timer = setTimeout(() => void scan(), 250);
  }
  const hits = computed(() => {
    const result = [];
    if (!needle()) return recents().slice(0, take() + 1);
    for (const t of recents()) {
      if (match(t.title) || bodies().has(t.id)) result.push(t);
      if (result.length > take()) break;
    }
    return result;
  });
  const docs = computed(() =>
    data().sources.filter((s) => match(s.title) || match(s.body)),
  );
  const groups = computed(() => visibleProjects().filter((p) => match(p.title)));
  const matches = computed(() => actions.filter(a => match(a.label)));
  const empty = () => !hits().length && !groups().length && !docs().length && !matches().length;
  // Keyboard and pointer navigation use the same ordered results. Keep the
  // selected identity stable when late body matches arrive before a project.
  const rows = computed(() => {
    const items: Result[] = [];
    const projects = new Map(visibleProjects().map(p => [p.id, p.title]));
    for (const t of hits().slice(0, take())) {
      const body = bodies().has(t.id);
      items.push({
        section: needle() ? "聊天" : "最近聊天", id: "chat:" + t.id, label: t.title, icon: "message-square",
        project: projects.get(t.project),
        detail: body ? "聊天正文中有匹配" : t.messages.length ? preview(t).slice(0, 90) : undefined,
        run: () => openThread(t.id, body ? query().trim() : undefined),
      });
    }
    for (const p of groups().slice(0, take())) {
      items.push({ section: "项目", id: "project:" + p.id, label: p.title, icon: "folder", run: () => navigate(p.id) });
    }
    for (const s of docs().slice(0, take())) {
      items.push({
        section: "资料", id: "source:" + s.id, label: s.title, icon: s.kind === "link" ? "link" : "file-text",
        project: projects.get(s.project) || "未分组",
        run: () => { setSourceId(s.id); show("source"); },
      });
    }
    items.push(...matches());
    if (Math.max(hits().length, groups().length, docs().length) > take()) {
      items.push({ section: "更多结果", id: "more", label: "显示更多", icon: "chevron-down", run: () => take.update(v => v + 24) });
    }
    if (!pending()) {
      if (failed().length) items.push({
        section: "正文搜索", id: "retry", label: "重试搜索", detail: failureDetail(), icon: "refresh-cw", run: () => void scan(true),
      });
      if (more()) items.push({
        section: "正文搜索", id: "next", label: "继续搜索聊天正文", icon: "search", run: () => void scan(),
      });
      else if (unopened().length) items.push({
        section: "正文搜索", id: "unopened", label: "搜索未打开的聊天正文", icon: "search",
        run: () => { queued = unopened(); unopened.set([]); void scan(); },
      });
    }
    return items;
  });
  const index = computed(() => Math.max(0, rows().findIndex(item => item.id === selected())));
  const refs = new Map<string, ViewRef>();
  function register(id: string) {
    cleanup(() => { refs.delete(id); });
    return (ref: ViewRef) => { refs.set(id, ref); };
  }
  function move(delta: number) {
    const list = rows();
    if (!list.length) return;
    const item = list[(index() + delta + list.length) % list.length];
    selected.set(item.id);
    refs.get(item.id)?.reveal({ vertical: "nearest", animated: false });
  }
  function choose() {
    if (!composing() && !ask() && panel() === "search") rows()[index()]?.run();
  }
  effect(() => {
    if (!focused() || composing() || ask() || panel() !== "search") return;
    const up = keymap.bind("ArrowUp", () => move(-1), { when: "always", repeat: true });
    const down = keymap.bind("ArrowDown", () => move(1), { when: "always", repeat: true });
    return () => { up(); down(); };
  });
  return (
    <View>
      <View style={{ marginHorizontal: 8, marginVertical: 5 }}>
        <Input accessibilityLabel="搜索内容" value={query()} autoFocus autoCorrect={false}
          placeholder="搜索聊天、项目、资料或操作" onChange={changeQuery} onCompositionChange={composing.set}
          onFocus={() => focused.set(true)} onBlur={() => focused.set(false)} onSubmit={choose} submitBehavior="submit"
          style={{ paddingLeft: 39 }} />
        <View style={{ position: "absolute", left: 12, top: 14, pointerEvents: "none" }}>
          <Icon name="search" size={18} tone="muted" />
        </View>
      </View>
      <Scroll testID="search-results" ref={(ref) => { results = ref; }}
        style={{ height: Math.max(96, Math.min(418, windowSize().height - 225)) }}
        contentStyle={{ paddingHorizontal: 4, paddingBottom: 6 }}>
        <Each of={rows()} key={(item) => item.id}>
          {(item, i) => (
            <View>
              <If when={item().section !== rows()[i() - 1]?.section}><Section title={item().section} /></If>
              <ResultRow item={item()} selected={index() === i()} register={register(item().id)} />
            </View>
          )}
        </Each>
        <If when={pending()}><Explain>正在搜索聊天正文…</Explain></If>
        <If when={query().trim().length > 4096}>
          <Explain>关键词过长。搜索聊天正文时请缩短到 4096 个字符以内。</Explain>
        </If>
        <If when={!pending() && !failed().length && !more() && empty()}>
          <Empty icon="search" title="没有找到匹配项" detail="试试更短的关键词。" />
        </If>
      </Scroll>
      <If when={!phone()}>
        <View style={{ ...row, borderTopWidth: 1, borderColor: token("border"), paddingTop: 12, paddingHorizontal: 12 }}>
          <Text style={{ fontSize: 12, color: token("muted-foreground") }}>↑ ↓ 选择　 Enter 打开　 Esc 关闭</Text>
        </View>
      </If>
    </View>
  );
}
