import "./openui-config";
import { OpenUIErrorBoundary, OpenUIProgram } from "@peri-code/sdk/openui/renderer";
import { createRoot } from "react-dom/client";
import type { ChatBlock } from "./chat-blocks";

function sourceView(source: string) {
  return (
    <>
      <div>无法展示此 OpenUI 内容，已显示源码。</div>
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "6px 0 0", font: "13px/21px ui-monospace,monospace" }}>
        {source}
      </pre>
    </>
  );
}

export function mount(node: HTMLElement, suggest: (text: string) => void): ChatBlock {
  // Only pass the human-readable follow-up to the draft editor. Never forward
  // hidden context, form state, URLs or model-generated command payloads.
  // Link and Sources render ordinary anchors outside the SDK action handler.
  const stripLinks = new MutationObserver(() => {
    node.querySelectorAll("a[href]").forEach(link => link.removeAttribute("href"));
  });
  stripLinks.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ["href"] });
  const status = document.createElement("div");
  status.setAttribute("role", "status");
  status.style.cssText = "font-size:12px;color:#676767";
  const card = document.createElement("div");
  node.append(card, status);
  const root = createRoot(card);
  return {
    update({ source, streaming }) {
      const fallback = sourceView(source);
      status.textContent = "";
      root.render(
        <OpenUIErrorBoundary fallback={fallback} resetKey={source}>
          <OpenUIProgram
            program={source}
            isStreaming={streaming}
            actionsEnabled={!streaming}
            onAction={({ type, humanFriendlyMessage }) => {
              if (streaming) return;
              const text = humanFriendlyMessage?.trim();
              if (type === "continue_conversation" && text && text.length <= 4096) {
                status.textContent = "";
                suggest(text);
              } else {
                status.textContent = "仅支持将简短追问填入草稿。";
              }
            }}
            fallbackText={source}
            renderText={sourceView}
          />
        </OpenUIErrorBoundary>,
      );
    },
    destroy() {
      stripLinks.disconnect();
      root.unmount();
      card.remove();
      status.remove();
    },
  };
}
