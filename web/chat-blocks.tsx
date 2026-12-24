export type ChatBlockProps = {
  kind: "mermaid" | "openui";
  source: string;
  streaming: boolean;
  dark?: boolean;
};

export type ChatBlock = {
  update(props: ChatBlockProps): void;
  destroy(): void;
};

export const maxDiagramLength = 32_768;

// The NSH row owns the header, source toggle and clipboard. No generated
// content receives bridge access, the session token or an approval callback.
export function showSource(node: HTMLElement, source: string, reason: string) {
  const notice = document.createElement("div");
  notice.textContent = reason;
  const code = document.createElement("pre");
  code.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;margin:6px 0 0;font:13px/21px ui-monospace,monospace";
  code.textContent = source;
  node.replaceChildren(notice, code);
}

export function mountChatBlock(root: HTMLElement, suggest: (text: string) => void): ChatBlock {
  const content = document.createElement("div");
  content.style.cssText = "box-sizing:border-box;max-height:384px;max-width:100%;overflow:auto;overflow-wrap:anywhere;user-select:text;font:14px/22px system-ui,sans-serif";
  root.replaceChildren(content);
  let view: ChatBlock | undefined;
  let latest: ChatBlockProps | undefined;
  let disposed = false;

  // The virtual list can recycle this node before either chunk has loaded.
  async function start(props: ChatBlockProps) {
    try {
      const component = props.kind === "mermaid" ? await import("./mermaid-view") : await import("./openui-view");
      if (latest !== props) return;
      content.replaceChildren();
      view = component.mount(content, suggest);
      view.update(props);
    } catch {
      if (latest !== props) return;
      view?.destroy();
      view = undefined;
      showSource(content, props.source, "预览无法加载，已显示源码。");
    }
  }

  return {
    update(props) {
      if (disposed) return;
      const previous = latest;
      // In particular, an NSH resize can replay the exact same props.
      if (previous && previous.kind === props.kind && previous.source === props.source &&
        previous.streaming === props.streaming && previous.dark === props.dark) return;
      latest = { ...props };
      const limit = props.kind === "mermaid" ? maxDiagramLength : 65_536;
      if (props.source.length > limit || !props.source.trim()) {
        view?.destroy();
        view = undefined;
        if (props.source.length > limit) showSource(content, props.source, "内容过长，已显示源码。");
        else content.textContent = props.streaming ? "等待内容…" : "内容为空";
      } else if (view && previous?.kind === props.kind && props.source.startsWith(previous.source)) {
        // Preserve the SDK's incremental parser only for successive prefixes.
        view.update(latest);
      } else {
        view?.destroy();
        view = undefined;
        content.textContent = "正在加载预览…";
        void start(latest);
      }
    },
    destroy() {
      disposed = true;
      latest = undefined;
      view?.destroy();
      view = undefined;
      content.remove();
    },
  };
}
