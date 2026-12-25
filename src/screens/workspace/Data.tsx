import { Text, View, signal, token } from "nsh";
import { phone, show } from "../../state/shell";
import { visibleProjects, data, flush, ready, storageError, unreadable } from "../../state/workspace";
import { exportText } from "../../storage/export";
import { autoConnect, web } from "../../client/api";
import { row } from "../../ui/controls";
import { Explain } from "../../ui/form";
import { Button, ListItem, Separator } from "../../ui/index";

function DataRow(p: { label: string; value: string }) {
  return (
    <View style={{ ...row, height: 52, gap: 12, borderBottomWidth: 1, borderColor: token("border") }}>
      <Text style={{ flex: 1, fontSize: 15, color: token("foreground") }}>{p.label}</Text>
      <Text style={{ fontSize: 14, color: token("secondary-foreground") }}>{p.value}</Text>
    </View>
  );
}

export function LocalData() {
  const status = signal("");
  const bytes = ready() ? new TextEncoder().encode(JSON.stringify(data())).length : 0;
  const projectThreads = () => Object.values(data().sessions).filter((s) => !!s.project || s.chief).length;
  const label = () => (ready() ? "备份当前工作区" : "导出未读取的记录");
  const save = async () => {
    try {
      const text = ready() ? JSON.stringify(data()) : unreadable() || "";
      status.set(await exportText(text, "json"));
    } catch (e) {
      status.set(String(e));
    }
  };
  async function retry() {
    if (ready()) await flush();
    else if (web) await autoConnect();
    else show("connect");
  }
  return (
    <View>
      <If when={storageError()}>
        <Explain>{storageError()}</Explain>
      </If>
      <If when={ready()} else={
        <Explain>原始记录可能含有私人资料，导出后请妥善保管。</Explain>
      }>
        <View style={{ marginHorizontal: 8 }}>
          <Text style={{ fontSize: 17, lineHeight: 27, color: token("foreground"), marginBottom: 6 }}>当前工作区</Text>
          <DataRow label="本地项目" value={visibleProjects().length + " 个"} />
          <DataRow label="已关联聊天" value={projectThreads() + " 条"} />
          <DataRow label="项目来源" value={data().sources.length + " 份"} />
          <DataRow label="工作区数据大小" value={bytes < 1048576
            ? (bytes / 1024).toFixed(1) + " KiB" : (bytes / 1048576).toFixed(2) + " MiB"} />
          <Text style={{ fontSize: 17, lineHeight: 27, color: token("foreground"), marginTop: 32 }}>导出备份</Text>
          <Text style={{ fontSize: 14, lineHeight: 23, color: token("secondary-foreground"), marginVertical: 10 }}>
            JSON 备份包含本地设置、项目、来源正文、草稿、聊天归属、成员职责和任务关联。聊天消息、工具记录和配对码不在备份中。请妥善保管文件。
          </Text>
        </View>
      </If>
      <Button variant="primary" label={label()} icon="download" iconSize={16} paddingX={18} onPress={() => void save()}
        style={{ marginHorizontal: 8, marginTop: 10, alignSelf: !ready() || phone() ? "stretch" : "flex-start" }} />
      <If when={status()}>
        <Text style={{ fontSize: 13, margin: 10, color: token("foreground"), userSelect: "text" }}>{status()}</Text>
      </If>
      <If when={storageError()}>
        <Separator />
        <ListItem label="重试存储" icon="refresh-cw" onPress={() => void retry()} />
      </If>
    </View>
  );
}
