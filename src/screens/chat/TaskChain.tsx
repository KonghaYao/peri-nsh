import { cleanup, computed, effect, Scroll, signal, Text, token, untracked, View, windowSize } from "nsh";
import { readPage, type History } from "../../chat/history";
import { activeTurn } from "../../chat/turn";
import { taskStatus, taskSummary } from "../../chat/taskStatus";
import { openThread } from "../../chat/navigation";
import { questId } from "../../chat/quest";
import type { Message, TaskLink } from "../../domain";
import { draft, edit } from "../../state/drafts";
import { canAssign, thread } from "../../state/sessions";
import { delivery, dispatchError, returnFor, updateDispatch } from "../../state/dispatch";
import { close, fail, show } from "../../state/shell";
import { assignQuest, selectedTask } from "../../state/team";
import { chain, markTask, participant, person, taskLinks, proposedWork, recipients } from "../../state/tasks";
import { current, data, epoch, flush, histories } from "../../state/workspace";
import { hover, row } from "../../ui/controls";
import { Button, Icon, ListItem } from "../../ui/index";
import { Explain, Section } from "../../ui/form";
import { DisclosureArrow } from "../../ui/motion";

function taskName(task: TaskLink) {
  return (task.from === current() ? "派给 " + person(task.to) : "来自 " + person(task.from));
}
function resultNotice(task: TaskLink) {
  const row = delivery(task.turn);
  if (row?.from !== current()) return "";
  switch (row.returnState) {
    case "unread": return "新结果";
    case "submitting":
    case "queued": return "待唤醒";
    case "active": return "汇总中";
    case "waiting": return "汇总待处理";
    case "completed": return "已汇总";
    case "failed": return "回报失败";
    case "cancelled": return "汇总已停止";
    case "unknown": return "回报待核实";
    default: return "";
  }
}
function showTask(task: TaskLink) {
  selectedTask.set(task);
  show("task");
}

// A suggestion has no task id, status or side effect. Clicking opens the same
// editable confirmation as the header action. Only real cross-session turns
// receive a receipt, scoped by both sender session and input id.
export function QuestTasks(p: { input: Message; reply: Message }) {
  const sent = computed(() => chain().filter((t) => t.from === current() && t.quest === p.input?.turnId));
  function resultLabel(task: TaskLink) {
    const repeated = sent().filter((t) => t.to === task.to).length > 1;
    return "查看分派结果 " + person(task.to) + (repeated ? " · " + taskStatus(task) + " · " + taskSummary(task) : "");
  }
  const proposed = computed(() => {
    if (!canAssign() || returnFor(p.input?.turnId) || !p.reply || p.reply.failed || !p.reply.text.includes("分派给【")) return [];
    const names = recipients(current()).filter((t) => data().sessions[t.id].member);
    const counts = new Map<string, number>();
    for (const t of names) counts.set(t.title, (counts.get(t.title) ?? 0) + 1);
    return names.filter((t) => counts.get(t.title) === 1 && !sent().some((task) => task.to === t.id) &&
      proposedWork(p.reply.text, t.title));
  });
  return (
    <If when={sent().length || proposed().length}>
      <View style={{ ...row, flexWrap: "wrap", gap: 7, paddingBottom: 14 }}>
        <Each of={sent()} key={(task) => task.turn}>
          {(task) => <Button label={person(task().to) + " · " + taskStatus(task())} accessibilityLabel={resultLabel(task())}
            variant="outline" shape="pill" size="sm" tone="secondary" style={{ maxWidth: "100%" }}
            icon={task().status === "completed" ? "circle-check" : "git-branch"} onPress={() => showTask(task())} />}
        </Each>
        <Each of={proposed()} key={(t) => t.id}>
          {(t) => <Button label={"分派给 " + t().title} icon="git-branch" size="sm" tone="secondary" variant="outline"
            style={{ maxWidth: "100%" }} shape="pill" onPress={() => assignQuest(p.input, p.reply, t().id)} />}
        </Each>
      </View>
    </If>
  );
}

export function TaskChain() {
  const open = signal(false);
  effect(() => { current(); epoch(); open.set(false); });
  const latest = computed(() => thread()?.messages.findLast((m) => m.role === "user" && !!m.turnId && !returnFor(m.turnId)));
  const unread = computed(() => chain().filter((t) => resultNotice(t) === "新结果").length);
  const count = computed(() => chain().filter((t) => t.status === "completed").length);
  return (
    <If when={current() && (canAssign() || chain().length)}>
      <View testID="task-chain" style={{ marginBottom: 8, borderWidth: 1, borderColor: token("border"), borderRadius: 13, paddingHorizontal: 5 }}>
        <View style={{ ...row, height: 42 }}>
          <View role="button" accessibilityLabel="任务链" class={hover} accessibilityState={{ expanded: open() }}
            onPress={() => open.update((v) => !v)}
            style={{ ...row, gap: 8, height: 36, borderRadius: 9, flex: 1, paddingHorizontal: 6 }}>
            <DisclosureArrow open={open()} size={14} />
            <Icon name="git-branch" tone="secondary" size={15} />
            <Text style={{ fontSize: 14, color: token("foreground") }}>任务链</Text>
            <Text style={{ fontSize: 12, color: token("muted-foreground"), flex: 1, numberOfLines: 1 }}>
              {chain().length ? count() + " / " + chain().length + " 已完成" : "0"}
            </Text>
          </View>
          <If when={unread()}>
            <Text style={{ fontSize: 12, color: token("link") }}>{unread() + " 项新结果"}</Text>
          </If>
          <If when={canAssign() && latest()}>
            <Button label="分派任务" icon="plus" iconSize={15} textSize={13} tone="secondary"
              onPress={() => assignQuest(latest()!)} />
          </If>
        </View>
        <If when={dispatchError()}><Explain>{dispatchError()}</Explain></If>
        <If when={open()}>
          <Scroll style={{ maxHeight: Math.min(200, windowSize().height * 0.22) }} contentStyle={{ paddingBottom: 5 }}>
            <If when={!chain().length}><Explain>发送需求后，从 Quest 选择成员并确认分派。</Explain></If>
            <Each of={chain()} key={(t) => t.turn}>
              {(t) => (
                <View class={hover} role="button" accessibilityLabel={"查看任务 · " + taskName(t())}
                  onPress={() => showTask(t())} style={{ ...row, gap: 10, borderRadius: 9, paddingHorizontal: 10, height: 49 }}>
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={{ fontSize: 14, color: token("foreground"), numberOfLines: 1 }}>{taskName(t())}</Text>
                    <Text style={{ fontSize: 12, color: token("muted-foreground"), numberOfLines: 1 }}>
                      {questId(t().quest) + "   ·   " + taskSummary(t())}
                    </Text>
                  </View>
                  <If when={resultNotice(t())}>
                    <Text style={{ fontSize: 12, color: token("link") }}>{resultNotice(t())}</Text>
                  </If>
                  <Text style={{ fontSize: 13, color: t().status === "failed" ? token("destructive") : token("secondary-foreground") }}>
                    {taskStatus(t())}
                  </Text>
                  <Icon name="chevron-right" size={15} tone="muted" />
                </View>
              )}
            </Each>
          </Scroll>
        </If>
      </View>
    </If>
  );
}

type TaskPage = History & { taskStatus: "active" | "completed" | "cancelled" | "failed" };

export function TaskDetail() {
  const task = selectedTask()!;
  const target = task.from === current() ? task.to : task.from;
  const row = computed(() => taskLinks().find((t) => t.turn === task.turn));
  const messages = signal<Message[]>([]);
  const error = signal("");
  const pending = signal(false);
  const running = () => activeTurn(task.to) === task.turn;
  const receipt = () => delivery(task.turn);
  const queued = () => receipt()?.state === "queued" || receipt()?.state === "submitting";
  const cancel = async () => {
    try {
      await updateDispatch("cancel", { turn: task.turn });
      if (selectedTask() === task) close();
    } catch (e) { fail(e); }
  };
  const lines = () => running() ? histories()[task.to]?.messages : messages();
  const fullPrompt = () => lines()?.find((m) => m.turnId === task.turn && m.role === "user")?.text;
  const prompt = () => fullPrompt() ?? receipt()?.summary;
  const reply = () => lines()?.find((m) => m.turnId === task.turn && m.role === "assistant")?.text;
  const controller = new AbortController();
  cleanup(() => controller.abort());
  async function load() {
    const generation = epoch();
    const record = row();
    if (pending() || running() || queued() || !record || !participant(task.to)) return;
    if (receipt() && (record.status === "failed" || record.status === "cancelled") && receipt()?.reason) return;
    pending.set(true);
    error.set("");
    try {
      const result = await readPage<TaskPage>("load", task.to, { taskTurn: task.turn }, controller);
      if (controller.signal.aborted || generation !== epoch() || row() !== record || running()) return;
      if (result.turnId !== task.turn || !["active", "completed", "cancelled", "failed"].includes(result.taskStatus) ||
        result.messages.some((m) => m.turnId !== task.turn)) throw Error("任务记录不匹配");
      messages.set(result.messages);
      if (current() === task.from && receipt()?.returnState === "unread")
        void updateDispatch("read", { turn: task.turn }).catch(fail);
      markTask(task.to, task.turn, result.taskStatus);
      void flush();
    } catch (e) {
      error.set(controller.signal.aborted ? "读取超时，请重新打开任务" : String(e));
    } finally {
      pending.set(false);
    }
  }
  const live = computed(() => running() || queued() || receipt()?.state === "active" || receipt()?.state === "waiting");
  effect(() => {
    if (!live()) untracked(() => void load());
  });
  function quote() {
    const source = person(task.to) + " · " + questId(task.quest);
    const content = [source, prompt(), reply()].filter(Boolean).join("\n");
    edit({ text: [draft().text, "> " + content.replace(/\n/g, "\n> ") + "\n\n"].filter(Boolean).join("\n\n") });
    close();
  }
  return (
    <View>
      <Explain>{person(task.from) + " → " + person(task.to) + "　·　" + taskStatus(row() ?? task)}</Explain>
      <Explain>{"Quest · " + questId(task.quest) + "　/　Task · " + task.turn.slice(-8)}</Explain>
      <If when={receipt()?.parent}><Explain>{"上级任务 · " + receipt()?.parent?.slice(-8)}</Explain></If>
      <If when={receipt()?.reason}><Explain>{receipt()?.reason}</Explain></If>
      <If when={resultNotice(task)}><Explain>{resultNotice(task)}</Explain></If>
      <If when={pending()}><Explain>正在读取任务…</Explain></If>
      <If when={receipt()?.state === "queued" && task.from === current()}>
        <ListItem label="撤销排队任务" icon="undo-2" onPress={() => void cancel()} />
      </If>
      <If when={error()}><Explain>{error()}</Explain></If>
      <If when={prompt()}>
        <Section title={fullPrompt() ? "任务内容" : "任务摘要"} />
        <Text style={{ marginHorizontal: 12, fontSize: 15, lineHeight: 24, color: token("foreground"), userSelect: "text" }}>{prompt()}</Text>
      </If>
      <If when={reply()}>
        <Section title="执行结果" />
        <Text style={{ marginHorizontal: 12, fontSize: 15, lineHeight: 24, color: token("foreground"), userSelect: "text" }}>{reply()}</Text>
      </If>
      <If when={participant(target) && !participant(target)?.archived}>
        <ListItem label={"打开 " + person(target) + " 的会话"} icon="message-square" onPress={() => openThread(target)} />
      </If>
      <If when={reply() && current() === task.from}>
        <Button variant="primary" label="引用结果到输入框" icon="text-quote" iconSize={16} onPress={quote} style={{ marginHorizontal: 8 }} />
      </If>
    </View>
  );
}
