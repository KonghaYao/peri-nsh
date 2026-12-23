import { signal, View } from "nsh";
import { data, navigate, project } from "../../state/workspace";
import { panel, show } from "../../state/shell";
import { discardProject, saveProject } from "../../workspace/projects";
import { Explain } from "../../ui/form";
import { Button, Field, ListItem, Separator } from "../../ui/index";

export function ProjectForm() {
  const isNew = panel() === "project";
  const name = signal(isNew ? "" : (project()?.title ?? ""));
  const rules = signal(isNew ? "" : (project()?.instructions ?? ""));
  const submit = () => saveProject(name(), rules(), isNew);
  return (
    <View>
      <Field label="项目名称" value={name()} onChange={name.set} placeholder="新项目" autoFocus onSubmit={submit} />
      <Field
        label="项目说明"
        value={rules()}
        onChange={rules.set}
        placeholder="在这个项目中，Peri 需要遵守哪些要求？"
        multiline
      />
      <Explain>说明会随项目内每条新消息发送。需要的文件和来源可在输入区单独选择。</Explain>
      <Button variant="primary" label={isNew ? "创建项目" : "保存更改"} onPress={submit} disabled={!name().trim()} style={{ marginHorizontal: 8, marginTop: 10 }} />
    </View>
  );
}
export function ProjectMenu() {
  return (
    <View>
      <ListItem label="在项目中新建聊天" icon="square-pen" onPress={() => navigate(data().project)} />
      <ListItem label="项目设置" icon="settings-2" detail="编辑名称和项目说明" onPress={() => show("settings")} />
      <ListItem label="管理项目来源" icon="files" onPress={() => show("manage")} />
      <ListItem label="分享项目摘要" icon="upload" onPress={() => show("share")} />
      <Separator />
      <ListItem label="移除项目" icon="x" danger onPress={() => show("delete")} />
    </View>
  );
}
export function Delete() {
  return (
    <View>
      <Explain>
        将移除「{project()?.title}」和项目说明及未发送的项目草稿。项目中的聊天不再显示，来源保留为未分组，Peri
        中的会话仍保留。
      </Explain>
      <Button variant="danger" label="确认移除项目" onPress={discardProject} style={{ marginHorizontal: 8, marginTop: 10 }} />
    </View>
  );
}
