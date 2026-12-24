"""Drive two frozen Peri hosts against a repository publishing four releases.

Start with only v1 published. After ready-N, publish N+1 for both series
and touch released-N+1. Use a new output directory for each run.
"""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

from desktop import Desktop


REPO = Path(__file__).resolve().parents[3]
PLUGINS = ("审阅", "笔记")


def wait(description, test, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = test()
        if result:
            return result
        time.sleep(.2)
    raise TimeoutError(description)


@contextmanager
def process(command, env):
    child = subprocess.Popen(command, cwd=REPO, env=env, text=True,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        yield child
    finally:
        child.terminate()
        try:
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
        child.stdout.close()


def environment(home):
    home.mkdir()
    keep = {"PATH", "TMPDIR", "LD_LIBRARY_PATH", "DISPLAY", "XAUTHORITY", "XDG_DATA_DIRS",
            "LANG", "LC_ALL", "FONTCONFIG_PATH", "FONTCONFIG_FILE"}
    env = {k: v for k, v in os.environ.items() if k in keep}
    env["HOME"] = str(home)
    for key in ("CONFIG", "DATA", "CACHE", "STATE"):
        env[f"XDG_{key}_HOME"] = str(home / key)
    return env


@contextmanager
def bridge(env, port):
    # Never forward repository credentials, CI signing keys or per-bridge
    # configuration into the native app or Chromium.
    settings = {"PERI_EXTENSION_" + suffix for suffix in (
        "ROOT", "UPDATE_KEY", "CHECK_INTERVAL_MS", "HELPER", "PRERELEASES", "GITHUB_TOKEN", "SOURCES")}
    options = {k: v for k, v in os.environ.items() if k in settings}
    if "PERI_TEST_TIMELINE" in os.environ:
        options["PERI_TEST_TIMELINE"] = os.environ["PERI_TEST_TIMELINE"]
        options["NODE_OPTIONS"] = "--import=./tests/extensions/github/timeline.mjs"
    with process(["node", "tests/extensions/bridge.mjs", str(port)], env | options) as child:
        line = child.stdout.readline()
        if not line:
            raise RuntimeError(f"Bridge did not start on port {port}")
        yield json.loads(line)


def records(home, platform, sources, release):
    """Read only: never poll the app API or open the catalog to trigger updates."""
    path = home / "CONFIG/peri-nsh/extensions" / f"{platform}.json"
    if not path.exists():
        return None
    rows = json.loads(path.read_text())
    if len(rows) != len(sources):
        return None
    result = {}
    for row in rows:
        sub = row.get("subscription") or {}
        if not row["enabled"] or row["build"] != (2 if release == 3 else release):
            return None
        if sub.get("policy") != "auto" or bool(sub.get("failedSha256")) != (release == 3):
            return None
        result[sub["source"]] = dict(id=row["id"], build=row["build"], sha256=row["sha256"],
                                     failedSha256=sub.get("failedSha256"))
    assert sorted(key.lower() for key in result) == sorted(s.lower() for s in sources)
    assert len({row["id"] for row in result.values()}) == len(sources)
    return result


class Web:
    def __init__(self, page, out):
        self.page, self.out = page, out
        self.documents = []
        self.modules = []
        page.on("response", self.response)
        page.set_default_timeout(30000)
        expect.set_options(timeout=30000)

    def response(self, res):
        path = urlparse(res.url).path
        if res.request.resource_type == "document" and res.frame == self.page.main_frame:
            self.documents.append((path, res.status))
        if path.startswith("/_extensions/"):
            self.modules.append(res.status)
        if path.startswith("/api/extensions/") and not res.ok:
            print("Web", path.split("/")[:4], res.status, flush=True)

    def button(self, label):
        return self.page.get_by_role("button", name=label, exact=True).last

    def shot(self, name):
        self.page.screenshot(path=self.out / f"web-{name}.png", animations="disabled")

    def connect(self, url):
        try:
            self.page.goto(url)
        except Exception:
            # Do not print the launch URL (includes the pairing code).
            raise RuntimeError("Failed to open the paired Web workbench") from None
        self.draft = self.page.get_by_role("textbox", name="消息", exact=True).first
        expect(self.draft).to_be_visible()
        self.editor = self.draft.element_handle()
        self.realm = self.page.locator("iframe").first.element_handle()
        self.player = self.realm.content_frame()
        self.original = self.player.evaluate_handle("({doc: document, load: globalThis.periImportExtension})")
        self.live()
        assert not self.modules
        self.shot("before")

    def live(self):
        assert self.documents == [("/", 200)]
        assert self.draft.evaluate("(node, first) => node.isConnected && node === first", self.editor)
        assert self.realm.evaluate("node => node.isConnected") and self.realm.content_frame() == self.player
        assert self.original.evaluate("""p => p.doc === document && typeof p.load === 'function'
                                         && p.load === globalThis.periImportExtension""")

    def install(self, sources):
        self.button("界面插件").click()
        for n, source in enumerate(sources, 1):
            self.button("从 GitHub 安装").click()
            self.page.get_by_role("textbox", name="GitHub 仓库", exact=True).first.fill(source)
            self.button("查找插件").click()
            self.button("自动更新").click()
            self.shot(f"confirm-{n}")
            self.button("安装并启用").click()
            expect(self.page.get_by_text("已启用 · 构建 1", exact=True)).to_have_count(n)
        self.button("关闭").click()

    def exercise(self, release, build, draft):
        self.live()
        expect(self.draft).to_have_value(draft)
        # Verify the background import while the catalog is still closed.
        expect(self.button(f"审阅 v{build}")).to_be_visible()
        assert self.modules == [200] * (release * 2), self.modules
        for i, name in enumerate(PLUGINS, 1):
            self.button("界面插件").click()
            expect(self.page.get_by_text(f"已启用 · 构建 {build}", exact=True)).to_have_count(2)
            if release == 3:
                expect(self.page.get_by_text("更新失败，已保留构建 2", exact=False)).to_have_count(2)
            if i == 1:
                self.shot(f"{release}-catalog")
            label = f"{name} v{build}"
            self.button(label).click()
            self.button(label + " · 0").click()
            expect(self.button(label + " · 1")).to_be_visible()
            self.shot(f"{release}-plugin-{i}")
            self.button("加入草稿").click()
            draft = (draft + "\n" + label).strip()
            expect(self.draft).to_have_value(draft)
        self.shot(f"{release}-draft")
        self.live()
        assert self.modules == [200] * (release * 2), self.modules
        return draft


def run(args, tmp, pw):
    sources = [args.repo + "#" + series for series in args.series]
    web_home, desktop_home = tmp / "web", tmp / "desktop"
    web_env, desktop_env = environment(web_home), environment(desktop_home)
    with bridge(web_env, 0) as web, bridge(desktop_env, 49168) as native, \
         pw.chromium.launch(executable_path=os.getenv("CHROMIUM"), env=web_env) as browser, \
         process([args.desktop.resolve()], desktop_env | Desktop.env) as app:
        page = browser.new_page(viewport={"width": 1365, "height": 900}, locale="zh-CN")
        browser_ui = Web(page, args.out)
        gtk = Desktop(app, desktop_home, args.out, wait)
        browser_ui.connect(web["url"])
        gtk.connect(native["code"])
        try:
            browser_ui.install(sources)
            gtk.install(sources)
            history, draft = [], ""
            for release, expected in enumerate([1, 2, 2, 4], 1):
                if release > 1:
                    wait("Waiting for release " + str(release),
                         (args.out / f"released-{release}").exists, 600)
                print("Checking both workbenches after release", release, flush=True)
                web_rows = wait("Web subscriptions", lambda: records(web_home, "web", sources, release), 180)
                gtk_rows = wait("Desktop subscriptions",
                                lambda: records(desktop_home, "desktop", sources, release), 180)
                assert web_rows == gtk_rows
                if release == 3:
                    for source, row in web_rows.items():
                        assert row["sha256"] == history[-1]["packages"][source]["sha256"]
                        assert row["sha256"] != row["failedSha256"]
                next_draft = browser_ui.exercise(release, expected, draft)
                gtk.exercise(release, expected, PLUGINS)
                draft = next_draft
                history.append(dict(release=release, packages=web_rows, webDraft=draft,
                                    desktopDraft="\n".join(gtk.draft)))
                report = dict(browser=browser.version, documents=len(browser_ui.documents),
                              modules=browser_ui.modules, samePlayer=True, sameEditor=True,
                              sameDesktopProcess=True, stages=history)
                (args.out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
                print("Verified Web and GTK", release, web_rows, flush=True)
                (args.out / f"ready-{release}").touch(exist_ok=False)
        except Exception:
            browser_ui.shot("error")
            gtk.shot("error")
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--series", nargs=2, required=True, metavar=("REVIEW", "NOTES"))
    parser.add_argument("--desktop", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    if any(args.out.glob("ready-*")) or any(args.out.glob("released-*")):
        parser.error("Use an output directory without previous release markers")
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        run(args, Path(tmp), pw)


if __name__ == "__main__":
    main()
