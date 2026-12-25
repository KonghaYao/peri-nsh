import { running } from "../../state/live";
import { autonomous, exchangeFor } from "../../state/dispatch";
import { Reveal, transition } from "../../ui/motion";
import { Scroll, Text, View, batch, cleanup, computed, effect, keymap, signal, type InputRef, type ScrollRef, token } from "nsh";
import { busy, current, data, epoch, group, navigate, project, visibleProjects } from "../../state/workspace";
import { adding, chatCovered, fail, openPage, phone, setSourceId, show, tell } from "../../state/shell";
import { newProject } from "../../state/projectDraft";
import { attached, draft, draftKey, edit, model, queued, toggleDraftSource } from "../../state/drafts";
import { isChief, thread } from "../../state/sessions";
import { hover, row, shadows } from "../../ui/controls";
import { Button, Icon, IconButton, type Glyph } from "../../ui/index";
import {
  ask,
  send,
  stop,
  preparing,
  cancelPreparation,
  enqueue,
  takeBack,
  cancelQueued,
  willAutoSend,
  rejectRemovedTools,
} from "../../chat/turn";
import { RichDraft } from "./RichDraft";

let field: InputRef | undefined;
let dismissMenu: (() => boolean) | undefined;
export const dismissComposerMenu = () => dismissMenu?.() ?? false;
export function focusDraft() {
  field?.focus();
}

type Choice = { id: string; label: string; detail: string; icon: Glyph; run: () => void };

function commands(): Choice[] {
  const choices: Choice[] = [
    { id: "help", label: "/help", detail: "快捷键与帮助", icon: "circle-help", run: () => openPage("help") },
    { id: "search", label: "/search", detail: "搜索聊天", icon: "search", run: () => show("search") },
    { id: "attach", label: "/attach", detail: "添加附件", icon: "paperclip", run: () => adding(true) },
    { id: "sources", label: "/sources", detail: "选择资料", icon: "files", run: () => show("files") },
    { id: "project", label: "/project", detail: "新建项目", icon: "folder-plus", run: newProject },
    { id: "mcp", label: "/mcp", detail: "管理 MCP 服务", icon: "plug", run: () => openPage("mcp") },
  ];
  if (current()) {
    choices.push({ id: "export", label: "/export", detail: "导出当前聊天", icon: "download", run: () => show("share") });
    choices.push({ id: "new", label: "/new", detail: "新建会话", icon: "square-pen", run: () => {
      if (project()) navigate(project()!.id);
      else newProject();
    } });
  } else {
    choices.push({ id: "model", label: "/model", detail: "选择模型", icon: "layers", run: () => show("model") });
  }
  return choices;
}

function PendingDraft() {
  const fileCount = () => queued()?.sources.length ?? 0;
  function retrieve() {
    takeBack();
    if (!queued()) focusDraft();
  }
  return (
    <View style={{ ...row, paddingHorizontal: 14, paddingVertical: 10, gap: 6,
      backgroundColor: token("muted"), borderRadius: 16, borderColor: token("border"), borderWidth: 1 }}>
      <View style={{ flex: 1, gap: 3 }}>
        <View style={{ ...row, gap: 6 }}>
          <Icon name="clock-3" size={14} tone="primary" />
          <Text style={{ color: token("foreground"), fontSize: 13 }}>
            {willAutoSend() ? "本轮完成后发送" : "待发 · 取回后发送"}
          </Text>
          <If when={fileCount()}>
            <Text style={{ color: token("muted-foreground"), fontSize: 12 }}>{fileCount() + " 个附件"}</Text>
          </If>
        </View>
        <If when={willAutoSend()}>
          <Text style={{ color: token("muted-foreground"), fontSize: 12, lineHeight: 17 }}>
            切换会话或打开面板后，需取回再发送
          </Text>
        </If>
        <If when={queued()?.text}>
          <Text style={{ fontSize: 14, color: token("secondary-foreground"), numberOfLines: 2, userSelect: "text" }}>
            {queued()?.text}
          </Text>
        </If>
      </View>
      <Button accessibilityLabel="取回待发" icon="undo-2" tone="primary" iconSize={15} label="取回" size="sm" textSize={13} onPress={retrieve} />
      <IconButton accessibilityLabel="取消待发" icon="x" size={30} iconSize={15} tone="muted" onPress={cancelQueued} />
    </View>
  );
}

export function Composer(p: { home?: boolean }) {
  const composing = signal(false);
  const focused = signal(false);
  const picked = signal(0);
  const narrow = signal(phone());
  const manual = signal<{ kind: "@" | "/"; prefix: string } | null>(null);
  const dismissed = signal(false);
  const generating = () => running(current());
  // The grant belongs to this editor visit and to one explicit send.
  // Never persist it in drafts, recovered input or the auto-send queue.
  const autoProject = signal<string | null>(null);
  const teams = computed(() => {
    if (!isChief() || !autonomous()) return [];
    const eligible = new Set(Object.values(data().sessions)
      .filter((s) => s.member && !s.archived).map((s) => s.project));
    return visibleProjects().filter((p) => eligible.has(p.id));
  });
  const selected = () => teams().find((t) => t.id === autoProject());
  function toggleAuto() {
    autoProject.set(autoProject() !== null ? null : teams().length === 1 ? teams()[0].id : "");
    focusDraft();
  }
  effect(() => {
    current(); epoch();
    autoProject.set(null);
  });
  // Draft edits can rebuild the thread projection without changing its transcript.
  const transcript = computed(() => thread()?.messages);
  const history = computed(() => {
    const entries: string[] = [];
    const messages = transcript() ?? [];
    for (let i = messages.length - 1; i >= 0 && entries.length < 1000; i--) {
      const m = messages[i];
      if (m.role === "user" && !exchangeFor(m.turnId) && m.text.trim() && entries[entries.length - 1] !== m.text)
        entries.push(m.text);
    }
    return entries;
  });
  let recalled = -1;
  let editor: InputRef | undefined;
  let list: ScrollRef | undefined;
  let previous = draftKey();
  effect(() => {
    const key = draftKey();
    if (key !== previous) {
      previous = key;
      dismissed.set(true);
      picked.set(0);
      manual.set(null);
      recalled = -1;
    }
  });

  // A leading slash opens commands, a standalone @-token references local
  // sources. Paths, e-mail addresses and ordinary prose remain editable.
  function typedToken(text: string) {
    if (/^\/[a-zA-Z\u4e00-\u9fff]*$/.test(text)) return text;
    return text.match(/(?:^|\s)(@[^\s@]*)$/)?.[1] ?? "";
  }
  // Closing the modal or applying a starter must not turn an unrelated
  // draft into a search term. Only changes from this editor extend a query.
  let queryText = "";
  effect(() => {
    if (!manual()) queryText = "";
    else if (chatCovered() || ask() || draft().text !== queryText) manual.set(null);
  });
  const trigger = computed(() => {
    if (dismissed() || composing() || chatCovered() || ask()) return "";
    const menu = manual();
    const text = draft().text;
    return menu ? menu.kind + text.slice(menu.prefix.length) : typedToken(text);
  });
  const choices = computed<Choice[]>(() => {
    const token = trigger();
    if (!token) return [];
    const query = token.slice(1).toLowerCase();
    if (token.startsWith("/")) {
      return commands().filter((c) => c.id.startsWith(query) || c.detail.includes(query));
    }
    const files = data().sources.filter((s) => s.project === group() &&
      s.title.toLowerCase().includes(query) && !draft().sources.includes(s.id));
    if (!files.length && !query) {
      return [{ id: "add", label: "添加资料", detail: "文件、链接或笔记", icon: "plus", run: () => adding(true) }];
    }
    return files.map((s) => ({
      id: s.id, label: s.title, icon: s.kind === "link" ? "link" : "file-text",
      detail: s.kind === "link" ? "链接" : s.kind === "note" ? "笔记" : "文件",
      run: () => toggleDraftSource(s.id),
    }));
  });
  const menuOpen = () => !!trigger() && (!!choices().length || !!manual());
  const mentions = () => trigger().startsWith("@");
  function dismiss() {
    if (!choices().length && !manual()) return false;
    manual.set(null);
    picked.set(0);
    dismissed.set(true);
    return true;
  }
  dismissMenu = dismiss;
  cleanup(() => {
    if (field === editor) field = undefined;
    if (dismissMenu === dismiss) dismissMenu = undefined;
  });

  function openMenu(kind: "@" | "/") {
    if (menuOpen() && trigger().startsWith(kind)) {
      dismiss();
    } else {
      // A toolbar click alone never mutates the draft. If the user then
      // types a query, selecting a result removes only that new suffix.
      queryText = draft().text;
      manual.set({ kind, prefix: queryText });
      dismissed.set(false);
      picked.set(0);
      list?.scrollTo({ y: 0, animated: false });
    }
    focusDraft();
    editor?.setSelection(draft().text.length);
  }
  function select(run: () => void) {
    const remove = trigger().length - (manual() ? 1 : 0);
    batch(() => {
      dismiss();
      if (remove > 0) edit({ text: draft().text.slice(0, -remove) });
      run();
    });
    if (!chatCovered()) focusDraft();
  }
  function change(text: string) {
    const menu = manual();
    if (menu) {
      if (!text.startsWith(menu.prefix) || /[\s@/]/.test(text.slice(menu.prefix.length))) manual.set(null);
      else queryText = text;
    }
    dismissed.set(false);
    picked.set(0);
    list?.scrollTo({ y: 0, animated: false });
    recalled = -1;
    edit({ text });
  }
  function recall(delta: number) {
    if (choices().length) {
      const length = choices().length;
      picked.update((v) => (v + length + delta) % length);
      list?.scrollTo({ y: Math.max(0, picked() - 1) * 40, animated: false });
      return;
    }
    // Never take the arrows away from an edited draft or multiline selection.
    if ((recalled < 0 && draft().text) || !history().length) return;
    if (recalled >= 0 && draft().text !== history()[recalled]) {
      recalled = -1;
      return;
    }
    recalled = Math.max(-1, Math.min(history().length - 1, recalled - delta));
    if (recalled < 0 && !draft().text) return;
    dismissed.set(true);
    edit({ text: history()[recalled] ?? "" });
    editor?.setSelection(draft().text.length);
  }
  effect(() => {
    if (!focused() || composing() || chatCovered() || ask()) return;
    if (!choices().length) {
      if (draft().text && (recalled < 0 || draft().text !== history()[recalled])) return;
      if (!history().length) return;
    }
    const up = keymap.bind("ArrowUp", () => recall(-1), { when: "always", repeat: true });
    const down = keymap.bind("ArrowDown", () => recall(1), { when: "always", repeat: true });
    return () => { up(); down(); };
  });
  const hasInput = () => !!draft().text.trim() || !!attached().length;
  const canQueue = () => generating() && !queued() && hasInput() && !menuOpen();
  const blocked = () => generating() || busy() || !hasInput();
  function submit() {
    if (chatCovered() || composing() || ask()) return;
    if (rejectRemovedTools(draft().text)) return;
    const choice = choices()[picked()];
    if (choice) return select(choice.run);
    if (menuOpen()) return tell("未找到匹配项，按 Esc 退出选择");
    if (generating() && hasInput()) {
      return tell(queued() ? "已有待发消息，当前草稿已保留" : "当前回复尚未结束，可点击“加入队列”稍后发送");
    }
    if (blocked()) return;
    if (autoProject() !== null && !selected()) return tell("请选择本次自主分派的项目");
    const target = autoProject() || undefined;
    autoProject.set(null);
    void send(target).catch(fail);
  }
  keymap.bind("mod+enter", submit, { when: "always" });
  return (
    <View style={{ width: "100%", gap: 8 }} onLayout={(event) => narrow.set(event.bounds.size.width < 510)}>
      <If when={queued()}><PendingDraft /></If>
      <If when={menuOpen()}>
        <Reveal popup>
          <View style={{ borderRadius: 18, borderWidth: 1, borderColor: token("border"), backgroundColor: token("popover"), padding: 8,
            boxShadow: shadows.suggestions(), gap: 4 }}>
            <View style={{ ...row, paddingLeft: 9, gap: 6 }}>
              <Text style={{ color: token("secondary-foreground"), fontSize: 13, flex: 1 }}>
                {mentions() ? "引用资料" : "会话命令"}
              </Text>
              <If when={!narrow()}><Text style={{ color: token("muted-foreground"), fontSize: 12 }}>↑ ↓ 选择　Enter 确认　Esc 关闭</Text></If>
              <If when={mentions()}>
                <Button label="多选资料" icon="files" size="sm" tone="secondary" onPress={() => select(() => show("files"))} />
              </If>
              <IconButton accessibilityLabel="关闭建议" icon="x" onPress={dismiss} iconSize={15} tone="muted" size={30} />
            </View>
            <If when={!choices().length}>
              <Text style={{ color: token("muted-foreground"), fontSize: 14, margin: 9 }}>没有匹配项，请更换关键词</Text>
            </If>
            <Scroll style={{ maxHeight: narrow() ? 120 : 160 }} ref={(ref) => { list = ref; }}>
              <Each of={choices()} key={(item) => item.id}>
                {(c, i) => (
                  <View role="button" accessibilityLabel={c().label} accessibilityState={{ selected: picked() === i() }}
                    onPress={() => select(c().run)} class={hover}
                    style={{ ...transition(), ...row, gap: 10, height: 40, borderRadius: 8, paddingHorizontal: 9,
                      ...(picked() === i() ? { backgroundColor: token("accent") } : {}) }}>
                    <Icon name={c().icon} size={16} tone={picked() === i() ? "primary" : "secondary"} />
                    <Text style={{ fontSize: 14, color: token("foreground"), flex: 1, numberOfLines: 1 }}>{c().label}</Text>
                    <Text style={{ fontSize: 13, color: token("secondary-foreground") }}>{c().detail}</Text>
                  </View>
                )}
              </Each>
            </Scroll>
          </View>
        </Reveal>
      </If>
      <View style={{
        ...transition("border-color"), borderRadius: 22, backgroundColor: token("background"), borderWidth: 1, borderColor: focused() ? token("ring") : token("border"),
        boxShadow: shadows.composer(),
        paddingTop: p.home ? phone() ? 14 : 17 : 6, paddingBottom: p.home ? 9 : 6, paddingHorizontal: p.home ? 9 : 6, gap: 8,
      }}>
        <If when={autoProject() !== null}>
          <View style={{ backgroundColor: token("muted"), borderRadius: 15, gap: 6, padding: 10 }}>
            <View style={{ ...row, gap: 6 }}>
              <Icon name="git-branch" size={15} tone="primary" />
              <Text style={{ color: token("foreground"), fontSize: 14, flex: 1, numberOfLines: 1 }}>
                {"仅本次自主分派 · " + (selected()?.title || "请选择项目")}
              </Text>
              <IconButton accessibilityLabel="取消自主分派" icon="x" tone="muted" size={26} iconSize={15} onPress={toggleAuto} />
            </View>
            <If when={teams().length > 1 || !selected()}>
              <Scroll horizontal scrollbar={false} style={{ height: 32 }} contentStyle={{ ...row, gap: 6 }}>
                <Each of={teams()} key={(p) => p.id}>
                  {(p) => <Button accessibilityLabel={"选择项目 " + p().title} label={p().title}
                    selected={p().id === autoProject()} shape="pill" variant="chip" size="sm" onPress={() => autoProject.set(p().id)} />}
                </Each>
              </Scroll>
            </If>
            <Text style={{ color: token("secondary-foreground"), fontSize: 13, lineHeight: 19 }}>
              允许首席向本项目成员派单、追问、返工和逐级验收，传递交付结果与验收依据。会额外调用模型，工具审批由你确认。
            </Text>
          </View>
        </If>
        <If when={attached().length}>
          <Scroll horizontal scrollbar={false} style={{ height: 32 }}
            contentStyle={{ ...row, gap: 7, paddingHorizontal: 6 }}>
            <Each of={attached()} key={(s) => s.id}>
              {(s) => (
                <View style={{ ...row, borderRadius: 10, backgroundColor: token("muted"),
                  borderWidth: 1, borderColor: token("border"), height: 32 }}>
                  <View class={hover} role="button" accessibilityLabel={s().title} accessibilityHint="预览已引用的资料"
                    style={{ ...row, gap: 6, height: 30, borderRadius: 9, paddingLeft: 9, paddingRight: 4 }}
                    onPress={() => { dismiss(); setSourceId(s().id); show("source"); }}>
                    <Icon name={s().kind === "link" ? "link" : s().kind === "note" ? "text-quote" : "file-text"} tone="secondary" size={15} />
                    <Text style={{ color: token("foreground"), maxWidth: narrow() ? 138 : 180, fontSize: 13, numberOfLines: 1 }}>{s().title}</Text>
                  </View>
                  <IconButton accessibilityLabel={"移除引用 " + s().title} tooltip="移除引用" icon="x" tone="muted" size={30}
                    iconSize={14} onPress={() => { toggleDraftSource(s().id); focusDraft(); }} />
                </View>
              )}
            </Each>
          </Scroll>
        </If>
        <View style={p.home ? { gap: 8 } : { ...row, gap: 2 }}>
          <If when={!p.home}>
            <IconButton accessibilityLabel="添加附件" tooltip="添加附件" icon="plus" tone="default" iconSize={20} size={35}
              shape="pill" variant="outline" style={{ marginLeft: 2 }} onPress={() => adding(true)} />
          </If>
          <View style={p.home ? {} : { flex: 1 }}>
            <RichDraft home={p.home} register={(r) => { editor = r; field = r; }}
              focus={(v) => focused.set(v)} composing={(v) => composing.set(v)}
              change={change} submit={submit} />
          </View>
          <View style={{ ...row, height: 40 }}>
            <If when={p.home}>
              <IconButton accessibilityLabel="添加附件" tooltip="添加附件" icon="plus" tone="default" iconSize={20} size={34}
                shape="pill" variant="outline" style={{ marginHorizontal: 5 }} onPress={() => adding(true)} />
            </If>
            <If when={teams().length && !generating() && !preparing()}>
              <Button accessibilityLabel="自主分派" label={narrow() ? undefined : "自主分派"} size="sm" icon="git-branch"
                tooltip="本次自主分派" tone={autoProject() !== null ? "primary" : "secondary"} shape="pill"
                selected={autoProject() !== null} onPress={toggleAuto} />
            </If>
            <Button accessibilityLabel="文件" label={!p.home || narrow() ? undefined : "引用"} tooltip="引用资料" icon="at-sign"
              tone="secondary" iconSize={17} shape="pill" height={40} selected={menuOpen() && mentions()} onPress={() => openMenu("@")} />
            <Button accessibilityLabel="会话命令" label={!p.home || narrow() ? undefined : "指令"} tooltip="会话命令" icon="slash"
              tone="secondary" iconSize={15} shape="pill" height={40} selected={menuOpen() && !mentions()} onPress={() => openMenu("/")} />
            <If when={p.home}><View style={{ flex: 1 }} /></If>
            <If when={!narrow() || (p.home && !canQueue())}>
              <If when={preparing()} else={
                <If when={!current()} else={
                  <If when={model()}>
                    <Text style={{ color: token("secondary-foreground"), fontSize: 13, flexShrink: 1, maxWidth: 116, numberOfLines: 1, marginHorizontal: 8 }}>
                      {model()}
                    </Text>
                  </If>
                }>
                  <Button accessibilityLabel="选择模型" height={40} paddingX={9} shape="pill"
                    onPress={() => show("model")} style={{ flexShrink: 1, gap: 5, marginRight: 5 }}>
                    <If when={!phone()}><Icon name="bolt" tone="default" size={16} /></If>
                    <Text style={{ color: token("foreground"), fontSize: phone() ? 14 : 15, flexShrink: 1, numberOfLines: 1 }}>
                      {model() || "默认模型"}
                    </Text>
                    <Icon name="chevron-down" tone="muted" size={14} />
                  </Button>
                </If>
              }>
                <Text style={{ fontSize: 12, flexShrink: 1, numberOfLines: 1, color: token("secondary-foreground"), marginRight: 6 }}>
                  正在准备会话…
                </Text>
              </If>
            </If>
            <If when={canQueue()}>
              <Button accessibilityLabel="加入队列" label={narrow() ? undefined : "加入队列"} icon="clock-3" iconSize={15} tone="primary" textSize={13}
                variant="accent" shape="pill" style={{ marginRight: 6 }} disabled={composing()}
                onPress={() => { if (!composing() && canQueue()) enqueue(); }} />
            </If>
            <IconButton accessibilityLabel={preparing() ? "取消发送" : generating() ? "停止生成" : "发送"}
              icon={generating() || preparing() ? "square" : "arrow-up"} variant="primary" size={40}
              iconSize={generating() || preparing() ? 15 : 24} stroke={1.8}
              disabled={!generating() && !preparing() && blocked() && !choices().length}
              shape="pill" onPress={() => preparing() ? cancelPreparation() : generating() ? stop() : submit()} />
          </View>
        </View>
      </View>
    </View>
  );
}
