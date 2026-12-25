import { assigned, coordinated, delivery, dispatches, engaged, taskReview, workFor } from "../../state/dispatch";
import { uid } from "../../domain";
import { cleanup, computed, signal, Text, token, View } from "nsh";
import { delegate } from "../../chat/turn";
import { questId } from "../../chat/quest";
import { allProjects, visibleProjects, busy, data } from "../../state/workspace";
import { assignment, memberEditor, memberProblem, newMember, saveMember } from "../../state/team";
import { proposedWork, recipients, taskLinks } from "../../state/tasks";
import { newProject } from "../../state/projectDraft";
import { Explain, Section } from "../../ui/form";
import { Button, Field, ListItem, Separator } from "../../ui/index";
import { row } from "../../ui/controls";

export function MemberForm() {
  const { project, id } = memberEditor();
  const existing = data().sessions[id]?.member;
  const name = signal(existing?.name ?? "");
  const role = signal(existing?.role ?? "");
  const lead = signal(existing?.lead ?? false);
  const problem = () => memberProblem(project, id, name(), role());
  const save = () => void saveMember({ name: name(), role: role(), ...(lead() ? { lead: true } : {}) });
  return (
    <View>
      <Explain>{allProjects().find((p) => p.id === project)?.title + (id ? " · 保留现有会话与历史" : " · 每位成员拥有独立会话")}</Explain>
      <Field label="成员名称" placeholder="例如，质量与发布工程师" value={name()} onChange={name.set} autoFocus />
      <Field label="职责说明" placeholder="说明这个岗位负责什么、如何交付（可选）" multiline value={role()} onChange={role.set} />
      <ListItem label="设为项目首席" detail="可以向同一项目的其他会话分派任务" icon="git-branch"
        selected={lead()} onPress={() => lead.update((v) => !v)} />
      <If when={!!name() && problem()}><Explain>{problem()}</Explain></If>
      <Button variant="primary" label={id ? "保存成员" : "创建成员"} disabled={!!problem() || busy() || assigned(id)}
        onPress={save} style={{ marginHorizontal: 8, marginTop: 12 }} />
    </View>
  );
}

export function AssignmentForm() {
  const { from, input, answer, to } = assignment()!;
  cleanup(() => assignment.set(undefined));
  const choices = computed(() => recipients(from));
  const selected = signal(to ?? "");
  const filter = signal("");
  const edits = signal<Record<string, string>>({});
  const title = (id: string) => allProjects().find((p) => p.id === id)?.title ?? "";
  const options = computed(() => {
    const names = new Map<string, number>(), sent = new Map<string, number>();
    for (const t of choices()) names.set(t.title, (names.get(t.title) ?? 0) + 1);
    for (const task of taskLinks()) {
      if (task.from === from && task.quest === input.turnId && !delivery(task.turn)?.supersededBy) sent.set(task.to, (sent.get(task.to) ?? 0) + 1);
    }
    return choices().map((t) => ({
      id: t.id, name: t.title, project: title(t.project),
      proposal: names.get(t.title) === 1 ? (proposedWork(answer, t.title, sent.get(t.id)) || proposedWork(answer, t.title)) : "",
      existing: sent.get(t.id) ?? 0,
    }));
  });
  const target = computed(() => options().find((t) => t.id === selected()));
  const results = computed(() => options().filter((t) => (t.project + " " + t.name).toLowerCase().includes(filter().trim().toLowerCase())));
  const text = () => edits()[selected()] ?? (target()?.proposal || input.text);
  const parent = workFor(input.turnId);
  const inherited = parent?.to === from && parent.review === true;
  const replaces = signal("");
  const blocked = computed(() => {
    if (!inherited || workFor(input.turnId)?.state !== "children") return [];
    return dispatches().filter((r) => r.parent === parent.turn && r.from === from && r.to === selected() &&
      !r.supersededBy && (r.state === "failed" || r.state === "cancelled"));
  });
  const stale = () => !!replaces() && !blocked().some((r) => r.turn === replaces());
  const mode = signal<"wake" | "review" | "none">(inherited ? "review" : "none");
  const toggle = (value: "wake" | "review") => mode.update((old) => old === value ? "none" : value);
  const occupied = () => engaged(selected());
  // Reuse the confirmation key if the HTTP acknowledgement was lost.
  let attempt: { key: string; id: string } | undefined;
  const submit = () => {
    if (stale()) return;
    const key = JSON.stringify([selected(), text(), mode(), replaces()]);
    if (attempt?.key !== key) attempt = { key, id: uid() };
    void delegate(from, input.turnId!, selected(), text(), {
      id: attempt.id, wake: mode() === "wake", review: mode() === "review", replaces: replaces() || undefined,
    });
  };
  return (
    <View>
      <View style={{ marginHorizontal: 10, marginBottom: 7, gap: 4 }}>
        <Text style={{ color: token("muted-foreground"), fontSize: 12 }}>{"Quest · " + questId(input.turnId!)}</Text>
        <Text style={{ color: token("foreground"), fontSize: 15, lineHeight: 23, numberOfLines: 2 }}>
          {input.text || input.files?.join("、")}
        </Text>
      </View>
      <Separator />
      <If when={!target()} else={
        <View>
          <View style={{ ...row, paddingHorizontal: 9, gap: 8, marginVertical: 10 }}>
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: token("foreground"), fontSize: 15, numberOfLines: 1 }}>{target()?.name}</Text>
              <Text style={{ color: token("muted-foreground"), fontSize: 13, numberOfLines: 1 }}>{target()?.project}</Text>
            </View>
            <Button label="更换成员" disabled={busy()} icon="undo-2" iconSize={14}
              onPress={() => { replaces.set(""); selected.set(""); }} />
          </View>
          <Field label="任务内容" multiline value={text()} onChange={(v) => !busy() && edits.update((old) => ({ ...old, [selected()]: v }))}
            description="只发送上面的文字。成员使用自己的项目说明和会话历史。" />
          <If when={target()?.existing && !blocked().length}><Explain>这个 Quest 已派给该成员，再次确认会新建一项任务。</Explain></If>
          <If when={blocked().length}>
            <Explain>默认新建独立任务。如需替换一项受阻的子任务，请选中对应记录。原记录仍可查看。</Explain>
            <Each of={blocked()} key={(r) => r.turn}>
              {(r) => <ListItem label={"替换受阻任务" + (blocked().length > 1 ? " · " + r().turn.slice(-8) : "")}
                detail={(r().state === "failed" ? "失败" : "已停止") + " · " + (r().summary || r().turn.slice(-8))}
                selected={replaces() === r().turn} disabled={busy()} icon="rotate-ccw"
                onPress={() => replaces.set(replaces() === r().turn ? "" : r().turn)} />}
            </Each>
          </If>
          <If when={stale()}>
            <ListItem label="清除已失效的替换选择" detail="受阻任务已更新，请重新核对" onPress={() => replaces.set("")} />
          </If>
          <If when={coordinated()}>
            <ListItem label="完成后唤醒首席" icon="message-square" selected={mode() === "wake"} disabled={busy() || inherited}
              detail={mode() === "wake" ? "已开启 · 首席收到结果后自动汇总一次" : "关闭 · 不自动汇总"}
              onPress={() => toggle("wake")} />
            <If when={taskReview()}>
              <ListItem label="逐级自动验收" icon="circle-check" selected={mode() === "review"} disabled={busy() || inherited}
                detail={mode() === "review" ? (inherited ? "沿用上级设置" : "已开启") + " · 等子任务完成后由上级验收，可能额外调用模型返工"
                  : "关闭 · 开启后由上级逐级验收，可要求返工，会额外调用模型"}
                onPress={() => toggle("review")} />
              <Explain>成员遇到阻碍可向直接上级追问，会额外调用模型。权限和普通问题仍由你确认。</Explain>
            </If>
            <If when={occupied()}><Explain>这位成员正在工作，确认后将按顺序执行。</Explain></If>
          </If>
          <Button label="确认分派" variant="primary" onPress={submit} disabled={stale() || !text().trim() || (!coordinated() && occupied()) || busy()}
            style={{ marginHorizontal: 8, marginTop: 10 }} />
        </View>
      }>
        <If when={options().length > 6}>
          <Field label="搜索成员" value={filter()} onChange={filter.set} placeholder="输入项目或成员名称" />
        </If>
        <Section title="选择接收任务的会话" />
        <Each of={results()} key={(t) => t.id}>
          {(t) => <ListItem label={t().name} icon="message-square"
            detail={[t().project, t().existing ? "已分派 " + t().existing + " 项" : "", t().proposal].filter(Boolean).join(" · ")}
            onPress={() => selected.set(t().id)} />}
        </Each>
        <If when={!results().length && options().length}><Explain>没有匹配的成员。</Explain></If>
        <If when={!options().length}>
          <Explain>先在项目下创建成员，再从这条 Quest 分派任务。</Explain>
          <Each of={visibleProjects().filter((p) => data().sessions[from]?.chief || p.id === data().sessions[from]?.project)}>
            {(p) => <ListItem label={"在 " + p().title + " 新建成员"} icon="plus" onPress={() => newMember(p().id)} />}
          </Each>
          <If when={!visibleProjects().length}><ListItem label="新建项目" icon="folder-plus" onPress={newProject} /></If>
        </If>
      </If>
      <If when={busy() || (!coordinated() && occupied())}><Explain>{busy() ? "正在准备会话…" : "这位成员正在执行任务，请选择其他成员。"}</Explain></If>
    </View>
  );
}
