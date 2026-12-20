"""CyberPets PC agent -- the program that runs on the user's PC.

It gathers the raw data the pet needs and hands it to the device:
  * PC load: CPU and GPU utilisation (telemetry.py, Windows performance counters, no admin)
  * AI agents: Claude Code sessions and their status (claude_watch.py, reads transcripts)
  * the user: seconds since the last keyboard / mouse input (away -> back: the pet greets you)

Until the real 7" device is here, the device is emulated: a borderless window of the
device's real size in the bottom-right corner of the main monitor, running the same pet
(proto2d/sim.html with engine.js, brain.js, ball.js) as the simulator, but fed with the
live data from this PC instead of the simulator's control panel.

  http://127.0.0.1:8766/api/state   raw data, the same shape the USB link will carry:
                                     {agents: [{id, name, status, kind}], load, gpu, power, userIdle}

Usage:  python pcagent/agent.py           (or double-click agent.bat)
        python pcagent/agent.py --no-top  (the device window is not kept above other windows)
        python pcagent/agent.py --no-window   (only the agent + server, e.g. to open the page yourself)
        python pcagent/agent.py --live    (serve proto2d as it is: the screen reloads on every edit)
The device screen runs a snapshot of proto2d taken when the agent starts, so work on new animations in
the simulator does not reset it; restart the agent to bring the new animations to it.
Ctrl+C here stops it and closes the device window.
"""
import ctypes
import json
import secrets
import shutil
import subprocess
import sys
import threading
import time
from ctypes import wintypes
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from claude_watch import ClaudeWatcher
from telemetry import Telemetry

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parent / "proto2d"                # the device page and the pet (shared with the simulator)
SNAPSHOT = HERE / ".pages"                      # ... frozen copy the device screen runs (see snapshot())
PAGES = SOURCE
HOST, PORT = "127.0.0.1", 8766                  # the simulator uses 8765
TITLE = "CyberPets — устройство"                # page title of the device window (sim.html?device)
SCREEN_MM = (154.2, 85.9)                       # active area of the 7" 1024x600 panel
MARGIN = 16                                     # px from the screen corner
EDGE_PATHS = [
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
]

_lock = threading.Lock()
_state = {"agents": [], "load": 0, "gpu": 0, "power": "on", "telemetry": False, "userIdle": 0}
_display = {}                                   # what the device page reports (its viewport size)
WIN = secrets.token_hex(4)                      # marks our device window: only its size counts, not that of
                                                # some other tab open on this page (it would misplace the window)


# ---------------- data ----------------
class _LastInput(ctypes.Structure):
    _fields_ = [("cbSize", ctypes.c_uint), ("dwTime", ctypes.c_uint)]


def user_idle():
    """Seconds since the last keyboard / mouse input anywhere on this PC (no admin rights needed)."""
    li = _LastInput(ctypes.sizeof(_LastInput), 0)
    if not ctypes.windll.user32.GetLastInputInfo(ctypes.byref(li)):
        return 0
    return ((ctypes.windll.kernel32.GetTickCount() - li.dwTime) & 0xFFFFFFFF) / 1000


def gather():
    watcher, tele = ClaudeWatcher(), Telemetry()
    while True:
        agents = watcher.poll()
        with _lock:
            _state["agents"] = agents
            _state["load"] = round(tele.cpu or 0, 1)
            _state["gpu"] = round(tele.gpu or 0, 1)
            _state["userIdle"] = round(user_idle(), 1)   # the pet greets you when you come back
        time.sleep(0.5)


def snapshot():
    """Copy the page files to SNAPSHOT and serve them from there: edits made to proto2d while we work on new
    animations then don't reach (and reload) the screen that is in use; a restart of the agent takes them."""
    global PAGES
    shutil.rmtree(SNAPSHOT, ignore_errors=True)
    SNAPSHOT.mkdir()
    for f in SOURCE.iterdir():
        if f.is_file() and f.suffix in (".js", ".html", ".css", ".png", ".svg", ".ico"):
            shutil.copy2(f, SNAPSHOT / f.name)
    PAGES = SNAPSHOT


# ---------------- server ----------------
class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _json(self, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/state":
            with _lock:
                return self._json(_state)
        if path == "/api/version":                  # the page reloads itself when a .js/.html file changes
            stamp = max(f.stat().st_mtime for f in PAGES.iterdir() if f.suffix in (".js", ".html"))
            return self._json({"version": stamp})
        if path == "/api/display":
            return self._json({})
        return super().do_GET()

    def do_POST(self):                              # the page reports what it shows (we only need its size)
        data = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        try:
            report = json.loads(data or b"{}")
            if report.get("win") != WIN:
                report.pop("view", None)
            with _lock:
                _display.update(report)
        except ValueError:
            pass
        return self._json({"ok": True})


# ---------------- device window (Windows) ----------------
user32 = ctypes.windll.user32
SWP_SHOWWINDOW = 0x0040
HWND_TOPMOST, HWND_NOTOPMOST = -1, -2
WM_CLOSE = 0x0010
user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.UINT]
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.SetWindowRgn.argtypes = [wintypes.HWND, wintypes.HRGN, wintypes.BOOL]


def primary_geometry():
    """-> (work area left, top, right, bottom, px per mm) of the main monitor, physical pixels."""
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except (AttributeError, OSError):
        pass
    work = wintypes.RECT()
    user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(work), 0)    # SPI_GETWORKAREA
    dc = user32.GetDC(0)
    gdi = ctypes.windll.gdi32
    px, mm = gdi.GetDeviceCaps(dc, 8), gdi.GetDeviceCaps(dc, 4)       # HORZRES, HORZSIZE
    user32.ReleaseDC(0, dc)
    return work.left, work.top, work.right, work.bottom, (px / mm if mm > 0 else 3.8)


def find_window(title):
    found = []
    proc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)

    def cb(hwnd, _):
        n = user32.GetWindowTextLengthW(hwnd)
        if n and user32.IsWindowVisible(hwnd):
            buf = ctypes.create_unicode_buffer(n + 1)
            user32.GetWindowTextW(hwnd, buf, n + 1)
            if title in buf.value:
                found.append(hwnd)
        return True

    user32.EnumWindows(proc(cb), 0)
    return found[0] if found else None


def _rect(fn, hwnd):
    r = wintypes.RECT()
    fn(hwnd, ctypes.byref(r))
    return r


def place(hwnd, rect, top):
    """Make the page's viewport exactly `rect` on screen and cut everything else away (Edge's own title bar,
    which it draws inside the window, and the borders): the window keeps its frame, a window region shows
    only the viewport."""
    x, y, w, h = rect
    flag = wintypes.HWND(HWND_TOPMOST if top else HWND_NOTOPMOST)
    user32.SetWindowRgn(hwnd, None, True)
    user32.SetWindowPos(hwnd, flag, x, y, w, h, SWP_SHOWWINDOW)
    for _ in range(3):                               # resize, wait for the page to report its new viewport, adjust
        with _lock:
            _display.pop("view", None)
        for _ in range(40):
            time.sleep(0.1)
            with _lock:
                view = _display.get("view")
            if view:
                break
        if not view:
            return False
        vw, vh = round(view[0] * view[2]), round(view[1] * view[2])
        win, cli = _rect(user32.GetWindowRect, hwnd), _rect(user32.GetClientRect, hwnd)
        pt = wintypes.POINT(0, 0)
        user32.ClientToScreen(hwnd, ctypes.byref(pt))
        ox = pt.x - win.left + (cli.right - vw) // 2  # viewport position inside the window
        oy = pt.y - win.top + (cli.bottom - vh)       # (the viewport sits at the bottom of the client area)
        ww, wh = win.right - win.left + (w - vw), win.bottom - win.top + (h - vh)
        user32.SetWindowPos(hwnd, flag, x - ox, y - oy, ww, wh, SWP_SHOWWINDOW)
        if vw == w and vh == h:
            break
    user32.SetWindowRgn(hwnd, ctypes.windll.gdi32.CreateRectRgn(ox, oy, ox + w, oy + h), True)
    return True


def open_device_window(top):
    left, t, right, bottom, ppmm = primary_geometry()
    w, h = round(SCREEN_MM[0] * ppmm), round(SCREEN_MM[1] * ppmm)   # real size of the 7" screen on this monitor
    rect = (right - w - MARGIN, bottom - h - MARGIN, w, h)
    old = find_window(TITLE)                     # left over from an earlier run: it runs old files, start anew
    if old:
        user32.PostMessageW(old, WM_CLOSE, 0, 0)
        for _ in range(50):
            time.sleep(0.1)
            if not find_window(TITLE):
                break
    edge = next((p for p in EDGE_PATHS if p.exists()), None)
    if not edge:
        print(f"Microsoft Edge not found: open http://{HOST}:{PORT}/sim.html?device yourself.")
        return None
    subprocess.Popen([str(edge), f"--user-data-dir={HERE / '.device-profile'}", "--no-first-run",
                      "--no-default-browser-check", f"--app=http://{HOST}:{PORT}/sim.html?device&win={WIN}",
                      f"--window-position={rect[0]},{rect[1]}", f"--window-size={w},{h}"])
    hwnd = None
    for _ in range(100):                     # up to 10 s for the window to show up
        time.sleep(0.1)
        hwnd = find_window(TITLE)
        if hwnd:
            break
    if hwnd:
        time.sleep(0.4)                          # let it finish its own first layout
        ok = place(hwnd, rect, top)
        print(f"Device window: {w}x{h} px at ({rect[0]}, {rect[1]}) on the main monitor."
              + ("" if ok else " (the page did not report its size: the title bar stays)"))
    else:
        print("The device window did not show up.")
    return hwnd


def main():
    args = sys.argv[1:]
    sys.stdout.reconfigure(errors="replace")
    if "--live" not in args:
        snapshot()
    try:
        server = ThreadingHTTPServer((HOST, PORT), partial(Handler, directory=str(PAGES)))
    except OSError:
        print(f"Port {PORT} is busy: is the agent already running?")
        return
    threading.Thread(target=server.serve_forever, daemon=True).start()
    threading.Thread(target=gather, daemon=True).start()
    print(f"CyberPets agent: http://{HOST}:{PORT}/api/state"
          + ("  (screen: live proto2d)" if PAGES == SOURCE else "  (screen: snapshot of proto2d, restart to update)"))
    hwnd = None if "--no-window" in args else open_device_window("--no-top" not in args)
    last = None
    try:
        while True:
            time.sleep(1)
            with _lock:
                view = [(a["name"], a["status"]) for a in _state["agents"]]
            if view != last:
                print(time.strftime("%H:%M:%S"), " ".join(f"{n}: {s}" for n, s in view) or "no Claude sessions", flush=True)
                last = view
    except KeyboardInterrupt:
        pass
    finally:
        if hwnd:
            user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
        server.shutdown()


if __name__ == "__main__":
    main()
