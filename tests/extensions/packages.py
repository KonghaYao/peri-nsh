"""Produce independent release packages. Never writes to a host or its output."""

import argparse
from pathlib import Path
from hashlib import sha256
import shutil
import subprocess
import tempfile

REPO = Path(__file__).resolve().parents[2]


def build(out, keys):
    keys, out = keys.resolve(), out.resolve()
    out.mkdir(exist_ok=True, parents=True)
    keys.mkdir(mode=0o700, exist_ok=True, parents=True)

    def nsh(*args):
        subprocess.run(["nsh", *args], check=True)

    if not (keys / "root.pub").exists():
        nsh("keygen", keys / "root")
        nsh("keygen", keys / "release")
        nsh("certify", "--root", keys / "root.secret", "--key", keys / "release.pub",
            "--apps", "dev.example.review", "-o", keys / "release.cert")

    with tempfile.TemporaryDirectory() as temp:
        entry = Path(temp) / "examples/review"
        shutil.copytree(REPO / "examples/review", entry, ignore=shutil.ignore_patterns(".nsh"))
        types = Path(temp) / "src/extensions"
        types.mkdir(parents=True)
        shutil.copy(REPO / "src/extensions/api.d.ts", types)
        source = (entry / "Review.tsx").read_text(encoding="utf-8")
        updated = source.replace("已检查", "已复核").replace(
            'api: "1.0",',
            'api: "1.0", replacement: {target:"core.review", label:"审阅 PR", prompt:"请审阅这个 PR。"},')
        failed = source.replace("return api.register({", 'if (Button) throw Error("test activation failed"); return api.register({')
        for version, code in enumerate((source, updated, failed), 1):
            pkg = out / f"review-{version}.nshpkg"
            if not pkg.exists():
                (entry / "Review.tsx").write_text(code, encoding="utf-8")
                nsh("publish", entry, "--extension", "--host", "dev.peri-code.workspace", "--api", "1.0",
                    "--key", keys / "release.secret", "--cert", keys / "release.cert",
                    "--build", str(version), "--source-map", "none", "--out", pkg)
            nsh("verify", pkg, "--root", keys / "root.pub")
            print(pkg.name, sha256(pkg.read_bytes()).hexdigest(), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--keys", type=Path, required=True)
    args = parser.parse_args()
    build(args.out, args.keys)
