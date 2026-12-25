import { resource, signal, Text, token, View } from "nsh";
import { post } from "../../client/http";
import { uid, type Member } from "../../domain";
import {
  agentDrafts, editAgents, projectDraft, selectTemplate, type AgentDraft, type ProjectTemplate,
} from "../../state/projectDraft";
import { phone } from "../../state/shell";
import { membersProblem } from "../../state/team";
import { data } from "../../state/workspace";
import { hover, row } from "../../ui/controls";
import { Button, Icon, IconButton, Input } from "../../ui/index";

type Catalog = { templates: ProjectTemplate[]; problems?: string[] };

function TemplatePicker() {
  const catalog = resource(async ({ signal }) => {
    const r = await post("templates", {}, signal);
    return r.json() as Promise<Catalog>;
  });
  const loaded = () => catalog.state() === "ready" ? catalog() : undefined;
  const error = () => catalog.state() === "errored" ? "模板暂时不可用，仍可手动添加 Agent。"
    : loaded()?.problems?.join("、");
  return (
    <View style={{ gap: 9 }}>
      <Text style={{ color: token("secondary-foreground"), fontSize: 13 }}>团队模板</Text>
      <View style={{ ...row, gap: 8, flexWrap: "wrap" }}>
        <Button label="自定义" icon={phone() ? undefined : "settings-2"} iconSize={15} variant="chip" shape="pill"
          height={phone() ? 40 : 36} paddingX={phone() ? 10 : 14} selected={!projectDraft().templateId} onPress={() => selectTemplate()} />
        <Each of={loaded()?.templates ?? []} key={(t) => t.id}>
          {(t) => <Button label={t().title} selected={projectDraft().templateId === t().id}
            icon={!phone() && projectDraft().templateId === t().id ? "check" : undefined}
            iconSize={15} height={phone() ? 40 : 36} paddingX={phone() ? 10 : 14}
            variant="chip" shape="pill" onPress={() => selectTemplate(t())} />}
        </Each>
        <If when={catalog.state() === "pending" || catalog.state() === "refreshing"}>
          <Text style={{ fontSize: 13, color: token("muted-foreground") }}>正在读取模板…</Text>
        </If>
      </View>
      <If when={error()}>
        <View style={{ ...row, gap: 8 }}>
          <Text style={{ flex: 1, color: token("secondary-foreground"), fontSize: 13, lineHeight: 20 }}>{error()}</Text>
          <Button label="重新读取" size="sm" onPress={() => catalog.refetch()} />
        </View>
      </If>
    </View>
  );
}

function AgentEditor(p: { item: AgentDraft; close: () => void }) {
  const update = (delta: Partial<Member>) => editAgents(agentDrafts().map((m) =>
    m.key === p.item.key ? { ...m, ...delta } : m));
  return (
    <View style={{ padding: 12, gap: 10, borderRadius: 12, backgroundColor: token("muted") }}>
      <View style={{ ...row, gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Input accessibilityLabel="成员名称" placeholder="Agent 名称" value={p.item.name} autoFocus
            onChange={(name) => update({ name })} style={{ height: 42, backgroundColor: token("background") }} />
        </View>
        <Button accessibilityLabel="设为项目首席" label="项目首席" icon={p.item.lead ? "check" : "git-branch"}
          selected={!!p.item.lead} shape="pill" variant="chip" height={36} onPress={() => update({ lead: !p.item.lead })} />
      </View>
      <Input accessibilityLabel="职责说明" value={p.item.role} multiline onChange={(role) => update({ role })}
        placeholder="负责哪些工作，如何核验和交付？" style={{ height: 86, backgroundColor: token("background") }} />
      <View style={{ ...row, gap: 8 }}>
        <Text style={{ flex: 1, fontSize: 12, lineHeight: 18, color: token("muted-foreground") }}>
          项目首席可向同组成员分派任务。
        </Text>
        <Button label="移除" onPress={() => editAgents(agentDrafts().filter((m) => m.key !== p.item.key))} tone="secondary" />
        <Button label="收起" icon="chevron-up" iconSize={14} variant="outline" onPress={p.close} />
      </View>
    </View>
  );
}

export function ProjectTeam() {
  const editing = signal("");
  const add = () => {
    const key = uid();
    editAgents([...agentDrafts(), { name: "", role: "", key, ...(!agentDrafts().length ? { lead: true } : {}) }]);
    editing.set(key);
  };
  return (
    <View style={{ marginHorizontal: 8, gap: 12, marginTop: 4, marginBottom: 4 }}>
      <TemplatePicker />
      <View style={{ ...row, justifyContent: "space-between", gap: 8 }}>
        <Text style={{ color: token("foreground"), fontSize: 15 }}>
          {agentDrafts().length ? "项目成员 · " + agentDrafts().length : "项目成员"}
        </Text>
        <Button label="添加 Agent" icon="plus" iconSize={15} variant="outline" height={phone() ? 42 : 34} onPress={add} />
      </View>
      <If when={!agentDrafts().length}>
        <Text style={{ fontSize: 13, lineHeight: 20, color: token("muted-foreground") }}>
          选择模板带入分工，也可以手动添加或稍后再组建团队。
        </Text>
      </If>
      <If when={agentDrafts().length}>
        <View style={{ borderTopWidth: 1, borderColor: token("border") }}>
          <Each of={agentDrafts()} key={(m) => m.key}>
            {(item) => (
              <If when={editing() === item().key} else={
                <View style={{ ...row, borderBottomWidth: 1, borderColor: token("border"), gap: 4 }}>
                  <View role="button" class={hover} accessibilityLabel={"编辑 " + item().name}
                    onPress={() => editing.set(item().key)}
                    style={{ ...row, flex: 1, gap: 10, paddingVertical: 11, paddingHorizontal: 4, borderRadius: 8 }}>
                    <View style={{ flex: 1, gap: 5 }}>
                      <View style={{ ...row, gap: 8 }}>
                        <Text style={{ fontSize: 15, color: token("foreground"), flexShrink: 1, numberOfLines: 1 }}>
                          {item().name || "未命名成员"}
                        </Text>
                        <If when={item().lead}>
                          <View style={{ ...row, gap: 4, backgroundColor: token("accent"), borderRadius: 6, paddingHorizontal: 7, height: 21 }}>
                            <Icon name="git-branch" size={12} tone="secondary" />
                            <Text style={{ fontSize: 12, color: token("secondary-foreground") }}>首席</Text>
                          </View>
                        </If>
                      </View>
                      <Text style={{ fontSize: 13, lineHeight: 19, color: token("muted-foreground"), numberOfLines: 2 }}>
                        {item().role || "添加职责说明"}
                      </Text>
                    </View>
                    <Icon name="pencil" size={15} tone="muted" />
                  </View>
                  <IconButton icon="x" accessibilityLabel={"移除 " + item().name} size={phone() ? 44 : 34}
                    iconSize={16} tone="muted" onPress={() => editAgents(agentDrafts().filter((m) => m.key !== item().key))} />
                </View>
              }>
                <AgentEditor item={item()} close={() => editing.set("")} />
              </If>
            )}
          </Each>
        </View>
      </If>
      <If when={membersProblem(agentDrafts())}>
        <Text style={{ fontSize: 13, color: token("destructive") }}>{membersProblem(agentDrafts())}</Text>
      </If>
    </View>
  );
}

export function TeamProgress() {
  const created = (name: string) => Object.values(data().sessions).some((s) =>
    s.project === projectDraft().projectId && s.member?.name === name.trim());
  return (
    <View style={{ marginHorizontal: 8, gap: 16 }}>
      <Text style={{ fontSize: 22, color: token("foreground") }}>{projectDraft().title}</Text>
      <Each of={agentDrafts()} key={(m) => m.key}>
        {(m) => <View style={{ ...row, gap: 10 }}>
          <Icon name={created(m().name) ? "circle-check" : "clock-3"} size={17} tone="secondary" />
          <Text style={{ fontSize: 15, color: token("foreground") }}>{m().name}</Text>
        </View>}
      </Each>
      <Text style={{ fontSize: 13, lineHeight: 20, color: token("muted-foreground") }}>
        每位成员都有独立会话。中途重试时只创建尚未就绪的成员。
      </Text>
    </View>
  );
}
