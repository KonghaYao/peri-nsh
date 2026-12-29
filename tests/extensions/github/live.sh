#!/usr/bin/env bash
# Only the controller and the local bridge need API access. Both product
# processes have an isolated environment without repository credentials.
set -euo pipefail
cd "$GITHUB_WORKSPACE"
fingerprint() {
  find .nsh/out/Peri "$D/product" -type f -print0 | sort -z | xargs -0 sha256sum
}
publish() {
  for plugin in review notes; do
    tag="$PREFIX-$plugin-v1.0.$1"
    dir="$D/dist/$tag"
    notes="NSH extension integration test. Disposable test keys. Never trust these keys in production."
    if [[ $1 == 3 ]]; then notes+=" Intentionally fails activation to exercise recovery."; fi
    gh release create "$tag" "$dir"/* --prerelease --latest=false --target "$GITHUB_SHA" \
      --title "Test extension $tag" --notes "$notes"
  done
}
fingerprint > "$D/before.sha256"
mkdir "$D/results"
case "$1" in
  publish) publish 1 ;;
  replay) export PERI_TEST_TIMELINE="$D/results" ;;
  *) exit 2 ;;
esac
export PERI_EXTENSION_GITHUB_TOKEN="${GH_TOKEN:?}"
env -u GH_TOKEN -u GITHUB_TOKEN xvfb-run -a -s '-screen 0 1600x1050x24' \
  python3 tests/extensions/github/run.py --repo "$GITHUB_REPOSITORY" \
  --series "$PREFIX-review" "$PREFIX-notes" --desktop "$D/product/Peri/Peri" --out "$D/results" &
driver=$!
unset PERI_EXTENSION_GITHUB_TOKEN
trap 'kill "$driver" 2>/dev/null || true' EXIT
for stage in 1 2 3; do
  until [[ -e "$D/results/ready-$stage" ]]; do
    if ! kill -0 "$driver" 2>/dev/null; then wait "$driver"; exit 1; fi
    sleep 1
  done
  next=$((stage + 1))
  if [[ "$1" == "publish" ]]; then publish "$next"; fi
  touch "$D/results/released-$next"
done
wait "$driver"
trap - EXIT
fingerprint > "$D/after.sha256"
diff -u "$D/before.sha256" "$D/after.sha256"
echo "Web and GTK host files unchanged through four releases."
cp "$D/after.sha256" "$D/results/hosts.sha256"
