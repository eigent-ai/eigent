#!/bin/bash
# Throwaway check for PR #2337 on a hosted Mac. Uses no secrets.
# usage: browser-task.sh LABEL SHAPE
#   SHAPE=app  the backend starts as the PR's packaged app starts it:
#              cwd ~/.eigent/backend_cwd, python -P -m uvicorn main:api --app-dir <bundle>/backend
#   SHAPE=old  the backend starts as 1.0.15 started it: cwd <bundle>/backend, python -m uvicorn main:api
#   SHAPE=cli  no backend running: `eigent run` starts its own (eigent_cli/brain.py)
# Runs one Single Agent browser Task (mock model, real Chrome over CDP), then
# checks the signature of /Applications/Eigent.app and lists where the logs went.
set -uo pipefail
LABEL=$1; SHAPE=$2
S=$(cd "$(dirname "$0")" && pwd)
APP=/Applications/Eigent.app; BACKEND=$APP/Contents/Resources/backend
PY=$(ls -d "$HOME"/.eigent/venvs/backend-*/bin/python | head -1)
OUT=$RUNNER_TEMP/out/$LABEL; mkdir -p "$OUT" "$RUNNER_TEMP/space-$LABEL"
CAP=cap-$RANDOM$RANDOM$RANDOM$RANDOM
export EIGENT_LOCAL_CONTROL_CAPABILITY_FOR_TEST=$CAP
export EIGENT_MODEL_PLATFORM=openai-compatible-model EIGENT_MODEL_TYPE=mock-model
export EIGENT_MODEL_API_KEY=sk-test EIGENT_MODEL_API_URL=http://127.0.0.1:18080/v1
# As electron/main/init.ts does: the npm/npx wrappers in ~/.eigent/bin, then nodejs_wheel/bin.
NODE_BIN=$(ls -d "$(dirname "$(dirname "$PY")")"/lib/python3*/site-packages/nodejs_wheel/bin 2>/dev/null | head -1)
export PATH="$HOME/.eigent/bin:${NODE_BIN:+$NODE_BIN:}$PATH"
echo "PATH starts: $(echo "$PATH" | cut -d: -f1-2); npm: $(command -v npm) $(npm --version 2>&1 | tail -1)"
verify() {
  codesign --verify --deep --strict --verbose=2 "$APP" > "$OUT/codesign-$1.txt" 2>&1; local rc=$?
  echo ">>> codesign $1: exit $rc; $(grep -c 'file added' "$OUT/codesign-$1.txt") added, $(grep -c 'file modified' "$OUT/codesign-$1.txt") modified"
  grep -E 'valid on disk|satisfies|sealed resource|file added|file modified' "$OUT/codesign-$1.txt" | sed -E 's#^.*/Contents/#  Contents/#' | head -12
}
echo "== $LABEL ($SHAPE) python $PY"
verify before
touch "$OUT/marker"; sleep 1
pkill -f mock_browser_model.py; pkill -f "http.server 18181"; pkill -f "remote-debugging-port=9222"; sleep 1
(cd "$S/site" && exec python3 -m http.server 18181 --bind 127.0.0.1 > /dev/null 2>&1) &
python3 "$S/mock_browser_model.py" 18080 "$OUT/mock.jsonl" http://127.0.0.1:18181/index.html &
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --remote-debugging-port=9222 \
  --user-data-dir="$RUNNER_TEMP/chrome-$LABEL" --no-first-run about:blank > /dev/null 2>&1 &
sleep 5; curl -s -m 3 http://127.0.0.1:9222/json/version | grep -m1 Browser
BRAIN=
if [ "$SHAPE" = app ] || [ "$SHAPE" = old ]; then
  if [ "$SHAPE" = app ]; then
    CWD=$HOME/.eigent/backend_cwd; mkdir -p "$CWD"; ARGS=(-P -m uvicorn main:api --app-dir "$BACKEND")
  else
    CWD=$BACKEND; ARGS=(-m uvicorn main:api)
  fi
  echo "backend: cwd $CWD, $PY ${ARGS[*]} --port 5151 --loop asyncio"
  (cd "$CWD" && EIGENT_LOCAL_CONTROL_CAPABILITY=$CAP EIGENT_CLI_ACCESS=1 EIGENT_BRAIN_PORT=5151 \
     exec "$PY" "${ARGS[@]}" --port 5151 --loop asyncio > "$OUT/backend.log" 2>&1) &
  BRAIN=$!
  for _ in $(seq 1 120); do curl -s -m 2 http://127.0.0.1:5151/health > /dev/null && break; sleep 1; done
  curl -s -m 2 http://127.0.0.1:5151/health; echo
  APORT=5151
else
  APORT=$HOME/.eigent/cli/brain.json
fi
cd "$RUNNER_TEMP/space-$LABEL"
python3 "$S/approver.py" "$OUT/cli.out" "$APORT" > "$OUT/approver.log" 2>&1 &
APID=$!
EIGENT_LOCAL_CONTROL_CAPABILITY=$CAP perl -e 'alarm shift; exec @ARGV' 300 "$PY" -I "$BACKEND/eigent_cli/__main__.py" run \
  "Open http://127.0.0.1:18181/index.html and tell me its title." \
  --space "$RUNNER_TEMP/space-$LABEL" $([ "$SHAPE" = cli ] && echo --exit-when-waiting || echo --keep-waiting) \
  > "$OUT/cli.out" 2>&1
RC=$?; echo "CLI exit $RC" > "$OUT/cli.out.done"; sleep 2; kill $APID 2>/dev/null
echo "CLI exit $RC"; tail -14 "$OUT/cli.out"
echo "-- approver"; tail -4 "$OUT/approver.log"
if [ "$SHAPE" = cli ]; then
  P=$(python3 -c "import json;print(json.load(open('$HOME/.eigent/cli/brain.json'))['pid'])" 2>/dev/null)
  [ -n "$P" ] && { echo "cli backend pid $P: $(ps -o command= -p "$P" | cut -c1-200)"; lsof -a -d cwd -p "$P" -Fn 2>/dev/null | grep '^n'; }
elif [ -n "$BRAIN" ]; then
  P=$(pgrep -f "uvicorn main:api.*--port 5151" | head -1); [ -n "$P" ] && lsof -a -d cwd -p "$P" -Fn 2>/dev/null | grep '^n'
fi
echo "-- model calls"; python3 -c "
import json
for l in open('$OUT/mock.jsonl'):
    d = json.loads(l); print(' ', d['reply'], '| results:', [r[:300] for r in d['tool_results']][-1:])" | tail -6
echo "-- files added to the bundle since the Task began"
find "$APP" -newer "$OUT/marker" -type f | sed "s#$APP/##" | head -20
echo "-- ~/.eigent/browser_logs"; ls -l "$HOME/.eigent/browser_logs" 2>/dev/null | tail -n +2
for f in "$HOME"/.eigent/browser_logs/*"$(date +%Y%m%d)"*; do [ -f "$f" ] && { echo "   $(basename "$f"): $(wc -c < "$f") bytes"; head -c 300 "$f" | tr '\n' ' ' | cut -c1-300; echo; }; done 2>/dev/null | tail -8
echo "-- browser_log folders inside the bundle"; find "$APP" -name 'browser_log*' 2>/dev/null | head
[ -f "$OUT/backend.log" ] && { echo "-- backend errors"; grep -iE 'error|traceback' "$OUT/backend.log" | grep -viE 'no error|error_' | cut -c1-200 | tail -5; }
echo "-- ~/.eigent/backend_cwd"; find "$HOME/.eigent/backend_cwd" 2>/dev/null | head -10
verify "after-$LABEL"
[ -n "$BRAIN" ] && kill "$BRAIN" 2>/dev/null
[ "$SHAPE" = cli ] && "$PY" -I "$BACKEND/eigent_cli/__main__.py" brain stop 2>&1 | tail -1
pkill -f "uvicorn main:api.*--port 5151"; sleep 3
pkill -f mock_browser_model.py; pkill -f "http.server 18181"; pkill -f "remote-debugging-port=9222"
verify "stopped-$LABEL"
true
