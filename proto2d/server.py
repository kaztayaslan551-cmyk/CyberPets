"""Local server for the 2D prototypes and the simulator.

Serves the files of this folder on http://127.0.0.1:8765 and keeps two small
JSON "mailboxes" in memory:

  /api/state    raw PC data the control panel sets (agents, load, power)
                -- the same shape the real PC agent will send to the device
  /api/display  what the pet decided to show (written by sim.html, read by
                the control panel for the readout)
  /api/version  newest edit time of the .js/.html files (sim.html reloads on change)

Usage:  python server.py            (sim.py starts it for you)
"""
import json
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST, PORT = "127.0.0.1", 8765
ROOT = Path(__file__).resolve().parent

_lock = threading.Lock()
_boxes = {
    "/api/state": {"agents": [], "load": 5, "power": "on", "telemetry": False},
    "/api/display": {},
}


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):  # keep the console quiet
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/version":  # newest edit time of the page files: the screen reloads itself on change
            stamp = max(f.stat().st_mtime for f in ROOT.iterdir() if f.suffix in (".js", ".html"))
            return self._json(200, {"version": stamp})
        if path in _boxes:
            with _lock:
                return self._json(200, _boxes[path])
        return super().do_GET()

    def do_POST(self):
        path = self.path.split("?")[0]
        if path not in _boxes:
            return self._json(404, {"error": "unknown"})
        length = int(self.headers.get("Content-Length") or 0)
        try:
            data = json.loads(self.rfile.read(length) or b"{}")
        except json.JSONDecodeError:
            return self._json(400, {"error": "bad json"})
        with _lock:
            _boxes[path] = data
        return self._json(200, {"ok": True})


def make_server():
    return ThreadingHTTPServer((HOST, PORT), partial(Handler, directory=str(ROOT)))


if __name__ == "__main__":
    print(f"CyberPets prototypes: http://{HOST}:{PORT}/  (Ctrl+C to stop)")
    make_server().serve_forever()
