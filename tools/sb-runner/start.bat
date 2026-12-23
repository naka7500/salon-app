@echo off
rem sb-runner: keep this window open. Stop with Ctrl+C
cd /d %~dp0
if not exist node_modules ( call npm install )
node runner.mjs
pause
