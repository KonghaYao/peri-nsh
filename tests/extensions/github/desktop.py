"""X11 driver for the packaged Peri GTK workbench, with no test-only host hooks."""

import json
import os
import subprocess
import time

from PIL import ImageChops, ImageGrab


def xdo(*args, text=None):
    return subprocess.check_output(["xdotool", *map(str, args)], text=True, input=text, timeout=20).strip()


def mask(image, light=False):
    test = (lambda p: p > 244) if light else (lambda p: p < 128)
    return image.convert("L").point(lambda p: 255 if test(p) else 0)


class Desktop:
    env = dict(GDK_BACKEND="x11", GDK_SCALE="1", GSK_RENDERER="cairo",
               GTK_A11Y="none", GSETTINGS_BACKEND="memory")

    def __init__(self, app, home, out, wait):
        self.app, self.home, self.out, self.wait = app, home, out, wait
        self.draft = []
        self.shortcut = None

    def grab(self):
        assert self.app.poll() is None, "The original desktop process exited"
        return ImageGrab.grab(bbox=self.bounds, xdisplay=os.environ["DISPLAY"]).convert("RGB")

    def shot(self, name):
        image = self.grab()
        image.save(self.out / f"desktop-{name}.png")
        return image

    def click(self, x, y):
        xdo("mousemove", "--window", self.window, x, y, "click", 1,
            "mousemove", "--window", self.window, 15, 15)

    def card(self, name, test, timeout=30):
        # Anchor controls to the bright dialog surface, not font metrics.
        # Require a stable position across the entry animation.
        last = None

        def ready():
            nonlocal last
            image = self.grab()
            box = mask(image.crop((0, 0, 1365, 830)), light=True).getbbox()
            if box and box == last and test(image, *box):
                return box
            last = box
        return self.wait(name, ready, timeout)

    @staticmethod
    def primary(image, x, y):
        # A primary button has a wide solid dark fill, unlike ordinary text.
        return mask(image.crop((x-32, y-8, x+32, y+8))).histogram()[255] > 650

    def connect(self, code):
        self.window = xdo("search", "--sync", "--onlyvisible", "--all",
                          "--pid", self.app.pid, "--name", "^Peri$").splitlines()[0]
        geom = dict(s.split("=") for s in xdo("getwindowgeometry", "--shell", self.window).splitlines())
        x, y, w, h = (int(geom[k]) for k in ("X", "Y", "WIDTH", "HEIGHT"))
        assert (w, h) == (1365, 900), "Expected 1600x1050 Xvfb and default Peri window"
        self.bounds = x, y, x + w, y + h
        xdo("windowfocus", self.window)
        self.wait("GTK pairing prompt", lambda: self.primary(self.grab(), 580, 544))
        self.click(680, 544)
        _, top, _, _ = self.card("GTK pairing dialog", lambda img, l, t, r, b:
                                 r-l == 476 and self.primary(img, 560, t+326))
        self.click(550, top+230)
        xdo("type", "--delay", 45, "--file", "-", text=code)
        self.click(600, top+326)
        self.wait("GTK paired workspace", lambda: mask(self.grab().crop((200, 850, 225, 879))).getbbox())
        self.shot("before")

    def catalog(self):
        return self.card("GTK catalog", lambda img, l, t, r, b:
                         r-l == 560 and self.primary(img, l+80, t+84))

    def install(self, sources):
        self.click(214, 866)
        for n, source in enumerate(sources, 1):
            left, top, _, _ = self.catalog()
            self.click(left+80, top+84)
            left, top, _, _ = self.card("GitHub source field", lambda img, l, t, r, b:
                                        r-l == 560 and b-t < 290)
            self.click(left+150, top+115)
            xdo("type", "--delay", 35, "--file", "-", text=source)
            xdo("key", "Return")
            left, _, right, bottom = self.card("GTK install confirmation", lambda img, l, t, r, b:
                                               r-l == 560 and b-t > 300 and self.primary(img, r-80, b-46))
            self.click(left+125, bottom-93)  # 自动更新
            time.sleep(.2)
            self.shot(f"confirm-{n}")
            self.click(right-80, bottom-46)  # 安装并启用
            self.catalog()
        xdo("key", "Escape")
        self.wait("GTK closed catalog", lambda: self.grab().getpixel((20, 400))[0] > 235)

    def saved(self):
        for file in (self.home / "CONFIG/peri-nsh/workspaces").glob("*.json"):
            drafts = json.loads(file.read_text())["workspace"]["drafts"]
            if drafts:
                assert len(drafts) == 1
                return next(iter(drafts.values()))["text"].splitlines()
        return []

    def exercise(self, release, build, expected_labels):
        # This shortcut must already have changed *before* opening the catalog.
        # A failed upgrade must preserve exactly the previous version's label.
        shortcut = mask(self.grab().crop((1100, 10, 1220, 50)))
        assert shortcut.getbbox(), "Missing GTK shortcut"
        if self.shortcut is not None:
            changed = bool(ImageChops.difference(shortcut, self.shortcut).getbbox())
            assert changed == (release != 3), "Unexpected GTK shortcut after background check"
        self.shortcut = shortcut
        assert self.saved() == self.draft
        for i in (1, 2):
            self.click(214, 866)
            left, top, _, bottom = self.catalog()
            if i == 1:
                self.shot(f"{release}-catalog")
            # NSH may list the two entries in either order. Each identical-height
            # section ends with the extension's own action.
            row_height = (bottom - top - 128) // 2
            y = bottom - 45 - (2-i) * row_height
            self.click(left+85, y)
            _, _, _, end = self.card("GTK plugin panel", lambda img, l, t, r, b: r-l == 476)
            counter = 590, end-97, 780, end-71
            before = mask(self.grab().crop(counter))
            self.click(680, end-84)
            time.sleep(.35)
            after = mask(self.shot(f"{release}-plugin-{i}").crop(counter))
            diff = ImageChops.difference(before, after).getbbox()
            assert diff and diff[2]-diff[0] < 24, "GTK counter glyph did not change"
            self.click(680, end-40)
            saved = self.wait("GTK append to draft", lambda: self.saved() != self.draft and self.saved())
            assert saved[:-1] == self.draft
            self.draft = saved
        assert sorted(self.draft[-2:]) == sorted(f"{label} v{build}" for label in expected_labels)
        self.shot(f"{release}-draft")
