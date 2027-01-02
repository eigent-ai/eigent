#!/bin/bash
# Throwaway check for PR #2337: install the test-signed build, launch it, look
# at how it started its backend, quit, check the signature each time.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
APP=/Applications/Eigent.app; OUT=$RUNNER_TEMP/out/launch; mkdir -p "$OUT"
verify() {
  codesign --verify --deep --strict --verbose=2 "$APP" > "$OUT/codesign-$1.txt" 2>&1; local rc=$?
  echo ">>> codesign $1: exit $rc; $(grep -c 'file added' "$OUT/codesign-$1.txt") added, $(grep -c 'file modified' "$OUT/codesign-$1.txt") modified"
  grep -E 'valid on disk|satisfies|sealed resource|file added|file modified' "$OUT/codesign-$1.txt" | sed -E 's#^.*/Contents/#  Contents/#' | head -12
}
rm -rf "$APP"; ditto "$ROOT/release/mac-arm64/Eigent.app" "$APP"
codesign -dvv "$APP" 2>&1 | grep -E 'Authority|Identifier|flags' | head -4
verify installed
open "$APP"
LOG=
for _ in $(seq 1 300); do
  LOG=$(find "$HOME/Library/Logs" -iname main.log -path '*igent*' 2>/dev/null | head -1)
  [ -n "$LOG" ] && grep -q 'Backend process still running' "$LOG" && break
  sleep 1
done
sleep 20
echo "-- main.log: backend start"
[ -n "$LOG" ] && grep -E 'Spawning backend process|Backend working directory|Backend process still running|BACKEND.*(rror|raceback)' "$LOG" | cut -c1-260 | tail -8
P=$(pgrep -f "uvicorn main:api" | head -1)
if [ -n "$P" ]; then
  echo "backend pid $P: $(ps -o command= -p "$P" | cut -c1-260)"
  lsof -a -d cwd -p "$P" -Fn 2>/dev/null | grep '^n'
  PORT=$(ps -o command= -p "$P" | grep -oE -- '--port [0-9]+' | awk '{print $2}')
  curl -s -m 5 "http://127.0.0.1:$PORT/health"; echo
fi
ls -la "$HOME/.eigent/backend_cwd" 2>&1 | head -5
verify while-running
pkill -TERM -f "$APP/Contents/MacOS/Eigent"; sleep 15; pkill -9 -f "$APP/Contents/"; pkill -9 -f "uvicorn main:api"; sleep 3
verify after-quit
echo "-- second launch"
open "$APP"; sleep 60
pkill -TERM -f "$APP/Contents/MacOS/Eigent"; sleep 15; pkill -9 -f "$APP/Contents/"; pkill -9 -f "uvicorn main:api"; sleep 3
verify after-second-launch
ls "$HOME"/.eigent/venvs/
true
