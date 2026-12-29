"""Exercise a real three-level Mini team; only the model replies are scripted."""
import argparse
from collections import Counter
import json
from pathlib import Path
import tempfile
from threading import Event

from playwright.sync_api import expect, sync_playwright

from dogfood import client, fixture, ok
from mini_team import ENGINEER, LEAD, PROJECT, QA
from model import provider, text


GOAL = "完成本周的发布验收。"
PLAN = "组织版本发布检查，同时验证测试环境与回滚流程。"
CHECK = "确认测试环境的登录和退出结果。"
ROLLBACK = "核对回滚演练并给出恢复耗时。"
QUESTION = "登录验证应该使用哪个环境？"
ANSWER = "使用 staging-42，禁止访问线上环境。"
INITIAL = "已在 staging-42 验证登录，检查编号 L-33。"
REVISION = "缺少退出确认，请增加退出验证记录。"
CORRECTED = "登录和退出均通过，完整记录 L-34。"
RECOVERY = "回滚到上个版本耗时 38 秒，记录 RB-81。"
LOGIN_PROOF = "登录及退出日志已复核，凭据 A-17。"
ROLLBACK_PROOF = "回滚低于 60 秒，凭据 B-42。"
FINAL_PROOF = "两个独立检查都通过，验收编号 C-95。"
EXTRA = "另行核实灰度发布的用户范围。"
MANUAL = "此次灰度发布应覆盖多少用户？"
RATIO = "先覆盖百分之五的内部用户。"
REPORT = "灰度比例已设为内部用户的百分之五。"


def passed(evidence, summary):
    return json.dumps({"decision": "pass", "evidence": evidence, "summary": summary}, ensure_ascii=False)


def exercise(page, enter, model, screens):
    started, release = Event(), Event()
    original = model.reply
    calls, errors, posts, snapshots = [], [], [], []

    def respond(body):
        messages = body["messages"]
        if any("<session_title_directive>" in text(m) or "<prediction_directive>" in text(m) for m in messages):
            return original(body)
        inputs = [i for i, m in enumerate(messages) if m["role"] == "user"
                  and not text(m).startswith("<system-reminder")]
        if not inputs:
            return original(body)
        raw = text(messages[inputs[-1]])
        prompt = raw.partition('\n\n<peri-context id="')[0]
        previous = [text(messages[i]).partition('\n\n<peri-context id="')[0] for i in inputs[:-1]]

        def step(name, owner=None, required=()):
            calls.append(name)
            if owner and owner not in previous:
                errors.append((name, "wrong conversation", previous))
            for item in required:
                if item not in raw:
                    errors.append((name, "missing context", item, raw[:1200]))

        if prompt == GOAL:
            step("goal")
            return f"分派给【{LEAD}】：{PLAN}"
        if prompt == PLAN:
            step("plan")
            return f"分派给【{QA}】：{ROLLBACK}\n\n分派给【{ENGINEER}】：{CHECK}"
        if prompt == ROLLBACK:
            step("qa")
            started.set()
            if not release.wait(90):
                errors.append("QA never released")
            return RECOVERY
        if prompt in (CHECK, EXTRA):
            manual = prompt == EXTRA
            results = [text(m) for m in messages[inputs[-1] + 1:] if m["role"] == "tool"]
            if not results:
                step("extra" if manual else "ask", PLAN if manual else None, ["ask_back", "提供补充信息"])
                return model.call(body, "AskUserQuestion", {"questions": [
                    {"header": "ask_back", "question": MANUAL if manual else QUESTION, "multiSelect": False,
                     "options": [{"label": "提供补充信息", "description": "由上级补充任务所需信息"},
                                 {"label": "交由用户确认", "description": "上级无法判断时请用户回答"}]},
                ]})
            step("manual answer" if manual else "resume")
            if not any((RATIO if manual else ANSWER) in value for value in results):
                errors.append(("answer not delivered to Mini tool", results))
            return REPORT if manual else INITIAL
        if prompt.startswith("成员追问"):
            if MANUAL in raw:
                step("defer", GOAL, [EXTRA])
                return '{"manual":true}'
            step("answer", PLAN, [QUESTION, CHECK])
            return json.dumps({"answer": ANSWER}, ensure_ascii=False)
        if prompt.startswith("任务返工"):
            step("revise", CHECK, [REVISION, CHECK])
            return CORRECTED
        if prompt.startswith("任务验收"):
            if EXTRA in raw:
                step("invalid review", GOAL, [REPORT])
                if calls.count("invalid review") == 1:
                    return "应该可以，先通过吧。"
                return '{"decision":"pass","summary":"缺少验收依据"}'
            if GOAL in previous:
                step("chief review", GOAL, [PLAN, LOGIN_PROOF, "登录验证通过", ROLLBACK_PROOF, "回滚通过"])
                if not release.is_set():
                    errors.append("CEO reviewed before the other branch was ready")
                return passed(FINAL_PROOF, "可以发布")
            if RECOVERY in raw:
                step("qa review", PLAN, [ROLLBACK])
                return passed(ROLLBACK_PROOF, "回滚通过")
            if CORRECTED in raw:
                step("login review", PLAN, [CHECK])
                return passed(LOGIN_PROOF, "登录验证通过")
            step("request revision", PLAN, [INITIAL, CHECK])
            return json.dumps({"decision": "rework", "reason": REVISION}, ensure_ascii=False)
        errors.append(("unexpected input", prompt[:150]))
        return "无法识别这项任务。"

    def observe(response):
        if response.status >= 400:
            errors.append((response.status, response.url.split("/")[-1]))
        if response.url.endswith("/api/tasks/list"):
            snapshots.append(response)
        if response.url.endswith(("/api/send", "/api/answer", "/api/tasks/create")):
            posts.append(response.url.split("/")[-1])

    def button(label, scope=page):
        return scope.get_by_role("button", name=label, exact=True).first

    def field(label):
        return page.get_by_role("textbox", name=label, exact=True).first

    def shot(name):
        if screens:
            page.mouse.move(2, 2)
            page.screenshot(path=screens / (name + ".png"), animations="disabled",
                            mask=[page.locator('input[type="password"]')])

    sidebar = page.get_by_test_id("sidebar")
    chain = page.get_by_test_id("task-chain")
    dialog = page.get_by_role("dialog")

    def delegate(name, work, review=False, manual=False):
        if manual:
            button("分派任务", chain).click()
            button(name, dialog).click()
            field("任务内容").fill(work)
        else:
            button("分派给 " + name).click()
        expect(field("任务内容")).to_have_value(work)
        control = button("逐级自动验收", dialog)
        if review:
            expect(control).to_contain_text("关闭")
            control.click()
        else:
            expect(control).to_contain_text("沿用上级设置")
        with page.expect_response("**/api/tasks/create") as created:
            button("确认分派", dialog).click()
        assert created.value.ok, created.value.status
        receipt = created.value.json()
        assert receipt["review"] is True, receipt
        expect(dialog).to_have_count(0)
        return receipt

    model.reply = respond
    page.on("response", observe)
    page.on("pageerror", lambda error: errors.append(str(error)))
    try:
        enter(page)
        button("新建项目", sidebar).click()
        field("项目名称").fill(PROJECT)
        button("软件研发").click()
        button("创建项目").click()
        expect(page.get_by_test_id("conversation-title")).to_have_text(LEAD)
        page.get_by_test_id("sidebar-chief").click()
        expect(page.get_by_test_id("conversation-title")).to_have_text("首席执行官")
        field("消息").fill(GOAL)
        button("发送").click()
        parent = delegate(LEAD, PLAN, review=True)
        expect(button("查看分派结果 " + LEAD)).to_contain_text("待确认分派", timeout=30000)
        assert calls == ["goal", "plan"], calls
        button(LEAD, sidebar).click()
        qa = delegate(QA, ROLLBACK)
        assert started.wait(15), (calls, errors)
        worker = delegate(ENGINEER, CHECK)
        assert qa["quest"] == worker["quest"] == parent["turn"]
        assert qa["from"] == worker["from"] == parent["to"]
        assert len({parent["from"], parent["to"], qa["to"], worker["to"]}) == 4

        expect(chain).to_contain_text("1 / 3 已完成", timeout=40000)
        rows = {r["turn"]: r for r in snapshots[-1].json()["tasks"]}
        assert len(rows) == 3
        assert rows[worker["turn"]]["verdict"] == "passed"
        assert rows[worker["turn"]]["reworks"] == 1
        assert rows[qa["turn"]]["state"] == "active"
        assert rows[parent["turn"]]["state"] == "children"
        assert rows[parent["turn"]]["children"] == {"total": 2, "passed": 1, "missing": 0, "blocked": 0}
        assert calls == ["goal", "plan", "qa", "ask", "answer", "resume", "request revision", "revise", "login review"], calls
        assert model.calls == ["AskUserQuestion"] and "answer" not in posts and not errors, errors
        ok("Mini delivered the lead's answer to the original tool and revised the same task once")
        ok("One accepted child cannot finish its parent while the sibling is still running")

        button("任务链", chain).click()
        expect(chain).to_contain_text("等待子任务")
        expect(chain).to_contain_text("验收通过")
        shot("dependency")
        button("查看任务 · 派给 " + ENGINEER, chain).click()
        for value in [CORRECTED, LOGIN_PROOF, "登录验证通过"]:
            expect(dialog).to_contain_text(value)
        shot("revision")
        button("关闭", dialog).click()
        expect(dialog).to_have_count(0)

        release.set()
        expect(chain).to_contain_text("3 / 3 已完成", timeout=30000)
        rows = {r["turn"]: r for r in snapshots[-1].json()["tasks"]}
        assert len(rows) == 3
        for row, proof in [(parent, FINAL_PROOF), (worker, LOGIN_PROOF), (qa, ROLLBACK_PROOF)]:
            actual = rows[row["turn"]]
            assert actual["review"] and actual["state"] == "completed" and actual["verdict"] == "passed", actual
            assert proof in actual["evidence"], actual
            if row is not parent:
                assert actual["parent"] == parent["turn"]
        assert calls[-2:] == ["qa review", "chief review"] and len(calls) == 11, calls
        assert not errors, errors
        ok("CEO reviewed both accepted branches once, using evidence from the direct lead")

        snapshots.clear()
        page.reload()
        expect(page.get_by_test_id("sidebar")).to_be_visible()
        with page.expect_response("**/api/load") as loaded:
            button(ENGINEER, page.get_by_test_id("sidebar")).click()
        history = loaded.value.json()
        assert history["sessionId"] == worker["to"]
        replies = {m["turnId"]: m["text"] for m in history["messages"] if m["role"] == "assistant"}
        assert INITIAL in replies[worker["turn"]]
        assert CORRECTED in replies[rows[worker["turn"]]["workId"]]
        expect(chain).to_contain_text("1 / 1 已完成")
        button(LEAD, page.get_by_test_id("sidebar")).click()
        expect(chain).to_contain_text("3 / 3 已完成")
        page.get_by_test_id("sidebar-chief").click()
        expect(chain).to_contain_text("1 / 1 已完成")
        chat = page.get_by_test_id("conversation")
        expect(chat).to_contain_text(FINAL_PROOF)
        expect(chat).not_to_contain_text('"decision"')
        shot("accepted")
        assert Counter(posts) == {"send": 1, "create": 3} and len(calls) == 11 and not errors, (posts, calls, errors)
        ok("Reload preserved the original and revised Mini turns without duplicating tasks or user input")

        # A supervisor can return the original native question to the user.
        extra = delegate(LEAD, EXTRA, review=True, manual=True)
        assert extra["quest"] == parent["quest"] and extra["turn"] != parent["turn"]
        row = chain.get_by_role("button", name="查看任务 · 派给 " + LEAD, exact=True).filter(has_text=EXTRA)
        button("任务链", chain).click()
        expect(row).to_contain_text("需人工回答", timeout=30000)
        assert "answer" not in posts and calls[11:] == ["extra", "defer"], (posts, calls)
        button(LEAD, sidebar).click()
        field("回答成员追问").fill(RATIO)
        shot("manual")
        with page.expect_response("**/api/answer") as answer:
            button("提交回答").click()
        body = answer.value.request.post_data_json
        assert answer.value.ok and body["sessionId"] == extra["to"] and body["turnId"] == extra["turn"]
        expect(chat).to_contain_text(REPORT)
        ok("A supervisor deferred the member question, then the user's answer reached only the original turn")

        # An invalid supervisor response must neither approve nor rerun the work.
        page.get_by_test_id("sidebar-chief").click()
        button("任务链", chain).click()
        for action, label in [("resume", "重新验收"), ("cancel", "取消验收")]:
            expect(row).to_contain_text("验收暂停", timeout=30000)
            paused = next(r for r in snapshots[-1].json()["tasks"] if r["turn"] == extra["turn"])
            assert paused["state"] == "paused" and not paused.get("evidence"), paused
            row.click()
            if action == "resume":
                expect(button(label, dialog)).to_be_visible()
                shot("paused")
            with page.expect_response("**/api/tasks/" + action) as response:
                button(label, dialog).click()
            task = response.value.json()
            assert response.value.ok and task["turn"] == extra["turn"], task
            expect(dialog).to_have_count(0)
        assert task["state"] == "cancelled", task
        expect(row).to_contain_text("已停止")
        assert calls[11:] == ["extra", "defer", "manual answer", "invalid review", "invalid review"], calls
        assert Counter(posts) == {"send": 1, "create": 4, "answer": 1} and not errors, (posts, errors)
        ok("Malformed and evidence-free verdicts paused safely; retry only reviewed, and cancel stopped the task")
    except Exception:
        print("Model calls", calls, "errors", errors, flush=True)
        if snapshots:
            print("Latest task states", snapshots[-1].json()["tasks"], flush=True)
        raise
    finally:
        release.set()
        model.reply = original


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium")
    parser.add_argument("--screens", type=Path)
    args = parser.parse_args()
    if args.screens:
        args.screens.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="nsh-") as root, provider() as model, sync_playwright() as pw:
        with client(*fixture(Path(root), model)) as enter:
            browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
            try:
                page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN")
                page.set_default_timeout(20000)
                expect.set_options(timeout=15000)
                exercise(page, enter, model, args.screens)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
