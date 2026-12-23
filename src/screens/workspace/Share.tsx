import { exportText } from "../../storage/export";
import { cleanup, signal, Text, View, token } from "nsh";
import { epoch, project } from "../../state/workspace";
import { fail } from "../../state/shell";
import { thread } from "../../state/sessions";
import { shared } from "../../chat/transcript";
import { copy } from "../../client/system";
import { row } from "../../ui/controls";
import { Explain } from "../../ui/form";
import { Button, IconButton, ListItem } from "../../ui/index";

// Bound layout work in the dialog. Copy, download and system sharing always
// receive the entire snapshot, including the parts outside the current page.
function SharePreview(p: { text: string }) {
  const size = 2400;
  const pages = Math.ceil(p.text.length / size);
  const page = signal(0);
  const boundary = (n: number) => {
    const i = n * size;
    const code = p.text.charCodeAt(i);
    return code >= 0xdc00 && code <= 0xdfff ? i + 1 : i;
  };
  return (
    <View style={{ backgroundColor: token("muted"), margin: 8, padding: 15, borderRadius: 15, gap: 8 }}>
      <If when={pages > 1}>
        <View style={{ ...row, gap: 6 }}>
          <Text style={{ flex: 1, color: token("foreground"), fontSize: 13 }}>{"预览 " + (page() + 1) + " / " + pages + " · 导出全文"}</Text>
          <IconButton accessibilityLabel="上一页预览" icon="chevron-left" disabled={!page()} onPress={() => page.update((n) => n - 1)} />
          <IconButton accessibilityLabel="下一页预览" icon="chevron-right" disabled={page() + 1 >= pages} onPress={() => page.update((n) => n + 1)} />
        </View>
      </If>
      <Text style={{ fontSize: 13.5, lineHeight: 23, color: token("foreground"), userSelect: "text" }}>
        {p.text.slice(boundary(page()), boundary(page() + 1))}
      </Text>
    </View>
  );
}

export function Share() {
  const text = signal("");
  const error = signal("");
  const controller = new AbortController();
  cleanup(() => controller.abort());
  async function prepare() {
    const generation = epoch();
    const id = thread()?.id;
    const active = () => !controller.signal.aborted && generation === epoch() && id === thread()?.id;
    error.set("");
    try {
      const contents = await shared(controller.signal);
      if (active()) text.set(contents);
    } catch (e) {
      if (active()) error.set(e instanceof Error ? e.message : String(e));
    }
  }
  void prepare();
  return (
    <View>
      <If when={!text() && !error()}>
        <Explain>正在准备完整会话…</Explain>
      </If>
      <If when={error()}>
        <Explain>{error()}</Explain>
        <ListItem label="重试导出" icon="download" onPress={() => void prepare()} />
      </If>
      <If when={text()}>
        <ShareContent text={text()} />
      </If>
    </View>
  );
}
function ShareContent(p: { text: string }) {
  const text = p.text;
  type ShareHost = { navigator?: { share?: (data: { title: string; text: string }) => Promise<void> } };
  const system = (globalThis as unknown as ShareHost).navigator;
  const shareSystem = async () => {
    try {
      await system?.share?.({ title: thread()?.title || project()?.title || "Peri", text });
    } catch (e) {
      if (!(e instanceof Error && e.name === "AbortError")) fail(e);
    }
  };
  const exportStatus = signal("");
  const download = () =>
    void exportText(text, "md")
      .then(exportStatus.set)
      .catch((e) => exportStatus.set(String(e)));
  return (
    <View>
      <Explain>
        {thread()
          ? "将导出当前会话。历史由 Peri 提供，可能含项目说明、工具输出和附件正文。"
          : "将分享项目名称、未归档聊天的标题和来源名称及链接。"}
        请检查预览，确认不含敏感信息。
      </Explain>
      <SharePreview text={text} />
      <Button variant="primary" label="复制 Markdown" onPress={() => void copy(text).catch(fail)} style={{ marginHorizontal: 8, marginTop: 10 }} />
      <If when={typeof system?.share === "function"}>
        <ListItem label="系统分享" icon="upload" onPress={() => void shareSystem()} />
      </If>
      <ListItem label="导出 Markdown" icon="download" onPress={download} />
      <If when={exportStatus()}>
        <Explain>{exportStatus()}</Explain>
      </If>
    </View>
  );
}
