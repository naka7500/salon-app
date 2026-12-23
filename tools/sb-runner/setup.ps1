# サロンボードのID・パスワードと、POSの合言葉を、このPCのこのユーザーだけが読める形で保存します。
# ・入力した文字は画面に出ません。保存先：%LOCALAPPDATA%\sb-runner\cred.json（Windowsの暗号化＝DPAPI。ほかのPC・ほかのユーザーでは読めません）
# ・パスワードを変えたとき（半年に1回）は、もう一度このファイルを実行してください。
$ErrorActionPreference = "Stop"
$dir = Join-Path $env:LOCALAPPDATA "sb-runner"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Write-Host "サロンボードのログインIDを入力して Enter"
$id = Read-Host -AsSecureString
Write-Host "サロンボードのパスワードを入力して Enter"
$pw = Read-Host -AsSecureString
Write-Host "POSの合言葉（設定＞HPB連携で作ったもの。Apps Script の SECRET と同じ）を貼り付けて Enter"
$sec = Read-Host -AsSecureString
$o = @{ id = (ConvertFrom-SecureString $id); pw = (ConvertFrom-SecureString $pw); secret = (ConvertFrom-SecureString $sec); saved = (Get-Date -Format "yyyy-MM-dd") }
$o | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $dir "cred.json")
Write-Host "保存しました：" (Join-Path $dir "cred.json")
