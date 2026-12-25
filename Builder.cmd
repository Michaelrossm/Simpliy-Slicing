@echo off
rem Doppelklick: Menue zum Bauen fuer Windows, Linux und macOS.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\builder.ps1" %*
pause
