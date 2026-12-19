@echo off
rem Serves the 2D prototypes on http://127.0.0.1:8765 and opens the ball in the browser.
cd /d "%~dp0"
start "" http://127.0.0.1:8765/ball.html
python -m http.server 8765 --bind 127.0.0.1
