@echo off
rem CyberPets simulator: pet screen on the 7" monitor + control panel. Ctrl+C to stop.
cd /d "%~dp0"
python sim.py %*
