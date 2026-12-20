@echo off
rem CyberPets PC agent: watches Claude Code sessions and PC load, shows the pet in the bottom-right corner.
rem Ctrl+C to stop.
cd /d "%~dp0"
python pcagent\agent.py %*
