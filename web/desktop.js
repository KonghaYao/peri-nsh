// Only this static page is loaded in the desktop WebView. No token, user
// content or pairing data is ever part of its URL or executable JavaScript.
import { mountChatBlock } from "./blocks.js"

const root = document.getElementById("preview")
const report = (s) => window.nsh?.postMessage(s)
const view = mountChatBlock(root, text => report("draft:" + text))
const resize = new ResizeObserver(() => report(String(Math.ceil(root.getBoundingClientRect().height))))
resize.observe(root)
window.addEventListener("message", (event) => {
  if (typeof event.data !== "string") return
  let block
  try { block = JSON.parse(event.data) } catch { return }
  if (block && (block.kind === "mermaid" || block.kind === "openui") && typeof block.source === "string") {
    view.update(block)
  }
})
window.addEventListener("pagehide", () => {
  resize.disconnect()
  view.destroy()
}, { once: true })
report("ready")
