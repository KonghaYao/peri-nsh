import { Text, View, computed, token, type ViewStyle } from "nsh";
import { splitOpenUI } from "../chat/openui-fence";
import { ChatBlock } from "./chat-block";
import { TextView } from "./base";

const mono = "Menlo, ui-monospace, monospace";
export const reading = {
  fontSize: 16, lineHeight: 29,
  fontFamily: "Georgia, Songti SC, Noto Serif CJK SC, Source Han Serif SC, serif",
};
const diagrams = [{ name: "mermaid", language: "mermaid" }, { name: "mermaid", language: "mmd" }];

export interface RichTextProps {
  markdown: string;
  live?: boolean;
  onLinkPress?: (url: string) => void;
  style?: ViewStyle;
}

export function RichText(p: RichTextProps) {
  // Keep the native Markdown surface mounted for ordinary messages. Only
  // call the SDK splitter for replies that could contain an OpenUI program.
  const doc = computed(() => {
    const text = p.markdown;
    if (!text.includes("openui") && !/^\s*root\s*=\s*Stack\s*\(/.test(text)) return null;
    const parts = splitOpenUI(text, !!p.live);
    return parts.program === null || (!p.live && !parts.complete) ? null : parts;
  });
  const before = () => doc()?.before ?? p.markdown;
  return (
    <View style={{ flexDirection: "column", gap: 14, ...p.style }}>
      <Markdown markdown={before()} live={p.live && !doc()} onLinkPress={p.onLinkPress}
        style={{ display: before() ? "flex" : "none" }} />
      <If when={doc()}>
        <ChatBlock kind="openui" source={doc()?.program ?? ""} streaming={!!p.live} />
        <If when={doc()?.after}>
          <Markdown markdown={doc()?.after ?? ""} live={p.live} onLinkPress={p.onLinkPress} />
        </If>
      </If>
    </View>
  );
}

function Markdown(p: RichTextProps) {
  return (
    <TextView
      style={p.style}
      options={{ streaming: !!p.live }}
      extensions={diagrams}
      renderCustom={(node) => <ChatBlock kind="mermaid" source={node.text ?? ""} streaming={!!p.live} />}
      markdown={p.markdown}
      selectable
      links="report"
      onLinkPress={(e) => p.onLinkPress?.(e.url)}
      codeBlockActions={[{ id: "copy", label: "复制代码" }]}
      contextMenu={[
        { id: "copy", label: "复制" },
        { id: "openLink", label: "打开链接" },
        { id: "copyLink", label: "复制链接" },
      ]}
      streamingCaret={p.live ? <Text style={{ color: token("primary") }}>▍</Text> : undefined}
      styles={{
        root: { ...reading, color: token("foreground"), gap: 12 },
        paragraph: { ...reading, color: token("foreground") },
        heading: { fontFamily: reading.fontFamily, fontWeight: 500, color: token("foreground"), marginTop: 8 },
        heading1: { fontSize: 24, lineHeight: 36 },
        heading2: { fontSize: 21, lineHeight: 32 },
        heading3: { fontSize: 18, lineHeight: 28 },
        link: { color: token("link") },
        blockquote: { borderLeftColor: token("input"), borderLeftWidth: 3, paddingLeft: 14, color: token("secondary-foreground") },
        listMarker: { color: token("primary") },
        tableGrid: { borderColor: token("border") },
        tableCell: { fontSize: 14, lineHeight: 23, paddingHorizontal: 10, paddingVertical: 7, borderColor: token("border") },
        tableHeaderCell: { backgroundColor: token("muted"), color: token("foreground"), fontWeight: 400 },
        codeBlock: { borderRadius: 11, borderColor: token("border"), borderWidth: 1, backgroundColor: token("code-surface") },
        codeBlockHeader: { color: token("muted-foreground"), fontSize: 12 },
        codeBlockCode: { fontSize: 13, lineHeight: 21, fontFamily: mono },
        code: { fontSize: 13.5, backgroundColor: token("muted"), fontFamily: mono },
      }}
      renderImage={(img) => <Text style={{ fontSize: 13, color: token("muted-foreground") }}>{img.alt || "远程图片已隐藏"}</Text>}
    />
  );
}
