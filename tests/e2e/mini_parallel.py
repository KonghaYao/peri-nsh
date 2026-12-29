"""Run two independent member conversations against a real managed Mini."""
import argparse
import tempfile
from pathlib import Path
from threading import Event

from playwright.sync_api import expect, sync_playwright

from dogfood import client, fixture, ok
from mini_team import CHECK, ENGINEER, GOAL, LEAD, NOTES, PROJECT, QA, RELEASE, REPORT
from model import ASK, EXPAND, REVIEW, provider, text


def exercise(page, enter, model):
    sidebar = page.get_by_test_id("sidebar")
    title = page.get_by_test_id("conversation-title")
    chat = page.get_by_test_id("conversation")
    errors, sends = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("response", lambda r: errors.append((r.status, r.url.split("/")[-1])) if r.status >= 400 else None)
    page.on("request", lambda r: sends.append(r.post_data_json) if r.url.endswith("/api/send") else None)

    def button(name, scope=page):
        return scope.get_by_role("button", name=name, exact=True).first

    def member(name):
        button(name, sidebar).click()
        expect(title).to_have_text(name)

    def running(name):
        expect(button(name, sidebar).get_by_text("生成中", exact=True)).to_be_visible()

    def send(prompt):
        page.get_by_role("textbox", name="消息", exact=True).first.fill(prompt)
        expect(button("发送")).to_be_enabled()
        with page.expect_request("**/api/send") as request:
            button("发送").click()
        return request.value.post_data_json

    def control(method, label, owner):
        with page.expect_response("**/api/" + method) as response:
            button(label).click()
        assert response.value.ok, response.value.status
        body = response.value.request.post_data_json
        assert (body["sessionId"], body["turnId"]) == (owner["sessionId"], owner["turnId"])

    enter(page)
    button("新建项目", sidebar).click()
    page.get_by_role("textbox", name="项目名称", exact=True).first.fill(PROJECT)
    button("软件研发").click()
    button("创建项目").click()
    expect(title).to_have_text(LEAD)

    # The fixture streams part of EXPAND and withholds the terminal frame.
    member(ENGINEER)
    engineer = send(EXPAND)
    expect(chat).to_contain_text("正在展开检查项")
    running(ENGINEER)
    member(QA)
    expect(chat).not_to_contain_text("正在展开检查项")
    qa = send(ASK)
    assert qa["sessionId"] != engineer["sessionId"]
    expect(button("提交回答")).to_be_disabled()
    for choice in ("小范围试用", "登录流程", "文件同步"):
        button(choice).click()
    control("answer", "提交回答", qa)
    expect(chat).to_contain_text("收到选择")
    expect(button("发送")).to_be_visible()
    running(ENGINEER)
    assert model.answered and model.calls.count("AskUserQuestion") == 1
    ok("QA answered a live question and finished while the engineer was still streaming")

    # REVIEW is held independently. Stopping the earlier turn must not stop the newer one.
    review = send(REVIEW)
    assert review["sessionId"] == qa["sessionId"] and review["turnId"] != qa["turnId"]
    expect(chat).to_contain_text("回访计划已准备好")
    running(ENGINEER)
    running(QA)
    member(ENGINEER)
    expect(chat).to_contain_text("正在展开检查项")
    expect(chat).not_to_contain_text("回访计划已准备好")
    control("cancel", "停止生成", engineer)
    expect(chat).to_contain_text("已停止")
    expect(button("发送")).to_be_visible()
    model.closed.set()
    running(QA)
    member(QA)
    expect(chat).to_contain_text("回访计划已准备好")
    expect(button("停止生成")).to_be_visible()
    model.review.set()
    expect(button("发送")).to_be_visible()
    expect(chat).not_to_contain_text("已停止")
    ok("Both members streamed independently and cancelling the engineer left QA running")

    page.reload()
    member(ENGINEER)
    expect(chat).to_contain_text(EXPAND)
    expect(chat).not_to_contain_text("收到选择")
    expect(chat).not_to_contain_text(REVIEW)
    member(QA)
    expect(chat).to_contain_text("收到选择")
    expect(chat).to_contain_text("回访计划已准备好")
    expect(chat).not_to_contain_text(EXPAND)
    assert sends == [engineer, qa, review] and not errors, (len(sends), errors)
    ok("Reload restored each member's own history without resubmitting")

    # Keep both real Mini turns at the provider, so optimistic task badges
    # alone cannot make a serialized implementation pass.
    chain = page.get_by_test_id("task-chain")
    jobs = {ENGINEER: (CHECK, REPORT), QA: (RELEASE, NOTES)}
    started = {name: Event() for name in jobs}
    release = {name: Event() for name in jobs}
    original = model.reply

    def respond(body):
        for message in reversed(body["messages"]):
            if message["role"] != "user" or text(message).startswith("<system-reminder"):
                continue
            prompt = text(message).partition('\n\n<peri-context id="')[0]
            if prompt == GOAL:
                return "\n\n".join(f"分派给【{name}】：{work}" for name, (work, _) in jobs.items())
            for name, (work, result) in jobs.items():
                if prompt == work:
                    started[name].set()
                    release[name].wait(45)
                    return result
            break
        return original(body)

    model.reply = respond
    try:
        member(LEAD)
        send(GOAL)
        for name, (work, _) in jobs.items():
            button("分派给 " + name).click()
            expect(page.get_by_role("textbox", name="任务内容", exact=True)).to_have_value(work)
            button("确认分派").click()
            expect(button(name, sidebar).get_by_test_id("sidebar-task")).to_have_attribute("aria-label", work)
            assert started[name].wait(12), name
        expect(sidebar.get_by_test_id("sidebar-task")).to_have_count(2)
        button("任务链", chain).click()
        for name, (work, _) in jobs.items():
            row = button("查看任务 · 派给 " + name, chain)
            expect(row).to_contain_text(work)
            expect(row).to_contain_text("执行中")
        release[QA].set()
        expect(chain).to_contain_text("1 / 2 已完成")
        expect(button(QA, sidebar).get_by_test_id("sidebar-task")).to_have_count(0)
        expect(button(ENGINEER, sidebar).get_by_test_id("sidebar-task")).to_have_attribute("aria-label", CHECK)
        expect(button("查看任务 · 派给 " + ENGINEER, chain)).to_contain_text("执行中")
        release[ENGINEER].set()
        expect(chain).to_contain_text("2 / 2 已完成")
        expect(sidebar.get_by_test_id("sidebar-task")).to_have_count(0)
        assert not errors, errors
        ok("One Quest ran both delegated jobs at once and each sidebar task cleared on its own completion")
    finally:
        for gate in release.values():
            gate.set()
        model.reply = original


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="nsh-") as path, provider() as model, sync_playwright() as pw:
        with client(*fixture(Path(path), model)) as enter:
            browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
            try:
                page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN")
                page.set_default_timeout(15000)
                expect.set_options(timeout=12000)
                exercise(page, enter, model)
            finally:
                model.closed.set()
                model.review.set()
                browser.close()


if __name__ == "__main__":
    main()
