"""Use the packaged workbench with a fresh managed Mini, its database and a scripted chat provider."""
import argparse
import json
from pathlib import Path
import tempfile

from playwright.sync_api import expect, sync_playwright

from dogfood import client, fixture, ok
from model import PROJECT_RULE, SUMMARY, provider


PROJECT = "版本交付"
PROFILE = "林川"
SOURCE = "发布节奏"
NOTE = "周三进行小范围试用，周五回访。"
PRIVATE = "不应发送的内部备注"
PROMPT = "请核对这份发布节奏。"
REPLY = "已核对发布节奏"
SUMMARY_REPLY = "发布前请确认版本号、核心流程和回滚方案。"


def exercise(page, enter, model, screens):
    def button(label):
        return page.get_by_role("button", name=label, exact=True).first

    def field(label):
        return page.get_by_role("textbox", name=label, exact=True).first

    def capture(name):
        if screens:
            page.mouse.move(0, 0)
            # NSH also drives native animated values outside the CSS timeline.
            page.wait_for_timeout(250)
            page.screenshot(path=screens / (name + ".png"), animations="disabled",
                            mask=[page.locator('input[type="password"]')])

    def note(title, body):
        button("粘贴文字").click()
        field("名称").fill(title)
        field("正文").fill(body)
        button("保存来源").click()

    def send(prompt, reply):
        field("消息").fill(prompt)
        with page.expect_request("**/api/send") as request:
            button("发送").click()
        expect(page.get_by_text(reply, exact=False).last).to_be_visible(timeout=30000)
        expect(button("发送")).to_be_visible()
        return request.value.post_data_json

    def check_bubbles():
        transcript = page.get_by_test_id("conversation")
        for prompt in (PROMPT, SUMMARY):
            expect(transcript.get_by_text(prompt, exact=True)).to_be_visible()
        for hidden in (PROJECT_RULE, NOTE, PRIVATE):
            expect(transcript.get_by_text(hidden, exact=False)).to_have_count(0)
        history, send_button = transcript.bounding_box(), button("发送").bounding_box()
        assert history and send_button and send_button["y"] >= history["y"] + history["height"] - 1

    def check_page(area):
        expect(area).to_be_visible()
        expect(page.get_by_role("dialog")).to_have_count(0)
        expect(field("消息")).to_be_hidden()
        expect(sidebar).to_be_visible()
        rail, content = sidebar.bounding_box(), area.bounding_box()
        assert rail and content and content["x"] >= rail["x"] + rail["width"] - 1

    errors, sends = [], []

    def record_response(response):
        if "/api/" in response.url and not response.ok:
            errors.append((response.url.split("/api/")[-1], response.status))

    def record_request(request):
        if request.url.endswith("/api/send"):
            sends.append(request.post_data_json["sessionId"])

    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("response", record_response)
    page.on("request", record_request)

    enter(page)
    expect(page.get_by_text("本机托管")).to_be_visible()
    sidebar = page.get_by_test_id("sidebar")
    plugins = page.get_by_test_id("mcp-workspace")
    settings = page.get_by_test_id("settings-workspace")
    sessions = page.get_by_test_id("sessions-workspace")
    form = page.get_by_test_id("project-workspace-form")
    sidebar.get_by_role("button", name="更多", exact=True).locator("img").evaluate("img => img.decode()")
    birds = page.get_by_test_id("spot-birds")
    expect(birds).to_be_visible()
    birds.locator("img").evaluate("img => img.decode()")
    capture("mini-empty-project")
    with page.expect_response("**/api/mcp") as config:
        sidebar.get_by_role("button", name="MCP 插件", exact=True).click()
    assert config.value.ok and config.value.json()["servers"] == []
    expect(plugins.get_by_text("还没有安装插件", exact=True)).to_be_visible()
    check_page(plugins)
    capture("mini-mcp")
    # Sidebar actions remain available. Esc closes the search dialog before leaving this page.
    sidebar.get_by_role("button", name="搜索会话", exact=True).click()
    expect(field("搜索内容")).to_be_visible()
    # Chromium can lose input events if an empty editor reflows behind an inert dialog.
    page.set_viewport_size({"width": 390, "height": 844})
    expect(sidebar).to_have_count(0)
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog")).to_have_count(0)
    expect(button("打开侧栏")).to_be_visible()
    expect(plugins).to_be_visible()
    page.set_viewport_size({"width": 1440, "height": 960})
    expect(sidebar).to_be_visible()
    with page.expect_response("**/api/mcp") as refresh:
        button("刷新已安装插件").click()
    assert refresh.value.ok
    expect(button("刷新已安装插件")).to_be_enabled()
    page.keyboard.press("Escape")
    expect(plugins).to_be_hidden()
    field("消息").fill("插件配置后继续输入")
    expect(field("消息")).to_have_value("插件配置后继续输入")
    expect(button("发送")).to_be_enabled()
    page.set_viewport_size({"width": 390, "height": 844})
    expect(button("打开侧栏")).to_be_visible()
    expect(sidebar).to_have_count(0)
    with page.expect_response("**/api/mcp") as mobile:
        button("MCP 插件").click()
    assert mobile.value.ok
    expect(plugins.get_by_text("还没有安装插件", exact=True)).to_be_visible()
    expect(page.get_by_role("dialog")).to_have_count(0)
    capture("mini-mcp-mobile")
    button("返回工作区").click()
    expect(plugins).to_be_hidden()
    expect(field("消息")).to_have_value("插件配置后继续输入")
    field("消息").fill("")
    ok("Opened MCP beside the sidebar, used search and returned to the same project draft on mobile")
    page.set_viewport_size({"width": 1440, "height": 960})
    button("新建项目").click()
    check_page(form)
    notebook = form.get_by_test_id("spot-notebook")
    expect(notebook).to_be_visible()
    notebook.locator("img").evaluate("img => img.decode()")
    capture("mini-new-project")
    field("项目名称").fill(PROJECT)
    field("项目说明").fill(PROJECT_RULE)
    button("创建项目").click()
    expect(form).to_be_hidden()
    expect(button(PROJECT)).to_be_visible()
    button("编辑项目说明与 Git 绑定").click()
    check_page(form)
    expect(notebook).to_have_count(0)
    expect(field("项目名称")).to_have_value(PROJECT)
    expect(field("项目说明")).to_have_value(PROJECT_RULE)
    capture("mini-project-settings")
    page.keyboard.press("Escape")
    expect(form).to_be_hidden()
    button("添加项目资料").click()
    note(SOURCE, NOTE)
    button("项目来源").click()
    button("添加来源").click()
    note("未选资料", PRIVATE)
    expect(button("引用 未选资料")).to_be_visible()
    button("引用 " + SOURCE).click()
    expect(button("取消引用 " + SOURCE)).to_be_visible()
    button("最近聊天").click()
    expect(button("移除引用 " + SOURCE)).to_be_visible()
    capture("mini-project")
    ok("Paired, read global MCP settings and created a project and two sources through the UI")

    button("选择模型").click()
    field("模型 ID").fill("review-model")
    button("应用于新会话").click()
    with page.expect_response("**/api/prepare") as prepared:
        first = send(PROMPT, REPLY)
    assert prepared.value.json()["model"] == "review-model"
    sid = first["sessionId"]
    assert model.referenced and first["text"].count(NOTE) == 1 and PRIVATE not in first["text"]
    # Cross the breakpoint with a drawer open. Desktop Chat must accept the
    # next message and returning to compact mode must not reopen the drawer.
    page.set_viewport_size({"width": 839, "height": 844})
    button("打开侧栏").click()
    expect(sidebar).to_be_visible()
    page.set_viewport_size({"width": 840, "height": 844})
    expect(button("打开侧栏")).to_be_hidden()
    expect(field("消息")).to_be_visible()
    second = send(SUMMARY, SUMMARY_REPLY)
    page.set_viewport_size({"width": 839, "height": 844})
    expect(button("打开侧栏")).to_be_visible()
    expect(sidebar).to_have_count(0)
    page.set_viewport_size({"width": 1440, "height": 960})
    expect(sidebar).to_be_visible()
    assert second["sessionId"] == sid and second["turnId"] != first["turnId"]
    for payload, prompt in ((first, PROMPT), (second, SUMMARY)):
        assert payload["text"].count(PROJECT_RULE) == payload["text"].count(prompt) == 1
    assert all(value not in second["text"] for value in (NOTE, SOURCE, PRIVATE))
    assert model.user_inputs == [("review-model", first["text"]), ("review-model", second["text"])]
    check_bubbles()
    expect(birds).to_be_hidden()
    capture("mini-chat")
    ok("Verified the selected model ID, project instructions and explicit source selection at the provider")

    field("消息").fill("保留这条会话草稿")
    button("MCP 插件").click()
    expect(plugins.get_by_text("还没有安装插件", exact=True)).to_be_visible()
    expect(page.get_by_test_id("conversation")).to_be_hidden()
    button("返回工作区").click()
    expect(plugins).to_be_hidden()
    expect(field("消息")).to_have_value("保留这条会话草稿")
    check_bubbles()
    ok("Returned from MCP with the same transcript and unsent chat draft")

    sidebar.get_by_role("button", name="个人设置", exact=True).click()
    check_page(settings)
    expect(page.get_by_test_id("conversation")).to_be_hidden()
    field("本地显示名").fill(PROFILE)
    button("黑猫头像").click()
    # A debounced chat draft save may already be in flight.
    with page.expect_response(lambda r: r.url.endswith("/api/workspace/save")
                              and r.request.post_data_json["workspace"]["profile"] == PROFILE) as profile:
        button("保存").click()
    assert profile.value.ok
    expect(sidebar.get_by_text(PROFILE, exact=True)).to_be_visible()
    expect(settings).to_be_visible()
    button("返回工作区").click()
    expect(field("消息")).to_have_value("保留这条会话草稿")
    check_bubbles()
    with page.expect_response("**/api/workspace/save") as cleared:
        field("消息").fill("")
    assert cleared.value.ok

    # Search an unopened session after clearing all in-memory transcript state.
    with page.expect_response("**/api/workspace") as restored:
        page.reload()
    workspace = restored.value.json()["workspace"]
    assert workspace["profile"] == PROFILE
    assert workspace["avatar"] == "cat"
    project_id = next(p["id"] for p in workspace["projects"] if p["title"] == PROJECT)
    assert workspace["sessions"][sid]["project"] == project_id
    assert {s["body"] for s in workspace["sources"] if s["project"] == project_id} == {NOTE, PRIVATE}
    row = page.get_by_test_id("sidebar-session")
    expect(row).to_have_count(1)
    title = row.get_attribute("aria-label")
    assert title and REPLY not in title
    sidebar.get_by_role("button", name="个人设置", exact=True).click()
    check_page(settings)
    expect(field("本地显示名")).to_have_value(PROFILE)
    expect(button("黑猫头像")).to_have_attribute("aria-pressed", "true")
    avatar = sidebar.get_by_role("button", name="个人设置", exact=True).locator("img")
    expect(avatar).to_be_visible()
    avatar.evaluate("img => img.decode()")
    capture("mini-settings")
    button("本地数据").click()
    expect(button("备份当前工作区")).to_be_visible()
    capture("mini-settings-data")
    with page.expect_download() as backup:
        button("备份当前工作区").click()
    contents = backup.value.path().read_text(encoding="utf-8")
    snapshot = json.loads(contents)
    assert snapshot["avatar"] == "cat"
    assert snapshot["profile"] == PROFILE and snapshot["sessions"][sid]["project"] == project_id
    assert REPLY not in contents and SUMMARY_REPLY not in contents
    button("快捷键与帮助").click()
    expect(settings.get_by_text("Enter", exact=False).first).to_be_visible()
    capture("mini-settings-help")
    sidebar.get_by_role("button", name="连接设置", exact=True).click()
    expect(settings.get_by_role("button", name="重新连接", exact=True)).to_be_visible()
    page.keyboard.press("Escape")
    expect(settings).to_be_hidden()

    page.set_viewport_size({"width": 390, "height": 844})
    button("打开侧栏").click()
    sidebar.get_by_role("button", name="个人设置", exact=True).click()
    expect(sidebar).to_be_hidden()
    expect(page.get_by_role("dialog")).to_have_count(0)
    expect(field("本地显示名")).to_have_value(PROFILE)
    for item in (settings, field("本地显示名"), button("保存")):
        box = item.bounding_box()
        assert box and box["x"] >= 0 and box["x"] + box["width"] <= 391, box
    capture("mini-settings-mobile")
    button("返回工作区").click()
    expect(settings).to_be_hidden()
    page.set_viewport_size({"width": 1440, "height": 960})
    expect(sidebar).to_be_visible()
    ok("Saved and reloaded the local profile, backed up data and returned from desktop and mobile settings")

    button("更多").click()
    button("Peri 会话").click()
    check_page(sessions)
    with page.expect_response("**/api/list") as listing:
        button("刷新 Peri 会话").click()
    assert sid in {item["sessionId"] for item in listing.value.json()["sessions"]}
    expect(button("刷新 Peri 会话")).to_be_enabled()
    expect(sessions.get_by_role("button", name="打开会话 " + title, exact=True)).to_be_visible()
    capture("mini-sessions")
    button("已归档").click()
    expect(sessions.get_by_text("暂无已归档的聊天", exact=True)).to_be_visible()
    page.keyboard.press("Escape")
    expect(sessions).to_be_hidden()
    page.keyboard.press("Control+k")
    field("搜索内容").fill(REPLY)
    with page.expect_response("**/api/contains") as match:
        button("搜索未打开的聊天正文").click()
    hit = match.value.json()
    assert hit["sessionId"] == sid and hit["matched"] is True
    results = page.get_by_test_id("search-results")
    expect(results.get_by_text("聊天正文中有匹配")).to_be_visible()
    capture("mini-search")
    with page.expect_response("**/api/load") as loaded, page.expect_response("**/api/search") as searched:
        results.get_by_role("button", name=title, exact=True).click()
    history, search = loaded.value.json(), searched.value.json()
    assert history["sessionId"] == search["sessionId"] == sid and search["total"] == 1
    assert history["model"] == "review-model"
    assert history["messages"][0]["files"] == [SOURCE]
    assert [m["role"] for m in history["messages"]] == ["user", "assistant", "user", "assistant"]
    expect(page.get_by_text("1 / 1", exact=True)).to_be_visible()
    button("关闭查找").click()
    expect(page.get_by_text(SUMMARY_REPLY, exact=False).last).to_be_visible()
    capture("mini-history")
    check_bubbles()
    ok("Reloaded the saved workspace, searched Mini history and opened the matching turn")

    button("分享聊天").click()
    with page.expect_download() as download:
        button("导出 Markdown").click()
    assert download.value.suggested_filename.endswith(".md")
    markdown = download.value.path().read_text(encoding="utf-8")
    assert markdown.count("## 我\n") == markdown.count("## Peri\n") == 2
    assert all(value in markdown for value in (PROMPT, REPLY, SUMMARY, SUMMARY_REPLY))
    # The prompt mentions the source by name too. Check its own attachment line.
    assert markdown.splitlines().count("附件 · " + SOURCE) == 1
    assert all(value not in markdown for value in (PROJECT_RULE, NOTE, PRIVATE))
    page.keyboard.press("Escape")
    ok("Downloaded both turns with the attachment name and no project instructions or source bodies")

    button("聊天选项").click()
    with page.expect_response("**/api/workspace/save") as saved:
        button("归档聊天").click()
    assert saved.value.ok
    expect(row).to_have_count(0)
    page.reload()
    button("更多").click()
    button("已归档").click()
    check_page(sessions)
    archived = sessions.get_by_role("button", name=title, exact=True)
    expect(archived).to_be_visible()
    capture("mini-sessions-archive")
    with page.expect_response("**/api/load") as reopened:
        archived.click()
    expect(sessions).to_be_hidden()
    assert reopened.value.json()["sessionId"] == sid
    expect(page.get_by_text(SUMMARY_REPLY, exact=False).last).to_be_visible()
    expect(row).to_have_count(1)
    check_bubbles()
    button("重新编辑文字").click()
    expect(field("消息")).to_have_value(PROMPT)
    capture("mini-restored")
    assert sends == [sid, sid] and not errors, (sends, errors)
    ok("Archived, reloaded and restored the same Mini conversation without resubmitting either turn")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium", help="Local Chromium executable, defaults to Playwright Chromium")
    parser.add_argument("--screens", type=Path)
    args = parser.parse_args()
    if args.screens:
        args.screens.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="nsh-") as path, provider() as model, sync_playwright() as pw:
        with client(*fixture(Path(path), model)) as enter:
            browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
            try:
                page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN")
                page.set_default_timeout(15000)
                exercise(page, enter, model, args.screens)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
