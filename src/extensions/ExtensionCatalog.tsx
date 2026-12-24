import { effect, signal, Text, untracked, View } from "nsh";
import { registered, selectReview, usesReview, isHidden, toggleVisibility } from "./registry";
import { web } from "../client/http";
import { Button, Empty, Separator } from "../ui/index";
import { Explain } from "../ui/form";
import { ExtensionActions, panelMotion } from "./Slots";
import { applyChange, available, configured, error, loading, refresh, rejected, rows, type Change } from "./catalog";

function Decision(p: { change: Change; cancel: () => void; commit: () => void }) {
  const remove = () => p.change.kind === "remove";
  const style = panelMotion();
  return (
    <View class="gap-3 px-3" style={style}>
      <Text role="header" class="text-base font-semibold">{p.change.pkg.id}</Text>
      <Text class="text-sm text-secondary-foreground">{"构建 " + p.change.pkg.build}</Text>
      <If when={remove()} else={
        <View class="gap-2">
          <Text class="text-sm text-foreground">只安装信任的插件。插件代码与工作台共享权限，可访问当前客户端的数据。</Text>
          <Text class="text-xs text-muted-foreground">{"SHA-256  " + p.change.pkg.sha256}</Text>
        </View>
      }>
        <Text class="text-sm text-foreground">卸载后此客户端的插件入口将消失。本地目录中的安装包会保留。</Text>
      </If>
      <View class="flex-row gap-2 justify-end">
        <Button size="lg" label="取消" onPress={p.cancel} />
        <Button variant={remove() ? "danger" : "primary"}
          label={remove() ? "确认卸载" : p.change.kind === "install" ? "安装并启用" : "更新并启用"}
          onPress={p.commit} />
      </View>
    </View>
  );
}

export function ExtensionCatalog() {
  const decision = signal<Change | undefined>(undefined);
  const style = panelMotion();
  effect(() => { untracked(() => { void refresh(); }); });
  const commit = () => {
    const change = decision();
    if (!change || loading()) return;
    decision.set(undefined);
    void applyChange(change);
  };
  return (
    <If when={decision()} else={
      <View style={style}>
        <View class="flex-row items-center px-3 gap-2">
          <View class="flex-1">
            <Text class="text-sm text-secondary-foreground">{web ? "本机 Web 工作台" : "本机桌面客户端"}</Text>
          </View>
          <Button label="刷新清单" icon="refresh-cw" size="lg" disabled={!!loading() || !available()}
            onPress={() => void refresh()} />
        </View>
        <If when={!available()}>
          <Explain>当前预览不支持动态安装，请打开已打包的工作台。</Explain>
        </If>
        <If when={configured() === false}>
          <Explain>请配置 PERI_EXTENSION_DIR 和 PERI_EXTENSION_ROOT 后启动本机服务。</Explain>
        </If>
        <If when={loading()}><Explain>{loading()}</Explain></If>
        <If when={error()}><Text class="text-sm text-destructive px-3">{error()}</Text></If>
        <If when={rejected() > 0}><Explain>{rejected() + " 个文件未通过验证，已跳过。"}</Explain></If>
        <If when={configured() && !loading() && !rows().length}>
          <Empty icon="layers" title="暂无界面插件" detail="将签名的 .nshpkg 文件放入本机插件目录，然后刷新清单。" />
        </If>
        <Each of={rows()} key={(r) => r.id}>
          {(item) => (
            <View>
              <Separator />
              <View class="gap-1 px-3">
                <Text class="text-base font-semibold text-foreground">{item().pkg?.name || item().id}</Text>
                <Text class="text-xs text-muted-foreground">{item().id}</Text>
                <If when={item().current}>
                  {(current) => (
                    <Text class="text-sm text-secondary-foreground">
                      {(!item().running ? "未能启用" : isHidden(item().id) ? "本窗口已隐藏" : "已启用") + " · 构建 " + current().build}
                    </Text>
                  )}
                </If>
                <If when={item().pkg && (!item().current || item().pkg!.build > item().current!.build)}>
                  <Text class="text-sm text-secondary-foreground">
                    {"可用版本 " + item().pkg!.version + " · 构建 " + item().pkg!.build}
                  </Text>
                </If>
                <View class="flex-row gap-2">
                  <If when={item().pkg && configured() && (!item().current || item().pkg!.build > item().current!.build)}>
                    <Button variant="outline" size="lg" label={item().current ? "更新…" : "安装…"}
                      disabled={!!loading()}
                      onPress={() => decision.set({ kind: item().current ? "update" : "install", pkg: item().pkg! })} />
                  </If>
                  <If when={item().running}>
                    <Button label={isHidden(item().id) ? "显示入口" : "隐藏入口"} disabled={!!loading()}
                      onPress={() => toggleVisibility(item().id)} />
                  </If>
                  <If when={item().current}>
                    {(current) => <Button label="卸载…" size="lg" disabled={!!loading()}
                      onPress={() => decision.set({ kind: "remove", pkg: current() })} />}
                  </If>
                </View>
              </View>
              <If when={isHidden(item().id) ? undefined : registered(item().id)?.replacement}>
                {(candidate) => (
                  <Button size="lg" disabled={!!loading()}
                    label={usesReview(item().id) ? "恢复首页「审阅代码」" : "首页改用「" + candidate().label + "」"}
                    onPress={() => selectReview(item().id)} />
                )}
              </If>
              <ExtensionActions extensionId={item().id} />
            </View>
          )}
        </Each>
      </View>
    }>
      {(change) => <Decision change={change()} cancel={() => decision.set(undefined)} commit={commit} />}
    </If>
  );
}
