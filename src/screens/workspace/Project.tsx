import { reviewStarter } from "../../extensions/registry";
import { ExtensionShortcut } from "../../extensions/Slots";
import { newMember } from "../../state/team";
import { Scroll, Text, View, computed, effect, windowSize, token } from "nsh";
import { adding, phone, show } from "../../state/shell";
import { current, epoch, project, ready, sources } from "../../state/workspace";
import { instance } from "../../state/connection";
import { editProjectSettings, newProject } from "../../state/projectDraft";
import { cloneState, loadCloneState } from "../../state/git";
import { sameGitUrl } from "../../../shared/git-url.mjs";
import { chats } from "../../state/sessions";
import { draft, edit } from "../../state/drafts";
import { ProjectActivity } from "./ProjectActivity";
import { ProjectHeading } from "./ProjectHeading";
import { TaskChain } from "../chat/TaskChain";
import { conversationWidth, maxWidth, row } from "../../ui/controls";
import { Illustration } from "../../ui/illustration";
import { Button, Icon, IconButton, type Glyph } from "../../ui/index";
import { Composer, focusDraft } from "../chat/Composer";
import { GitCloneStatus } from "./GitCloneStatus";

const starters: { target?: "core.review"; icon: Glyph; label: string; prompt: string }[] = [
  { icon: "list-checks", label: "规划任务", prompt: "帮我拆解下面的任务，列出优先级、关键步骤和验收条件。\n\n" },
  { target: "core.review", icon: "file-code", label: "审阅代码", prompt: "请审阅这段代码，标出具体问题、影响和可验证的修改建议。\n\n" },
  { icon: "layers", label: "整理资料", prompt: "请从我提供的资料中提取主要结论，单独列出有待核实的内容。\n\n" },
];

function StartPrompts() {
  const content = (starter: typeof starters[number]) =>
    starter.target === "core.review" ? reviewStarter() ?? starter : starter;
  return (
    <View style={{ ...row, gap: phone() ? 6 : 10, flexWrap: "wrap", marginTop: 16 }}>
      <Each of={starters}>
        {(s) => (
          <Button label={content(s()).label} icon={s().icon} iconSize={16} textSize={phone() ? 13 : 14} tone="secondary"
            variant="outline" shape="pill" height={36} paddingX={phone() ? 9 : 13}
            onPress={() => {
              edit({ text: draft().text ? draft().text + "\n" + content(s()).prompt : content(s()).prompt });
              focusDraft();
            }} />
        )}
      </Each>
    </View>
  );
}

function ProjectBody() {
  // The same editor fills the project page and anchors the bottom of a chat.
  // Keep its input, commands and keyboard bindings mounted exactly once.
  const populated = () => !!(chats().length || sources().length);
  const gitStatusProject = computed(() => project()?.git?.url ? project()!.id : "");
  const showCloneStatus = computed(() => {
    const target = project();
    const state = cloneState(target?.id ?? "");
    if (!state) return false;
    if (state.status !== "ready") return true;
    const bound = target?.git?.url ?? "";
    return !!(state.url && bound && !sameGitUrl(state.url, bound));
  });
  effect(() => {
    const projectId = gitStatusProject();
    const requestEpoch = epoch();
    const requestInstance = instance();
    if (!projectId || !ready() || !requestEpoch || !requestInstance) return;
    void loadCloneState(projectId, { epoch: requestEpoch, instance: requestInstance, refresh: true });
  });
  return (
    <View style={{ flexGrow: current() ? 0 : 1, flexShrink: current() ? 0 : 1 }}>
      <View accessibilityElementsHidden={!!current()}
        style={{ ...row, display: current() ? "none" : "flex", gap: 9, paddingHorizontal: phone() ? 15 : 26, height: 62 }}>
        <Icon name="folder" tone="secondary" size={19} />
        <Text style={{ fontSize: 15, color: token("secondary-foreground"), numberOfLines: 1, flex: 1 }}>
          项目工作台
        </Text>
        <If when={!current()}><ExtensionShortcut /></If>
        <Button accessibilityLabel="编辑项目说明与 Git 绑定" icon={project()?.git ? "git-branch" : "settings-2"}
          label={phone() ? undefined : project()?.git ? "Git 绑定与设置" : "项目设置"} iconSize={17}
          tone="secondary" onPress={editProjectSettings} />
        <Button accessibilityLabel="管理项目来源" icon="files" label={phone() ? undefined : "来源"} tone="secondary" iconSize={17} onPress={() => show("manage")} />
        <IconButton accessibilityLabel="项目选项" icon="ellipsis" iconSize={20} tone="secondary" onPress={() => show("options")} />
      </View>
      <If when={!current() && showCloneStatus()}>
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
        <View style={{ ...(current() ? conversationWidth : maxWidth),
          paddingTop: current() ? 8 : Math.max(16, Math.min(116, (windowSize().height - (populated() ? 620 : 470)) * (phone() ? 0.14 : 0.24))) }}>
          <If when={!current()}><ProjectHeading /></If>
          <TaskChain />
          <Composer home={!current()} />
          <If when={!current()}>
            <StartPrompts />
            <If when={populated()} else={
              <View style={{ marginTop: phone() ? 28 : 42, gap: 14, paddingTop: 22, borderTopWidth: 1, borderColor: token("border") }}>
                <View style={{ ...row, gap: 8, flexWrap: "wrap" }}>
                  <Button label="新建成员" icon="plus" variant="outline" iconSize={16} onPress={() => newMember(project()!.id)} />
                  <Button label="添加项目资料" icon="files" variant="outline" iconSize={16} onPress={() => adding(false)} />
                  <Button label={project()?.instructions ? "修改项目说明" : "添加项目说明"} icon="book-open"
                    iconSize={16} tone="secondary" onPress={editProjectSettings} />
                </View>
                <Text style={{ color: token("muted-foreground"), fontSize: 13, lineHeight: 21 }}>
                  {project()?.git
                    ? "仅发送你选中的资料。托管 Mini 在克隆就绪后可在会话原工作目录中使用 Git worktree。"
                    : "只有选中的资料会随消息发送。"}
                </Text>
              </View>
            }>
              <ProjectActivity />
            </If>
          </If>
        </View>
      </Scroll>
    </View>
  );
}

export function Project() {
  return (
    <If when={project() || current()} else={
      <View style={{ flex: 1, justifyContent: "center", alignItems: "center", gap: 16 }}>
        <If when={windowSize().height >= 420}>
          <Illustration scene="sail" width={phone() ? 148 : 192} />
        </If>
        <Text style={{ color: token("foreground"), fontSize: 25 }}>创建你的第一个项目</Text>
        <Text style={{ fontSize: 15, color: token("secondary-foreground") }}>选择团队模板，定义每位 Agent 的职责。</Text>
        <Button accessibilityLabel="新建项目" label="新建项目" icon="plus" tone="primary" variant="accent" size="lg" paddingX={18} onPress={newProject} />
      </View>
    }>
      <ProjectBody />
    </If>
  );
}
