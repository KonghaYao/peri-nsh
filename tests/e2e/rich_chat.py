"""Check the packaged NSH chat against the loopback gateway and real bridge."""
import argparse
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from chat_blocks import check_blocks
from long_gateway import TITLE, workbench

ROOT = Path(__file__).resolve().parents[2]
REPLY = '''## 选词时保留输入，确认后再搜索

两种 **回车** 触发了同一个动作。提交前检查 `isComposing`，让输入法先完成选词。

```mermaid
flowchart LR
K(按下回车) --> Q{正在选词？}
Q --> C(是 · 继续输入)
Q --> S(否 · 提交搜索)
```

```openui
root = Stack([patch, more])
patch = DiffView([{type: "removed", content: "if (enter) search()", lineNumber: 42}, {type: "added", content: "if (enter && !composing) search()", lineNumber: 42}], "src/SearchBox.tsx", "tsx", true, true)
more = Button("补充回归用例", @ToAssistant("请补充中文输入的回归测试。"), "secondary")
```

选词阶段不触发搜索。'''


def exercise(page, enter, gateway, screenshot):
    gateway.items[-3]["arguments"] = {"file_path": "src/SearchBox.tsx"}
    gateway.items[-2]["output"] = 'const enter = ev.key === "Enter"\nif (enter) search()'
    gateway.items[-1]["content"][0]["text"] = REPLY
    gateway.items[-4]["content"][0]["text"] = "使用输入法选词会提前搜索，帮我看一下。"
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: requests.append(urlsplit(r.url).path))
    page.on("response", lambda r: errors.append(r.status) if r.status >= 400 else None)
    page.add_init_script("""
        window.violations = [];
        addEventListener('securitypolicyviolation', e => violations.push(e.violatedDirective));
    """)

    def button(label):
        return page.get_by_role("button", name=label, exact=True).first

    enter(page)
    expect(button(TITLE)).to_be_visible()
    assert not any(path.startswith("/chat/") for path in requests)
    button(TITLE).click()
    graph = page.locator('img[alt="Mermaid 图表"]')
    card = page.locator('[data-slot="peri-openui"]')
    expect(graph).to_be_visible(timeout=12000)
    expect(card).to_be_visible(timeout=12000)
    expect(button("补充回归用例")).to_be_enabled()
    expect(page.get_by_text("选词阶段不触发搜索。", exact=True)).to_be_visible()
    assert graph.bounding_box()["y"] + graph.bounding_box()["height"] <= card.bounding_box()["y"]
    button("查看源码 Mermaid").click()
    expect(graph).to_have_count(0)
    button("预览 Mermaid").click()
    expect(graph).to_be_visible()
    button("查看源码 OpenUI").click()
    expect(card).to_have_count(0)
    button("预览 OpenUI").click()
    expect(card).to_be_visible()
    summary = page.get_by_test_id("conversation").get_by_test_id("activity-summary")
    expect(summary).to_be_visible()
    summary.click()
    read = page.get_by_role("button", name="工具 Read · 完成", exact=True)
    tool = page.get_by_test_id("conversation").get_by_test_id("tool-card").filter(has=read)
    toggle = tool.get_by_role("button", name="工具 Read · 完成", exact=True)
    output = tool.get_by_text(gateway.items[-2]["output"], exact=True)
    toggle.click()
    expect(output).to_be_visible()
    if screenshot:
        page.mouse.move(0, 0)
        page.screenshot(path=screenshot)
    toggle.click()
    expect(output).to_have_count(0)
    draft = page.get_by_role("textbox", name="消息", exact=True).first
    button("补充回归用例").click()
    expect(draft).to_have_value("请补充中文输入的回归测试。")
    draft.fill("保留这条草稿")
    button("补充回归用例").click()
    button("保留现有草稿").click()
    expect(draft).to_have_value("保留这条草稿")
    page.set_viewport_size({"width": 390, "height": 844})
    expect(graph).to_be_visible()
    expect(card).to_be_visible()
    toggle.click()
    expect(output).to_be_visible()
    for item in (graph, card, tool):
        bounds = item.bounding_box()
        assert 0 <= bounds["x"] <= 390 - bounds["width"] + 1, bounds
    toggle.click()
    expect(draft).to_have_value("保留这条草稿")
    assert not gateway.prompts
    assert not page.evaluate("violations"), page.evaluate("violations")
    assert not errors, errors
    check_blocks(page)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--screenshot", type=Path, help="Save the expanded inline tool card with sample data")
    parser.add_argument("--chromium", help="Local Chromium executable (defaults to Playwright)")
    args = parser.parse_args()
    with workbench(ROOT, 20) as (enter, gateway), sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN")
            page.set_default_timeout(8000)
            exercise(page, enter, gateway, args.screenshot)
            print("Packaged chat and isolated desktop preview passed")
        finally:
            browser.close()


if __name__ == "__main__":
    main()
