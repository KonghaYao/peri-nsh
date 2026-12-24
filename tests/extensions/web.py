"""Run the published Peri Web app against a local history stub. No build step."""

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright


REPO = Path(__file__).resolve().parents[2]
DIST = REPO / ".nsh/out/Peri"
DRAFT = "保留这段未发送的草稿"
PLUGIN = "审阅清单"


def host():
    assert (DIST / "index.html").is_file()
    files = {p.relative_to(DIST).as_posix(): sha256(p.read_bytes()).hexdigest()
             for p in sorted(DIST.rglob("*")) if p.is_file()}
    assert not any(p.endswith(".nshpkg") for p in files)
    return sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()


def check(page, inbox, args, before):
    errors, requests, receipts = [], [], []
    documents = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("console", lambda message: errors.append(message.text) if message.type == "error" else None)

    def record(response):
        path = urlparse(response.url).path
        # Opening a panel may change history without loading a new document.
        if response.request.resource_type == "document" and response.frame == page.main_frame:
            documents.append([path, response.status])
        if path.startswith("/_extensions/"):
            path = "/_extensions/"
        requests.append([path, response.status])
        if path == "/api/extensions/prepare" and response.status == 200:
            receipts.append(response.json()["sha256"])

    page.on("response", record)
    page.set_default_timeout(9000)
    expect.set_options(timeout=9000)

    def button(label):
        return page.get_by_role("button", name=label, exact=True).first

    def shot(name):
        page.screenshot(path=args.out / (name + ".png"), animations="disabled")

    def release(n):
        name = f"review-{n}.nshpkg"
        package = args.packages / name
        shutil.copyfile(package, inbox / name)
        proof = sha256(package.read_bytes()).hexdigest()
        print("Offering", name, proof, flush=True)
        return proof

    def change(n, proof):
        button("界面插件").click()
        button("安装…" if n == 1 else "更新…").click()
        expect(page.get_by_text("SHA-256  " + proof, exact=True)).to_be_visible()
        button("安装并启用" if n == 1 else "更新并启用").click()
        if n == 3:
            expect(page.get_by_text("操作未完成", exact=False)).to_be_visible()
        expect(page.get_by_text("已启用 · 构建 " + str(min(n, 2)), exact=True)).to_be_visible()
        if n == 2:
            button("首页改用「审阅 PR」").click()
        shot(f"0{2*n}-catalog")
        button("关闭").click()
        expect(button(PLUGIN)).to_be_visible()
        assert host() == before

    try:
        page.goto(args.url)
        draft = page.get_by_role("textbox", name="消息", exact=True).first
        expect(draft).to_be_visible()
        expect(button(PLUGIN)).to_have_count(0)
        draft.fill(DRAFT)
        element = draft.element_handle()
        realm = page.locator("iframe").first.element_handle()
        player = realm.content_frame()
        assert player is not None
        # An iframe can reload while its DOM element stays connected. Keep a
        # handle in the actual player realm and compare the live editor too.
        original = player.evaluate_handle("({doc: document, load: globalThis.periImportExtension})")

        def check_live():
            assert documents == [["/", 200]]
            assert draft.evaluate("(node, first) => node.isConnected && node === first", element)
            assert realm.evaluate("node => node.isConnected") and realm.content_frame() == player
            assert original.evaluate("""p => p.doc === document && typeof p.load === 'function'
                                         && p.load === globalThis.periImportExtension""")

        check_live()
        shot("01-before")
        assert not receipts and not any(r[0] == "/_extensions/" for r in requests)
        hashes = []
        for n in [1, 2, 3]:
            hashes.append(release(n))
            change(n, hashes[-1])
            check_live()
            expect(draft).to_have_value(DRAFT)
            if n >= 2:
                expect(button("审阅 PR")).to_be_visible()
            button(PLUGIN).click()
            word = "已检查" if n == 1 else "已复核"
            button(word + " 0 项").click()
            expect(button(word + " 1 项")).to_be_visible()
            shot(f"0{2*n+1}-render")
            if n == 3:
                button("加入审阅提示").click()
            else:
                button("关闭").click()
                expect(draft).to_have_value(DRAFT)
        expected = DRAFT + "\n请审阅本次修改并检查遗漏的测试。"
        expect(draft).to_have_value(expected)
        button("界面插件").click()
        button("卸载…").click()
        button("确认卸载").click()
        expect(button("卸载…")).to_have_count(0)
        button("关闭").click()
        expect(button(PLUGIN)).to_have_count(0)
        expect(button("审阅代码")).to_be_visible()
        expect(draft).to_have_value(expected)
        check_live()
        assert [r[1] for r in requests if r[0] == "/_extensions/"] == [200, 200, 200]
        assert [r[1] for r in requests if r[0] == "/api/extensions/accept"] == [200, 200]
        assert receipts == hashes and not errors
        assert host() == before
        shot("08-removed")
        result = dict(browser=page.context.browser.version, hostBefore=before, hostAfter=host(),
                      packages=hashes, mainDocumentLoads=len(documents), modules=3, accepted=[1, 2], failed=[3],
                      uninstalled=True, sameEditor=True, samePlayer=True, errors=errors)
        (args.out / "web.json").write_text(json.dumps(result, indent=2))
        print(json.dumps(result), flush=True)
    except Exception:
        shot("error")
        print("Responses", requests[-22:], "errors", errors[-5:])
        print(page.locator("body").inner_text()[-850:])
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--packages", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--chromium", default=os.environ.get("CHROMIUM"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    before = host()
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as playwright:
        inbox = Path(tmp) / "catalog"
        inbox.mkdir()
        env = dict(os.environ, HOME=tmp, XDG_CONFIG_HOME=tmp, PERI_EXTENSION_DIR=str(inbox),
                   PERI_EXTENSION_ROOT=str(args.root.resolve()))
        env.pop("PERI_EXTENSION_REVOCATIONS", None)
        with subprocess.Popen(["node", "tests/extensions/bridge.mjs"], cwd=REPO, env=env,
                              stdout=subprocess.PIPE, text=True) as bridge:
            try:
                args.url = json.loads(bridge.stdout.readline())["url"]
                browser = playwright.chromium.launch(executable_path=args.chromium)
                try:
                    check(browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN"),
                          inbox, args, before)
                finally:
                    browser.close()
            finally:
                bridge.terminate()
                bridge.wait(15)


if __name__ == "__main__":
    main()
