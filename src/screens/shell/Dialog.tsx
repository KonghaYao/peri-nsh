import { ExtensionCatalog } from "../../extensions/ExtensionCatalog";
import { ExtensionPanel, extensionTitle } from "../../extensions/Slots";
import { LocalData } from "../workspace/Data";
import { Text, View, token } from "nsh";
import { toast, close, panel, type Sheet } from "../../state/shell";
import { ask, answer, reply } from "../../chat/turn";
import { Dialog as UiDialog, DialogCard } from "../../ui/index";
import { Add, Files, Note, SourceView } from "../workspace/Sources";
import { Restore, Approval } from "../chat/Approval";
import { Connect, Models } from "../connection/Connection";
import { ThreadPanel } from "../workspace/Sessions";
import { Delete, ProjectMenu } from "../workspace/ProjectSettings";
import { GitHubPicker } from "../workspace/GitHubPicker";
import { More } from "../workspace/Profile";
import { Search } from "../workspace/Search";
import { Share } from "../workspace/Share";

import { MemberForm, AssignmentForm } from "../workspace/Team";
import { TaskDetail } from "../chat/TaskChain";

const sheets = {
  member: ["新建成员", MemberForm],
  editMember: ["成员设置", MemberForm],
  assign: ["分派任务", AssignmentForm],
  task: ["任务详情", TaskDetail],
  manage: ["管理项目来源", Files],
  storage: ["本地数据", LocalData],
  restore: ["恢复输入", Restore],
  connect: ["连接 Peri", Connect],
  search: ["搜索", Search],
  extensions: ["界面插件", ExtensionCatalog],
  extension: ["插件面板", ExtensionPanel],
  github: ["选择 GitHub 仓库", GitHubPicker],
  more: ["更多", More],
  share: ["分享", Share],
  files: ["选择文件和来源", Files],
  add: ["添加", Add],
  model: ["会话模型", Models],
  options: ["项目选项", ProjectMenu],
  source: ["来源详情", SourceView],
  note: ["编辑来源", Note],
  thread: ["聊天选项", ThreadPanel],
  delete: ["移除项目", Delete],
  permission: ["Peri 请求你的授权", Approval],
} as const;
export function dismiss() {
  const request = ask();
  if (request?.type === "question") void answer("cancel", undefined, request.requestId);
  else if (request) void reply(null, request.requestId);
  else close();
}
function Card(p: { which: Exclude<Sheet, ""> | "permission" }) {
  const [title, Body] = sheets[p.which];
  const hidden = () => p.which !== "permission" && !!ask();
  return (
    <DialogCard
      title={p.which === "permission" && ask()?.type === "question" ? "需要你的选择"
        : p.which === "extension" ? extensionTitle() : title}
      width={p.which === "search" ? 610 : p.which === "github" || p.which === "extensions" ? 560 : 476}
      hidden={hidden()}
      onClose={dismiss}
    >
      <Body />
    </DialogCard>
  );
}
export function Dialog() {
  return (
    <UiDialog
      open
      role={ask() ? "alertdialog" : "dialog"}
      accessibilityLabel={ask()?.type === "question" ? "需要你的选择"
        : !ask() && panel() === "extension" ? extensionTitle() : sheets[ask() ? "permission" : panel() || "more"][0]}
      onOpenChange={(e) => {
        if (!e.open) dismiss();
      }}
      overlay={
        <If when={toast()}>
          <View
            style={{
              position: "absolute",
              bottom: 12,
              backgroundColor: token("foreground"),
              borderRadius: 12,
              padding: 12,
              maxWidth: "90%",
              pointerEvents: "none",
            }}
          >
            <Text style={{ fontSize: 13, color: token("background"), numberOfLines: 3 }}>{toast()}</Text>
          </View>
        </If>
      }
    >
      <Each of={panel() ? [panel() as Exclude<Sheet, "">] : []}>{(which) => <Card which={which()} />}</Each>
      <Each of={ask() ? [ask()!.requestId] : []}>{() => <Card which="permission" />}</Each>
    </UiDialog>
  );
}
