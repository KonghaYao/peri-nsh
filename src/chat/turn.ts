import { createHash } from "crypto";
import { batch, computed, lifecycle, signal } from "nsh";
import { post, api, ensureSession } from "../client/api";
import { loadTail, refreshSessions } from "./history";
import { createLineDecoder } from "./stream-lines";
import { fitsInput } from "../../shared/input-size.mjs";
import { chatInput, legacyChatInput } from "../../shared/chat-input.mjs";
import { uid, type Draft, type Message, type ToolEntry, type ToolTodo, type Usage } from "../domain";
import {
  activeThread,
  storageError,
  sources as projectSources,
  busy,
  current,
  change,
  data,
  histories,
  navigate,
  project,
  flush,
  epoch,
  setActiveThread,
  setBusy,
} from "../state/workspace";
import { drawer, tell, chatCovered, fail, show, close, visit } from "../state/shell";
import { attached, attachedSources, queued, draft, draftKey, edit } from "../state/drafts";
import {
  appendStreaming,
  livePlan,
  liveThought,
  liveTools,
  liveUsage,
  setLivePlan,
  setLiveStartedAt,
  setLiveThought,
  setLiveTools,
  setLiveUsage,
  setStatus,
  setStreaming,
  streaming,
  updateLiveThought,
  updateLiveTools,
} from "../state/live";
import { instructionsFor, markTask, recipients, rememberTask, taskLinks } from "../state/tasks";
import { mergeHistory, updateHistory, thread, isChief } from "../state/sessions";

type Permission = {
  type: "permission";
  title: string;
  input?: unknown;
  requestId: string;
  options: { id: string; name: string; kind: string }[];
};
export type Question = {
  type: "question";
  title: string;
  requestId: string;
  questions: {
    id: string;
    title: string;
    description?: string;
    multiple: boolean;
    options: { value: string; label: string; description?: string }[];
  }[];
};
type Action = Permission | Question;
type ToolFrame = ToolEntry & { type: "tool"; phase: "start" | "end" };
type Event =
  | Action
  | ToolFrame
  | { type: "session"; sessionId: string; existing?: boolean }
  | { type: "delta"; text: string }
  | { type: "thought"; text: string; replace?: boolean }
  | { type: "plan"; entries: ToolTodo[] }
  | ({ type: "usage" } & Usage)
  | { type: "status"; text: string; requestId?: string }
  | { type: "error"; error: string; code?: string }
  | { type: "done"; sessionId: string; text: string; stopReason: string };
type Turn = {
  id: string;
  turnId: string;
  controller: AbortController;
  ready: boolean;
  existing?: boolean;
  retryAsNew?: boolean;
  stopping: boolean;
  stopError?: string;
  timeout?: number;
};
const preparingKey = signal("");
export const preparing = computed(() => preparingKey() === draftKey());
let preparation: AbortController | undefined;
const creations = new WeakMap<Draft, string>();
function creationFor(d: Draft) {
  const key = creations.get(d) ?? String(Date.now()).padStart(13, "0") + "-" + uid();
  creations.set(d, key);
  return key;
}
// Only cancel our wait. Another view can still need the same history or save.
async function prerequisite<T>(task: Promise<T>, signal: AbortSignal): Promise<T | false> {
  if (signal.aborted) return false;
  let release!: () => void;
  const cancelled = new Promise<false>((resolve) => { release = () => resolve(false); });
  signal.addEventListener("abort", release, { once: true });
  try {
    return await Promise.race([task, cancelled]);
  } finally {
    signal.removeEventListener("abort", release);
  }
}
export function cancelPreparation() {
  preparation?.abort();
  tell("已取消发送，草稿已保留");
}
let active: Turn | undefined;
const pending = signal<Action | null>(null);
const runningId = signal("");
export const activeTurn = () => runningId();
export const waitingFor = computed(() => pending()?.type === "permission" ? "待确认" :
  pending()?.type === "question" ? "待回答" : "");
// The BFF serializes required actions. Navigating away hides a prompt without
// responding to it; returning to the owning conversation re-opens it.
export const ask = computed(() => (activeThread() && current() === activeThread() ? pending() : null));
const answeringState = signal(false);
/** Whether an approval or answer is being submitted (tracked where it is read). */
export const answering = () => answeringState();
/** Records whether an approval or answer is being submitted. */
export function setAnswering(next: boolean) {
  answeringState.set(next);
}
let recovery: { draft: Draft; key: string; generation: number } | undefined;
// Only a deliberate enqueue during this visit grants permission to send after
// the current turn. A restored queue is always a draft awaiting user input.
const automatic = signal<{ item: Draft; page: number; generation: number } | null>(null);
export const willAutoSend = computed(() => {
  const next = automatic();
  return !!next && next.item === queued() && next.generation === epoch() && next.page === visit()
    && current() === activeThread() && !chatCovered() && !pending() && !answering()
    && !storageError() && lifecycle() === "active";
});
export function rejectRemovedTools(text: string) {
  if (text.trim() !== "/tools") return false;
  tell("已移除，请用 /mcp");
  return true;
}
export function enqueue() {
  if (!active || active.id !== current() || chatCovered() || ask()) return;
  if (rejectRemovedTools(draft().text)) return;
  if (active.stopping) return tell("正在停止，草稿已保留");
  if (queued()) return tell("本次会话已有待发消息");
  const item = draft();
  if (!item.text.trim() && !item.sources.length) return tell("请输入消息或添加文件");
  if (attached().length !== item.sources.length) return tell("附件已失效，请重新选择");
  const key = draftKey(), drafts = { ...data().drafts };
  delete drafts[key];
  batch(() => {
    change({ drafts, queued: { ...data().queued, [key]: item } });
    automatic.set({ item, page: visit(), generation: epoch() });
  });
  void flush();
}
function withoutQueued(key: string) {
  const next = { ...data().queued };
  delete next[key];
  return next;
}
function removeQueued(restore: boolean) {
  const item = queued(), key = draftKey();
  if (!item) return;
  if (restore && (draft().text || draft().sources.length)) return tell("编辑框里已有草稿，请先清空再取回");
  if (automatic()?.item === item) automatic.set(null);
  change({
    queued: withoutQueued(key),
    ...(restore ? { drafts: { ...data().drafts, [key]: item } } : {}),
  });
  void flush();
}
export function takeBack() {
  removeQueued(true);
}
export function cancelQueued() {
  removeQueued(false);
}
const sameDraft = (a: Draft, b: Draft) =>
  a.text === b.text && JSON.stringify(a.sources) === JSON.stringify(b.sources) && a.model === b.model;
export function recover(snapshot: Draft, overwrite = false) {
  if (!overwrite && (draft().text || draft().sources.length || draft().model) && !sameDraft(draft(), snapshot)) {
    recovery = { draft: snapshot, key: draftKey(), generation: epoch() };
    show("restore");
    return;
  }
  const sources = snapshot.sources.filter((id) => projectSources().some((s) => s.id === id));
  edit({ ...snapshot, sources, unconfirmed: snapshot.unconfirmed });
  close();
  void flush();
  tell(sources.length === snapshot.sources.length ? "已恢复输入" : "部分资料已删除或更改，已恢复其余内容");
}
export function confirmRecovery() {
  if (recovery?.key === draftKey() && recovery.generation === epoch()) recover(recovery.draft, true);
  recovery = undefined;
}

function applyTool({ type: _type, phase: _phase, ...frame }: ToolFrame) {
  updateLiveTools((list) => {
    const old = list.find((item) => item.id === frame.id);
    const next = { ...old, ...frame };
    return old ? list.map((tool) => (tool.id === frame.id ? next : tool)) : [...list, next];
  });
}
export function stop() {
  const turn = active;
  if (!turn || turn.stopping) return;
  turn.stopping = true;
  automatic.set(null);
  pending.set(null);
  setStatus("正在停止…");
  // The HTTP response acknowledges a request. Only a terminal event confirms
  // the outcome, so a timeout leaves history available for recovery.
  turn.timeout = setTimeout(() => turn.controller.abort(), 15000);
  if (turn.ready) requestCancel(turn);
}
// The gateway installs controls immediately before acknowledging the turn.
function requestCancel(turn: Turn) {
  void api("cancel", { turnId: turn.turnId }).catch((error) => {
    if (active !== turn) return;
    turn.stopError = "未确认停止 · " + (error instanceof Error ? error.message : String(error));
    setStatus(turn.stopError);
    tell(turn.stopError);
  });
}
async function submit(action: Action, method: "permission" | "answer", fields: object) {
  const turn = active;
  if (!turn || turn.stopping || action !== ask() || answering()) return;
  setAnswering(true);
  try {
    await api(method, { turnId: turn.turnId, requestId: action.requestId, ...fields });
    if (active === turn && pending() === action) pending.set(null);
  } catch (e) {
    if (active === turn && pending() === action) fail(e);
  } finally {
    if (active === turn) setAnswering(false);
  }
}
export async function reply(optionId: string | null, expected = ask()?.requestId) {
  const action = ask();
  if (action?.type !== "permission" || expected !== action.requestId) return;
  const decision = optionId ?? "deny";
  if (!action.options.some((o) => o.id === decision)) return;
  await submit(action, "permission", { optionId: decision });
}
export async function answer(
  action: "accept" | "decline" | "cancel",
  content?: Record<string, string | string[]>,
  expected = ask()?.requestId,
) {
  const prompt = ask();
  if (prompt?.type !== "question" || expected !== prompt.requestId) return;
  if (action === "accept" && !content) return;
  await submit(prompt, "answer", action === "accept" ? { action, content } : { action });
}

async function readTurn(turn: Turn, text?: string) {
  const { id: sessionId, turnId, controller } = turn;
  const res = await post(
    text === undefined ? "resume" : "send",
    { sessionId, turnId, text },
    controller.signal,
  );
  if (!res.body) throw Error("服务没有返回消息流");
  const reader = res.body.getReader(), lines = createLineDecoder();
  try {
    while (true) {
      const part = await reader.read();
      if (controller.signal.aborted || active !== turn) throw Error("连接已断开");
      let ready: string[];
      if (part.done) {
        const completed = part.value?.byteLength ? lines.push(part.value) : [];
        ready = [...completed, ...lines.end()];
      } else {
        ready = part.value?.byteLength ? lines.push(part.value) : [];
      }
      for (const raw of ready) {
        const line = raw.trim();
        if (!line) continue;
        const event: Event = JSON.parse(line);
        if (event.type === "error") {
          turn.retryAsNew = event.code === "INPUT_REJECTED" || event.code === "TURN_FAILED";
          throw Error(event.error);
        }
        if (event.type === "session") {
          if (event.sessionId !== sessionId) throw Error("返回的会话标识不匹配");
          if (turn.ready) throw Error("服务重复确认本轮会话");
          turn.ready = true;
          markTask(sessionId, text === undefined ? turnId : "turn_input_" + turnId, "active");
          turn.existing = event.existing === true;
          if (turn.stopping) requestCancel(turn);
          continue;
        }
        if (!turn.ready) throw Error("服务未确认本轮会话");
        switch (event.type) {
          case "delta":
            if (!turn.stopping) setStatus("");
            appendStreaming(event.text);
            break;
          case "thought":
            if (!turn.stopping) setStatus("正在思考…");
            updateLiveThought((s) => event.replace ? event.text : s + event.text);
            break;
          case "plan":
            setLivePlan(event.entries);
            break;
          case "usage":
            setLiveUsage({ used: event.used, size: event.size });
            break;
          case "permission":
          case "question":
            if (!turn.stopping) pending.set(event);
            break;
          case "status":
            if (event.requestId && event.requestId === pending()?.requestId) pending.set(null);
            setStatus(event.text);
            break;
          case "tool":
            if (!turn.stopping) setStatus(event.phase === "start" ? "正在调用工具…" : "");
            applyTool(event);
            break;
          case "done":
            if (event.sessionId !== sessionId) throw Error("结束标记与当前会话不匹配");
            return event;
          default:
            throw Error("服务返回了无法识别的消息");
        }
      }
      if (part.done) throw Error("连接中断，未收到本轮结束标记");
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// Include instructions and attachments without copying the envelope into storage.
function inputDigest(id: string, text: string) {
  return createHash("sha256").update(JSON.stringify([id, text])).digest("hex");
}
function restoreDraft(id: string, d: Draft) {
  const key = "t:" + id;
  if (data().drafts[key]) return;
  const owner = data().sessions[id]?.project;
  const sources = d.sources.filter((file) => data().sources.some((s) => s.id === file && s.project === owner));
  change({ drafts: { ...data().drafts, [key]: { ...d, sources } } });
}
function resetLive() {
  setStreaming("");
  setLiveThought("");
  setLivePlan([]);
  setLiveUsage(undefined);
  setLiveTools([]);
  pending.set(null);
  setAnswering(false);
}
async function run(id: string, turnId: string, input?: { text: string; retry: Draft }) {
  const durableId = input ? "turn_input_" + turnId : turnId;
  const delegated = taskLinks().some((t) => t.turn === durableId && t.to === id);
  const turn: Turn = { id, turnId, controller: new AbortController(), ready: false, stopping: false };
  active = turn;
  batch(() => {
    resetLive();
    runningId.set(durableId);
    setActiveThread(id);
    setLiveStartedAt(Date.now());
    setStatus(input ? "正在等待 Peri…" : "正在恢复回合…");
  });
  let text = "", error = "", cancelled = false;
  let next: Draft | undefined;
  let ended = false;
  try {
    const done = await readTurn(turn, input?.text);
    ended = done.stopReason === "end_turn";
    cancelled = done.stopReason === "cancelled";
    if (!cancelled && turn.stopError && current() === id) tell(turn.stopError + "，已收到回合结果");
    text = cancelled ? [done.text, "已停止"].filter(Boolean).join("\n\n") : done.text;
    if (!cancelled && done.stopReason !== "end_turn" && current() === id) tell("停止原因 · " + done.stopReason);
    if (done.stopReason === "end_turn" && !turn.stopping && willAutoSend()) next = queued();
    void refreshSessions().catch((e) => {
      if (current() === id) tell("会话列表刷新失败 · " + String(e));
    });
  } catch (e) {
    error = turn.controller.signal.aborted
      ? "连接已断开，未确认停止。请查看 Peri 历史。"
      : e instanceof Error ? e.message : String(e);
    text = [streaming(), error].filter(Boolean).join("\n\n");
  } finally {
    clearTimeout(turn.timeout);
    const tools = liveTools().map((tool) => {
      if (cancelled && (tool.status === "in_progress" || tool.status === "pending"))
        return { ...tool, status: "cancelled" as const };
      return tool;
    });
    let retry = delegated ? undefined : input?.retry;
    if (error && input && !delegated && !turn.retryAsNew) {
      retry = { ...input.retry, unconfirmed: { turnId, digest: inputDigest(id, input.text) } };
    }
    const message: Message = {
      turnId: durableId,
      role: "assistant",
      text,
      ...(tools.length ? { tools } : {}),
      ...(liveThought() ? { thought: liveThought() } : {}),
      ...(livePlan().length ? { plan: livePlan() } : {}),
      ...(liveUsage() ? { usage: liveUsage() } : {}),
      ...(error ? { failed: true, retry } : {}),
    };
    active = undefined;
    batch(() => {
      updateHistory(id, (old) => ({
        messages: [...old.messages, message],
        loaded: !error,
        error: error ? "请重试读取历史，确认最新回合状态" : "",
        updated: Date.now(),
      }));
      if (delegated) markTask(id, durableId, cancelled ? "cancelled" : ended ? "completed" :
        error && !turn.retryAsNew ? "unknown" : "failed");
      if (error && retry) restoreDraft(id, retry);
      automatic.set(null);
      runningId.set("");
      setActiveThread("");
      setLiveStartedAt(0);
      resetLive();
      setStatus("");
    });
    void flush();
  }
  // The recovered reply may already be on the tail page loaded before retry.
  if (turn.existing && !error) await loadHistory(id, true);
  if (next) await dispatch(next);
}
export function loadHistory(id: string, force = false) {
  return loadTail(id, force, resume);
}

async function resume(id: string, turnId: string) {
  if (!activeThread() && current() === id) await run(id, turnId);
}

// A hand-off is a new input in the recipient's existing Mini session. It
// never passes through either editor or moves the reader to another thread.
export async function delegate(from: string, quest: string, to: string, work: string) {
  if (busy() || activeThread()) return tell("请先结束当前操作");
  const eligible = () => recipients(from).find((t) => t.id === to);
  const target = eligible();
  const group = data().projects.find((p) => p.id === target?.project);
  if (!quest || from !== current() || !target || !group) return tell("请选择有效的成员和 Quest");
  if (!work.trim()) return tell("请填写任务内容");
  const generation = epoch(), page = visit();
  const valid = () => generation === epoch() && page === visit() && from === current() &&
    !activeThread() && group === data().projects.find((p) => p.id === eligible()?.project);
  const id = uid(), turn = "turn_input_" + id;
  const text = chatInput(id, work, [], instructionsFor(to, group.instructions, from));
  if (!fitsInput(text)) return tell("任务和项目说明超过 1 MiB，请精简任务");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  setBusy(true);
  try {
    if (!(await loadHistory(to, true))) {
      if (valid()) tell("请打开成员会话检查历史或未结束的任务");
      return;
    }
    if (!valid()) return;
    const result = await ensureSession({ sessionId: to, projectId: group.git ? group.id : undefined }, controller.signal);
    if (!valid()) return;
    const task = { from, to, quest, turn, created: Date.now(), status: "pending" as const };
    rememberTask(task, work);
    change({ tasks: [...taskLinks(), task] });
    // Commit the relationship before making an irreversible submission. A
    // later disconnect can be checked by turn id without sending it twice.
    const saved = await flush();
    if (!saved || !valid() || controller.signal.aborted) {
      if (epoch() === generation) {
        change({ tasks: taskLinks().filter((t) => t.turn !== turn) });
        if (!saved && page === visit()) tell(storageError() || "未能保存任务，请重试");
        if (saved && controller.signal.aborted) tell("准备任务超时，未发出");
      }
      return;
    }
    batch(() => {
      close();
      mergeHistory(to, {
        model: result.model || histories()[to]?.model, updated: Date.now(), loaded: true, error: "",
        messages: [...(histories()[to]?.messages ?? []), { turnId: turn, role: "user", text: work.trim() }],
      });
    });
  } catch (error) {
    if (valid()) fail(controller.signal.aborted ? "准备任务超时，未发出" : error);
    return;
  } finally {
    clearTimeout(timer);
    setBusy(false);
  }
  await run(to, id, { text, retry: { text: work.trim(), sources: [] } });
}

export async function send() {
  await dispatch();
}
const executive = { id: "", instructions: "", git: undefined };
const scope = () => isChief() ? executive : project();
async function dispatch(next?: Draft) {
  if (next && next !== queued()) return;
  if (activeThread() || busy() || chatCovered()) return tell("当前操作尚未结束");
  const d = next ?? draft(), prev = thread(), key = draftKey(), group = scope();
  if (rejectRemovedTools(d.text)) return;
  const selectedFiles = () => next ? attachedSources(next.sources) : attached();
  const files = selectedFiles();
  if (!group || (current() && !prev)) return tell("请先选择项目或会话");
  if (!d.text.trim() && !files.length) return tell("请输入消息或添加文件");
  if (files.length !== d.sources.length) {
    if (next) return tell("待发附件已失效，请先取回并检查");
    edit({ sources: files.map((f) => f.id) });
    return tell("已移除失效附件，请确认后重新发送");
  }
  const title = Array.from(d.text.replace(/\s+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").trim()).slice(0, 48).join("");
  const page = visit(), generation = epoch();
  const request = new AbortController();
  const valid = () =>
    !request.signal.aborted && page === visit() && generation === epoch() && key === draftKey() && !activeThread()
    && (!next || (queued() === next && lifecycle() === "active" && !drawer() && !storageError()));
  const unchanged = () => {
    const currentFiles = selectedFiles();
    return (next ? next === queued() : d === draft()) && group === scope() &&
      files.length === currentFiles.length && files.every((file, i) => file === currentFiles[i]);
  };
  preparation = request;
  preparingKey.set(key);
  setBusy(true);
  const timeout = setTimeout(() => {
    request.abort();
    tell("准备会话超时，草稿已保留");
  }, 30000);
  let prepared;
  let turnId = d.unconfirmed?.turnId ?? uid();
  const instructions = instructionsFor(prev?.id ?? "", group.instructions);
  let text = "";
  try {
    if (next && !(await prerequisite(flush(), request.signal))) return;
    if (prev && !(await prerequisite(loadHistory(prev.id), request.signal))) {
      if (valid()) tell("历史读取失败，请先重试");
      return;
    }
    if (!valid()) return;
    if (!unchanged()) return tell("草稿已更改，请确认后重新发送");
    text = chatInput(turnId, d.text, files, instructions);
    if (d.unconfirmed && (!prev || d.unconfirmed.digest !== inputDigest(prev.id, text))) {
      const legacy = legacyChatInput(d.text, files, instructions);
      if (prev && d.unconfirmed.digest === inputDigest(prev.id, legacy)) {
        text = legacy;
      } else {
        turnId = uid();
        text = chatInput(turnId, d.text, files, instructions);
      }
    }
    if (!fitsInput(text)) return tell("消息和附件编码后超过 1 MiB，请精简后发送");
    const projectId = group.git?.url ? group.id : undefined;
    prepared = await ensureSession(
      prev ? { sessionId: prev.id, projectId } : { title: title || undefined, model: d.model || undefined, projectId },
      request.signal,
      prev ? undefined : creationFor(d),
    );
    if (!valid()) return;
    if (!unchanged()) return tell("草稿已更改，请确认后重新发送");
    if (!prev && data().sessions[prepared.sessionId]) return tell("新会话标识已存在，请重新读取会话");
  } catch (e) {
    if (valid()) fail(e);
    return;
  } finally {
    clearTimeout(timeout);
    preparation = undefined;
    preparingKey.set("");
    setBusy(false);
  }
  const id = prepared.sessionId;
  const message: Message = {
    turnId: "turn_input_" + turnId, role: "user", text: d.text.trim(), files: files.map((f) => f.title),
  };
  const drafts = { ...data().drafts };
  if (!next) delete drafts[key];
  const sessions = { ...data().sessions, [id]: { ...data().sessions[id], project: group.id } };
  batch(() => {
    change({ sessions, drafts, ...(next ? { queued: withoutQueued(key) } : {}) });
    mergeHistory(id, {
      title: prev?.title || title || files[0]?.title || "新会话",
      model: prepared.model || histories()[id]?.model,
      updated: Date.now(),
      messages: [...(histories()[id]?.messages ?? []), message],
      loaded: true,
      loading: false,
      error: "",
    });
    navigate(group.id, id);
  });
  void flush();
  await run(id, turnId, { text, retry: { text: d.text, sources: d.sources } });
}
