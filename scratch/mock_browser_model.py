"""OpenAI-compatible mock model for a browser Task.

Turn 1 with browser tools: browser_visit_page(PAGE_URL). Then
browser_get_page_snapshot. After those tool results: a text answer.
Calls without tools get a short text answer. Logs each request to LOG.
"""
import json, sys, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]); LOG = sys.argv[2]; PAGE_URL = sys.argv[3]
SEQ = [("browser_visit_page", {"url": PAGE_URL}), ("browser_get_page_snapshot", {})]

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _json(self, code, obj):
        b = json.dumps(obj).encode(); self.send_response(code)
        self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b)))
        self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        if self.path.rstrip("/").endswith("/models"):
            return self._json(200, {"object": "list", "data": [{"id": "mock-model", "object": "model"}]})
        self._json(404, {})
    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0)); req = json.loads(self.rfile.read(n) or b"{}")
        if not self.path.rstrip("/").endswith("/chat/completions"): return self._json(404, {})
        msgs = req.get("messages", []); tools = req.get("tools") or []
        names = {t.get("function", {}).get("name") for t in tools}
        done = [m for m in msgs if m.get("role") == "tool"]
        call = None
        if "browser_visit_page" in names and len(done) < len(SEQ):
            name, args = SEQ[len(done)]
            if name in names:
                call = {"id": "call_" + uuid.uuid4().hex[:8], "type": "function",
                        "function": {"name": name, "arguments": json.dumps(args)}}
        with open(LOG, "a") as f:
            f.write(json.dumps({"t": time.time(), "stream": req.get("stream"), "tools": sorted(n for n in names if n)[:40],
                                "n_tool_results": len(done), "tool_results": [str(m.get("content"))[:300] for m in done],
                                "reply": call["function"]["name"] if call else "text"}) + "\n")
        message = {"role": "assistant", "content": None, "tool_calls": [call]} if call else \
                  {"role": "assistant", "content": "Done. The page title is Eigent browser check."}
        finish = "tool_calls" if call else "stop"
        cid = "chatcmpl-" + uuid.uuid4().hex[:10]; usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}
        if not req.get("stream"):
            return self._json(200, {"id": cid, "object": "chat.completion", "created": int(time.time()), "model": req.get("model"),
                                    "choices": [{"index": 0, "message": message, "finish_reason": finish}], "usage": usage})
        self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.end_headers()
        def chunk(delta, fin=None, use=None):
            o = {"id": cid, "object": "chat.completion.chunk", "created": int(time.time()), "model": req.get("model"),
                 "choices": [{"index": 0, "delta": delta, "finish_reason": fin}]}
            if use: o["usage"] = use
            self.wfile.write(b"data: " + json.dumps(o).encode() + b"\n\n")
        if call:
            chunk({"role": "assistant", "tool_calls": [{"index": 0, "id": call["id"], "type": "function",
                   "function": {"name": call["function"]["name"], "arguments": ""}}]})
            chunk({"tool_calls": [{"index": 0, "function": {"arguments": call["function"]["arguments"]}}]})
        else:
            chunk({"role": "assistant", "content": message["content"]})
        chunk({}, finish)
        if (req.get("stream_options") or {}).get("include_usage"):
            o = {"id": cid, "object": "chat.completion.chunk", "created": int(time.time()), "model": req.get("model"), "choices": [], "usage": usage}
            self.wfile.write(b"data: " + json.dumps(o).encode() + b"\n\n")
        self.wfile.write(b"data: [DONE]\n\n"); self.wfile.flush()

if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
