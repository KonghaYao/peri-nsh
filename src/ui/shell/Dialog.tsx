import { LocalData } from "../workspace/Data";
import { Scroll, Text, View, windowSize, token } from "nsh";
import { toast, close, panel, phone, type Sheet } from "../../state/shell";
import { ask, answer, reply } from "../../chat/turn";
import { row, shadows } from "../shared/controls";
import { IconButton, Separator } from "../index";
import { Explain } from "../shared/form";
import { Add, Files, Note, SourceView } from "../workspace/Sources";
import { Dialog as Modal } from "nsh/base";
import { Restore, Approval } from "../chat/Approval";
import { Connect, Desktop, Models } from "../connection/Connection";
import { Mcp } from "../workspace/Mcp";
import { Archive, History, ThreadPanel } from "../workspace/Sessions";
import { Delete, ProjectForm, ProjectMenu } from "../workspace/ProjectSettings";
import { More, Profile } from "../workspace/Profile";
import { Search } from "../workspace/Search";
import { Share } from "../workspace/Share";

function Help() {
  return (
    <View>
      <Explain>Ctrl / ⌘ + K　搜索聊天和资料</Explain>
      <Explain>Ctrl / ⌘ + F　在当前聊天内查找</Explain>
      <Explain>Ctrl / ⌘ + Shift + O　新建会话</Explain>
      <Separator />
      <Explain>输入 / 选择命令，输入 @ 引用来源。</Explain>
      <Explain>Enter 发送，Shift + Enter 换行。</Explain>
      <Explain>Esc 关闭最上层菜单或停止当前生成。关闭授权窗口会拒绝请求。</Explain>
      <Separator />
      <Explain>拖动侧栏里的项目或聊天可重新排序。只有选中的来源会随消息发送。</Explain>
    </View>
  );
}
const sheets = {
  manage: ["管理项目来源", Files],
  collect: ["从资料空间添加", Files],
  storage: ["本地数据", LocalData],
  restore: ["恢复输入", Restore],
  profile: ["个人设置", Profile],
  connect: ["连接 Peri", Connect],
  search: ["搜索", Search],
  project: ["新建项目", ProjectForm],
  settings: ["项目设置", ProjectForm],
  more: ["更多", More],
  share: ["分享", Share],
  files: ["选择文件和来源", Files],
  mcp: ["MCP 管理", Mcp],
  add: ["添加", Add],
  model: ["会话模型", Models],
  options: ["项目选项", ProjectMenu],
  source: ["来源详情", SourceView],
  note: ["编辑来源", Note],
  desktop: ["打开桌面应用", Desktop],
  archive: ["已归档", Archive],
  thread: ["聊天选项", ThreadPanel],
  help: ["快捷键与帮助", Help],
  delete: ["移除项目", Delete],
  libraries: ["资料空间", Files],
  history: ["Peri 会话", History],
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
    <View
      accessibilityElementsHidden={hidden()}
      style={{
        display: hidden() ? "none" : undefined,
        width: "100%",
        maxWidth: p.which === "search" ? 610 : p.which === "mcp" ? 560 : 476,
        maxHeight: windowSize().height - 48,
        backgroundColor: token("card"),
        borderRadius: 23,
        padding: 12,
        boxShadow: shadows.dialog(),
      }}
    >
      <View style={{ ...row, height: 46, paddingLeft: 12, paddingRight: 3, marginBottom: 4 }}>
        <Text style={{ flex: 1, color: token("foreground"), fontSize: 19, fontWeight: 600 }}>{p.which === "permission" && ask()?.type === "question" ? "需要你的选择" : title}</Text>
        <IconButton accessibilityLabel="关闭" icon="x" onPress={dismiss} iconSize={20} />
      </View>
      <Scroll style={{ flexShrink: 1 }} contentStyle={{ paddingBottom: 9 }}>
        <Body />
      </Scroll>
    </View>
  );
}
export function Dialog() {
  return (
    <Modal
      open
      animation="none"
      role={ask() ? "alertdialog" : "dialog"}
      accessibilityLabel={ask()?.type === "question" ? "需要你的选择" : sheets[ask() ? "permission" : panel() || "more"][0]}
      onOpenChange={(e) => {
        if (!e.open) dismiss();
      }}
      backdropStyle={{ backgroundColor: token("overlay") }}
      style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: phone() ? 12 : 24 }}
    >
      <View style={{ width: "100%", alignItems: "center", justifyContent: "center" }}>
        <Each of={panel() ? [panel() as Exclude<Sheet, "">] : []}>{(which) => <Card which={which()} />}</Each>
        <Each of={ask() ? [ask()!.requestId] : []}>{() => <Card which="permission" />}</Each>
      </View>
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
    </Modal>
  );
}
