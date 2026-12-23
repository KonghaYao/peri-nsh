import { Text, token, type ViewStyle } from "nsh";
import { TextView } from "nsh/base";

const mono = "Menlo, ui-monospace, monospace";
const body = { fontSize: 16, lineHeight: 27 };

export interface RichTextProps {
  markdown: string;
  live?: boolean;
  onLinkPress?: (url: string) => void;
  style?: ViewStyle;
}

export function RichText(p: RichTextProps) {
  return (
    <TextView
      style={p.style}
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
        root: { ...body, color: token("foreground"), gap: 14 },
        paragraph: { ...body, color: token("foreground") },
        heading: { fontWeight: 600, color: token("foreground"), marginTop: 5 },
        heading1: { fontSize: 24, lineHeight: 34 },
        heading2: { fontSize: 21, lineHeight: 31 },
        heading3: { fontSize: 18, lineHeight: 28 },
        link: { color: token("link") },
        blockquote: { borderLeftColor: token("input"), paddingLeft: 14, color: token("secondary-foreground") },
        listMarker: { color: token("primary") },
        tableHeaderCell: { backgroundColor: token("muted"), color: token("foreground"), fontWeight: 550 },
        codeBlock: { borderRadius: 11, borderColor: token("border"), borderWidth: 1, backgroundColor: token("code-surface") },
        codeBlockHeader: { color: token("muted-foreground"), fontSize: 12 },
        codeBlockCode: { fontSize: 13, lineHeight: 21, fontFamily: mono },
        code: { fontSize: 13.5, backgroundColor: token("muted"), fontFamily: mono },
      }}
      renderImage={(img) => <Text style={{ fontSize: 13, color: token("muted-foreground") }}>{img.alt || "远程图片已隐藏"}</Text>}
    />
  );
}
