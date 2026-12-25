"""Opt-in paid-provider smoke test. Send one brief and observe only real Mini receipts."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import socket
import tempfile
import time
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from pairing import paired_client

ROOT = Path(__file__).resolve().parents[2]


@contextmanager
def live_client(folder, base, model, key):
    endpoint = urlparse(base)
    local = endpoint.scheme == "http" and endpoint.hostname in {"127.0.0.1", "::1", "localhost"}
    if (not local and endpoint.scheme != "https") or not endpoint.hostname or endpoint.username or endpoint.password:
        raise ValueError("Use an HTTPS model endpoint or a loopback HTTP server")
    home, project = folder / "home", folder / "project"
    project.mkdir()
    settings = home / ".peri/settings.json"
    settings.parent.mkdir(parents=True)
    config = {
        "active_alias": "sonnet", "betas": {"coordinator-v1": False},
        "providers": [{"id": "live", "type": "openai", "baseUrl": base, "apiKey": key}],
        "profiles": {"sonnet": {"provider": "live", "model": model}},
    }
    env = {k: os.environ[k] for k in ("PATH", "LANG", "LC_ALL", "SHELL", "SSL_CERT_FILE") if k in os.environ}
    env.update(HOME=str(home), TMPDIR=str(folder), PERI_MINI_DATA=str(folder / "mini"),
               NO_PROXY="127.0.0.1,localhost", MISE_OFFLINE="1", MISE_AUTO_INSTALL="0")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    args = ["--offline", "--cwd", str(project), "--port", str(port)]
    try:
        with settings.open("x") as f:
            os.fchmod(f.fileno(), 0o600)
            json.dump({"config": config}, f)
        with paired_client(ROOT, env, args, folder / "bridge.log", timeout=90) as enter:
            if not (folder / "mini/supervisor.json").is_file():
                raise RuntimeError("Expected a managed Mini")
            yield enter
    finally:
        settings.unlink(missing_ok=True)


def exercise(page, enter, brief, timeout):
    receipts, submissions, errors = [], [], []

    def observe(response):
        method = response.url.partition("/api/")[2]
        if not method:
            return
        if response.status >= 400:
            errors.append((method, response.status))
        elif method == "tasks/list":
            receipts.append(response)
        elif method in ("send", "answer", "permission", "tasks/create", "tasks/resume"):
            submissions.append(method)

    def button(name):
        return page.get_by_role("button", name=name, exact=True).first

    def field(name):
        return page.get_by_role("textbox", name=name, exact=True).first

    page.on("response", observe)
    page.on("pageerror", lambda _: errors.append(("pageerror", None)))
    enter(page)
    button("新建项目").click()
    field("项目名称").fill("项目验收")
    button("软件研发").click()
    button("创建项目").click()
    title = page.get_by_test_id("conversation-title")
    expect(title).to_have_text("项目负责人", timeout=45000)
    page.get_by_test_id("sidebar-chief").click()
    expect(title).to_have_text("首席执行官")
    field("消息").fill(brief)
    button("自主分派").click()
    with page.expect_request("**/api/send") as request:
        button("发送").click()
    sent = request.value.post_data_json
    assert sent.get("autonomous")
    quest = "turn_input_" + sent["turnId"]
    previous, deadline = None, time.monotonic() + timeout
    while time.monotonic() < deadline:
        page.wait_for_timeout(750)
        if errors:
            raise RuntimeError(errors)
        if not receipts:
            continue
        latest = receipts[-1]
        receipts.clear()
        data = latest.json()
        plan = next((p for p in data.get("plans", []) if p["quest"] == quest), None)
        if not plan:
            continue
        tasks = [t for t in data["tasks"] if t.get("root") == quest]
        state = (plan["state"], [(t["state"], t.get("ask", {}).get("phase"),
                                 t.get("audit", {}).get("phase"), t.get("reworks")) for t in tasks])
        if state != previous:
            print(state, flush=True)
            previous = state
        if plan["state"] == "failed" or any(t["state"] in ("paused", "failed", "cancelled") or
                                           t.get("ask", {}).get("phase") == "manual" for t in tasks):
            raise RuntimeError("Automatic processing stopped or needs a person. No fallback reply was supplied.")
        if plan["state"] == "completed":
            assert submissions == ["send"], submissions
            assert tasks and all(t.get("autonomous") and t.get("verdict") == "passed" and
                                 t.get("evidence") and t.get("conclusion") for t in tasks)
            assert sum(t.get("returnState") == "completed" for t in tasks) == 1
            print("Accepted", len(tasks), "tasks,", sum(bool(t.get("parent")) for t in tasks), "children,",
                  sum(t.get("ask", {}).get("phase") == "answered" for t in tasks), "tasks with answers,",
                  sum(t["reworks"] for t in tasks), "revisions", flush=True)
            return
    raise TimeoutError("No final delivery within the allotted time")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--brief", type=Path, required=True, help="UTF-8 project brief to send to the configured provider")
    parser.add_argument("--chromium")
    parser.add_argument("--timeout", type=int, default=1200)
    args = parser.parse_args()
    brief = args.brief.read_text().strip()
    if not brief or args.timeout <= 0:
        parser.error("A non-empty brief and positive timeout are required")
    variables = ("PERI_LIVE_BASE_URL", "PERI_LIVE_MODEL", "PERI_LIVE_API_KEY")
    if not all(os.environ.get(k) for k in variables):
        parser.error("Configure " + ", ".join(variables) + " for a real Chat Completions provider")
    provider = [os.environ.pop(k) for k in variables]
    with tempfile.TemporaryDirectory(prefix="peri-live-") as path, sync_playwright() as pw:
        with live_client(Path(path), *provider) as enter:
            browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
            try:
                page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN")
                page.set_default_timeout(30000)
                exercise(page, enter, brief, args.timeout)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
