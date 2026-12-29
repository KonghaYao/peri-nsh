import { computed, platform, signal, Text, View, type InputRef, token } from "nsh";
import { addFiles } from "../../workspace/sources";
import { browse } from "../../client/system";
import { current, data } from "../../state/workspace";
import { thread } from "../../state/sessions";
import { draft } from "../../state/drafts";
import { chatCovered, fail, phone, tell } from "../../state/shell";
import { hover, row } from "../../ui/controls";
import { Icon, Input } from "../../ui/index";

// Keep one native editor mounted throughout composition and link preview.
// Replacing it with a read-only paragraph on blur drops selection and undo.
export function RichDraft(p: {
  home?: boolean;
  register: (ref: InputRef) => void;
  focus: (active: boolean) => void;
  composing: (active: boolean) => void;
  change: (text: string) => void;
  submit: () => void;
}) {
  const recipient = computed(() => {
    const link = data().sessions[current()];
    return link?.member || link?.chief ? thread()?.title : "";
  });
  const h = signal(0);
  const editing = signal(false);
  // Chromium can stop accepting input if a textarea is cleared while its
  // parent is inert. Consume the command immediately, but let the Web editor
  // reflect that reset only once the dialog no longer covers it.
  const editorText = computed<string>((previous) => {
    const text = draft().text;
    return platform.os === "web" && !text && chatCovered() ? previous ?? "" : text;
  });
  const height = () => Math.min(p.home ? 204 : 164, Math.max(p.home ? phone() ? 36 : 52 : 26, h() + 2));
  const link = () => {
    const text = draft().text;
    if (editing() || text.length > 1024) return "";
    return text.match(/https?:\/\/[^\s，。？！；、（）【】「」《》<>"]+/i)?.[0].replace(/[.,;:!?]+$/, "") ?? "";
  };
  function focus(active: boolean) {
    editing.set(active);
    p.focus(active);
  }
  return (
    <View style={{ gap: 6, marginHorizontal: 10 }}>
      <Input
        variant="editor"
        multiline
        value={editorText()}
        placeholder={recipient() ? "给 " + recipient() + " 发消息" : phone() ? "发消息给 Peri" : "发消息给 Peri，输入 / 查看命令，@ 引用资料"}
        ref={(ref) => p.register(ref)}
        accessibilityLabel="消息"
        autoCorrect={false}
        style={{ height: height() }}
        pasteMaxSize={1048576}
        onPaste={(e) => {
          if (e.files.length) void addFiles(true, e.files).catch(fail);
          if (e.tooLarge.length) tell("单个附件最大 1 MiB");
        }}
        onChange={p.change}
        onBlur={() => focus(false)}
        onFocus={() => focus(true)}
        onCompositionChange={p.composing}
        onContentSizeChange={(size) => h.set(size.height)}
        submitBehavior="submit"
        onSubmit={() => p.submit()}
      />
      <If when={link()}>
        <View role="button" accessibilityLabel="打开草稿链接" class={hover}
          style={{ ...row, gap: 5, paddingVertical: 4, alignSelf: "flex-start" }}
          onPress={() => void browse(link()).catch(fail)}>
          <Icon name="external-link" tone="primary" size={13} />
          <Text style={{ color: token("primary"), fontSize: 13, flexShrink: 1, numberOfLines: 1 }}>{link()}</Text>
        </View>
      </If>
    </View>
  );
}
