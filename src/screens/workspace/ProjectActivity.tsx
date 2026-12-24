import { Text, View, computed, effect, signal, token } from "nsh";
import { dateLabel, type Source, type Thread } from "../../domain";
import { adding, phone, show, tab, setSourceId, setTab } from "../../state/shell";
import { activeThread, group, sources } from "../../state/workspace";
import { chats } from "../../state/sessions";
import { draft, draftStatus } from "../../state/drafts";
import { openThread } from "../../chat/navigation";
import { toggleSource } from "../../workspace/sources";
import { hover, row } from "../../ui/controls";
import { Button, Empty, Icon, IconButton } from "../../ui/index";

function ProjectSource(p: { item: () => Source }) {
  const s = p.item;
  const selected = computed(() => draft().sources.includes(s().id));
  return (
    <View style={{ ...row, gap: 8, borderBottomWidth: 1, borderColor: token("border") }}>
      <View role="button" accessibilityLabel={s().title} class={hover}
        onPress={() => { setSourceId(s().id); show("source"); }}
        style={{ ...row, flex: 1, gap: 13, paddingHorizontal: 6, paddingVertical: 13, borderRadius: 8 }}>
        <Icon name={s().kind === "link" ? "link" : s().kind === "note" ? "text-quote" : "file-text"} tone="secondary" size={18} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text style={{ fontSize: 15, color: token("foreground"), numberOfLines: 1 }}>{s().title}</Text>
          <Text style={{ fontSize: 13, color: token("muted-foreground"), numberOfLines: 1 }}>
            {s().body.slice(0, 120).replace(/\s+/g, " ")}
          </Text>
        </View>
      </View>
      <Button accessibilityLabel={(selected() ? "取消引用 " : "引用 ") + s().title}
        label={phone() ? undefined : selected() ? "已引用" : "引用"}
        icon={selected() ? "check" : "at-sign"} iconSize={16} tone="secondary"
        selected={selected()} onPress={() => toggleSource(s())} />
    </View>
  );
}

function RecentChat(p: { item: () => Thread }) {
  const item = p.item;
  const status = computed(() => activeThread() === item().id ? "生成中" : draftStatus("t:" + item().id));
  return (
    <View style={{ paddingVertical: 3, borderBottomWidth: 1, borderColor: token("border") }}>
      <View role="button" accessibilityLabel={"打开 " + item().title} class={hover}
        onPress={() => openThread(item().id)} style={{ ...row, height: 52, gap: 12, borderRadius: 9, paddingHorizontal: 6 }}>
        <Icon name="message-square" tone="secondary" size={17} />
        <Text style={{ color: token("foreground"), fontSize: 15, numberOfLines: 1, flex: 1 }}>{item().title}</Text>
        <If when={status()}>
          <Text style={{ fontSize: 12, color: token("link") }}>{status()}</Text>
        </If>
        <Text style={{ fontSize: 13, color: token("muted-foreground") }}>{item().updated ? dateLabel(item().updated) : ""}</Text>
        <Icon name="chevron-right" size={14} tone="muted" />
      </View>
    </View>
  );
}

export function ProjectActivity() {
  const take = signal(8);
  effect(() => {
    group();
    take.set(8);
  });
  return (
    <View style={{ marginTop: phone() ? 26 : 42 }}>
      <View style={{ ...row, height: 48, gap: phone() ? 14 : 26, borderBottomWidth: 1, borderColor: token("border") }}>
        <Each of={["最近聊天", "项目来源"]}>
          {(label, i) => {
            const id = () => i() === 0 ? "chats" : "sources";
            const selected = () => tab() === id();
            return (
              <View role="button" accessibilityLabel={label()} accessibilityState={{ selected: selected() }}
                onPress={() => setTab(id())} class={hover}
                style={{ ...row, height: 48, gap: 7, borderBottomWidth: 2,
                  borderColor: selected() ? token("primary") : "transparent" }}>
                <Text style={{ color: selected() ? token("primary") : token("secondary-foreground"), fontSize: 15, fontWeight: selected() ? 600 : 450 }}>
                  {label()}
                </Text>
                <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: token("accent") }}>
                  <Text style={{ fontSize: 12, color: token("secondary-foreground") }}>
                    {String(i() === 0 ? chats().length : sources().length)}
                  </Text>
                </View>
              </View>
            );
          }}
        </Each>
        <View style={{ flex: 1 }} />
        <If when={tab() === "chats"} else={
          <Button accessibilityLabel="添加来源" icon="plus" label={phone() ? undefined : "添加来源"} iconSize={16} tone="secondary" onPress={() => adding(false)} />
        }>
          <IconButton accessibilityLabel="搜索聊天" tooltip="全局搜索" icon="search" iconSize={17} tone="secondary" onPress={() => show("search")} />
        </If>
      </View>
      <If when={tab() === "chats"} else={
        <View>
          <Each of={sources()} key={(s) => s.id}>{(s) => <ProjectSource item={s} />}</Each>
          <If when={!sources().length}>
            <Empty icon="files" title="暂时没有来源" detail="添加的资料只在你选中后随消息发送。"
              label="添加项目资料" onPress={() => adding(false)} />
          </If>
        </View>
      }>
        <Each of={chats().slice(0, take())} key={(t) => t.id}>{(t) => <RecentChat item={t} />}</Each>
        <If when={chats().length > take()}>
          <Button accessibilityLabel="更多聊天" label="更多聊天" icon="chevron-down" onPress={() => take.update((n) => n + 12)} />
        </If>
        <If when={!chats().length}>
          <Text style={{ fontSize: 14, color: token("secondary-foreground"), marginTop: 18 }}>发送第一条消息后，聊天记录会出现在这里。</Text>
        </If>
      </If>
    </View>
  );
}
