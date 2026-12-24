import mermaid from "mermaid";
import { maxDiagramLength, showSource, type ChatBlock, type ChatBlockProps } from "./chat-blocks";

// Mermaid measures labels in a temporary DOM before returning the SVG. Keep
// directives, markup and external resources out of that step too. The only
// custom styling allowed here is a list of literal node/line colors.
function staticDiagram(text: string): boolean {
  if (/^\s*---|%%\s*\{|<\/?[a-z!]|!\[|@import|\bclick\s|\burl\s*\(/i.test(text)) return false;
  if (/\b(?:img|image|href|links?|icon|https?|javascript|data|blob|file)\s*:|\/\//i.test(text)) return false;
  return text.split(/[\n;]/).every(line => {
    if (!/\b(?:style|classDef|linkStyle)\s/i.test(line)) return true;
    const rule = /^\s*(?:style|classDef|linkStyle)\s+[\w,-]+\s+(.+)$/i.exec(line);
    return rule && rule[1].split(",").every(pair => /^\s*(?:fill|stroke|color)\s*:\s*#[a-f0-9]{3,8}\s*$/i.test(pair));
  });
}

let diagramId = 0;
// Mermaid configuration is module-global, so initialize and draw one at a time.
let queue = Promise.resolve();

// Keep inline diagrams compact. At larger sizes the scrolling region is
// bounded by the host, so reading a long graph doesn't push the chat away.
function zoomable(image: HTMLImageElement) {
  const button = document.createElement("button");
  button.type = "button";
  button.style.cssText = "display:block;margin:6px auto 10px;border:0;padding:0;background:none";
  image.style.cssText = "display:block;width:100%;object-fit:contain";
  button.append(image);
  function zoom(expanded: boolean) {
    button.title = expanded ? "缩小图表" : "放大图表";
    button.setAttribute("aria-label", button.title);
    button.style.cursor = expanded ? "zoom-out" : "zoom-in";
    button.style.width = expanded ? "max(100%, 1040px)" : "min(520px, 100% - 16px)";
    image.style.maxHeight = expanded ? "none" : "320px";
    button.onclick = () => zoom(!expanded);
  }
  zoom(false);
  return button;
}

export function mount(node: HTMLElement): ChatBlock {
  let latest: ChatBlockProps | undefined;
  let timer: number | undefined;

  async function draw(props: ChatBlockProps) {
    if (props !== latest) return;
    const scratch = document.createElement("div");
    scratch.style.cssText = "position:fixed;left:-10000px;width:784px;visibility:hidden;pointer-events:none";
    scratch.setAttribute("aria-hidden", "true");
    document.body.append(scratch);
    try {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        htmlLabels: false,
        suppressErrorRendering: true,
        maxTextSize: maxDiagramLength,
        maxEdges: 250,
        fontFamily: "system-ui, sans-serif",
        theme: props.dark ? "dark" : "base",
        themeVariables: props.dark ? {} : {
          background: "#ffffff",
          primaryColor: "#f0f4fb",
          primaryTextColor: "#223554",
          primaryBorderColor: "#a3b3d0",
          lineColor: "#7587a6",
          secondaryColor: "#e8eff9",
          tertiaryColor: "#f7f9fc",
          edgeLabelBackground: "#ffffff",
        },
        flowchart: { nodeSpacing: 20, rankSpacing: 44, padding: 10 },
      });
      const { svg } = await mermaid.render("periDiagram" + ++diagramId, props.source, scratch);
      if (props !== latest) return;
      // An image context supplies no scripting, navigable links or document
      // CSS. Never insert the generated markup into the NSH host document.
      const image = new Image();
      image.alt = "Mermaid 图表";
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
      await image.decode();
      if (props === latest) node.replaceChildren(zoomable(image));
    } catch {
      if (props !== latest) return;
      if (!props.streaming) showSource(node, props.source, "无法绘制图表，已显示源码。");
    } finally {
      scratch.remove();
    }
  }

  return {
    update(props) {
      latest = props;
      window.clearTimeout(timer);
      if (!staticDiagram(props.source)) {
        showSource(node, props.source, "图表含配置、样式或外部引用，仅显示源码。");
        return;
      }
      if (!props.streaming || !node.querySelector("img")) node.textContent = "正在绘制图表…";
      const schedule = () => { queue = queue.then(() => draw(props)); };
      if (props.streaming) timer = window.setTimeout(schedule, 250);
      else schedule();
    },
    destroy() {
      latest = undefined;
      window.clearTimeout(timer);
      node.replaceChildren();
    },
  };
}
