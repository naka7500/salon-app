# サロンボード自動反映（sb-runner）

自社POSに入った予約（LINE・Web・台帳への手入力）を、サロンボードの「予定」として入れ、キャンセル・時間変更のときは消します。
ホットペッパーから来た予約は書き戻しません。お客様の名前・電話は扱いません（担当名・日・時間だけ）。

## 仕組み
- 10分ごとに POS（/api/sb/sync）から「入れる予定・消す予定」を受け取る → サロンボードを操作 → 読み直して確かめる → 結果を POS に報告
- POS は「つながっています」が20分来ないと、その店のネット予約（LINE・Web）を自動で**メンテナンス中**にする（DB更新 0027）。つながり直せば自動で再開
- ログインが切れていたら、このPCに保存したID・パスワードで入り直す。画像認証が出たら通さず、POSに報告して止まる

## 最初の準備（職場PC・1回だけ）
1. Node.js（LTS）を入れる。Chrome は入っているものを使う
2. このフォルダ（tools/sb-runner）を職場PCの好きな場所に置く（Dropbox の中は避ける＝2台で同時に動かさないため）
3. `config.example.json` をコピーして `config.json` を作る（最初は `"dryRun": true` のまま）
4. PowerShell でこのフォルダを開き、`npm install` を実行
5. `powershell -ExecutionPolicy Bypass -File setup.ps1` を実行し、サロンボードのID・パスワード・POSの合言葉を入れる（**増美さんが自分で入力**。画面には出ません）

## 試す順番
1. `npm run dry` … 1回だけ動かす。サロンボードにログインして、店舗が合っているかを確かめ、入れる・消す予定をログに出す（**書きません**）
2. ログ（`%LOCALAPPDATA%\sb-runner\runner.log`）を見て、店舗・担当・時間が合っているか確かめる
3. 遠い日にテスト予約をPOSに1件入れる → `config.json` を `"dryRun": false` にして `npm run once` → サロンボードに「POS予約」の予定が入る → POSでキャンセル → `npm run once` → 消える
4. 問題なければ `start.bat` で動かしっぱなしにする（タスクスケジューラで「ログオン時に start.bat」を登録すると、再起動後も自動で動く）

## POS側でオンにする（Supabase の SQL Editor・1回だけ）
```sql
insert into sb_sync (store_id, enabled) select id, true from stores where slug = 'laciel-hakozaki'
on conflict (store_id) do update set enabled = true, updated_at = now();
```
オフに戻す：`update sb_sync set enabled = false where store_id = (select id from stores where slug = 'laciel-hakozaki');`
※オンにした瞬間から、プログラムの「つながっています」が20分来ないとネット予約はメンテナンス中になります。プログラムを動かしてからオンにしてください。

## 困ったとき
| ログの言葉 | 意味 | すること |
|---|---|---|
| ログインできませんでした | パスワード変更・追加の確認 | Chromeでサロンボードに手でログインできるか確かめ、`setup.ps1` をやり直す |
| 画像認証があります | 自動では通しません | 手でログインする（同じプロファイルで開く）。続くなら相談 |
| 店舗が違います | 別の店舗でログインしている | `config.json` の storeCode と、保存したIDを確かめる |
| その時間には別の予定が入っています | 手で入れた予定や予約と重なっている | サロンボードとPOSの両方を見て、二重予約でないか確かめる |
| POS GET 401 | 合言葉が違う | `setup.ps1` をやり直す |
| POS GET 503 | DB更新 0027 が未実行 | 0027_sb_sync.sql を Run |

## 守ること
- パスワード・合言葉をチャット・メール・このフォルダに書かない（保存は setup.ps1 だけ）
- 同じ店舗のプログラムを2台で同時に動かさない
- サロンボードの規約では自動操作は認められていません。注意が届いたら止めて、手動の運用に戻します
