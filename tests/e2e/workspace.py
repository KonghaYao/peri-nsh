"""Drive the packaged workbench with sample projects and a loopback Mini."""
import argparse
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from long_gateway import TITLE, workbench


ROOT = Path(__file__).resolve().parents[2]
FEEDBACK = "移动端体验反馈.md"
PROMPT = "请结合用户反馈，整理移动端的优先改进项。"


def seed(page, gateway):
    # The fixture serves one real transcript. Only the workspace and the list
    # include additional entries, so navigation can also exercise the sidebar.
    titles = [TITLE, "首页首屏与移动端布局", "搜索框的中文输入体验", "整理本周用户访谈",
              "夜间主题的色彩对比", "需求优先级与排期", "日历订阅与提醒", "跨设备同步方案", "提炼设计语言"]
    sessions = [
        dict(sessionId=gateway.sid if i == 0 else f"sample-{i}", title=title,
             updatedAt=f"2026-12-{24 - i:02}T13:10:00.000Z")
        for i, title in enumerate(titles)
    ]
    sources = [
        (FEEDBACK, "用户在输入法选词时按回车会提前搜索。", "file"),
        ("Orbit 设计规范", "导航与搜索使用统一的焦点样式，所有交互均可通过键盘完成。", "note"),
        ("首页改版需求.md", "首屏强调主要操作，保留产品预览。", "file"),
        ("发布检查清单", "核对触屏、窄屏与输入法行为。", "note"),
    ]
    workspace = dict(
        version=2, project="default", profile="林知远",
        projects=[
            dict(id="default", title="Orbit 官网重构", instructions="聚焦首页、搜索和移动端体验，优先解决用户访谈中反复提到的问题。"),
            dict(id="calendar", title="朝夕日历", instructions=""),
            dict(id="design", title="设计资料库", instructions=""),
            dict(id="empty", title="个人空间", instructions=""),
        ],
        sessions={s["sessionId"]: dict(project="default" if i < 6 else "calendar" if i < 8 else "design")
                  for i, s in enumerate(sessions)},
        drafts={"t:sample-2": dict(text="先确认输入事件", sources=[])},
        sources=[dict(id=f"note-{i}", project="default", title=title, body=body, kind=kind)
                 for i, (title, body, kind) in enumerate(sources)],
    )

    def initial(route):
        res = route.fetch()
        assert res.ok
        route.fulfill(response=res, json=dict(revision=res.json()["revision"], workspace=workspace))

    page.route("**/api/workspace", initial, times=1)
    page.route("**/api/list", lambda route: route.fulfill(response=route.fetch(), json=dict(sessions=sessions)))


def exercise(page, enter, gateway, screens):
    def button(label):
        return page.get_by_role("button", name=label, exact=True).first

    def field(label):
        return page.get_by_role("textbox", name=label, exact=True).first

    def capture(name):
        if screens:
            page.mouse.move(0, 0)
            page.screenshot(path=screens / (name + ".png"))

    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    seed(page, gateway)
    enter(page)
    expect(button("打开 " + TITLE)).to_be_visible()
    capture("workspace")
    button("项目来源").click()
    button("引用 " + FEEDBACK).click()
    expect(button("取消引用 " + FEEDBACK)).to_be_visible()
    button("最近聊天").click()
    field("消息").fill(PROMPT)
    button("文件").click()
    expect(button("多选资料")).to_be_visible()
    capture("composer")
    page.keyboard.press("Escape")
    page.keyboard.press("Control+k")
    field("搜索内容").fill("移动端")
    expect(page.get_by_role("dialog").get_by_text(FEEDBACK, exact=True)).to_be_visible()
    capture("search")
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")
    expect(button("从消息中取消引用")).to_be_visible()
    page.keyboard.press("Escape")
    button("朝夕日历").click()
    expect(field("消息")).to_have_value("")
    expect(button("移除引用 " + FEEDBACK)).to_have_count(0)
    button("Orbit 官网重构").click()
    expect(field("消息")).to_have_value(PROMPT)
    expect(button("移除引用 " + FEEDBACK)).to_be_visible()
    page.set_viewport_size({"width": 390, "height": 844})
    expect(button("打开侧栏")).to_be_visible()
    capture("workspace-mobile")
    button("打开侧栏").click()
    button(TITLE).click()
    expect(button("返回项目")).to_be_visible()
    expect(field("消息")).to_have_value("")
    button("返回项目").click()
    expect(field("消息")).to_have_value(PROMPT)
    assert not gateway.prompts, "Navigation must never submit the draft"
    assert not errors, errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium")
    parser.add_argument("--screens", type=Path)
    args = parser.parse_args()
    with workbench(ROOT, 20) as (enter, gateway), sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
        try:
            page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN")
            page.set_default_timeout(8000)
            exercise(page, enter, gateway, args.screens)
            print("Workspace navigation, search, references and draft isolation passed")
        finally:
            browser.close()


if __name__ == "__main__":
    main()
