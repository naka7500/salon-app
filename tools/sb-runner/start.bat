@echo off
rem サロンボード自動反映を動かす（このウィンドウは閉じない）。止めるときは Ctrl+C
cd /d %~dp0
if not exist node_modules ( call npm install )
node runner.mjs
pause
