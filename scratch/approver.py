"""Approve, as the Desktop would, every approval a Task asks for.

usage: approver.py CLI_OUTPUT_FILE PORT_FILE_OR_PORT  (capability from EIGENT_LOCAL_CONTROL_CAPABILITY_FOR_TEST)
"""
import json, os, re, sys, time, uuid, urllib.request
out, port_arg = sys.argv[1], sys.argv[2]
cap = os.environ["EIGENT_LOCAL_CONTROL_CAPABILITY_FOR_TEST"]
home = os.environ["HOME"]
def port():
    if port_arg.isdigit(): return int(port_arg)
    try: return int(json.load(open(port_arg))["port"])
    except Exception: return None
def req(method, path, body=None, cli=False):
    p = port()
    h = {"X-Eigent-Local-Capability": cap, "Content-Type": "application/json"}
    if cli:
        h["X-Eigent-CLI-Token"] = open(f"{home}/.eigent/cli/token").read().strip()
    r = urllib.request.Request(f"http://127.0.0.1:{p}{path}", method=method, headers=h,
                               data=json.dumps(body).encode() if body is not None else None)
    with urllib.request.urlopen(r, timeout=10) as resp: return json.loads(resp.read() or b"{}")
run = None; done = set(); deadline = time.time() + 280
while time.time() < deadline:
    time.sleep(1)
    if run is None:
        m = re.search(r"Task ([0-9a-f-]{36}) started", open(out).read() if os.path.exists(out) else "")
        if not m: continue
        run = m.group(1); print("run", run, flush=True)
    if port() is None: continue
    try:
        items = req("GET", f"/runs/{run}/interactions?status=pending")["interactions"]
    except Exception as e:
        print("list failed:", e, flush=True); continue
    for it in items:
        iid = it["interaction_id"]
        if iid in done or it.get("interaction_type") != "approval": continue
        body = {"decision_request_id": "t-" + uuid.uuid4().hex, "decision": {"decision": "approved", "scope": "once"},
                "expected_version": it.get("version", 0), "action_digest": it.get("action_digest")}
        try:
            r = req("POST", f"/runs/{run}/interactions/{iid}/decisions", body)
            print("approved", iid, it.get("request", {}).get("tool_name") or "", "->", str(r)[:120], flush=True); done.add(iid)
        except urllib.error.HTTPError as e:
            print("decide failed", iid, e.code, e.read()[:300], flush=True)
    if "CLI exit" in (open(out + ".done").read() if os.path.exists(out + ".done") else ""): break
