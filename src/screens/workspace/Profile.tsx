import { signal, View } from "nsh";
import { close, fail, show } from "../../state/shell";
import { desktopAvailable } from "../../state/connection";
import { launchDesktop, origin, web } from "../../client/api";
import { browse } from "../../client/system";
import { newProject } from "../../state/projectDraft";
import { data, change, flush } from "../../state/workspace";
import { Button, Field, ListItem, Separator } from "../../ui/index";

export function Profile() {
  const name = signal(data().profile);
  const submit = () => {
    if (name().trim()) {
      change({ profile: name().trim().slice(0, 40) });
      flush();
      close();
    }
  };
  return (
    <View>
      <Field label="本地显示名" value={name()} onChange={name.set} onSubmit={submit} />
      <Button variant="primary" label="保存" disabled={!name().trim()} onPress={submit} style={{ marginHorizontal: 8, marginTop: 10 }} />
      <Separator />
      <ListItem label="连接管理" onPress={() => show("connect")} icon="plug" />
      <ListItem label="归档聊天" onPress={() => show("archive")} icon="archive" />
      <ListItem label="本地数据" onPress={() => show("storage")} icon="files" />
      <ListItem label="快捷键与帮助" onPress={() => show("help")} icon="book-open" />
    </View>
  );
}
export function More() {
  return (
    <View>
      <ListItem label="新建项目" icon="folder-plus" onPress={newProject} />
      <ListItem label="搜索聊天" icon="search" onPress={() => show("search")} />
      <ListItem label="Peri 会话" icon="clock-3" onPress={() => show("history")} />
      <ListItem label="已归档" icon="archive" onPress={() => show("archive")} />
      <Separator />
      <ListItem label="MCP 管理" icon="plug" onPress={() => show("mcp")} />
      <ListItem label="连接管理" icon="plug" onPress={() => show("connect")} />
      <If when={web && desktopAvailable()}>
        <ListItem label="打开桌面应用" icon="monitor" onPress={() => {
          close();
          void launchDesktop().catch(fail);
        }} />
      </If>
      <If when={!web}>
        <ListItem label="打开网页版" icon="globe" onPress={() => {
          close();
          void browse(origin() + "/").catch(fail);
        }} />
      </If>
      <ListItem label="快捷键与帮助" icon="book-open" onPress={() => show("help")} />
    </View>
  );
}
