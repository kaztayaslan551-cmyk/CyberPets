"""Start the CyberPets simulator.

  * starts the local server (server.py) on http://127.0.0.1:8765
  * opens the pet screen (sim.html) full screen on the 1024x600 monitor,
    in Microsoft Edge kiosk mode: it covers the whole monitor, taskbar included
  * opens the control panel (control.html) in the default browser

Close the pet screen with Alt+F4 (click it first). Stop everything with Ctrl+C here.

Usage:  python sim.py            (or double-click sim.bat)
        python sim.py --window   (pet screen in an ordinary window instead)
        python sim.py --no-control   (do not open the control panel again)
"""
import ctypes
import subprocess
import sys
import threading
import time
import webbrowser
from ctypes import wintypes
from pathlib import Path

from server import HOST, PORT, make_server

ROOT = Path(__file__).resolve().parent
PET_W, PET_H = 1024, 600
EDGE_PATHS = [
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
]


def monitors():
    """[(x, y, w, h), ...] in physical pixels."""
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except (AttributeError, OSError):
        pass
    found = []

    class MONITORINFO(ctypes.Structure):
        _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT),
                    ("rcWork", wintypes.RECT), ("dwFlags", wintypes.DWORD)]

    proc = ctypes.WINFUNCTYPE(ctypes.c_int, wintypes.HMONITOR, wintypes.HDC,
                              ctypes.POINTER(wintypes.RECT), wintypes.LPARAM)

    def cb(hmon, hdc, rect, data):
        info = MONITORINFO(); info.cbSize = ctypes.sizeof(MONITORINFO)
        ctypes.windll.user32.GetMonitorInfoW(hmon, ctypes.byref(info))
        r = info.rcMonitor
        found.append((r.left, r.top, r.right - r.left, r.bottom - r.top))
        return 1

    ctypes.windll.user32.EnumDisplayMonitors(None, None, proc(cb), 0)
    return found


def main():
    windowed = "--window" in sys.argv
    try:
        server = make_server()
    except OSError:
        print(f"Port {PORT} is busy: is another copy of the server running? Close it and try again.")
        return
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://{HOST}:{PORT}"
    print(f"Server: {base}/")

    screens = monitors()
    pet = next((m for m in screens if m[2] == PET_W and m[3] == PET_H), None)
    edge = next((p for p in EDGE_PATHS if p.exists()), None)
    url = f"{base}/sim.html"

    if pet and edge and not windowed:
        x, y = pet[0], pet[1]
        subprocess.Popen([
            str(edge), f"--user-data-dir={ROOT / '.kiosk-profile'}", "--no-first-run",
            "--no-default-browser-check", "--kiosk", url, "--edge-kiosk-type=fullscreen",
            f"--window-position={x},{y}", f"--window-size={PET_W},{PET_H}",
        ])
        print(f"Pet screen: full screen on the {PET_W}x{PET_H} monitor at ({x},{y}). Close it with Alt+F4.")
    else:
        if not pet:
            print(f"No {PET_W}x{PET_H} monitor found {screens}: opening the pet screen in a window.")
        webbrowser.open(url)

    if "--no-control" not in sys.argv:
        time.sleep(.8)
        webbrowser.open(f"{base}/control.html")
        print("Control panel opened in the default browser.")
    print("Ctrl+C to stop.")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        server.shutdown()


if __name__ == "__main__":
    main()
