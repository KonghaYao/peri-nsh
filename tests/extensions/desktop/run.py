"""Build a clean NSH Linux host, then drive its GTK controls on X11.

Use NSH 0.11.0 to build once. Run test under xvfb-run -a with GTK4,
xdotool, CJK fonts and a Pillow build supporting ImageGrab on X11.
"""

import argparse
from contextlib import contextmanager
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from queue import Empty, Queue
import re
import shutil
import subprocess
import tempfile
from threading import Thread
import time


HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
PLUGIN = 'dev.example.review'


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def fingerprint(base):
    return {path.relative_to(base).as_posix(): sha256(path.read_bytes()).hexdigest()
            for path in sorted(base.rglob('*')) if path.is_file()}


def build(args):
    version = subprocess.check_output(['nsh', '--version'], text=True).strip()
    require(version.split()[:2] == ['nsh', '0.11.0'], version)
    resolved = args.root.resolve(strict=True)
    require(args.root.suffix == resolved.suffix == '.pub', 'Expected an NSH public key (.pub)')
    root = resolved.read_text().strip()
    require(re.fullmatch(r'[a-zA-Z0-9+/]{43}=', root),
            'Expected an NSH public key (.pub)')
    out = args.out.resolve()
    frozen = out / 'host'
    frozen.mkdir(parents=True, exist_ok=False)
    with tempfile.TemporaryDirectory(prefix='desktop-host-') as tmp:
        stage = Path(tmp)
        for folder in ['src', 'shared']:
            shutil.copytree(REPO / folder, stage / folder)
        entry = (HERE / 'App.tsx').relative_to(REPO)
        (stage / entry).parent.mkdir(parents=True)
        shutil.copyfile(REPO / entry, stage / entry)
        shutil.copyfile(REPO / 'tsconfig.json', stage / 'tsconfig.json')
        config = json.loads((REPO / 'nsh.json').read_text())
        config['entry'] = 'Probe.tsx'
        config.pop('web', None)
        (stage / 'Probe.tsx').write_text('import "./tests/extensions/desktop/App";\n')
        config['extensions'] = {'api': '1.0', 'roots': [root]}
        config['capabilities']['process'] = {'env': ['PERI_NSH_TEST_PORT']}
        (stage / 'nsh.json').write_text(json.dumps(config))
        subprocess.run(['nsh', 'check'], cwd=stage, check=True)
        subprocess.run(['nsh', 'package', '--target', 'linux', '-o', str(frozen)], cwd=stage, check=True)
    runners = [file for file in frozen.rglob('*')
               if file.is_file() and os.access(file, os.X_OK) and (file.parent / 'nsh/bundle.nshc').exists()]
    require(len(runners) == 1, f'Expected one packaged Linux runner in {frozen}')
    require(not list(frozen.rglob('*.nshpkg')), 'Host must ship without any extensions')
    record = {'nsh': version, 'binary': str(runners[0].relative_to(frozen)), 'files': fingerprint(frozen)}
    (out / 'frozen.json').write_text(json.dumps(record, indent=2) + '\n')
    print(f'Frozen {version} desktop host in {frozen}')


@contextmanager
def driver(packages, requests, events):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path not in packages:
                self.send_error(404)
                return
            data = packages[self.path]
            requests.append(self.path)
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            size = int(self.headers.get('Content-Length', 0))
            if self.path != '/events' or not 0 < size < 8192:
                self.send_error(400)
                return
            event = json.loads(self.rfile.read(size))
            self.send_response(204)
            self.end_headers()
            events.put(event)

    with ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join()


@contextmanager
def launch(binary, port, log):
    with tempfile.TemporaryDirectory(prefix='peri-x11-') as home:
        env = dict(os.environ, HOME=home, GDK_BACKEND='x11', GDK_SCALE='1',
                   GSK_RENDERER='cairo', GTK_A11Y='none', GSETTINGS_BACKEND='memory',
                   PERI_NSH_TEST_PORT=str(port))
        for key in ('CONFIG', 'DATA', 'STATE', 'CACHE'):
            env[f'XDG_{key}_HOME'] = str(Path(home) / key)
        with log.open('w') as stream:
            app = subprocess.Popen([binary], env=env, stdout=stream, stderr=subprocess.STDOUT)
            try:
                yield app
            except Exception:
                print(log.read_text())
                raise
            finally:
                app.terminate()
                try:
                    app.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    app.kill()
                    app.wait()


def xdotool(*args):
    return subprocess.check_output(['xdotool', *map(str, args)], text=True, timeout=10).strip()


def find_window(app):
    until = time.monotonic() + 20
    while time.monotonic() < until and app.poll() is None:
        try:
            return xdotool('search', '--all', '--onlyvisible', '--pid', app.pid,
                           '--name', '^Peri Extension Probe$')
        except subprocess.CalledProcessError:
            time.sleep(.1)
    raise RuntimeError('Could not find the GTK test window')


def exercise(app, events, evidence, records):
    from PIL import ImageChops, ImageGrab

    draft = '草稿 · '

    def expect(name, build=0):
        try:
            event = events.get(timeout=20)
        except Empty:
            raise RuntimeError(f'Timed out waiting for {name}') from None
        print(event, flush=True)
        records.append(event)
        require(event['event'] == name and event['draft'] == draft, f'Expected {name}, got {event}')
        extensions = event['installed']
        if not build:
            require(extensions == event['actions'] == [], 'Extension still present')
            return
        require(len(extensions) == 1 and extensions[0]['id'] == PLUGIN and
                extensions[0]['build'] == build and extensions[0]['state'] in ('running', 'trial'),
                f'Unexpected native extension state: {extensions}')
        require(event['actions'] == [{'id': PLUGIN, 'label': '审阅清单'}], 'Wrong registry contents')

    expect('ready')
    window = find_window(app)
    geometry = dict(line.split('=') for line in xdotool('getwindowgeometry', '--shell', window).splitlines())
    x, y, w, h = (int(geometry[k]) for k in ('X', 'Y', 'WIDTH', 'HEIGHT'))
    require((w, h) == (680, 340), f'Unexpected window size: {geometry}')

    def capture(name):
        # Move off all controls before comparing text so hover cannot fake a click.
        xdotool('mousemove', '--window', window, 15, 15)
        time.sleep(.4)
        require(app.poll() is None, 'The original process exited')
        image = ImageGrab.grab(bbox=(x, y, x+w, y+h), xdisplay=os.environ['DISPLAY']).convert('RGB')
        image.save(evidence / f'{name}.png')
        return image

    def click(row):
        xdotool('mousemove', '--window', window, w//2, row, 'click', '1')

    def label(image):
        # A binary mask of text excludes subtle background/focus tint changes.
        return image.crop((270, 116, 410, 144)).convert('L').point(lambda p: 255 if p < 128 else 0)

    start = capture('empty')
    previous = None
    for build in (1, 2):
        click(274)
        expect('installed', build)
        before = label(capture(f'v{build}'))
        require(before.getbbox(), 'Plugin control did not render')
        if previous is not None:
            require(ImageChops.difference(before, previous).getbbox(), 'Upgrade did not change the label')
        previous = before
        click(130)
        after = label(capture(f'v{build}-clicked'))
        change = ImageChops.difference(before, after).getbbox()
        require(change and change[2] - change[0] <= 15, 'Counter glyph did not change on click')
        click(174)
        draft += '请审阅本次修改并检查遗漏的测试。'
        expect('prompt', build)
        capture(f'v{build}-draft')
    click(274)
    expect('removed')
    end = capture('removed')
    require(not ImageChops.difference(start, end).crop((0, 0, w, 208)).getbbox(),
            'Uninstall left stale plugin UI')


def test(args):
    out = args.out.resolve()
    frozen = out / 'host'
    record = json.loads((out / 'frozen.json').read_text())
    require(fingerprint(frozen) == record['files'], 'Host changed since packaging')
    evidence = out / 'evidence'
    evidence.mkdir(exist_ok=True)
    (evidence / 'result.json').unlink(missing_ok=True)
    packages = {'/v1': args.v1.read_bytes(), '/v2': args.v2.read_bytes()}
    hashes = {name: sha256(data).hexdigest() for name, data in packages.items()}
    require(hashes['/v1'] != hashes['/v2'], 'Expected two distinct releases')
    if args.web_result:
        web = json.loads(args.web_result.read_text())
        require(web['packages'][:2] == [hashes['/v1'], hashes['/v2']],
                'Desktop packages differ from the files verified on Web')
    events, requests, records = Queue(), [], []
    with driver(packages, requests, events) as port:
        with launch(frozen / record['binary'], port, evidence / 'desktop.log') as app:
            exercise(app, events, evidence, records)
    require(requests == ['/v1', '/v2'], 'Expected one download per version')
    require(fingerprint(frozen) == record['files'], 'Host changed during the run')
    result = {'pid': app.pid, 'packages': hashes, 'events': records, 'host': record}
    (evidence / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    print(f'Passed on one desktop process {app.pid}, artifacts in {evidence}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest='mode', required=True)
    pack = modes.add_parser('build')
    pack.add_argument('--root', type=Path, required=True)
    run = modes.add_parser('test')
    run.add_argument('--web-result', type=Path, help='Check both package hashes against web.json before launch')
    for option in ['v1', 'v2']:
        run.add_argument('--' + option, type=Path, required=True)
    for mode in [pack, run]:
        mode.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    (build if args.mode == 'build' else test)(args)


if __name__ == '__main__':
    main()
