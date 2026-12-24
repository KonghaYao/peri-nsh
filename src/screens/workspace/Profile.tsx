import { signal, View } from "nsh";
import { close, show } from "../../state/shell";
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
      <Button variant="primary" label="保存" onPress={submit} style={{ marginHorizontal: 8, marginTop: 10 }} />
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
      <ListItem label="新建项目" icon="folder-plus" onPress={() => show("project")} />
      <ListItem label="搜索聊天" icon="search" onPress={() => show("search")} />
      <ListItem label="Peri 会话" icon="clock-3" onPress={() => show("history")} />
      <ListItem label="已归档" icon="archive" onPress={() => show("archive")} />
      <Separator />
      <ListItem label="界面插件…" icon="layers" onPress={() => show("extensions")} />
      <ListItem label="MCP 管理" icon="plug" onPress={() => show("mcp")} />
      <ListItem label="连接管理" icon="plug" onPress={() => show("connect")} />
      <ListItem label="打开桌面应用" icon="monitor" onPress={() => show("desktop")} />
      <ListItem label="快捷键与帮助" icon="book-open" onPress={() => show("help")} />
    </View>
  );
}
