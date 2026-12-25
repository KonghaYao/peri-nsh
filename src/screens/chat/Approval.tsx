import { Text, View, signal, token } from "nsh";
import { current } from "../../state/workspace";
import { workFor } from "../../state/dispatch";
import { close } from "../../state/shell";
import { threads } from "../../state/sessions";
import { activeTurn, ask, answer, answering, reply, confirmRecovery, type Question } from "../../chat/turn";
import { Explain, Section } from "../../ui/form";
import { Button, Field, ListItem } from "../../ui/index";

export function Restore() {
  return (
    <View>
      <Explain>输入框里已有草稿。继续会替换当前文字、附件和模型选择。</Explain>
      <Button variant="primary" label="替换当前草稿" onPress={confirmRecovery} style={{ marginHorizontal: 8, marginTop: 10 }} />
      <ListItem label="保留现有草稿" onPress={close} />
    </View>
  );
}
function Choices(p: { request: Question }) {
  const request = p.request;
  const values = signal<Record<string, string[]>>({});
  const selected = (id: string) => values()[id] ?? [];
  const change = (id: string, v: string[]) => values.update((prev) => ({ ...prev, [id]: v }));
  const extra = signal<Record<string, string | undefined>>({});
  const write = (id: string, v?: string) => extra.update((all) => ({ ...all, [id]: v }));
  function answers(q: Question["questions"][number]) {
    const custom = extra()[q.id]?.trim();
    if (!custom) return selected(q.id);
    return q.multiple ? [...new Set([...selected(q.id), custom])] : [custom];
  }
  const ready = () => request.questions.every((q) => answers(q).some((v) => v.trim()));
  const submit = () => {
    if (!ready()) return;
    const content = Object.fromEntries(request.questions.map((q) => [
      q.id, q.multiple ? answers(q) : answers(q)[0],
    ]));
    void answer("accept", content, request.requestId);
  };
  return (
    <View>
      <Each of={request.questions} key={(q) => q.id}>
        {(q) => (
          <View>
            <Section title={q().title + (q().multiple ? " · 可多选" : "")} />
            <If when={q().description}>
              <Text style={{ color: token("foreground"), fontSize: 16, lineHeight: 24, margin: 10 }}>
                {q().description}
              </Text>
            </If>
            <Each of={q().options} key={(o) => o.value}>
              {(o) => {
                const checked = () => selected(q().id).includes(o().value);
                return (
                  <ListItem label={o().label} detail={o().description} selected={checked()} disabled={answering()}
                    onPress={() => {
                      const list = selected(q().id);
                      const value = o().value;
                      if (!q().multiple) write(q().id);
                      change(q().id, !q().multiple ? [value] :
                        checked() ? list.filter((v) => v !== value) : [...list, value]);
                    }} />
                );
              }}
            </Each>
            <If when={q().options.length} else={
              <Field label={q().title} value={selected(q().id)[0] || ""} onChange={(text) => change(q().id, [text])} />
            }>
              <If when={extra()[q().id] !== undefined} else={
                <Button accessibilityLabel={"自行填写 " + q().title} label="自行填写" icon="pencil" iconSize={14} textSize={13}
                  style={{ alignSelf: "flex-start" }} tone="primary" disabled={answering()}
                  onPress={() => write(q().id, "")} />
              }>
                <Field label={"自定义回答 · " + q().title} autoFocus value={extra()[q().id] ?? ""}
                  onChange={(text) => {
                    if (!q().multiple && text.trim()) change(q().id, []);
                    write(q().id, text);
                  }} />
              </If>
            </If>
          </View>
        )}
      </Each>
      <Button variant="primary" label="提交回答" disabled={!ready() || answering()} onPress={submit} style={{ marginHorizontal: 8, marginTop: 10 }} />
      <ListItem label="跳过问题" disabled={answering()} onPress={() => void answer("decline", undefined, request.requestId)} />
    </View>
  );
}
export function Approval() {
  const request = ask();
  if (!request) return <View />;
  if (request.type === "question") {
    const pending = workFor(activeTurn(current()))?.ask;
    if (pending?.phase !== "manual" || pending.requestId !== request.requestId || request.questions.length !== 1)
      return <Choices request={request} />;
    const value = signal("");
    const submit = () => void answer("accept", { [request.questions[0].id]: value().trim() }, request.requestId);
    return (
      <View>
        <Section title="成员追问" />
        <Explain>{request.questions[0].description || pending.question}</Explain>
        <Field label="回答成员追问" multiline value={value()} onChange={value.set} />
        <Button variant="primary" label="提交回答" disabled={!value().trim() || answering()} onPress={submit}
          style={{ marginHorizontal: 8, marginTop: 10 }} />
        <ListItem label="跳过问题" disabled={answering()} onPress={() => void answer("decline", undefined, request.requestId)} />
      </View>
    );
  }
  const title = () => threads().find((t) => t.id === current())?.title || "Peri";
  return (
    <View>
      <Explain>{"发起会话 · " + title()}</Explain>
      <Text style={{ color: token("foreground"), fontSize: 16, margin: 10 }}>{request.title}</Text>
      <If when={request.input != null}>
        <Text style={{ color: token("secondary-foreground"), fontSize: 13, margin: 10, lineHeight: 21, userSelect: "text" }}>
          {JSON.stringify(request.input, null, 2)}
        </Text>
      </If>
      <Explain>仅在了解操作内容并信任来源时允许。关闭窗口会拒绝这次请求。</Explain>
      <Button variant="primary" label="拒绝本次请求" disabled={answering()} onPress={() => void reply(null, request.requestId)} style={{ marginHorizontal: 8, marginTop: 10 }} />
      <ListItem icon="shield-check" label="仅允许本次" disabled={answering()}
        onPress={() => void reply("approve", request.requestId)} />
    </View>
  );
}
