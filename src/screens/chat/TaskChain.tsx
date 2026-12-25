import { cleanup, computed, effect, Scroll, signal, Text, token, untracked, View, windowSize } from "nsh";
import { readPage, type History } from "../../chat/history";
import { activeTurn } from "../../chat/turn";
import { taskStatus, taskSummary } from "../../chat/taskStatus";
import { openThread } from "../../chat/navigation";
import { questId } from "../../chat/quest";
import type { Message, TaskLink } from "../../domain";
import { draft, edit } from "../../state/drafts";
import { canAssign, thread } from "../../state/sessions";
import { canDelegateFrom, conversationText, delivery, dispatchError, exchangeFor, questionStatusText, updateDispatch } from "../../state/dispatch";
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
    if (!canAssign() || !canDelegateFrom(p.input?.turnId) || !p.reply || p.reply.failed || !p.reply.text.includes("分派给【")) return [];
    const names = recipients(current()).filter((t) => data().sessions[t.id].member);
    const counts = new Map<string, number>();
    for (const t of names) counts.set(t.title, (counts.get(t.title) ?? 0) + 1);
    return names.filter((t) => counts.get(t.title) === 1 && proposedWork(p.reply.text, t.title,
      sent().filter((task) => task.to === t.id && !delivery(task.turn)?.supersededBy).length));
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
  const latest = computed(() => thread()?.messages.findLast((m) => m.role === "user" && !exchangeFor(m.turnId)));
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
          <If when={canAssign() && canDelegateFrom(latest()?.turnId)}>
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
  const receipt = () => delivery(task.turn);
  // One final answer belongs to the entire CEO request, even if there
  // were multiple direct reports. A leaf still shows its own work.
  const finalTurn = computed(() => {
    const item = receipt();
    if (!item?.autonomous || item.parent || !item.root || !item.children?.total || item.state !== "completed") return;
    return taskLinks().map(t => delivery(t.turn)).find(t =>
      t?.root === item.root && t?.from === task.from && t?.returnState === "completed" && t?.returnId)?.returnId;
  });
  const resultTurn = () => finalTurn() || work();
  const work = () => receipt()?.workId ?? task.turn;
  const running = () => activeTurn(task.to) === work();
  const children = () => receipt()?.children;
  const dependents = computed(() => taskLinks().filter((t) => {
    const child = delivery(t.turn);
    return child?.parent === task.turn && !child.supersededBy;
  }));
  const stopping = () => receipt()?.state === "children" || receipt()?.state === "paused" ||
    (receipt()?.state === "reviewing" && ["queued", "unknown"].includes(receipt()?.audit?.phase ?? ""));
  const changing = signal(false);
  const act = async (method: "cancel" | "resume", waive?: string) => {
    if (changing()) return;
    changing.set(true);
    try {
      await updateDispatch(method, { turn: task.turn, ...(waive && { waive }) });
      if (selectedTask() === task) close();
    } catch (e) { fail(e); }
    finally { changing.set(false); }
  };
  const lines = () => running() ? histories()[task.to]?.messages : messages();
  const fullPrompt = () => lines()?.find((m) => m.turnId === task.turn && m.role === "user")?.text;
  const prompt = () => fullPrompt() ?? receipt()?.summary;
  const reply = () => {
    const message = lines()?.find((m) => m.turnId === resultTurn() && m.role === "assistant");
    return message ? conversationText(message) : undefined;
  };
  let controller: AbortController | undefined;
  cleanup(() => controller?.abort());
  async function read(turn: string, request: AbortController) {
    const owner = turn === finalTurn() ? task.from : task.to;
    const result = await readPage<TaskPage>("load", owner, { taskTurn: turn }, request);
    if (result.turnId !== turn || !["active", "completed", "cancelled", "failed"].includes(result.taskStatus) ||
      result.messages.some((m) => m.turnId !== turn)) throw Error("任务记录不匹配");
    return result;
  }
  async function load(id: string, request: AbortController) {
    const generation = epoch();
    if (!row() || !participant(task.to)) return;
    if (receipt() && (row()?.status === "failed" || row()?.status === "cancelled") && receipt()?.reason) return;
    pending.set(true);
    try {
      const result = await read(id, request);
      if (request.signal.aborted || generation !== epoch() || !row() || resultTurn() !== id || running()) return;
      messages.set(result.messages);
      markTask(task.to, task.turn, result.taskStatus);
      void flush();
      // Keep the initial prompt even when showing a revision or the CEO's final report.
      if (id !== task.turn) {
        const initial = await read(task.turn, request);
        if (!request.signal.aborted && generation === epoch() && resultTurn() === id)
          messages.set([...initial.messages.filter((m) => m.role === "user"), ...result.messages]);
      }
    } catch (e) {
      if (controller === request) error.set(request.signal.aborted ? "读取超时，请重新打开任务" : String(e));
    } finally {
      if (controller === request) pending.set(false);
    }
  }
  const readable = computed(() => running() || ["queued", "submitting", "active", "waiting"].includes(receipt()?.state ?? "") ? "" : resultTurn());
  effect(() => {
    const id = readable();
    untracked(() => {
      controller?.abort();
      controller = undefined;
      messages.set([]);
      pending.set(false);
      error.set("");
      if (id) {
        controller = new AbortController();
        void load(id, controller);
      }
    });
  });
  const unread = computed(() => current() === task.from && receipt()?.returnState === "unread" &&
    messages().some((m) => m.turnId === work()));
  effect(() => {
    if (unread()) untracked(() => void updateDispatch("read", { turn: task.turn }).catch(fail));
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
      <If when={receipt()?.autonomous}><Explain>由首席自主分派</Explain></If>
      <If when={receipt()?.parent}><Explain>{"上级任务 · " + receipt()?.parent?.slice(-8)}</Explain></If>
      <If when={receipt()?.review}>
        <Explain>{"逐级自动验收" + (receipt()?.reworks ? " · 已返工 " + receipt()?.reworks + " 次" : "")}</Explain>
      </If>
      <If when={receipt()?.ask}>
        <Section title={"成员追问 · " + questionStatusText(receipt())} />
        <Explain>{receipt()?.ask?.question}</Explain>
      </If>
      <If when={children()?.total || children()?.missing}>
        <Section title={"子任务 · " + children()?.passed + " / " + children()?.total + " 已通过"} />
        <If when={children()?.missing}><Explain>{children()?.missing + " 项建议尚未确认分派"}</Explain></If>
        <If when={children()?.blocked}><Explain>{children()?.blocked + " 项受阻，请先处理子任务"}</Explain></If>
        <Each of={dependents()} key={(t) => t.turn}>
          {(t) => <ListItem label={person(t().to) + " · " + taskStatus(t())} icon="git-branch"
            detail={taskSummary(t())} onPress={() => openThread(t().to)} />}
        </Each>
      </If>
      <If when={receipt()?.conclusion}>
        <Section title="验收意见" />
        <Explain>{receipt()?.conclusion}</Explain>
      </If>
      <If when={receipt()?.evidence}>
        <Section title="验收依据" />
        <Explain>{receipt()?.evidence}</Explain>
      </If>
      <If when={receipt()?.reason}><Explain>{receipt()?.reason}</Explain></If>
      <If when={resultNotice(task)}><Explain>{resultNotice(task)}</Explain></If>
      <If when={pending()}><Explain>正在读取任务…</Explain></If>
      <If when={receipt()?.state === "queued" && task.from === current()}>
        <ListItem label="撤销排队任务" icon="undo-2" disabled={changing()} onPress={() => void act("cancel")} />
      </If>
      <If when={receipt()?.state === "paused"}>
        <ListItem label="重新验收" icon="refresh-cw" disabled={changing()}
          detail="使用最新交付结果再验收一次，可能额外调用模型" onPress={() => void act("resume")} />
      </If>
      <If when={receipt()?.state === "children" && children()?.missing}>
        <ListItem label="放弃未确认的分派建议" icon="undo-2" disabled={changing()}
          detail="仍等待已分派的子任务，全部通过后再验收" onPress={() => void act("resume", work())} />
      </If>
      <If when={stopping()}>
        <ListItem label="取消验收" icon="undo-2" disabled={changing()} detail="停止这项任务的验收，已分派的子任务继续执行"
          onPress={() => void act("cancel")} />
      </If>
      <If when={error()}><Explain>{error()}</Explain></If>
      <If when={prompt()}>
        <Section title={fullPrompt() ? "任务内容" : "任务摘要"} />
        <Text style={{ marginHorizontal: 12, fontSize: 15, lineHeight: 24, color: token("foreground"), userSelect: "text" }}>{prompt()}</Text>
      </If>
      <If when={reply()}>
        <Section title={finalTurn() ? "首席交付" : work() === task.turn ? "执行结果" : "最新返工结果"} />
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
