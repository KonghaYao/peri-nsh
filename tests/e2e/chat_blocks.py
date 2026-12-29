"""Drive the packaged renderer over the bridge's real CSP, simulating the WebView transport."""

from urllib.parse import urljoin

from playwright.sync_api import expect


def check_blocks(page):
    # A separate context should be sufficient, with no pairing/session state.
    preview = page.context.browser.new_page()
    assets = urljoin(page.url, "/chat/")
    unexpected = []

    def static_only(route):
        if route.request.url.startswith(assets):
            route.continue_()
        else:
            unexpected.append(route.request.url)
            route.abort()

    def render(kind, source, streaming=False):
        preview.evaluate("data => window.postMessage(JSON.stringify(data), location.origin)",
                         {"kind": kind, "source": source, "streaming": streaming})

    try:
        preview.on("pageerror", lambda error: unexpected.append(str(error)))
        preview.route("**/*", static_only)
        preview.add_init_script("""
            window.reports = [];
            window.nsh = { postMessage: data => reports.push(data) };
            addEventListener("securitypolicyviolation", e => reports.push(e.violatedDirective));
        """)
        preview.goto(assets + "desktop.html")
        preview.wait_for_function("reports.includes('ready')", timeout=8000)
        host = preview.locator("#preview")
        source = host.locator("pre")

        flow = "flowchart LR\nA[输入] --> B[提交]\nclassDef done fill:#ddf2e5,color:#155237\nclass B done"
        render("mermaid", flow, streaming=True)
        image = host.get_by_role("img", name="Mermaid 图表")
        expect(image).to_be_visible()
        assert image.evaluate("img => img.complete && img.naturalWidth > 0")
        assert 0 < image.bounding_box()["width"] <= 520
        host.get_by_role("button", name="放大图表").click()
        assert image.bounding_box()["width"] > 520
        host.get_by_role("button", name="缩小图表").click()
        assert image.bounding_box()["width"] <= 520
        render("mermaid", "flowchart LR\nA -->")
        expect(source).to_contain_text("A -->")
        external = 'flowchart LR\nA --> B\nclick B "https://example.org/"'
        render("mermaid", external)
        expect(source).to_have_text(external)

        partial = 'root = Stack([title])\ntitle = Text("检查完成")'
        render("openui", partial, streaming=True)
        expect(host.get_by_text("检查完成", exact=True)).to_be_visible()
        program = ('root = Stack([ref, more])\nref = Link("外链", "https://example.org/")\n'
                   'more = Button("继续", @ToAssistant("继续检查", {extra: "ignore"}), "secondary")')
        render("openui", program, streaming=True)
        action = host.get_by_role("button", name="继续")
        expect(action).to_be_disabled()
        render("openui", program)
        expect(host.get_by_text("外链", exact=True)).to_be_visible()
        expect(host.locator("a[href]")).to_have_count(0)
        expect(action).to_be_enabled()
        action.click()
        preview.wait_for_function("reports.includes('draft:继续检查')", timeout=4000)
        render("openui", 'root = Stack([out])\nout = Button("外部", @OpenUrl("https://example.org/"))')
        host.get_by_role("button", name="外部").click()
        expect(host.get_by_role("status")).to_contain_text("仅支持")
        render("openui", "root = Stack([missing])")
        expect(source).to_have_text("root = Stack([missing])")

        # A recycled row must not be overwritten by a pending diagram render.
        render("mermaid", flow, streaming=True)
        render("openui", partial)
        expect(host.get_by_text("检查完成", exact=True)).to_be_visible()
        preview.wait_for_timeout(350)
        expect(host.locator("img")).to_have_count(0)
        assert preview.evaluate("reports.some(m => Number(m) > 0)")
        assert preview.evaluate("reports.every(m => m === 'ready' || m === 'draft:继续检查' || Number.isFinite(Number(m)))"), preview.evaluate("reports")
        assert not unexpected, unexpected
    finally:
        preview.close()
