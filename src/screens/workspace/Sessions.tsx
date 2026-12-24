import { ExtensionActions } from "../../extensions/Slots";
import { signal, View } from "nsh";
import { busy, data, navigate, cursor } from "../../state/workspace";
import { thread, threads } from "../../state/sessions";
import { openThread } from "../../chat/navigation";
import { refreshSessions } from "../../chat/history";
import { forgetThread, updateThread } from "../../workspace/projects";
import { guarded } from "../../client/api";
import { Explain, Section } from "../../ui/form";
import { Button, Empty, ListItem, Separator } from "../../ui/index";

export function ThreadPanel() {
  const t = thread()!;
  const removing = signal(false);
  return (
    <View>
      <ExtensionActions />
      <Explain>会话标题和消息保存在 Peri。这里只调整本地归属与归档状态。</Explain>
      <Section title="移动聊天" />
      <Each of={data().projects}>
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
export function Archive() {
  const items = () => threads().filter((t) => t.archived);
  return (
    <View>
      <If when={!items().length}>
        <Empty title="暂无已归档的聊天" detail="在聊天右上角菜单中可以归档。" icon="archive" />
      </If>
      <Each of={items()} key={(t) => t.id}>
        {(t) => (
          <ListItem
            label={t().title}
            detail="恢复并打开"
            icon="rotate-ccw"
            onPress={() => {
              const item = t();
              if (updateThread(item, { archived: false })) openThread(item.id);
            }}
          />
        )}
      </Each>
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
export function History() {
  const sync = () => void guarded(() => refreshSessions());
  // The history picker shows the same owned set as every other list; dot has
  // its own sidebar entry and must not be linked to a project here.
  const sessions = () => threads().filter((t) => !t.dot);
  return (
    <View>
      <ListItem
        label="刷新 Peri 会话"
        detail="仅显示已归属项目的 Peri 会话；打开后按需读取历史，不写入本地。"
        icon="refresh-cw"
        disabled={busy()}
        onPress={sync}
      />
      <Separator />
      <Each of={sessions()} key={(t) => t.sessionId}>
        {(t) => (
          <ListItem
            label={t().title?.trim() || "未命名会话"}
            detail={historyDetail(t())}
            icon="square-pen"
            disabled={busy()}
            onPress={() => openThread(t().sessionId)}
          />
        )}
      </Each>
      <If when={cursor()}>
        <ListItem
          label="加载下一页"
          icon="chevron-down"
          disabled={busy()}
          onPress={() => void guarded(() => refreshSessions(true))}
        />
      </If>
      <If when={!busy() && !sessions().length}>
        <Empty icon="folder" title="没有可显示的会话" detail="从项目中新建聊天开始使用 Peri。" />
      </If>
    </View>
  );
}
