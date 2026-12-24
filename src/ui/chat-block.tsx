import { Scroll, Text, View, WebView, effect, nativeComponent, platform, signal, token } from "nsh";
import { origin } from "../client/http";
import { copy } from "../client/system";
import { ask, recover } from "../chat/turn";
import { current } from "../state/workspace";
import { drawer, fail, panel } from "../state/shell";
import { Button } from "./button";
import { row } from "./controls";
import { IconButton } from "./icon-button";

type Block = { kind: "mermaid" | "openui"; source: string; streaming: boolean };
const web = platform.os === "web";
const WebBlock = nativeComponent<{ block: Block }, { resize: number; unavailable: boolean; suggest: string }>(
  "peri.chatBlock", { props: ["block"], events: ["resize", "unavailable", "suggest"] },
);

// Desktop uses the same static renderer as the Web host, only on request.
// Never interpolate a reply into HTML or pass connection details to the page.
function DesktopBlock(p: { block: Block; height: number; resize: (n: number) => void; unavailable: () => void; suggest: (text: string) => void }) {
  const base = origin();
  const ready = signal(false);
  let page: { postMessage: (s: string) => void } | undefined;
  effect(() => {
    if (ready()) {
      page?.postMessage(JSON.stringify(p.block));
      return;
    }
    const timer = setTimeout(p.unavailable, 8000);
    return () => clearTimeout(timer);
  });
  return (
    <WebView ref={(v) => { page = v; }} incognito zoomable
      src={base + "/chat/desktop.html"} allowOrigin={base} allowNavigation={["127.0.0.1"]}
      style={{ height: p.height, width: "100%" }}
      onError={p.unavailable}
      onMessage={(e) => {
        if (e.data === "ready") ready.set(true);
        else if (e.data.startsWith("draft:")) p.suggest(e.data.slice(6));
        else p.resize(Number(e.data));
      }} />
  );
}

export function ChatBlock(p: Block) {
  const title = () => p.kind === "mermaid" ? "Mermaid" : "OpenUI";
  const preview = signal(web);
  const failed = signal(false);
  const height = signal(68);
  const block = (): Block => ({ kind: p.kind, source: p.source, streaming: p.streaming });
  // Recycled history cells must not inherit the previous owner's preview mode.
  effect(() => {
    if (!p.streaming && p.source) {
      preview.set(web);
      failed.set(false);
    }
  });
  // WebView2 is a native child window above the NSH surface. Keep dialogs
  // (particularly tool approval) and the navigation drawer unobstructed.
  if (platform.os === "windows") {
    effect(() => { if (ask() || panel() || drawer()) preview.set(false); });
  }
  function resize(n: number) {
    if (Number.isFinite(n) && n > 0) height.set(Math.min(400, Math.max(40, Math.ceil(n))));
  }
  function suggest(text: string) {
    if (p.kind !== "openui" || p.streaming || !preview() || !current() || ask() || panel() || drawer()) return;
    if (typeof text !== "string" || !text.trim() || text.length > 4096) return;
    // Reuse the existing overwrite confirmation. No sending, queuing or approval.
    recover({ text: text.trim(), sources: [] });
  }
  function unavailable() {
    failed.set(true);
    preview.set(false);
  }
  return (
    <View style={{ flexDirection: "column", borderWidth: 1, borderColor: token("border"), borderRadius: 12, padding: 10, gap: 8 }}>
      <View style={{ ...row, gap: 4 }}>
        <Text style={{ flex: 1, color: token("secondary-foreground"), fontWeight: 600, fontSize: 13 }}>{title()}</Text>
        <Button label={preview() ? "源码" : "预览"} accessibilityLabel={(preview() ? "查看源码 " : "预览 ") + title()}
          size="sm" onPress={() => { failed.set(false); preview.update((v) => !v); }} />
        <IconButton icon="copy" accessibilityLabel={"复制源码 " + title()} size={32} iconSize={15}
          onPress={() => void copy(p.source).catch(fail)} />
      </View>
      <If when={failed()}>
        <Text style={{ fontSize: 13, color: token("secondary-foreground") }}>预览不可用，已保留源码。</Text>
      </If>
      <If when={preview()} else={
        <Scroll style={{ maxHeight: 330, backgroundColor: token("code-surface"), borderRadius: 8 }}
          contentStyle={{ padding: 10 }}>
          <Text style={{ fontFamily: "Menlo, ui-monospace, monospace", fontSize: 13, lineHeight: 21,
            color: token("foreground"), userSelect: "text" }}>{p.source}</Text>
        </Scroll>
      }>
        <If when={web} else={<DesktopBlock block={block()} height={height()} resize={resize} unavailable={unavailable} suggest={suggest} />}>
          <WebBlock block={block()} style={{ height: height(), width: "100%" }}
            onResize={resize} onUnavailable={unavailable} onSuggest={suggest} />
        </If>
      </If>
    </View>
  );
}
