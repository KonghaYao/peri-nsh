#!/usr/bin/env bash
# No production keys or repository secrets. Save only signed packages and public keys.
set -euo pipefail
umask 077
keys=$(mktemp -d)
trap 'rm -rf "$keys"' EXIT
for key in root release update; do
  nsh keygen "$keys/$key" >/dev/null
done
nsh certify --root "$keys/root.secret" --key "$keys/release.pub" \
  --apps dev.example.review --apps dev.example.notes -o "$keys/release.cert"
for plugin in review notes; do
  for build in 1 2 3 4; do
    python3 scripts/plugin-release.py --repo "$GITHUB_REPOSITORY" \
      --series "$PREFIX-$plugin" --plugin "examples/github/$plugin" --keys "$keys" \
      --out "$D/dist/$PREFIX-$plugin-v1.0.$build" --demo-build "$build"
  done
done
