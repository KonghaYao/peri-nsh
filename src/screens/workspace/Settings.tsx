import { signal, Text, token, View } from "nsh";
import type { AvatarId } from "../../domain";
import { defaultAvatar } from "../../ui/avatar";
import { data } from "../../state/workspace";
import { openPage, page, phone } from "../../state/shell";
import { row } from "../../ui/controls";
import { Connect } from "../connection/Connection";
import { PageTab, WorkspacePage } from "../shell/WorkspacePage";
import { LocalData } from "./Data";
import { Profile } from "./Profile";

const sections = [
  { id: "profile", label: "个人设置", short: "个人" },
  { id: "connect", label: "连接管理", short: "连接" },
  { id: "storage", label: "本地数据", short: "数据" },
  { id: "help", label: "快捷键与帮助", short: "快捷键" },
] as const;

export function SettingsWorkspace() {
  // Keep profile drafts between tabs. Pairing secrets stay in Connect.
  const name = signal(data().profile);
  const avatar = signal<AvatarId>(data().avatar ?? defaultAvatar);
  return (
    <WorkspacePage testID="settings-workspace" title="设置"
      tabs={
        <View style={{ ...row, height: phone() ? 48 : 56, gap: phone() ? 2 : 14,
          justifyContent: phone() ? "space-between" : "flex-start" }}>
          <Each of={sections}>
            {(section) => (
              <PageTab label={section().label} short={section().short} selected={page() === section().id}
                onPress={() => openPage(section().id)} />
            )}
          </Each>
        </View>
      }>
      <If when={page() === "profile"}>
        <Profile name={name()} onChange={name.set} avatar={avatar()} onAvatar={avatar.set} />
      </If>
      <If when={page() === "connect"}><Connect /></If>
      <If when={page() === "storage"}><LocalData /></If>
      <If when={page() === "help"}><Help /></If>
    </WorkspacePage>
  );
}

const shortcuts = [
  { title: "工作区", entries: [
    { label: "搜索聊天和资料", keys: ["Ctrl / ⌘", "K"] },
    { label: "新建会话", keys: ["Ctrl / ⌘", "Shift", "O"] },
    { label: "在当前聊天内查找", keys: ["Ctrl / ⌘", "F"] },
  ] },
  { title: "写消息", entries: [
    { label: "选择命令", keys: ["/"] },
    { label: "引用项目来源", keys: ["@"] },
    { label: "发送消息", keys: ["Enter"] },
    { label: "插入换行", keys: ["Shift", "Enter"] },
  ] },
];

function Help() {
  return (
    <View style={{ gap: 22, paddingHorizontal: 6 }}>
      <Each of={shortcuts}>
        {(group) => (
          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 13, lineHeight: 22, color: token("muted-foreground") }}>{group().title}</Text>
            <Each of={group().entries}>
              {(item) => (
                <View style={{ ...row, gap: 8, minHeight: 48, borderBottomWidth: 1, borderColor: token("border") }}>
                  <Text style={{ flex: 1, fontSize: 15, lineHeight: 22, color: token("foreground") }}>{item().label}</Text>
                  <Each of={item().keys}>
                    {(key) => (
                      <View style={{ paddingHorizontal: 9, paddingVertical: 4, borderRadius: 6,
                        borderWidth: 1, borderColor: token("border"), backgroundColor: token("muted") }}>
                        <Text style={{ fontSize: 13, color: token("secondary-foreground") }}>{key()}</Text>
                      </View>
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        )}
      </Each>
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 13, color: token("secondary-foreground"), lineHeight: 21 }}>
          Esc 优先关闭当前菜单、弹窗或页面，回到聊天后可停止生成。关闭授权窗口会拒绝请求。
        </Text>
        <Text style={{ fontSize: 13, color: token("secondary-foreground"), lineHeight: 21 }}>
          在侧栏中拖动项目或聊天可调整顺序。只有选中的来源会随消息发送。
        </Text>
      </View>
    </View>
  );
}
