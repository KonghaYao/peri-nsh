"""Opt-in live registry + real npm MCP smoke test. Only the local model is scripted."""
import argparse
import base64
import json
import os
from pathlib import Path
import secrets
import tempfile
import time
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from dogfood import client, fixture, ok
from model import provider, text


REGISTRY = "https://registry.modelcontextprotocol.io"
# Refuse unreviewed versions and command changes even if a listing is replaced.
PACKAGES = [
    ("ryudi84/base64", "io.github.ryudi84/base64", "base64-forge-mcp", "1.0.3", "encoder"),
    ("ryudi84/color", "io.github.ryudi84/color", "color-forge-mcp", "1.0.3", "palette"),
    ("base64hub", "com.base64hub/mcp", "base64hub-mcp", "1.1.0", "decoder"),
]


def script(model, calls):
    fallback = model.reply
    outputs = {}
    removed = []
    deadline = None

    def reply(body):
        nonlocal deadline
        msgs = body["messages"]
        if any("<session_title_directive>" in text(m) or "<prediction_directive>" in text(m) for m in msgs):
            return fallback(body)
        if not deadline:
            deadline = time.monotonic() + 55
        if time.monotonic() > deadline:
            return "未等到插件响应"
        names = {t["function"]["name"] for t in body["tools"]}
        results = [text(m) for m in msgs if m["role"] == "tool"]
        if "检查卸载" in " ".join(text(m) for m in msgs if m["role"] == "user"):
            if not results:
                time.sleep(2)
            if any(name in names for name in calls):
                return "仍有插件"
            if results:
                data = json.loads(results[-1])
                if data.get("results") != []:
                    return "仍可搜索到插件"
                removed.append(list(calls)[len(results) - 1])
            if len(removed) == len(calls):
                return "新聊天中已找不到这三个工具"
            return model.call(body, "ToolSearch", {"query": "select:" + list(calls)[len(removed)]})
        for name, (args, value) in calls.items():
            if name in outputs:
                continue
            if results and value in results[-1] and not results[-1].startswith('{"results"'):
                outputs[name] = results[-1]
                ok("Received real result for " + name)
                continue
            if name.startswith("mcp__decoder__"):
                if name in names:
                    return "按需工具被直接加载"
                if results and results[-1].startswith('{"results"') and any(
                        r["name"] == name for r in json.loads(results[-1])["results"]):
                    return model.call(body, "ToolInvoke", {"name": name, "arguments": args})
            elif name in names:
                return model.call(body, name, args)
            # Mini discovers stdio tools asynchronously after session/new.
            time.sleep(2)
            return model.call(body, "ToolSearch", {"query": "select:" + name})
        deadline = None
        encoded, css, decoded = outputs.values()
        return ("三项处理均已完成\n\n- 编码结果  " + encoded.splitlines()[0] +
                "\n- 解码结果  " + decoded.splitlines()[0] + "\n\n配色变量\n\n~~~css\n" + css + "\n~~~")

    model.reply = reply
    return outputs, removed


def exercise(page, enter, model, file, screens):
    plugins = page.get_by_test_id("mcp-workspace")
    sidebar = page.get_by_test_id("sidebar")

    def button(label):
        return page.get_by_role("button", name=label, exact=True).first

    def field(label):
        return page.get_by_role("textbox", name=label, exact=True).first

    def capture(name):
        if screens:
            page.mouse.move(0, 0)
            page.wait_for_timeout(250)
            page.screenshot(path=screens / (name + ".png"), animations="disabled",
                            mask=[page.locator('input[type="password"]')])

    def request(route, label):
        # A registry entry can share its label with a project or a sidebar action.
        root = page if route == "mcp" else plugins
        with page.expect_response("**/api/" + route) as response:
            root.get_by_role("button", name=label, exact=True).first.click()
        resp = response.value
        assert resp.ok, (route, resp.status, resp.json().get("code"))
        return resp.json()

    def configure(local, choice):
        request("mcp/settings", "配置 " + local)
        button(choice).click()
        if local == "encoder":
            capture("mcp-config")
        with page.expect_response("**/api/mcp") as reread:
            result = request("mcp/configure", "保存配置")
        assert reread.value.ok and result["name"] == local
        return result

    def send(prompt, answer):
        field("消息").click()
        field("消息").fill(prompt)
        expect(field("消息")).to_have_value(prompt)
        with page.expect_request("**/api/send") as turn:
            button("发送").click()
        expect(page.get_by_text(answer, exact=False).last).to_be_visible(timeout=65000)
        expect(button("发送")).to_be_visible()
        return turn.value.post_data_json["sessionId"]

    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    enter(page)
    original = json.loads(file.read_text())["config"]
    assert not original.get("mcpServers")
    assert request("mcp", "MCP 插件")["servers"] == []
    expect(plugins).to_be_visible()
    expect(sidebar).to_be_visible()
    expect(page.get_by_role("dialog")).to_have_count(0)
    for index, (query, name, package, version, local) in enumerate(PACKAGES):
        if not index:
            request("mcp/market/list", "插件市场")
            listing = request("mcp/market/list", "切换市场来源 MCP Registry")
            assert listing["source"] == REGISTRY
            first = listing["items"][0]
            example = plugins.get_by_role("button", name=first.get("title") or first["name"], exact=True).first
            expect(example).to_be_visible()
            capture("mcp-market")
            page.set_viewport_size({"width": 390, "height": 844})
            expect(button("打开侧栏")).to_be_visible()
            expect(sidebar).to_be_hidden()
            expect(example).to_be_visible()
            for item in (example, field("搜索插件"), button("搜索插件市场")):
                box = item.bounding_box()
                assert box and box["x"] >= 0 and box["x"] + box["width"] <= 391, box
            capture("mcp-market-mobile")
            page.set_viewport_size({"width": 1440, "height": 960})
            expect(sidebar).to_be_visible()
        else:
            button("插件市场").click()
        field("搜索插件").fill(query)
        data = request("mcp/market/list", "搜索插件市场")
        assert data["source"] == REGISTRY
        hit = next(item for item in data["items"] if item["name"] == name and item["version"] == version)
        label = hit.get("title") or name
        if not index:
            expect(plugins.get_by_role("button", name=label, exact=True).first).to_be_visible()
            capture("mcp-search")
        detail = request("mcp/market/detail", label)
        assert (detail["source"], detail["name"], detail["version"]) == (REGISTRY, name, version)
        plan = detail["install"]["plan"]
        expected = ["-y", "--registry=https://registry.npmjs.org", package + "@" + version]
        if (not detail["install"]["allowed"] or plan["identifier"] != package or
                plan["kind"] != "npm" or plan["version"] != version or
                plan["targetDisplay"] != f"npx -y --registry=https://registry.npmjs.org/ {package}@{version}"):
            raise RuntimeError("Unexpected install plan for " + package)
        field("本机名称").fill(local)
        button("安装").click()
        if not index:
            expect(button("确认安装")).to_be_visible()
            capture("mcp-install")
        with page.expect_response("**/api/mcp") as reread:
            request("mcp/install", "确认安装")
        assert reread.value.ok
        entry = json.loads(file.read_text())["config"]["mcpServers"][local]
        if entry["command"] != "npx" or entry["args"] != expected:
            raise RuntimeError("Unexpected installed command for " + package)
        if local == "decoder":
            assert configure(local, "停用插件")["disabled"]
            enabled = configure(local, "启用插件")
            assert not enabled["disabled"] and not enabled["direct"]
        else:
            assert configure(local, "直接提供给模型")["direct"]
        ok("Found, inspected, installed and configured " + package + "@" + version)
    expect(button("卸载 decoder")).to_be_visible()
    capture("mcp-installed")
    button("返回工作区").click()
    expect(plugins).to_be_hidden()
    seed = "Peri-" + secrets.token_hex(5)
    encoded = base64.b64encode(seed.encode()).decode()
    color = "#" + secrets.token_hex(3)
    calls = {
        "mcp__encoder__encode_base64": ({"text": seed}, encoded),
        "mcp__palette__export_palette": ({"colors": color + ",#abcdef", "format": "css"}, "--color-1: " + color),
        "mcp__decoder__base64_decode": ({"data": encoded}, seed),
    }
    outputs, removed = script(model, calls)
    sid = send(f"请把 {seed} 编码为 Base64，解码核对，再将 {color} 和 #abcdef 导出为 CSS 变量。", "三项处理均已完成")
    assert list(outputs) == list(calls)
    assert "ToolInvoke" in model.calls and all(name in model.calls for name in list(calls)[:2])

    def inspect_results():
        summary = page.get_by_test_id("conversation").get_by_test_id("activity-summary")
        expect(summary).to_be_visible()
        summary.click()
        cards = page.get_by_test_id("conversation").get_by_test_id("tool-card")
        for name in calls:
            _, server, method = name.split("__")
            label = f"插件 {server} · {method} · 完成"
            card = cards.filter(has=page.get_by_role("button", name=label, exact=True))
            row = card.get_by_role("button", name=label, exact=True)
            row.click()
            expect(card.get_by_text(outputs[name], exact=True)).to_be_visible()
            expect(card.get_by_role("button", name="复制插件结果", exact=True)).to_be_visible()
            expect(card.get_by_role("button", name="复制调用参数", exact=True)).to_be_visible()
            if server == "palette":
                capture("mcp-chat")
            row.click()
            expect(card.get_by_text("插件结果", exact=True)).to_have_count(0)

    inspect_results()
    page.reload()
    with page.expect_response("**/api/load") as load:
        page.get_by_test_id("sidebar-session").click()
    history = load.value.json()
    assert history["sessionId"] == sid
    for name, (args, value) in calls.items():
        item, = [tool for tool in history["messages"][-1]["tools"] if tool["name"] == name]
        assert item["status"] == "completed" and value in item["output"] and item["rawInput"] == args
    inspect_results()
    ok("Inspected all three live calls and reloaded the same arguments and results")
    request("mcp", "MCP 插件")
    expect(page.get_by_test_id("conversation")).to_be_hidden()
    expect(button("卸载 decoder")).to_be_visible()
    page.set_viewport_size({"width": 390, "height": 844})
    expect(button("打开侧栏")).to_be_visible()
    expect(sidebar).to_be_hidden()
    capture("mcp-mobile")
    for *_, local in PACKAGES:
        button("卸载 " + local).click()
        if local == "encoder":
            button("确认卸载").scroll_into_view_if_needed()
            capture("mcp-uninstall")
        with page.expect_response("**/api/mcp") as updated:
            request("mcp/uninstall", "确认卸载")
        assert all(row["name"] != local for row in updated.value.json()["servers"])
        expect(button("卸载 " + local)).to_have_count(0)
    expect(page.get_by_text("还没有安装插件", exact=True)).to_be_visible()
    final = json.loads(file.read_text())["config"]
    assert not final.pop("mcpServers", {}) and final == original
    page.keyboard.press("Escape")
    expect(plugins).to_be_hidden()
    expect(page.get_by_test_id("conversation")).to_be_visible()
    page.set_viewport_size({"width": 1440, "height": 960})
    expect(sidebar).to_be_visible()
    button("新建会话").click()
    assert send("检查卸载后这些工具是否还可用。", "新聊天中已找不到这三个工具") != sid
    assert removed == list(calls) and not errors, errors
    ok("Removed all three plugins and verified the fresh Mini session cannot find them")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium")
    parser.add_argument("--screens", type=Path)
    parser.add_argument("--npm-cache", required=True, type=Path, help="Dedicated prewarmed offline npm cache")
    args = parser.parse_args()
    cache = args.npm_cache.resolve(strict=True)
    if args.screens:
        args.screens.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="nsh-") as path, provider() as model, sync_playwright() as pw:
        env, cwd, port = fixture(Path(path), model)
        home = Path(env["HOME"])
        env.update({k: os.environ[k] for k in ("NODE_USE_ENV_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE")
                    if k in os.environ})
        for key in ("HTTP_PROXY", "HTTPS_PROXY"):
            url = os.environ.get(key)
            if url and urlsplit(url).username is None:
                env[key] = url
        env.update(npm_config_cache=str(cache), npm_config_offline="true", npm_config_ignore_scripts="true")
        (home / ".npmrc").write_text(f"cache={cache}\noffline=true\nignore-scripts=true\naudit=false\nfund=false\n")
        with client(env, cwd, port) as enter:
            browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
            try:
                page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN")
                page.set_default_timeout(12000)
                exercise(page, enter, model, home / ".peri/settings.json", args.screens)
            except Exception:
                if args.screens:
                    page.screenshot(path=args.screens / "failure.png", mask=[page.locator('input')])
                raise
            finally:
                browser.close()


if __name__ == "__main__":
    main()
