"""Verify a Git-backed session with managed Mini, local Git and a scripted provider."""
import argparse
from pathlib import Path
import secrets
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright

from dogfood import client, fixture, ok
from model import provider, text


URL = "https://example.invalid/demo/mini-proof.git"
FILE = "LOCAL-PROOF.md"
PROMPT = f"读取仓库中的 {FILE}。"


def git(env, cwd, *args):
    return subprocess.check_output(["git", *args], cwd=cwd, env=env, text=True).strip()


def seed_repo(root, env, proof):
    # Exercise the same URL validation as a remote repository, with only file
    # transport enabled and no settings inherited from the developer's machine.
    env.update(GIT_ALLOW_PROTOCOL="file", GIT_CONFIG_NOSYSTEM="1")
    repo = root / "origin"
    repo.mkdir()
    git(env, repo, "init", "-b", "main")
    (repo / FILE).write_text(proof + "\n", encoding="utf-8")
    git(env, repo, "add", FILE)
    git(env, repo, "-c", "user.name=Mini", "-c", "user.email=mini@example.invalid", "commit", "-m", "Test data")
    git(env, repo, "config", "--file", str(Path(env["HOME"]) / ".gitconfig"), f"url.{repo.as_uri()}.insteadOf", URL)
    assert git(env, repo, "ls-remote", "--get-url", URL) == repo.as_uri()
    return git(env, repo, "rev-parse", "HEAD")


def request_read(model, proof):
    fallback = model.reply

    def reply(body):
        messages = body["messages"]
        if not any(m["role"] == "user" and text(m) == PROMPT for m in messages):
            return fallback(body)
        if any("<session_title_directive>" in text(m) or "<prediction_directive>" in text(m) for m in messages):
            return fallback(body)
        results = [text(m) for m in messages if m["role"] == "tool"]
        if not results:
            assert all(proof not in text(m) for m in messages)
            return model.call(body, "Read", {"file_path": FILE})
        return "文件核验通过" if proof in results[-1] else "文件核验失败"

    model.reply = reply


def exercise(page, env, head, proof):
    def button(name):
        return page.get_by_role("button", name=name, exact=True).first

    def field(name):
        return page.get_by_role("textbox", name=name, exact=True).first

    sends = []
    page.on("request", lambda r: sends.append(r.post_data_json["sessionId"]) if r.url.endswith("/api/send") else None)
    form = page.get_by_test_id("project-workspace-form")
    button("新建项目").click()
    expect(form).to_be_visible()
    expect(page.get_by_role("dialog")).to_have_count(0)
    field("项目名称").fill("Git 文件核验")
    field("Git 仓库地址").fill(URL)
    with page.expect_response("**/api/git/clone") as clone:
        button("创建项目").click()
    project = clone.value.json()["projectId"]
    expect(form).to_be_hidden()
    button("编辑项目说明与 Git 绑定").click()
    expect(form.get_by_text("已克隆 mini-proof", exact=True)).to_be_visible(timeout=20000)
    expect(field("Git 仓库地址")).to_have_value(URL)
    page.keyboard.press("Escape")
    expect(form).to_be_hidden()
    field("消息").fill(PROMPT)
    with page.expect_response("**/api/prepare") as prepared:
        button("发送").click()
    assert prepared.value.request.post_data_json["projectId"] == project
    sid = prepared.value.json()["sessionId"]
    expect(page.get_by_text("文件核验通过", exact=True).last).to_be_visible(timeout=30000)
    # The last text delta can arrive before the final history row is mounted.
    expect(button("发送")).to_be_visible()
    assert sends == [sid]
    tree = Path(env["PERI_MINI_DATA"]) / "workspace" / sid
    assert (tree / ".git").is_file() and git(env, tree, "rev-parse", "HEAD") == head
    common = Path(git(env, tree, "rev-parse", "--path-format=absolute", "--git-common-dir"))
    assert common.parent.parent.name == project
    assert git(env, common.parent, "config", "--local", "remote.origin.url") == URL
    assert f"worktree {tree.resolve()}\nHEAD {head}\ndetached" in git(env, common.parent, "worktree", "list", "--porcelain")
    summary = page.get_by_test_id("conversation").get_by_test_id("activity-summary")
    expect(summary).to_be_visible()
    summary.click()
    read = page.get_by_role("button", name="工具 Read · 完成", exact=True)
    card = page.get_by_test_id("conversation").get_by_test_id("tool-card").filter(has=read)
    card.get_by_role("button", name="工具 Read · 完成", exact=True).click()
    expect(card.get_by_text("执行输出", exact=True)).to_be_visible()
    expect(card.get_by_text(proof, exact=False)).to_be_visible()
    ok("Managed Mini read a unique marker from the bound project's detached worktree")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="nsh-") as path, provider() as model, sync_playwright() as pw:
        env, cwd, port = fixture(Path(path), model)
        proof = "Local Git proof " + secrets.token_hex(12)
        head = seed_repo(Path(path), env, proof)
        request_read(model, proof)
        with client(env, cwd, port) as enter:
            browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
            try:
                page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN")
                page.set_default_timeout(15000)
                enter(page)
                exercise(page, env, head, proof)
                assert model.calls == ["Read"]
            finally:
                browser.close()


if __name__ == "__main__":
    main()
