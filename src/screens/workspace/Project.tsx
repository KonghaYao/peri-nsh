import { Scroll, Text, View, cleanup, computed, effect, signal, windowSize, token } from "nsh";
import { dateLabel } from "../../domain";
import { adding, phone, show, tab, setSourceId, setTab } from "../../state/shell";
import { current, data, epoch, group, project, ready, sources } from "../../state/workspace";
import { instance } from "../../state/connection";
import { newProject } from "../../state/projectDraft";
import { cloneState, mergeCloneStates } from "../../state/git";
import { gitStatus } from "../../client/api";
import { chats } from "../../state/sessions";
import { draft, edit } from "../../state/drafts";
import { openThread } from "../../chat/navigation";
import {
  Brand,
  hover,
  maxWidth,
  row,
} from "../../ui/controls";
import { Button, Empty, Icon, IconButton, type Glyph } from "../../ui/index";
import { Composer } from "../chat/Composer";
import { GitCloneStatus } from "./GitCloneStatus";

const starters: { icon: Glyph; label: string; prompt: string }[] = [
  { icon: "list-checks", label: "规划任务", prompt: "帮我拆解下面的任务，列出优先级、关键步骤和验收条件。\n\n" },
  { icon: "file-code", label: "审阅代码", prompt: "请审阅这段代码，标出具体问题、影响和可验证的修改建议。\n\n" },
  { icon: "layers", label: "整理资料", prompt: "请从我提供的资料中提取主要结论，单独列出有待核实的内容。\n\n" },
];

function StartPrompts() {
  return (
    <View style={{ ...row, gap: 8, flexWrap: "wrap", marginTop: 16, justifyContent: "center" }}>
      <Each of={starters}>
        {(s) => (
          <Button label={s().label} icon={s().icon} iconSize={16} textSize={13} tone="secondary"
            variant="outline" shape="pill" height={36} paddingX={13}
            onPress={() => edit({ text: draft().text ? draft().text + "\n" + s().prompt : s().prompt })} />
        )}
      </Each>
    </View>
  );
}

function Recent() {
  const take = signal(8);
  return (
    <View style={{ marginTop: phone() ? 32 : 54 }}>
      <View style={{ ...row, height: 46, gap: 18, borderBottomWidth: 1, borderColor: token("border") }}>
        <Each of={["最近聊天", "项目来源"]}>
          {(label, i) => {
            const id = () => i() === 0 ? "chats" : "sources";
            const selected = () => tab() === id();
            return (
              <View role="button" accessibilityLabel={label()} accessibilityState={{ selected: selected() }}
                onPress={() => setTab(id())}
                class={hover} style={{ ...row, height: 46, gap: 7, borderBottomWidth: 2,
                  borderColor: selected() ? token("primary") : "transparent" }}>
                <Text style={{ color: selected() ? token("primary") : token("secondary-foreground"), fontSize: 14, fontWeight: selected() ? 600 : 450 }}>
                  {label()}
                </Text>
                <Text style={{ fontSize: 12, color: token("muted-foreground") }}>
                  {String(i() === 0 ? chats().length : sources().length)}
                </Text>
              </View>
            );
          }}
        </Each>
        <View style={{ flex: 1 }} />
        <If when={tab() === "chats"} else={
          <Button accessibilityLabel="添加来源" icon="plus" label={phone() ? undefined : "添加来源"} iconSize={16} tone="secondary" onPress={() => adding(false)} />
        }>
          <IconButton accessibilityLabel="搜索聊天" icon="search" iconSize={17} tone="secondary" onPress={() => show("search")} />
        </If>
      </View>
      <If when={tab() === "chats"} else={
        <View>
          <Each of={sources()} key={(s) => s.id}>
            {(s) => (
              <View role="button" accessibilityLabel={s().title} class={hover}
                onPress={() => { setSourceId(s().id); show("source"); }}
                style={{ ...row, gap: 12, paddingVertical: 14, borderBottomWidth: 1, borderColor: token("border") }}>
                <Icon name={s().kind === "link" ? "link" : "file-text"} tone="secondary" size={18} />
                <View style={{ flex: 1, gap: 4 }}>
                  <Text style={{ fontSize: 15, color: token("foreground"), numberOfLines: 1 }}>{s().title}</Text>
                  <Text style={{ fontSize: 13, color: token("secondary-foreground"), numberOfLines: 1 }}>{s().body.slice(0, 120)}</Text>
                </View>
                <Icon name="chevron-right" size={16} tone="muted" />
              </View>
            )}
          </Each>
          <If when={!sources().length}>
            <Empty icon="files" title="暂时没有来源" detail="添加的资料只在你选中后随消息发送。"
              label="添加来源" onPress={() => adding(false)} />
          </If>
        </View>
      }>
        <Each of={chats().slice(0, take())} key={(t) => t.id}>
          {(t) => (
            <View role="button" accessibilityLabel={"打开 " + t().title} class={hover}
              onPress={() => openThread(t().id)} style={{ ...row, height: 54, gap: 12,
                paddingHorizontal: 5, borderBottomWidth: 1, borderColor: token("border") }}>
              <Icon name="message-square" tone="muted" size={17} />
              <Text style={{ color: token("foreground"), fontSize: 15, numberOfLines: 1, flex: 1 }}>{t().title}</Text>
              <Text style={{ fontSize: 13, color: token("muted-foreground") }}>{dateLabel(t().updated)}</Text>
              <Icon name="arrow-up-right" size={15} tone="muted" />
            </View>
          )}
        </Each>
        <If when={chats().length > take()}>
          <Button accessibilityLabel="更多聊天" label="更多聊天" onPress={() => take.update((n) => n + 12)} />
        </If>
        <If when={!chats().length}>
          <Text style={{ fontSize: 14, color: token("secondary-foreground"), marginTop: 18 }}>发送第一条消息后，聊天记录会出现在这里。</Text>
        </If>
      </If>
    </View>
  );
}
function ProjectBody() {
  // The same editor fills the project page and anchors the bottom of a chat.
  // Keep its input, commands and keyboard bindings mounted exactly once.
  const populated = () => !!(chats().length || sources().length);
  const gitStatusProject = computed(() => {
    const projectId = group();
    const entry = data().projects.find((p) => p.id === projectId);
    return entry?.git?.url ? projectId : "";
  });
  effect(() => {
    const projectId = gitStatusProject();
    const requestInstance = instance();
    if (!projectId || !ready() || !requestInstance) return;
    const requestEpoch = epoch();
    const controller = new AbortController();
    let stopped = false;
    void gitStatus([projectId], controller.signal)
      .then((result) => {
        if (stopped || epoch() !== requestEpoch || instance() !== requestInstance) return;
        if (!result || !result.states || typeof result.states !== "object") return;
        mergeCloneStates(result.states, requestEpoch, requestInstance);
      })
      .catch(() => {});
    cleanup(() => {
      stopped = true;
      controller.abort();
    });
  });
  return (
    <View style={{ flexGrow: current() ? 0 : 1, flexShrink: current() ? 0 : 1 }}>
      <View accessibilityElementsHidden={!!current()}
        style={{ ...row, display: current() ? "none" : "flex", gap: 9, paddingHorizontal: phone() ? 15 : 26, height: 62 }}>
        <Icon name="folder" tone="default" size={21} />
        <Text style={{ fontSize: 16, fontWeight: 600, color: token("foreground"), numberOfLines: 1, flex: 1 }}>
          {project()?.title}
        </Text>
        <Button accessibilityLabel="管理项目来源" icon="files" label={phone() ? undefined : "来源"} tone="secondary" iconSize={17} onPress={() => show("manage")} />
        <IconButton accessibilityLabel="项目选项" icon="ellipsis" iconSize={20} tone="secondary" onPress={() => show("options")} />
      </View>
      <If when={!current() && !!cloneState(project()?.id ?? "")}>
        <View style={{ paddingHorizontal: phone() ? 15 : 26, paddingBottom: 6 }}>
          <GitCloneStatus
            projectId={project()?.id ?? ""}
            url={project()?.git?.url ?? ""}
            poll
          />
        </View>
      </If>
      <Scroll style={{ flexGrow: current() ? 0 : 1, flexShrink: current() ? 0 : 1 }}
        contentStyle={{ paddingHorizontal: current() ? (phone() ? 12 : 22) : (phone() ? 14 : 34),
          paddingBottom: current() ? (phone() ? 14 : 24) : 42 }}>
        <View style={{ ...maxWidth,
          paddingTop: current() ? 8 : Math.max(12, (windowSize().height - (populated() ? 560 : 434)) * (phone() ? 0.18 : 0.38)) }}>
          <View accessibilityElementsHidden={!!current()}
            style={{ display: current() ? "none" : "flex", flexDirection: "column",
              alignItems: "center", gap: 16, marginBottom: phone() ? 22 : 30 }}>
            <Text style={{ color: token("foreground"), fontSize: phone() ? 24 : 30, fontWeight: 550, textAlign: "center" }}>
              今天想一起完成什么？
            </Text>
          </View>
          <Composer home={!current()} />
          <View accessibilityElementsHidden={!!current()}
            style={{ display: current() ? "none" : "flex", flexDirection: "column" }}>
            <StartPrompts />
            <If when={populated() || tab() === "sources"} else={
              <View style={{ ...row, marginTop: 38, gap: 8, justifyContent: "center" }}>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: token("primary") }} />
                <Text style={{ color: token("muted-foreground"), fontSize: 13 }}>会话使用独立工作目录，只发送你选中的资料。</Text>
              </View>
            }>
              <Recent />
            </If>
          </View>
        </View>
      </Scroll>
    </View>
  );
}

export function Project() {
  return (
    <If when={project() || current()} else={
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center", gap: 16 }}>
        <Brand size={48} />
        <Text style={{ color: token("foreground"), fontSize: 25, fontWeight: 600 }}>创建你的第一个项目</Text>
        <Text style={{ fontSize: 15, color: token("secondary-foreground") }}>用项目整理聊天、资料和工作说明。</Text>
        <Button accessibilityLabel="新建项目" label="新建项目" icon="plus" tone="primary" variant="accent" size="lg" paddingX={18} onPress={newProject} />
      </View>
    }>
      <ProjectBody />
    </If>
  );
}
