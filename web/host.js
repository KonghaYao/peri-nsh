// NSH copies this host module verbatim. No extra host capabilities are exposed.
export function createHost(player) {
  // Chromium can stop dispatching input after an empty textarea reflows
  // behind an inert dialog. Recompute text layout when the dialog closes.
  const inertEditor = document.createElement("style")
  inertEditor.textContent = "[inert] textarea:placeholder-shown { tab-size: 4 }"
  document.head.append(inertEditor)
  player.registerComponent("peri.chatBlock", mount)
  return { call() { throw new Error("Unsupported host call") } }
}

function mount(ctx) {
  const element = document.createElement("div")
  const root = document.createElement("div")
  element.append(root)
  const resize = new ResizeObserver(() => {
    const height = Math.ceil(root.getBoundingClientRect().height)
    if (height > 0) ctx.emit("resize", height)
  })
  resize.observe(root)
  let disposed = false
  let view
  let block
  import("./chat/blocks.js").then(({ mountChatBlock }) => {
    if (disposed) return
    view = mountChatBlock(root, text => ctx.emit("suggest", text))
    if (block) view.update(block)
  }).catch(() => { if (!disposed) ctx.emit("unavailable", true) })
  return {
    element,
    setProp(name, value) {
      if (name !== "block" || !value) return
      block = value
      view?.update(block)
    },
    destroy() {
      disposed = true
      resize.disconnect()
      view?.destroy()
    },
  }
}
