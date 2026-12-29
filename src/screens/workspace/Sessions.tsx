import { ExtensionActions } from "../../extensions/Slots";
import { transition } from "../../ui/motion";
import { computed, signal, Text, View, token, windowSize } from "nsh";
import type { Thread } from "../../domain";
import { fail, openPage, page, phone } from "../../state/shell";
import { visibleProjects, allProjects, busy, navigate, cursor } from "../../state/workspace";
import { editMember } from "../../state/team";
import { recents, thread, threads } from "../../state/sessions";
import { openThread } from "../../chat/navigation";
import { refreshSessions } from "../../chat/history";
import { forgetThread, updateThread } from "../../workspace/projects";
import { Explain, Section } from "../../ui/form";
import { hover, row } from "../../ui/controls";
import { Button, Empty, Icon, IconButton, ListItem, Separator } from "../../ui/index";
import { PageTab, WorkspacePage } from "../shell/WorkspacePage";

export function ThreadPanel() {
  const t = thread()!;
  const removing = signal(false);
  return (
    <View>
      <ExtensionActions />
      <ListItem label="成员设置" icon="settings-2" detail="设置名称、职责和项目首席身份" onPress={editMember} />
      <Separator />
      <Section title="移动聊天" />
      <Each of={visibleProjects()}>
        {(p) => (
          <ListItem
            icon="folder"
            label={p().title}
            selected={t.project === p().id}
            onPress={() => {
              if (updateThread(t, { project: p().id })) openThread(t.id);
            }}
          />
        )}
      </Each>
      <Separator />
      <ListItem
        label="归档聊天"
        icon="archive"
        onPress={() => {
          if (updateThread(t, { archived: true })) navigate(t.project);
        }}
      />
      <If
        when={removing()}
        else={<ListItem label="移除本地归属" danger icon="x" onPress={() => removing.set(true)} />}
      >
        <Explain>
          将移除本机的「{t.title}」归属和它的未发送草稿。Peri 中的会话和消息会保留。
        </Explain>
        <Button variant="danger" label="确认移除本地归属" onPress={() => forgetThread(t.id)} style={{ marginHorizontal: 8, marginTop: 10 }} />
        <ListItem label="保留归属" onPress={() => removing.set(false)} />
      </If>
    </View>
  );
}

function historyDetail(item: { sessionId: string; title: string; updated: number }) {
  const d = new Date(item.updated);
  const pad = (n: number) => String(n).padStart(2, "0");
  const local =
    item.updated > 0 && Number.isFinite(d.getTime())
      ? d.getFullYear() +
        "年" +
        (d.getMonth() + 1) +
        "月" +
        d.getDate() +
        "日 " +
        pad(d.getHours()) +
        ":" +
        pad(d.getMinutes())
      : "";
  const id = !item.title?.trim() || item.title === "新聊天" || item.title === "新会话" ? item.sessionId : "";
  return [local, id].filter(Boolean).join(" · ");
}

function SessionRow(p: { item: () => Thread; project: string }) {
  const item = p.item;
  const title = () => item().title.trim() || "未命名会话";
  const open = () => {
    const t = item();
    if (t.archived && !updateThread(t, { archived: false })) return;
    openThread(t.id);
  };
  return (
    <View style={{ paddingVertical: 3, borderBottomWidth: 1, borderColor: token("border") }}>
      <View role="button" accessibilityLabel={item().archived ? title() : "打开会话 " + title()}
        accessibilityHint={item().archived ? "恢复并打开" : p.project}
        class={busy() ? "" : hover} disabled={busy()} onPress={open}
        style={{ ...transition(), ...row, gap: 12, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 14, opacity: busy() ? 0.55 : 1 }}>
        <Icon name={item().archived ? "archive" : "message-square"} size={18} tone="secondary" />
        <View style={{ flex: 1, gap: 5 }}>
          <Text style={{ fontSize: 15, lineHeight: 22, numberOfLines: 2, color: token("foreground") }}>{title()}</Text>
          <Text style={{ fontSize: 13, lineHeight: 19, numberOfLines: 2, color: token("muted-foreground") }}>
            {[p.project, historyDetail(item())].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <If when={item().archived} else={<Icon name="chevron-right" size={16} tone="muted" />}>
          <View style={{ ...row, gap: 6 }}>
            <Icon name="rotate-ccw" size={15} tone="secondary" />
            <Text style={{ fontSize: 14, color: token("secondary-foreground") }}>{phone() ? "恢复" : "恢复并打开"}</Text>
          </View>
        </If>
      </View>
    </View>
  );
}

export function SessionsWorkspace() {
  const projects = computed(() => new Map(allProjects().map((p) => [p.id, p.title])));
  const archived = computed(() => threads().filter((t) => t.archived).sort((a, b) => b.updated - a.updated));
  const archive = () => page() === "archive";
  const items = () => archive() ? archived() : recents();
  const locked = () => busy();
  const sync = (more = false) => void refreshSessions(more).catch(fail);
  return (
    <WorkspacePage testID="sessions-workspace" title="会话管理" width={840}
      action={<IconButton accessibilityLabel="刷新 Peri 会话" tooltip="刷新 Peri 会话"
        size={phone() ? 44 : 36} icon="refresh-cw" iconSize={17} tone="secondary" disabled={locked()} onPress={() => sync()} />}
      tabs={
        <View style={{ ...row, gap: 12, height: phone() ? 48 : 56 }}>
          <PageTab label="Peri 会话" selected={!archive()} count={recents().length} onPress={() => openPage("history")} />
          <PageTab label="已归档" selected={archive()} count={archived().length} onPress={() => openPage("archive")} />
        </View>
      }>
      <Each of={items()} key={(t) => t.id}>
        {(t) => <SessionRow item={t} project={projects().get(t().project) ?? ""} />}
      </Each>
      <If when={!busy() && !items().length}>
        <View style={{ marginTop: Math.max(0, Math.min(108, (windowSize().height - 520) / 4)) }}>
          <Empty scene={archive() ? "letters" : "birds"}
            title={archive() ? "暂无已归档的聊天" : "没有可显示的会话"}
            detail={archive() ? "在聊天右上角菜单中可以归档。" : "从项目中新建聊天开始使用 Peri。"} />
        </View>
      </If>
      <If when={cursor()}>
        <Button label="加载下一页" icon="chevron-down" iconSize={16} height={44} style={{ marginTop: 10 }}
          disabled={locked()} onPress={() => sync(true)} />
      </If>
    </WorkspacePage>
  );
}
