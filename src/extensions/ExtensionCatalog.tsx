import { cleanup, effect, signal, Text, untracked, View } from "nsh";
import { registered, selectReview, usesReview, isHidden, toggleVisibility } from "./registry";
import { web } from "../client/http";
import { Button, Empty, Field, Separator } from "../ui/index";
import { Explain } from "../ui/form";
import { ExtensionActions, panelMotion } from "./Slots";
import { githubOffer, type Policy } from "./github";
import {
  applyChange, available, changePolicy, checkUpdates, configured, error, github, hasUpdates, loading,
  refresh, rejected, rows, search, subscription, type Change,
} from "./catalog";

const policies: { id: Policy; label: string }[] = [
  { id: "notify", label: "仅通知" }, { id: "auto", label: "自动更新" },
  { id: "manual", label: "手动检查" }, { id: "pinned", label: "固定版本" },
];

function Policies(p: { value: Policy; change: (next: Policy) => void }) {
  return (
    <View class="flex-row gap-1" style={{ flexWrap: "wrap" }}>
      <Each of={policies}>{(item) =>
        <Button variant="chip" label={item().label} selected={item().id === p.value}
          disabled={!!loading()} onPress={() => p.change(item().id)} />
      }</Each>
    </View>
  );
}

function Decision(p: { change: Change; cancel: () => void; commit: (policy: Policy) => void }) {
  const remove = () => p.change.kind === "remove";
  const remote = p.change.kind !== "remove" && githubOffer(p.change.pkg) ? p.change.pkg : undefined;
  const policy = signal<Policy>(remote?.source.includes("@") ? "pinned" : subscription(p.change.pkg.id)?.policy ?? "notify");
  const style = panelMotion();
  return (
    <View class="gap-3 px-3" style={style}>
      <Text role="header" class="text-base font-semibold">{p.change.pkg.id}</Text>
      <If when={remote}>
        {(pkg) => <Text class="text-sm text-foreground">{pkg().source + " · v" + pkg().version}</Text>}
      </If>
      <Text class="text-sm text-secondary-foreground">{"构建 " + p.change.pkg.build}</Text>
      <If when={remove()} else={
        <View class="gap-2">
          <Text class="text-sm text-foreground">只安装信任的插件。插件代码与工作台共享权限，可访问当前客户端的数据。</Text>
          <Text class="text-xs text-muted-foreground">{"SHA-256  " + p.change.pkg.sha256}</Text>
          <If when={remote}>
            {(pkg) => (
              <View class="gap-2">
                <Text class="text-sm text-secondary-foreground">更新偏好</Text>
                <If when={pkg().source.includes("@")} else={<Policies value={policy()} change={policy.set} />}>
                  <Explain>已固定指定版本，停止检查更新。</Explain>
                </If>
              </View>
            )}
          </If>
        </View>
      }>
        <Text class="text-sm text-foreground">卸载将移除当前客户端的入口和更新订阅，分发目录中的安装包仍会保留。</Text>
      </If>
      <View class="flex-row gap-2 justify-end">
        <Button size="lg" label="取消" onPress={p.cancel} />
        <Button variant={remove() ? "danger" : "primary"}
          label={remove() ? "确认卸载" : p.change.kind === "install" ? "安装并启用" : "更新并启用"}
          onPress={() => p.commit(policy())} />
      </View>
    </View>
  );
}

function GitHubInstall(p: { cancel: () => void; select: (change: Change) => void }) {
  const source = signal("");
  const choices = signal<string[]>([]);
  let open = true;
  cleanup(() => { open = false; });
  const lookup = (query = source()) => {
    const initial = source();
    if (!query.trim() || loading()) return;
    void search(query, next => {
      if (!open || source() !== initial) return;
      if (Array.isArray(next)) choices.set(next);
      else p.select(next);
    });
  };
  return (
    <View class="gap-2 px-2" style={panelMotion()}>
      <Field label="GitHub 仓库" autoFocus placeholder="owner/repo#name" value={source()}
        description="输入 owner/repo 选择插件，或用 #名称@版本 固定某一版。"
        onChange={value => { source.set(value); choices.set([]); }} onSubmit={() => lookup()} />
      <If when={choices().length > 0}>
        <Explain>选择要安装的插件</Explain>
        <Each of={choices()}>{choice =>
          <Button variant="outline" label={choice()} disabled={!!loading()} onPress={() => lookup(choice())} />
        }</Each>
      </If>
      <If when={error()}><Text class="text-sm text-destructive px-3">{error()}</Text></If>
      <View class="flex-row gap-2 justify-end">
        <Button label="取消" size="lg" onPress={p.cancel} />
        <Button label={loading() || "查找插件"} variant="primary" disabled={!!loading() || !source().trim()}
          onPress={() => lookup()} />
      </View>
    </View>
  );
}

function Catalog(p: { add: () => void; select: (change: Change) => void }) {
  const review = (row: ReturnType<typeof rows>[number]) => {
    const pkg = row.pkg;
    if (!pkg) return;
    // A notification may outlive its short-lived approval ticket.
    if (githubOffer(pkg)) return search(pkg.source, next => {
      if (!Array.isArray(next)) p.select(next);
    });
    p.select({ kind: row.current ? "update" : "install", pkg });
  };
  return (
    <View style={panelMotion()}>
      <View class="flex-row items-center px-3 gap-1" style={{ flexWrap: "wrap" }}>
        <If when={github()} else={
          <Text class="text-sm text-secondary-foreground">{web ? "本机 Web 工作台" : "本机桌面客户端"}</Text>
        }>
          <Button label="从 GitHub 安装" variant="primary" disabled={!!loading()} onPress={p.add} />
          <If when={hasUpdates()}>
            <Button label="检查更新" size="lg" disabled={!!loading()} onPress={() => void checkUpdates()} />
          </If>
        </If>
        <View class="flex-1" />
        <Button label="刷新清单" icon="refresh-cw" size="lg" disabled={!!loading() || !available()}
          onPress={() => void refresh()} />
      </View>
      <If when={!available()}>
        <Explain>当前预览不支持动态安装，请打开已打包的工作台。</Explain>
      </If>
      <If when={configured() === false && !github()}>
        <Explain>请配置 PERI_EXTENSION_DIR 和 PERI_EXTENSION_ROOT 后启动本机服务。</Explain>
      </If>
      <If when={loading()}><Explain>{loading()}</Explain></If>
      <If when={error()}><Text class="text-sm text-destructive px-3">{error()}</Text></If>
      <If when={rejected() > 0}><Explain>{rejected() + " 个文件未通过验证，已跳过。"}</Explain></If>
      <If when={(configured() || github()) && !loading() && !rows().length}>
        <Empty icon="layers" title="暂无界面插件" detail={github() ? "从 GitHub 添加已签名的插件。"
          : "将签名的 .nshpkg 文件放入本机插件目录，然后刷新清单。"} />
      </If>
      <Each of={rows()} key={r => r.id}>
        {(item) => (
          <View>
            <Separator />
            <View class="gap-1 px-3">
              <Text class="text-base font-semibold text-foreground">{item().sub?.source || item().pkg?.name || item().id}</Text>
              <Text class="text-xs text-muted-foreground">{item().id}</Text>
              <If when={item().current}>
                {(current) => (
                  <Text class="text-sm text-secondary-foreground">
                    {(!item().running ? "未能启用" : isHidden(item().id) ? "本窗口已隐藏" : "已启用") + " · 构建 " + current().build}
                  </Text>
                )}
              </If>
              <If when={item().sub}>
                {(sub) => (
                  <View class="gap-1">
                    <If when={sub().failedSha256}>
                      <Text class="text-sm text-destructive">
                        {item().running ? "更新失败，已保留构建 " + item().current?.build + "，自动更新将跳过此包。" : "更新失败，请检查安装状态。"}
                      </Text>
                    </If>
                    <Policies value={sub().policy} change={policy => void changePolicy(item().id, policy)} />
                  </View>
                )}
              </If>
              <If when={item().pkg && (!item().current || item().pkg!.build > item().current!.build)}>
                <Text class="text-sm text-secondary-foreground">
                  {"可用版本 " + item().pkg!.version + " · 构建 " + item().pkg!.build}
                </Text>
              </If>
              <View class="flex-row gap-2" style={{ flexWrap: "wrap" }}>
                <If when={item().pkg && (configured() || github()) && (!item().current || item().pkg!.build > item().current!.build)}>
                  <Button variant="outline" size="lg" label={item().current ? "更新…" : "安装…"}
                    disabled={!!loading()}
                    onPress={() => void review(item())} />
                </If>
                <If when={item().running}>
                  <Button label={isHidden(item().id) ? "显示入口" : "隐藏入口"} disabled={!!loading()}
                    onPress={() => toggleVisibility(item().id)} />
                </If>
                <If when={item().current}>
                  {(current) => <Button label="卸载…" size="lg" disabled={!!loading()}
                    onPress={() => p.select({ kind: "remove", pkg: current() })} />}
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
  );
}

export function ExtensionCatalog() {
  const decision = signal<Change | undefined>(undefined);
  const adding = signal(false);
  effect(() => { untracked(() => { void refresh(); }); });
  const commit = (policy: Policy) => {
    const change = decision();
    if (!change || loading()) return;
    decision.set(undefined);
    void applyChange(change, policy);
  };
  return (
    <If when={decision()} else={
      <If when={adding()} else={<Catalog add={() => adding.set(true)} select={decision.set} />}>
        <GitHubInstall cancel={() => adding.set(false)}
          select={change => { adding.set(false); decision.set(change); }} />
      </If>
    }>
      {(change) => <Decision change={change()} cancel={() => decision.set(undefined)} commit={commit} />}
    </If>
  );
}
