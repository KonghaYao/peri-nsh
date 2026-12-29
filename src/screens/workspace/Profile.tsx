import { transition } from "../../ui/motion";
import { Text, View, token } from "nsh";
import type { AvatarId } from "../../domain";
import { Avatar } from "../../ui/avatar";
import { close, fail, openPage, phone, show } from "../../state/shell";
import { desktopAvailable } from "../../state/connection";
import { launchDesktop, origin, web } from "../../client/api";
import { browse } from "../../client/system";
import { newProject } from "../../state/projectDraft";
import { data, change, flushAndNotify } from "../../state/workspace";
import { recents, threads } from "../../state/sessions";
import { centered, hover, row } from "../../ui/controls";
import { Button, Icon, Input, ListItem, Separator, Tooltip } from "../../ui/index";

function SessionLink(p: { archive?: boolean; count: number }) {
  const label = p.archive ? "归档聊天" : "Peri 会话";
  return (
    <View role="button" accessibilityLabel={label} onPress={() => openPage(p.archive ? "archive" : "history")}
      class={hover} style={{ ...transition(), ...row, paddingHorizontal: 14, gap: 13, minHeight: 64, borderRadius: 12 }}>
      <Icon name={p.archive ? "archive" : "clock-3"} size={19} tone="secondary" />
      <Text style={{ flex: 1, fontSize: 15, color: token("foreground") }}>{label}</Text>
      <Text style={{ fontSize: 14, color: token("muted-foreground") }}>{p.count}</Text>
      <Icon name="chevron-right" size={17} tone="muted" />
    </View>
  );
}

const portraits = [
  { id: "robin", label: "知更鸟" },
  { id: "cat", label: "黑猫" },
  { id: "olive", label: "橄榄树" },
  { id: "sail", label: "帆船" },
  { id: "initial", label: "名字首字" },
] as const;

export function Profile(p: {
  name: string; onChange: (value: string) => void;
  avatar: AvatarId; onAvatar: (value: AvatarId) => void;
}) {
  const name = () => p.name.trim() || data().profile;
  const valid = () => !!p.name.trim() && p.name.trim().length <= 40;
  const submit = () => {
    if (!valid()) return;
    const profile = p.name.trim();
    p.onChange(profile);
    change({ profile, avatar: p.avatar });
    void flushAndNotify("个人设置已保存");
  };
  return (
    <View style={{ paddingTop: phone() ? 4 : 10, gap: 28 }}>
      <View style={{ ...row, flexWrap: "wrap", gap: 16 }}>
        <View style={{ ...row, flex: 1, minWidth: 224, gap: 16 }}>
          <Avatar avatar={p.avatar} name={name()} size={58} />
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ fontSize: 21, lineHeight: 28, color: token("foreground"), numberOfLines: 1 }}>{name()}</Text>
            <Text style={{ fontSize: 14, lineHeight: 21, color: token("muted-foreground") }}>仅在当前工作区显示</Text>
          </View>
        </View>
        <View style={{ ...row, gap: 8 }}>
          <Each of={portraits}>
            {(item) => (
              <View role="button" accessibilityLabel={item().label + "头像"}
                accessibilityState={{ pressed: item().id === p.avatar }}
                tooltip={<Tooltip label={item().label} />} class={hover}
                onPress={() => p.onAvatar(item().id)}
                style={{ ...centered, ...transition(), width: 48, height: 48, borderRadius: 24,
                  borderWidth: 2, borderColor: item().id === p.avatar ? token("primary") : "transparent" }}>
                <Avatar avatar={item().id} name={name()} size={38} />
              </View>
            )}
          </Each>
        </View>
      </View>
      <View style={{ gap: 10 }}>
        <Text style={{ fontSize: 14, color: token("secondary-foreground") }}>本地显示名</Text>
        <View style={{ ...row, gap: 10 }}>
          <Input accessibilityLabel="本地显示名" value={p.name} onChange={p.onChange} onSubmit={submit}
            placeholder="输入显示名" autoCorrect={false} style={{ flex: 1 }} />
          <Button variant="primary" label="保存" disabled={!valid()} onPress={submit} paddingX={phone() ? 18 : 24} height={46} />
        </View>
        <If when={p.name.trim().length > 40}>
          <Text style={{ fontSize: 13, color: token("destructive") }}>显示名最多 40 个字符。</Text>
        </If>
      </View>
      <View style={{ gap: 12, marginTop: 6 }}>
        <Text style={{ fontSize: 14, color: token("secondary-foreground") }}>会话管理</Text>
        <View style={{ borderWidth: 1, borderColor: token("border"), borderRadius: 14 }}>
          <SessionLink count={recents().length} />
          <View style={{ height: 1, backgroundColor: token("border"), marginHorizontal: 14 }} />
          <SessionLink archive count={threads().length - recents().length} />
        </View>
      </View>
    </View>
  );
}


export function More() {
  return (
    <View>
      <ListItem label="新建项目" icon="folder-plus" onPress={newProject} />
      <ListItem label="搜索聊天" icon="search" onPress={() => show("search")} />
      <ListItem label="Peri 会话" icon="clock-3" onPress={() => openPage("history")} />
      <ListItem label="已归档" icon="archive" onPress={() => openPage("archive")} />
      <Separator />
      <ListItem label="界面插件" icon="layers" onPress={() => show("extensions")} />
      <ListItem label="连接管理" icon="plug" onPress={() => openPage("connect")} />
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
      <ListItem label="快捷键与帮助" icon="book-open" onPress={() => openPage("help")} />
    </View>
  );
}
