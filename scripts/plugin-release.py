#!/usr/bin/env python3
"""Prepare one GitHub Release using the official NSH package and update signers."""

import argparse
import json
import re
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory


def nsh(*args):
    try:
        subprocess.run(["nsh", *args], check=True)
    except subprocess.CalledProcessError as exc:
        # The CLI already printed a diagnostic. Keep private file paths
        # from being echoed again in a traceback.
        raise SystemExit(exc.returncode) from exc


def stage_demo(config, stage, build):
    # Change only a temporary copy of the two GitHub examples. The third
    # release passes signature checks, then fails inside activate().
    if config["id"] not in ("dev.example.review", "dev.example.notes"):
        raise ValueError("--demo-build is only for the GitHub examples")
    config.update(version=f"1.0.{build}", build=build)
    body = 'throw new Error("demo activation failed");' if build == 3 else f"return {build};"
    (stage / "release.ts").write_text(f"export function release(): number {{ {body} }}\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, help="owner/repo")
    parser.add_argument("--series", required=True, help="release tag prefix, e.g. p0-review")
    parser.add_argument("--plugin", type=Path, required=True)
    parser.add_argument("--keys", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--demo-build", type=int, choices=range(1, 5),
                        help="GitHub examples only. Exports test public keys and fails activation on 3")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/(?!\.+$)[A-Za-z0-9_.-]{1,100}", args.repo):
        parser.error("expected a GitHub owner/repo")
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,63}", args.series):
        parser.error("invalid series")

    plugin, keys, out = args.plugin.resolve(), args.keys.resolve(), args.out.resolve()
    source = json.loads((plugin / "nsh.json").read_text(encoding="utf-8"))
    out.mkdir(parents=True, exist_ok=True)
    if any(out.iterdir()):
        parser.error("--out must be empty to avoid uploading unrelated files")

    with TemporaryDirectory() as tmp:
        # Configure the feed separately so normal builds use the original
        # plugin source, imports and nsh.json unchanged.
        stage = Path(tmp)
        config = {key: source[key] for key in ("name", "id", "version", "build")}
        config["entry"] = "App.tsx"
        shutil.copyfile(plugin / source.get("entry", "App.tsx"), stage / "App.tsx")
        if args.demo_build:
            stage_demo(config, stage, args.demo_build)
            plugin = stage
        version, build = config["version"], config["build"]
        if not isinstance(version, str) or not re.fullmatch(
                r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}", version):
            parser.error("version must be X.Y.Z")
        if type(build) is not int or not 1 <= build < 2**53:
            parser.error("build must be a positive safe integer")

        root = (keys / "root.pub").read_text().strip()
        update = (keys / "update.pub").read_text().strip()
        config["updater"] = {
            "github": args.repo,
            "publicKey": update,
            "packages": {"roots": [root]},
        }
        (stage / "nsh.json").write_text(json.dumps(config))
        package = stage / f"{args.series}.nshpkg"
        base = f"https://github.com/{args.repo}/releases/download/{args.series}-v{version}"
        nsh("publish", plugin, "--extension", "--host", "dev.peri-code.workspace",
            "--api", "1.0", "--source-map", "none", "--key", keys / "release.secret",
            "--cert", keys / "release.cert", "--out", package)
        nsh("verify", package, "--root", keys / "root.pub")
        nsh("update-manifest", "--entry", stage, "--package", package,
            "--key", keys / "update.secret", "--base-url", base, "--out", stage)
        # NSH can write latest.json before detecting an incorrect update
        # key. Expose only the complete, signed release to the upload step.
        for asset in (package, stage / "latest.json", stage / "latest.json.sig"):
            shutil.copyfile(asset, out / asset.name)
        if args.demo_build:
            (out / "root.pub").write_text(root + "\n")
            (out / "update.pub").write_text(update + "\n")
        print(f"Prepared {args.series}-v{version} in {out}")


if __name__ == "__main__":
    main()
