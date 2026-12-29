"""Create a team from Markdown and observe cross-session delegation in managed Mini."""
import argparse
import tempfile
from pathlib import Path
from threading import Event

from playwright.sync_api import expect, sync_playwright

from dogfood import client, fixture, ok
from model import provider, text

PROJECT = "软件工厂"
LEAD = "项目负责人"
ENGINEER = "全栈工程师"
QA = "质量与发布工程师"
GOAL = "安排周五的小范围试用，列出上线前需要确认的事项。"
PLAN = "整理试用范围和交付清单，安排工程师核对登录流程。"
CHECK = "梳理登录流程的检查步骤，列出通过条件。"
REPORT = "检查步骤已整理。先验证登录和退出，再检查会话过期后的重新登录。三项均通过后，再开放试用。"
RELEASE = "列出回滚条件和负责人，发布前逐项确认。"
NOTES = "建议将登录失败率和数据同步异常作为回滚条件，由发布负责人确认是否暂停试用。"


def exercise(page, enter, model, screens):
    original = model.reply
    received = []
    release = Event()
    responses = {
        GOAL: "建议分两步准备，先确定试用范围，再确认回滚条件。\n\n"
              f"分派给【{LEAD}】：{PLAN}\n\n分派给【{QA}】：{RELEASE}",
        PLAN: f"本次先邀请内部用户试用。周四确认登录、同步和回滚方案，周五根据检查结果决定是否开放。\n\n分派给【{ENGINEER}】：{CHECK}",
        CHECK: REPORT,
        RELEASE: NOTES,
    }

    def respond(body):
        for message in reversed(body["messages"]):
            if message["role"] != "user":
                continue
            raw = text(message)
            if raw.startswith("<system-reminder"):
                continue
            prompt = raw.partition('\n\n<peri-context id="')[0]
            if prompt in responses:
                received.append(raw)
                if prompt == CHECK:
                    release.wait(20)
                return responses[prompt]
            break
        return original(body)

    model.reply = respond
    errors, sends, prepared = [], [], []
    page.on("response", lambda r: prepared.append(r) if r.url.endswith("/api/prepare") else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: sends.append(r.post_data_json) if r.url.endswith(("/api/send", "/api/tasks/create")) else None)
    page.on("response", lambda r: errors.append((r.status, r.url.split("/")[-1])) if r.status >= 400 else None)
    sidebar = page.get_by_test_id("sidebar")
    dialog = page.get_by_role("dialog")
    chain = page.get_by_test_id("task-chain")
    chief = page.get_by_test_id("sidebar-chief")

    def button(label, scope=page):
        return scope.get_by_role("button", name=label, exact=True).first

    def field(label):
        return page.get_by_role("textbox", name=label, exact=True).first

    def shot(name):
        if screens:
            page.mouse.move(2, 2)
            page.wait_for_timeout(300)
            page.screenshot(path=screens / (name + ".png"), animations="disabled",
                            mask=[page.locator('input[type="password"]')])

    def member(name, role, lead=False):
        button("在 " + PROJECT + " 新建成员", sidebar).click()
        field("成员名称").fill(name)
        field("职责说明").fill(role)
        if lead:
            button("设为项目首席").click()
            shot("create-member")
        with page.expect_response("**/api/prepare") as response:
            button("创建成员").click()
        expect(dialog).to_have_count(0)
        expect(page.get_by_test_id("conversation-title")).to_have_text(name)
        return response.value.json()["sessionId"]

    def assign(name, expected, progress):
        if name == LEAD:
            button("分派任务", chain).click()
            shot("choose-member")
            button(name, dialog).click()
        else:
            button("分派给 " + name).click()
        expect(field("任务内容")).to_have_value(expected)
        if name == LEAD:
            shot("assign-task")
        with page.expect_request("**/api/tasks/create") as request:
            button("确认分派", dialog).click()
        if name == ENGINEER:
            try:
                current = button(ENGINEER, sidebar)
                expect(current.get_by_test_id("sidebar-task")).to_have_attribute("aria-label", expected)
                expect(current.get_by_test_id("sidebar-task")).to_contain_text(expected[:10])
                expect(current.get_by_text("执行中", exact=True)).to_be_visible()
                expect(sidebar.get_by_test_id("sidebar-task")).to_have_count(1)
                expect(button("返回运行中的聊天")).to_contain_text("执行中")
                button("任务链", chain).click()
                expect(chain.get_by_text(expected, exact=False)).to_be_visible()
                expect(chain.get_by_text("执行中", exact=True)).to_be_visible()
                shot("active-task")
                if screens:
                    page.set_viewport_size({"width": 390, "height": 844})
                    button("打开侧栏").click()
                    expect(current.get_by_test_id("sidebar-task")).to_have_attribute("aria-label", expected)
                    shot("mobile-task")
                    page.set_viewport_size({"width": 1440, "height": 960})
            finally:
                release.set()
        expect(chain.get_by_text(progress, exact=True)).to_be_visible(timeout=30000)
        expect(sidebar.get_by_test_id("sidebar-task")).to_have_count(0)
        return request.value.post_data_json

    try:
        enter(page)
        button("新建项目", sidebar).click()
        expect(button("我的项目", sidebar)).to_have_count(0)
        field("项目名称").fill(PROJECT)
        button("软件研发").click()
        expect(button("编辑 " + LEAD)).to_be_visible()
        assert "版本" in field("项目说明").input_value()
        shot("new-team")
        if screens:
            page.set_viewport_size({"width": 390, "height": 844})
            shot("mobile-team-form")
            page.set_viewport_size({"width": 1440, "height": 960})
        button("编辑 " + ENGINEER).click()
        field("职责说明").fill("负责 Web 应用与接口实现。交付登录流程的自动化测试和复现步骤。")
        shot("edit-agent")
        button("收起").click()
        button("调研分析").click()
        button("软件研发").click()
        expect(page.get_by_text("负责 Web 应用", exact=False)).to_be_visible()
        field("项目说明").fill("只在试用环境验证。")
        assert not prepared and not sends
        button("创建项目").click()
        expect(page.get_by_test_id("conversation-title")).to_have_text(LEAD)
        assert len(prepared) == 3 and not sends
        lead, engineer, qa = [r.json()["sessionId"] for r in prepared]
        assert [r.request.post_data_json["title"] for r in prepared] == [LEAD, ENGINEER, QA]
        expect(button("我的项目", sidebar)).to_have_count(0)
        ok("Created three real sessions from a Markdown template and opened the project chief without sending")
        button(ENGINEER, sidebar).click()
        field("消息").fill("保留工程师的个人草稿")
        with page.expect_response("**/api/prepare") as opened:
            chief.click()
        executive = opened.value.json()["sessionId"]
        assert len({lead, engineer, qa, executive}) == 4
        field("消息").fill(GOAL)
        button("发送").click()
        expect(page.get_by_test_id("conversation").get_by_text("建议分两步准备", exact=False)).to_be_visible()
        expect(button("发送")).to_be_visible()
        assert len(sends) == 1 and sends[0]["sessionId"] == executive
        assert LEAD in received[0] and "只在试用环境" not in received[0]
        shot("proposals")
        first = assign(LEAD, PLAN, "1 / 1 已完成")
        assert first["to"] == lead and "只在试用环境" in first["text"]
        assert "由首席执行官分派" in first["text"]
        second = assign(QA, RELEASE, "2 / 2 已完成")
        assert second["to"] == qa
        button("任务链", chain).click()
        shot("chief-quest")
        button("查看任务 · 派给 " + LEAD, chain).click()
        expect(dialog.get_by_text("本次先邀请", exact=False)).to_be_visible()
        button("打开 " + LEAD + " 的会话", dialog).click()
        expect(page.get_by_text("Task 来自 首席执行官", exact=False)).to_be_visible()
        third = assign(ENGINEER, CHECK, "2 / 2 已完成")
        assert third["to"] == engineer and "由项目负责人分派" in third["text"]
        assert "个人草稿" not in third["text"]
        assert "负责 Web 应用与接口实现" in third["text"]
        ok("Task chain and sidebar displayed the identical running task, then restored the preview")
        shot("lead-quests")
        button("查看任务 · 派给 " + ENGINEER, chain).click()
        expect(dialog.get_by_text(REPORT, exact=True)).to_be_visible()
        shot("task-report")
        button("引用结果到输入框", dialog).click()
        assert REPORT in field("消息").input_value()
        button(ENGINEER, sidebar).click()
        expect(field("消息")).to_have_value("保留工程师的个人草稿")
        expect(page.get_by_test_id("conversation").get_by_text(REPORT, exact=True)).to_be_visible()
        shot("member-quest")
        ok("One CEO Quest delegated twice, then the project lead delegated to an existing engineer session")
        page.reload()
        with page.expect_response("**/api/workspace/save") as saved:
            chief.click()
        assert saved.value.ok
        expect(chain.get_by_text("2 / 2 已完成", exact=True)).to_be_visible()
        button("任务链", chain).click()
        button("查看任务 · 派给 " + QA, chain).click()
        expect(dialog.get_by_text(NOTES, exact=True)).to_be_visible()
        button("关闭", dialog).click()
        expect(dialog).to_have_count(0)
        page.reload()
        expect(page.get_by_test_id("conversation-title")).to_have_text("首席执行官")
        expect(button("查看分派结果 " + QA)).to_be_visible()
        page.set_viewport_size({"width": 390, "height": 844})
        shot("mobile-quest")
        button("打开侧栏").click()
        shot("mobile-team")
        button(ENGINEER, sidebar).click()
        expect(field("消息")).to_have_value("保留工程师的个人草稿")
        assert len(sends) == 4 and not errors, (len(sends), errors)
        ok("Reloaded task links and exact turn result, kept member draft and did not resubmit")
        page.set_viewport_size({"width": 1440, "height": 960})
        member("设计负责人", "验证关键路径的交互。", True)
        assert len(sends) == 4 and not errors, errors
        ok("Extended a template project with a manually defined lead")
    except Exception:
        release.set()
        shot("failed")
        print("requests", len(sends), "errors", errors, flush=True)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium")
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
