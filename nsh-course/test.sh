#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
log="$(mktemp)"
python3 -u fixture_mcp.py >"$log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; rm -f "$log"' EXIT
for _ in {1..50}; do
  if grep -q '^Ready$' "$log"; then break; fi
  if ! kill -0 "$server" 2>/dev/null; then cat "$log" >&2; exit 1; fi
  sleep 0.1
done
grep -q '^Ready$' "$log" || { cat "$log" >&2; exit 1; }
nsh test . || { cat "$log" >&2; exit 1; }
