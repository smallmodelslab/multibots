#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
app=$1
out=$2
profile=$(mktemp -d /tmp/multibots-test.XXXXXX)
export MULTIBOTS_HOME="$profile" MULTIBOTS_INSTALL="$profile/install" MULTIBOTS_MULTIDESKTOP="$profile/disabled"
export MULTIBOTS_RELAY=http://127.0.0.1:9 MULTIBOTS_DOWNLOADS=http://127.0.0.1:9 MULTIBOTS_PORT=$((40000 + RANDOM % 20000))
fixture=
runtime=
cleanup() {
  for pid in "$runtime" "$fixture"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  done
  # As in scripts/runtime-smoke.ts, delete only the key made for this throwaway profile.
  security delete-generic-password -s Multibots -a "$(printf %s "$profile" | shasum -a 256 | cut -d' ' -f1)" >/dev/null 2>&1 || true
  rm -rf "$profile"
}
trap cleanup EXIT
echo '{"on":false}' >"$profile/analytics.json"
cat >"$profile/tailscale" <<'STUB'
#!/bin/sh
echo '{"BackendState":"Stopped","Self":{},"Peer":{}}'
STUB
chmod +x "$profile/tailscale"
export PATH="$profile:$PATH"
bun fixture.mjs "$profile" &
fixture=$!
for i in {1..100}; do [[ -s "$profile/own-models.json" ]] && break; sleep 0.05; done
[[ -s "$profile/own-models.json" ]] || { echo "Local model fixture did not start." >&2; exit 1; }
if [[ -n "${TEST_RUNTIME:-}" ]]; then
  "$TEST_RUNTIME" run &
else
  bun ../src/runtime/main.ts run &
fi
runtime=$!
for i in {1..200}; do [[ -S "$profile/runtime.sock" ]] && break; sleep 0.05; done
[[ -S "$profile/runtime.sock" ]] || { echo "Temporary runtime did not start." >&2; exit 1; }
"$app" "$out" -ApplePersistenceIgnoreState YES
