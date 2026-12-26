import { signal, View, Text, token, windowSize } from "nsh";
import { collapsed, data, navigate, project } from "../../state/workspace";
import { compact, phone, show } from "../../state/shell";
import { editProjectDraft, editProjectSettings, projectDraft } from "../../state/projectDraft";
import { cloneState } from "../../state/git";
import { discardProject, saveProject } from "../../workspace/projects";
import { gitUrlProblem } from "../../../shared/git-url.mjs";
import { Explain } from "../../ui/form";
import { row } from "../../ui/controls";
import { Illustration } from "../../ui/illustration";
import { WorkspacePage } from "../shell/WorkspacePage";
import { Button, Field, ListItem, Separator } from "../../ui/index";
import { GitCloneStatus } from "./GitCloneStatus";

export function ProjectForm() {
  const isNew = () => projectDraft().mode === "new";
  // Allow for the extra top bar when the sidebar is a drawer or collapsed.
  const roomForIntro = () => windowSize().height >= (compact() || collapsed() ? 800 : 768);
  const tried = signal(false);
  const saving = signal(false);
  const urlError = () => {
    if (!tried()) return "";
    const value = projectDraft().gitUrl.trim();
    return value ? gitUrlProblem(value) : "";
  };
  const submit = () => {
    if (saving()) return;
    tried.set(true);
    const value = projectDraft().gitUrl.trim();
    if (value && gitUrlProblem(value)) return;
    saving.set(true);
    void saveProject().finally(() => saving.set(false));
  };
  const projectId = () => project()?.id ?? "";
  const hasStatus = () => !isNew() && !!cloneState(projectId());
  return (
    <WorkspacePage testID="project-workspace-form" title={isNew() ? "新建项目" : "项目设置"} footer={
      <View style={{ ...row, marginHorizontal: 8, paddingVertical: phone() ? 10 : 16, gap: 10,
        borderTopWidth: 1, borderColor: token("border") }}>
        <Text style={{ flex: 1, fontSize: 13, lineHeight: 19, color: token("muted-foreground") }}>
          {saving() ? "正在保存…" : ""}
        </Text>
        <Button
          variant="primary"
          label={isNew() ? "创建项目" : "保存更改"}
          onPress={submit}
          disabled={!projectDraft().title.trim() || saving()}
          paddingX={24}
        />
      </View>
    }>
      <View style={{ gap: 10 }}>
        <If when={isNew() && roomForIntro()}>
          <View style={{ ...row, gap: 14, marginHorizontal: 8 }}>
            <View style={{ flex: 1, gap: 7 }}>
              <Text style={{ fontSize: phone() ? 20 : 23, color: token("foreground") }}>新建项目</Text>
              <Text style={{ fontSize: 14, lineHeight: 21, color: token("secondary-foreground") }}>
                项目拥有独立的会话、资料和 Git 绑定。
              </Text>
            </View>
            <Illustration scene="notebook" width={phone() ? 82 : 108} />
          </View>
        </If>
        <Field
          label="项目名称"
          value={projectDraft().title}
          onChange={(value) => editProjectDraft({ title: value })}
          placeholder="例如，软件工厂"
          autoFocus
          onSubmit={submit}
        />
        <Field
          label="项目说明"
          value={projectDraft().instructions}
          onChange={(value) => editProjectDraft({ instructions: value })}
          placeholder="在这个项目中，Peri 需要遵守哪些要求？"
          multiline
          description="说明会随项目内每条新消息发送。需要的文件和来源可在输入区单独选择。"
        />
        <View style={{ ...row, marginHorizontal: 8, marginTop: 10, paddingTop: 18,
          borderTopWidth: 1, borderColor: token("border"), justifyContent: "space-between" }}>
          <Text style={{ fontSize: 16, color: token("foreground") }}>Git 绑定</Text>
          <Button label="从 GitHub 选择" icon="globe" iconSize={16} variant="outline"
            height={phone() ? 44 : 36} onPress={() => show("github")} />
        </View>
        <Field
          label="Git 仓库地址"
          value={projectDraft().gitUrl}
          onChange={(value) => editProjectDraft({ gitUrl: value })}
          placeholder="https://github.com/owner/repo"
          description="可选。仓库会集中克隆到本机。克隆完成后，托管 Mini 会在项目会话原有的工作目录中使用 Git worktree。"
          error={urlError()}
          onSubmit={submit}
        />
        <If when={hasStatus()}>
          <View style={{ marginHorizontal: 8, marginTop: 8 }}>
            <GitCloneStatus
              projectId={projectId()}
              url={project()?.git?.url ?? ""}
              poll={false}
            />
          </View>
        </If>
      </View>
    </WorkspacePage>
  );
}
export function ProjectMenu() {
  return (
    <View>
      <ListItem label="在项目中新建聊天" icon="square-pen" onPress={() => navigate(data().project)} />
      <ListItem label="项目设置" icon="settings-2" detail="编辑名称、说明和 Git 绑定" onPress={editProjectSettings} />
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
        中的会话仍保留。已克隆到本机的 Git 仓库文件不会被删除。
      </Explain>
      <Button variant="danger" label="确认移除项目" onPress={discardProject} style={{ marginHorizontal: 8, marginTop: 10 }} />
    </View>
  );
}
