"""Keep a member queue and an opt-in return turn running after closing the workbench."""
import argparse
from pathlib import Path
import tempfile
from threading import Event

from playwright.sync_api import expect, sync_playwright

from dogfood import client, fixture, ok
from mini_team import CHECK, ENGINEER, GOAL, LEAD, NOTES, PROJECT, RELEASE, REPORT
from model import ASK, provider, text


SUMMARY = "收到回滚方案，试用前请发布负责人确认暂停条件。"


def exercise(browser, enter, model):
    calls, errors, snapshots = [], [], []
    started, release, second, returned = Event(), Event(), Event(), Event()
    original = model.reply

    def respond(body):
        messages = body["messages"]
        if any("<session_title_directive>" in text(m) or "<prediction_directive>" in text(m) for m in messages):
            return original(body)
        for message in reversed(messages):
            if message["role"] != "user" or text(message).startswith("<system-reminder"):
                continue
            prompt = text(message).partition('\n\n<peri-context id="')[0]
            calls.append(prompt)
            if prompt == GOAL:
                return f"分派给【{ENGINEER}】：{CHECK}"
            if prompt == CHECK:
                started.set()
                if not release.wait(60):
                    errors.append("First job timed out")
                return REPORT
            if prompt == RELEASE:
                second.set()
                return NOTES
            if prompt.startswith("成员任务回报"):
                returned.set()
                return SUMMARY
            break
        return original(body)

    def observe(response):
        if response.status >= 400:
            errors.append((response.status, response.url.split("/")[-1]))
        elif response.url.endswith("/api/tasks/list"):
            snapshots.append(response)

    def open_workbench():
        tab = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN")
        tab.set_default_timeout(15000)
        tab.on("pageerror", lambda e: errors.append(str(e)))
        tab.on("response", observe)
        enter(tab)
        return tab

    def button(label, scope=None):
        return (scope or page).get_by_role("button", name=label, exact=True).first

    def field(label):
        return page.get_by_role("textbox", name=label, exact=True).first

    model.reply = respond
    try:
        page = open_workbench()
        sidebar = page.get_by_test_id("sidebar")
        chain = page.get_by_test_id("task-chain")
        dialog = page.get_by_role("dialog")
        current_job = button(ENGINEER, sidebar).get_by_test_id("sidebar-task")
        button("新建项目", sidebar).click()
        field("项目名称").fill(PROJECT)
        button("软件研发").click()
        button("创建项目").click()
        expect(page.get_by_test_id("conversation-title")).to_have_text(LEAD)
        field("消息").fill(GOAL)
        button("发送").click()
        button("分派给 " + ENGINEER).click()
        expect(field("任务内容")).to_have_value(CHECK)
        expect(button("完成后唤醒首席", dialog)).to_be_visible()
        button("确认分派", dialog).click()
        expect(current_job).to_have_attribute("aria-label", CHECK)
        assert started.wait(15), calls

        # A second confirmation creates new work under the same Quest.
        button("分派任务", chain).click()
        button(ENGINEER, dialog).click()
        field("任务内容").fill(RELEASE)
        button("完成后唤醒首席", dialog).click()
        button("确认分派", dialog).click()
        expect(dialog).to_have_count(0)
        button("任务链", chain).click()
        rows = chain.get_by_role("button", name="查看任务 · 派给 " + ENGINEER, exact=True)
        expect(rows.filter(has_text=CHECK)).to_contain_text("执行中")
        expect(rows.filter(has_text=RELEASE)).to_contain_text("排队中")
        expect(current_job).to_have_attribute("aria-label", CHECK)
        assert calls == [GOAL, CHECK], calls
        ok("The second job queued behind the running job without replacing the sidebar task")

        page.close()
        assert not any(context.pages for context in browser.contexts)
        release.set()
        assert second.wait(25), calls
        assert returned.wait(25), calls
        assert calls[:3] == [GOAL, CHECK, RELEASE] and len(calls) == 4, calls
        assert NOTES in calls[3] and REPORT not in calls[3], calls[3]
        ok("With no open tab, Mini finished the queue and only the second job woke the lead")

        snapshots.clear()
        page = open_workbench()
        sidebar = page.get_by_test_id("sidebar")
        button(LEAD, sidebar).click()
        chat = page.get_by_test_id("conversation")
        expect(chat).to_contain_text(SUMMARY)
        expect(button("发送")).to_be_visible()
        expect(page.get_by_test_id("task-chain")).to_contain_text("2 / 2 已完成")
        expect(sidebar.get_by_test_id("sidebar-task")).to_have_count(0)
        with page.expect_response("**/api/load") as loaded:
            button(ENGINEER, sidebar).click()
        member = loaded.value.json()
        history = member["messages"]
        assert [m["text"] for m in history if m["role"] == "user"] == [CHECK, RELEASE]
        assert [m["text"] for m in history if m["role"] == "assistant"] == [REPORT, NOTES]
        expect(chat).to_contain_text(NOTES)
        with page.expect_response("**/api/load") as loaded:
            button(LEAD, sidebar).click()
        lead = loaded.value.json()
        original_quest, wake = [m for m in lead["messages"] if m["role"] == "user"]
        assert original_quest["text"] == GOAL and NOTES in wake["text"]
        assert lead["messages"][-1]["text"] == SUMMARY
        tasks = snapshots[-1].json()["tasks"]
        assert len(tasks) == 2
        assert all(t["from"] == lead["sessionId"] and t["to"] == member["sessionId"]
                   and t["quest"] == original_quest["turnId"] and t["state"] == "completed" for t in tasks)
        by_turn = {t["turn"]: t for t in tasks}
        first, last = [by_turn[m["turnId"]] for m in history if m["role"] == "user"]
        assert not first.get("returnId") and last["returnId"] == wake["turnId"]
        assert len(calls) == 4 and not errors, (calls, errors)
        ok("Reopening restored both jobs and the lead's summary without extra turns")

        # The wake-up is associated with the original Quest, never a new
        # source of autonomous work. Only the user confirms this third job.
        chain = page.get_by_test_id("task-chain")
        dialog = page.get_by_role("dialog")
        button("分派任务", chain).click()
        button(ENGINEER, dialog).click()
        field("任务内容").fill(ASK)
        with page.expect_response("**/api/tasks/create") as posted:
            button("确认分派", dialog).click()
        task = posted.value.json()
        assert task["quest"] == original_quest["turnId"] and not task["wake"]
        expect(button(ENGINEER, sidebar).get_by_test_id("sidebar-task")).to_have_attribute("aria-label", ASK)
        expect(button("提交回答")).to_have_count(0)
        button("任务链", chain).click()
        rows = chain.get_by_role("button", name="查看任务 · 派给 " + ENGINEER, exact=True)
        rows.filter(has_text=ASK).click()
        button("打开 " + ENGINEER + " 的会话", dialog).click()
        expect(button("提交回答")).to_be_disabled()
        for choice in ("小范围试用", "登录流程", "文件同步"):
            button(choice).click()
        with page.expect_response("**/api/answer") as answer:
            button("提交回答").click()
        body = answer.value.request.post_data_json
        assert answer.value.ok and body["sessionId"] == task["to"] and body["turnId"] == task["turn"]
        expect(chat).to_contain_text("收到选择")
        expect(chain).to_contain_text("3 / 3 已完成")
        assert model.answered and model.calls.count("AskUserQuestion") == 1 and not errors, errors
        ok("A background question resumed from the task chain and answered only the requesting member")
    finally:
        release.set()
        model.reply = original


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="nsh-") as path, provider() as model, sync_playwright() as pw:
        with client(*fixture(Path(path), model)) as enter:
            browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
            try:
                expect.set_options(timeout=15000)
                exercise(browser, enter, model)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
